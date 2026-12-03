/**
 * ciChainService — 机柜设备点击后的 CI 关系层级展开
 *
 * 数据源（分层）：
 *   1. iTop REST（唯一事实源，实时查询）— CI 间关系字段（2026-11-25 实测确认）：
 *      - VirtualMachine.virtualhost_id_friendlyname → 虚拟化宿主（Hypervisor）
 *      - Hypervisor.server_id_friendlyname         → 物理服务器（多为 0 = 未关联）
 *      - DBServer.system_id_friendlyname           → 承载 CI（物理机 / VM）
 *      - Server/NetworkDevice/StorageSystem/PDU/UPS.rack_id_friendlyname → 所在机柜
 *   2. 平台本地 servers 表 — OS 层（Zabbix agent 主机）不在 iTop 独立建 CI，
 *      与硬件层通过 BMC 命名约定关联：svr-MGMT-{带外IP}-{OS名}，后缀反查双向解析。
 *
 * 接口形态：每层一个请求（前端按节点懒展开，多级别层次递归）：
 *   GET /dc/ci-chain?class=&name=                ← 已知 iTop class，查邻接关系
 *   GET /dc/ci-chain?deviceId=&deviceType=&deviceName= ← 槽位设备首查（解析 class+name）
 *
 * 虚拟类（非 iTop 类，仅本服务内部使用）：
 *   OsHost — Zabbix OS 层主机（物理机场景，来源平台本地 servers 表）
 *   VmOs   — 虚拟机的操作系统层 CI（iTop 里仍存成 VirtualMachine，见 vmCounterparts 注释）
 *   NetPeer — CDP 邻接设备（cipipe netlinks 拓扑未落 iTop 的设备；devid@ip 可展开）
 */
import db from '../../../models/database';
import { logger } from '../../../utils/logger';
import { itopClient } from '../../cmdb-sync/services/itopClient';
import { findDbHostsByOsHost, findDbHostsByDbServerName, osNameMatchesHost } from './zabbixDbMapService';
import { cmdbNdNeighbors, cmdbUplinkChain } from './cmdbAdjacencyService';
import {
  RE_DUP_RESIDUE,
  fieldNum,
  fieldStr,
  hardwareOsSuffix,
  isPlaceholderName,
  isStaleStatus,
  parseObjectId,
} from './ciFilters';

// ============================================================
// 类型
// ============================================================

export interface CiChainNode {
  /** iTop 类名，本地虚拟类：OsHost（Zabbix OS 层）/ NetPort（交换机端口）/ Vlan / IpAddr / Rack / Room */
  class: string;
  name: string;
  /** 与父节点（被展开节点）的关系说明 */
  relation: string;
  status?: string;
  ip?: string;
  /** 次要信息（品牌型号 / OS 家族等） */
  extra?: string;
}

/** 名字尾部的堆叠成员号：-SW1 / -SW2（大小写不敏感）。堆叠/VSS 的命名约定。 */
const STACK_MEMBER_SUFFIX = /-SW\d+$/i;

export interface CiChain {
  self: {
    class: string;
    name: string;
    status?: string;
    ip?: string;
    extra?: string;
  } | null;
  parents: CiChainNode[];
  children: CiChainNode[];
  /** itop=实时查 iTop；local=仅本地库降级；none=完全未命中 */
  source: 'itop' | 'local' | 'none';
  /** 降级/未命中说明（前端展示给用户） */
  degraded?: string;
  /** 上级三轴（网络→出口 / 存储→存储服务器 / 宿主→物理机）；仅 iTop 实时链路返回 */
  parent_dims?: CiChainParentDims;
}

/** 单条关系轴：chain 自近及远排列，root = 该轴的根源节点；missing = 数据缺口说明 */
export interface CiChainParentDim {
  chain: CiChainNode[];
  root?: CiChainNode;
  missing?: string;
}

/**
 * 上级三轴（2026-11-28 用户定则）：设备通常有三层 CI 关系，各自向上溯源——
 *   ① network：网络上下级，向上展开到出口（CDP 上联链）
 *   ② storage：存储上下级，向上展开到存储服务器（CMDB 挂载关系未采集，暂占位）
 *   ③ host：宿主上下级，向上展开到物理机（virtualhost / server_id 链）
 * 三轴之外的上联同层/机柜等归入 other 保留导航。
 */
export interface CiChainParentDims {
  network: CiChainParentDim;
  storage: CiChainParentDim;
  host: CiChainParentDim;
  other: CiChainNode[];
}

// ============================================================
// OQL 辅助
// ============================================================

