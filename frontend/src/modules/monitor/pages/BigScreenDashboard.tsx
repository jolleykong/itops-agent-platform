/**
 * 性能指标仪表盘（简化版，2026-12-09）
 *
 * 去掉大屏粒子/深色视觉，改为与「资源工作台」一致的白底卡片布局；
 * 数据仍来自 useBigScreenData（/dashboard/full、/tasks 等）。
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Col, Empty, List, Progress, Row, Statistic, Tag } from 'antd';
import { Activity, Bell, Bot, Play, RefreshCw, Server } from 'lucide-react';
import api from '../../../lib/api';
import { useBigScreenData } from './big-screen/useBigScreenData';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);

interface GraphNodeLite { id?: number; key: string; class: string; name: string }
interface GraphEdgeLite { from: string; to: string; axis: string; relation: string }
interface GraphLite { nodes: GraphNodeLite[]; edges: GraphEdgeLite[] }

const SEV_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
const SEV_COLOR: Record<string, string> = {
  critical: '#cf1322', high: '#d46b08', medium: '#d48806', low: '#1677ff', info: '#8c8c8c',
};
const HEALTH_COLOR = '#bfbfbf';

export default function BigScreenDashboard() {
  const [tab, setTab] = useState<'ops' | 'exec'>('ops');
  const data = useBigScreenData();
  const s = data.stats;
  const alerts = data.alerts ?? [];
  const tasks = data.tasks ?? [];
  const metrics = data.aggregatedMetrics;

  // 健康度方格墙（2026-12-11）：同一份 CMDB 关系图 + 已贴 CI 的活动告警。
  const { data: graph } = useQuery({
    queryKey: ['big-screen-health-graph'],
    queryFn: async () => {
      const { data: raw } = await api.get('/dc/ci-relations');
      return ((raw as { data?: GraphLite }).data ?? raw) as GraphLite;
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const { data: activeAlerts } = useQuery({
    queryKey: ['big-screen-active-alerts'],
    queryFn: async () => {
      const { data: raw } = await api.get('/alerts', { params: { status: 'new', limit: 500 } });
      return (Array.isArray(raw) ? raw : (raw as { data?: unknown[] }).data ?? []) as Array<{
        ci_id?: string | null; severity?: string; title?: string;
      }>;
    },
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  const health = useMemo(() => {
    if (!graph?.nodes?.length) return null;
    const byKey = new Map(graph.nodes.map(n => [n.key, n]));
    const rackOf = new Map<string, string>();
    const roomOfRack = new Map<string, string>();
    const vmToHv = new Map<string, string>();
    const hvToServer = new Map<string, string>();
    for (const e of graph.edges || []) {
      if (e.axis === 'rack') {
        if (e.relation === '所在机柜') rackOf.set(e.from, e.to);
        else if (e.relation === '所在机房') roomOfRack.set(e.to, e.from);
      } else if (e.axis === 'host') {
        if (e.relation === '虚拟化宿主') vmToHv.set(e.from, e.to);
        else if (e.relation === '物理服务器') hvToServer.set(e.from, e.to);
      }
    }
    // 虚拟机不占机柜：沿 宿主 → 物理机 找到它实际所在的机柜。
    const rackKeyFor = (n: GraphNodeLite): string | undefined => {
      const direct = rackOf.get(n.key);
      if (direct) return direct;
      if (n.class === 'VirtualMachine') {
        const hv = vmToHv.get(n.key);
        if (hv) {
          const hvRack = rackOf.get(hv);
          if (hvRack) return hvRack;
          const srv = hvToServer.get(hv);
          if (srv) return rackOf.get(srv);
        }
      }
      if (n.class === 'Hypervisor') {
        const srv = hvToServer.get(n.key);
        if (srv) return rackOf.get(srv);
      }
      return undefined;
    };
    const alertByCi = new Map<number, string>();
    for (const a of activeAlerts || []) {
      const id = a.ci_id ? Number(a.ci_id) : NaN;
      const sev = String(a.severity || 'info');
      if (!Number.isFinite(id)) continue;
      const cur = alertByCi.get(id);
      if (!cur || (SEV_RANK[sev] ?? 0) > (SEV_RANK[cur] ?? 0)) alertByCi.set(id, sev);
    }
    const devices = graph.nodes.filter(n =>
      (n.class === 'Server' || n.class === 'VirtualMachine')
      && n.name && !/Unassigned/i.test(n.name));
    const cellFor = (n: GraphNodeLite) => {
      const rackKey = rackKeyFor(n);
      const roomKey = rackKey ? roomOfRack.get(rackKey) : undefined;
      return {
        key: n.key,
        label: n.name,
        room: roomKey ? (byKey.get(roomKey)?.name ?? '') : '',
        rack: rackKey ? (byKey.get(rackKey)?.name ?? '') : '',
        sev: n.id ? (alertByCi.get(n.id) ?? '') : '',
      };
    };
    const deviceCells = devices.map(cellFor);
    const total = deviceCells.length;
    const alerting = deviceCells.filter(c => c.sev).length;
    const mode: 'device' | 'rack' | 'room' = total <= 300 ? 'device' : total <= 1000 ? 'rack' : 'room';
    let cells: Array<{ key: string; label: string; sub?: string; total: number; alerting: number; sev: string }>;
    if (mode === 'device') {
      cells = deviceCells.map(c => ({ key: c.key, label: c.label, sub: [c.room, c.rack].filter(Boolean).join(' / '), total: 1, alerting: c.sev ? 1 : 0, sev: c.sev }));
    } else if (mode === 'rack') {
      const m = new Map<string, { label: string; total: number; alerting: number; sev: string; room: string }>();
      for (const c of deviceCells) {
        const k = c.rack || '未入柜';
        const g = m.get(k) ?? { label: k, total: 0, alerting: 0, sev: '', room: c.room };
        g.total += 1;
        if (c.sev) { g.alerting += 1; if ((SEV_RANK[c.sev] ?? 0) > (SEV_RANK[g.sev] ?? 0)) g.sev = c.sev; }
        m.set(k, g);
      }
      cells = [...m.values()].map(g => ({ key: g.label, label: g.label, sub: g.room, total: g.total, alerting: g.alerting, sev: g.sev }));
    } else {
      const m = new Map<string, { label: string; total: number; alerting: number; sev: string }>();
      for (const c of deviceCells) {
        const k = c.room || '未分机房';
        const g = m.get(k) ?? { label: k, total: 0, alerting: 0, sev: '' };
        g.total += 1;
        if (c.sev) { g.alerting += 1; if ((SEV_RANK[c.sev] ?? 0) > (SEV_RANK[g.sev] ?? 0)) g.sev = c.sev; }
        m.set(k, g);
      }
      cells = [...m.values()].map(g => ({ key: g.label, label: g.label, total: g.total, alerting: g.alerting, sev: g.sev }));
    }
    cells.sort((a, b) => (SEV_RANK[b.sev] ?? 0) - (SEV_RANK[a.sev] ?? 0) || a.label.localeCompare(b.label));
    return { total, alerting, mode, cells };
  }, [graph, activeAlerts]);

  return (
    <div className="p-4 md:p-6 max-w-[1700px] mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-text-primary flex items-center gap-2">
            <Activity size={20} className="text-blue-500" /> 性能指标仪表盘
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            资源与任务概览；完整监控大屏能力已收敛为轻量视图。
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-text-tertiary">{data.currentTime.toLocaleString()}</span>
          <Button icon={<RefreshCw size={14} />} onClick={data.refreshData}>刷新</Button>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-border pb-2">
        {([
          ['ops', '运维大屏'],
          ['exec', '管理驾驶舱'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 text-[12.5px] rounded border ${
              tab === key ? 'border-blue-500 text-blue-600 bg-blue-500/5' : 'border-border text-text-secondary'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'exec' && (
        <Row gutter={[12, 12]}>
          <Col xs={24} md={12}>
            <Card size="small" title="成本分布">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该租户未接入账单" />
              <p className="text-xs text-text-secondary mt-2">
                钱花在哪儿需要 cipipe 采集云账单（REQ-CIP-B1~B5）。未接入时不显示 0 或空图。
              </p>
            </Card>
          </Col>
          <Col xs={24} md={12}>
            <Card size="small" title="资源效能">
              <div className="space-y-3">
                {[
                  ['CPU', metrics?.cpu],
                  ['内存', metrics?.memory],
                  ['磁盘', metrics?.disk],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <div className="flex justify-between text-xs text-text-secondary mb-1">
                      <span>{label}</span><span>{pct(value as number | null)}</span>
                    </div>
                    <Progress percent={Math.min(100, Number(value ?? 0))} showInfo={false} size="small" />
                  </div>
                ))}
              </div>
              <p className="text-xs text-text-secondary mt-2">
                成本维度未接入，暂只显示利用率；接入账单后再做「利用率 × 成本」象限。
              </p>
            </Card>
          </Col>
          <Col xs={24} md={12}>
            <Card size="small" title="可用性">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="事件模块未接入，暂无可用率" />
              <p className="text-xs text-text-secondary mt-2">
                可用率口径：1 − 不可用时长 ÷ 统计时长；接入事件与 Zabbix 可用性后按租户/服务计算。
              </p>
            </Card>
          </Col>
          <Col xs={24} md={12}>
            <Card size="small" title="容量水位">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="容量字段未采集" />
              <p className="text-xs text-text-secondary mt-2">
                需要 cipipe 提供资源池已用率与近 30 天增速；未接入时不显示预计写满时间。
              </p>
            </Card>
          </Col>
        </Row>
      )}

      {tab === 'ops' && (
      <>
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="服务器" value={s?.servers.enabled ?? 0}
            suffix={`/ ${s?.servers.total ?? 0}`} prefix={<Server size={16} />} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="Agent" value={s?.agents.enabled ?? 0}
            suffix={`/ ${s?.agents.total ?? 0}`} prefix={<Bot size={16} />} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="运行中任务" value={s?.tasks.running ?? 0}
            prefix={<Play size={16} />} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="活动告警" value={s?.alerts.active ?? 0}
            prefix={<Bell size={16} />} valueStyle={{ color: (s?.alerts.critical ?? 0) > 0 ? '#cf1322' : undefined }} /></Card>
        </Col>
      </Row>

      <Card
        size="small"
        title={`健康度方格墙${health ? ` · ${health.total} 台 / 异常 ${health.alerting}` : ''}`}
        extra={<span className="text-xs text-text-secondary">
          {health ? (health.mode === 'device' ? '每格 = 1 台主机' : health.mode === 'rack' ? '每格 = 1 个机柜' : '每格 = 1 个机房') : ''}
        </span>}
      >
        {!health ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="CMDB 关系图加载中" />
        ) : health.total === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前数据域没有主机" />
        ) : (
          <>
            <div className="text-xs text-text-secondary mb-2">
              共 {health.total} 台主机，{health.alerting} 台有活动告警；异常优先，正常格保持低饱和。
              告警按 CMDB CI 关联，未贴 CI 的告警不进入方格墙。
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(104px,1fr))', gap: 6 }}>
              {health.cells.slice(0, 500).map(c => {
                const color = c.sev ? SEV_COLOR[c.sev] : HEALTH_COLOR;
                return (
                  <div
                    key={c.key}
                    title={[c.label, c.sub, c.total > 1 ? `${c.total} 台` : '', c.alerting ? `${c.alerting} 告警` : ''].filter(Boolean).join(' · ')}
                    style={{
                      background: c.sev ? `${color}22` : '#f5f5f5',
                      border: `1px solid ${c.sev ? color : '#e5e7eb'}`,
                      borderRadius: 6, padding: '6px 8px', minHeight: 54,
                    }}
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block', flexShrink: 0 }} />
                      <span className="text-[11px] truncate" style={{ color: c.sev ? color : '#595959' }}>{c.label}</span>
                    </div>
                    <div className="text-[10px] text-text-tertiary mt-1 truncate">
                      {c.sub || (c.total > 1 ? `${c.total} 台` : '')}
                    </div>
                    {c.alerting > 0 && (
                      <div className="text-[10px]" style={{ color }}>{c.alerting} 告警</div>
                    )}
                  </div>
                );
              })}
            </div>
            {health.cells.length > 500 && (
              <div className="text-xs text-text-secondary mt-2">
                还有 {health.cells.length - 500} 格未显示；请切换数据域或按机柜/机房聚合查看。
              </div>
            )}
          </>
        )}
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} md={8}>
          <Card size="small" title="平均资源利用率">
            <div className="space-y-3">
              {[
                ['CPU', metrics?.cpu],
                ['内存', metrics?.memory],
                ['磁盘', metrics?.disk],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <div className="flex justify-between text-xs text-text-secondary mb-1">
                    <span>{label}</span><span>{pct(value as number | null)}</span>
                  </div>
                  <Progress percent={Math.min(100, Number(value ?? 0))} showInfo={false} size="small" />
                </div>
              ))}
            </div>
          </Card>
        </Col>
        <Col xs={24} md={8}>
          <Card size="small" title="最近告警">
            <List
              size="small"
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警" /> }}
              dataSource={alerts.slice(0, 8)}
              renderItem={(a) => (
                <List.Item>
                  <div className="flex items-center gap-2 min-w-0">
                    <Tag color={a.severity === 'critical' ? 'red' : a.severity === 'high' ? 'orange' : 'blue'}>
                      {a.severity}
                    </Tag>
                    <span className="truncate">{a.title}</span>
                  </div>
                </List.Item>
              )}
            />
          </Card>
        </Col>
        <Col xs={24} md={8}>
          <Card size="small" title="最近任务">
            <List
              size="small"
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无任务" /> }}
              dataSource={tasks.slice(0, 8)}
              renderItem={(t) => (
                <List.Item>
                  <div className="flex items-center justify-between gap-3 w-full min-w-0">
                    <span className="truncate">{t.name}</span>
                    <Tag color={t.status === 'completed' ? 'green' : t.status === 'failed' ? 'red' : 'blue'}>
                      {t.status}
                    </Tag>
                  </div>
                </List.Item>
              )}
            />
          </Card>
        </Col>
      </Row>
      </>
      )}
    </div>
  );
}
