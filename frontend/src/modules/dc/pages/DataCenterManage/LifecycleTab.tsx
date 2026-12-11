/**
 * 生命周期页（2026-12-11 改为只读）
 *
 * 数据源：cipipe GET /api/v1/cmdb/cis（经 aiops /api/v1/cipipe/lifecycle 代理）
 * 生命周期唯一权威是 cipipe 的 ci.lifecycle_state；本页不提供任何写操作。
 *
 * 旧表 dc.lifecycles 保留但本页不再读取：它记录的是 aiops 本地的上下架流水，
 * 仍有历史价值，删除会破坏旧审计与回滚；生命周期状态本身一律以 cipipe 为准。
 */

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Input, Select, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { History, RefreshCw, Search } from 'lucide-react';
import api from '../../../../lib/api';

interface CipipeLifecycleRow {
  id: string;
  name: string;
  ci_type: string;
  org_id: string;
  org_name: string;
  lifecycle_state: string;
  source: string | null;
  last_changed_at: string | null;
  last_seen_at: string | null;
}

interface CipipeLifecycleResult {
  available: boolean;
  reason: string | null;
  note: string | null;
  items: CipipeLifecycleRow[];
  total: number;
  limit: number;
  offset: number;
}

const STATE_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'active', label: 'active（在用）' },
  { value: 'stale', label: 'stale（疑似过期）' },
  { value: 'obsolete', label: 'obsolete（已退役）' },
];

function stateColor(state: string): string {
  if (state === 'active') return 'green';
  if (state === 'stale') return 'orange';
  if (state === 'obsolete') return 'red';
  return 'default';
}

function formatTime(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

const columns: ColumnsType<CipipeLifecycleRow> = [
  {
    title: 'CI 名称',
    dataIndex: 'name',
    width: 260,
    render: (v: string, row: CipipeLifecycleRow) => (
      <div>
        <div className="text-sm text-text-primary break-all">{v || '—'}</div>
        <div className="text-[11px] text-text-tertiary font-mono">CI {row.id}</div>
      </div>
    ),
  },
  {
    title: '类型',
    dataIndex: 'ci_type',
    width: 150,
    render: (v: string) => <Tag>{v || '未知'}</Tag>,
  },
  {
    title: '组织',
    dataIndex: 'org_name',
    width: 180,
    render: (_: string, row: CipipeLifecycleRow) => (
      <span className="text-xs text-text-secondary break-all">
        {row.org_name || row.org_id || '未归属'}
      </span>
    ),
  },
  {
    title: '生命周期',
    dataIndex: 'lifecycle_state',
    width: 120,
    render: (v: string) => <Tag color={stateColor(v)}>{v || '未提供'}</Tag>,
  },
  {
    title: '来源',
    dataIndex: 'source',
    width: 150,
    render: (v: string | null) => (
      <span className={v ? 'text-xs text-text-secondary font-mono' : 'text-xs text-text-tertiary'}>
        {v || '未提供'}
      </span>
    ),
  },
  {
    title: '最近变更',
    dataIndex: 'last_changed_at',
    width: 170,
    render: (v: string | null) => (
      <span className={v ? 'text-xs text-text-secondary whitespace-nowrap' : 'text-xs text-text-tertiary'}>
        {v ? formatTime(v) : '未提供'}
      </span>
    ),
  },
];

export default function LifecycleTab() {
  const [orgInput, setOrgInput] = useState('');
  const [qInput, setQInput] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [filters, setFilters] = useState({ org: '', q: '', lifecycle: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<CipipeLifecycleResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const offset = (page - 1) * pageSize;
      const res = await api.get('/cipipe/lifecycle', {
        params: {
          org: filters.org || undefined,
          lifecycle: filters.lifecycle || undefined,
          q: filters.q || undefined,
          limit: pageSize,
          offset,
        },
      });
      setData(res.data as CipipeLifecycleResult);
    } catch (e) {
      const err = e as { response?: { data?: { error?: string; message?: string } }; message?: string };
      setData(null);
      setError(err.response?.data?.error || err.response?.data?.message || err.message || '加载 cipipe 生命周期失败');
    } finally {
      setLoading(false);
    }
  }, [filters, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyFilters = () => {
    setPage(1);
    setFilters({ org: orgInput.trim(), q: qInput.trim(), lifecycle: stateFilter });
  };

  const resetFilters = () => {
    setOrgInput('');
    setQInput('');
    setStateFilter('');
    setPage(1);
    setFilters({ org: '', q: '', lifecycle: '' });
  };

  const available = data?.available === true;

  return (
    <div className="space-y-4">
      <Alert
        type="info"
        showIcon
        message="生命周期由 cipipe 治理，本页只读"
        description="展示 cipipe 的 ci.lifecycle_state 与最近变更来源；这里不提供变更阶段、推进阶段或回写 cipipe 的操作。"
      />

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Space wrap>
          <Input
            allowClear
            value={orgInput}
            onChange={(e) => setOrgInput(e.target.value)}
            onPressEnter={applyFilters}
            placeholder="组织 ID（留空=全部）"
            style={{ width: 220 }}
          />
          <Select
            value={stateFilter}
            onChange={(v) => {
              setStateFilter(v);
              setPage(1);
              setFilters((prev) => ({ ...prev, lifecycle: v }));
            }}
            options={STATE_OPTIONS}
            style={{ width: 170 }}
          />
          <Input
            allowClear
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            onPressEnter={applyFilters}
            placeholder="按 CI 名称 / 属性搜索"
            prefix={<Search className="w-4 h-4 text-text-secondary" />}
            style={{ width: 260 }}
          />
          <Button type="primary" onClick={applyFilters} icon={<Search className="w-4 h-4" />}>
            查询
          </Button>
          <Button onClick={resetFilters}>重置</Button>
        </Space>
        <Button onClick={() => void load()} loading={loading} icon={<RefreshCw className="w-4 h-4" />}>
          刷新
        </Button>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="cipipe 数据不可用"
          description={error}
        />
      ) : data && !data.available ? (
        <Alert
          type="warning"
          showIcon
          message="cipipe 数据不可用"
          description={data.reason || 'cipipe 未返回数据'}
        />
      ) : (
        <>
          {data?.note && (
            <Alert type="warning" showIcon message={data.note} />
          )}
          {data?.available && data.items.length > 0 && (
            <div className="text-xs text-text-tertiary">
              共 {data.total} 个 CI；当前显示 {data.offset + 1}–{data.offset + data.items.length} 条
            </div>
          )}
          <Table<CipipeLifecycleRow>
            rowKey="id"
            size="small"
            loading={loading}
            columns={columns}
            dataSource={available ? data?.items || [] : []}
            scroll={{ x: 1100 }}
            pagination={
              available
                ? {
                    current: page,
                    pageSize,
                    total: data?.total || 0,
                    showSizeChanger: true,
                    pageSizeOptions: [50, 100, 200],
                    showTotal: (total) => `共 ${total} 条`,
                    onChange: (nextPage, nextSize) => {
                      setPage(nextPage);
                      setPageSize(nextSize);
                    },
                  }
                : false
            }
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="cipipe 当前筛选条件下没有 CI"
                />
              ),
            }}
          />
        </>
      )}

      <Card size="small" title={<span className="flex items-center gap-2"><History className="w-4 h-4" />阶段时间线</span>}>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div className="text-text-secondary">
              <div>cipipe 未提供阶段时间线</div>
              <div className="text-xs mt-1">当前只有 lifecycle_state 快照，没有阶段变更历史。</div>
            </div>
          }
        />
      </Card>
    </div>
  );
}
