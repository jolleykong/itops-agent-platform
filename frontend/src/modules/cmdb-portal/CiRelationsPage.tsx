/**
 * CiRelationsPage — 资源工作台 · CMDB 全量 CI 关系展开（真实数据）
 *
 * 数据源：GET /dc/ci-relations（后端一次构建全量关系图：iTop 批量 OQL + cipipe netobs/netlinks）
 * 与机房看板「CI 链路」的分工：
 *   机房看板 = 从一台设备往下钻，逐层懒加载；
 *   本页     = 全量一次性展开，用于全景浏览、按类/轴筛选、孤立对象识别、关系覆盖统计。
 *
 * 交互：左侧按类/关系轴筛选；表格分页浏览每台 CI 的上下级与三轴归属；
 *      点击行在下方展开该 CI 的全部关系边（三轴分组）与「跳转机房看板」入口。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Checkbox, Input, Select } from 'antd';
import { Search } from 'lucide-react';
import api from '../../lib/api';
import CiTopologyCanvas from './CiTopologyCanvas';

type RelAxis = 'host' | 'storage' | 'network' | 'db' | 'rack' | 'os' | 'uses';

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
  dims: { network?: string; host?: string; storage?: string };
  /** 操作系统（iTop osfamily/osversion，cipipe 解析后写入） */
  osFamily?: string;
  osVersion?: string;
  /** 品牌 / 型号（Server / NetworkDevice / StorageSystem） */
  brand?: string;
  model?: string;
  /** 虚拟机电源态（iTop power_state） */
  powerState?: string;
  /** 数据库实例拓扑形态（cipipe 派生） */
  dbTopology?: string;
  /** 网络轴：观测到本机的交换机数量（>1 表示接入点不唯一） */
  netObserverCount?: number;
}

interface RelEdge {
  from: string;
  to: string;
  axis: RelAxis;
  relation: string;
  /** itop=CMDB 权威；observed=网络观测；topology=CDP；local=本地库 */
  origin: 'itop' | 'observed' | 'topology' | 'local';
  /** 是否数字外键精确解析 */
  exact: boolean;
}

interface RelStats {
  totalRaw: number;
  total: number;
  osNodes: number;
  dupCount: number;
  isolated: number;
  byAxis: Record<string, number>;
  byClass: Record<string, number>;
  /** 数字外键精确解析的关系数（治理指标：越高越好） */
  idJoin: number;
  /** 友好名降级兜底的关系数（治理指标：应逐步归零） */
  nameFallback: number;
  /** 多源观测的机器数（网络接入点不唯一） */
  multiSourceHosts: number;
}

interface RelGraph {
  generatedAt: string;
  stats: RelStats;
  nodes: RelNode[];
  edges: RelEdge[];
  isolated: string[];
  networkRoots: { root: string; count: number }[];
  gaps: string[];
}

const CLASS_LABEL: Record<string, string> = {
  Server: '物理服务器',
  VirtualMachine: '虚拟机',
  Hypervisor: '虚拟化宿主',
  DBServer: '数据库实例',
  NetworkDevice: '网络设备',
  StorageSystem: '存储系统',
  Rack: '机柜',
  OsHost: '操作系统（Zabbix）',
};

const AXIS_LABEL: Record<RelAxis, string> = {
  host: '宿主轴',
  storage: '存储轴',
  network: '网络轴',
  db: '数据库',
  rack: '位置',
  os: '运行层',
  uses: '应用依赖',
};

const AXIS_BADGE: Record<RelAxis, string> = {
  host: 'b',
  storage: 'o',
  network: 'g',
  db: 'b',
  rack: '',
  os: 'g',
  uses: 'o',
};

const PAGE_SIZE = 50;

type Tab = 'canvas' | 'detail' | 'roots' | 'isolated' | 'matrix';

