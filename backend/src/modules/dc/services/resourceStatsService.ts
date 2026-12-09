/**
 * resourceStatsService — 资源工作台统计（只读聚合）
 *
 * 目标：把「运维到底有多少资源、都是什么、状态如何」一次算清楚，供
 * `/workbench` 首屏展示。统计口径按资源类型拆开，不做「模糊总数」：
 * 物理机 / 虚拟机 / 数据库实例 / 数据库集群 / 存储系统 / 存储卷 /
 * 网络设备 / 虚拟化宿主 / 操作系统 / 内核。
 *
 * 数据来源与纪律：
 *   · CMDB 资产统计：iTop REST（按类批量拉，**不直连 iTop 库**，遵循 P1–P5）；
 *   · 操作系统：iTop 的 Server.osfamily_name / osversion_name（cipipe 解析后写入）；
 *   · 内核版本、物理机在线状态：Zabbix（aiops 已有持久化连接配置）。
 *     Zabbix 未配置或拉取失败时**降级但不编造**：内核段为空、在线状态回退
 *     到 iTop 生命周期并在 gaps 中说明。
 *
 * 缓存：5 分钟。全量统计涉及十余次 iTop 查询 + 两次 Zabbix 查询，
 * 不适合每次进页面都跑；需要实时数据时前端带 `refresh=1`。
 *
 * 本服务纯只读：不写 iTop、不写 Zabbix、不写本地库。
 */

import { itopClient } from '../../cmdb-sync/services/itopClient';
import { zabbixConnectionStore } from '../../monitor/services/zabbixConnectionStore';
import { isDupResidue, isPlaceholderName, parseObjectId } from './ciFilters';
import { logger } from '../../../utils/logger';

// ============================================================
// 类型
// ============================================================

export interface CountItem {
  name: string;
  count: number;
  /** 原始 iTop 类名（仅 types 分布使用，供前端跳转到 CI 明细按类筛选） */
  class?: string;
}

export interface ResourceStats {
  generatedAt: string;
  /** 视图作用域：all=管理视角；org=单租户（iTop organization） */
  scope?: { mode: 'all' | 'org'; orgId?: string };
  source: {
    itop: boolean;
    zabbix: boolean;
    /** 统计是否来自缓存 */
    cached: boolean;
  };
  /** 关键资源数量（按类型拆开，不合并成模糊总数） */
  totals: {
    ci: number;
    servers: number;
    virtualMachines: number;
    databases: number;
    dbClusters: number;
    storageSystems: number;
    volumes: number;
    networkDevices: number;
    networkLinks: number;
    vlans: number;
    hypervisors: number;
    osFamilies: number;
    osVersions: number;
    kernelVersions: number;
  };
  /** CMDB 对象类型分布（含机柜/机箱/应用系统等） */
  types: CountItem[];
  /** 运行状态：虚拟机用 iTop power_state；物理机优先 Zabbix 可用性 */
  power: {
    servers: {
      inUse: number;
      off: number;
      unknown: number;
      /** 判定依据：zabbix=监控可用性；lifecycle=iTop 生命周期兜底 */
      basis: 'zabbix' | 'lifecycle';
      /** 匹配到 Zabbix 监控主机的物理机数 */
      monitored: number;
    };
    virtualMachines: {
      running: number;
      stopped: number;
      suspended: number;
      unknown: number;
    };
  };
  /** 物理机生命周期（iTop status 原样计数，供状态细分对照） */
  serverLifecycle: CountItem[];
  os: {
    /** 大类：Windows / Linux / Unix / 其他 / 未采集 */
    classes: CountItem[];
    /** 发行版大类（iTop OSFamily）：Red Hat / Oracle Linux / Windows ... */
    families: CountItem[];
    /** 具体版本（family + version） */
    versions: CountItem[];
    /** 内核主版本（Zabbix system.sw.os / system.uname，Linux 按 major.minor 归并） */
    kernels: CountItem[];
    /** Windows 构建号（NT 6.3.9600 / 10.0.14393） */
    windowsBuilds: CountItem[];
    /** 内核完整 release（前 10，便于定位具体补丁） */
    kernelReleases: CountItem[];
    coverage: {
      serversWithOs: number;
      serversTotal: number;
      vmsWithOs: number;
      vmsTotal: number;
      hostsWithKernel: number;
      zabbixHosts: number;
    };
  };
  network: {
    byType: CountItem[];
    byVendor: CountItem[];
    links: number;
    vlans: number;
    ipInterfaces: number;
  };
  storage: {
    systems: number;
    volumes: number;
    /** 卷最多的存储系统（前 10） */
    topSystems: CountItem[];
    /** 一个卷都没有的存储系统数量（采集/建模缺口） */
    systemsWithoutVolumes: number;
    volumeMounts: number;
  };
  virtualization: {
    hypervisors: number;
    /** 承载虚拟机最多的宿主（前 10） */
    topHosts: CountItem[];
    /** 没有宿主归属的虚拟机 */
    vmsWithoutHost: number;
  };
  database: {
    instances: number;
    clusters: number;
    byTopology: CountItem[];
    /** 实例最多的集群（前 10） */
    topClusters: CountItem[];
  };
  /** 数据缺口：宁可显式说明，也不让 0 看起来像真实值 */
  gaps: string[];
}

