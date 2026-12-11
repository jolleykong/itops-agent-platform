/**
 * ciRelationGraphService — CMDB 全量 CI 关系图（一次构建，供「资源工作台」全量展开）
 *
 * 与 ciChainService 的分工：
 *   ciChainService  逐台展开（点击一个节点→查它的上下级），实时、精确、可递归；
 *   ciRelationGraph 全量展开（一次拿全部 CI 及其关系边），用于看板全景浏览、
 *                   按轴/按类筛选、孤立识别、关系统计与拓扑画布。
 *
 * 2026-11-28 治理第一批（本次改造）：
 *   ① 关联方式改为**数字外键精确 join**（relationRegistry.idField），
 *      友好名仅在数字外键缺失时兜底，且降级次数计入 stats.nameFallback，
 *      让"还在靠文本匹配"始终可见；
 *   ② 过滤/命名规则统一取自 ciFilters（不再本地复制正则）；
 *   ③ 每条边标注 origin（数据来源）与 exact（是否精确关联）：
 *        itop     = CMDB 权威关联（数字外键）
 *        observed = cipipe 网络观测（未经 CMDB 确认，可能多源）
 *        topology = CDP 拓扑采集
 *        local    = 本地 Zabbix 主机表匹配
 *      —— 观测态不再与 CMDB 权威关系混为一谈。
 *
 * 数据来源与纪律（架构定位总纲 P1–P5）：
 *   · iTop 走 REST/OQL 按类批量拉（每类 1 次请求），不直连 iTop 库；
 *   · 网络邻接读 iTop lnkConnectableCIToNetworkDevice（cipipe netadj 已把裁决结果写入 CMDB）；
 *   · aiops **不直连 cipipe**，观测态数据不经 CMDB 不进图（架构定位总纲 P3）；
 *   · 本服务**纯只读**，不写 iTop 也不写 cipipe。
 *
 * 关系轴（2026-11-28 用户定则）：
 *   host    宿主轴  VirtualMachine → Hypervisor → Server
 *   storage 存储轴  Server/VM → StorageVolume → StorageSystem（CMDB 未采集，恒空）
 *   network 网络轴  机器 → 观测交换机 → … → 核心/出口
 *   db      数据库  DBServer → 承载对象
 *   rack    位置    Server/NetworkDevice/StorageSystem → Rack
 *   os      运行层  Server → OsHost（本地 Zabbix 主机表）
 */
import { cmdbQuery } from '../../../core/cmdb';
import { osNameMatchesHost } from './zabbixDbMapService';
import db from '../../../models/database';
import {
  fieldNum,
  fieldOrgId,
  fieldStr,
  hardwareOsSuffix,
  isBandManagementName,
  isDupResidue,
  isHiddenFromChain,
  isPlaceholderName,
  parseObjectId,
  type RelAxis,
} from './ciFilters';
import { AXIS_META, fieldsForClass, parentRulesFor } from './relationRegistry';
import { logger } from '../../../utils/logger';

export type { RelAxis };

// ============================================================
// 类型
// ============================================================

/** 边的数据来源 / 可信度 */
export type EdgeOrigin = 'itop' | 'observed' | 'topology' | 'local';

export interface RelNode {
  /** 全局唯一键：`<class>:<name>` */
  key: string;
  /** iTop 数字对象 id（虚拟类 OsHost 无） */
  id?: number;
  class: string;
  name: string;
  ip?: string;
  status?: string;
  /** 同步重复残渣（__DUP_*）——默认剔除，统计里单列 */
  dup: boolean;
  /** 各类关系计数（下级 / 上级） */
  children: number;
  parents: number;
  /** 该节点所属关系轴（自身参与过的轴） */
  axes: RelAxis[];
  /** 上级各轴的最近一跳名称（便于表格直接显示归属） */
  dims: { network?: string; host?: string; storage?: string };
  /** 网络轴：观测到本机的交换机数量（>1 表示多源观测，接入点不唯一） */
  netObserverCount?: number;
  /**
   * 操作系统（方案 A：设备属性，不是独立节点）
   *
   * 来源：iTop 的 Server.osfamily_id / osversion_id，由 cipipe 从
   * Zabbix 的 system.sw.os / system.uname 解析后写入（见 cipipe/osmap.py）。
   * `Linux` 这类只有大类、没有版本时 osVersion 为空 —— 模板兜底的结果。
   */
  osFamily?: string;
  osVersion?: string;
  /** 品牌 / 型号（Server / NetworkDevice / StorageSystem），供按厂商筛选 */
  brand?: string;
  model?: string;
  /** 是否被 Zabbix 采集（有 zbx_hostid）；健康格用它区分「无监控」 */
  monitored?: boolean;
  /** 虚拟机电源态（iTop power_state）：running / stopped / suspended / unknown */
  powerState?: string;
  /**
   * 数据库实例的拓扑形态（cipipe 派生，2026-11-29，dbclusters.classify）
   *
   * rac-member / standalone / local-only / unknown。
   * 为什么要有：集群只覆盖 84/114 台实例，剩下 30 条靠「没有 dbcluster_id」
   * 推断不出「真单点」还是「没归类」。打在节点上让单点库自证身份，
   * 也不必给每个单点库造 1 成员集群。
   */
  dbTopology?: string;
  /** 应用服务（kkv-3.2.16）：静态声明，非采集。看板据此画虚线 + 未监控标注。 */
  appService?: {
    serviceType?: string;
    monitored?: string;
    source?: string;
    dataLayer?: string;
  };
  /**
   * 虚拟化平台（2026-12-11）：vmware / zstack / cloud / unknown。
   * 人工 platform_override 优先于采集值 virtual_platform，与 cipipe 同口径。
   */
  virtualPlatform?: string;
  /** 网络轴层级：交换机为 CDP 层级（0=核心/出口）；终端设备为其接入交换机层级+1 */
  netLayer?: number;
  /**
   * 网络位置推导（**不建边**，仅展示）：
   * VirtualMachine 是 VirtualDevice，物理上没有「接在哪个交换机端口」这条边，
   * iTop 拒绝是模型正确。虚机的网络可达性经宿主链推导：
   *   VM → Hypervisor → Server → 接入交换机
   */
  netVia?: { host: string; switchName?: string; port?: string };
}

