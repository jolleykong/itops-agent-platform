/**
 * CMDB 看板 — 多维度 CI 关系拓扑（2026-11-28 实装，2026-11-29 加三级层级）
 *
 * 数据源：
 *   · /dc/ci-relations — 后端从 cipipe 全量建图（网络邻接读 CMDB 的
 *     lnkConnectableCIToNetworkDevice，由 cipipe netadj 治理后写入）
 *   · /dc/hierarchy    — 组织 → 机房 → 机柜 三级导航（组织取 cipipe Organization（与 CI / 数据域同一口径），
 *     机房取 cipipe Location，机柜取 cipipe Rack，归属用 physicaldevice.location_id）
 *
 * 视图：
 *   · 多维度拓扑（默认）：以 CI 为中心的径向辐射，六条关系轴同时在场
 *   · 概览统计：规模、覆盖、关联质量与数据缺口
 *
 * ## 为什么要有层级（2026-11-29 用户反馈）
 *
 * 原本没有层级：开图按「子节点数 2..10」自动挑一个 CI 当中心，实测挑中机柜
 * LGY-2-15，于是「第一级」看着像机柜，既不是组织也不是机房，而且没法切换。
 * 现在上方用两个下拉定「组织 + 机房」，画布以该机房为根展开机柜，
 * 点机柜即下钻到机柜内设备 —— 机柜级别因此变成可选的。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../../lib/api';
import CiRelationExplorer from '../components/CiRelationExplorer';
// 类型从组件导入 —— 单一来源。
// 这里曾自己复制一份 RelNode/RelEdge/RelAxis，结果 2026-11-29 移除 os 轴时
// 两处漂移，编译报「Two different types with this name exist, but they are
// unrelated」。同一份形状定义不该有两处。
import type { RelAxis, RelEdge, RelNode } from '../components/CiRelationExplorer';

interface RelGraph {
  generatedAt: string;
  stats: {
    totalRaw: number; total: number; osNodes: number; dupCount: number;
    isolated: number; byAxis: Record<string, number>; byClass: Record<string, number>;
    idJoin: number; nameFallback: number; multiSourceHosts: number;
  };
  nodes: RelNode[];
  edges: RelEdge[];
  isolated: string[];
  gaps: string[];
}

const CLASS_LABEL: Record<string, string> = {
  Server: '物理服务器', VirtualMachine: '虚拟机', Hypervisor: '虚拟化宿主',
  DBServer: '数据库实例', DBCluster: '数据库集群', NetworkDevice: '网络设备', StorageSystem: '存储系统',
  Rack: '机柜', Location: '机房', PDU: 'PDU', UPS: 'UPS',
};

// --- 三级导航（组织 → 机房 → 机柜），对应 GET /dc/hierarchy ---
interface OrgNode { id: string; name: string; code: string; roomCount: number }
interface RoomNode {
  id: string; name: string; orgId: string; rackCount: number; dcRoomId?: string;
}
interface RackNode {
  id: string; name: string; roomId: string; deviceCount: number; totalU: number;
}
interface Hierarchy {
  orgs: OrgNode[]; rooms: RoomNode[]; racks: RackNode[];
  gaps: string[]; generatedAt: string;
}

const AXIS_LABEL: Record<string, string> = {
  host: '宿主轴', network: '网络轴', storage: '存储轴',
  db: '数据库', rack: '位置', os: '运行层',
};

/** 数据库拓扑形态（cipipe 派生 db_topology）→ 文案与配色 */
const TOPO_META: Record<string, { label: string; color: string; bg: string }> = {
  'rac-member': { label: 'RAC 成员', color: '#6B3E00', bg: '#F5D9A8' },
  standalone: { label: '单点', color: '#185FA5', bg: '#DCEBF8' },
  'local-only': { label: '仅本机', color: '#4B5563', bg: '#E5E7EB' },
  unknown: { label: '待确认', color: '#B42318', bg: '#FEE4E2' },
};

/** 虚拟化平台（与 cipipe platform_stats 同口径）→ 文案 */
const PLATFORM_META: Record<string, { label: string; hint?: string }> = {
  vmware: { label: 'VMware' },
  zstack: { label: 'ZStack', hint: '宿主即物理机' },
  cloud: { label: '云平台' },
  unknown: { label: '未标注' },
};

type Tab = 'topology' | 'db' | 'virtual' | 'overview';