export default function CiRelationsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const qClass = searchParams.get('class') ?? '';
  const qOsFamily = searchParams.get('osFamily') ?? '';
  const qOsVersion = searchParams.get('osVersion') ?? '';
  const qDbTopology = searchParams.get('dbTopology') ?? '';
  const qBrand = searchParams.get('brand') ?? '';
  const qPowerState = searchParams.get('powerState') ?? '';
  const qStatus = searchParams.get('status') ?? '';
  const qHost = searchParams.get('host') ?? '';
  const qKeyword = searchParams.get('keyword') ?? '';
  const qIsolated = searchParams.get('isolated') === '1';
  const qDup = searchParams.get('dup') === '1';
  const qMulti = searchParams.get('multiSource') === '1';
  const qHasChildren = searchParams.get('hasChildren') === '1';
  const qTitle = searchParams.get('title') ?? '';
  const hasQuery = Boolean(
    qClass || qOsFamily || qOsVersion || qDbTopology || qBrand || qPowerState
    || qStatus || qHost || qKeyword || qIsolated || qDup || qMulti || qHasChildren,
  );
  const queryKey = searchParams.toString();

  const [graph, setGraph] = useState<RelGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeDup, setIncludeDup] = useState(qDup || false);

  const [tab, setTab] = useState<Tab>(hasQuery ? 'detail' : 'canvas');
  const [clsFilter, setClsFilter] = useState<string>(qClass);
  const [axisFilter, setAxisFilter] = useState<'' | RelAxis>('');
  const [keyword, setKeyword] = useState(qKeyword);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** 查询表单草稿：点「查询」才写入 URL，避免每敲一个字都刷新 */
  const [form, setForm] = useState({
    keyword: qKeyword, cls: qClass, osFamily: qOsFamily, osVersion: qOsVersion,
    dbTopology: qDbTopology, brand: qBrand, powerState: qPowerState, status: qStatus,
    host: qHost, isolated: qIsolated, dup: qDup, multiSource: qMulti,
    hasChildren: qHasChildren,
  });

  /** 残渣筛选必须把残渣装进图里，否则过滤出来永远是 0 */
  const effectiveDup = includeDup || qDup;

  const load = useCallback(async (withDup: boolean, force = false) => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string | number> = {};
      if (withDup) params.dup = 1;
      if (force) params.refresh = 1;
      const res = await api.get('/dc/ci-relations', { params });
      const data = (res as unknown as { data?: RelGraph }).data ?? (res as unknown as RelGraph);
      setGraph(data ?? null);
      setPage(0);
    } catch (err) {
      setError((err as Error).message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  // 统计页下钻会改 URL（?tab=relations&osFamily=...），这里同步成页面过滤条件。
  useEffect(() => {
    setClsFilter(qClass);
    setKeyword(qKeyword);
    if (qDup) setIncludeDup(true);
    if (hasQuery) setTab('detail');
    setPage(0);
    setForm({
      keyword: qKeyword, cls: qClass, osFamily: qOsFamily, osVersion: qOsVersion,
      dbTopology: qDbTopology, brand: qBrand, powerState: qPowerState, status: qStatus,
      host: qHost, isolated: qIsolated, dup: qDup, multiSource: qMulti,
      hasChildren: qHasChildren,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  /** 把表单条件写入 URL（页面唯一真值，可收藏/分享） */
  const applyForm = useCallback(() => {
    const params = new URLSearchParams({ tab: 'relations' });
    const pairs: Array<[string, string]> = [
      ['keyword', form.keyword], ['class', form.cls],
      ['osFamily', form.osFamily], ['osVersion', form.osVersion],
      ['dbTopology', form.dbTopology], ['brand', form.brand],
      ['powerState', form.powerState], ['status', form.status], ['host', form.host],
    ];
    for (const [k, v] of pairs) if (v) params.set(k, v);
    if (form.isolated) params.set('isolated', '1');
    if (form.dup) params.set('dup', '1');
    if (form.multiSource) params.set('multiSource', '1');
    if (form.hasChildren) params.set('hasChildren', '1');
    navigate(`/workbench?${params.toString()}`);
  }, [form, navigate]);

  const resetForm = useCallback(() => {
    navigate('/workbench?tab=relations');
  }, [navigate]);

  useEffect(() => { void load(effectiveDup); }, [load, effectiveDup]);

  /** 边索引：节点键 → 出边/入边（展开单点关系用，避免再请求后端） */
  const edgeIndex = useMemo(() => {
    const out = new Map<string, RelEdge[]>();
    const inn = new Map<string, RelEdge[]>();
    for (const e of graph?.edges ?? []) {
      (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
      (inn.get(e.to) ?? inn.set(e.to, []).get(e.to)!).push(e);
    }
    return { out, inn };
  }, [graph]);

  const nodeByKey = useMemo(
    () => new Map((graph?.nodes ?? []).map(n => [n.key, n])),
    [graph],
  );

  const isolatedSet = useMemo(() => new Set(graph?.isolated ?? []), [graph]);

  /**
   * 「宿主」条件：统计页的 topHosts 是 ESXi 名，而 VM 节点自身的 dims.host
   * 是空的（宿主轴的边方向是 VM → Hypervisor，dims 记在目标端）。
   * 所以要从出边里反查：哪些 VM 的 host 边指向这个名字。
   */
  const hostMatchKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!qHost) return keys;
    for (const n of graph?.nodes ?? []) {
      if (n.name === qHost) keys.add(n.key);
    }
    for (const [from, edges] of edgeIndex.out) {
      if (edges.some(e => e.axis === 'host' && nodeByKey.get(e.to)?.name === qHost)) {
        keys.add(from);
      }
    }
    return keys;
  }, [graph, edgeIndex, nodeByKey, qHost]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return (graph?.nodes ?? []).filter(n => {
      if (clsFilter) {
        if (n.class !== clsFilter) return false;
      } else if (n.class === 'OsHost') {
        // 默认视图聚焦 iTop 原生 CI（与「真实 CI 总数」口径一致）；
        // OS 层在左侧类型里单独可选
        return false;
      }
      if (axisFilter && !n.axes.includes(axisFilter)) return false;
      if (qOsFamily && n.osFamily !== qOsFamily) return false;
      if (qOsVersion && n.osVersion !== qOsVersion) return false;
      if (qDbTopology) {
        const unknown = !n.dbTopology || n.dbTopology === 'unknown';
        if (qDbTopology === 'unknown') {
          if (!unknown) return false;
        } else if (n.dbTopology !== qDbTopology) {
          return false;
        }
      }
      if (qBrand && n.brand !== qBrand) return false;
      if (qPowerState && n.powerState !== qPowerState) return false;
      if (qStatus) {
        const unset = !n.status;
        if (qStatus === '未设置') {
          if (!unset) return false;
        } else if (n.status !== qStatus) {
          return false;
        }
      }
      if (qHost && !hostMatchKeys.has(n.key)) return false;
      if (qIsolated && !isolatedSet.has(n.key)) return false;
      if (qDup && !n.dup) return false;
      if (qMulti && !((n.netObserverCount ?? 0) > 1)) return false;
      if (qHasChildren && n.children <= 0) return false;
      if (kw && !(n.name.toLowerCase().includes(kw) || (n.ip ?? '').includes(kw))) return false;
      return true;
    });
  }, [graph, clsFilter, axisFilter, keyword, qOsFamily, qOsVersion, qDbTopology,
      qBrand, qPowerState, qStatus, qHost, qIsolated, qDup, qMulti, qHasChildren,
      isolatedSet, hostMatchKeys]);

  const pageRows = filtered.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));

  const clsList = useMemo(() => {
    const keys = Object.keys(graph?.stats.byClass ?? {});
    return keys.sort((a, b) => (graph!.stats.byClass[b] ?? 0) - (graph!.stats.byClass[a] ?? 0));
  }, [graph]);

  if (loading) {
    return (
      <div className="cmdb-proto" style={{ padding: '18px 22px' }}>
        <div className="note">正在构建 CMDB 全量 CI 关系图（iTop 按类批量拉取 + cipipe 观测合并），首次加载约需数秒…</div>
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="cmdb-proto" style={{ padding: '18px 22px' }}>
        <div className="notice">加载失败：{error ?? '无数据'}</div>
        <button className="btn" onClick={() => void load(includeDup, true)}>重试</button>
      </div>
    );
  }

  const { stats } = graph;
  const pct = (n: number) => (stats.total ? Math.round((n / stats.total) * 1000) / 10 : 0);

  const uniq = (arr: string[]) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const classOptions = Object.keys(stats.byClass)
    .sort((a, b) => (stats.byClass[b] ?? 0) - (stats.byClass[a] ?? 0))
    .map(c => ({ value: c, label: CLASS_LABEL[c] ?? c }));
  const osFamilyOptions = uniq(graph.nodes.map(n => n.osFamily ?? '')).map(v => ({ value: v, label: v }));
  const osVersionOptions = uniq(
    graph.nodes.filter(n => n.osFamily === form.osFamily).map(n => n.osVersion ?? ''),
  ).map(v => ({ value: v, label: v }));
  const brandOptions = uniq(graph.nodes.map(n => n.brand ?? '')).map(v => ({ value: v, label: v }));
  const hostOptions = uniq(graph.nodes.filter(n => n.class === 'Hypervisor').map(n => n.name))
    .map(v => ({ value: v, label: v }));
  const dbTopologyOptions = [
    { value: 'rac-member', label: 'RAC 成员' },
    { value: 'standalone', label: '独立实例' },
    { value: 'local-only', label: '本地单点' },
    { value: 'unknown', label: '未归类' },
  ];
  const powerStateOptions = [
    { value: 'running', label: '运行中' },
    { value: 'stopped', label: '已关机' },
    { value: 'suspended', label: '挂起' },
    { value: 'unknown', label: '未知' },
  ];
  const statusOptions = [
    { value: 'production', label: '在用（production）' },
    { value: 'stock', label: '库存（stock）' },
    { value: 'implementation', label: '实施中（implementation）' },
    { value: 'obsolete', label: '已退役（obsolete）' },
    { value: '未设置', label: '未设置' },
  ];

  const queryChips: Array<{ label: string; value: string }> = [];
  if (qClass) queryChips.push({ label: '类型', value: CLASS_LABEL[qClass] ?? qClass });
  if (qOsFamily) queryChips.push({ label: 'OS 发行版', value: qOsFamily });
  if (qOsVersion) queryChips.push({ label: 'OS 版本', value: qOsVersion });
  if (qDbTopology) queryChips.push({ label: '数据库形态', value: qDbTopology });
  if (qBrand) queryChips.push({ label: '厂商', value: qBrand });
  if (qPowerState) queryChips.push({ label: '电源状态', value: qPowerState });
  if (qStatus) queryChips.push({ label: '生命周期', value: qStatus });
  if (qHost) queryChips.push({ label: '宿主', value: qHost });
  if (qIsolated) queryChips.push({ label: '范围', value: '孤立对象' });
  if (qDup) queryChips.push({ label: '范围', value: '同步残渣' });
  if (qMulti) queryChips.push({ label: '范围', value: '多源观测机器' });
  if (qHasChildren) queryChips.push({ label: '范围', value: '有下级可递归' });
  if (qKeyword) queryChips.push({ label: '关键字', value: qKeyword });

  const querySource = (qOsFamily || qOsVersion)
    ? 'iTop osfamily/osversion（cipipe 由 Zabbix / vCenter 解析后写入）'
    : qDbTopology
      ? 'iTop db_topology（cipipe 派生）'
      : qBrand
        ? 'iTop brand_name（CMDB 资产属性）'
        : qPowerState
          ? 'iTop VirtualMachine.power_state（vCenter）'
          : qHost
            ? 'iTop virtualhost_id（宿主轴）'
            : 'iTop CMDB 对象 + cipipe 关系图（每条关系的来源见展开明细）';

  return (
    <div className="cmdb-proto" style={{ padding: '18px 22px 60px', maxWidth: 1920, margin: '0 auto' }}>
      {hasQuery ? (
        <div className="note" style={{ borderColor: '#93c5fd', background: '#eff6ff' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <b>查询条件</b>
            {qTitle && <span className="badge b">{qTitle}</span>}
            {queryChips.map(c => (
              <span key={`${c.label}:${c.value}`} className="badge">{c.label}：{c.value}</span>
            ))}
            <button className="btn" onClick={() => navigate('/workbench?tab=relations')}>清除条件</button>
            <button className="btn" onClick={() => void load(effectiveDup, true)} title="跳过缓存强制重建（约 8 秒）">重新构建</button>
          </div>
          <div style={{ marginTop: 6, fontSize: 11.5, color: '#4b5563' }}>
            来源：{querySource}
            　·　命中 {filtered.length} 项 CI
            　·　生成时间 {new Date(graph.generatedAt).toLocaleString('zh-CN', { hour12: false })}
          </div>
        </div>
      ) : (
        <div className="note">
          <b>全量 CI 关系展开</b>　数据来自 iTop 实时查询（按类批量 OQL）+ cipipe 网络观测（netobs / netlinks）+ 本地 Zabbix 主机表（运行层）。
          口径：已剔除 <code>obsolete / inactive</code> 状态对象与 <code>__DUP_*</code> 同步残渣（可勾选查看）；OS 层为 Zabbix 主机虚拟类，不占 iTop CI 名额。
          生成时间 {new Date(graph.generatedAt).toLocaleString('zh-CN', { hour12: false })}
          <label style={{ marginLeft: 12 }}>
            <input
              type="checkbox"
              checked={includeDup}
              onChange={e => setIncludeDup(e.target.checked)}
              style={{ marginRight: 4 }}
            />
            含同步残渣（__DUP_*）
          </label>
          <button className="btn" style={{ marginLeft: 12 }} onClick={() => void load(includeDup, true)} title="跳过缓存强制重建（约 8 秒）">重新构建</button>
        </div>
      )}

      {/* 多条件查询（2026-12-07）：页面自身可独立查询，不再只能从资源统计点进来 */}
      <div style={{ marginBottom: 12, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, padding: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
          <Input
            allowClear
            prefix={<Search size={13} />}
            placeholder="名称 / IP 关键字"
            value={form.keyword}
            onChange={e => setForm(f => ({ ...f, keyword: e.target.value }))}
            onPressEnter={applyForm}
          />
          <Select allowClear showSearch placeholder="CI 类型" value={form.cls || undefined}
            onChange={v => setForm(f => ({ ...f, cls: v ?? '' }))} options={classOptions} />
          <Select allowClear showSearch placeholder="OS 发行版" value={form.osFamily || undefined}
            onChange={v => setForm(f => ({ ...f, osFamily: v ?? '', osVersion: '' }))} options={osFamilyOptions} />
          <Select allowClear disabled={!form.osFamily}
            placeholder={form.osFamily ? 'OS 版本' : '先选 OS 发行版'}
            value={form.osVersion || undefined}
            onChange={v => setForm(f => ({ ...f, osVersion: v ?? '' }))} options={osVersionOptions} />
          <Select allowClear placeholder="数据库形态" value={form.dbTopology || undefined}
            onChange={v => setForm(f => ({ ...f, dbTopology: v ?? '' }))} options={dbTopologyOptions} />
          <Select allowClear showSearch placeholder="厂商" value={form.brand || undefined}
            onChange={v => setForm(f => ({ ...f, brand: v ?? '' }))} options={brandOptions} />
          <Select allowClear placeholder="电源状态（虚拟机）" value={form.powerState || undefined}
            onChange={v => setForm(f => ({ ...f, powerState: v ?? '' }))} options={powerStateOptions} />
          <Select allowClear placeholder="生命周期（物理机）" value={form.status || undefined}
            onChange={v => setForm(f => ({ ...f, status: v ?? '' }))} options={statusOptions} />
          <Select allowClear showSearch placeholder="虚拟化宿主" value={form.host || undefined}
            onChange={v => setForm(f => ({ ...f, host: v ?? '' }))} options={hostOptions} />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14, marginTop: 10 }}>
          <Checkbox checked={form.isolated} onChange={e => setForm(f => ({ ...f, isolated: e.target.checked }))}>仅孤立对象</Checkbox>
          <Checkbox checked={form.dup} onChange={e => setForm(f => ({ ...f, dup: e.target.checked }))}>仅同步残渣</Checkbox>
          <Checkbox checked={form.multiSource} onChange={e => setForm(f => ({ ...f, multiSource: e.target.checked }))}>多源观测机器</Checkbox>
          <Checkbox checked={form.hasChildren} onChange={e => setForm(f => ({ ...f, hasChildren: e.target.checked }))}>有下级可递归</Checkbox>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <Button type="primary" onClick={applyForm}>查询</Button>
            <Button onClick={resetForm}>重置</Button>
          </div>
        </div>
      </div>

      <div className="workspace">
        <div className="ws-head">
          <div>
            <h2>CI 关系明细</h2>
            <p>
              {hasQuery ? `查询命中 ${filtered.length} 项` : `全量 CI ${stats.total.toLocaleString()} 项`}
              　·　关系边 {graph.edges.length.toLocaleString()} 条　·　孤立 {stats.isolated.toLocaleString()} 项
            </p>
          </div>
        </div>

        <div className="ws-body">
          <div className="sidebar">
            <div className="grp-t">对象类型</div>
            <a className={clsFilter === '' ? 'on' : ''} onClick={() => { setClsFilter(''); setForm(f => ({ ...f, cls: '' })); setPage(0); }}>
              全部对象（{stats.total}）
            </a>
            {clsList.map(c => (
              <a
                key={c}
                className={clsFilter === c ? 'on' : ''}
                onClick={() => { setClsFilter(c); setForm(f => ({ ...f, cls: c })); setPage(0); }}
              >
                {CLASS_LABEL[c] ?? c}（{stats.byClass[c]}）
              </a>
            ))}
            {stats.osNodes > 0 && (
              <a
                className={clsFilter === 'OsHost' ? 'on' : ''}
                onClick={() => { setClsFilter('OsHost'); setForm(f => ({ ...f, cls: 'OsHost' })); setPage(0); }}
              >
                {CLASS_LABEL.OsHost}（{stats.osNodes}）
              </a>
            )}
            <div className="grp-t">关系轴</div>
            <a className={axisFilter === '' ? 'on' : ''} onClick={() => { setAxisFilter(''); setPage(0); }}>
              全部轴
            </a>
            {(['network', 'host', 'storage', 'db', 'rack', 'os', 'uses'] as RelAxis[]).map(a => (
              <a
                key={a}
                className={axisFilter === a ? 'on' : ''}
                onClick={() => { setAxisFilter(a); setPage(0); }}
              >
                {AXIS_LABEL[a]}（{stats.byAxis[a] ?? 0}）
              </a>
            ))}
            <div className="grp-t">视图</div>
            <a className={tab === 'canvas' ? 'on' : ''} onClick={() => setTab('canvas')}>拓扑画布</a>
            <a className={tab === 'detail' ? 'on' : ''} onClick={() => setTab('detail')}>关系明细</a>
            <a className={tab === 'roots' ? 'on' : ''} onClick={() => setTab('roots')}>网络根源聚合</a>
            <a className={tab === 'isolated' ? 'on' : ''} onClick={() => setTab('isolated')}>孤立对象（{stats.isolated}）</a>
            <a className={tab === 'matrix' ? 'on' : ''} onClick={() => setTab('matrix')}>覆盖矩阵</a>
          </div>

          <div className="content">
            {graph.gaps.length > 0 && (
              <div className="notice">
                {graph.gaps.map((g, i) => <div key={i}>⚠ {g}</div>)}
              </div>
            )}

            {tab === 'canvas' && (
              <>
                <div className="sec-t">
                  关系拓扑画布
                  <span className="badge">按关系轴分层</span>
                  <span className="badge b">数字外键 {stats.idJoin}</span>
                  {stats.nameFallback > 0 && (
                    <span className="badge o">友好名降级 {stats.nameFallback}</span>
                  )}
                </div>
                <CiTopologyCanvas nodes={graph.nodes} edges={graph.edges} />
              </>
            )}

            {tab === 'detail' && (
              <>
                <div className="sec-t">
                  CI 关系明细
                  <span className="badge">{filtered.length} 项命中</span>
                  {clsFilter && <span className="badge b">{CLASS_LABEL[clsFilter] ?? clsFilter}</span>}
                  {axisFilter && <span className="badge g">{AXIS_LABEL[axisFilter]}</span>}
                </div>
                <table className="ltbl">
                  <thead>
                    <tr>
                      <th>类型</th>
                      <th>名称</th>
                      <th>管理 IP</th>
                      <th>OS / 电源</th>
                      <th>下级</th>
                      <th>上级</th>
                      <th>关系轴</th>
                      <th>最近上级</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map(n => {
                      const isOpen = expanded === n.key;
                      return (
                        <tr key={n.key} style={{ background: isOpen ? '#f0f7ff' : undefined }}>
                          <td><span className="badge b">{CLASS_LABEL[n.class] ?? n.class}</span></td>
                          <td title={n.name} style={{ maxWidth: 340, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {n.name}
                            {n.dup && <span className="badge r" style={{ marginLeft: 6 }}>残渣</span>}
                          </td>
                          <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{n.ip ?? '—'}</td>
                          <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={n.osFamily ? `${n.osFamily}${n.osVersion ? ` ${n.osVersion}` : ''}` : (n.powerState ?? '')}>
                            {n.osFamily
                              ? `${n.osFamily}${n.osVersion ? ` ${n.osVersion}` : ''}`
                              : (n.powerState ?? '—')}
                          </td>
                          <td>{n.children || '—'}</td>
                          <td>{n.parents || '—'}</td>
                          <td>
                            {n.axes.length === 0
                              ? <span className="badge">无关系</span>
                              : n.axes.map(a => (
                                <span key={a} className={`badge ${AXIS_BADGE[a]}`} style={{ marginRight: 3 }}>
                                  {AXIS_LABEL[a]}
                                </span>
                              ))}
                          </td>
                          <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={[n.dims.network, n.dims.host].filter(Boolean).join(' / ')}>
                            {n.dims.host ?? n.dims.network ?? '—'}
                            {n.netObserverCount != null && n.netObserverCount > 1 && (
                              <span className="badge o" style={{ marginLeft: 4 }} title="被多台交换机同时观测，接入点不唯一">
                                {n.netObserverCount} 源
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              className="btn"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              onClick={() => setExpanded(isOpen ? null : n.key)}
                            >
                              {isOpen ? '收起' : '展开关系'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {pageRows.length === 0 && (
                      <tr><td colSpan={9} style={{ color: '#6b7280' }}>没有匹配的 CI</td></tr>
                    )}
                  </tbody>
                </table>

                {expanded && (
                  <NodeRelations
                    nodeKey={expanded}
                    node={nodeByKey.get(expanded)}
                    outs={edgeIndex.out.get(expanded) ?? []}
                    ins={edgeIndex.inn.get(expanded) ?? []}
                    nodeByKey={nodeByKey}
                    isolated={isolatedSet.has(expanded)}
                  />
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, fontSize: 12 }}>
                  <button className="btn" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>上一页</button>
                  <span style={{ color: '#6b7280' }}>第 {page + 1} / {pageCount} 页</span>
                  <button className="btn" disabled={page >= pageCount - 1} onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}>下一页</button>
                </div>
              </>
            )}

            {tab === 'roots' && (
              <>
                <div className="sec-t">网络轴根源聚合 <span className="badge">收敛到核心/出口的对象数</span></div>
                <table className="ltbl">
                  <thead><tr><th>根源设备</th><th>收敛对象数</th><th>占比</th></tr></thead>
                  <tbody>
                    {graph.networkRoots.map(r => (
                      <tr key={r.root}>
                        <td style={{ fontFamily: 'monospace' }}>{r.root}</td>
                        <td>{r.count}</td>
                        <td>{pct(r.count)}%</td>
                      </tr>
                    ))}
                    {graph.networkRoots.length === 0 && (
                      <tr><td colSpan={3} style={{ color: '#6b7280' }}>无网络轴数据</td></tr>
                    )}
                  </tbody>
                </table>
              </>
            )}

            {tab === 'isolated' && (
              <>
                <div className="sec-t">孤立对象 <span className="badge r">{stats.isolated} 项</span></div>
                <p style={{ fontSize: 12, color: '#6b7280', marginBottom: 10 }}>
                  这些 CI 在 CMDB 中既没有下级也没有上级，无法参与任何链路递归——多数是同步残渣、
                  未纳管设备或关联字段为空的机器。
                </p>
                <table className="ltbl">
                  <thead><tr><th>类型</th><th>名称</th><th>管理 IP</th><th>状态</th></tr></thead>
                  <tbody>
                    {graph.isolated.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE).map(k => {
                      const n = nodeByKey.get(k);
                      return (
                        <tr key={k}>
                          <td><span className="badge">{CLASS_LABEL[n?.class ?? ''] ?? n?.class ?? '—'}</span></td>
                          <td title={n?.name}>{n?.name ?? k}</td>
                          <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{n?.ip ?? '—'}</td>
                          <td>{n?.status ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, fontSize: 12 }}>
                  <button className="btn" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>上一页</button>
                  <span style={{ color: '#6b7280' }}>
                    第 {page + 1} / {Math.max(1, Math.ceil(stats.isolated / PAGE_SIZE))} 页
                  </span>
                  <button
                    className="btn"
                    disabled={page >= Math.ceil(stats.isolated / PAGE_SIZE) - 1}
                    onClick={() => setPage(p => p + 1)}
                  >
                    下一页
                  </button>
                </div>
              </>
            )}

            {tab === 'matrix' && (
              <>
                <div className="sec-t">关系覆盖矩阵 <span className="badge">按对象类型统计</span></div>
                <table className="ltbl">
                  <thead>
                    <tr>
                      <th>对象类型</th>
                      <th>数量</th>
                      <th>有下级</th>
                      <th>网络轴</th>
                      <th>宿主轴</th>
                      <th>数据库</th>
                      <th>位置</th>
                      <th>孤立</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clsList.map(c => {
                      const sub = graph.nodes.filter(n => n.class === c);
                      const cnt = (f: (n: RelNode) => boolean) => sub.filter(f).length;
                      return (
                        <tr key={c}>
                          <td><span className="badge b">{CLASS_LABEL[c] ?? c}</span></td>
                          <td>{sub.length}</td>
                          <td>{cnt(n => n.children > 0)}</td>
                          <td>{cnt(n => n.axes.includes('network'))}</td>
                          <td>{cnt(n => n.axes.includes('host'))}</td>
                          <td>{cnt(n => n.axes.includes('db'))}</td>
                          <td>{cnt(n => n.axes.includes('rack'))}</td>
                          <td>{cnt(n => isolatedSet.has(n.key))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 关系来源标签（CMDB 权威 vs 观测态，避免两种可信度混为一谈） */
const ORIGIN_LABEL: Record<string, string> = {
  itop: 'CMDB',
  observed: '观测',
  topology: 'CDP',
  local: '本地库',
};

const ORIGIN_BADGE: Record<string, string> = {
  itop: 'b',
  observed: 'o',
  topology: 'g',
  local: '',
};

/** 单个 CI 的全量关系展开：上级（按三轴分组）+ 下级（按关系类型分组） */
function NodeRelations({
  nodeKey, node, outs, ins, nodeByKey, isolated,
}: {
  nodeKey: string;
  node?: RelNode;
  outs: RelEdge[];
  ins: RelEdge[];
  nodeByKey: Map<string, RelNode>;
  isolated: boolean;
}) {
  const group = (edges: RelEdge[]) => {
    const m = new Map<RelAxis, RelEdge[]>();
    for (const e of edges) {
      const arr = m.get(e.axis);
      if (arr) arr.push(e); else m.set(e.axis, [e]);
    }
    return m;
  };
  const parentGroups = group(outs);
  const childGroups = group(ins);
  const label = (k: string) => nodeByKey.get(k)?.name ?? k;

  return (
    <div style={{ marginTop: 14, padding: '14px 16px', background: '#fafbfc', borderRadius: 9, border: '1px solid #e5e7eb' }}>
      <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 10 }}>
        {node?.name ?? nodeKey}
        <span className="badge b" style={{ marginLeft: 8 }}>{CLASS_LABEL[node?.class ?? ''] ?? node?.class}</span>
        {node?.ip && <span className="badge" style={{ marginLeft: 6, fontFamily: 'monospace' }}>{node.ip}</span>}
        {node?.osFamily && (
          <span className="badge g" style={{ marginLeft: 6 }}>
            OS {node.osFamily}{node.osVersion ? ` ${node.osVersion}` : ''}
          </span>
        )}
        {node?.powerState && <span className="badge" style={{ marginLeft: 6 }}>电源 {node.powerState}</span>}
        {node?.brand && <span className="badge" style={{ marginLeft: 6 }}>{node.brand}{node.model ? ` ${node.model}` : ''}</span>}
        {isolated && <span className="badge r" style={{ marginLeft: 6 }}>孤立：无任何关系</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>上级（{outs.length}）</div>
          {outs.length === 0 && <div style={{ fontSize: 12, color: '#9ca3af' }}>无上级关系</div>}
          {[...parentGroups.entries()].map(([axis, edges]) => (
            <div key={axis} style={{ marginBottom: 8 }}>
              <span className={`badge ${AXIS_BADGE[axis]}`}>{AXIS_LABEL[axis]}</span>
              {edges.map((e, i) => (
                <div key={i} style={{ fontSize: 12, padding: '3px 0 3px 8px', color: '#374151' }}>
                  → {label(e.to)} <span style={{ color: '#9ca3af' }}>（{e.relation}）</span>
                  <span className={`badge ${ORIGIN_BADGE[e.origin] ?? ''}`} style={{ marginLeft: 4 }}>
                    {ORIGIN_LABEL[e.origin] ?? e.origin}
                  </span>
                  {e.origin === 'itop' && !e.exact && (
                    <span className="badge" style={{ marginLeft: 3 }} title="友好名文本降级匹配，非数字外键">降级</span>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        <div>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>下级（{ins.length}）</div>
          {ins.length === 0 && <div style={{ fontSize: 12, color: '#9ca3af' }}>无下级关系</div>}
          {[...childGroups.entries()].map(([axis, edges]) => (
            <div key={axis} style={{ marginBottom: 8 }}>
              <span className={`badge ${AXIS_BADGE[axis]}`}>{AXIS_LABEL[axis]}</span>
              {edges.map((e, i) => (
                <div key={i} style={{ fontSize: 12, padding: '3px 0 3px 8px', color: '#374151' }}>
                  ← {label(e.from)} <span style={{ color: '#9ca3af' }}>（{e.relation}）</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