export interface RelEdge {
  from: string;
  to: string;
  axis: RelAxis;
  relation: string;
  /** 数据来源：itop=CMDB 权威；observed=网络观测；topology=CDP；local=本地库 */
  origin: EdgeOrigin;
  /** 是否由数字外键精确解析（false = 友好名降级匹配） */
  exact: boolean;
}

export interface RelStats {
  /** iTop 全量对象数（含残渣） */
  totalRaw: number;
  /** 剔除残渣后的 iTop 原生对象数（不含 OS 层虚拟类） */
  total: number;
  /** OS 层节点数（Zabbix 主机，虚拟类，非 iTop CI） */
  /**
   * 虚拟 OS 节点数。
   *
   * @deprecated 2026-11-29 方案 A 后恒为 0 —— OS 改为设备属性
   * （RelNode.osFamily / osVersion），不再造 OsHost 虚拟节点。
   * 字段保留是为了兼容 cmdb-portal 两个老页面（它们还在读这个键）。
   */
  osNodes: number;
  /** 残渣数 */
  dupCount: number;
  /** 完全孤立（无上下级任何关系，仅计 iTop 原生对象） */
  isolated: number;
  /** 各轴有关系的对象数 */
  byAxis: Record<RelAxis | 'children', number>;
  /** 各类对象数（剔残渣，不含 OS 层） */
  byClass: Record<string, number>;
  /** 数字外键精确解析的关系数（治理指标：越高越好） */
  idJoin: number;
  /** 友好名降级兜底的关系数（治理指标：应逐步归零） */
  nameFallback: number;
  /** 多源观测的机器数（网络接入点不唯一） */
  multiSourceHosts: number;
}

export interface RelGraph {
  generatedAt: string;
  stats: RelStats;
  nodes: RelNode[];
  edges: RelEdge[];
  /** 孤立对象（无任何关系）的 key 列表 */
  isolated: string[];
  /** 网络轴根源聚合（根源设备 → 收敛对象数） */
  networkRoots: { root: string; count: number }[];
  /** 数据缺口提示（某轴整体不可用的原因） */
  gaps: string[];
}

// ============================================================
// 常量
// ============================================================

/** 全量展开需要拉取的类（Server/VM/HV/DB/网络/存储 + 机柜 + 机房 + 电源） */
const GRAPH_CLASSES = [
  'Server',
  'Hypervisor',
  'VirtualMachine',
  'DBServer',
  // 数据库集群：DBServer 的第二个父（所属集群）。没有它，「一个入口地址 →
  // 多台节点 → 多个实例」这层结构在看板上完全不可见（2026-11-29）
  'DBCluster',
  'NetworkDevice',
  'StorageSystem',
  'Rack',
  // 机房：位置链的根（机柜 → 机房）。看板按「企业 → 机房 → 机柜」组织时，
  // 需要它作为可选的图根，否则只能从机柜开始看（2026-11-29）
  'Location',
  'PDU',
  'UPS',
  // 存储卷：由 cipipe storage 从 Zabbix 卷清单写入，形成「存储系统 ← 卷」
  'LogicalVolume',
  // 应用服务（cipipe appdeps 静态声明，kkv-3.2.16）。不进承载树，只经
  // uses 轴连库；host_id 是它的承载父（唯一父，不占机柜容量）。
  'AppService',
] as const;

interface RawCi {
  class: string;
  id?: number;
  name: string;
  ip?: string;
  status?: string;
  fields: Record<string, unknown>;
}