export default function CmdbTopology({ embedded = false }: { embedded?: boolean }) {
  const [graph, setGraph] = useState<RelGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('topology');

  // 三级导航：组织 / 机房 / 机柜
  const [hier, setHier] = useState<Hierarchy | null>(null);
  const [orgId, setOrgId] = useState<string>('');
  const [roomId, setRoomId] = useState<string>('');
  const [centerKey, setCenterKey] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/dc/ci-relations', { params: force ? { refresh: 1 } : {} });
      const data = (res as unknown as { data?: RelGraph }).data ?? (res as unknown as RelGraph);
      setGraph(data ?? null);
    } catch (err) {
      setError((err as Error).message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHier = useCallback(async (force = false) => {
    try {
      const res = await api.get('/dc/hierarchy', { params: force ? { refresh: 1 } : {} });
      const data = (res as unknown as { data?: Hierarchy }).data ?? (res as unknown as Hierarchy);
      setHier(data ?? null);
    } catch {
      // 层级加载失败不阻断拓扑主视图
      setHier({ orgs: [], rooms: [], racks: [], gaps: ['层级数据加载失败'], generatedAt: '' });
    }
  }, []);

  /**
   * 默认选中：第一个组织 + 该组织下第一个**有柜**的机房。
   *
   * 只在用户还没选过时初始化（orgId/roomId 为空）。
   * 不写在 loadHier 里 —— 那里拿不到最新 state，会读到 stale 值。
   */
  useEffect(() => {
    if (!hier || hier.orgs.length === 0) return;
    if (!orgId) {
      const firstOrg = hier.orgs[0].id;
      setOrgId(firstOrg);
      const rs = hier.rooms.filter(r => r.orgId === firstOrg);
      const pick = rs.find(r => r.rackCount > 0) ?? rs[0];
      if (pick) setRoomId(pick.id);
    }
  }, [hier, orgId]);

  useEffect(() => { void load(); void loadHier(); }, [load, loadHier]);

  // 机房列表随组织变化
  const roomsOfOrg = useMemo(
    () => (hier?.rooms ?? []).filter(r => !orgId || r.orgId === orgId),
    [hier, orgId],
  );

  // 当前机房的机柜
  const racksOfRoom = useMemo(
    () => (hier?.racks ?? []).filter(r => r.roomId === roomId),
    [hier, roomId],
  );

  /**
   * 选中机房 → 把画布中心切到该机房的 Location 节点。
   *
   * 图里的机房节点 key 形如 `Location:来广营`（nodeKey 用 <class>:<name>），
   * 不会随机房重名变化，故直接用名字拼。
   */
  const currentRoom = useMemo(
    () => (hier?.rooms ?? []).find(r => r.id === roomId),
    [hier, roomId],
  );

  useEffect(() => {
    if (!currentRoom) { setCenterKey(null); return; }
    setCenterKey(`Location:${currentRoom.name}`);
  }, [currentRoom]);

  const clsList = useMemo(() => {
    const m = graph?.stats.byClass ?? {};
    return Object.keys(m).sort((a, b) => (m[b] ?? 0) - (m[a] ?? 0));
  }, [graph]);

  /**
   * 数据库视图（2026-11-29）。
   *
   * ## 为什么要单独开一个入口，而不是继续挂在「机房 → 机柜 → 设备」下面
   *
   * 线上实测：113 个数据库实例里 **101 个的宿主是没有 rack_id 的物理机**
   * （285 台 Server 中 162 台未登记机柜），13 个跑在虚拟机里，
   * **0 个**落在有柜的设备上。所以从机房一路展开：第 1 层机柜、第 2 层设备、
   * 第 3 层只有虚拟化宿主与交换机 —— 数据库层永远露不出来。
   *
   * 不是 db 轴没接上（194 条 db 边是全的），是物理位置链在前一段就断了。
   * 数据库属于**服务链**（集群 → 实例 → 宿主），它本来就该有自己的入口；
   * 位置链补 rack_id 是另一件事（遗留⑤），不该绑架「看库」这件事。
   */
  const dbView = useMemo(() => {
    if (!graph) return null;
    const byKey = new Map(graph.nodes.map(n => [n.key, n]));
    const insts = graph.nodes.filter(n => n.class === 'DBServer');
    const clusters = graph.nodes.filter(n => n.class === 'DBCluster');

    // 实例的两条 db 父边：所属集群 / 承载对象（from=实例, to=父）
    const clusterOf = new Map<string, string>();
    const hostOf = new Map<string, string>();
    for (const e of graph.edges) {
      if (e.axis !== 'db' || !e.from.startsWith('DBServer:')) continue;
      if (e.relation === '所属集群') clusterOf.set(e.from, e.to);
      else if (e.relation === '承载对象') hostOf.set(e.from, e.to);
    }
    // 宿主是否已落机柜：rack 轴的 from 是设备、to 是机柜
    const located = new Set<string>();
    for (const e of graph.edges) {
      if (e.axis === 'rack' && byKey.has(e.from)) located.add(e.from);
    }
    const shortName = (k: string) => byKey.get(k)?.name ?? k.replace(/^[^:]+:/, '');

    const clusterRows = clusters
      .map(c => {
        const members = insts.filter(i => clusterOf.get(i.key) === c.key);
        const hosts = [...new Set(members.map(m => hostOf.get(m.key)).filter(Boolean) as string[])];
        return {
          key: c.key,
          name: c.name,
          ip: c.ip ?? '',
          members: members.length,
          hosts: hosts.map(shortName),
          locatedHosts: hosts.filter(h => located.has(h)).length,
        };
      })
      .sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));

    // 未入集群的实例按宿主成组 —— 单点库的容器就是宿主本身
    const groups = new Map<string, {
      hostKey: string; hostName: string; located: boolean; members: RelNode[];
    }>();
    for (const i of insts) {
      if (clusterOf.has(i.key)) continue;
      const hk = hostOf.get(i.key) ?? '';
      const hostName = hk ? shortName(hk) : '（宿主未解析）';
      const g = groups.get(hk)
        ?? { hostKey: hk, hostName, located: hk ? located.has(hk) : false, members: [] };
      g.members.push(i);
      groups.set(hk, g);
    }
    const loose = [...groups.values()].sort(
      (a, b) => b.members.length - a.members.length || a.hostName.localeCompare(b.hostName));

    const topoCount = insts.reduce<Record<string, number>>((m, i) => {
      const k = i.dbTopology ?? 'unknown';
      m[k] = (m[k] ?? 0) + 1;
      return m;
    }, {});

    const allHosts = [...new Set([...hostOf.values()])];
    const hostsNoRack = allHosts.filter(h => !located.has(h));

    return {
      clusters: clusterRows,
      loose,
      instTotal: insts.length,
      memberTotal: insts.length - loose.reduce((n, g) => n + g.members.length, 0),
      topoCount,
      hostTotal: allHosts.length,
      hostsNoRack: hostsNoRack.length,
      vmHosts: hostsNoRack.filter(h => byKey.get(h)?.class === 'VirtualMachine').length,
      noHost: insts.filter(i => !hostOf.has(i.key)).length,
    };
  }, [graph]);

  /**
   * 虚拟化视图（2026-12-11）。
   *
   * 与数据库层同构：不新拉数据，从同一份 graph 派生「平台 → 宿主 → 物理机」。
   * VM 不占 U，位置链上不可见，所以从平台/宿主进入，不依赖机柜。
   * 平台字段由后端注入（virtualPlatform，人工覆盖优先）。
   */
  const virtualView = useMemo(() => {
    if (!graph) return null;
    const byKey = new Map(graph.nodes.map(n => [n.key, n]));
    const hvs = graph.nodes.filter(n => n.class === 'Hypervisor');
    const vms = graph.nodes.filter(n => n.class === 'VirtualMachine');

    // 宿主轴：VM → Hypervisor（虚拟化宿主）；Hypervisor → Server（物理服务器）
    const vmHostOf = new Map<string, string>();
    const hvPhysOf = new Map<string, string>();
    for (const e of graph.edges) {
      if (e.axis !== 'host') continue;
      if (e.relation === '虚拟化宿主' && e.from.startsWith('VirtualMachine:')) {
        vmHostOf.set(e.from, e.to);
      } else if (e.relation === '物理服务器' && e.from.startsWith('Hypervisor:')) {
        hvPhysOf.set(e.from, e.to);
      }
    }
    // 物理机是否已落机柜：rack 轴 from=设备
    const located = new Set<string>();
    for (const e of graph.edges) {
      if (e.axis === 'rack' && byKey.has(e.from)) located.add(e.from);
    }

    const platOf = (n: RelNode) => n.virtualPlatform || 'unknown';
    const buckets = new Map<string, { hypervisors: RelNode[]; vms: RelNode[] }>();
    const bucket = (p: string) => {
      const b = buckets.get(p) ?? { hypervisors: [], vms: [] };
      buckets.set(p, b);
      return b;
    };
    for (const h of hvs) bucket(platOf(h)).hypervisors.push(h);
    for (const v of vms) bucket(platOf(v)).vms.push(v);

    const platforms = [...buckets.entries()]
      .map(([platform, b]) => {
        const running = b.vms.filter(v => v.powerState === 'running').length;
        const stopped = b.vms.filter(v => v.powerState === 'stopped').length;
        const unknownPower = b.vms.length - running - stopped;
        const hosts = b.hypervisors
          .map(h => {
            const pk = hvPhysOf.get(h.key);
            return {
              key: h.key,
              name: h.name,
              physicalKey: pk,
              physicalName: pk ? (byKey.get(pk)?.name ?? pk) : undefined,
              located: pk ? located.has(pk) : false,
              vms: vms.filter(v => vmHostOf.get(v.key) === h.key).map(v => v.key),
            };
          })
          .sort((a, c) => c.vms.length - a.vms.length || a.name.localeCompare(c.name));
        return {
          platform,
          label: PLATFORM_META[platform]?.label ?? platform,
          hint: PLATFORM_META[platform]?.hint,
          hypervisors: b.hypervisors.length,
          vms: b.vms.length,
          running, stopped, unknownPower,
          hosts,
          noPhysical: hosts.filter(h => !h.physicalKey).length,
        };
      })
      .sort((a, b) => b.vms - a.vms || b.hypervisors - a.hypervisors
        || a.label.localeCompare(b.label));

    return {
      platforms,
      platformCount: platforms.length,
      hypervisorTotal: hvs.length,
      vmTotal: vms.length,
      hosts: hvs.length,
      hostsNoPhysical: hvs.filter(h => !hvPhysOf.has(h.key)).length,
      vmsWithoutHost: vms.filter(v => !vmHostOf.has(v.key)).length,
      noPlatform: [...hvs, ...vms].filter(n => !n.virtualPlatform).length,
    };
  }, [graph]);

  if (loading) {
    return (
      <div className={embedded ? '' : 'p-6 max-w-4xl mx-auto'}>
        {!embedded && <h1 className="text-2xl font-bold text-text-primary mb-2">CMDB看板</h1>}
        <p className="text-text-secondary text-sm">正在从 cipipe 构建全量 CI 关系图…（首次约 5–8 秒）</p>
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className={embedded ? '' : 'p-6 max-w-4xl mx-auto'}>
        {!embedded && <h1 className="text-2xl font-bold text-text-primary mb-2">CMDB看板</h1>}
        <p className="text-red-500 text-sm mb-3">加载失败：{error ?? '无数据'}</p>
        <button className="px-3 py-1.5 text-sm rounded border border-border" onClick={() => void load(true)}>重试</button>
      </div>
    );
  }

  const s = graph.stats;
  const quality = s.idJoin + s.nameFallback > 0
    ? Math.round((s.idJoin / (s.idJoin + s.nameFallback)) * 100)
    : 100;

  return (
    <div className={embedded ? '' : 'p-5 max-w-[1800px] mx-auto'}>
      <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
        <div>
          {!embedded && <h1 className="text-2xl font-bold text-text-primary mb-1">CMDB看板</h1>}
          <p className="text-[12.5px] text-text-secondary">
            多维度 CI 关系拓扑 · 全量 {s.total.toLocaleString()} 项 CI /{' '}
            {graph.edges.length.toLocaleString()} 条关系
            {s.osNodes > 0 && ` · OS 层另计 ${s.osNodes}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'topology' ? 'border-blue-500 text-blue-600 bg-blue-500/5' : 'border-border text-text-secondary'}`}
            onClick={() => setTab('topology')}
          >
            多维度拓扑
          </button>
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'db' ? 'border-blue-500 text-blue-600 bg-blue-500/5' : 'border-border text-text-secondary'}`}
            onClick={() => setTab('db')}
            title="数据库属于服务链，入口独立于机柜（物理链因宿主缺机柜归属而看不到 DB 层）"
          >
            数据库层
            {dbView && (
              <span className="ml-1 text-[11px] opacity-70">
                {dbView.clusters.length}/{dbView.instTotal}
              </span>
            )}
          </button>
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'virtual' ? 'border-blue-500 text-blue-600 bg-blue-500/5' : 'border-border text-text-secondary'}`}
            onClick={() => setTab('virtual')}
            title="虚拟机不占 U，位置链上不可见；本视图从平台/宿主进入，不依赖机柜"
          >
            虚拟化层
            {virtualView && (
              <span className="ml-1 text-[11px] opacity-70">
                {virtualView.platformCount}/{virtualView.vmTotal}
              </span>
            )}
          </button>
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'overview' ? 'border-blue-500 text-blue-600 bg-blue-500/5' : 'border-border text-text-secondary'}`}
            onClick={() => setTab('overview')}
          >
            概览统计
          </button>
          <button className="px-3 py-1.5 text-[12.5px] rounded border border-border" onClick={() => void load(true)}>
            重新构建
          </button>
        </div>
      </div>

      {tab === 'topology' && (
        <>
          {/* 三级导航：组织 / 机房。
              组织这一级现在只有一条（多租户落地后按租户拆分多条），
              但控件先做出来 —— 层级是看板的骨架，不该等数据齐了再补。 */}
          <div className="mb-3 flex items-center gap-3 flex-wrap rounded-lg border border-border bg-surface px-3 py-2">
            <label className="flex items-center gap-1.5 text-[12px] text-text-secondary">
              组织
              <select
                className="rounded border border-border bg-transparent px-2 py-1 text-[12.5px] text-text-primary"
                value={orgId}
                onChange={e => {
                  const next = e.target.value;
                  setOrgId(next);
                  // 切组织时自动落到该组织下第一个有柜的机房，避免停在上一个组织的机房上
                  const rs = (hier?.rooms ?? []).filter(r => r.orgId === next);
                  const pick = rs.find(r => r.rackCount > 0) ?? rs[0];
                  setRoomId(pick?.id ?? '');
                }}
                disabled={!hier || hier.orgs.length === 0}
              >
                {(hier?.orgs ?? []).map(o => (
                  <option key={o.id} value={o.id}>
                    {o.name}（{o.roomCount} 机房）
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-[12px] text-text-secondary">
              机房
              <select
                className="rounded border border-border bg-transparent px-2 py-1 text-[12.5px] text-text-primary"
                value={roomId}
                onChange={e => setRoomId(e.target.value)}
                disabled={roomsOfOrg.length === 0}
              >
                {roomsOfOrg.length === 0 && <option value="">（无机房）</option>}
                {roomsOfOrg.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.name}（{r.rackCount} 机柜）
                  </option>
                ))}
              </select>
            </label>

            {/* 机柜：不是下拉，而是图内下钻。
                这里只做提示 + 快捷跳转，避免第三级下拉和图内点击两套入口互相打架。 */}
            <div className="flex items-center gap-1.5 text-[12px] text-text-secondary">
              机柜
              <span className="text-text-primary">
                {currentRoom ? `${racksOfRoom.length} 个（图内点击机柜下钻）` : '—'}
              </span>
            </div>

            {centerKey && (
              <button
                className="ml-auto px-2.5 py-1 text-[11.5px] rounded border border-border text-text-secondary"
                onClick={() => setCenterKey(null)}
                title="清除层级定位，恢复自动选中心"
              >
                清除定位
              </button>
            )}
          </div>

          {hier && hier.gaps.length > 0 && (
            <div className="mb-3 rounded-lg border border-amber-300/50 bg-amber-50 dark:bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-500 leading-relaxed">
              {hier.gaps.slice(0, 4).map((g, i) => <div key={i}>· {g}</div>)}
            </div>
          )}

          <div className="mb-3 rounded-lg border border-dashed border-blue-500/30 bg-blue-500/5 px-3 py-2 text-[11.5px] text-text-secondary leading-relaxed">
            <b>树状展开</b>：中心 CI 在左，六条关系轴（宿主 / 网络 / 存储 / 数据库 / 位置 / 运行层）
            按层向右生长，同轴相邻、连线正交不交叉。单击节点看右侧<b>平级列表</b>（含被树折叠的全部关系），
            双击把它挪到中心重新展开。上方选「组织 + 机房」后，画布以该机房为根，
            <b>点机柜即下钻</b>到机柜内设备。
          </div>
          <CiRelationExplorer
            nodes={graph.nodes}
            edges={graph.edges}
            centerKey={centerKey}
            onCenterChange={setCenterKey}
          />
        </>
      )}

      {tab === 'db' && dbView && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-3">
            {[
              { l: '数据库集群', v: dbView.clusters.length, sub: '共享监听入口', warn: false },
              { l: '集群成员实例', v: dbView.memberTotal, sub: `全部实例 ${dbView.instTotal} 个`, warn: false },
              { l: '单点实例', v: dbView.topoCount.standalone ?? 0, sub: '独占宿主 / 单机多库', warn: false },
              { l: '仅本机', v: dbView.topoCount['local-only'] ?? 0, sub: '回环地址，非对外入口', warn: false },
              { l: '待确认', v: dbView.topoCount.unknown ?? 0, sub: '宿主未解析，需补数据', warn: (dbView.topoCount.unknown ?? 0) > 0 },
            ].map(c => (
              <div key={c.l} className="rounded-lg bg-surface border border-border p-3">
                <div className="text-[11.5px] text-text-secondary">{c.l}</div>
                <div className={`text-2xl font-semibold mt-1 ${c.warn ? 'text-red-500' : 'text-text-primary'}`}>
                  {c.v}
                </div>
                <div className="text-[11px] text-text-secondary mt-1">{c.sub}</div>
              </div>
            ))}
          </div>

          {dbView.hostsNoRack > 0 && (
            <div className="mb-3 rounded-lg border border-amber-300/60 bg-amber-50 dark:bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-500 leading-relaxed">
              承载数据库的 <b>{dbView.hostTotal}</b> 台宿主中，<b>{dbView.hostsNoRack}</b> 台在 CMDB 里没有机柜归属
              （其中 {dbView.vmHosts} 台是虚拟机）。
              所以从「机房 → 机柜 → 设备」一路展开**看不到数据库实例** —— 断的是位置链，不是数据库层没连上。
              本视图直接从集群与宿主进入，不依赖机柜。
            </div>
          )}

          <div className="rounded-lg border border-border bg-surface mb-4 overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-[13px] font-semibold text-text-primary">
                数据库集群（{dbView.clusters.length}）
              </h3>
              <span className="text-[11px] text-text-secondary">
                同一监听地址跨 ≥2 台宿主才成集群；点名称在拓扑里展开
              </span>
            </div>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-text-secondary border-b border-border">
                  <th className="text-left font-normal px-3 py-1.5">集群</th>
                  <th className="text-left font-normal px-3 py-1.5">监听地址</th>
                  <th className="text-right font-normal px-3 py-1.5">成员</th>
                  <th className="text-left font-normal px-3 py-1.5">宿主</th>
                  <th className="text-right font-normal px-3 py-1.5">操作</th>
                </tr>
              </thead>
              <tbody>
                {dbView.clusters.map(c => (
                  <tr key={c.key} className="border-b border-border/50 hover:bg-blue-500/5">
                    <td className="px-3 py-1.5">
                      <button
                        className="text-blue-600 hover:underline"
                        onClick={() => { setCenterKey(c.key); setTab('topology'); }}
                      >
                        {c.name}
                      </button>
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[11.5px] text-text-primary">{c.ip || '—'}</td>
                    <td className="px-3 py-1.5 text-right text-text-primary">{c.members}</td>
                    <td className="px-3 py-1.5 text-[11.5px] text-text-secondary">
                      {c.hosts.slice(0, 3).join(' / ')}
                      {c.hosts.length > 3 ? ` 等 ${c.hosts.length} 台` : ''}
                      {c.locatedHosts === 0 && (
                        <span className="ml-1 text-amber-600">（未落机柜）</span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <button
                        className="px-2 py-0.5 rounded border border-border text-[11.5px] text-text-secondary hover:border-blue-500 hover:text-blue-600"
                        onClick={() => { setCenterKey(c.key); setTab('topology'); }}
                      >
                        展开
                      </button>
                    </td>
                  </tr>
                ))}
                {dbView.clusters.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-text-secondary text-[12px]">
                      暂无集群（同一监听地址未跨 ≥2 台宿主）
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-[13px] font-semibold text-text-primary">
                未入集群实例（{dbView.instTotal - dbView.memberTotal} 个 / {dbView.loose.length} 台宿主）
              </h3>
              <span className="text-[11px] text-text-secondary">
                单点库的服务链在宿主处终止，不造「1 个成员的集群」
              </span>
            </div>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-text-secondary border-b border-border">
                  <th className="text-left font-normal px-3 py-1.5 w-[26%]">宿主</th>
                  <th className="text-left font-normal px-3 py-1.5 w-[14%]">机柜归属</th>
                  <th className="text-left font-normal px-3 py-1.5">实例</th>
                </tr>
              </thead>
              <tbody>
                {dbView.loose.map(g => (
                  <tr key={g.hostKey || 'nohost'} className="border-b border-border/50 align-top">
                    <td className="px-3 py-1.5">
                      {g.hostKey ? (
                        <button
                          className="text-blue-600 hover:underline text-left"
                          onClick={() => { setCenterKey(g.hostKey); setTab('topology'); }}
                        >
                          {g.hostName}
                        </button>
                      ) : (
                        <span className="text-red-500">{g.hostName}</span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-[11.5px]">
                      {g.located
                        ? <span className="text-text-secondary">已落机柜</span>
                        : <span className="text-amber-600">未登记</span>}
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        {g.members.map(m => {
                          const meta = TOPO_META[m.dbTopology ?? 'unknown'] ?? TOPO_META.unknown;
                          return (
                            <button
                              key={m.key}
                              className="px-1.5 py-0.5 rounded border border-border hover:border-blue-500 text-[11.5px] text-text-primary"
                              onClick={() => { setCenterKey(m.key); setTab('topology'); }}
                              title={m.ip ? `${m.name} · ${m.ip}` : m.name}
                            >
                              {m.name}
                              <span
                                className="ml-1 px-1 rounded text-[10px]"
                                style={{ color: meta.color, background: meta.bg }}
                              >
                                {meta.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))}
                {dbView.loose.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-3 py-4 text-center text-text-secondary text-[12px]">
                      全部实例都已归入集群
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-3 rounded-lg border border-dashed border-blue-500/30 bg-blue-500/5 px-3 py-2 text-[11.5px] text-text-secondary leading-relaxed">
            数据库是<b>服务链</b>：集群（共享监听入口）→ 实例 → 宿主。它不占机柜容量，
            也不该靠位置链来找。位置链（机房 → 机柜 → 设备）只表达物理归属，
            两者在宿主处交汇。
          </div>
        </>
      )}

      {tab === 'virtual' && virtualView && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-3">
            {[
              { l: '虚拟化平台', v: virtualView.platformCount, sub: 'VMware / ZStack / 云 / 未标注', warn: false },
              { l: '虚拟化宿主', v: virtualView.hypervisorTotal, sub: 'ESXi / KVM 等', warn: false },
              { l: '虚拟机', v: virtualView.vmTotal, sub: '不占 U，位置链不可见', warn: false },
              { l: '宿主无物理机', v: virtualView.hostsNoPhysical, sub: 'runs_on 缺失', warn: virtualView.hostsNoPhysical > 0 },
              { l: '待标注平台', v: virtualView.noPlatform, sub: '需在 cipipe 治理归属', warn: virtualView.noPlatform > 0 },
            ].map(c => (
              <div key={c.l} className="rounded-lg bg-surface border border-border p-3">
                <div className="text-[11.5px] text-text-secondary">{c.l}</div>
                <div className={`text-2xl font-semibold mt-1 ${c.warn ? 'text-red-500' : 'text-text-primary'}`}>
                  {c.v}
                </div>
                <div className="text-[11px] text-text-secondary mt-1">{c.sub}</div>
              </div>
            ))}
          </div>

          {(virtualView.hostsNoPhysical > 0 || virtualView.vmsWithoutHost > 0 || virtualView.noPlatform > 0) && (
            <div className="mb-3 rounded-lg border border-amber-300/60 bg-amber-50 dark:bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-500 leading-relaxed">
              <b>{virtualView.hostsNoPhysical}</b> 台宿主无物理机归属 /{' '}
              <b>{virtualView.vmsWithoutHost}</b> 台 VM 无宿主 /{' '}
              <b>{virtualView.noPlatform}</b> 个对象未标注平台。
              所以从「机房 → 机柜 → 设备」一路展开看不到这些 VM —— 断的是位置链。
              本视图直接从平台与宿主进入。
            </div>
          )}

          <div className="rounded-lg border border-border bg-surface mb-4 overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-[13px] font-semibold text-text-primary">
                虚拟化平台（{virtualView.platforms.length}）
              </h3>
              <span className="text-[11px] text-text-secondary">
                VM 默认聚合为「VM × N」；点宿主回主拓扑展开
              </span>
            </div>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-text-secondary border-b border-border">
                  <th className="text-left font-normal px-3 py-1.5">平台</th>
                  <th className="text-right font-normal px-3 py-1.5">宿主</th>
                  <th className="text-right font-normal px-3 py-1.5">VM</th>
                  <th className="text-left font-normal px-3 py-1.5">电源（运行/关机）</th>
                  <th className="text-right font-normal px-3 py-1.5">无物理机</th>
                  <th className="text-right font-normal px-3 py-1.5">操作</th>
                </tr>
              </thead>
              <tbody>
                {virtualView.platforms.map(p => (
                  <tr key={p.platform} className="border-b border-border/50 hover:bg-blue-500/5">
                    <td className="px-3 py-1.5">
                      <span className="text-text-primary">{p.label}</span>
                      {p.hint && <span className="ml-1.5 text-[11px] text-text-secondary">（{p.hint}）</span>}
                    </td>
                    <td className="px-3 py-1.5 text-right text-text-primary">{p.hypervisors}</td>
                    <td className="px-3 py-1.5 text-right text-text-primary">{p.vms}</td>
                    <td className="px-3 py-1.5 text-[11.5px] text-text-secondary">
                      {p.running} / {p.stopped}
                      {p.unknownPower > 0 && ` · 未知 ${p.unknownPower}`}
                    </td>
                    <td className={`px-3 py-1.5 text-right ${p.noPhysical > 0 ? 'text-amber-600' : 'text-text-secondary'}`}>
                      {p.noPhysical}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <button
                        className="px-2 py-0.5 rounded border border-border text-[11.5px] text-text-secondary hover:border-blue-500 hover:text-blue-600 disabled:opacity-40"
                        disabled={p.hosts.length === 0}
                        onClick={() => { setCenterKey(p.hosts[0].key); setTab('topology'); }}
                      >
                        展开
                      </button>
                    </td>
                  </tr>
                ))}
                {virtualView.platforms.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-text-secondary text-[12px]">
                      暂无虚拟化对象
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-[13px] font-semibold text-text-primary">
                宿主明细（{virtualView.hosts}）
              </h3>
              <span className="text-[11px] text-text-secondary">
                宿主 → 物理机 → 机柜；点名称在拓扑里展开
              </span>
            </div>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-text-secondary border-b border-border">
                  <th className="text-left font-normal px-3 py-1.5 w-[30%]">宿主</th>
                  <th className="text-left font-normal px-3 py-1.5 w-[24%]">物理机</th>
                  <th className="text-left font-normal px-3 py-1.5 w-[16%]">机柜归属</th>
                  <th className="text-left font-normal px-3 py-1.5">VM</th>
                </tr>
              </thead>
              <tbody>
                {virtualView.platforms.flatMap(p => p.hosts.map(h => ({ ...h, label: p.label }))).map(h => (
                  <tr key={h.key} className="border-b border-border/50 align-top">
                    <td className="px-3 py-1.5">
                      <button
                        className="text-blue-600 hover:underline text-left"
                        onClick={() => { setCenterKey(h.key); setTab('topology'); }}
                      >
                        {h.name}
                      </button>
                      <span className="ml-1.5 text-[10.5px] text-text-secondary">{h.label}</span>
                    </td>
                    <td className="px-3 py-1.5">
                      {h.physicalKey ? (
                        <button
                          className="text-blue-600 hover:underline text-left"
                          onClick={() => { setCenterKey(h.physicalKey!); setTab('topology'); }}
                        >
                          {h.physicalName}
                        </button>
                      ) : (
                        <span className="text-amber-600">未关联物理机</span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-[11.5px]">
                      {h.located
                        ? <span className="text-text-secondary">已落机柜</span>
                        : <span className="text-amber-600">未登记</span>}
                    </td>
                    <td className="px-3 py-1.5">
                      {h.vms.length > 0 ? (
                        <button
                          className="px-1.5 py-0.5 rounded border border-border hover:border-blue-500 text-[11.5px] text-text-primary"
                          onClick={() => { setCenterKey(h.vms[0]); setTab('topology'); }}
                          title="点开后在主拓扑查看全部 VM"
                        >
                          VM × {h.vms.length}
                        </button>
                      ) : (
                        <span className="text-text-secondary">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {virtualView.hosts === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-text-secondary text-[12px]">
                      暂无虚拟化宿主
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-3 rounded-lg border border-dashed border-blue-500/30 bg-blue-500/5 px-3 py-2 text-[11.5px] text-text-secondary leading-relaxed">
            超融合不是三层：KVM 直接装裸机，<b>虚拟化宿主就是物理机本身</b>，
            Server 与 Hypervisor 两个视角以 runs_on 关联、不合并。VM 不占 U；
            位置链与虚拟化在宿主处交汇。平台归属由 cipipe 治理（人工覆盖优先）。
          </div>
        </>
      )}

      {tab === 'overview' && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            {[
              { l: '真实 CI 总数', v: s.total.toLocaleString(), sub: `CMDB 原始 ${s.totalRaw.toLocaleString()}` },
              { l: '剩余墓碑残渣', v: s.dupCount.toLocaleString(), sub: '__DUP_* 待清（治理后应归零）', warn: s.dupCount > 0 },
              { l: '孤立对象', v: s.isolated.toLocaleString(), sub: '无任何上下级关系', warn: s.isolated > 0 },
              { l: '关联质量', v: `${quality}%`, sub: `数字外键 ${s.idJoin} 条${s.nameFallback ? ` · 降级 ${s.nameFallback}` : ''}` },
            ].map(c => (
              <div key={c.l} className="rounded-lg bg-surface border border-border p-3">
                <div className="text-[11.5px] text-text-secondary">{c.l}</div>
                <div className={`text-2xl font-semibold mt-1 ${c.warn ? 'text-amber-600' : 'text-text-primary'}`}>{c.v}</div>
                <div className="text-[11px] text-text-secondary mt-1">{c.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-2 gap-4 mb-4">
            <div className="rounded-lg bg-surface border border-border p-4">
              <h3 className="text-[13px] font-semibold mb-3">关系轴覆盖</h3>
              <table className="w-full text-[12.5px]">
                <tbody>
                  {Object.entries(AXIS_LABEL).map(([k, label]) => {
                    const v = s.byAxis[k] ?? 0;
                    const pct = s.total ? Math.round((v / s.total) * 100) : 0;
                    return (
                      <tr key={k}>
                        <td className="py-1 text-text-secondary w-20">{label}</td>
                        <td className="py-1">
                          <div className="h-1.5 rounded bg-border/40 overflow-hidden">
                            <div className="h-full rounded bg-blue-500" style={{ width: `${pct}%` }} />
                          </div>
                        </td>
                        <td className="py-1 text-right w-24 text-text-secondary">{v}（{pct}%）</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg bg-surface border border-border p-4">
              <h3 className="text-[13px] font-semibold mb-3">对象类型分布</h3>
              <table className="w-full text-[12.5px]">
                <tbody>
                  {clsList.map(c => (
                    <tr key={c}>
                      <td className="py-1 text-text-secondary">{CLASS_LABEL[c] ?? c}</td>
                      <td className="py-1 text-right">{s.byClass[c]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {graph.gaps.length > 0 && (
            <div className="rounded-lg border border-amber-300/50 bg-amber-50 dark:bg-amber-500/5 px-3 py-2.5">
              <div className="text-[12.5px] font-semibold text-amber-700 dark:text-amber-500 mb-1.5">数据缺口与说明</div>
              {graph.gaps.map((g, i) => (
                <div key={i} className="text-[11.5px] text-amber-700/90 dark:text-amber-500/90 leading-relaxed">· {g}</div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
