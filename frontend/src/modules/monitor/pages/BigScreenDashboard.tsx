/**
 * 性能指标仪表盘（简化版，2026-12-09）
 *
 * 去掉大屏粒子/深色视觉，改为与「资源工作台」一致的白底卡片布局；
 * 数据仍来自 useBigScreenData（/dashboard/full、/tasks 等）。
 */
import { Button, Card, Col, Empty, List, Progress, Row, Statistic, Tag } from 'antd';
import { Activity, Bell, Bot, Play, RefreshCw, Server } from 'lucide-react';
import { useBigScreenData } from './big-screen/useBigScreenData';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);

export default function BigScreenDashboard() {
  const data = useBigScreenData();
  const s = data.stats;
  const alerts = data.alerts ?? [];
  const tasks = data.tasks ?? [];
  const metrics = data.aggregatedMetrics;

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
    </div>
  );
}