// ============================================================
// iTop 拉取
// ============================================================

interface ItopEntry {
  class: string;
  key: string | number;
  fields: Record<string, unknown>;
}

function fieldStr(fields: Record<string, unknown>, key: string): string {
  const v = fields[key];
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

/** 设备类模板（SNMP / BMC / ODBC）：这类主机本来就没有操作系统 */
function isDeviceOnly(fields: Record<string, unknown>): boolean {
  const tpl = String(fields.os_templates ?? '').toLowerCase();
  if (!tpl) return false;
  return /by snmp|by odbc|bmc|idrac|ilo|imm/.test(tpl);
}

function fieldNum(fields: Record<string, unknown>, key: string): number {
  const n = Number(fields[key]);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 按类批量拉 iTop 对象。
 * 失败时先按完整字段重试一次；仍失败则降级为只取 name（保数量统计），
 * 不让一个类的字段差异拖垮整页。
 */
async function fetchClass(cls: string, outputFields: string): Promise<ItopEntry[]> {
  const attempt = async (fields: string): Promise<ItopEntry[] | null> => {
    try {
      const res = await itopClient.getObjects<Record<string, unknown>>(cls, `SELECT ${cls}`, fields);
      if (!res.success || !res.data) {
        logger.warn(`resourceStats: 拉取 ${cls} 失败 ${res.error ?? ''}`);
        return null;
      }
      return Object.values(res.data.objects).map(entry => ({
        class: entry.class || cls,
        key: entry.key,
        fields: entry.fields,
      }));
    } catch (err) {
      logger.warn(`resourceStats: 拉取 ${cls} 异常 ${(err as Error).message}`);
      return null;
    }
  };

  const full = await attempt(outputFields);
  if (full) return full;
  if (outputFields !== 'name') {
    const lean = await attempt('name');
    if (lean) return lean;
  }
  return [];
}

/** 计数辅助：把字符串计数聚合成按数量降序的列表 */
function tally(values: Iterable<string>, emptyLabel = '未采集'): CountItem[] {
  const map = new Map<string, number>();
  for (const raw of values) {
    const name = (raw ?? '').trim() || emptyLabel;
    map.set(name, (map.get(name) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

function topN(items: CountItem[], n: number): CountItem[] {
  return items.slice(0, n);
}

// ---- OS 大类归并 ----

const LINUX_FAMILIES = /(linux|red hat|rhel|centos|rocky|alma|oracle|ubuntu|debian|suse|kylin|uos|openEuler|fedora|anolis)/i;
const UNIX_FAMILIES = /(aix|hp-ux|solaris|unix|bsd)/i;
const WINDOWS_FAMILIES = /(windows|microsoft)/i;

function osClassOf(family: string): string {
  const f = family.trim();
  if (!f) return '未采集';
  if (WINDOWS_FAMILIES.test(f)) return 'Windows';
  if (UNIX_FAMILIES.test(f)) return 'Unix';
  if (LINUX_FAMILIES.test(f)) return 'Linux';
  return '其他';
}

// ---- Zabbix ----

interface ZbxInterface {
  ip?: string;
  dns?: string;
  main?: string;
  type?: string;
  available?: string;
}

interface ZbxHost {
  hostid: string;
  host: string;
  name?: string;
  status?: string;
  interfaces?: ZbxInterface[];
}

interface ZbxSnapshot {
  hosts: ZbxHost[];
  /** hostid → OS/内核原文（system.sw.os 优先，system.uname 兜底） */
  osText: Map<string, string>;
}

interface ParsedKernel {
  kind: 'linux' | 'windows';
  /** Linux: major.minor（3.10 / 5.4）；Windows: 构建号（14393 / 9600） */
  major: string;
  /** 完整 release */
  full: string;
}

function parseKernel(raw: string): ParsedKernel | null {
  const s = (raw ?? '').trim();
  if (!s) return null;

  // Linux，两种写法：
  //   system.sw.os: "Linux version 3.10.0-1160.el7.x86_64 (mockbuild@...)"
  //   system.uname: "Linux zydb11 5.4.17-2102.201.3.el7uek.x86_64 #2 SMP ..."
  let m = s.match(/Linux version\s+([^\s]+)/i);
  if (!m) m = s.match(/^Linux\s+\S+\s+([0-9][^\s]*)/i);
  if (m) {
    const full = m[1];
    const mm = full.match(/^(\d+\.\d+)/);
    return { kind: 'linux', major: mm ? mm[1] : full, full };
  }

  // Windows：NT 版本（10.0.14393 / 6.3.9600）优先，其次构建号（14393.7426 / Build 14393）
  //   system.uname: "Windows VR-SSAPPN9 10.0.14393 Microsoft Windows Server 2016 ..."
  //   system.sw.os: "Windows Server 2016 Datacenter 14393.7426.amd64fre... Build 14393.7428"
  if (/^Windows/i.test(s)) {
    const nt = s.match(/\b(\d+\.\d+\.\d{4,5})\b/);
    if (nt) {
      return { kind: 'windows', major: nt[1].split('.').slice(0, 3).join('.'), full: nt[1] };
    }
    const build = s.match(/\bBuild\s+(\d{4,5})/i) ?? s.match(/\b(\d{4,5})\.\d+/);
    if (build) return { kind: 'windows', major: `Build ${build[1]}`, full: s.slice(0, 80) };
    return null;
  }

  // 兜底：取第一个像版本号的串
  m = s.match(/(\d+\.\d+(?:[.\-][\w.]+)?)/);
  if (m) {
    const mm = m[1].match(/^(\d+\.\d+)/);
    return { kind: 'linux', major: mm ? mm[1] : m[1], full: m[1] };
  }
  return null;
}

/** 单次 Zabbix JSON-RPC 调用（失败返回 null，不抛错） */
async function zabbixRpc<T>(
  url: string,
  auth: string,
  timeoutMs: number,
  method: string,
  params: Record<string, unknown>,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json-rpc', Authorization: `Bearer ${auth}` },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
      signal: controller.signal,
    });
    const json = (await resp.json()) as { result?: T; error?: { message: string; data?: string } };
    if (json.error) {
      logger.warn(`resourceStats: Zabbix ${method} 失败 ${json.error.message} ${json.error.data ?? ''}`);
      return null;
    }
    return json.result ?? null;
  } catch (err) {
    logger.warn(`resourceStats: Zabbix ${method} 异常 ${(err as Error).message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchZabbixSnapshot(): Promise<ZbxSnapshot | null> {
  const config = zabbixConnectionStore.get();
  if (!config) return null;
  const auth = await zabbixConnectionStore.resolveAuth(config);
  if (!auth) return null;
  const timeoutMs = config.timeoutMs ?? 15000;

  const hosts = await zabbixRpc<ZbxHost[]>(config.url, auth, timeoutMs, 'host.get', {
    output: ['hostid', 'host', 'name', 'status'],
    selectInterfaces: ['ip', 'dns', 'main', 'type', 'available'],
  });
  if (!hosts) return null;

  const [unameItems, swosItems] = await Promise.all([
    zabbixRpc<Array<{ hostid: string; lastvalue?: string }>>(
      config.url, auth, timeoutMs, 'item.get',
      { output: ['hostid', 'lastvalue'], filter: { key_: ['system.uname'] }, webitems: false },
    ),
    zabbixRpc<Array<{ hostid: string; lastvalue?: string }>>(
      config.url, auth, timeoutMs, 'item.get',
      { output: ['hostid', 'lastvalue'], filter: { key_: ['system.sw.os'] }, webitems: false },
    ),
  ]);

  // cipipe 的 OS 识别顺序：system.sw.os 优先（覆盖更好、含发行版线索），
  // system.uname 兜底。但 Windows 的 NT 版本（6.3.9600 / 10.0.14393）只在
  // uname 里，sw.os 只有构建号，所以 Windows 反过来优先 uname。
  const unameMap = new Map<string, string>();
  const swosMap = new Map<string, string>();
  for (const item of unameItems ?? []) {
    const v = (item.lastvalue ?? '').trim();
    if (item.hostid && v) unameMap.set(String(item.hostid), v);
  }
  for (const item of swosItems ?? []) {
    const v = (item.lastvalue ?? '').trim();
    if (item.hostid && v) swosMap.set(String(item.hostid), v);
  }

  const osText = new Map<string, string>();
  const hostIds = new Set([...unameMap.keys(), ...swosMap.keys()]);
  for (const hostid of hostIds) {
    const u = unameMap.get(hostid) ?? '';
    const s = swosMap.get(hostid) ?? '';
    const pu = parseKernel(u);
    const ps = parseKernel(s);
    let chosen = u || s;
    if (pu && ps) {
      chosen = pu.kind === 'windows' && ps.kind === 'windows' ? u : pu.kind === 'linux' ? s : u;
    } else if (ps && !pu) {
      chosen = s;
    }
    if (chosen) osText.set(hostid, chosen);
  }

  return { hosts, osText };
}

// ============================================================
// 统计构建
// ============================================================

interface CacheEntry {
  at: number;
  stats: ResourceStats;
}

/** 按作用域缓存：全体 + 每个租户各一份，避免切租户时互相覆盖 */
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function invalidateResourceStats(): void {
  cache.clear();
}

const CLASS_LABELS: Record<string, string> = {
  Server: '物理服务器',
  VirtualMachine: '虚拟机',
  DBServer: '数据库实例',
  DBCluster: '数据库集群',
  NetworkDevice: '网络设备',
  StorageSystem: '存储系统',
  LogicalVolume: '存储卷 / LUN',
  Hypervisor: '虚拟化宿主',
  Rack: '机柜',
  Enclosure: '机箱',
  ApplicationSolution: '应用系统',
  Cloud: '云平台',
  NAS: 'NAS',
  PDU: 'PDU',
  UPS: 'UPS',
  Phone: '电话',
};

export async function buildResourceStats(
  force = false,
  orgId?: string,
): Promise<ResourceStats> {
  const org = (orgId ?? '').trim();
  const cacheKey = org ? `org:${org}` : 'all';
  const hit = cache.get(cacheKey);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.stats, source: { ...hit.stats.source, cached: true } };
  }

  const [
    rawServers,
    rawVms,
    rawHypervisors,
    rawDbServers,
    rawDbClusters,
    rawNetworkDevices,
    rawStorageSystems,
    rawVolumes,
    rawLinks,
    rawVlans,
    rawIpInterfaces,
    rawVolumeMounts,
    rawFunctionalCi,
    physicalInterfaces,
    zabbix,
  ] = await Promise.all([
    fetchClass('Server', 'name,status,managementip,osfamily_id,osfamily_name,osversion_id,osversion_name,brand_name,model_name,serialnumber,org_id'),
    fetchClass('VirtualMachine', 'name,power_state,managementip,virtualhost_id,virtualhost_id_friendlyname,osfamily_id,osfamily_name,osversion_id,osversion_name,org_id'),
    fetchClass('Hypervisor', 'name,managementip,server_id,server_id_friendlyname,org_id'),
    fetchClass('DBServer', 'name,db_topology,db_listener_ip,dbcluster_id,dbcluster_id_friendlyname,org_id'),
    fetchClass('DBCluster', 'name,listener_ip,cluster_type,org_id'),
    fetchClass('NetworkDevice', 'name,status,managementip,brand_name,model_name,networkdevicetype_id,networkdevicetype_id_friendlyname,org_id'),
    fetchClass('StorageSystem', 'name,brand_name,model_name,org_id'),
    fetchClass('LogicalVolume', 'name,size,lun_id,raid_level,storagesystem_id,storagesystem_id_friendlyname'),
    fetchClass('lnkConnectableCIToNetworkDevice', 'connectableci_id,networkdevice_id'),
    fetchClass('VLAN', 'name,org_id'),
    fetchClass('IPInterface', 'name'),
    fetchClass('lnkServerToVolume', 'server_id,logicalvolume_id'),
    fetchClass('FunctionalCI', 'name,finalclass,org_id'),
    fetchClass('PhysicalInterface', 'connectableci_id'),
    fetchZabbixSnapshot(),
  ]);

  // 单租户视图：按 iTop organization 过滤。租户锚点用 iTop org（当前唯一
  // 已经落在资源上的边界）；dc_orgs 的企业/机房仍用于看板的层级导航。
  const scoped = (rows: ItopEntry[]): ItopEntry[] => (
    org ? rows.filter(e => fieldStr(e.fields, 'org_id') === org) : rows
  );
  const scopedFunctionalCi = scoped(rawFunctionalCi);
  const scopeStorage = scoped(rawStorageSystems);
  const scopeIds = new Set<number>();
  for (const rows of [
    scoped(rawServers), scoped(rawVms), scoped(rawHypervisors),
    scoped(rawDbServers), scopeStorage, scoped(rawNetworkDevices),
  ]) {
    for (const e of rows) {
      const id = parseObjectId(e.key);
      if (id != null) scopeIds.add(id);
    }
  }
  const storageIds = new Set<number>();
  for (const e of scopeStorage) {
    const id = parseObjectId(e.key);
    if (id != null) storageIds.add(id);
  }

  // 剔除同步重复残渣（__DUP_*）：它们不是独立资产。
  // LogicalVolume 没有 org_id，单租户视图按所属存储系统归属。
  const cleanServers = scoped(rawServers).filter(e => !isDupResidue(fieldStr(e.fields, 'name')));
  const cleanVms = scoped(rawVms).filter(e => !isDupResidue(fieldStr(e.fields, 'name')));
  const cleanNetwork = scoped(rawNetworkDevices).filter(e => !isDupResidue(fieldStr(e.fields, 'name')));
  const cleanStorage = scopeStorage.filter(e => !isDupResidue(fieldStr(e.fields, 'name')));
  const cleanVolumes = rawVolumes
    .filter(e => !org || storageIds.has(fieldNum(e.fields, 'storagesystem_id')))
    .filter(e => !isDupResidue(fieldStr(e.fields, 'name')));
  const hypervisors = scoped(rawHypervisors);
  const dbServers = scoped(rawDbServers);
  const dbClusters = scoped(rawDbClusters);
  const vlans = scoped(rawVlans);
  const functionalCi = scopedFunctionalCi;
  const links = org
    ? rawLinks.filter(e => scopeIds.has(fieldNum(e.fields, 'connectableci_id')))
    : rawLinks;
  const volumeMounts = org
    ? rawVolumeMounts.filter(e => scopeIds.has(fieldNum(e.fields, 'server_id')))
    : rawVolumeMounts;
  // IPInterface 本身没有 org_id；单租户视图按物理接口的 connectableci_id 归属。
  const ipInterfaces = org
    ? physicalInterfaces.filter(e => scopeIds.has(fieldNum(e.fields, 'connectableci_id')))
    : rawIpInterfaces;

  // ---- Zabbix：内核 + 物理机在线状态 ----
  const kernelCounts = new Map<string, number>();
  const kernelFullCounts = new Map<string, number>();
  const windowsBuildCounts = new Map<string, number>();
  const availabilityByIp = new Map<string, 'online' | 'offline' | 'unknown'>();
  const availabilityByName = new Map<string, 'online' | 'offline' | 'unknown'>();

  const zabbixConfigured = zabbix !== null;
  // 单租户视图下，内核统计只取该租户资源匹配到的 Zabbix 主机；
  // 否则会出现「租户只有 3 台机器，内核分布却有 400 台」。
  const orgHostIds = new Set<string>();
  if (org && zabbix) {
    const orgIps = new Set<string>();
    const orgNames = new Set<string>();
    for (const e of [...cleanServers, ...cleanVms]) {
      const ip = fieldStr(e.fields, 'managementip');
      const name = fieldStr(e.fields, 'name');
      if (ip) orgIps.add(ip);
      if (name) orgNames.add(name.toLowerCase());
    }
    for (const host of zabbix.hosts) {
      const ifs = Array.isArray(host.interfaces) ? host.interfaces : [];
      const hit = ifs.some(i => (i.ip && orgIps.has(i.ip.trim()))
        || (i.dns && orgIps.has(i.dns.trim())))
        || orgNames.has(host.host.trim().toLowerCase())
        || (host.name ? orgNames.has(host.name.trim().toLowerCase()) : false);
      if (hit) orgHostIds.add(String(host.hostid));
    }
  }
  if (zabbix) {
    for (const host of zabbix.hosts) {
      const ifs = Array.isArray(host.interfaces) ? host.interfaces : [];
      let state: 'online' | 'offline' | 'unknown' = 'unknown';
      if (host.status !== '1') {
        if (ifs.some(i => i.available === '1')) state = 'online';
        else if (ifs.some(i => i.available === '2')) state = 'offline';
      }
      for (const i of ifs) {
        if (i.ip && i.ip.trim()) availabilityByIp.set(i.ip.trim(), state);
        if (i.dns && i.dns.trim()) availabilityByIp.set(i.dns.trim(), state);
      }
      availabilityByName.set(host.host.trim().toLowerCase(), state);
      if (host.name) availabilityByName.set(host.name.trim().toLowerCase(), state);
    }

    for (const [hostid, raw] of zabbix.osText.entries()) {
      if (org && !orgHostIds.has(String(hostid))) continue;
      const parsed = parseKernel(raw);
      if (!parsed) continue;
      if (parsed.kind === 'windows') {
        windowsBuildCounts.set(parsed.major, (windowsBuildCounts.get(parsed.major) ?? 0) + 1);
      } else {
        kernelCounts.set(parsed.major, (kernelCounts.get(parsed.major) ?? 0) + 1);
        kernelFullCounts.set(parsed.full, (kernelFullCounts.get(parsed.full) ?? 0) + 1);
      }
    }
  }

  // ---- 物理机运行状态 ----
  let srvInUse = 0;
  let srvOff = 0;
  let srvUnknown = 0;
  let monitored = 0;
  for (const entry of cleanServers) {
    const name = fieldStr(entry.fields, 'name');
    const ip = fieldStr(entry.fields, 'managementip');
    let state: 'online' | 'offline' | 'unknown' | undefined;
    if (zabbixConfigured) {
      state = (ip && availabilityByIp.get(ip))
        || availabilityByIp.get(name)
        || availabilityByName.get(name.toLowerCase());
      if (state !== undefined) monitored += 1;
    }
    if (!state) {
      // 兜底：iTop 生命周期。production=在用，obsolete=停用，其余未知
      const status = fieldStr(entry.fields, 'status').toLowerCase();
      state = status === 'production' ? 'online' : status === 'obsolete' ? 'offline' : 'unknown';
    }
    if (state === 'online') srvInUse += 1;
    else if (state === 'offline') srvOff += 1;
    else srvUnknown += 1;
  }

  // ---- 虚拟机运行状态 ----
  let vmRunning = 0;
  let vmStopped = 0;
  let vmSuspended = 0;
  let vmUnknown = 0;
  for (const entry of cleanVms) {
    const ps = fieldStr(entry.fields, 'power_state').toLowerCase();
    if (ps === 'running') vmRunning += 1;
    else if (ps === 'stopped') vmStopped += 1;
    else if (ps === 'suspended') vmSuspended += 1;
    else vmUnknown += 1;
  }

  // ---- 生命周期 ----
  const lifecycle = tally(
    cleanServers.map(e => {
      const s = fieldStr(e.fields, 'status').toLowerCase();
      if (s === 'production') return '在用（production）';
      if (s === 'stock') return '库存（stock）';
      if (s === 'implementation') return '实施中（implementation）';
      if (s === 'obsolete') return '已退役（obsolete）';
      return '未设置';
    }),
    '未设置',
  );

  // ---- 操作系统 ----
  const osFamilyValues: string[] = [];
  const osVersionValues: string[] = [];
  let serversWithOs = 0;
  let vmsWithOs = 0;
  let osWithVersion = 0;

  let deviceOnlySkipped = 0;
  for (const entry of cleanServers) {
    // BMC / SNMP / ODBC 设备没有操作系统，统计 OS 时直接排除，
    // 否则会被算成「未采集」，让覆盖率看起来像数据缺失。
    if (isDeviceOnly(entry.fields)) { deviceOnlySkipped += 1; continue; }
    const fam = fieldStr(entry.fields, 'osfamily_name');
    const ver = fieldStr(entry.fields, 'osversion_name');
    osFamilyValues.push(fam);
    if (fam) {
      serversWithOs += 1;
      // 没有版本时只显示发行版，不再拼「（版本未采集）」这种噪音
      osVersionValues.push(ver ? `${fam} ${ver}` : fam);
      if (ver) osWithVersion += 1;
    }
  }
  for (const entry of cleanVms) {
    if (isDeviceOnly(entry.fields)) { deviceOnlySkipped += 1; continue; }
    const fam = fieldStr(entry.fields, 'osfamily_name');
    const ver = fieldStr(entry.fields, 'osversion_name');
    // 与物理机一致：没有 OS 的 VM 也计入「未采集」，否则大类/发行版分布
    // 只统计了有值的 VM，和 vmsTotal 对不上（2026-12-07 修正）。
    osFamilyValues.push(fam);
    if (fam) {
      vmsWithOs += 1;
      osVersionValues.push(ver ? `${fam} ${ver}` : fam);
      if (ver) osWithVersion += 1;
    }
  }
  if (deviceOnlySkipped > 0) {
    gaps.push(`OS 统计已排除 ${deviceOnlySkipped} 台设备类主机（SNMP/BMC/ODBC，本就没有操作系统）。`);
  }

  const osFamilyCounts = tally(osFamilyValues);
  const osVersions = tally(osVersionValues);
  const osClasses = tally(osFamilyValues.map(osClassOf));
  const kernelList = [...kernelCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const kernelReleaseList = [...kernelFullCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const windowsBuildList = [...windowsBuildCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // ---- 网络 ----
  const networkByType = tally(
    cleanNetwork.map(e => fieldStr(e.fields, 'networkdevicetype_id_friendlyname') || '未分类'),
    '未分类',
  );
  const networkByVendor = tally(
    cleanNetwork.map(e => fieldStr(e.fields, 'brand_name') || '未采集'),
  );

  // ---- 存储 ----
  const volumeBySystem = new Map<string, number>();
  for (const entry of cleanVolumes) {
    const sys = fieldStr(entry.fields, 'storagesystem_id_friendlyname') || '未关联存储系统';
    volumeBySystem.set(sys, (volumeBySystem.get(sys) ?? 0) + 1);
  }
  const topSystems = [...volumeBySystem.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const systemsWithVolumes = new Set(
    cleanVolumes
      .map(e => fieldStr(e.fields, 'storagesystem_id_friendlyname'))
      .filter(Boolean),
  );
  const systemsWithoutVolumes = cleanStorage.filter(
    e => !systemsWithVolumes.has(fieldStr(e.fields, 'name')),
  ).length;

  // ---- 虚拟化 ----
  const vmsByHost = new Map<string, number>();
  let vmsWithoutHost = 0;
  for (const entry of cleanVms) {
    const host = fieldStr(entry.fields, 'virtualhost_id_friendlyname');
    if (fieldNum(entry.fields, 'virtualhost_id') === 0 || !host || isPlaceholderName(host)) {
      vmsWithoutHost += 1;
      continue;
    }
    vmsByHost.set(host, (vmsByHost.get(host) ?? 0) + 1);
  }
  const topHosts = [...vmsByHost.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // ---- 数据库 ----
  const dbTopology = tally(
    dbServers.map(e => {
      const t = fieldStr(e.fields, 'db_topology').toLowerCase();
      if (t === 'rac-member') return 'RAC 成员';
      if (t === 'standalone') return '独立实例';
      if (t === 'local-only') return '本地单点';
      return '未归类';
    }),
    '未归类',
  );
  const dbByCluster = new Map<string, number>();
  for (const entry of dbServers) {
    if (fieldNum(entry.fields, 'dbcluster_id') === 0) continue;
    const name = fieldStr(entry.fields, 'dbcluster_id_friendlyname') || `集群#${fieldNum(entry.fields, 'dbcluster_id')}`;
    dbByCluster.set(name, (dbByCluster.get(name) ?? 0) + 1);
  }
  const topClusters = [...dbByCluster.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // ---- CMDB 对象类型分布 ----
  // FunctionalCI 查询返回每个对象的实际类（REST entry.class）；若退化为只返回
  // 父类名，则改用已知类计数，避免把 1500 个对象全算成「FunctionalCI」。
  const typeCounts = new Map<string, number>();
  for (const entry of functionalCi) {
    const cls = entry.class || 'FunctionalCI';
    if (isDupResidue(fieldStr(entry.fields, 'name'))) continue;
    typeCounts.set(cls, (typeCounts.get(cls) ?? 0) + 1);
  }
  const functionalCiTotal = typeCounts.size && !(typeCounts.size === 1 && typeCounts.has('FunctionalCI'))
    ? [...typeCounts.values()].reduce((s, n) => s + n, 0)
    : 0;

  const typeList: CountItem[] = [...typeCounts.entries()]
    .filter(([cls]) => cls !== 'FunctionalCI')
    .map(([cls, count]) => ({ name: CLASS_LABELS[cls] ?? cls, count, class: cls }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  // 主类型不足时把已知类补进去（FunctionalCI 查询失败时的兜底）
  const ensureType = (label: string, count: number, cls: string) => {
    const found = typeList.find(t => t.name === label);
    if (found) {
      found.count = Math.max(found.count, count);
      if (!found.class) found.class = cls;
    } else {
      typeList.push({ name: label, count, class: cls });
    }
  };
  ensureType('物理服务器', cleanServers.length, 'Server');
  ensureType('虚拟机', cleanVms.length, 'VirtualMachine');
  ensureType('数据库实例', dbServers.length, 'DBServer');
  ensureType('网络设备', cleanNetwork.length, 'NetworkDevice');
  ensureType('存储系统', cleanStorage.length, 'StorageSystem');
  ensureType('存储卷 / LUN', cleanVolumes.length, 'LogicalVolume');
  ensureType('虚拟化宿主', hypervisors.length, 'Hypervisor');
  typeList.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  // CMDB 对象总数以类型分布为准：LogicalVolume / Hypervisor 等类不是
  // FunctionalCI 子类，只查 FunctionalCI 会漏掉（实测漏 92 个存储卷）。
  const ciTotal = typeList.reduce((s, t) => s + t.count, 0) || functionalCiTotal;

  // ---- 数据缺口 ----
  const gaps: string[] = [];
  if (org) {
    gaps.push(`租户视图：只统计 iTop organization=${org} 下的 CI；物理机在线状态与内核按该组织资源匹配。`);
  }
  if (cleanServers.length - serversWithOs > 0) {
    gaps.push(`物理机操作系统字段覆盖 ${serversWithOs}/${cleanServers.length}，未填写的计入「未采集」，未做猜测。`);
  }
  if (cleanVms.length - vmsWithOs > 0) {
    const missingVms = cleanVms.length - vmsWithOs;
    gaps.push(
      `虚拟机操作系统覆盖 ${vmsWithOs}/${cleanVms.length}，其余 ${missingVms} 台为 vCenter guest OS 标记为 Other 或没有采集依据，未做猜测。`,
    );
  }
  if (!zabbixConfigured) {
    gaps.push('Zabbix 未配置或不可达：内核版本与物理机在线状态未采集，物理机状态已回退到 iTop 生命周期。');
  } else if (kernelCounts.size === 0) {
    gaps.push('Zabbix 未返回 system.sw.os / system.uname 中的内核信息，内核版本统计为空。');
  }
  if (zabbixConfigured && monitored < cleanServers.length) {
    gaps.push(`物理机与 Zabbix 监控主机匹配 ${monitored}/${cleanServers.length}，未匹配的按 iTop 生命周期兜底判定。`);
  }
  if (cleanVolumes.length > 0 && volumeMounts.length === 0) {
    gaps.push('存储卷 → 主机挂载关系未采集（lnkServerToVolume=0），存储轴只能到「存储系统 ← 卷」。');
  }
  if (dbServers.length > 0 && dbTopology.some(t => t.name === '未归类' && t.count > 0)) {
    gaps.push(`数据库实例拓扑未归类 ${dbTopology.find(t => t.name === '未归类')?.count ?? 0} 个，单点/RAC 身份不明确。`);
  }

  const hostsWithKernel = zabbix
    ? (org
      ? [...orgHostIds].filter(id => zabbix.osText.has(id)).length
      : zabbix.osText.size)
    : 0;
  const zabbixHosts = zabbix
    ? (org ? orgHostIds.size : zabbix.hosts.length)
    : 0;

  const stats: ResourceStats = {
    generatedAt: new Date().toISOString(),
    scope: org ? { mode: 'org', orgId: org } : { mode: 'all' },
    source: {
      itop: cleanServers.length + cleanVms.length + cleanNetwork.length + functionalCi.length > 0,
      zabbix: zabbixConfigured,
      cached: false,
    },
    totals: {
      ci: ciTotal,
      servers: cleanServers.length,
      virtualMachines: cleanVms.length,
      databases: dbServers.length,
      dbClusters: dbClusters.length,
      storageSystems: cleanStorage.length,
      volumes: cleanVolumes.length,
      networkDevices: cleanNetwork.length,
      networkLinks: links.length,
      vlans: vlans.length,
      hypervisors: hypervisors.length,
      osFamilies: osFamilyCounts.filter(f => f.name !== '未采集').length,
      osVersions: osWithVersion,
      kernelVersions: kernelCounts.size,
    },
    types: typeList,
    power: {
      servers: {
        inUse: srvInUse,
        off: srvOff,
        unknown: srvUnknown,
        basis: zabbixConfigured && monitored > 0 ? 'zabbix' : 'lifecycle',
        monitored,
      },
      virtualMachines: {
        running: vmRunning,
        stopped: vmStopped,
        suspended: vmSuspended,
        unknown: vmUnknown,
      },
    },
    serverLifecycle: lifecycle,
    os: {
      classes: osClasses,
      families: osFamilyCounts,
      versions: osVersions,
      kernels: kernelList,
      windowsBuilds: windowsBuildList,
      kernelReleases: topN(kernelReleaseList, 10),
      coverage: {
        serversWithOs,
        serversTotal: cleanServers.length,
        vmsWithOs,
        vmsTotal: cleanVms.length,
        hostsWithKernel,
        zabbixHosts,
      },
    },
    network: {
      byType: networkByType,
      byVendor: networkByVendor,
      links: links.length,
      vlans: vlans.length,
      ipInterfaces: ipInterfaces.length,
    },
    storage: {
      systems: cleanStorage.length,
      volumes: cleanVolumes.length,
      topSystems: topN(topSystems, 10),
      systemsWithoutVolumes,
      volumeMounts: volumeMounts.length,
    },
    virtualization: {
      hypervisors: hypervisors.length,
      topHosts: topN(topHosts, 10),
      vmsWithoutHost,
    },
    database: {
      instances: dbServers.length,
      clusters: dbClusters.length,
      byTopology: dbTopology,
      topClusters: topN(topClusters, 10),
    },
    gaps,
  };

  cache.set(cacheKey, { at: Date.now(), stats });
  logger.info(
    `resourceStats[${org || 'all'}]: CI=${ciTotal} 物理机=${cleanServers.length} VM=${cleanVms.length} ` +
    `DB=${dbServers.length} 网络=${cleanNetwork.length} 存储卷=${cleanVolumes.length} ` +
    `内核种类=${kernelCounts.size}`,
  );
  return stats;
}