/** 按类批量拉 iTop 全量对象（失败静默跳过该类，不拖垮整图） */
async function fetchAllCi(org?: string): Promise<RawCi[]> {
  const out: RawCi[] = [];
  for (const cls of GRAPH_CLASSES) {
    try {
      // 租户视图按 iTop Organization 过滤。LogicalVolume 不是 FunctionalCI，
      // 没有 org_id，下面按所属存储系统归属；Location 是共享站点，保留。
      const withOrg = cls !== 'LogicalVolume';
      const fields = withOrg
        ? `${fieldsForClass(cls)},org_id`
        : fieldsForClass(cls);
      const res = await cmdbQuery.getObjects<Record<string, unknown>>(
        cls, `SELECT ${cls}`, fields,
      );
      if (!res.success || !res.data) {
        logger.warn(`ciRelationGraph: 拉取 ${cls} 失败 ${res.error ?? ''}`);
        continue;
      }
      for (const [objKey, entry] of Object.entries(res.data.objects)) {
        const name = fieldStr(entry.fields, 'name') ?? String(entry.key);
        out.push({
          class: entry.class || cls,
          id: parseObjectId(entry.key) ?? parseObjectId(objKey),
          name,
          // DBServer 没有 managementip —— 它是 SoftwareInstance 子类，不带设备地址。
          // 结果 113 个实例节点在图上全都没有地址，右栏/悬浮提示空着。
          // 退回 db_listener_ip（数据库监听入口，就是运维认的那个地址）。
          // 注意顺序：先 managementip（其它类的主地址），没有再退回监听地址。
          ip: fieldStr(entry.fields, 'managementip')
            ?? fieldStr(entry.fields, 'db_listener_ip'),
          status: fieldStr(entry.fields, 'status'),
          fields: entry.fields,
        });
      }
      logger.info(`ciRelationGraph: ${cls} ${res.data.count} 条`);
    } catch (err) {
      logger.warn(`ciRelationGraph: 拉取 ${cls} 异常 ${(err as Error).message}`);
    }
  }
  if (!org) return out;
  const storageIds = new Set(
    out
      .filter(r => r.class === 'StorageSystem' && fieldOrgId(r.fields) === org)
      .map(r => r.id)
      .filter((id): id is number => id != null),
  );
  return out.filter(r => {
    if (r.class === 'Location') return true;
    if (r.class === 'LogicalVolume') {
      const sid = fieldNum(r.fields, 'storagesystem_id');
      return sid > 0 && storageIds.has(sid);
    }
    return fieldOrgId(r.fields) === org;
  });
}

export function nodeKey(cls: string, name: string): string {
  return `${cls}:${name}`;
}

/** 结果缓存：全量建图涉及 9 类 iTop 查询 + cipipe 全量拉取，命中即秒开 */
interface GraphCache {
  at: number;
  dup: boolean;
  org: string;
  graph: RelGraph;
}
/** 全体 + 每个租户各一份，避免切租户时互相覆盖 */
const cache = new Map<string, GraphCache>();
const CACHE_TTL_MS = 5 * 60 * 1000;

/** 清空缓存（治理动作后可主动失效） */
export function invalidateRelationGraph(): void {
  cache.clear();
}

// ============================================================
// 网络邻接：**只读 CMDB**（架构定位总纲 P3）
// ============================================================
//
// 2026-11-28 用户定则：治理在 cipipe 完成，规范化结果落 CMDB，aiops 只消费 CMDB。
// 此前网络轴直接读 cipipe netobs 观测表，属架构违规（观测态绕过 CMDB 进展示层）。
// 现在改为读 iTop 的 lnkConnectableCIToNetworkDevice —— 由 cipipe `netadj push`
// 把已裁决邻接写入；CMDB 里没有的关系，界面就不再出现。
//
// 已知边界：iTop 该关联类只接受 ConnectableCI（物理机/存储等），虚机/宿主的
// 网络邻接无法用原生类表达，因此不进 CMDB（消费端也不画）。

interface ItopAdjacency {
  /** connectableci 的 iTop 数字 id（本端，下游） */
  ciId: number;
  /** networkdevice 的 iTop 数字 id（对端，上游） */
  ndId: number;
  /** NetworkDevice 名称（iTop 里多为管理 IP） */
  ndName: string;
  port: string;
}

/**
 * 拉取 CMDB 里的网络邻接（失败静默为空，不拖垮整图）。
 *
 * 注意：iTop 对 `connectableci_id_finalclass` 这类派生外部字段**静默忽略**
 * （不报错、也不返回），所以类的判定必须靠数字 id 在本地解析 —— 见主流程。
 */
async function fetchItopAdjacency(): Promise<ItopAdjacency[]> {
  try {
    const res = await cmdbQuery.getObjects<Record<string, unknown>>(
      'lnkConnectableCIToNetworkDevice',
      'SELECT lnkConnectableCIToNetworkDevice',
      'connectableci_id,networkdevice_id,networkdevice_id_friendlyname,network_port',
    );
    if (!res.success || !res.data) {
      logger.warn(`ciRelationGraph: 拉取网络邻接失败 ${res.error ?? ''}`);
      return [];
    }
    const out: ItopAdjacency[] = [];
    for (const entry of Object.values(res.data.objects)) {
      const ciId = fieldNum(entry.fields, 'connectableci_id');
      const ndId = fieldNum(entry.fields, 'networkdevice_id');
      const ndName = fieldStr(entry.fields, 'networkdevice_id_friendlyname');
      if (!ciId || !ndId || !ndName) continue;
      out.push({ ciId, ndId, ndName, port: fieldStr(entry.fields, 'network_port') ?? '' });
    }
    logger.info(`ciRelationGraph: CMDB 网络邻接 ${out.length} 条`);
    return out;
  } catch (err) {
    logger.warn(`ciRelationGraph: 拉取网络邻接异常 ${(err as Error).message}`);
    return [];
  }
}

/** 应用服务 → 数据库实例的多对多依赖边（AppServiceUsesDB 中间类） */
interface AppServiceUse {
  appId: number;
  dbId: number;
  role?: string;
}

