/**
 * CMDB 看板 — 多维度 CI 关系拓扑（2026-11-28 实装，2026-11-29 加三级层级）
 *
 * 数据源：
 *   · /dc/ci-relations — 后端从 iTop 全量建图（网络邻接读 CMDB 的
 *     lnkConnectableCIToNetworkDevice，由 cipipe netadj 治理后写入）
 *   · /dc/hierarchy    — 企业 → 机房 → 机柜 三级导航（企业取 aiops 的 dc_orgs，
 *     机房取 iTop Location，机柜取 iTop Rack，归属用 physicaldevice.location_id）
 *
 * 视图：
 *   · 多维度拓扑（默认）：以 CI 为中心的径向辐射，六条关系轴同时在场
 *   · 概览统计：规模、覆盖、关联质量与数据缺口
 *
 * ## 为什么要有层级（2026-11-29 用户反馈）
 *
 * 原本没有层级：开图按「子节点数 2..10」自动挑一个 CI 当中心，实测挑中机柜
 * LGY-2-15，于是「第一级」看着像机柜，既不是企业也不是机房，而且没法切换。
 * 现在上方用两个下拉定「企业 + 机房」，画布以该机房为根展开机柜，
 * 点机柜即下钻到机柜内设备 —— 机柜级别因此变成可选的。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../../lib/api';
import CiRelationExplorer from '../components/CiRelationExplorer';

type RelAxis = 'host' | 'storage' | 'network' | 'db' | 'rack' | 'os';

interface RelNode {
  key: string;
  id?: number;
  class: string;
  name: string;
  ip?: string;
  status?: string;
  dup: boolean;
  children: number;
  parents: number;
  axes: RelAxis[];
  dims?: { network?: string; host?: string; storage?: string };
  netObserverCount?: number;
  netLayer?: number;
  netVia?: { host: string; switchName?: string; port?: string };
}

interface RelEdge {
  from: string;
  to: string;
  axis: RelAxis;
  relation: string;
  origin: 'itop' | 'observed' | 'topology' | 'local';
  exact: boolean;
}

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
  DBServer: '数据库实例', NetworkDevice: '网络设备', StorageSystem: '存储系统',
  Rack: '机柜', Location: '机房', OsHost: '操作系统', PDU: 'PDU', UPS: 'UPS',
};

// --- 三级导航（企业 → 机房 → 机柜），对应 GET /dc/hierarchy ---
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

type Tab = 'topology' | 'overview';

export default function CmdbTopology() {
  const [graph, setGraph] = useState<RelGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('topology');

  // 三级导航：企业 / 机房 / 机柜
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
   * 默认选中：第一个企业 + 该企业下第一个**有柜**的机房。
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

  // 机房列表随企业变化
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

  if (loading) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <h1 className="text-2xl font-bold text-text-primary mb-2">CMDB看板</h1>
        <p className="text-text-secondary text-sm">正在从 iTop 构建全量 CI 关系图…（首次约 5–8 秒）</p>
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <h1 className="text-2xl font-bold text-text-primary mb-2">CMDB看板</h1>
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
    <div className="p-5 max-w-[1800px] mx-auto">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text-primary mb-1">CMDB看板</h1>
          <p className="text-[12.5px] text-text-secondary">
            多维度 CI 关系拓扑 · 全量 {s.total.toLocaleString()} 项 CI /{' '}
            {graph.edges.length.toLocaleString()} 条关系
            {s.osNodes > 0 && ` · OS 层另计 ${s.osNodes}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'topology' ? 'border-cyan-500 text-cyan-600 bg-cyan-500/5' : 'border-border text-text-secondary'}`}
            onClick={() => setTab('topology')}
          >
            多维度拓扑
          </button>
          <button
            className={`px-3 py-1.5 text-[12.5px] rounded border ${tab === 'overview' ? 'border-cyan-500 text-cyan-600 bg-cyan-500/5' : 'border-border text-text-secondary'}`}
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
          {/* 三级导航：企业 / 机房。
              企业这一级现在只有一条（多租户落地后按租户拆分多条），
              但控件先做出来 —— 层级是看板的骨架，不该等数据齐了再补。 */}
          <div className="mb-3 flex items-center gap-3 flex-wrap rounded-lg border border-border bg-surface px-3 py-2">
            <label className="flex items-center gap-1.5 text-[12px] text-text-secondary">
              企业
              <select
                className="rounded border border-border bg-transparent px-2 py-1 text-[12.5px] text-text-primary"
                value={orgId}
                onChange={e => {
                  const next = e.target.value;
                  setOrgId(next);
                  // 切企业时自动落到该企业下第一个有柜的机房，避免停在上一个企业的机房上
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

          <div className="mb-3 rounded-lg border border-dashed border-cyan-500/30 bg-cyan-500/5 px-3 py-2 text-[11.5px] text-text-secondary leading-relaxed">
            <b>树状展开</b>：中心 CI 在左，六条关系轴（宿主 / 网络 / 存储 / 数据库 / 位置 / 运行层）
            按层向右生长，同轴相邻、连线正交不交叉。单击节点看右侧<b>平级列表</b>（含被树折叠的全部关系），
            双击把它挪到中心重新展开。上方选「企业 + 机房」后，画布以该机房为根，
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

      {tab === 'overview' && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            {[
              { l: '真实 CI 总数', v: s.total.toLocaleString(), sub: `iTop 原始 ${s.totalRaw.toLocaleString()}` },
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
                            <div className="h-full rounded bg-cyan-500" style={{ width: `${pct}%` }} />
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
