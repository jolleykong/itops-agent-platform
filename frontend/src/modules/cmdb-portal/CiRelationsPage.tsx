/**
 * CiRelationsPage — CMDB CI 关系查询与明细
 *
 * 数据源：GET /dc/ci-relations（后端一次构建全量关系图：cipipe CMDB 批量查询 + cipipe 观测）
 *
 * 定位（2026-12-07 用户定则）：
 *   这是 aiops 平台内的 CI 关系查询/展示页，不是占位看板。
 *   页面只保留「多条件查询 + 结果明细 + 关系来源」三件事：
 *     · 查询条件可由本页表单独立输入，也可由「资源统计」的统计条目点击带入；
 *     · 条件写入 URL（?tab=relations&...），可收藏 / 分享 / 刷新不丢；
 *     · 结果表格分页展示命中 CI，展开后显示上下级关系与每条关系的来源。
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Checkbox, Input, Select } from 'antd';
import { Search } from 'lucide-react';
import api from '../../lib/api';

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
  /** 操作系统（CMDB osfamily/osversion，cipipe 解析后写入） */
  osFamily?: string;
  osVersion?: string;
  /** 品牌 / 型号（Server / NetworkDevice / StorageSystem） */
  brand?: string;
  model?: string;
  /** 虚拟机电源态（CMDB power_state） */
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
  idJoin: number;
  nameFallback: number;
  multiSourceHosts: number;
}

interface RelGraph {
  generatedAt: string;
  stats: RelStats;
  nodes: RelNode[];
  edges: RelEdge[];
  isolated: string[];
  gaps: string[];
}

const CLASS_LABEL: Record<string, string> = {
  Server: '物理服务器',
  VirtualMachine: '虚拟机',
  Hypervisor: '虚拟化宿主',
  DBServer: '数据库实例',
  DBCluster: '数据库集群',
  NetworkDevice: '网络设备',
  StorageSystem: '存储系统',
  LogicalVolume: '存储卷 / LUN',
  Rack: '机柜',
  Location: '机房',
  PDU: 'PDU',
  UPS: 'UPS',
  AppService: '应用服务',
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

/** `Server:foo` → `foo`（节点 key 反解名称，供表单回显） */
const ciNameFromKey = (key: string) => (key.includes(':') ? key.slice(key.indexOf(':') + 1) : key);

/** 页码窗口：首尾页 + 当前页附近，中间用 … 省略 */
function pageWindow(current: number, total: number): Array<number | '…'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set<number>([1, total, current, current - 1, current + 1]);
  if (current <= 3) [2, 3, 4].forEach(p => set.add(p));
  if (current >= total - 2) [total - 1, total - 2, total - 3].forEach(p => set.add(p));
  const pages = [...set].filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  pages.forEach((p, i) => {
    if (i > 0 && p - pages[i - 1] > 1) out.push('…');
    out.push(p);
  });
  return out;
}