/** 拉 cipipe appdeps 写入的依赖边，失败静默为空，不拖垮整图 */
async function fetchAppServiceUses(): Promise<AppServiceUse[]> {
  try {
    const res = await cmdbQuery.getObjects<Record<string, unknown>>(
      'AppServiceUsesDB', 'SELECT AppServiceUsesDB',
      'appservice_id,dbserver_id,role',
    );
    if (!res.success || !res.data) {
      logger.warn(`ciRelationGraph: 拉取 AppServiceUsesDB 失败 ${res.error ?? ''}`);
      return [];
    }
    const out: AppServiceUse[] = [];
    for (const entry of Object.values(res.data.objects)) {
      const appId = fieldNum(entry.fields, 'appservice_id');
      const dbId = fieldNum(entry.fields, 'dbserver_id');
      if (!appId || !dbId) continue;
      out.push({ appId, dbId, role: fieldStr(entry.fields, 'role') });
    }
    logger.info(`ciRelationGraph: CMDB 应用依赖边 ${out.length} 条`);
    return out;
  } catch (err) {
    logger.warn(`ciRelationGraph: 拉取 AppServiceUsesDB 异常 ${(err as Error).message}`);
    return [];
  }
}

/**
 * 构建全量 CI 关系图。
 * @param includeDup 是否包含 __DUP_* / 弃用状态对象（默认剔除，仅统计里计数）
 * @param force      跳过缓存强制重建
 */
