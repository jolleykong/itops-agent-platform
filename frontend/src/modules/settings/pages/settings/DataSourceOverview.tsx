import { useEffect, useState } from 'react';
import { Alert, Empty, Spin, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Share2 } from 'lucide-react';
import api from '@/lib/api';

type DataSourceKind = 'monitor' | 'log' | 'cmdb' | 'llm';
type DataSourceHealth = 'ok' | 'failed' | 'unknown';

interface DataSourceEntry {
  id: string;
  kind: DataSourceKind;
  orgId: string | null;
  name: string;
  configured: boolean;
  health: DataSourceHealth;
  source: string;
  authRef: string | null;
}

const KIND_META: Record<DataSourceKind, { label: string; color: string }> = {
  monitor: { label: '监控', color: 'blue' },
  log: { label: '日志', color: 'geekblue' },
  cmdb: { label: 'CMDB', color: 'purple' },
  llm: { label: 'LLM', color: 'orange' },
};

const HEALTH_META: Record<DataSourceHealth, { label: string; color: string }> = {
  ok: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  unknown: { label: '未知', color: 'default' },
};

const columns: ColumnsType<DataSourceEntry> = [
  {
    title: '类型',
    dataIndex: 'kind',
    width: 90,
    render: (v: DataSourceKind) => {
      const meta = KIND_META[v] || { label: v, color: 'default' };
      return <Tag color={meta.color}>{meta.label}</Tag>;
    },
  },
  {
    title: '名称',
    dataIndex: 'name',
    width: 220,
    render: (v: string) => <span className="text-sm text-text-primary break-all">{v || '—'}</span>,
  },
  {
    title: '归属',
    dataIndex: 'orgId',
    width: 150,
    render: (v: string | null) => (
      <span className="text-xs text-text-secondary">{v ? `组织 ${v}` : '平台级'}</span>
    ),
  },
  {
    title: '配置状态',
    dataIndex: 'configured',
    width: 100,
    render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? '已配置' : '未配置'}</Tag>,
  },
  {
    title: '最近健康',
    dataIndex: 'health',
    width: 100,
    render: (v: DataSourceHealth) => {
      const meta = HEALTH_META[v] || HEALTH_META.unknown;
      return <Tag color={meta.color}>{meta.label}</Tag>;
    },
  },
  {
    title: '来源模块',
    dataIndex: 'source',
    width: 240,
    render: (v: string) => <span className="text-xs font-mono text-text-secondary break-all">{v}</span>,
  },
  {
    title: '凭据引用',
    dataIndex: 'authRef',
    render: (v: string | null) => (
      <span className={v ? 'text-xs font-mono text-text-secondary' : 'text-xs text-text-tertiary'}>
        {v || '—'}
      </span>
    ),
  },
];

export default function DataSourceOverview() {
  const [items, setItems] = useState<DataSourceEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await api.get('/data-sources');
        const data = (res as unknown as { data?: { items?: DataSourceEntry[] } }).data
          ?? (res as unknown as { items?: DataSourceEntry[] });
        if (alive) setItems(data?.items ?? []);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : '加载数据源清单失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-text-primary flex items-center gap-2">
          <Share2 className="w-5 h-5" />
          数据源总览
        </h3>
        <p className="text-sm text-text-secondary mt-2">
          本轮只做收拢展示，写入仍由各模块配置页负责。凭据引用只显示引用名，不显示任何凭据值。
        </p>
      </div>

      <Alert
        type="info"
        showIcon
        message="解析顺序：本租户专属 → 平台级共享 → 该租户未接入"
        description="非平台管理员只能看到自己组织的专属源和平台级共享源；数据源读取逻辑暂未切换，仍由各模块按原方式读取。"
      />

      {error ? (
        <Alert type="error" showIcon message="数据源清单加载失败" description={error} />
      ) : loading ? (
        <div className="py-12 text-center"><Spin /></div>
      ) : (
        <Table<DataSourceEntry>
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={items}
          scroll={{ x: 1000 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="尚未扫描到已配置的数据源"
              />
            ),
          }}
        />
      )}
    </div>
  );
}
