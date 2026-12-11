/**
 * relationRegistry — CMDB 上级关系的**声明式**规则表（2026-11-28 治理第一批）
 *
 * 目的：把「哪个类的哪个字段指向哪个类、属于哪条关系轴」从散落的 if/else
 * 收敛成一张表，ciChainService（逐台展开）与 ciRelationGraphService（全量展开）
 * 共用。新增一条关系 = 加一行，不需要在两处写两遍。
 *
 * 关联方式（治理核心）：
 *   优先用**数字外键**（idField，iTop 表里的 int 列）精确 join；
 *   仅当数字外键缺失/为 0 时才降级用友好名文本（nameField）兜底，
 *   并且降级次数会被统计上报（stats.nameFallback），让「还在靠文本匹配」
 *   这件事始终可见，而不是被悄悄掩盖。
 *
 * 注意：这里只描述**上级**（parents）方向。下级的反查是 OQL 表达式，
 * 形状不同，仍由 ciChainService 的 CHILDREN_QUERIES 负责。
 */
import type { RelAxis } from './ciFilters';

export interface ParentRule {
  /** 关系轴 */
  axis: RelAxis;
  /** 本端 iTop 类 */
  fromClass: string;
  /** 数字外键字段名（精确 join 首选） */
  idField: string;
  /** 友好名兜底字段（数字外键缺失时降级） */
  nameField: string;
  /** 目标类候选，按顺序优先匹配 */
  toClasses: string[];
  /** 关系展示文案 */
  relation: string;
}

/** 全部上级关系规则（顺序无关，同 fromClass 可有多条） */
export const PARENT_RULES: readonly ParentRule[] = [
  // ── 宿主轴：VM → 虚拟化宿主 → 物理机 ──
  {
    axis: 'host',
    fromClass: 'VirtualMachine',
    idField: 'virtualhost_id',
    nameField: 'virtualhost_id_friendlyname',
    toClasses: ['Hypervisor'],
    relation: '虚拟化宿主',
  },
  {
    axis: 'host',
    fromClass: 'Hypervisor',
    idField: 'server_id',
    nameField: 'server_id_friendlyname',
    toClasses: ['Server'],
    relation: '物理服务器',
  },
  // ── 数据库：实例 → 承载对象（可为物理机或虚拟机）──
  {
    axis: 'db',
    fromClass: 'DBServer',
    idField: 'system_id',
    nameField: 'system_id_friendlyname',
    toClasses: ['Server', 'VirtualMachine', 'Hypervisor'],
    relation: '承载对象',
  },
  // ── 数据库：实例 → 所属集群（2026-11-29）──
  //
  // 为什么需要第二个父：Oracle RAC 的 SCAN IP 是**一组节点共享的入口地址**，
  // 实测 10.240.24.56 一个地址承载 16 个实例、跨 zydb11/zydb12 两台宿主。
  // 只有「实例 → 宿主」时，CMDB 里看不出「这个入口下面有几个库、在哪几台机器」。
  // 集群由 cipipe 从「监听地址 + 宿主」派生后写入 DBCluster（不采集、不手填），
  // 实例侧只持有 dbcluster_id 引用，地址权威在集群对象上。
  //
  // 与宿主轴并存不冲突：树只沿「子」方向生长（见前端 PARENT_RULES 定方向），
  // 所以 Server → DBServer 不会继续长到集群，集群只在被当作中心/根时展开成员。
  {
    axis: 'db',
    fromClass: 'DBServer',
    idField: 'dbcluster_id',
    nameField: 'dbcluster_id_friendlyname',
    toClasses: ['DBCluster'],
    relation: '所属集群',
  },
  // ── 位置轴：设备 → 机柜 ──
  ...(['Server', 'NetworkDevice', 'StorageSystem', 'PDU', 'UPS'] as const).map(
    (cls): ParentRule => ({
      axis: 'rack',
      fromClass: cls,
      idField: 'rack_id',
      nameField: 'rack_id_friendlyname',
      toClasses: ['Rack'],
      relation: '所在机柜',
    }),
  ),
  // ── 位置轴续：机柜 → 机房（2026-11-29）──
  //
  // 为什么补这一跳：看板原本的层级只到机柜，开图自动挑一个「子节点 2..10」
  // 的 CI 当中心，实测挑中了机柜 LGY-2-15 —— 于是「第一级」变成了机柜，
  // 用户无法按「企业 → 机房 → 机柜」往下看。
  //
  // 数据来源：iTop 的 physicaldevice.location_id（REST 直接可取，
  // 实测 LGY-* 16 个归 location 7=来广营，MXY-* 3 个归 location 8=木樨园）。
  // 不用名字前缀推断 —— 那是猜，改了名就错。
  //
  // 轴沿用 rack（语义同为「位置」），不新增轴：多一个轴会让前端
  // 过滤按钮和配色多一套，但层级关系是串联的，属于同一条位置链。
  {
    axis: 'rack',
    fromClass: 'Rack',
    idField: 'location_id',
    nameField: 'location_id_friendlyname',
    toClasses: ['Location'],
    relation: '所在机房',
  },
  // ── 存储轴（2026-11-28）：卷 → 所属存储系统 ──
  // 由 cipipe `storage push` 从 Zabbix 采集的 LUN/卷写入 LogicalVolume。
  // 注意：**卷 → 主机**的挂载关系（lnkServerToVolume）仍未采集，
  // 所以存储轴只能到「存储系统 ← 卷」，到不了主机；缺口由 aiops gaps 显式报出。
  {
    axis: 'storage',
    fromClass: 'LogicalVolume',
    idField: 'storagesystem_id',
    nameField: 'storagesystem_id_friendlyname',
    toClasses: ['StorageSystem'],
    relation: '所属存储系统',
  },
];

