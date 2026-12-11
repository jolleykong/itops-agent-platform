import { useQuery } from '@tanstack/react-query';
import { Alert, Collapse, Empty, Progress, Spin, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Link2 } from 'lucide-react';
import api from '@/lib/api';
import { useDataScope } from '@/shared/contexts/DataScopeContext';

interface HostCoverageOrg {
  org_id: string;
  org_name: string;
  count: number;
}

interface HostCoverageGap {
  hostid: string;
  name: string;
  ip: string;
}

interface HostCoverageData {
  available: boolean;
  reason: string | null;
  generatedAt: string;
  cached: boolean;
  scope: { mode: 'all' | 'org'; orgId?: string };
  totalZabbixHosts: number;
  zabbixHosts: number;
  mappedHosts: number;
  unmappedHosts: number;
  retiredMappedHosts: number;
  byOrg: HostCoverageOrg[];
  gaps: HostCoverageGap[];
  gapsTruncated: boolean;
  warnings: string[];
}

const gapColumns: ColumnsType<HostCoverageGap> = [
  {
    title: 'hostid',
    dataIndex: 'hostid',
    width: 120,
    render: (v: string) => <span className="font-mono text-xs text-text-primary">{v}</span>,
  },
  {
    title: '主机名',
    dataIndex: 'name',
    render: (v: string) => <span className="text-xs text-text-secondary break-all">{v || '—'}</span>,
  },
  {
    title: 'IP',
    dataIndex: 'ip',
    width: 160,
    render: (v: string) => <span className="font-mono text-xs text-text-secondary">{v || '—'}</span>,
  },
];

export default function HostCoverageCard() {
  const { orgId } = useDataScope();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['host-coverage', orgId || 'all'],
    queryFn: () =>
      api
        .get('/reports/host-coverage', { params: orgId ? { org: orgId } : undefined })
        .then((r) => r.data as HostCoverageData),
    staleTime: 60_000,
  });

  const isOrgScope = data?.scope.mode === 'org';
  const rate = data && data.totalZabbixHosts > 0
    ? Math.round((data.zabbixHosts / data.totalZabbixHosts) * 1000) / 10
    : null;

  const label = (
    <span className="flex items-center gap-2 text-sm">
      <Link2 className="w-4 h-4 text-blue-400" />
      Zabbix 主机 ↔ CI 覆盖率
      {data?.available && (
        <Tag color={rate !== null && rate < 80 ? 'orange' : 'blue'}>
          {isOrgScope ? `本组织已映射 ${data.zabbixHosts} 台` : rate !== null ? `映射率 ${rate}%` : '无主机'}
        </Tag>
      )}
    </span>
  );

  const body = () => {
    if (isLoading) {
      return <div className="py-6 text-center"><Spin size="small" /></div>;
    }
    if (isError) {
      return (
        <Alert
          type="error"
          showIcon
          message="主机覆盖率加载失败"
          description={(error as Error)?.message || '接口无返回'}
        />
      );
    }
    if (!data) return null;
    if (!data.available) {
      return <Alert type="warning" showIcon message="主机覆盖率不可用" description={data.reason || 'cipipe 或 Zabbix 未返回数据'} />;
    }

    return (
      <div className="space-y-3">
        {!isOrgScope && (
          <div className="flex items-center gap-4 flex-wrap">
            <div className="min-w-[220px] flex-1">
              <Progress
                percent={rate ?? 0}
                status={rate !== null && rate < 80 ? 'exception' : 'normal'}
                size="small"
              />
            </div>
            <div className="flex flex-wrap gap-3 text-xs text-text-secondary">
              <span>Zabbix 全量 <b className="text-text-primary">{data.totalZabbixHosts}</b></span>
              <span>有效映射 <b className="text-emerald-400">{data.zabbixHosts}</b></span>
              <span>无映射 <b className="text-orange-400">{data.unmappedHosts}</b></span>
              <span>CI 已退役 <b className="text-text-tertiary">{data.retiredMappedHosts}</b></span>
              <span>映射总数 <b className="text-text-primary">{data.mappedHosts}</b></span>
              {data.cached && <span className="text-text-tertiary">缓存</span>}
            </div>
          </div>
        )}

        {isOrgScope && (
          <div className="text-xs text-text-secondary">
            本组织有效映射 <b className="text-emerald-400">{data.zabbixHosts}</b> 台
            {data.cached && <span className="text-text-tertiary">（缓存）</span>}
          </div>
        )}

        {data.warnings.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`统计提示 ${data.warnings.length} 项`}
            description={<ul className="text-xs list-disc pl-4">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          />
        )}

        {!isOrgScope && data.byOrg.length > 0 && (
          <div>
            <div className="text-xs font-medium text-text-primary mb-1">按组织分布（有效映射）</div>
            <div className="flex flex-wrap gap-1.5">
              {data.byOrg.map((o) => (
                <Tag key={o.org_id || 'unassigned'} color="blue">
                  {o.org_name || o.org_id || '未归属'}：{o.count}
                </Tag>
              ))}
            </div>
          </div>
        )}

        {!isOrgScope && (
          <div>
            <div className="text-xs font-medium text-text-primary mb-1">
              无归属主机（最多 200 条{data.gapsTruncated ? '，已截断' : ''}）
            </div>
            {data.gaps.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有无映射主机" />
            ) : (
              <Table<HostCoverageGap>
                rowKey="hostid"
                size="small"
                columns={gapColumns}
                dataSource={data.gaps}
                pagination={{ pageSize: 10, showSizeChanger: false }}
              />
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <Collapse
      size="small"
      defaultActiveKey={[]}
      items={[{ key: 'host-coverage', label, children: body() }]}
    />
  );
}