export default function CiRelationsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const qOrg = searchParams.get('org') ?? '';
  const qClass = searchParams.get('class') ?? '';
  const qOsFamily = searchParams.get('osFamily') ?? '';
  const qOsVersion = searchParams.get('osVersion') ?? '';
  const qDbTopology = searchParams.get('dbTopology') ?? '';
  const qBrand = searchParams.get('brand') ?? '';
  const qPowerState = searchParams.get('powerState') ?? '';
  const qStatus = searchParams.get('status') ?? '';
  const qHost = searchParams.get('host') ?? '';
  const qKeyword = searchParams.get('keyword') ?? '';
  const qCi = searchParams.get('ci') ?? '';
  const qIsolated = searchParams.get('isolated') === '1';
  const qDup = searchParams.get('dup') === '1';
  const qMulti = searchParams.get('multiSource') === '1';
  const qHasChildren = searchParams.get('hasChildren') === '1';
  const qTitle = searchParams.get('title') ?? '';
  const hasQuery = Boolean(
    qClass || qOsFamily || qOsVersion || qDbTopology || qBrand || qPowerState
    || qStatus || qHost || qKeyword || qCi || qIsolated || qDup || qMulti || qHasChildren,
  );
  const queryKey = searchParams.toString();

  const [graph, setGraph] = useState<RelGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeDup, setIncludeDup] = useState(qDup || false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number | 'all'>(50);
  const [expanded, setExpanded] = useState<string | null>(qCi || null);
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
      if (qOrg) params.org = qOrg;
      const res = await api.get('/dc/ci-relations', { params });
      const data = (res as unknown as { data?: RelGraph }).data ?? (res as unknown as RelGraph);
      setGraph(data ?? null);
      setPage(0);
    } catch (err) {
      setError((err as Error).message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, [qOrg]);

  // 统计页下钻或本页表单都会改 URL，这里同步表单草稿与残渣开关。
  useEffect(() => {
    setIncludeDup(qDup);
    setPage(0);
    setExpanded(qCi || null);
    setForm({
      keyword: qCi ? ciNameFromKey(qCi) : qKeyword,
      cls: qClass, osFamily: qOsFamily, osVersion: qOsVersion,
      dbTopology: qDbTopology, brand: qBrand, powerState: qPowerState, status: qStatus,
      host: qHost, isolated: qIsolated, dup: qDup, multiSource: qMulti,
      hasChildren: qHasChildren,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  useEffect(() => { void load(effectiveDup); }, [load, effectiveDup]);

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
    if (qOrg) params.set('org', qOrg);
    navigate(`/workbench?${params.toString()}`);
  }, [form, navigate, qOrg]);

  const resetForm = useCallback(() => {
    navigate(`/workbench?tab=relations${qOrg ? `&org=${encodeURIComponent(qOrg)}` : ''}`);
  }, [navigate, qOrg]);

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
    const kw = qKeyword.trim().toLowerCase();
    return (graph?.nodes ?? []).filter(n => {
      // OS 层虚拟节点已退役（方案 A：OS 是设备属性），本页不展示。
      if (n.class === 'OsHost') return false;
      if (qCi && n.key !== qCi) return false;
      if (qClass && n.class !== qClass) return false;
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
  }, [graph, qCi, qClass, qOsFamily, qOsVersion, qDbTopology, qBrand, qPowerState,
      qStatus, qHost, qKeyword, qIsolated, qDup, qMulti, qHasChildren,
      isolatedSet, hostMatchKeys]);

  const effectivePageSize = pageSize === 'all' ? Math.max(filtered.length, 1) : pageSize;
  const pageCount = Math.max(1, Math.ceil(filtered.length / effectivePageSize));
  const currentPage = Math.min(page, pageCount - 1);

  useEffect(() => {
    if (page > pageCount - 1) setPage(Math.max(0, pageCount - 1));
  }, [page, pageCount]);

  const pageRows = filtered.slice(
    currentPage * effectivePageSize,
    currentPage * effectivePageSize + effectivePageSize,
  );

  if (loading) {
    return (
      <div className="cmdb-proto" style={{ padding: '18px 22px' }}>
        <div className="note">正在构建 CMDB 关系图（cipipe 按类批量拉取 + cipipe 观测合并），首次加载约需数秒…</div>
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="cmdb-proto" style={{ padding: '18px 22px' }}>
        <div className="notice">加载失败：{error ?? '无数据'}</div>
        <button className="btn" onClick={() => void load(effectiveDup, true)}>重试</button>
      </div>
    );
  }

  const { stats } = graph;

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
  if (qCi) {
    queryChips.push({
      label: '对象',
      value: graph.nodes.find(n => n.key === qCi)?.name ?? ciNameFromKey(qCi),
    });
  }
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

  const querySource = qCi
    ? '单对象关系查询（每条关系的来源见展开明细）'
    : (qOsFamily || qOsVersion)
      ? 'CMDB osfamily/osversion（cipipe 由 Zabbix / vCenter 解析后写入）'
      : qDbTopology
        ? 'CMDB db_topology（cipipe 派生）'
        : qBrand
          ? 'CMDB brand_name（CMDB 资产属性）'
          : qPowerState
            ? 'CMDB VirtualMachine.power_state（vCenter）'
            : qHost
              ? 'CMDB virtualhost_id（宿主轴）'
              : 'cipipe CMDB 对象 + cipipe 关系图（每条关系的来源见展开明细）';

  return (
    <div className="cmdb-proto" style={{ padding: '18px 22px 60px', maxWidth: 1600, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div style={{ fontSize: 12, color: '#6b7280' }}>
          数据来自 cipipe CMDB 关系图 · 生成时间 {new Date(graph.generatedAt).toLocaleString('zh-CN', { hour12: false })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Checkbox checked={includeDup} disabled={qDup} onChange={e => setIncludeDup(e.target.checked)}>
            含同步残渣（__DUP_*）
          </Checkbox>
          <Button size="small" onClick={() => void load(effectiveDup, true)} title="跳过缓存强制重建（约 8 秒）">
            重新构建
          </Button>
        </div>
      </div>

      {/* 多条件查询：页面自身可独立查询，不再只能从资源统计点进来 */}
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

      {hasQuery && (
        <div className="note" style={{ borderColor: '#93c5fd', background: '#eff6ff' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <b>查询条件</b>
            {qTitle && <span className="badge b">{qTitle}</span>}
            {queryChips.map(c => (
              <span key={`${c.label}:${c.value}`} className="badge">{c.label}：{c.value}</span>
            ))}
            <button className="btn" onClick={resetForm}>清除条件</button>
          </div>
          <div style={{ marginTop: 6, fontSize: 11.5, color: '#4b5563' }}>
            来源：{querySource}　·　命中 {filtered.length} 项 CI
          </div>
        </div>
      )}

      {graph.gaps.length > 0 && (
        <div className="notice">
          {graph.gaps.map((g, i) => <div key={i}>⚠ {g}</div>)}
        </div>
      )}

      <div className="sec-t">
        CI 关系明细
        <span className="badge">{filtered.length} 项命中</span>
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
              <Fragment key={n.key}>
              <tr style={{ background: isOpen ? '#f0f7ff' : undefined }}>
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
              {isOpen && (
                <tr>
                  <td colSpan={9} style={{ padding: 0 }}>
                    <NodeRelations
                      nodeKey={n.key}
                      node={n}
                      outs={edgeIndex.out.get(n.key) ?? []}
                      ins={edgeIndex.inn.get(n.key) ?? []}
                      nodeByKey={nodeByKey}
                      isolated={isolatedSet.has(n.key)}
                      onOpen={key => navigate(`/workbench?tab=relations&ci=${encodeURIComponent(key)}`)}
                    />
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
          {pageRows.length === 0 && (
            <tr><td colSpan={9} style={{ color: '#6b7280' }}>没有匹配的 CI</td></tr>
          )}
        </tbody>
      </table>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, fontSize: 12, flexWrap: 'wrap' }}>
        <span style={{ color: '#6b7280' }}>共 {filtered.length} 项</span>
        <select
          className="search"
          style={{ padding: '4px 8px', minWidth: 110, width: 120 }}
          value={String(pageSize)}
          onChange={e => {
            const v = e.target.value;
            setPageSize(v === 'all' ? 'all' : Number(v));
            setPage(0);
          }}
        >
          <option value="20">20 条/页</option>
          <option value="50">50 条/页</option>
          <option value="80">80 条/页</option>
          <option value="100">100 条/页</option>
          <option value="all">全部</option>
        </select>
        <button className="btn" disabled={currentPage === 0} onClick={() => setPage(Math.max(0, currentPage - 1))}>上一页</button>
        {pageWindow(currentPage + 1, pageCount).map((p, i) => (
          p === '…'
            ? <span key={`e${i}`} style={{ color: '#9ca3af' }}>…</span>
            : (
              <button
                key={p}
                className={p === currentPage + 1 ? 'btn primary' : 'btn'}
                style={{ minWidth: 32, padding: '4px 8px' }}
                onClick={() => setPage(p - 1)}
              >
                {p}
              </button>
            )
        ))}
        <button className="btn" disabled={currentPage >= pageCount - 1} onClick={() => setPage(Math.min(pageCount - 1, currentPage + 1))}>下一页</button>
        <span style={{ color: '#6b7280', marginLeft: 'auto' }}>第 {currentPage + 1} / {pageCount} 页</span>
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

/** 单个 CI 的全量关系展开：上级 + 下级，并标注每条关系的来源 */
function NodeRelations({
  nodeKey, node, outs, ins, nodeByKey, isolated, onOpen,
}: {
  nodeKey: string;
  node?: RelNode;
  outs: RelEdge[];
  ins: RelEdge[];
  nodeByKey: Map<string, RelNode>;
  isolated: boolean;
  onOpen: (key: string) => void;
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
  /** 关系两端都做成可点击链接：点击后转为查询该对象的 CI 关系明细 */
  const link = (k: string) => {
    const n = nodeByKey.get(k);
    if (!n) return <span>{k}</span>;
    return (
      <a
        href={`/workbench?tab=relations&ci=${encodeURIComponent(k)}`}
        style={{ color: '#2563eb', cursor: 'pointer', textDecoration: 'none' }}
        onClick={ev => { ev.preventDefault(); onOpen(k); }}
        title="查看该对象的 CI 关系明细"
      >
        {n.name}
      </a>
    );
  };

  return (
    <div style={{ marginTop: 0, padding: '14px 16px', background: '#fafbfc', borderRadius: 9, border: '1px solid #e5e7eb' }}>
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
                  → {link(e.to)} <span style={{ color: '#9ca3af' }}>（{e.relation}）</span>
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
                  ← {link(e.from)} <span style={{ color: '#9ca3af' }}>（{e.relation}）</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
