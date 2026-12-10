/**
 * WorkbenchStatsPage — 资源工作台 · 资源统计总览
 *
 * 数据源：GET /dc/resource-stats（cipipe CMDB + Zabbix 监控侧，只读）
 *
 * 设计原则（2026-12-07 用户要求）：
 *   1. 按资源类型拆开统计，不合并成一个模糊「资源总数」；
 *   2. 物理机 / 虚拟机再分「在用 / 关机 / 未知」；虚拟机用 CMDB power_state，
 *      物理机优先用 Zabbix 接口可用性，未匹配时回退 CMDB 生命周期；
 *   3. 操作系统按大类（Windows / Linux / Unix）→ 发行版 → 版本逐层下钻；
 *   4. 内核版本来自 Zabbix system.uname，按 major.minor 归并；
 *   5. 数据缺口显式列出（覆盖率、未采集项），不让 0 看起来像真实值。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert, Button, Card, Col, Empty, Progress, Row, Spin, Statistic, Tabs, Tag,
} from 'antd';
import {
  Activity, BarChart3, Boxes, Cpu, Database, GitBranch, HardDrive, Layers, Network, RefreshCw,
  Server, ShieldCheck, Waves, Waypoints,
} from 'lucide-react';
import api from '../../lib/api';
import { useDataScope } from '../../shared/contexts/DataScopeContext';
import CiRelationsPage from './CiRelationsPage';

const CmdbTopology = lazy(() => import('../dc/pages/CmdbTopology'));

interface CountItem {
  name: string;
  count: number;
  /** 原始 CMDB 类名（types 分布用，点击可跳到 CI 明细按类筛选） */
  class?: string;
}

/** /dc/ci-relations?summary=1 的统计（用于「CI 关系总览」6 张卡） */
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

interface RelSummary {
  generatedAt: string;
  stats: RelStats;
  gaps: string[];
}

interface ResourceStats {
  generatedAt: string;
  scope?: { mode: 'all' | 'org'; orgId?: string };
  source: { itop: boolean; zabbix: boolean; cached: boolean };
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
  types: CountItem[];
  power: {
    servers: { inUse: number; off: number; unknown: number; basis: 'zabbix' | 'lifecycle'; monitored: number };
    virtualMachines: { running: number; stopped: number; suspended: number; unknown: number };
  };
  serverLifecycle: CountItem[];
  os: {
    classes: CountItem[];
    families: CountItem[];
    versions: CountItem[];
    kernels: CountItem[];
    windowsBuilds: CountItem[];
    kernelReleases: CountItem[];
    coverage: {
      serversWithOs: number; serversTotal: number;
      vmsWithOs: number; vmsTotal: number;
      hostsWithKernel: number; zabbixHosts: number;
    };
  };
  network: { byType: CountItem[]; byVendor: CountItem[]; links: number; vlans: number; ipInterfaces: number };
  storage: { systems: number; volumes: number; topSystems: CountItem[]; systemsWithoutVolumes: number; volumeMounts: number };
  virtualization: { hypervisors: number; topHosts: CountItem[]; vmsWithoutHost: number };
  database: { instances: number; clusters: number; byTopology: CountItem[]; topClusters: CountItem[] };
  gaps: string[];
}

interface PlatformStat {
  platform: string;
  vms: number;
  hypervisors: number;
  virtual_switches: number;
  virtual_portgroups: number;
  hosted_on: number;
  runs_on: number;
  member_of: number;
  vms_without_host: number;
  hypervisors_without_physical: number;
  power: { running: number; stopped: number; suspended: number; unknown: number };
}

interface PlatformStats {
  ok: boolean;
  platforms: PlatformStat[];
  totals: {
    platforms: number;
    vms: number;
    hypervisors: number;
    hosted_on: number;
    runs_on: number;
    member_of: number;
  };
}

