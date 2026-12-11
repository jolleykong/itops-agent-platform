import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input, Table, Tag, Empty, Statistic, Row, Col, Card } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Search } from 'lucide-react';
import { workbenchApi, type AiAction, type WorkbenchSummary } from '../../workbenchApi';

function formatTime(value: string): string {
  if (!value) return '—';
  const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

const columns: ColumnsType<AiAction> = [
  {
    title: '时间',
    dataIndex: 'created_at',
    width: 180,
    render: (v: string) => <span className="text-xs text-text-secondary whitespace-nowrap">{formatTime(v)}</span>,
  },
  {
    title: '用户',
    dataIndex: 'username',
    width: 130,
    render: (_: unknown, row: AiAction) => (
      <span className="text-xs text-text-secondary">{row.username || row.user_id || '系统'}</span>
    ),
  },
  {
    title: '能力',
    dataIndex: 'capability',
    width: 220,
    render: (v: string) => <span className="font-mono text-xs text-text-primary">{v}</span>,
  },
  {
    title: '参数摘要',
    dataIndex: 'params_summary',
    render: (v: string | null) => (
      <span className="text-xs text-text-secondary line-clamp-2 break-all" title={v || ''}>
        {v || '—'}
      </span>
    ),
  },
  {
    title: '状态',
    dataIndex: 'status',
    width: 90,
    render: (v: string, row: AiAction) => (
      <Tag color={v === 'success' ? 'green' : 'red'} title={row.error_message || ''}>
        {v === 'success' ? '成功' : '失败'}
      </Tag>
    ),
  },
  {
    title: '耗时',
    dataIndex: 'duration_ms',
    width: 90,
    align: 'right',
    render: (v: number | null) => <span className="text-xs text-text-secondary">{v !== null && v !== undefined ? `${v} ms` : '—'}</span>,
  },
  {
    title: '关联任务',
    dataIndex: 'task_id',
    width: 150,
    render: (v: string | null) => (
      <span className="font-mono text-xs text-text-secondary">{v || '—'}</span>
    ),
  },
];

export default function AiActionsTab({ summary }: { summary?: WorkbenchSummary }) {
  const [q, setQ] = useState('');
  const { data: actions = [], isLoading } = useQuery({
    queryKey: ['ai-workbench-actions', q],
    queryFn: () => workbenchApi.listActions({ limit: 200, q: q || undefined }),
    staleTime: 20_000,
  });

  const ai = summary?.ai;

  return (
    <div className="space-y-4">
      {ai && (
        <Row gutter={[12, 12]}>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="记录条数" value={ai.total} suffix="条" />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title="近 24 小时" value={ai.last24h} suffix="次" />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title="成功 / 失败"
                value={ai.success}
                suffix={`/ ${ai.error}`}
                valueStyle={{ color: ai.error > 0 ? '#cf1322' : undefined }}
              />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title="平均耗时"
                value={ai.avgDurationMs ?? '—'}
                suffix={ai.avgDurationMs !== null && ai.avgDurationMs !== undefined ? 'ms' : undefined}
              />
            </Card>
          </Col>
        </Row>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-base font-semibold text-text-primary">AI 行为时间线</h3>
          <p className="text-xs text-text-secondary">
            来自 ai_actions：每次 AI 工具调用一条，参数只保留摘要。
          </p>
        </div>
        <Input
          allowClear
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="按能力 / 用户 / 参数关键字过滤"
          prefix={<Search className="w-4 h-4 text-text-secondary" />}
          className="max-w-xs"
        />
      </div>

      <Table<AiAction>
        rowKey="id"
        size="small"
        loading={isLoading}
        columns={columns}
        dataSource={actions}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div className="text-text-secondary">
                  <div>暂无 AI 行为记录</div>
                  <div className="text-xs mt-1">
                    目前只有 MCP 工具调用会写入 ai_actions；Agent / 修复执行尚未接入。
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
