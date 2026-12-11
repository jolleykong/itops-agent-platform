import type { ReactNode } from 'react';
import { Alert, Card, Col, Empty, Row, Statistic, Tag } from 'antd';
import { Activity, AlertTriangle, Layers, Server } from 'lucide-react';
import type { WorkbenchSummary } from '../../workbenchApi';

const ACTIVE_STATUSES = new Set(['new', 'confirmed', 'in_progress', 'open']);

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const SEVERITY_COLOR: Record<string, string> = {
  critical: '#cf1322',
  high: '#d46b08',
  medium: '#d48806',
  low: '#1677ff',
  info: '#8c8c8c',
};

function severityRows(rows: Array<{ severity: string; count: number }>) {
  const map = new Map(rows.map((r) => [r.severity, r.count]));
  return SEVERITY_ORDER.filter((s) => map.has(s)).map((s) => ({ severity: s, count: map.get(s) || 0 }));
}

function SectionCard({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <Card size="small" title={title} extra={extra} className="h-full">
      {children}
    </Card>
  );
}

export default function SituationTab({ summary }: { summary?: WorkbenchSummary }) {
  if (!summary) {
    return <Empty description="总览数据暂不可用" />;
  }

  const activeAlerts = summary.alerts.byStatus
    .filter((s) => ACTIVE_STATUSES.has(s.status))
    .reduce((sum, s) => sum + s.count, 0);
  const critical = summary.alerts.bySeverity.find((s) => s.severity === 'critical')?.count ?? 0;
  const high = summary.alerts.bySeverity.find((s) => s.severity === 'high')?.count ?? 0;
  const sevRows = severityRows(summary.alerts.bySeverity);
  const maxSev = Math.max(1, ...sevRows.map((r) => r.count));
  const unknownOrg = summary.alerts.byOrg.find((o) => o.orgId === null)?.count ?? 0;
  const namedOrgs = summary.alerts.byOrg.filter((o) => o.orgId !== null);
  const resources = summary.resources;

  return (
    <div className="space-y-4">
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title="活动告警"
              value={activeAlerts}
              prefix={<AlertTriangle className="w-4 h-4 text-amber-500 inline" />}
              suffix={`/ ${summary.alerts.total}`}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="严重 / 高" value={`${critical} / ${high}`} valueStyle={{ color: critical > 0 ? '#cf1322' : undefined }} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title="关联事件组（未关闭）"
              value={summary.correlation.openGroups + summary.correlation.confirmedGroups}
              prefix={<Layers className="w-4 h-4 text-blue-500 inline" />}
              suffix={`/ ${summary.correlation.totalGroups}`}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title="已确认事件组"
              value={summary.correlation.confirmedGroups}
              prefix={<Activity className="w-4 h-4 text-emerald-500 inline" />}
            />
          </Card>
        </Col>
      </Row>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={8}>
          <SectionCard title="告警严重度分布">
            {sevRows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警" />
            ) : (
              <div className="space-y-2">
                {sevRows.map((r) => (
                  <div key={r.severity} className="flex items-center gap-2">
                    <span className="w-16 text-xs text-text-secondary">{r.severity}</span>
                    <div className="flex-1 h-2 bg-border rounded">
                      <div
                        className="h-2 rounded"
                        style={{ width: `${(r.count / maxSev) * 100}%`, backgroundColor: SEVERITY_COLOR[r.severity] }}
                      />
                    </div>
                    <span className="w-10 text-right text-xs text-text-primary">{r.count}</span>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </Col>

        <Col xs={24} lg={8}>
          <SectionCard title="关联事件组">
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-text-secondary">未确认 (open)</span><span className="text-text-primary">{summary.correlation.openGroups}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">已确认 (confirmed)</span><span className="text-text-primary">{summary.correlation.confirmedGroups}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">已解决 (resolved)</span><span className="text-text-primary">{summary.correlation.resolvedGroups}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">自动关联</span><span className="text-text-primary">{summary.correlation.autoDetected}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">平均组大小</span><span className="text-text-primary">{summary.correlation.avgGroupSize}</span></div>
            </div>
            <div className="mt-3 text-xs text-text-secondary">
              数据来自现有关联分组，作为事件聚合根；事件状态机在告警关联页维护。
            </div>
          </SectionCard>
        </Col>

        <Col xs={24} lg={8}>
          <SectionCard
            title="租户 / 组织分布"
            extra={<span className="text-xs text-text-secondary">近 500 条告警</span>}
          >
            {namedOrgs.length === 0 && unknownOrg === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警" />
            ) : (
              <div className="space-y-2 text-sm max-h-48 overflow-auto">
                {namedOrgs.map((o) => (
                  <div key={o.orgId} className="flex justify-between gap-2">
                    <span className="text-text-secondary font-mono text-xs truncate" title={o.orgId || ''}>{o.orgId}</span>
                    <span className="text-text-primary">{o.count}</span>
                  </div>
                ))}
                {unknownOrg > 0 && (
                  <div className="flex justify-between gap-2">
                    <span className="text-text-secondary">未归属组织</span>
                    <span className="text-text-primary">{unknownOrg}</span>
                  </div>
                )}
              </div>
            )}
            {unknownOrg > 0 && (
              <div className="mt-3">
                <Tag color="orange">有 {unknownOrg} 条告警未贴 CI / 组织</Tag>
              </div>
            )}
          </SectionCard>
        </Col>
      </Row>

      <SectionCard
        title="资源统计关键数字"
        extra={resources?.source ? (
          <span className="text-xs text-text-secondary">
            CMDB {resources.source.itop ? '已连接' : '未连接'} · Zabbix {resources.source.zabbix ? '已连接' : '未连接'}
          </span>
        ) : null}
      >
        {resources ? (
          <>
            <Row gutter={[12, 12]}>
              <Col xs={12} md={6}><Statistic title="服务器" value={resources.totals.servers} prefix={<Server className="w-4 h-4 text-text-secondary inline" />} /></Col>
              <Col xs={12} md={6}><Statistic title="虚拟机" value={resources.totals.virtualMachines} /></Col>
              <Col xs={12} md={6}><Statistic title="网络设备" value={resources.totals.networkDevices} /></Col>
              <Col xs={12} md={6}><Statistic title="数据库实例 / 集群" value={`${resources.totals.databases} / ${resources.totals.dbClusters}`} /></Col>
            </Row>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-text-secondary">
              <span>CI 总数 {resources.totals.ci}</span>
              <span>存储系统 {resources.totals.storageSystems}</span>
              <span>卷 {resources.totals.volumes}</span>
              <span>虚拟化宿主 {resources.totals.hypervisors}</span>
              <span>VLAN {resources.totals.vlans}</span>
              <span>网络链路 {resources.totals.networkLinks}</span>
            </div>
            {resources.gaps && resources.gaps.length > 0 && (
              <Alert
                className="mt-3"
                type="warning"
                showIcon
                message="数据缺口"
                description={resources.gaps.slice(0, 5).join('；')}
              />
            )}
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="text-text-secondary">
                <div>资源统计暂不可用</div>
                <div className="text-xs mt-1">{summary.resourceGap || 'CMDB 数据源未返回'}</div>
              </div>
            }
          />
        )}
      </SectionCard>
    </div>
  );
}