/** 横向占比条：名称 + 数值 + 进度条（max 归一）。onItemClick 用于下钻 CI 明细。 */
function BarList({
  items, max, empty = '暂无数据', color = '#3b82f6', unit = '', onItemClick,
}: {
  items: CountItem[];
  max?: number;
  empty?: string;
  color?: string;
  unit?: string;
  onItemClick?: (item: CountItem) => void;
}) {
  if (!items.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />;
  const top = max ?? Math.max(...items.map(i => i.count), 1);
  return (
    <div className="space-y-2.5">
      {items.map(item => (
        <div
          key={item.name}
          onClick={onItemClick ? () => onItemClick(item) : undefined}
          className={onItemClick
            ? 'group cursor-pointer rounded-md -mx-1 px-1 py-0.5 transition-colors hover:bg-blue-50/70 dark:hover:bg-blue-500/10'
            : undefined}
          title={onItemClick ? '查看该统计条目的 CI 关系明细' : undefined}
        >
          <div className="flex items-center justify-between text-sm mb-1">
            <span className="truncate pr-2 text-text-primary group-hover:text-blue-600 dark:group-hover:text-blue-400" title={item.name}>{item.name}</span>
            <span className="font-medium text-text-secondary tabular-nums shrink-0">{item.count}{unit}</span>
          </div>
          <Progress
            percent={Math.round((item.count / top) * 100)}
            showInfo={false}
            strokeColor={color}
            trailColor="rgba(148,163,184,0.18)"
            size="small"
          />
        </div>
      ))}
    </div>
  );
}

/** 状态分块：在用 / 关机 / 未知。onPartClick 用于下钻 CI 明细。 */
function StateSegments({
  parts, onPartClick,
}: {
  parts: Array<{ label: string; value: number; color: string }>;
  onPartClick?: (part: { label: string; value: number; color: string }) => void;
}) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-200/60 dark:bg-slate-700/60">
        {parts.map(p => (
          <div
            key={p.label}
            style={{
              width: total ? `${(p.value / total) * 100}%` : '0%',
              background: p.color,
              cursor: onPartClick ? 'pointer' : undefined,
            }}
            onClick={onPartClick ? () => onPartClick(p) : undefined}
            title={onPartClick ? `查看「${p.label}」的 CI 明细` : `${p.label} ${p.value}`}
          />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {parts.map(p => (
          <div
            key={p.label}
            className={`flex items-center gap-1.5 text-sm ${onPartClick ? 'cursor-pointer rounded px-1 -mx-1 hover:bg-blue-50/70 dark:hover:bg-blue-500/10' : ''}`}
            onClick={onPartClick ? () => onPartClick(p) : undefined}
            title={onPartClick ? '查看该状态的 CI 关系明细' : undefined}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
            <span className="text-text-secondary">{p.label}</span>
            <span className="font-semibold text-text-primary tabular-nums">{p.value}</span>
          </div>
        ))}
        <span className="ml-auto text-xs text-text-tertiary">合计 {total}</span>
      </div>
    </div>
  );
}

function SourceTag({ stats }: { stats: ResourceStats }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Tag color="blue">CMDB · cipipe</Tag>
      <Tag color={stats.source.zabbix ? 'green' : 'default'}>
        监控 · Zabbix {stats.source.zabbix ? '已采集（经 cipipe）' : '未采集'}
      </Tag>
      {stats.source.cached && <Tag>缓存</Tag>}
      <span className="text-text-tertiary">
        生成于 {new Date(stats.generatedAt).toLocaleString('zh-CN', { hour12: false })}
      </span>
    </div>
  );
}

type WorkbenchTab = 'stats' | 'relations' | 'topology';

/** `CentOS 7` / `Windows server 2012` / `Linux（版本未采集）` → family + version */
function splitOsVersion(name: string, families: string[]): { family?: string; version?: string } {
  const missing = '（版本未采集）';
  if (name.endsWith(missing)) {
    return { family: name.slice(0, -missing.length) };
  }
  const fam = [...families]
    .sort((a, b) => b.length - a.length)
    .find(f => name === f || name.startsWith(f + ' '));
  if (!fam) return {};
  const version = name.slice(fam.length).trim();
  return { family: fam, version: version || undefined };
}

/** 数据库形态中文标签 → CMDB/cipipe 原始值（CI 图里存的是原始值） */
const DB_TOPO_VALUE: Record<string, string> = {
  'RAC 成员': 'rac-member',
  '独立实例': 'standalone',
  '本地单点': 'local-only',
  '未归类': 'unknown',
};

/** 关系图里实际有的类（点击类型分布时只对这些生效，避免跳到空结果） */
const GRAPH_CLASSES = new Set([
  'Server', 'Hypervisor', 'VirtualMachine', 'DBServer', 'DBCluster',
  'NetworkDevice', 'StorageSystem', 'Rack', 'Location', 'PDU', 'UPS',
  'LogicalVolume', 'AppService',
]);

export default function WorkbenchStatsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { orgId: scopeOrg } = useDataScope();
  const orgParam = scopeOrg ?? '';
  const rawTab = searchParams.get('tab');
  const tab: WorkbenchTab = rawTab === 'relations'
    ? 'relations'
    : rawTab === 'topology'
      ? 'topology'
      : 'stats';

  const [stats, setStats] = useState<ResourceStats | null>(null);
  const [relSummary, setRelSummary] = useState<RelSummary | null>(null);
  const [platformStats, setPlatformStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showGaps, setShowGaps] = useState(true);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    const scope = orgParam ? { org: orgParam } : {};
    try {
      const [statsRes, relRes, platRes] = await Promise.all([
        api.get('/dc/resource-stats', { params: { ...(refresh ? { refresh: 1 } : {}), ...scope } }),
        api.get('/dc/ci-relations', { params: { summary: 1, ...(refresh ? { refresh: 1 } : {}), ...scope } }),
        api.get('/cipipe/platform-stats', { params: scope }).catch(() => null),
      ]);
      const data = (statsRes as unknown as { data?: ResourceStats }).data ?? (statsRes as unknown as ResourceStats);
      setStats(data ?? null);
      const rel = (relRes as unknown as { data?: RelSummary }).data ?? (relRes as unknown as RelSummary);
      setRelSummary(rel ?? null);
      const plat = platRes
        ? ((platRes as unknown as { data?: PlatformStats }).data ?? (platRes as unknown as PlatformStats))
        : null;
      setPlatformStats(plat ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载资源统计失败');
    } finally {
      setLoading(false);
    }
  }, [orgParam]);

  useEffect(() => {
    if (tab === 'stats') void load(false);
  }, [tab, load]);

  // 切租户时先清掉旧视图，避免短暂显示上一个租户的数字
  useEffect(() => {
    setStats(null);
    setRelSummary(null);
    setPlatformStats(null);
  }, [orgParam]);

  const changeTab = useCallback((v: string) => {
    const q = new URLSearchParams({ tab: v === 'relations' ? 'relations' : v === 'topology' ? 'topology' : 'stats' });
    if (orgParam) q.set('org', orgParam);
    navigate(`/workbench?${q.toString()}`);
  }, [navigate, orgParam]);

  /** 从统计条目下钻到「CI 关系明细」，带上过滤条件（URL 可收藏/分享） */
  const openRelations = useCallback((params: Record<string, string | number | undefined>, title?: string) => {
    const q = new URLSearchParams({ tab: 'relations' });
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') q.set(k, String(v));
    }
    if (title) q.set('title', title);
    if (orgParam) q.set('org', orgParam);
    navigate(`/workbench?${q.toString()}`);
  }, [navigate, orgParam]);

  const vmParts = useMemo(() => {
    const p = stats?.power.virtualMachines;
    if (!p) return [];
    return [
      { label: '运行中', value: p.running, color: '#22c55e' },
      { label: '已关机', value: p.stopped, color: '#f59e0b' },
      { label: '挂起', value: p.suspended, color: '#a855f7' },
      { label: '未知', value: p.unknown, color: '#94a3b8' },
    ];
  }, [stats]);

  const serverParts = useMemo(() => {
    const p = stats?.power.servers;
    if (!p) return [];
    return [
      { label: '在用', value: p.inUse, color: '#22c55e' },
      { label: '关机/离线', value: p.off, color: '#f59e0b' },
      { label: '未知', value: p.unknown, color: '#94a3b8' },
    ];
  }, [stats]);

  const relStats = relSummary?.stats;
  const relQuality = relStats && (relStats.idJoin + relStats.nameFallback) > 0
    ? Math.round((relStats.idJoin / (relStats.idJoin + relStats.nameFallback)) * 100)
    : null;
  const recursiveSources = relStats?.byAxis?.children ?? 0;
  const osFamilies = stats?.os.families.map(f => f.name).filter(n => n !== '未采集') ?? [];
  return (
    <div className="p-4 md:p-6 max-w-[1800px] mx-auto">
      {/* 页头 */}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between mb-5">
        <div>
          <h1 className="text-xl font-semibold text-text-primary flex items-center gap-2">
            <Layers size={20} className="text-blue-500" /> 资源工作台
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Tag color={orgParam ? 'blue' : undefined}>
              数据域：{orgParam ? `组织 #${orgParam}` : 'ALL（管理视角）'}
            </Tag>
            <span className="text-xs text-text-tertiary">切换数据域请用侧栏顶部选择器</span>
          </div>
          <p className="text-sm text-text-secondary mt-1">
            资源类型、运行状态、操作系统与内核、网络与存储的全局统计
          </p>
          {stats && <div className="mt-2"><SourceTag stats={stats} /></div>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {tab !== 'topology' && (
            <Button
              icon={<RefreshCw size={14} className={loading ? 'animate-spin' : ''} />}
              onClick={() => void load(true)}
              loading={loading}
            >
              刷新
            </Button>
          )}
        </div>
      </div>

      <Tabs
        activeKey={tab}
        onChange={changeTab}
        className="dc-tabs"
        items={[
          { key: 'stats', label: <span><BarChart3 size={14} className="inline mr-1" />资源统计</span> },
          { key: 'relations', label: <span><GitBranch size={14} className="inline mr-1" />CI 关系明细</span> },
          { key: 'topology', label: <span><Waypoints size={14} className="inline mr-1" />CMDB 看板</span> },
        ]}
      />

      {tab === 'relations' && <CiRelationsPage />}

      {tab === 'topology' && (
        <Suspense fallback={<div className="py-16 text-center text-sm text-text-tertiary">正在加载 CMDB 看板…</div>}>
          <CmdbTopology embedded />
        </Suspense>
      )}

      {tab === 'stats' && (
        <>
          {error && (
            <Alert
              className="mb-4"
              type="error"
              showIcon
              message="资源统计加载失败"
              description={error}
              action={<Button size="small" onClick={() => void load(true)}>重试</Button>}
            />
          )}

          {loading && !stats && (
            <div className="flex flex-col items-center justify-center py-24 gap-3">
              <Spin size="large" />
              <span className="text-sm text-text-tertiary">正在汇总 CMDB 与监控数据…</span>
            </div>
          )}

          {stats && (
            <>
              {showGaps && stats.gaps.length > 0 && (
                <Alert
                  className="mb-4"
                  type="warning"
                  showIcon
                  message={`数据缺口 ${stats.gaps.length} 项（统计口径已如实标注）`}
                  description={
                    <ul className="list-disc pl-5 space-y-1 text-sm">
                      {stats.gaps.map(g => <li key={g}>{g}</li>)}
                    </ul>
                  }
                  closable
                  onClose={() => setShowGaps(false)}
                />
              )}

              {/* CI 关系总览（2026-12-07：从「CI 关系明细」移回资源统计） */}
              <div className="flex items-center gap-2 mb-2 mt-1">
                <GitBranch size={15} className="text-blue-500" />
                <span className="text-sm font-medium text-text-primary">CI 关系总览</span>
                <span className="text-xs text-text-tertiary">点击任意指标可下钻到 CI 关系明细</span>
              </div>
              <Row gutter={[12, 12]} className="mb-4">
                {[
                  {
                    key: 'total', label: '真实 CI 总数', value: relStats?.total,
                    sub: relStats ? `CMDB 原始 ${relStats.totalRaw} 条${relStats.osNodes ? ` · OS 层另计 ${relStats.osNodes}` : ''}` : '加载中…',
                    color: '', onClick: () => openRelations({}, '全部 CI'),
                  },
                  {
                    key: 'dup', label: '同步残渣', value: relStats?.dupCount,
                    sub: relStats ? `${Math.round((relStats.dupCount / Math.max(1, relStats.totalRaw)) * 100)}% 为 __DUP_* 重复对象` : '加载中…',
                    color: relStats && relStats.dupCount > 0 ? 'text-amber-600' : '',
                    onClick: () => openRelations({ dup: 1 }, '同步残渣'),
                  },
                  {
                    key: 'isolated', label: '孤立对象', value: relStats?.isolated,
                    sub: '无任何上下级关系',
                    color: relStats && relStats.isolated > 0 ? 'text-red-600' : 'text-emerald-600',
                    onClick: () => openRelations({ isolated: 1 }, '孤立对象'),
                  },
                  {
                    key: 'children', label: '有下级可递归', value: recursiveSources,
                    sub: relStats && relStats.total ? `占 ${Math.round((recursiveSources / relStats.total) * 1000) / 10}%` : '加载中…',
                    color: '', onClick: () => openRelations({ hasChildren: 1 }, '有下级可递归'),
                  },
                  {
                    key: 'quality', label: '关联质量',
                    value: relQuality === null ? null : `${relQuality}%`,
                    sub: relStats ? `数字外键 ${relStats.idJoin} 条${relStats.nameFallback ? ` · 降级 ${relStats.nameFallback}` : ''}` : '加载中…',
                    color: relStats && relStats.nameFallback > 0 ? 'text-amber-600' : 'text-emerald-600',
                    onClick: () => openRelations({}, '关联质量'),
                  },
                  {
                    key: 'multi', label: '多源观测机器', value: relStats?.multiSourceHosts,
                    sub: '被多台交换机同时观测，接入点不唯一',
                    color: relStats && relStats.multiSourceHosts > 0 ? 'text-amber-600' : '',
                    onClick: () => openRelations({ multiSource: 1 }, '多源观测机器'),
                  },
                ].map(c => (
                  <Col key={c.key} xs={12} sm={8} lg={4}>
                    <Card size="small" hoverable onClick={c.onClick} className="cursor-pointer h-full">
                      <div className="text-xs text-text-secondary">{c.label}</div>
                      <div className={`text-2xl font-semibold mt-1 tabular-nums ${c.color || 'text-text-primary'}`}>
                        {c.value === null || c.value === undefined ? '—' : c.value}
                      </div>
                      <div className="text-[11px] text-text-tertiary mt-1 leading-snug">{c.sub}</div>
                    </Card>
                  </Col>
                ))}
              </Row>

              {/* CMDB 对象类型分布（2026-12-12：移到 CI 关系总览下方） */}
              <Row gutter={[12, 12]} className="mb-4">
                <Col span={24}>
                  <Card size="small" title={<span className="flex items-center gap-2"><Boxes size={15} /> CMDB 对象类型分布</span>}>
                    <Row gutter={[8, 8]}>
                      {stats.types.map(item => {
                        const clickable = Boolean(item.class && GRAPH_CLASSES.has(item.class));
                        return (
                          <Col key={item.name} xs={12} sm={8} md={6} lg={4} xl={3}>
                            <div
                              className={`rounded-lg border border-slate-200/70 dark:border-slate-700/70 px-3 py-2 ${clickable ? 'cursor-pointer transition-colors hover:border-blue-400 hover:bg-blue-50/50 dark:hover:bg-blue-500/10' : ''}`}
                              onClick={clickable ? () => openRelations({ class: item.class }, `类型：${item.name}`) : undefined}
                              title={clickable ? '查看该类型的 CI 关系明细' : undefined}
                            >
                              <div className="text-xs text-text-tertiary truncate" title={item.name}>{item.name}</div>
                              <div className="text-lg font-semibold text-text-primary tabular-nums">{item.count}</div>
                            </div>
                          </Col>
                        );
                      })}
                    </Row>
                  </Card>
                </Col>
              </Row>

              {platformStats?.platforms?.length ? (
                <Row gutter={[12, 12]} className="mb-4">
                  <Col span={24}>
                    <Card
                      size="small"
                      title={<span className="flex items-center gap-2"><Layers size={15} /> 虚拟化平台</span>}
                      extra={<span className="text-xs text-text-tertiary">按 CI 的 virtual_platform 分组</span>}
                    >
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-xs text-text-tertiary">
                              <th className="text-left font-medium py-1.5 pr-3">平台</th>
                              <th className="text-right font-medium py-1.5 px-2">VM</th>
                              <th className="text-right font-medium py-1.5 px-2">宿主</th>
                              <th className="text-right font-medium py-1.5 px-2">虚拟网络</th>
                              <th className="text-right font-medium py-1.5 px-2">hosted_on</th>
                              <th className="text-right font-medium py-1.5 px-2">runs_on</th>
                              <th className="text-right font-medium py-1.5 px-2">无宿主 VM</th>
                              <th className="text-right font-medium py-1.5 px-2">宿主无物理</th>
                              <th className="text-right font-medium py-1.5 pl-2">运行 / 关机</th>
                            </tr>
                          </thead>
                          <tbody>
                            {platformStats.platforms.map(p => (
                              <tr key={p.platform} className="border-t border-slate-200/60 dark:border-slate-700/60">
                                <td className="py-1.5 pr-3">
                                  <Tag color={p.platform === 'vmware' ? 'blue' : p.platform === 'zstack' ? 'green' : 'default'}>
                                    {p.platform}
                                  </Tag>
                                </td>
                                <td className="text-right tabular-nums py-1.5 px-2">{p.vms}</td>
                                <td className="text-right tabular-nums py-1.5 px-2">{p.hypervisors}</td>
                                <td className="text-right tabular-nums py-1.5 px-2">{p.virtual_switches} / {p.virtual_portgroups}</td>
                                <td className="text-right tabular-nums py-1.5 px-2">{p.hosted_on}</td>
                                <td className="text-right tabular-nums py-1.5 px-2">{p.runs_on}</td>
                                <td className={`text-right tabular-nums py-1.5 px-2 ${p.vms_without_host > 0 ? 'text-red-600' : ''}`}>{p.vms_without_host}</td>
                                <td className={`text-right tabular-nums py-1.5 px-2 ${p.hypervisors_without_physical > 0 ? 'text-amber-600' : ''}`}>{p.hypervisors_without_physical}</td>
                                <td className="text-right tabular-nums py-1.5 pl-2">{p.power.running} / {p.power.stopped}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="text-[11px] text-text-tertiary mt-2">
                        unknown = 尚未打 virtual_platform 标签的 CI；平台统计按 CI 的 virtual_platform 属性分组。
                      </div>
                    </Card>
                  </Col>
                </Row>
              ) : null}

              {/* 关键资源数量（点击按 CMDB 类下钻） */}
              <Row gutter={[12, 12]} className="mb-4">
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({}, '全部 CI')}><Statistic title="CMDB 对象" value={stats.totals.ci} prefix={<Boxes size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'Server' }, '物理服务器')}><Statistic title="物理服务器" value={stats.totals.servers} prefix={<Server size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'VirtualMachine' }, '虚拟机')}><Statistic title="虚拟机" value={stats.totals.virtualMachines} prefix={<Cpu size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'DBServer' }, '数据库实例')}><Statistic title="数据库实例" value={stats.totals.databases} prefix={<Database size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'NetworkDevice' }, '网络设备')}><Statistic title="网络设备" value={stats.totals.networkDevices} prefix={<Network size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'LogicalVolume' }, '存储卷 / LUN')}><Statistic title="存储卷 / LUN" value={stats.totals.volumes} prefix={<HardDrive size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'StorageSystem' }, '存储系统')}><Statistic title="存储系统" value={stats.totals.storageSystems} prefix={<Waves size={14} />} /></Card>
                </Col>
                <Col xs={12} sm={8} lg={6} xl={3}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'Hypervisor' }, '虚拟化宿主')}><Statistic title="虚拟化宿主" value={stats.totals.hypervisors} prefix={<Layers size={14} />} /></Card>
                </Col>
              </Row>

              {/* 第二行：OS / 内核 / 链路的快速数字 */}
              <Row gutter={[12, 12]} className="mb-4">
                <Col xs={12} md={6}>
                  <Card size="small">
                    <Statistic title="操作系统大类" value={stats.os.classes.filter(c => c.name !== '未采集').length} suffix="类" prefix={<ShieldCheck size={14} />} />
                    <div className="text-xs text-text-tertiary mt-1">发行版 {stats.totals.osFamilies} 种 · 版本 {stats.totals.osVersions} 种</div>
                  </Card>
                </Col>
                <Col xs={12} md={6}>
                  <Card size="small">
                    <Statistic title="内核版本" value={stats.totals.kernelVersions} suffix="种" prefix={<Cpu size={14} />} />
                    <div className="text-xs text-text-tertiary mt-1">已采集 {stats.os.coverage.hostsWithKernel} 台主机</div>
                  </Card>
                </Col>
                <Col xs={12} md={6}>
                  <Card size="small">
                    <Statistic title="网络链路" value={stats.totals.networkLinks} prefix={<Network size={14} />} />
                    <div className="text-xs text-text-tertiary mt-1">VLAN {stats.network.vlans} · IP 接口 {stats.network.ipInterfaces}</div>
                  </Card>
                </Col>
                <Col xs={12} md={6}>
                  <Card size="small" hoverable className="cursor-pointer" onClick={() => openRelations({ class: 'DBCluster' }, '数据库集群')}>
                    <Statistic title="数据库集群" value={stats.totals.dbClusters} prefix={<Database size={14} />} />
                    <div className="text-xs text-text-tertiary mt-1">实例 {stats.totals.databases} 个</div>
                  </Card>
                </Col>
              </Row>

              <Row gutter={[12, 12]}>
                {/* 运行状态 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><Activity size={15} /> 运行状态细分</span>}
                    extra={
                      <span className="text-xs text-text-tertiary">
                        物理机判定：{stats.power.servers.basis === 'zabbix' ? 'Zabbix 可用性' : 'CMDB 生命周期'}
                      </span>
                    }
                  >
                    <div className="space-y-6">
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium">物理服务器</span>
                          <span className="text-xs text-text-tertiary">
                            匹配监控 {stats.power.servers.monitored}/{stats.totals.servers}
                          </span>
                        </div>
                        <StateSegments parts={serverParts} />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium">虚拟机（CMDB power_state）</span>
                          <span className="text-xs text-text-tertiary">业务口径：运行 / 关机 / 挂起</span>
                        </div>
                        <StateSegments
                          parts={vmParts}
                          onPartClick={p => {
                            const map: Record<string, string> = {
                              '运行中': 'running', '已关机': 'stopped',
                              '挂起': 'suspended', '未知': 'unknown',
                            };
                            openRelations({ class: 'VirtualMachine', powerState: map[p.label] }, `虚拟机状态：${p.label}`);
                          }}
                        />
                      </div>
                      <div>
                        <div className="text-sm font-medium mb-2">物理机生命周期（CMDB status）</div>
                        <div className="flex flex-wrap gap-2">
                          {stats.serverLifecycle.map(item => {
                            const m = item.name.match(/（([^）]+)）/);
                            const status = m ? m[1] : '未设置';
                            return (
                              <Tag
                                key={item.name}
                                className="!m-0 cursor-pointer hover:opacity-80"
                                onClick={() => openRelations({ class: 'Server', status }, `物理机状态：${item.name}`)}
                              >
                                {item.name} <b className="ml-1">{item.count}</b>
                              </Tag>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </Card>
                </Col>

                {/* 操作系统大类 + 发行版 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><ShieldCheck size={15} /> 操作系统统计</span>}
                    extra={
                      <span className="text-xs text-text-tertiary">
                        物理机 {stats.os.coverage.serversWithOs}/{stats.os.coverage.serversTotal} · 虚拟机 {stats.os.coverage.vmsWithOs}/{stats.os.coverage.vmsTotal}
                      </span>
                    }
                  >
                    <Row gutter={16}>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">大类</div>
                        <BarList items={stats.os.classes} max={stats.os.classes[0]?.count} color="#6366f1" />
                        <div className="text-sm font-medium mt-5 mb-2">发行版 / OSFamily</div>
                        <BarList
                          items={stats.os.families.filter(f => f.name !== '未采集')}
                          max={stats.os.families[0]?.count}
                          color="#0ea5e9"
                          empty="无已采集 OS"
                          onItemClick={item => openRelations({ osFamily: item.name }, `OS 发行版：${item.name}`)}
                        />
                      </Col>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">具体版本（Top 12）</div>
                        <BarList
                          items={stats.os.versions.slice(0, 12)}
                          max={stats.os.versions[0]?.count}
                          color="#22c55e"
                          empty="无版本数据"
                          onItemClick={item => {
                            const { family, version } = splitOsVersion(item.name, osFamilies);
                            openRelations({ osFamily: family, osVersion: version }, `OS 版本：${item.name}`);
                          }}
                        />
                      </Col>
                    </Row>
                  </Card>
                </Col>

                {/* 内核 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><Cpu size={15} /> 内核版本统计</span>}
                    extra={<span className="text-xs text-text-tertiary">Zabbix 系统标识 · {stats.os.coverage.hostsWithKernel}/{stats.os.coverage.zabbixHosts} 台</span>}
                  >
                    {(stats.os.kernels.length > 0 || stats.os.windowsBuilds.length > 0) ? (
                      <>
                        <Row gutter={16}>
                          <Col span={12}>
                            <div className="text-sm font-medium mb-2">Linux 内核主版本（major.minor）</div>
                            <BarList items={stats.os.kernels} max={stats.os.kernels[0]?.count} color="#f97316" empty="无 Linux 内核数据" />
                          </Col>
                          <Col span={12}>
                            <div className="text-sm font-medium mb-2">完整 release（Top 10）</div>
                            <BarList items={stats.os.kernelReleases} max={stats.os.kernelReleases[0]?.count} color="#eab308" />
                          </Col>
                        </Row>
                        {stats.os.windowsBuilds.length > 0 && (
                          <div className="mt-4">
                            <div className="text-sm font-medium mb-2">Windows 构建号（NT 版本）</div>
                            <div className="flex flex-wrap gap-2">
                              {stats.os.windowsBuilds.map(item => (
                                <Tag key={item.name} color="blue" className="!m-0">
                                  {item.name} <b className="ml-1">{item.count}</b>
                                </Tag>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未采集到内核信息（Zabbix 未连接或无 system.uname 数据）" />
                    )}
                  </Card>
                </Col>

                {/* 网络 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><Network size={15} /> 网络设备与链路</span>}
                    extra={<span className="text-xs text-text-tertiary">链路 {stats.network.links} · VLAN {stats.network.vlans} · IP 接口 {stats.network.ipInterfaces}</span>}
                  >
                    <Row gutter={16}>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">设备类型</div>
                        <BarList items={stats.network.byType} color="#14b8a6" />
                      </Col>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">厂商</div>
                        <BarList
                          items={stats.network.byVendor}
                          color="#06b6d4"
                          empty="未采集厂商"
                          onItemClick={item => {
                            if (item.name !== '未采集') {
                              openRelations({ class: 'NetworkDevice', brand: item.name }, `网络厂商：${item.name}`);
                            }
                          }}
                        />
                      </Col>
                    </Row>
                  </Card>
                </Col>

                {/* 存储 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><HardDrive size={15} /> 存储系统与卷</span>}
                    extra={<span className="text-xs text-text-tertiary">存储系统 {stats.storage.systems} · 卷 {stats.storage.volumes} · 挂载关系 {stats.storage.volumeMounts}</span>}
                  >
                    <div className="text-sm font-medium mb-2">卷最多的存储系统（Top 10）</div>
                    <BarList
                      items={stats.storage.topSystems}
                      color="#8b5cf6"
                      empty="暂无卷数据"
                      onItemClick={item => openRelations({ class: 'StorageSystem', keyword: item.name }, `存储系统：${item.name}`)}
                    />
                    {stats.storage.systemsWithoutVolumes > 0 && (
                      <div className="mt-3 text-xs text-amber-600 dark:text-amber-400">
                        另有 {stats.storage.systemsWithoutVolumes} 个存储系统未关联任何卷（采集/建模缺口）
                      </div>
                    )}
                  </Card>
                </Col>

                {/* 虚拟化 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><Layers size={15} /> 虚拟化宿主</span>}
                    extra={<span className="text-xs text-text-tertiary">宿主 {stats.virtualization.hypervisors} · 无宿主 VM {stats.virtualization.vmsWithoutHost}</span>}
                  >
                    <div className="text-sm font-medium mb-2">承载虚拟机最多的宿主（Top 10）</div>
                    <BarList
                      items={stats.virtualization.topHosts}
                      color="#ec4899"
                      empty="暂无宿主归属数据"
                      onItemClick={item => openRelations({ host: item.name }, `虚拟化宿主：${item.name}`)}
                    />
                  </Card>
                </Col>

                {/* 数据库 */}
                <Col xs={24} xl={12}>
                  <Card
                    size="small"
                    title={<span className="flex items-center gap-2"><Database size={15} /> 数据库形态</span>}
                    extra={<span className="text-xs text-text-tertiary">实例 {stats.database.instances} · 集群 {stats.database.clusters}</span>}
                  >
                    <Row gutter={16}>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">拓扑形态</div>
                        <BarList
                          items={stats.database.byTopology}
                          color="#3b82f6"
                          onItemClick={item => openRelations({ dbTopology: DB_TOPO_VALUE[item.name] ?? item.name }, `数据库形态：${item.name}`)}
                        />
                      </Col>
                      <Col span={12}>
                        <div className="text-sm font-medium mb-2">实例最多的集群（Top 10）</div>
                        <BarList items={stats.database.topClusters} color="#2563eb" empty="无集群数据" />
                      </Col>
                    </Row>
                  </Card>
                </Col>
              </Row>
            </>
          )}
        </>
      )}
    </div>
  );
}
