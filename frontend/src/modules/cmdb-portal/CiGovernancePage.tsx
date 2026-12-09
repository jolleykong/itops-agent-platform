/**
 * CI 治理（只读，2026-12-09）
 *
 * 数据源：aiops 后端 /api/v1/cipipe/* → cipipe 原生 /api/v1/cmdb/*
 * 写操作仍回 cipipe 控制台；本页只负责看冲突、关系、归属和影响面。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Button, Card, Drawer, Input, Select, Space, Table, Tag, Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { RefreshCw, Search, ShieldCheck, Waypoints } from 'lucide-react';
import api from '../../lib/api';

const { Text } = Typography;

interface ClassCount { ci_type: string; n: number; active: number; stale: number; obsolete: number }
interface CiRow { id: number; ci_type: string; display_name: string; org_id?: string; org_name?: string; lifecycle_state: string; last_seen_at?: string }
interface CiDetail {
  ci: CiRow & { first_seen_at?: string };
  attributes: Record<string, string>;
  provenance: Record<string, { source?: string; pinned?: boolean; collected_at?: string }>;
  relations: Array<{ rel_type: string; ci_id: number; name: string; type: string; direction: string; source?: string; manual?: boolean }>;
  history: Array<{ changed_at: string; attr: string; old_value?: string; new_value?: string; actor?: string }>;
}
interface Impact { nodes: Array<{ id: number; name: string; type: string; depth: number }>; edges: Array<{ from: number; to: number; rel: string; depth: number }> }

const unwrap = <T,>(res: unknown): T | null => {
  const r = res as { data?: T } | T;
  return ((r as { data?: T }).data ?? r) as T;
};

export default function CiGovernancePage() {
  const [classes, setClasses] = useState<ClassCount[]>([]);
  const [rows, setRows] = useState<CiRow[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [klass, setKlass] = useState('');
  const [lifecycle, setLifecycle] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<CiDetail | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [drawer, setDrawer] = useState(false);

  const loadClasses = useCallback(async () => {
    const r = await api.get('/cipipe/classes');
    const d = unwrap<{ ok: boolean; items?: ClassCount[] }>(r);
    if (d?.items) setClasses(d.items);
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.get('/cipipe/cis', { params: {
        q: q || undefined, class: klass || undefined,
        lifecycle: lifecycle || undefined, limit: 250,
      } });
      const d = unwrap<{ ok: boolean; total?: number; items?: CiRow[]; message?: string }>(r);
      if (!d?.ok) { setError(d?.message || '读取 cipipe CI 失败'); setRows([]); return; }
      setRows(d.items ?? []);
      setTotal(d.total ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, [q, klass, lifecycle]);

  useEffect(() => { void loadClasses(); }, [loadClasses]);
  useEffect(() => { void loadList(); }, [loadList]);

  const openDetail = useCallback(async (id: number) => {
    setDrawer(true);
    setDetail(null);
    setImpact(null);
    const r = await api.get(`/cipipe/cis/${id}`);
    const d = unwrap<CiDetail & { ok: boolean; error?: string }>(r);
    if (!d?.ok) { setError(d?.error || '读取详情失败'); return; }
    setDetail(d);
  }, []);

  const loadImpact = useCallback(async () => {
    if (!detail) return;
    const r = await api.get(`/cipipe/cis/${detail.ci.id}/impact`, { params: { depth: 2, direction: 'both' } });
    const d = unwrap<{ ok: boolean; nodes?: Impact['nodes']; edges?: Impact['edges'] }>(r);
    if (d?.ok) setImpact({ nodes: d.nodes ?? [], edges: d.edges ?? [] });
  }, [detail]);

  const columns: ColumnsType<CiRow> = [
    { title: '名称', dataIndex: 'display_name', render: (v, r) => (
      <div><b>{v}</b><div className="text-xs text-text-tertiary">#{r.id}</div></div>
    ) },
    { title: '类型', dataIndex: 'ci_type', width: 150, render: (v) => <Tag>{v}</Tag> },
    { title: '组织', dataIndex: 'org_name', width: 130, render: (v, r) => v || r.org_id || '—' },
    { title: '状态', dataIndex: 'lifecycle_state', width: 110, render: (v) => <Tag color={v === 'active' ? 'green' : v === 'stale' ? 'orange' : 'default'}>{v}</Tag> },
    { title: '最近出现', dataIndex: 'last_seen_at', width: 150, render: (v) => <span className="text-xs text-text-tertiary">{String(v || '').replace('T', ' ').slice(0, 16)}</span> },
  ];

  const attrColumns: ColumnsType<{ key: string; value: string; source?: string; pinned?: boolean }> = [
    { title: '属性', dataIndex: 'key', width: 180, render: (v) => <code>{v}</code> },
    { title: '值', dataIndex: 'value', ellipsis: true },
    { title: '来源', dataIndex: 'source', width: 150, render: (v, r) => <span className="text-xs">{v || '—'}{r.pinned ? ' · pin' : ''}</span> },
  ];

  const attrs = useMemo(() => Object.entries(detail?.attributes ?? {}).map(([key, value]) => ({
    key, value, source: detail?.provenance?.[key]?.source, pinned: detail?.provenance?.[key]?.pinned,
  })), [detail]);

  return (
    <div className="p-4 md:p-6 max-w-[1700px] mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <ShieldCheck size={20} className="text-blue-500" /> CI 治理
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            只读视图：CI、属性、关系、影响面来自 cipipe CMDB。写操作请回 cipipe 控制台。
          </p>
        </div>
        <Space>
          <Button icon={<RefreshCw size={14} />} onClick={() => void loadClasses()}>刷新类型</Button>
          <Button type="primary" icon={<Search size={14} />} loading={loading} onClick={() => void loadList()}>查询</Button>
        </Space>
      </div>

      {error && <Alert type="error" showIcon message={error} />}

      <Card size="small">
        <div className="flex flex-wrap gap-2 mb-3">
          <Input
            allowClear
            placeholder="名称 / IP / SN / 别名"
            style={{ width: 280 }}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onPressEnter={() => void loadList()}
          />
          <Select
            allowClear
            placeholder="全部类型"
            style={{ width: 190 }}
            value={klass || undefined}
            onChange={(v) => setKlass(v ?? '')}
            options={classes.map((c) => ({ value: c.ci_type, label: `${c.ci_type}（${c.n}）` }))}
          />
          <Select
            allowClear
            placeholder="全部状态"
            style={{ width: 140 }}
            value={lifecycle || undefined}
            onChange={(v) => setLifecycle(v ?? '')}
            options={['active', 'stale', 'obsolete'].map((v) => ({ value: v, label: v }))}
          />
          <Text type="secondary" className="self-center">共 {total} 个</Text>
        </div>
        <div className="flex flex-wrap gap-2 mb-3">
          {classes.slice(0, 8).map((c) => (
            <Tag
              key={c.ci_type}
              color={klass === c.ci_type ? 'blue' : undefined}
              style={{ cursor: 'pointer' }}
              onClick={() => setKlass(c.ci_type)}
            >
              {c.ci_type} · {c.n}
            </Tag>
          ))}
        </div>
        <Table<CiRow>
          size="small"
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={{ pageSize: 30, total, showSizeChanger: false }}
          onRow={(r) => ({ onClick: () => void openDetail(r.id), style: { cursor: 'pointer' } })}
        />
      </Card>

      <Drawer
        width={720}
        open={drawer}
        onClose={() => setDrawer(false)}
        title={detail ? `#${detail.ci.id} ${detail.ci.display_name}` : 'CI 详情'}
      >
        {!detail ? <Text type="secondary">加载中…</Text> : (
          <div className="space-y-4">
            <Space wrap>
              <Tag>{detail.ci.ci_type}</Tag>
              <Tag color="blue">{detail.ci.lifecycle_state}</Tag>
              <span className="text-xs text-text-tertiary">{detail.ci.org_name || detail.ci.org_id || '—'}</span>
              <Button size="small" icon={<Waypoints size={14} />} onClick={() => void loadImpact()}>影响分析</Button>
            </Space>

            <Card size="small" title="属性">
              <Table size="small" rowKey="key" pagination={false} columns={attrColumns} dataSource={attrs} />
            </Card>

            <Card size="small" title="关系">
              <Table
                size="small"
                rowKey={(r) => `${r.rel_type}-${r.ci_id}-${r.direction}`}
                pagination={false}
                dataSource={detail.relations}
                columns={[
                  { title: '关系', dataIndex: 'rel_type', width: 150, render: (v) => <code>{v}</code> },
                  { title: '对端', render: (_v, r) => `${r.name} (#${r.ci_id})` },
                  { title: '类型', dataIndex: 'type', width: 120, render: (v) => <Tag>{v}</Tag> },
                  { title: '来源', dataIndex: 'source', width: 100, render: (v) => v || '—' },
                ]}
              />
            </Card>

            {impact && (
              <Card size="small" title={`影响分析（${impact.nodes.length} 节点 / ${impact.edges.length} 边）`}>
                <Table
                  size="small"
                  rowKey="id"
                  pagination={false}
                  dataSource={impact.nodes}
                  columns={[
                    { title: '深度', dataIndex: 'depth', width: 70 },
                    { title: '类型', dataIndex: 'type', width: 140, render: (v) => <Tag>{v}</Tag> },
                    { title: '对象', render: (_v, r) => `${r.name} (#${r.id})` },
                  ]}
                />
              </Card>
            )}

            <Card size="small" title="最近变更">
              <Table
                size="small"
                rowKey={(r) => `${r.changed_at}-${r.attr}-${r.actor}`}
                pagination={false}
                dataSource={detail.history.slice(0, 20)}
                columns={[
                  { title: '时间', dataIndex: 'changed_at', width: 150, render: (v) => String(v || '').replace('T', ' ').slice(0, 16) },
                  { title: '字段', dataIndex: 'attr', width: 150, render: (v) => <code>{v}</code> },
                  { title: '变化', render: (_v, r) => `${r.old_value ?? '—'} → ${r.new_value ?? '—'}` },
                  { title: '操作者', dataIndex: 'actor', width: 120, render: (v) => v || '—' },
                ]}
              />
            </Card>
          </div>
        )}
      </Drawer>
    </div>
  );
}
