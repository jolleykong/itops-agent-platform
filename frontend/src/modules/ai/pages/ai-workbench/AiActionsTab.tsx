import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input, Table, Tag, Empty, Statistic, Row, Col, Card, Select } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Search } from 'lucide-react';
import {
  workbenchApi,
  type WorkbenchSummary,
  type WorkbenchTimelineItem,
  type WorkbenchTimelineSource,
} from '../../workbenchApi';

function formatTime(value: string): string {
  if (!value) return '—';
  const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

const SOURCE_META: Record<WorkbenchTimelineSource, { label: string; color: string }> = {
  ai_action: { label: 'AI 工具', color: 'blue' },
  agent_execution: { label: 'Agent 执行', color: 'purple' },
  remediation_execution: { label: '修复执行', color: 'orange' },
  ai_remediation: { label: '修复计划', color: 'geekblue' },
};

const SOURCE_OPTIONS = [
  { value: 'all', label: '全部来源' },
  ...Object.entries(SOURCE_META).map(([value, meta]) => ({ value, label: meta.label })),
];

function statusMeta(status: string): { label: string; color: string } {
  const s = (status || '').toLowerCase();
  if (['success', 'completed', 'done'].includes(s)) return { label: '成功', color: 'green' };
  if (['failure', 'error', 'failed'].includes(s)) return { label: '失败', color: 'red' };
  if (s === 'running') return { label: '运行中', color: 'processing' };
  if (s === 'pending') return { label: '待执行', color: 'default' };
  if (s === 'skipped') return { label: '已跳过', color: 'default' };
  if (s === 'rejected') return { label: '已拒绝', color: 'default' };
  if (s === 'rolled_back') return { label: '已回滚', color: 'orange' };
  return { label: status || '—', color: 'default' };
}

const columns: ColumnsType<WorkbenchTimelineItem> = [
  {
    title: '时间',
    dataIndex: 'started_at',
    width: 170,
    render: (v: string) => (
      <span className="text-xs text-text-secondary whitespace-nowrap">{formatTime(v)}</span>
    ),
  },
  {
    title: '来源',
    dataIndex: 'source',
    width: 110,
    render: (v: WorkbenchTimelineSource) => {
      const meta = SOURCE_META[v] || { label: v, color: 'default' };
      return <Tag color={meta.color}>{meta.label}</Tag>;
    },
  },
  {
    title: '标题',
    dataIndex: 'title',
    width: 220,
    render: (v: string) => (
      <span className="font-mono text-xs text-text-primary break-all" title={v}>
        {v || '—'}
      </span>
    ),
  },
  {
    title: '执行者',
    dataIndex: 'actor',
    width: 130,
    render: (v: string | null) => (
      <span className="text-xs text-text-secondary">{v || '系统'}</span>
    ),
  },
  {
    title: '状态',
    dataIndex: 'status',
    width: 90,
    render: (v: string) => {
      const meta = statusMeta(v);
      return <Tag color={meta.color}>{meta.label}</Tag>;
    },
  },
  {
    title: '耗时',
    dataIndex: 'duration_ms',
    width: 90,
    align: 'right',
    render: (v: number | null) => (
      <span className="text-xs text-text-secondary">
        {v !== null && v !== undefined ? `${v} ms` : '—'}
      </span>
    ),
  },
  {
    title: '摘要',
    dataIndex: 'summary',
    render: (v: string) => (
      <span className="text-xs text-text-secondary line-clamp-2 break-all" title={v || ''}>
        {v || '—'}
      </span>
    ),
  },
];

export default function AiActionsTab({ summary }: { summary?: WorkbenchSummary }) {
  const [q, setQ] = useState('');
  const [source, setSource] = useState<WorkbenchTimelineSource | 'all'>('all');

  const { data: items = [], isLoading } = useQuery({
    queryKey: ['ai-workbench-timeline', q, source],
    queryFn: () =>
      workbenchApi.listTimeline({
        limit: 200,
        source: source === 'all' ? undefined : source,
        q: q || undefined,
      }),
    staleTime: 20_000,
  });

  const ai = summary?.ai;
  const bySource = ai?.bySource;
  const fourTotal = bySource
    ? Object.values(bySource).reduce((sum, n) => sum + (Number(n) || 0), 0)
    : (ai?.total ?? 0);
  const repairTotal = bySource ? bySource.remediation_execution + bySource.ai_remediation : 0;

  return (
    <div className="space-y-4">
      {ai && (
        <Row gutter={[12, 12]}>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="四类记录" value={fourTotal} suffix="条" />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="AI 工具调用" value={bySource?.ai_action ?? ai.total} suffix="条" />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="Agent 执行" value={bySource?.agent_execution ?? 0} suffix="条" />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="修复执行 / 计划" value={repairTotal} suffix="条" />
            </Card>
          </Col>
        </Row>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-base font-semibold text-text-primary">AI 行为时间线</h3>
          <p className="text-xs text-text-secondary">
            汇总 AI 工具调用、Agent 执行、修复执行、修复计划四类来源；摘要截断为 200 字符。
          </p>
          {ai && (
            <p className="text-[11px] text-text-tertiary mt-1">
              AI 工具近 24 小时 {ai.last24h} 次 · 成功 {ai.success} / 失败 {ai.error}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Select
            value={source}
            onChange={(v) => setSource(v as WorkbenchTimelineSource | 'all')}
            options={SOURCE_OPTIONS}
            size="small"
            className="min-w-[130px]"
          />
          <Input
            allowClear
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="按标题 / 执行者 / 摘要过滤"
            prefix={<Search className="w-4 h-4 text-text-secondary" />}
            className="max-w-xs"
          />
        </div>
      </div>

      <Table<WorkbenchTimelineItem>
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
                  <div>四类来源均无记录</div>
                  <div className="text-xs mt-1">
                    AI 工具调用、Agent 执行、修复执行、修复计划都没有可展示的记录。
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