/** OQL 字符串字面量转义（单引号） */
function esc(s: string): string {
  return s.replace(/'/g, "\\'");
}

/** 各类 self 查询的 output_fields（只列确认存在的字段，减少 REST 报错面）
 *  数字外键（rack_id / server_id / virtualhost_id / system_id）在前，供精确解析；
 *  对应 *_friendlyname 保留作降级与展示。 */
const SELF_FIELDS: Record<string, string> = {
  Server: 'name,status,brand_name,model_name,serialnumber,managementip,osfamily_name,rack_id,rack_id_friendlyname',
  Hypervisor: 'name,status,managementip,server_id,server_id_friendlyname',
  VirtualMachine: 'name,status,osfamily_name,managementip,virtualhost_id,virtualhost_id_friendlyname',
  // dbcluster_id / dbcluster_name：所属集群（cipipe 派生，2026-11-29）。
  // 不带这两个字段，实例的「上级链」里就看不到它在哪个集群里。
  // db_topology：拓扑形态（rac-member/standalone/local-only/unknown），
  // 让单点库在链路里也能自证身份，而不是靠「没有集群」反推。
  DBServer: 'name,status,system_id,system_id_friendlyname,dbcluster_id,dbcluster_name,db_listener_ip,db_topology',
  // 数据库集群：继承 FunctionalCI，**没有 status 字段**（不设生命周期），
  // 所以不能沿用 MIN_FIELDS 的 name,status —— status 不存在会走降级重试。
  DBCluster: 'name,listener_ip,cluster_type,description',
  // 应用服务（cipipe appdeps 静态声明）：monitored/data_layer 用于右栏标注
  // 「未监控」，host_id 找承载宿主；dbservers_list 不在 FIELD_MAP（走中间类）
  AppService: 'name,host_id,host_id_friendlyname,service_type,instance_key,monitored,source,data_layer,description',
  NetworkDevice: 'name,status,managementip,brand_name,model_name,rack_id,rack_id_friendlyname',
  StorageSystem: 'name,status,brand_name,model_name,rack_id,rack_id_friendlyname',
  PDU: 'name,status,rack_id,rack_id_friendlyname',
  UPS: 'name,status,rack_id,rack_id_friendlyname',
};

/** 兜底最小字段集（output_fields 含类不存在的字段时降级重试） */
const MIN_FIELDS = 'name,status';

/** VirtualMachine 关系判定所需字段（-VM ↔ OS 层配对要用 IP 与宿主） */
const VM_FIELDS = 'name,status,osfamily_name,managementip,virtualhost_id_friendlyname';

/** 纯 IPv4 字面量名称：Zabbix 早期按 IP 建 CI 的遗留命名 */
const PURE_IP_NAME = /^\d{1,3}(\.\d{1,3}){3}$/;

// 残渣/弃用/占位/命名的判定规则统一取自 ciFilters（2026-11-28 治理第一批），
// 不再在本文件复制正则；isStaleCiStatus 用别名保持既有调用点不变。
// 说明：链路展开的过期过滤必须在代码层做，不能写进 OQL —— iTop 的 `!=` 会把 NULL 一起排除。
const isStaleCiStatus = isStaleStatus;

interface ITopEntry {
  key: string | number;
  class: string;
  fields: Record<string, unknown>;
}

/** 按 name 查单个 CI；字段集报错时降级重试最小集 */
async function getSelf(className: string, name: string): Promise<ITopEntry | null> {
  const oql = `SELECT ${className} WHERE name = '${esc(name)}'`;
  let res = await itopClient.getObjects(className, oql, SELF_FIELDS[className] ?? MIN_FIELDS);
  if (!res.success) {
    // 降级重试：最小字段集（避免个别类缺列导致整查失败）
    res = await itopClient.getObjects(className, oql, MIN_FIELDS);
  }
  if (!res.success || !res.data) return null;
  const first = Object.values(res.data.objects)[0];
  return first ?? null;
}

/** 批量查询子/父 CI 列表（失败静默返回空——单个关系查询失败不应拖垮整层） */
async function listByOQL(className: string, oql: string, fields: string): Promise<ITopEntry[]> {
  const res = await itopClient.getObjects(className, oql, fields);
  if (!res.success || !res.data) return [];
  return Object.values(res.data.objects);
}

/**
 * 按数字外键精确取上级对象（2026-11-28 治理第一批）。
 * iTop REST 的 core/get 支持 key=<id>，直接取到唯一对象，避免同名歧义。
 * 取不到（id 为空/为 0/该类不存在该 id）返回 null，由调用方降级到友好名。
 */
async function parentById(
  cls: string,
  id: number | undefined,
  relation = '',
): Promise<CiChainNode | null> {
  if (!id) return null;
  try {
    const res = await itopClient.getObjects(cls, String(id), 'name,status,managementip');
    if (!res.success || !res.data) return null;
    const first = Object.values(res.data.objects)[0];
    if (!first) return null;
    const nm = fieldStr(first.fields, 'name');
    if (!nm) return null;
    // 占位宿主不当上级（它是「未关联」的显式标记）
    if (isPlaceholderName(nm)) return null;
    const st = normalizeStatus(fieldStr(first.fields, 'status'));
    if (isStaleCiStatus(st)) return null;
    return {
      class: first.class || cls,
      name: nm,
      relation: relation || DEFAULT_PARENT_RELATION[cls] || '上级',
      status: st,
      ip: fieldStr(first.fields, 'managementip'),
    };
  } catch {
    return null;
  }
}

/** parentById 未显式给 relation 时的默认文案 */
const DEFAULT_PARENT_RELATION: Record<string, string> = {
  Rack: '所在机柜',
  Server: '物理服务器',
  Hypervisor: '虚拟化宿主',
  FunctionalCI: '承载对象',
  VirtualMachine: '承载对象',
};

/** other 占位设备：`SELECT DatacenterDevice WHERE name=… AND finalclass != 'Server'` 反查实际类名 */
async function resolveConcreteDeviceClass(name: string): Promise<string | null> {
  const res = await itopClient.getObjects(
    'DatacenterDevice',
    `SELECT DatacenterDevice WHERE name = '${esc(name)}' AND finalclass != 'Server'`,
    'name',
  );
  if (!res.success || !res.data) return null;
  const first = Object.values(res.data.objects)[0];
  return first?.class ?? null;
}

// ============================================================
// 上级三轴构建（2026-11-28 用户定则）：
//   ① 网络轴：本机 → 上联链 → 核心/出口（CDP netlinks path_to_core）
//   ② 存储轴：本机 → 存储卷 → 存储服务器（lnkservertovolume 全空=数据未采集，先占位）
//   ③ 宿主轴：虚拟机 → 虚拟化宿主 → 物理机（virtualhost / server_id 链）
// 机器层的网络轴 = 观测到本机 IP 的交换机 + 该交换机的 CDP 上联链根源。
// ============================================================

const MISSING_STORAGE = '存储挂载关系未采集（Server↔存储卷关联数据为空，CMDB 治理入库后自动接入）——占位';

/** 网络轴：网络设备自身——沿 CMDB 的 ND↔ND 邻接逐跳上溯到核心/出口。
 *
 *  2026-11-28 架构修正：此前调 cipipe `fetchNetlinksPath` 读 CDP 观测。
 *  现读 iTop `lnkConnectableCIToNetworkDevice`（由 cipipe `netadj cdp` 写入），
 *  消费端不再直连 cipipe —— 用户定调「只能且必须只从 iTop 消费」。
 */
async function networkDimForDevice(ip: string | undefined): Promise<CiChainParentDim> {
  if (!ip) return { chain: [], missing: '无管理 IP 字段，无法定位上联链' };
  const r = await cmdbUplinkChain(ip);
  if (r.core) return { chain: [], missing: '自身为核心/出口层 —— 即网络轴的根源' };
  if (r.chain.length === 0) {
    return { chain: [], missing: 'CMDB 无上联记录（该交换机互联关系未采集，需 cipipe netadj cdp）' };
  }
  return { chain: r.chain, root: r.chain[r.chain.length - 1] };
}

/** 网络轴：机器（Server/VM/Hypervisor）= CMDB 里的接入交换机（lnkConnectableCIToNetworkDevice）。
 *
 *  2026-11-28 架构修正：此前读 cipipe netobs 观测表（违反"只消费 CMDB"），
 *  现改为读 iTop 邻接类 —— 关系由 cipipe `netadj push` 写入。
 *  交换机之间的上联链 iTop 无对应关联类，故不再逐跳展开上联（不再消费 CDP 观测）。
 */
async function networkDimForMachine(
  ciId: number | undefined,
  ip: string | undefined,
): Promise<CiChainParentDim> {
  if (!ciId) {
    return { chain: [], missing: '无 iTop 对象 id，无法查 CMDB 邻接' };
  }
  const links = await fetchItopAdjacencyFor(ciId);
  if (links.length === 0) {
    return {
      chain: [],
      missing: 'CMDB 无本机网络邻接（lnkConnectableCIToNetworkDevice）—— 需在 cipipe 执行 netadj push；虚机类无对应关联类',
    };
  }
  const chain: CiChainNode[] = [];
  for (const l of links) {
    chain.push({
      class: 'NetworkDevice',
      name: l.ndName,
      relation: l.port ? `接入交换机（${l.port}）` : '接入交换机',
      extra: `网络层 L${l.layer + 1}`,
    });
    // 沿交换机互联（CMDB 的 ND↔ND 边，CDP 已推入）继续向上直到核心/出口
    chain.push(...(await ndUplinkChain(l.id, 0)));
  }
  if (chain.length === 0) return { chain: [], missing: 'CMDB 邻接无法解析到交换机对象' };
  return { chain, root: chain[chain.length - 1] };
}

/** 交换机向上链（CMDB ND↔ND 边，最多 6 跳防环） */
async function ndUplinkChain(ndId: number, depth: number): Promise<CiChainNode[]> {
  if (depth >= 6) return [];
  let ups: { id: number; name: string; port: string }[] = [];
  try {
    const res = await itopClient.getObjects<Record<string, unknown>>(
      'lnkConnectableCIToNetworkDevice',
      `SELECT lnkConnectableCIToNetworkDevice WHERE connectableci_id = ${ndId}`,
      'networkdevice_id,networkdevice_id_friendlyname,network_port',
    );
    if (res.success && res.data) {
      for (const e of Object.values(res.data.objects)) {
        const nm = fieldStr(e.fields, 'networkdevice_id_friendlyname');
        const upId = fieldNum(e.fields, 'networkdevice_id');
        if (!nm || !upId) continue;
        ups.push({ id: upId, name: nm, port: fieldStr(e.fields, 'network_port') ?? '' });
      }
    }
  } catch {
    return [];
  }
  const out: CiChainNode[] = [];
  for (const u of ups) {
    out.push({
      class: 'NetworkDevice',
      name: u.name,
      relation: u.port ? `上联交换机（${u.port}）` : '上联交换机',
    });
    out.push(...(await ndUplinkChain(u.id, depth + 1)));
    break; // 上联取第一条路径即可，避免多路上联造成链爆炸
  }
  return out;
}

/** 按主机 CI id 查 CMDB 网络邻接（只读 iTop） */
async function fetchItopAdjacencyFor(
  ciId: number,
): Promise<{ id: number; ndName: string; port: string; layer: number }[]> {
  try {
    const res = await itopClient.getObjects<Record<string, unknown>>(
      'lnkConnectableCIToNetworkDevice',
      `SELECT lnkConnectableCIToNetworkDevice WHERE connectableci_id = ${ciId}`,
      'networkdevice_id,networkdevice_id_friendlyname,network_port',
    );
    if (!res.success || !res.data) return [];
    const out: { id: number; ndName: string; port: string; layer: number }[] = [];
    for (const e of Object.values(res.data.objects)) {
      const nd = fieldStr(e.fields, 'networkdevice_id_friendlyname');
      const id = fieldNum(e.fields, 'networkdevice_id');
      if (!nd || !id) continue;
      out.push({
        id,
        ndName: nd,
        port: fieldStr(e.fields, 'network_port') ?? '',
        layer: await ndLayerOf(id),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** 交换机层级：无上联者为核心/出口（0），否则逐跳递增（最多 6 跳） */
async function ndLayerOf(ndId: number, depth = 0, seen = new Set<number>()): Promise<number> {
  if (depth >= 6 || seen.has(ndId)) return 0;
  seen.add(ndId);
  try {
    const res = await itopClient.getObjects<Record<string, unknown>>(
      'lnkConnectableCIToNetworkDevice',
      `SELECT lnkConnectableCIToNetworkDevice WHERE connectableci_id = ${ndId}`,
      'networkdevice_id',
    );
    if (!res.success || !res.data) return 0;
    const ups = Object.values(res.data.objects)
      .map(e => fieldNum(e.fields, 'networkdevice_id'))
      .filter((v): v is number => !!v);
    if (ups.length === 0) return 0;
    return 1 + Math.max(...await Promise.all(ups.map(u => ndLayerOf(u, depth + 1, seen))));
  } catch {
    return 0;
  }
}

/** 宿主轴：VM→宿主→物理机 / Hypervisor→物理机 / Server=根源 / DBServer=承载链。 */
async function hostDim(selfClass: string, f: Record<string, unknown>, name: string): Promise<CiChainParentDim> {
  if (selfClass === 'VirtualMachine') {
    const hv = fieldStr(f, 'virtualhost_id_friendlyname');
    if (!hv || isPlaceholderName(hv)) {
      return { chain: [], missing: '未关联虚拟化宿主（virtualhost_id 为空/占位）—— CMDB 建立关联后自动入链' };
    }
    const chain: CiChainNode[] = [{ class: 'Hypervisor', name: hv, relation: '虚拟化宿主' }];
    // 宿主轴根源：宿主所挂的物理机（Hypervisor.server_id）
    const hvRows = await listByOQL('Hypervisor', `SELECT Hypervisor WHERE name = '${esc(hv)}'`, 'name,server_id_friendlyname');
    const hostName = hvRows.length ? fieldStr(hvRows[0].fields, 'server_id_friendlyname') : undefined;
    if (hostName && !isPlaceholderName(hostName)) {
      chain.push({ class: 'Server', name: hostName, relation: '物理服务器（宿主轴根源）' });
    }
    return { chain, root: chain[chain.length - 1] };
  }
  if (selfClass === 'Hypervisor') {
    const host = fieldStr(f, 'server_id_friendlyname');
    if (!host) return { chain: [], missing: '未关联物理服务器（server_id 为空）—— CMDB 治理后自动入链' };
    const chain: CiChainNode[] = [{ class: 'Server', name: host, relation: '物理服务器（宿主轴根源）' }];
    return { chain, root: chain[0] };
  }
  if (selfClass === 'Server') {
    return { chain: [], missing: '自身为物理机 —— 即宿主轴的根源' };
  }
  if (selfClass === 'DBServer') {
    // DB 实例由 OS 层/物理机承载（system_id + gv$instance 派生）；承载硬件 Server 即根源
    const chain: CiChainNode[] = [];
    let root: CiChainNode | undefined;
    const host = fieldStr(f, 'system_id_friendlyname');
    if (host && !isPlaceholderName(host)) chain.push({ class: 'FunctionalCI', name: host, relation: '承载对象' });
    // 所属集群（2026-11-29）：RAC 的 SCAN IP 是一组节点共享的入口地址，
    // 实例自身看不出「同集群还有哪些库、在哪台机器上」，必须能跳到集群对象。
    const cluster = fieldStr(f, 'dbcluster_name');
    if (cluster) chain.push({ class: 'DBCluster', name: cluster, relation: '所属集群' });
    try {
      for (const p of await dbServerOsParents(name)) {
        chain.push(p);
        if (p.class === 'Server') root = p;
      }
    } catch (err) {
      logger.warn(`ciChain hostDim dbServerOsParents failed for ${name}: ${(err as Error).message}`);
    }
    return chain.length ? { chain, root } : { chain: [], missing: '未关联承载对象（system_id 为空/占位）' };
  }
  if (selfClass === 'StorageSystem') {
    return { chain: [], missing: '存储系统无宿主关系' };
  }
  return { chain: [], missing: '物理设备无宿主关系' };
}

/** 存储轴：数据未采集，一律占位（StorageSystem 自身即根源）。 */
function storageDim(selfClass: string): CiChainParentDim {
  if (selfClass === 'StorageSystem') return { chain: [], missing: '自身为存储系统 —— 即存储轴的根源' };
  return { chain: [], missing: MISSING_STORAGE };
}

// ============================================================
// 关系定义：每类的父/子 OQL
// ============================================================

interface RelationQuery {
  className: string;
  relation: string;
  oql: (name: string) => string;
  fields: string;
}

/**
 * DBServer 残渣过滤（代码层，不能放 OQL）：
 * iTop OQL 的 `!=` 会把 status 未设置（NULL）的行一并排除，而新同步 CI status 恰好是 NULL，
 * 所以无法用 OQL 表达「非 inactive 且含 NULL」，必须在结果集里剔除。
 * 残渣来源：Zabbix 主机改名 DB-ORA-* 后旧命名 CI 已标 inactive。
 */
function isStaleDbServer(status: string | null | undefined): boolean {
  const s = (status ?? '').trim().toLowerCase();
  return s === 'inactive' || s === 'obsolete';
}

/** 下层（children）关系查询表 */
const CHILDREN_QUERIES: Record<string, RelationQuery[]> = {
  Server: [
    { className: 'Hypervisor', relation: '虚拟化宿主', oql: n => `SELECT Hypervisor WHERE server_id_friendlyname = '${esc(n)}'`, fields: 'name,status,managementip' },
    { className: 'VirtualMachine', relation: '直挂虚拟机', oql: n => `SELECT VirtualMachine WHERE virtualhost_id_friendlyname = '${esc(n)}'`, fields: 'name,status,osfamily_name,managementip' },
    { className: 'DBServer', relation: '数据库实例', oql: n => `SELECT DBServer WHERE system_id_friendlyname = '${esc(n)}'`, fields: 'name,status' },
    // 应用服务（kkv-3.2.16）：宿主上跑的静态声明服务。服务不占机柜容量，
    // 只是「这台机器上有这些应用」；未纳管的服务也要能看见。
    { className: 'AppService', relation: '运行的服务', oql: n => `SELECT AppService WHERE host_id_friendlyname = '${esc(n)}'`, fields: 'name,monitored,source,data_layer,service_type' },
  ],
  Hypervisor: [
    { className: 'VirtualMachine', relation: '虚拟机', oql: n => `SELECT VirtualMachine WHERE virtualhost_id_friendlyname = '${esc(n)}'`, fields: 'name,status,osfamily_name,managementip' },
  ],
  VirtualMachine: [
    { className: 'DBServer', relation: '数据库实例', oql: n => `SELECT DBServer WHERE system_id_friendlyname = '${esc(n)}'`, fields: 'name,status' },
  ],
  // 数据库集群：成员实例 = 把该集群当 dbcluster_id 的那些 DBServer。
  // 实例的宿主（system_id_friendlyname）一并取回，展开时能直接看出
  // 「这个入口下有 12 个库、分布在 zydb51/zydb52 两台机器」（2026-11-29）
  DBCluster: [
    {
      className: 'DBServer',
      relation: '成员实例',
      oql: n => `SELECT DBServer WHERE dbcluster_id_friendlyname = '${esc(n)}'`,
      fields: 'name,status,managementip,system_id_friendlyname,db_listener_ip',
    },
  ],
  // 应用服务 → 所连数据库（多对多，经 AppServiceUsesDB 中间类）。
  // 一条服务声明可连多库；依赖不占容量、不计层级深度。
  AppService: [
    {
      className: 'DBServer',
      relation: '连接数据库',
      // iTop OQL 支持 JOIN 中间类；用 appservice_name（ExternalField）放宽匹配
      oql: n => `SELECT DBServer AS d JOIN AppServiceUsesDB AS l ON l.dbserver_id = d.id `
        + `WHERE l.appservice_name = '${esc(n)}'`,
      fields: 'name,status,db_listener_ip,db_topology',
    },
  ],
};

/** rack 挂载类（DatacenterDevice 子类）共用的父关系：所在机柜 */
function rackParent(rackName?: string): CiChainNode[] {
  if (!rackName) return [];
  return [{ class: 'Rack', name: rackName, relation: '所在机柜' }];
}

// ============================================================
// 本地 OS 层（Zabbix agent 主机）— servers 表
// ============================================================

interface LocalServerRow {
  id: string;
  name: string;
  ip_address: string | null;
  os: string | null;
}

/**
 * 硬件服务器 → OS 层主机（本地反查）
 * 硬件命名 svr-MGMT-{带外IP}-{OS名}：OS 主机名是硬件名的 `-` 后缀段。
 * OS 行命名规范（2026-11-25 定稿）：svr-<hostname>-<备注>（svr-obdb02-197 / svr-ctdbdc01-BO），
 * 兼容裸主机名与旧世代「-数字尾巴」行（obdb02-197）。
 */
function localOsChildren(serverName: string): CiChainNode[] {
  if (!/^svr-/i.test(serverName)) return [];
  const suffix = hardwareOsSuffix(serverName);
  if (!suffix) return [];
  const rows = db
    .prepare(
      `SELECT id, name, ip_address, os FROM servers
       WHERE (instr(?, '-' || name) > 0 OR name LIKE ? || '-%' OR name LIKE 'svr-' || ? || '-%')
         AND length(name) >= 3 AND name NOT LIKE 'svr-MGMT-%'
         AND name NOT LIKE 'svr-iLo-%' AND name NOT LIKE 'svr-idrac-%'
         AND name NOT LIKE 'svr-bmc-%' AND name NOT LIKE 'svr-imm-%'
       LIMIT 20`,
    )
    .all(serverName, suffix, suffix) as LocalServerRow[];
  // 同名重复行去重（本地表存在同名多行），保留信息最全的一条
  const byName = new Map<string, CiChainNode>();
  for (const r of rows) {
    const matched = serverName.includes(`-${r.name}`) || osNameMatchesHost(r.name, suffix);
    if (!matched || byName.has(r.name)) continue;
    byName.set(r.name, {
      class: 'OsHost',
      name: r.name,
      relation: '操作系统层（Zabbix）',
      ip: r.ip_address ?? undefined,
      extra: r.os || undefined,
    });
  }
  return [...byName.values()];
}

/**
 * OS 层主机 → 硬件服务器（本地反查，BMC 命名约定）
 * OS 行命名 svr-<hostname>-<备注>：剥 svr- 前缀后剩余段需等于硬件后缀或以其为前缀。
 */
function localHardwareParents(osName: string): CiChainNode[] {
  const rows = db
    .prepare(
      `SELECT id, name FROM servers
       WHERE name LIKE 'svr-MGMT-%' OR name LIKE 'svr-iLo-%'
          OR name LIKE 'svr-idrac-%' OR name LIKE 'svr-bmc-%' OR name LIKE 'svr-imm-%'`,
    )
    .all() as { id: string; name: string }[];
  const seen = new Set<string>();
  const out: CiChainNode[] = [];
  for (const r of rows) {
    const m = r.name.match(/^svr-(?:MGMT|iLo|idrac|bmc|imm)-[\d.]+-(.+)$/i);
    if (!m || !osNameMatchesHost(osName, m[1])) continue;
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    out.push({ class: 'Server', name: r.name, relation: '承载硬件' });
    if (out.length >= 3) break;
  }
  return out;
}

// ============================================================
// 主入口
// ============================================================

/** iTop status 枚举 → 展示用语义（production/active 在用，obsolete 已下线） */
function normalizeStatus(s?: string): string | undefined {
  return s?.trim() || undefined;
}

export async function getCiChain(params: {
  class?: string;
  name?: string;
  deviceId?: string;
  deviceType?: string;
  deviceName?: string;
}): Promise<CiChain> {
  // ── 1. 解析目标 CI（槽位设备首查路径） ──
  let className = params.class?.trim();
  let name = params.name?.trim();

  if (!className || !name) {
    const resolved = resolveSlotDevice(params.deviceType ?? '', params.deviceId ?? '', params.deviceName ?? '');
    className = resolved.class;
    name = resolved.name;
    if (!name) {
      return { self: null, parents: [], children: [], source: 'none', degraded: '设备未落库且无名称，无法解析 CI' };
    }
  }

  // ── 2. 本地虚拟类分支（不查 iTop 实体类） ──
  if (className === 'OsHost') {
    return osHostChain(name);
  }
  // VmOs：虚拟机的操作系统层 CI（iTop 里存成 VirtualMachine，语义是 OS）
  if (className === 'VmOs') {
    return vmOsChain(name);
  }
  // 网络侧虚拟类（NetPort/Vlan/NetPeer/IpAddr）已随 cipipe 依赖一并移除：
  // 这些节点表达的是 ARP/CDP 运行态观测，不属于 CMDB 配置关系。
  if (className === 'StackGroup') {
    // 虚拟类：交换机堆叠/VSS 组（2026-12-03）。
    // 为什么需要它：两台物理成员各占一个 U，但逻辑上是**一台**交换机。
    // CMDB 看板如果在机柜下平铺两个成员，看不出它们是一组；
    // 这里把成员折叠到组节点下，点组才展开成员（用户选定的 B 方案）。
    return stackGroupChain(name);
  }
  if (className === 'Rack') {
    // 机柜展开设备（2026-12-03）：以前这里直接 children: []，
    // CMDB 看板点开机柜永远看不到柜内设备，静态声明的设备更是无从发现。
    return rackChain(name);
  }
  if (className === 'Room') {
    return rackRoomChain(className, name);
  }
  // other 占位设备：按名称在 DatacenterDevice（排除 Server 子类）反查实际 finalclass，再按具体类查链
  if (className === 'DatacenterDevice') {
    const concrete = await resolveConcreteDeviceClass(name);
    if (!concrete) {
      return { self: null, parents: [], children: [], source: 'none', degraded: `iTop 中未找到「${name}」对应的数据中心设备` };
    }
    className = concrete;
  }

  // ── 3. iTop 实时查询 ──
  if (!itopClient.isConfigured()) {
    return localFallback(name);
  }

  let self = await getSelf(className, name);
  if (!self && (className === 'NetworkDevice' || className === 'Server')) {
    // 2026-12-03：平台把 StorageSystem 等数据中心设备也塞进 network_devices，
    // 槽位类型标成 network_device。按 NetworkDevice 去 iTop 查必然落空，
    // 于是整格解析失败、看板上那格显示为空（实测静态声明的 NCS4250 就是这样）。
    // 这里按名字在 DatacenterDevice 里反查真实类再查一次。
    const concrete = await resolveConcreteDeviceClass(name);
    if (concrete && concrete !== className) {
      logger.warn(`[ci-chain] ${className} 未命中，按名称反查为 ${concrete}: ${name}`);
      className = concrete;
      self = await getSelf(className, name);
    }
  }
  if (!self) {
    return {
      self: null,
      parents: [],
      children: [],
      source: 'none',
      degraded: `iTop 中未找到 ${className}「${name}」（可能未同步或已下线）`,
    };
  }

  const f = self.fields;
  const selfIp = fieldStr(f, 'managementip');
  const selfExtraParts = [fieldStr(f, 'brand_name'), fieldStr(f, 'model_name'), fieldStr(f, 'osfamily_name')]
    .filter(Boolean)
    .join(' / ');
  const serial = fieldStr(f, 'serialnumber');
  const selfExtra = [selfExtraParts, serial ? `SN: ${serial}` : ''].filter(Boolean).join(' · ') || undefined;

  const parents: CiChainNode[] = [];
  const children: CiChainNode[] = [];

  // 父关系：数字外键精确解析优先，友好名降级兜底（2026-11-28 治理第一批）
  // 逐台展开此前完全依赖 `*_id_friendlyname` 文本，同名对象（如 svr-iLo-10.240.0.112
  // 存在 -fish / -fssc-Vmware 两份）会选错上级。iTop REST 的 core/get 支持 key=<id>
  // 直接取对象，因此改为：有数字外键就按 id 精确取；取不到才用友好名。
  switch (self.class) {
    case 'Server':
    case 'NetworkDevice':
    case 'StorageSystem':
    case 'PDU':
    case 'UPS': {
      const rack = await parentById('Rack', fieldNum(f, 'rack_id'));
      if (rack) parents.push(rack);
      else parents.push(...rackParent(fieldStr(f, 'rack_id_friendlyname')));
      break;
    }
    case 'Hypervisor': {
      const host = await parentById('Server', fieldNum(f, 'server_id'));
      if (host) parents.push(host);
      else {
        const nm = fieldStr(f, 'server_id_friendlyname');
        if (nm) parents.push({ class: 'Server', name: nm, relation: '物理服务器' });
      }
      break;
    }
    case 'VirtualMachine': {
      // 占位宿主不展示——网络落地视角下 parents 是唯一的宿主导航入口，
      // 假宿主会把用户带进死胡同
      const hv = await parentById('Hypervisor', fieldNum(f, 'virtualhost_id'));
      if (hv) parents.push(hv);
      else {
        const nm = fieldStr(f, 'virtualhost_id_friendlyname');
        if (nm && !isPlaceholderName(nm)) {
          parents.push({ class: 'Hypervisor', name: nm, relation: '虚拟化宿主' });
        }
      }
      break;
    }
    case 'DBServer': {
      // 承载对象可能是物理机或虚拟机：按 id 依次试两个类
      let carrier = await parentById('Server', fieldNum(f, 'system_id'), '承载对象');
      if (!carrier) carrier = await parentById('VirtualMachine', fieldNum(f, 'system_id'), '承载对象');
      if (carrier) parents.push(carrier);
      else {
        // 占位符（未关联的 DBServer 全部指向 ZBX-DB-Host-Unassigned）不展示
        const nm = fieldStr(f, 'system_id_friendlyname');
        if (nm && !isPlaceholderName(nm)) {
          parents.push({ class: 'FunctionalCI', name: nm, relation: '承载对象' });
        }
      }
      // Zabbix gv$instance 派生：DBServer → 其 RAC 全部 OS 节点（跨集群实例）
      try {
        parents.push(...(await dbServerOsParents(name)));
      } catch (err) {
        logger.warn(`ciChain dbServerOsParents failed for ${name}: ${(err as Error).message}`);
      }
      // 所属集群（2026-11-29）：一个 RAC 集群下常有一二十个库，
      // 单看实例看不到「同集群还有谁」。数字外键优先，名称兜底。
      {
        const cid = fieldNum(f, 'dbcluster_id');
        const cluster = cid ? await parentById('DBCluster', cid, '所属集群') : null;
        if (cluster) parents.push(cluster);
        else {
          const cn = fieldStr(f, 'dbcluster_name');
          if (cn) parents.push({ class: 'DBCluster', name: cn, relation: '所属集群' });
        }
      }
      break;
    }
    case 'AppService': {
      // 应用服务（kkv-3.2.16）：承载父 = host_id 指向的 Server。
      // 服务不是机柜实体，不占容量；只是「跑在这台机器上」。
      const hostId = fieldNum(f, 'host_id');
      let host = hostId ? await parentById('Server', hostId, '运行在') : null;
      if (!host) {
        const hn = fieldStr(f, 'host_id_friendlyname');
        if (hn) host = { class: 'Server', name: hn, relation: '运行在' };
      }
      if (host) parents.push(host);
      break;
    }
    default:
      break;
  }

  // 子关系（OQL 反查）
  for (const q of CHILDREN_QUERIES[self.class] ?? []) {
    const rows = await listByOQL(q.className, q.oql(name), q.fields);
    for (const r of rows) {
      const st = normalizeStatus(fieldStr(r.fields, 'status'));
      const nm = fieldStr(r.fields, 'name') ?? String(r.key);
      // 残渣过滤：DBServer 旧命名（Zabbix 改名前）与 __DUP 同步残渣（含 VM/
      // Hypervisor 层，如 VR-SSAPP18__DUP_VIRTUALMACHINE_2031）不进链路
      if (r.class === 'DBServer' && isStaleDbServer(st)) continue;
      if (r.class === 'VirtualMachine' || r.class === 'Hypervisor') {
        if (isStaleCiStatus(st) || RE_DUP_RESIDUE.test(nm)) continue;
      }
      children.push({
        class: r.class,
        name: nm,
        relation: q.relation,
        status: st,
        // DBServer 没有 managementip，退回监听地址（运维认的那个地址）
        ip: fieldStr(r.fields, 'managementip') ?? fieldStr(r.fields, 'db_listener_ip'),
        extra: fieldStr(r.fields, 'osfamily_name') ?? fieldStr(r.fields, 'service_type'),
      });
    }
  }

  // 硬件服务器追加本地 OS 层（Zabbix agent 主机，iTop 不独立建 CI）
  if (self.class === 'Server') {
    children.push(...localOsChildren(name));
  }

  // 网络设备：设备 → 端口/VLAN → 下一节点 递归展开（2026-11-27 用户定则）
  // 端口/VLAN 数据两个来源：① iTop PhysicalInterface（CMDB 权威，交换机侧
  // 端口同步上线前多为空）② cipipe netobs ARP 邻接（观测态，已裁决）。
  if (self.class === 'NetworkDevice') {
    // ① iTop 本机端口（CMDB 权威）
    const piRows = await listByOQL(
      'PhysicalInterface',
      `SELECT PhysicalInterface WHERE connectableci_id_friendlyname = '${esc(name)}'`,
      'name,description',
    );
    for (const r of piRows) {
      const n = fieldStr(r.fields, 'name') ?? String(r.key);
      children.push({
        class: 'PhysicalInterface',
        name: n,
        relation: '本机端口（CMDB）',
        extra: fieldStr(r.fields, 'description'),
      });
    }
    // ② 交换机邻接（CMDB）：上联/下联交换机 + 接入本机的终端
    //    ARP 端口/VLAN 虚拟节点已移除 —— 那是运行态观测，按架构定位总纲不进
    //    CMDB，消费端也不该出现（2026-11-28 用户定调只从 iTop 消费）。
    const host = selfIp || name;
    try {
      const cdp = await cdpPeerNodes(host);
      const seenCdp = new Set(children.map(c => `${c.class}:${c.name}`));
      for (const c of cdp.children) {
        const k = `${c.class}:${c.name}`;
        if (!seenCdp.has(k)) { seenCdp.add(k); children.push(c); }
      }
      parents.push(...cdp.parents);
    } catch (err) {
      logger.warn(`ciChain cdpPeerNodes failed for ${name}: ${(err as Error).message}`);
    }
  }

  // 虚拟机的「另一层」关联（v3.21）：
  // iTop 里同一台虚拟机常有两个 CI ——
  //   虚拟化层 = vCenter 发现对象，可见名 {vCenter名}-VM，通常 production
  //   操作系统层 = Zabbix agent 采集主机，名 VS-/VR- 前缀或历史遗留的纯 IP 名
  // 关联键两条并行：① 名称（-VM 后缀互为对端，最高优先）② managementip。
  // 名称必须并行：实测有 -VM 的 managementip 为空（vCenter 未采到 guest IP，
  // 如 VS-finedb-VM），纯 IP 匹配会整条断开。
  // 展示语义：从 -VM 下钻得到的是「操作系统」（class=VmOs），不是又一层虚拟机；
  // 从 OS 层回看才是「虚拟化对象」（class=VirtualMachine）。
  if (self.class === 'VirtualMachine') {
    const selfIsVmLayer = /-VM$/i.test(name);
    try {
      const counterparts = await vmCounterparts(name, selfIp);
      for (const r of counterparts) {
        const other = fieldStr(r.fields, 'name') ?? String(r.key);
        children.push({
          class: selfIsVmLayer ? 'VmOs' : 'VirtualMachine',
          name: other,
          relation: selfIsVmLayer ? '操作系统' : '虚拟化对象',
          status: normalizeStatus(fieldStr(r.fields, 'status')),
          ip: fieldStr(r.fields, 'managementip'),
          extra: fieldStr(r.fields, 'osfamily_name'),
        });
      }
    } catch (err) {
      logger.warn(`ciChain vmCounterparts failed for ${name}: ${(err as Error).message}`);
    }
    // 本身已是 OS 层（非 -VM）：数据库实例直接挂在这一层（含同 IP 别名归并）
    if (!selfIsVmLayer) {
      try {
        const seen = new Set(children.map(c => `${c.class}:${c.name}`));
        for (const c of await vmOsDbChildren(name, selfIp)) {
          const k = `${c.class}:${c.name}`;
          if (!seen.has(k)) { seen.add(k); children.push(c); }
        }
      } catch (err) {
        logger.warn(`ciChain vmOsDbChildren failed for ${name}: ${(err as Error).message}`);
      }
    } else {
      // 虚拟化层（-VM）补 DB 反查（2026-11-28 网络落地断链修复）：
      // 多数 VM 在 iTop 只有 -VM 对象、OS 层 CI 不存在（如 VR-SSAPP18），
      // 但 DBServer.system_id_friendlyname 存的是友好名文本，可直接挂基础名
      // 或被 gv$instance（Zabbix）按主机名派生命中——不要求 OS 层 CI 真实存在。
      try {
        const base = name.replace(/-VM$/i, '');
        const seen = new Set(children.map(c => `${c.class}:${c.name}`));
        for (const c of await vmOsDbChildren(base, selfIp)) {
          const k = `${c.class}:${c.name}`;
          if (!seen.has(k)) { seen.add(k); children.push(c); }
        }
      } catch (err) {
        logger.warn(`ciChain vmOsDbChildren(base) failed for ${name}: ${(err as Error).message}`);
      }
    }
  }

  // 机器层节点（网络落地终点）children 为空时明示数据缺口：展开能力已尽力，
  // 剩余空白来自 CMDB 关联未建立，治理建立后自动入链（2026-11-28）
  let emptyMachineHint: string | undefined;
  if (children.length === 0) {
    if (self.class === 'Server') {
      emptyMachineHint = '未关联虚拟化宿主/虚拟机/数据库实例/OS 层 CI —— 数据缺口（CMDB 建立关联后自动入链）';
    } else if (self.class === 'VirtualMachine' && /-VM$/i.test(name)
               && parents.some(p => p.class === 'Hypervisor')) {
      emptyMachineHint = '无 OS 层 CI 与数据库实例关联（OS 层 CI 缺失，-VM 对象即代表本机）；可从上级虚拟化宿主继续展开';
    }
  }

  // 上级三轴（2026-11-28 用户定则）：网络→出口 / 存储→存储服务器 / 宿主→物理机。
  // 单轴失败不拖垮整层；三轴覆盖不到的 parents（CDP 互联/机柜）归入 other 保留导航。
  let parent_dims: CiChainParentDims | undefined;
  try {
    const selfId = parseObjectId(self.key);
    const [network, host] = await Promise.all([
      self.class === 'NetworkDevice'
        ? networkDimForDevice(selfIp)
        : networkDimForMachine(selfId, selfIp),
      hostDim(self.class, f, name),
    ]);
    const rack = parents.filter(p => p.class === 'Rack');
    const coveredNames = new Set<string>();
    const coveredIps = new Set<string>();
    for (const n of [...network.chain, ...host.chain, ...rack]) {
      coveredNames.add(`${n.class}:${n.name}`);
      if (n.ip) coveredIps.add(n.ip);
    }
    const other: CiChainNode[] = [];
    for (const p of parents) {
      if (coveredNames.has(`${p.class}:${p.name}`)) continue;
      // CDP 上联一跳已被网络轴完整链覆盖（名字是 iTop 名 vs CDP 名，按 IP 去重）
      if (p.ip && coveredIps.has(p.ip)) continue;
      if (/上联/.test(p.relation) && p.class === 'NetworkDevice') continue;
      coveredNames.add(`${p.class}:${p.name}`);
      other.push(p);
    }
    parent_dims = { network, storage: storageDim(self.class), host, other };
  } catch (err) {
    logger.warn(`ciChain parent_dims failed for ${name}: ${(err as Error).message}`);
  }

  return {
    self: { class: self.class, name: fieldStr(f, 'name') ?? name, status: normalizeStatus(fieldStr(f, 'status')), ip: selfIp, extra: selfExtra },
    parents,
    children,
    source: 'itop',
    degraded: emptyMachineHint,
    parent_dims,
  };
}

// ============================================================
// 网络邻接链路（设备 → 端口/VLAN → 下一节点）
// 数据源：cipipe netobs（ARP 观测 + 计算层优先裁决）；虚拟类 NetPort/Vlan/IpAddr
// 名称编码：`<端口或vid>@<交换机host>` —— 展开请求只携带 class+name，host 必须内嵌
// ============================================================

const NETOBS_KEY_RE = /^([^@]+)@(.+)$/;

/** 解码 `x@host` 编码；非法形态返回 null */
function decodeNetobsKey(name: string): { key: string; host: string } | null {
  const m = name.match(NETOBS_KEY_RE);
  return m ? { key: m[1], host: m[2] } : null;
}

/** iTop VLAN vlan_tag → description（命名对照，一次拉全量缓存调用内使用） */
async function vlanDescriptions(): Promise<Map<string, string>> {
  const rows = await listByOQL('VLAN', 'SELECT VLAN', 'vlan_tag,description');
  const m = new Map<string, string>();
  for (const r of rows) {
    const tag = fieldStr(r.fields, 'vlan_tag');
    const desc = fieldStr(r.fields, 'description');
    if (tag && desc) m.set(tag, desc);
  }
  return m;
}



// ============================================================
// CDP 网络链路层级（设备级邻接：接入 → 汇聚 → 核心 → 出口）
// 数据源：cipipe netlinks（CDP 邻居发现 + BFS 分层，核心种子 layer=0）。
// 设备级边只统计两端都参与 CDP 采集的设备；单侧观测（对端未纳管）作
// NetPeer 叶子节点。iTop 已建 CI 的对端映射为 NetworkDevice 继续递归展开。
// ============================================================

/** 从 cipipe 边端口明细中提取两端端口名（"a[p1] -> b[p2]" → "p1 ⇄ p2"） */
function extractPortPair(entry: string): string {
  const parts = [...entry.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
  return parts.length >= 2 ? `${parts[0]} ⇄ ${parts[1]}` : entry;
}

/** 按 managementip 批量查 iTop NetworkDevice（peer_ip → CI 名映射） */
async function networkDeviceNamesByIps(ips: string[]): Promise<Map<string, string>> {
  if (ips.length === 0 || !itopClient.isConfigured()) return new Map();
  const oql = `SELECT NetworkDevice WHERE ${ips.map(ip => `managementip = '${esc(ip)}'`).join(' OR ')}`;
  const rows = await listByOQL('NetworkDevice', oql, 'name,managementip');
  const m = new Map<string, string>();
  for (const r of rows) {
    const ip = fieldStr(r.fields, 'managementip');
    const n = fieldStr(r.fields, 'name');
    // __DUP 同步残渣（如 10.240.22.254__DUP_NETWORKDEVICE_1299，与本体同 IP）
    // 不作映射目标：映射失败时对端回退为 NetPeer（devid@ip），语义仍正确
    if (ip && n && !RE_DUP_RESIDUE.test(n)) m.set(ip, n);
  }
  return m;
}

/**
 * 某交换机的邻接（CMDB）：上联 → parents，下联 + 接入终端 → children。
 *
 * 2026-11-28 架构修正：此前读 cipipe `fetchNetlinksTopology`（CDP 观测 +
 * BFS 分层）。现读 iTop `lnkConnectableCIToNetworkDevice` —— 互联关系由
 * cipipe `netadj cdp` 写入，层级由本端按「无上联者=层 0」递归算出。
 */
async function cdpPeerNodes(selfIp: string): Promise<{ children: CiChainNode[]; parents: CiChainNode[] }> {
  const children: CiChainNode[] = [];
  const parents: CiChainNode[] = [];
  if (!selfIp) return { children, parents };

  const nb = await cmdbNdNeighbors(selfIp).catch((err: unknown) => {
    logger.warn(`ciChain: CMDB 邻接读取失败 ${(err as Error).message}`);
    return { upstream: [], downstream: [], attached: [] };
  });

  for (const u of nb.upstream) {
    parents.push({
      class: 'NetworkDevice',
      name: u.name,
      relation: `上联交换机（L${u.layer ?? 0}）`,
      extra: `网络层级 L${u.layer ?? 0}`,
    });
  }
  for (const d of nb.downstream) {
    children.push({
      class: 'NetworkDevice',
      name: d.name,
      relation: `下联交换机（L${d.layer ?? 0}）`,
      extra: `网络层级 L${d.layer ?? 0}`,
    });
  }
  // 接入的终端设备（Server 等）也作为下联展示，端口来自 CMDB
  for (const a of nb.attached.slice(0, 30)) {
    children.push({
      class: 'Server',
      name: a.name,
      relation: a.port ? `接入端口（${a.port}）` : '接入本机',
    });
  }
  return { children, parents };
}




// ============================================================
// 槽位设备 → iTop CI 解析
// ============================================================

function resolveSlotDevice(deviceType: string, deviceId: string, deviceName: string): { class: string; name: string } {
  switch (deviceType) {
    case 'server': {
      const row = deviceId
        ? (db.prepare('SELECT name FROM servers WHERE id = ?').get(deviceId) as { name: string } | undefined)
        : undefined;
      return { class: 'Server', name: row?.name || deviceName };
    }
    case 'network_device': {
      const row = deviceId
        ? (db.prepare('SELECT name FROM network_devices WHERE id = ?').get(deviceId) as { name: string } | undefined)
        : undefined;
      return { class: 'NetworkDevice', name: row?.name || deviceName };
    }
    case 'pdu':
    case 'ups': {
      const row = deviceId
        ? (db.prepare('SELECT name FROM dc_pdus WHERE id = ?').get(deviceId) as { name: string } | undefined)
        : undefined;
      return { class: deviceType === 'ups' ? 'UPS' : 'PDU', name: row?.name || deviceName };
    }
    default: {
      // other（存储/无 IP 占位设备）：iTop 侧按名称反查 DatacenterDevice（排除 Server 子类），取实际 finalclass
      return { class: 'DatacenterDevice', name: deviceName || deviceId };
    }
  }
}

// ============================================================
// DB 层派生（Zabbix gv$instance → iTop DBServer）
// ============================================================

/**
 * OS 层节点 → 数据库实例（children）
 * Zabbix gv_instance_map 中 host_name 命中该节点的 DB 主机，
 * 反查 iTop 中名称包含 DB 主机技术名或可见名的 DBServer CI
 * （技术名如 CPCNRTN ⊂ DB-ORA-10-CPCNRTN；可见名兜底如 DB-ORA-OBDB-ODBC ⊂ OBCP）。
 */
async function osDbInstanceChildren(osName: string): Promise<CiChainNode[]> {
  const dbHosts = await findDbHostsByOsHost(osName);
  if (dbHosts.length === 0) return [];
  const conds = new Set<string>();
  for (const m of dbHosts) {
    conds.add(`name LIKE '%${esc(m.zhost)}%'`);
    if (m.zname && m.zname !== m.zhost) conds.add(`name LIKE '%${esc(m.zname)}%'`);
  }
  const rows = await listByOQL('DBServer', `SELECT DBServer WHERE ${[...conds].join(' OR ')}`, 'name,status');
  const byName = new Map<string, CiChainNode>();
  for (const m of dbHosts) {
    const instances = m.instances.map(i => i.instance_name).join('/');
    const zhost = m.zhost.toLowerCase();
    const zname = m.zname?.toLowerCase();
    for (const r of rows) {
      const dbsName = fieldStr(r.fields, 'name') ?? String(r.key);
      const n = dbsName.toLowerCase();
      if (!(zname && n.includes(zname)) && !n.includes(zhost)) continue;
      if (isStaleDbServer(fieldStr(r.fields, 'status'))) continue;
      if (!byName.has(dbsName)) {
        byName.set(dbsName, {
          class: 'DBServer',
          name: dbsName,
          relation: `数据库集群（实例 ${instances}）`,
          status: normalizeStatusSafe(fieldStr(r.fields, 'status')),
        });
      }
    }
  }
  return [...byName.values()];
}

/** iTop DBServer → OS 层节点（parents，反向派生；gv$instance 全集群实例跨节点） */
async function dbServerOsParents(dbServerName: string): Promise<CiChainNode[]> {
  const dbHosts = await findDbHostsByDbServerName(dbServerName);
  const byName = new Map<string, CiChainNode>();
  for (const m of dbHosts) {
    for (const inst of m.instances) {
      if (!byName.has(inst.host_name)) {
        byName.set(inst.host_name, {
          class: 'OsHost',
          name: inst.host_name,
          relation: `操作系统节点（${inst.instance_name}）`,
        });
      }
    }
  }
  return [...byName.values()];
}

function normalizeStatusSafe(s?: string): string | undefined {
  return s?.trim() || undefined;
}

// ============================================================
// 虚拟机 ↔ 操作系统层（VmOs）
// ============================================================

/**
 * 找出某个虚拟机 CI 的「另一层」对象（-VM ↔ OS 层互查）。
 *
 * 匹配顺序：名称优先（剥/加 `-VM` 后缀精确命中），再叠加 managementip 同址对象。
 * 名称必须优先，因为部分 -VM 的 managementip 为空（如 VS-finedb-VM），只按 IP 会整条断链。
 *
 * 纯 IP 命名的对象是 Zabbix 早期按 IP 建 CI 的遗留物 —— 同一台机常有
 * `VR-SSAPP150` 与 `10.240.21.131` 两份，后者属于残渣。只要存在具名对端就剔除纯 IP 项。
 */
async function vmCounterparts(vmName: string, vmIp?: string): Promise<ITopEntry[]> {
  const selfIsVmLayer = /-VM$/i.test(vmName);
  const base = vmName.replace(/-VM$/i, '');
  const wantName = selfIsVmLayer ? base : `${vmName}-VM`;
  const byName = new Map<string, ITopEntry>();

  const add = (rows: ITopEntry[]) => {
    for (const r of rows) {
      const n = fieldStr(r.fields, 'name');
      if (!n || n === vmName) continue;
      // __DUP 同步残渣不作为对端（曾把 obsolete 的 VR-SSAPP18__DUP_VIRTUALMACHINE_2031
      // 按 managementip 同址带进链路，展示成「操作系统」）
      if (RE_DUP_RESIDUE.test(n)) continue;
      if (isStaleCiStatus(fieldStr(r.fields, 'status'))) continue;
      // 同层不挂（同为 -VM 或同为非 -VM 的多台，各自由自身关联对方）
      if (/-VM$/i.test(n) === selfIsVmLayer) continue;
      if (!byName.has(n)) byName.set(n, r);
    }
  };

  add(await listByOQL('VirtualMachine', `SELECT VirtualMachine WHERE name = '${esc(wantName)}'`, VM_FIELDS));
  if (vmIp) {
    add(await listByOQL('VirtualMachine', `SELECT VirtualMachine WHERE managementip = '${esc(vmIp)}'`, VM_FIELDS));
  }

  const all = [...byName.values()];
  const named = all.filter(r => !PURE_IP_NAME.test(fieldStr(r.fields, 'name') ?? ''));
  // 具名对端存在时只留具名的；一条都没有（历史库普遍按 IP 命名）才退回纯 IP 项
  return named.length > 0 ? named : all;
}

/**
 * VmOs 自身 + 邻接：宿主在上、数据库实例在下。
 * self 仍来自 iTop 的 VirtualMachine CI，但对外以 VmOs 呈现（前端标签「操作系统」）。
 */
async function vmOsChain(osName: string): Promise<CiChain> {
  if (!itopClient.isConfigured()) {
    return { self: null, parents: [], children: [], source: 'local', degraded: 'iTop 未配置或不可达' };
  }
  const self = await getSelf('VirtualMachine', osName);
  if (!self) {
    return {
      self: null,
      parents: [],
      children: [],
      source: 'none',
      degraded: `iTop 中未找到操作系统 CI「${osName}」`,
    };
  }

  const f = self.fields;
  const ip = fieldStr(f, 'managementip') || localServerIp(osName);

  // 父：虚拟化宿主（占位符 ZBX-VM-Unassigned-Host 表示未关联，不展示）
  const parents: CiChainNode[] = [];
  const hv = fieldStr(f, 'virtualhost_id_friendlyname');
  if (hv && !isPlaceholderName(hv)) {
    parents.push({ class: 'Hypervisor', name: hv, relation: '虚拟化宿主' });
  }

  // 子：该操作系统上运行的数据库实例（iTop DBServer）
  let children: CiChainNode[] = [];
  try {
    children = await vmOsDbChildren(osName, ip);
  } catch (err) {
    logger.warn(`ciChain vmOsDbChildren failed for ${osName}: ${(err as Error).message}`);
  }

  return {
    self: {
      class: 'VmOs',
      name: fieldStr(f, 'name') ?? osName,
      status: normalizeStatus(fieldStr(f, 'status')),
      ip,
      extra: fieldStr(f, 'osfamily_name') || undefined,
    },
    parents,
    children,
    source: 'itop',
    degraded: children.length === 0 ? '该操作系统未关联数据库实例 CI' : undefined,
  };
}

/** 本地 servers 表补 IP（iTop 侧 managementip 偶有空值） */
function localServerIp(name: string): string | undefined {
  const row = db.prepare('SELECT ip_address FROM servers WHERE name = ? AND ip_address IS NOT NULL').get(name) as
    | { ip_address: string | null }
    | undefined;
  return row?.ip_address ?? undefined;
}

/**
 * 操作系统层 CI 下的数据库实例。
 *
 * 两个来源合并：
 *   1. iTop DBServer.system_id_friendlyname 命中「同名或同 IP 的 OS 层 CI」——
 *      同 IP 别名必须一起查：DB-ORA-Finedb-ODBC 挂的是别名 `finedb`，
 *      而 -VM 对应的具名 OS 层是 `VS-finedb`，只按自身名查会漏。
 *   2. Zabbix gv$instance 派生（Oracle RAC 实例跨节点）。
 */
async function vmOsDbChildren(osName: string, ip?: string): Promise<CiChainNode[]> {
  const names = new Set<string>([osName]);
  if (ip) {
    const same = await listByOQL(
      'VirtualMachine',
      `SELECT VirtualMachine WHERE managementip = '${esc(ip)}'`,
      'name,managementip,status',
    );
    for (const r of same) {
      const n = fieldStr(r.fields, 'name');
      // 别名只取 OS 层（非 -VM）且非 __DUP 残渣/过期对象；-VM 是虚拟化层对象，不会承载 DBServer
      if (n && !/-VM$/i.test(n) && !RE_DUP_RESIDUE.test(n)
          && !isStaleCiStatus(fieldStr(r.fields, 'status'))) names.add(n);
    }
  }

  const conds = [...names].map(n => `system_id_friendlyname = '${esc(n)}'`);
  const rows = await listByOQL('DBServer', `SELECT DBServer WHERE ${conds.join(' OR ')}`, 'name,status');

  const out: CiChainNode[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const n = fieldStr(r.fields, 'name') ?? String(r.key);
    if (seen.has(n) || isStaleDbServer(fieldStr(r.fields, 'status'))) continue;
    seen.add(n);
    out.push({
      class: 'DBServer',
      name: n,
      relation: '数据库实例',
      status: normalizeStatus(fieldStr(r.fields, 'status')),
    });
  }

  try {
    for (const c of await osDbInstanceChildren(osName)) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      out.push(c);
    }
  } catch (err) {
    logger.warn(`ciChain osDbInstanceChildren failed for ${osName}: ${(err as Error).message}`);
  }

  return out;
}


async function osHostChain(osName: string): Promise<CiChain> {
  let row = db.prepare('SELECT id, name, ip_address, os, os_type, description FROM servers WHERE name = ?').get(osName) as
    | (LocalServerRow & { os_type: string | null; description: string | null })
    | undefined;
  // 容错：gv$instance 派生节点是真实主机名（obdb02），本地行按规范是
  // svr-<hostname>-<备注>（svr-obdb02-197）——按命名规则兜底取信息最全的一条
  if (!row) {
    const candidates = db
      .prepare(
        `SELECT id, name, ip_address, os, os_type, description FROM servers
         WHERE (name LIKE 'svr-' || ? || '-%' OR name LIKE ? || '-%')
           AND length(name) >= 3 AND name NOT LIKE 'svr-MGMT-%'
         LIMIT 5`,
      )
      .all(osName, osName) as (LocalServerRow & { os_type: string | null; description: string | null })[];
    row = candidates.find(r => osNameMatchesHost(r.name, osName));
  }

  const parents = localHardwareParents(osName);

  // DB 层派生：该节点上运行的 Oracle 实例 → iTop DBServer CI（Zabbix gv$instance，失败静默为空）
  let dbChildren: CiChainNode[] = [];
  try {
    dbChildren = await osDbInstanceChildren(osName);
  } catch (err) {
    logger.warn(`ciChain osDbInstanceChildren failed for ${osName}: ${(err as Error).message}`);
  }

  // iTop：合并进 guest 的 OS 层标记（description 含 os-agent:{OS主机名}）
  return {
    self: row
      ? { class: 'OsHost', name: row.name, ip: row.ip_address ?? undefined, extra: row.os || row.os_type || undefined }
      : null,
    parents,
    children: dbChildren,
    source: 'local',
    degraded: parents.length === 0 ? '本地未找到匹配的硬件服务器（BMC 命名约定未命中）' : undefined,
  };
}

/** 机柜 → 柜内设备（按 U 位升序）。数据来自 iTop：DatacenterDevice.rack_id。 */
async function rackChain(name: string): Promise<CiChain> {
  const rack = db
    .prepare('SELECT r.id, r.name, r.total_u, rm.name AS room_name FROM dc_racks r '
      + 'LEFT JOIN dc_rooms rm ON rm.id = r.room_id WHERE r.name = ?')
    .get(name) as { id: string; name: string; total_u: number; room_name: string | null } | undefined;
  if (!rack) {
    return { self: null, parents: [], children: [], source: 'none', degraded: `平台机柜「${name}」不存在` };
  }
  const parents: CiChainNode[] = rack.room_name
    ? [{ class: 'Room', name: rack.room_name, relation: '所在机房' }]
    : [];
  const self: CiChainNode = {
    class: 'Rack', name: rack.name, extra: `${Number(rack.total_u) || 42}U`,
  };

  if (!itopClient.isConfigured()) {
    return { self, parents, children: [], source: 'local', degraded: 'iTop 未配置，柜内设备无法展开' };
  }
  // dc_racks.id 是平台 UUID，不是 iTop 数字 id（2026-12-03 踩过：
  // 直接 Number(id) 会得到 0，OQL 变成 rack_id = 0 → 返回一堆无关设备）。
  // 这里按机柜名回到 iTop 取 Rack 的数字 id。
  let rackId = 0;
  const rackCi = await getSelf('Rack', name);
  if (rackCi) rackId = Number(rackCi.key) || 0;
  if (!rackId) {
    return { self, parents, children: [], source: 'itop',
             degraded: `iTop 中未找到机柜「${name}」，无法展开柜内设备` };
  }
  const rows = await listByOQL(
    'DatacenterDevice',
    `SELECT DatacenterDevice WHERE rack_id = ${rackId}`,
    'name,finalclass,rack_u_start,rack_u_end,status',
  );
  const items = rows.map(r => {
    const f = r.fields || {};
    const u = fieldNum(f, 'rack_u_start');
    const ue = fieldNum(f, 'rack_u_end');
    return {
      u,
      node: {
        class: String(f.finalclass || 'DatacenterDevice'),
        name: String(f.name || ''),
        relation: u > 0 ? `U${u}${ue && ue !== u ? `-${ue}` : ''}` : '所在机柜',
        status: fieldStr(f, 'status') || undefined,
      } as CiChainNode,
    };
  }).filter(x => x.node.name);
  items.sort((a, b) => (a.u || 999) - (b.u || 999));

  // 堆叠成员折叠（2026-12-03 用户选 B）：
  // 名字以 -SWn 结尾的 NetworkDevice 属于同一堆叠/VSS，机柜下只出一个组节点。
  // 组名 = 去掉 -SWn 的名字；位置取成员的最小 U，展示成「U31、U33」。
  const groups = new Map<string, { us: number[]; names: string[] }>();
  const plain: { u: number; node: CiChainNode }[] = [];
  for (const x of items) {
    const m = STACK_MEMBER_SUFFIX.exec(x.node.name);
    if (!m) {
      plain.push(x);
      continue;
    }
    const gname = x.node.name.slice(0, m.index);
    const g = groups.get(gname);
    if (g) {
      g.us.push(x.u);
      g.names.push(x.node.name);
    } else {
      groups.set(gname, { us: [x.u], names: [x.node.name] });
    }
  }
  const merged = [...plain];
  for (const [gname, g] of groups) {
    const us = g.us.filter(u => u > 0).sort((a, b) => a - b);
    merged.push({
      u: us[0] || 999,
      node: {
        class: 'StackGroup',
        name: gname,
        relation: us.length ? us.map(u => `U${u}`).join('、') : '所在机柜',
        extra: `堆叠 ${g.names.length} 成员`,
      },
    });
  }
  merged.sort((a, b) => (a.u || 999) - (b.u || 999));
  return { self, parents, children: merged.map(x => x.node), source: 'itop' };
}

/**
 * 堆叠/VSS 组 → 成员（虚拟类 StackGroup）。
 *
 * 成员关系来自本地 dc_rack_slots（device_type='stack_member'），
 * 不依赖 iTop 侧新增字段——组名就是成员的公共前缀。
 * 点成员节点仍按 NetworkDevice 展开，能看到它自己那些物理链路
 * （CORE SWITCH 的 8 条上联已按交换机端口 Te1/x→SW1、Te2/x→SW2 分好）。
 */
async function stackGroupChain(name: string): Promise<CiChain> {
  // dc_rack_slots 没有 device_name 列：无 IP 的占位设备把**设备名存进 device_id**
  // （2026-12-03 实测：写成 s.device_name 直接 Unknown column）。
  // 类型同时接受 stack_member 与 other —— 同步还没跑到时也不至于打不开。
  const rows = db
    .prepare("SELECT s.device_id AS device_name, s.start_u, s.end_u, r.name AS rack_name "
      + "FROM dc_rack_slots s LEFT JOIN dc_racks r ON r.id = s.rack_id "
      + "WHERE s.device_type IN ('stack_member','other') AND s.device_id LIKE ? "
      + "ORDER BY s.start_u")
    .all(`${name}-SW%`) as
    { device_name: string; start_u: number; end_u: number; rack_name: string | null }[];
  const members = rows.filter(r => STACK_MEMBER_SUFFIX.test(r.device_name));
  if (!members.length) {
    return { self: null, parents: [], children: [], source: 'local',
             degraded: `没有找到「${name}」的堆叠成员（槽位类型需为 stack_member）` };
  }
  const rackName = members[0].rack_name;
  const us = members.map(r => Number(r.start_u) || 0).filter(u => u > 0);
  const self: CiChainNode = {
    class: 'StackGroup', name,
    extra: `${members.length} 成员${us.length ? ' · ' + us.sort((a, b) => a - b).map(u => `U${u}`).join('、') : ''}`,
  };
  return {
    self,
    parents: rackName ? [{ class: 'Rack', name: rackName, relation: '所在机柜' }] : [],
    children: members.map(r => ({
      class: 'NetworkDevice',
      name: r.device_name,
      relation: r.start_u
        ? `U${r.start_u}${r.end_u && r.end_u !== r.start_u ? `-${r.end_u}` : ''}`
        : '堆叠成员',
      extra: '堆叠成员',
    })),
    source: 'local',
  };
}

function rackRoomChain(className: string, name: string): CiChain {
  const rack = db
    .prepare('SELECT r.name, r.total_u, r.room_id, rm.name AS room_name FROM dc_racks r LEFT JOIN dc_rooms rm ON rm.id = r.room_id WHERE r.name = ?')
    .get(name) as { name: string; total_u: number; room_id: string; room_name: string } | undefined;
  if (!rack) {
    return { self: null, parents: [], children: [], source: 'none', degraded: `平台机柜「${name}」不存在` };
  }
  return {
    self: { class: 'Rack', name: rack.name, extra: `${Number(rack.total_u) || 42}U` },
    parents: rack.room_name ? [{ class: 'Room', name: rack.room_name, relation: '所在机房' }] : [],
    children: [],
    source: 'local',
  };
}

/** iTop 不可用时的本地降级：仅返回平台已落库的设备信息 */
function localFallback(name: string): CiChain {
  const server = db.prepare('SELECT name, ip_address, os, description FROM servers WHERE name = ?').get(name) as
    | { name: string; ip_address: string | null; os: string | null; description: string | null }
    | undefined;
  return {
    self: server
      ? { class: 'Server', name: server.name, ip: server.ip_address ?? undefined, extra: server.description ?? undefined }
      : null,
    parents: [],
    children: [],
    source: 'local',
    degraded: 'iTop 未配置或不可达，仅展示平台本地数据',
  };
}