/** 取某类的全部上级规则 */
export function parentRulesFor(cls: string): ParentRule[] {
  return PARENT_RULES.filter(r => r.fromClass === cls);
}

/**
 * 每类需要拉取的 iTop 字段集（全量展开用）：
 * 基础字段 + 该类的数字外键 + 对应友好名（兜底与展示都需）。
 * 只列确认存在的字段，避免个别类缺列导致整查失败。
 */
const BASE_FIELDS = ['name', 'status'];

/**
 * 没有 status 字段的类：DBCluster 继承 FunctionalCI 但**不设 lifecycle**，
 * 表里根本没有 status 列。请求它会被 iTop 静默忽略，但会让「字段集是否
 * 真的存在」这件事失去校验意义 —— 这里显式排除。
 */
const NO_STATUS_CLASSES = new Set(['DBCluster']);

const EXTRA_FIELDS: Record<string, string[]> = {
  // osfamily_name / osversion_name：OS 作为设备属性（2026-11-29 方案 A）。
  // 由 cipipe 治理后写 iTop 的 osfamily_id / osversion_id，这里读友好名用于徽章显示。
  Server: ['managementip', 'brand_name', 'model_name', 'serialnumber',
           'osfamily_name', 'osversion_name', 'virtual_platform', 'platform_override', 'zbx_hostid'],
  Hypervisor: ['managementip', 'virtual_platform', 'platform_override'],
  VirtualMachine: ['managementip', 'osfamily_name', 'osversion_name', 'power_state',
                   'virtual_platform', 'platform_override', 'zbx_hostid'],
  DBServer: ['db_topology', 'db_listener_ip'],
  // 数据库集群（cipipe 派生：同监听地址跨多宿主）：地址与形态是它的核心属性，
  // 看板节点上要能直接看到 SCAN IP 与 RAC/共享监听 的区分。
  DBCluster: ['listener_ip', 'cluster_type', 'description'],
  // 应用服务（cipipe appdeps 静态声明）：monitored/data_layer 决定看板标注，
  // host_id 是承载父（走 uses 轴之外的 host_id 字段直接建边）。
  AppService: ['host_id', 'host_name', 'service_type', 'instance_key',
               'monitored', 'source', 'data_layer', 'declared_ref'],
  NetworkDevice: ['managementip', 'brand_name', 'model_name'],
  StorageSystem: ['brand_name', 'model_name'],
  Rack: [],
  // 机房：作为层级根，自身无上级（企业级暂由 aiops 侧 dc_orgs 承载，不进 iTop 图）
  Location: [],
  LogicalVolume: ['lun_id', 'size'],
  PDU: [],
  UPS: [],
};

/** 组装某类的 output_fields */
export function fieldsForClass(cls: string, withRelations = true): string {
  const base = NO_STATUS_CLASSES.has(cls) ? ['name'] : BASE_FIELDS;
  const set = new Set<string>([...base, ...(EXTRA_FIELDS[cls] ?? [])]);
  if (withRelations) {
    for (const r of parentRulesFor(cls)) {
      set.add(r.idField);
      set.add(r.nameField);
    }
  }
  return [...set].join(',');
}

/**
 * 关系轴展示定义（前端与后端共用语义，后端用于统计与缺口提示）
 */
export const AXIS_META: Record<RelAxis, { label: string; desc: string }> = {
  network: { label: '网络轴', desc: '本机 → 观测交换机 → 上联 → 核心/出口' },
  storage: { label: '存储轴', desc: '本机 → 存储卷 → 存储系统' },
  host: { label: '宿主轴', desc: '虚拟机 → 虚拟化宿主 → 物理机' },
  db: { label: '数据库', desc: '数据库实例 → 承载对象 / 所属集群（共享监听入口）' },
  rack: { label: '位置', desc: '设备 → 所在机柜 → 所在机房' },
  // 依赖轴（kkv-3.2.16）：服务 → 数据库实例，多对多，不占容量、不计层级深度。
  // 与承载轴（实线）语义不同，前端必须用虚线区分，否则会把依赖误读成承载。
  uses: { label: '应用依赖', desc: '应用服务 → 所连接的数据库实例（可多库）' },
};
