import { useQuery } from '@tanstack/react-query';
import { Alert, Empty, Row, Col, Card, Statistic, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { workbenchApi, type InspectionItem, type WorkbenchSummary } from '../../workbenchApi';

function formatTime(value: string): string {
  if (!value) return '—';
  const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

const statusColor: Record<string, string> = {
  success: 'green',
  failed: 'red',
  partial: 'orange',
};

const columns: ColumnsType<InspectionItem> = [
  {
    title: '时间',
    dataIndex: 'created_at',
    width: 180,
    render: (v: string) => <span className="text-xs text-text-secondary whitespace-nowrap">{formatTime(v)}</span>,
  },
  {
    title: '来源',
    dataIndex: 'source',
    width: 100,
    render: (v: string, row: InspectionItem) => (
      <Tag color={v === 'analysis' ? 'blue' : 'default'}>
        {v === 'analysis' ? 'AI 分析' : row.type === 'snmp' ? 'SNMP 巡检' : '合规巡检'}
      </Tag>
    ),
  },
  {
    title: '设备',
    dataIndex: 'device_name',
    width: 180,
    render: (_: unknown, row: InspectionItem) => (
      <span className="text-text-primary text-xs">
        {row.device_name || row.device_id || '—'}
        {row.device_ip ? <span className="text-text-secondary"> ({row.device_ip})</span> : null}
      </span>
    ),
  },
  {
    title: '状态',
    dataIndex: 'status',
    width: 90,
    render: (v: string) => <Tag color={statusColor[v] || 'default'}>{v}</Tag>,
  },
  {
    title: '摘要',
    dataIndex: 'summary',
    render: (v: string | null) => <span className="text-xs text-text-secondary">{v || '—'}</span>,
  },
  {
    title: '耗时',
    dataIndex: 'duration_ms',
    width: 90,
    align: 'right',
    render: (v: number | null) => <span className="text-xs text-text-secondary">{v !== null && v !== undefined ? `${v} ms` : '—'}</span>,
  },
];

export default function AiInspectionTab({ summary }: { summary?: WorkbenchSummary }) {
  const { data: items = [], isLoading } = useQuery({
    queryKey: ['ai-workbench-inspections'],
    queryFn: () => workbenchApi.listInspections(100),
    staleTime: 30_000,
  });

  const insp = summary?.inspection;

  return (
    <div className="space-y-4">
      {insp && insp.total > 0 && (
        <Row gutter={[12, 12]}>
          <Col xs={12} md={6}>
            <Card size="small"><Statistic title="巡检批次（近期）" value={insp.inspections} /></Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small"><Statistic title="AI 分析" value={insp.analyses} /></Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small"><Statistic title="成功" value={insp.success} valueStyle={{ color: '#3f8600' }} /></Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small"><Statistic title="失败 / 部分成功" value={insp.failed} valueStyle={{ color: insp.failed > 0 ? '#cf1322' : undefined }} /></Card>
          </Col>
        </Row>
      )}

      <Alert
        type="info"
        showIcon
        message="这里读的是现有巡检结果，不是独立的「AI 巡检」模块"
        description="数据来自 SNMP / SSH / 合规检查与告警自动分析。定期巡检和问题清单升级尚未实现，本页只做只读汇总。"
      />

      <Table<InspectionItem>
        rowKey="id"
        size="small"
        loading={isLoading}
        columns={columns}
        dataSource={items}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div className="text-text-secondary">
                  <div>暂无巡检记录</div>
                  <div className="text-xs mt-1">
                    巡检中心还没有任何 SNMP / SSH / 合规检查结果；执行一次巡检后再回来查看。
                  </div>
                </div>
              }
            />
          ),
        }}
      />
    </div>
  );
}