export async function buildRelationGraph(
  includeDup = false,
  force = false,
  orgId?: string,
): Promise<RelGraph> {
  const org = (orgId ?? '').trim();
  const cacheKey = org ? `org:${org}` : 'all';
  const hit = cache.get(cacheKey);
  if (!force && hit && hit.dup === includeDup && hit.org === org
      && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.graph;
  }
  const raw = await fetchAllCi(org || undefined);

  // ── 索引 ──
  /** 名称 → 节点键（友好名降级解析用） */
  const byName = new Map<string, string[]>();
  /** `<class>:<id>` → 节点键（数字外键精确解析用） */
  const byId = new Map<string, string>();
  /** 管理 IP → 节点键（网络轴按 IP 关联） */
  const ipToKeys = new Map<string, string[]>();

  for (const r of raw) {
    const k = nodeKey(r.class, r.name);
    const nameArr = byName.get(r.name);
    if (nameArr) nameArr.push(k); else byName.set(r.name, [k]);
    if (r.id != null) byId.set(`${r.class}:${r.id}`, k);
    if (r.ip) {
      const ipArr = ipToKeys.get(r.ip);
      if (ipArr) ipArr.push(k); else ipToKeys.set(r.ip, [k]);
    }
  }

  const dupCount = raw.filter(r => isDupResidue(r.name)).length;

  // ── 节点 ──
  const nodes = new Map<string, RelNode>();
  /** 被剔除的占位对象键（代表「未关联」，用于缺口统计） */
  const placeholderKeys = new Set<string>();
  for (const r of raw) {
    if (isHiddenFromChain(r.name, r.status, includeDup)) continue;
    // 占位对象（ZBX-*-Unassigned）代表「未关联」，是 iTop 里的真实对象但**不是**
    // 有效的关系端点——把它放进图里会让看板显示「实例已归属」，实为数据缺口。
    // 剔除后，指向它的边因 nodes.has 校验自动丢弃（数字外键命中也不例外）。
    if (isPlaceholderName(r.name)) {
      placeholderKeys.add(nodeKey(r.class, r.name));
      continue;
    }
    const key = nodeKey(r.class, r.name);
    // OS 属性（方案 A）：iTop 的 Server / VirtualMachine 自带
    // osfamily_name / osversion_name（由 fieldsForClass 请求，值来自 cipipe
    // 治理后写入的 osfamily_id/osversion_id）。交换机/存储/DB 实例没有这两个字段，
    // 不该有。VM 的 osversion_name + power_state 是 2026-12-07 为「统计条目可
    // 下钻到 CI 明细」补的。
    const node: RelNode = {
      key, id: r.id, class: r.class, name: r.name, ip: r.ip, status: r.status,
      dup: isDupResidue(r.name), children: 0, parents: 0, axes: [], dims: {},
    };
    if (r.class === 'Server' || r.class === 'VirtualMachine') {
      const fam = fieldStr(r.fields, 'osfamily_name');
      const ver = fieldStr(r.fields, 'osversion_name');
      if (fam) {
        node.osFamily = fam;
        node.osVersion = ver;
      }
      node.monitored = Boolean(fieldStr(r.fields, 'zbx_hostid'));
    }
    if (r.class === 'VirtualMachine') {
      const pw = fieldStr(r.fields, 'power_state');
      if (pw) node.powerState = pw;
    }
    if (r.class === 'Server' || r.class === 'NetworkDevice' || r.class === 'StorageSystem') {
      const brand = fieldStr(r.fields, 'brand_name');
      const model = fieldStr(r.fields, 'model_name');
      if (brand) node.brand = brand;
      if (model) node.model = model;
    }
    if (r.class === 'DBServer') {
      // 拓扑形态：让单点/本机/待确认的实例在图上也有身份标签，
      // 而不是靠「没有集群边」反推（反推分不清单点和漏归类）。
      const topo = fieldStr(r.fields, 'db_topology');
      if (topo) node.dbTopology = topo;
    }
    if (r.class === 'AppService') {
      // 静态声明的服务：显式标注「未监控」，别让人误以为已纳管。
      node.appService = {
        serviceType: fieldStr(r.fields, 'service_type'),
        monitored: fieldStr(r.fields, 'monitored'),
        source: fieldStr(r.fields, 'source'),
        dataLayer: fieldStr(r.fields, 'data_layer'),
      };
    }
    if (r.class === 'Hypervisor' || r.class === 'VirtualMachine' || r.class === 'Server') {
      // 虚拟化平台：人工覆盖优先，其次采集值。Server 也要带 —— 超融合里
      // 物理机本身就是虚拟化宿主，runs_on 两端都要能标平台。
      const vp = fieldStr(r.fields, 'virtual_platform');
      const ov = fieldStr(r.fields, 'platform_override');
      const platform = ov || vp;
      if (platform) node.virtualPlatform = platform;
    }
    nodes.set(key, node);
  }

  // ── 边集合 ──
  const edges: RelEdge[] = [];
  const edgeSeen = new Set<string>();
  /** 加边；返回是否真的加入（便于精确统计 idJoin / nameFallback） */
  const addEdge = (
    fromKey: string, toKey: string, axis: RelAxis,
    relation: string, origin: EdgeOrigin, exact: boolean,
  ): boolean => {
    if (!nodes.has(fromKey) || !nodes.has(toKey)) return false;
    if (fromKey === toKey) return false;
    const sig = `${fromKey}|${toKey}|${axis}`;
    if (edgeSeen.has(sig)) return false;
    edgeSeen.add(sig);
    edges.push({ from: fromKey, to: toKey, axis, relation, origin, exact });
    return true;
  };

  let idJoin = 0;
  let nameFallback = 0;
  /** 因目标为占位宿主而未建立的关系（= 未关联的真实缺口），按本端类计数 */
  const unlinkedByClass: Record<string, number> = {};

  /** 友好名 → 目标节点键（降级路径，忽略占位符） */
  const resolveByName = (name: string | undefined, prefer: string[]): string | undefined => {
    if (!name || isPlaceholderName(name)) return undefined;
    const cands = byName.get(name);
    if (!cands) return undefined;
    for (const cls of prefer) {
      const hit = cands.find(k => k.startsWith(`${cls}:`) && nodes.has(k));
      if (hit) return hit;
    }
    return cands.find(k => nodes.has(k));
  };

  // ── iTop 原生上级关系：走 relationRegistry，数字外键优先 ──
  for (const r of raw) {
    if (isHiddenFromChain(r.name, r.status, includeDup)) continue;
    const selfKey = nodeKey(r.class, r.name);
    for (const rule of parentRulesFor(r.class)) {
      // ① 数字外键精确解析
      const pid = fieldNum(r.fields, rule.idField);
      if (pid) {
        let hit: string | undefined;
        let hitPlaceholder = false;
        for (const cls of rule.toClasses) {
          const k = byId.get(`${cls}:${pid}`);
          if (!k) continue;
          if (placeholderKeys.has(k)) { hitPlaceholder = true; hit = undefined; break; }
          if (nodes.has(k)) { hit = k; break; }
        }
        if (hit) {
          if (addEdge(selfKey, hit, rule.axis, rule.relation, 'itop', true)) idJoin += 1;
          continue;
        }
        if (hitPlaceholder) {
          // 指向占位宿主：实例确实未关联，记为缺口而非关系（也不再走降级）
          unlinkedByClass[r.class] = (unlinkedByClass[r.class] ?? 0) + 1;
          continue;
        }
      }
      // ② 降级：友好名文本
      const nm = fieldStr(r.fields, rule.nameField);
      const fb = resolveByName(nm, rule.toClasses);
      if (fb) {
        if (addEdge(selfKey, fb, rule.axis, rule.relation, 'itop', false)) nameFallback += 1;
      }
    }
  }
  if (nameFallback > 0) {
    logger.warn(`ciRelationGraph: 友好名降级匹配 ${nameFallback} 条（数字外键缺失，建议治理）`);
  }

  // ── uses 轴（kkv-3.2.16）：应用服务 → 宿主 + 所连数据库 ──
  // 与上面的承载轴分开处理：依赖是多对多，且**不占容量、不计层级深度**。
  // 数据来自 cipipe appdeps 静态声明写入的 AppService.host_id +
  // AppServiceUsesDB 中间类（dbservers_list）。
  let usesEdges = 0;
  for (const r of raw) {
    if (r.class !== 'AppService' || isHiddenFromChain(r.name, r.status, includeDup)) continue;
    const svcKey = nodeKey(r.class, r.name);

    // ① 承载父：宿主 Server（唯一父，随宿主走，不占机柜容量）
    const hostId = fieldNum(r.fields, 'host_id');
    const hostKey = hostId ? byId.get(`Server:${hostId}`) : undefined;
    if (hostKey && nodes.has(hostKey)) {
      if (addEdge(svcKey, hostKey, 'uses', '运行在', 'itop', true)) usesEdges += 1;
    } else {
      const hostName = fieldStr(r.fields, 'host_name');
      const fb = resolveByName(hostName, ['Server']);
      if (fb && addEdge(svcKey, fb, 'uses', '运行在', 'itop', false)) usesEdges += 1;
    }

  }
  // ② 依赖边：拉中间类 AppServiceUsesDB，用数字外键精确解析两端。
  // 不依赖 iTop 是否返回 dbservers_list 嵌套集合 —— 中间类在 iTop 里是
  // 独立对象，单独查最稳（同网络邻接 fetchItopAdjacency 的做法）。
  const usesLinks = await fetchAppServiceUses();
  for (const l of usesLinks) {
    const svcKey = byId.get(`AppService:${l.appId}`);
    const dbKey = byId.get(`DBServer:${l.dbId}`);
    if (!svcKey || !dbKey || !nodes.has(svcKey) || !nodes.has(dbKey)) continue;
    const relation = l.role ? `连接数据库（${l.role}）` : '连接数据库';
    if (addEdge(svcKey, dbKey, 'uses', relation, 'itop', true)) usesEdges += 1;
  }
  logger.info(`ciRelationGraph: uses 轴边 ${usesEdges} 条（服务→宿主 + 服务→库）`);

  // ── 网络轴：只读 CMDB（lnkConnectableCIToNetworkDevice，由 cipipe netadj 写入）──
  const adjacency = await fetchItopAdjacency();

  /** 交换机名称/管理 IP → NetworkDevice 键 */
  const ndByIp = new Map<string, string>();
  for (const r of raw) {
    if (r.class !== 'NetworkDevice') continue;
    const k = nodeKey(r.class, r.name);
    if (!nodes.has(k)) continue;
    if (r.ip) ndByIp.set(r.ip, k);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(r.name)) ndByIp.set(r.name, k);
    ndByIp.set(r.name, k);
  }

  /** 主机 → 观测到它的交换机集合（仅用于展示「多源」，关系本身取自 CMDB） */
  const hostSwitches = new Map<string, Set<string>>();
  /** 交换机 → 上级交换机（CMDB 里的 ND↔ND 边，来自 CDP 双向确认） */
  const ndUpstream = new Map<string, string[]>();

  for (const a of adjacency) {
    // connectableci 的类在本地按 id 解析（iTop 不返回 *_finalclass 派生字段）
    const fromKey = byId.get(`Server:${a.ciId}`)
      ?? byId.get(`NetworkDevice:${a.ciId}`)
      ?? byId.get(`StorageSystem:${a.ciId}`)
      ?? byId.get(`PDU:${a.ciId}`)
      ?? byId.get(`UPS:${a.ciId}`);
    if (!fromKey || !nodes.has(fromKey)) continue;
    const swKey = ndByIp.get(a.ndName)
      ?? byName.get(a.ndName)?.find(k => k.startsWith('NetworkDevice:') && nodes.has(k));
    if (!swKey) continue;

    // connectableci 是 NetworkDevice → 交换机互联（CDP 已推入 CMDB）
    // 这说明 iTop 的 ConnectableCI 语义覆盖了 ND：物理链路只存这一层。
    if (fromKey.startsWith('NetworkDevice:')) {
      if (fromKey === swKey) continue;
      const arr = ndUpstream.get(fromKey);
      if (arr) arr.push(swKey); else ndUpstream.set(fromKey, [swKey]);
      addEdge(fromKey, swKey, 'network',
        a.port ? `上联交换机（${a.port}）` : '上联交换机', 'itop', true);
      continue;
    }

    // 其余为终端接入边（Server/Storage 等 ConnectableCI）
    const s = hostSwitches.get(fromKey);
    if (s) s.add(swKey); else hostSwitches.set(fromKey, new Set([swKey]));
    addEdge(fromKey, swKey, 'network',
      a.port ? `接入交换机（${a.port}）` : '接入交换机', 'itop', true);
  }
  let multiSourceHosts = 0;
  for (const [hostKey, sws] of hostSwitches) {
    if (sws.size > 1) multiSourceHosts += 1;
    const n = nodes.get(hostKey);
    if (n) n.netObserverCount = sws.size;
  }

  // 交换机层级：沿 ND↔ND 边向上，无上游者为核心/出口（layer 0）
  const ndLayer = new Map<string, number>();
  const resolveNdLayer = (key: string, seen = new Set<string>()): number => {
    const cached = ndLayer.get(key);
    if (cached !== undefined) return cached;
    if (seen.has(key)) return 0;
    seen.add(key);
    const ups = ndUpstream.get(key);
    const l = !ups || ups.length === 0 ? 0 : 1 + Math.max(...ups.map(u => resolveNdLayer(u, seen)));
    ndLayer.set(key, l);
    return l;
  };
  for (const key of nodes.keys()) {
    if (key.startsWith('NetworkDevice:')) resolveNdLayer(key);
  }
  // 终端设备的网络层级 = 接入交换机层级 + 1
  for (const [hostKey, sws] of hostSwitches) {
    const n = nodes.get(hostKey);
    if (!n) continue;
    const layers = [...sws].map(k => ndLayer.get(k)).filter((v): v is number => v !== undefined);
    if (layers.length) n.netLayer = Math.min(...layers) + 1;
  }
  for (const [k, l] of ndLayer) {
    const n = nodes.get(k);
    if (n) n.netLayer = l;
  }

  // ── 运行层：OS 作为**设备属性**，不再是独立节点 ──
  //
  // 2026-11-29 方案 A 改造。旧实现从本地 servers 表造 OsHost 虚拟节点，
  // 再用「名字后缀匹配」把 Server 连过去，实测 226 条边里 189 条（83%）
  // 是**同名镜像**（`Server:10.0.20.20 → OsHost:10.0.20.20` 名字一字不差），
  // 等于把同一台机器在图上画了两遍；还出现过 `OA数据库-1 ↔ OA数据库-2`
  // 互为关联的环。
  //
  // 现在 OS 由 cipipe 治理后写入 iTop 的 Server.osfamily_id / osversion_id，
  // 这里只把这两个字段**读出来挂在节点上**，前端显示成徽章。
  // OS 没有生命周期、没有位置、没有责任人 —— 它是属性，不是资产。

  // ── 计数与轴归属 ──
  const nodeList = [...nodes.values()];
  const byKey = new Map(nodeList.map(n => [n.key, n]));
  for (const e of edges) {
    const f = byKey.get(e.from);
    const t = byKey.get(e.to);
    if (f) {
      f.children += 1;
      if (!f.axes.includes(e.axis)) f.axes.push(e.axis);
    }
    if (t) {
      t.parents += 1;
      if (!t.axes.includes(e.axis)) t.axes.push(e.axis);
      if (e.axis === 'host' && !t.dims.host) t.dims.host = f?.name;
      if (e.axis === 'network' && !t.dims.network) t.dims.network = f?.name;
      if (e.axis === 'storage' && !t.dims.storage) t.dims.storage = f?.name;
    }
  }

  // ── 虚机网络位置推导（不建边）──
  // 模型依据：VirtualMachine 是 VirtualDevice（无物理端口），iTop 因此拒绝把它
  // 写成 lnkConnectableCIToNetworkDevice 的 connectableci —— 这是模型正确，不是缺陷。
  // 虚机的网络可达性只能经宿主链继承：VM → Hypervisor → Server → 接入交换机。
  // 这条推导也说明了「多维度拓扑」的意义：单轴断处可跨轴续接。
  const hostUp = new Map<string, string[]>();
  const netUp = new Map<string, { sw: string; port: string }[]>();
  for (const e of edges) {
    if (e.axis === 'host') {
      const arr = hostUp.get(e.from);
      if (arr) arr.push(e.to); else hostUp.set(e.from, [e.to]);
    }
    if (e.axis === 'network') {
      const arr = netUp.get(e.from);
      if (arr) arr.push({ sw: e.to, port: e.relation });
      else netUp.set(e.from, [{ sw: e.to, port: e.relation }]);
    }
  }
  for (const n of nodeList) {
    if (n.class !== 'VirtualMachine' || n.netLayer !== undefined) continue;
    const hvKey = hostUp.get(n.key)?.[0];
    if (!hvKey) continue;
    const hostKey = hostUp.get(hvKey)?.[0];
    if (!hostKey) continue;
    const sw = netUp.get(hostKey)?.[0];
    const hostNode = nodes.get(hostKey);
    n.netVia = {
      host: hostNode?.name ?? hostKey,
      switchName: sw ? nodes.get(sw.sw)?.name : undefined,
      port: sw?.port,
    };
    // 层级也继承宿主机（+1 表示经虚拟化一跳）
    if (hostNode?.netLayer !== undefined) n.netLayer = hostNode.netLayer + 1;
  }

  // ── 统计（OS 层是 Zabbix 主机虚拟类，不属 iTop CI，单独计量）──
  const nativeNodes = nodeList.filter(n => n.class !== 'OsHost');
  const byClass: Record<string, number> = {};
  for (const n of nativeNodes) byClass[n.class] = (byClass[n.class] ?? 0) + 1;

  const isolated = nativeNodes
    .filter(n => n.children === 0 && n.parents === 0)
    .map(n => n.key);
  const byAxis = {
    children: nativeNodes.filter(n => n.children > 0).length,
    host: nativeNodes.filter(n => n.axes.includes('host')).length,
    storage: nativeNodes.filter(n => n.axes.includes('storage')).length,
    network: nativeNodes.filter(n => n.axes.includes('network')).length,
    db: nativeNodes.filter(n => n.axes.includes('db')).length,
    rack: nativeNodes.filter(n => n.axes.includes('rack')).length,
    uses: nativeNodes.filter(n => n.axes.includes('uses')).length,
  };

  // ── 网络轴根源聚合 ──
  const netParents = new Map<string, string[]>();
  for (const e of edges) {
    if (e.axis !== 'network') continue;
    const arr = netParents.get(e.from);
    if (arr) arr.push(e.to); else netParents.set(e.from, [e.to]);
  }
  const rootCache = new Map<string, string>();
  const findRoot = (key: string, seen = new Set<string>()): string => {
    const cached = rootCache.get(key);
    if (cached) return cached;
    if (seen.has(key)) return key;
    seen.add(key);
    const ups = netParents.get(key);
    if (!ups || ups.length === 0) {
      rootCache.set(key, key);
      return key;
    }
    const root = findRoot(ups[0], seen);
    rootCache.set(key, root);
    return root;
  };
  const rootCount = new Map<string, number>();
  for (const n of nativeNodes) {
    if (!n.axes.includes('network')) continue;
    const root = findRoot(n.key);
    rootCount.set(root, (rootCount.get(root) ?? 0) + 1);
  }
  const networkRoots = [...rootCount.entries()]
    .map(([root, count]) => ({ root: byKey.get(root)?.name ?? root, count }))
    .sort((a, b) => b.count - a.count);

  // ── 数据缺口 ──
  const gaps: string[] = [];
  if (byAxis.storage === 0) {
    gaps.push(`${AXIS_META.storage.label}：CMDB 无存储卷数据（LogicalVolume 为空）`);
  } else {
    gaps.push(
      `${AXIS_META.storage.label}：已入 CMDB 存储卷 ${byClass.LogicalVolume ?? 0} 个（存储系统 ← 卷），` +
      '但**卷↔主机挂载关系未采集**（lnkServerToVolume 为空），因此存储轴无法连到服务器/虚机',
    );
  }
  if (adjacency.length === 0) {
    gaps.push('网络轴：CMDB 无网络邻接（lnkConnectableCIToNetworkDevice 为空）—— 需在 cipipe 执行 netadj push / netadj cdp');
  }
  if (byAxis.network > 0 && ndLayer.size > 0) {
    const layer0 = [...ndLayer.entries()].filter(([, l]) => l === 0).length;
    gaps.push(
      `网络轴：CMDB 交换机互联 ${ndUpstream.size} 台已建有上联；${layer0} 台无上联记录` +
      '（其中含真正的核心/出口，也含 CDP 尚未采集到的交换机——如需补全请扩采并重跑 netadj cdp）',
    );
  }
  // 网络位置未知的设备 —— 必须显式说出来，不能静默空白。
  // 背景（2026-11-29）：CMDB 里 412 条 SVI 广播域邻接被清理（VLAN 归属不是物理接入），
  // 之后相当一批设备没有任何 network 边。这是**真实状态**：
  //   它们接在 SNMP 不可达的交换机上，FDB 采不到物理端口，
  //   所以只知道"在哪个 VLAN"，不知道"在哪个口" —— 后者本来也不该进 CMDB。
  // 把规模报出来，运维才知道该去开通网段，而不是以为看板坏了。
  if (byAxis.network > 0) {
    const netLinked = new Set<string>();
    for (const e of edges) {
      if (e.axis !== 'network') continue;
      netLinked.add(e.from);
      netLinked.add(e.to);
    }
    const unknownByClass: Record<string, number> = {};
    for (const n of nativeNodes) {
      if (n.class !== 'Server' && n.class !== 'StorageSystem') continue;
      if (netLinked.has(n.key)) continue;
      unknownByClass[n.class] = (unknownByClass[n.class] ?? 0) + 1;
    }
    const parts = Object.entries(unknownByClass)
      .map(([cls, n]) => `${cls} ${n} 台`).join('、');
    if (parts) {
      gaps.push(
        `网络轴：${parts}在 CMDB 中无物理接入记录（网络位置未知）—— ` +
        'SVI 广播域观测已按架构定位总纲清理（VLAN 归属≠物理接入）；' +
        '这些设备多接在 SNMP 不可达的交换机上，FDB 采不到端口。' +
        '开通网段后 `cipipe fdb push` 会自动补全',
      );
    }
  }
  if (byAxis.network === 0 && adjacency.length > 0) {
    gaps.push('网络轴：CMDB 邻接的主机未匹配到本次拉取的对象（如虚机邻接在 iTop 无对应关联类）');
  }
  if (byAxis.os === 0) {
    gaps.push('运行层：本地 Zabbix 主机表未匹配到 OS 层（物理机命名不含硬件后缀？）');
  }
  if (nameFallback > 0) {
    gaps.push(`关联质量：${nameFallback} 条关系靠友好名文本降级匹配（数字外键缺失），${idJoin} 条为精确外键`);
  }
  // 指向占位宿主 = 真实未关联（占位对象已从图中剔除，这里显式说明缺口规模）
  const unlinkedParts = Object.entries(unlinkedByClass)
    .map(([cls, n]) => `${cls} ${n} 个`)
    .join('、');
  if (unlinkedParts) {
    gaps.push(`未关联：${unlinkedParts}指向占位宿主（ZBX-*-Unassigned），已在图中省略 —— 这是 CMDB 关联缺口，需治理补全`);
  }

  const result: RelGraph = {
    generatedAt: new Date().toISOString(),
    stats: {
      totalRaw: raw.length,
      total: nativeNodes.length,
      osNodes: nodeList.length - nativeNodes.length,
      dupCount,
      isolated: isolated.length,
      byAxis,
      byClass,
      idJoin,
      nameFallback,
      multiSourceHosts,
    },
    nodes: nodeList,
    edges,
    isolated,
    networkRoots,
    gaps,
  };
  cache.set(cacheKey, { at: Date.now(), dup: includeDup, org, graph: result });
  return result;
}

/** 极简模式：只返回统计与孤立样例（供看板首屏，避免传全量节点） */
export async function buildRelationSummary(
  includeDup = false,
  force = false,
  orgId?: string,
) {
  const g = await buildRelationGraph(includeDup, force, orgId);
  return {
    generatedAt: g.generatedAt,
    stats: g.stats,
    networkRoots: g.networkRoots,
    gaps: g.gaps,
    isolatedSample: g.isolated.slice(0, 50),
    isolatedTotal: g.isolated.length,
  };
}
