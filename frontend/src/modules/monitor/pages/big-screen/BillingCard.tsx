import { useQuery } from '@tanstack/react-query';
import { Alert, Empty, Progress, Spin, Statistic, Tag } from 'antd';
import { Wallet } from 'lucide-react';
import api from '../../../../lib/api';
import { useDataScope } from '../../../../shared/contexts/DataScopeContext';

interface BillingGapTop {
  resource_id: string;
  product_code: string;
  product_name: string;
  amount: string;
  org_id: string;
}

interface BillingData {
  available: boolean;
  reason: string | null;
  generatedAt: string;
  cached: boolean;
  scope: { mode: 'all' | 'org'; orgId?: string };
  from: string | null;
  to: string | null;
  org: string | null;
  rows: number;
  amount: string;
  currency: string;
  by_org: Array<Record<string, unknown>>;
  by_product: Array<Record<string, unknown>>;
  by_date: Array<Record<string, unknown>>;
  gaps: {
    available: boolean;
    reason: string | null;
    amount: string;
    count: number;
    truncated: boolean;
    top: BillingGapTop[];
  };
  warnings: string[];
}

function money(value: unknown, currency = 'CNY'): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${currency === 'CNY' ? '¥' : `${currency} `}${n.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback;
}

export default function BillingCard() {
  const { orgId } = useDataScope();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['billing', orgId || 'all'],
    queryFn: () =>
      api
        .get('/reports/billing', { params: orgId ? { org: orgId } : undefined })
        .then((r) => r.data as BillingData),
    staleTime: 60_000,
  });

  if (isLoading) {
    return <div className="py-8 text-center"><Spin size="small" /></div>;
  }
  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="账单加载失败"
        description={(error as Error)?.message || '接口无返回'}
      />
    );
  }
  if (!data) return null;
  if (!data.available) {
    return <Alert type="warning" showIcon message="账单不可用" description={data.reason || 'cipipe 账单接口未返回数据'} />;
  }
  if (data.rows === 0) {
    return (
      <div>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={data.scope.mode === 'org' ? '该租户未接入账单' : '尚未采集到云账单'}
        />
        <p className="text-xs text-text-secondary mt-2">
          账单由 cipipe 采集；未接入时不显示 0 或空图。
        </p>
      </div>
    );
  }

  const currency = data.currency || 'CNY';
  const products = [...data.by_product]
    .sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0))
    .slice(0, 5);
  const maxProduct = Math.max(...products.map((p) => Number(p.amount ?? 0)), 1);

  const dates = data.by_date
    .map((d) => ({
      label: text(d.period, text(d.date, '')),
      amount: Number(d.amount ?? 0),
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
    .slice(-14);
  const maxDate = Math.max(...dates.map((d) => d.amount), 1);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Wallet className="w-4 h-4 text-blue-500" />
          <Statistic
            title="总金额（原始账单）"
            value={Number(data.amount)}
            precision={2}
            prefix={currency === 'CNY' ? '¥' : `${currency} `}
            valueStyle={{ fontSize: 20 }}
          />
        </div>
        <div className="text-xs text-text-secondary text-right">
          <div>{data.rows} 行 · {currency}</div>
          <div>{data.from || '—'} ~ {data.to || '—'}</div>
          {data.cached && <div className="text-text-tertiary">5 分钟缓存</div>}
        </div>
      </div>

      <div>
        <div className="text-xs font-medium text-text-primary mb-1">Top 产品（前 5）</div>
        <div className="space-y-1.5">
          {products.map((p) => {
            const name = text(p.product_name, text(p.product_code, '未知产品'));
            const amount = Number(p.amount ?? 0);
            return (
              <div key={text(p.product_code, name)}>
                <div className="flex justify-between text-[11px] text-text-secondary">
                  <span className="truncate mr-2">{name}</span>
                  <span className="whitespace-nowrap">{money(amount, currency)}</span>
                </div>
                <Progress percent={Math.round((amount / maxProduct) * 100)} showInfo={false} size="small" />
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-xs font-medium text-text-primary mb-1">按日趋势</div>
        {dates.length === 0 ? (
          <p className="text-xs text-text-tertiary">cipipe 未返回按日汇总</p>
        ) : (
          <div className="flex items-end gap-1.5 h-24">
            {dates.map((d) => (
              <div key={d.label} className="flex-1 flex flex-col items-center justify-end h-full" title={`${d.label}：${money(d.amount, currency)}`}>
                <div
                  className="w-full bg-blue-500/60 rounded-t"
                  style={{ height: `${Math.max(4, Math.round((d.amount / maxDate) * 100))}%` }}
                />
                <span className="text-[9px] text-text-tertiary mt-1 whitespace-nowrap">{d.label.slice(5)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-border/60 pt-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-text-primary">未关联资源的账单</span>
          <Tag color={data.gaps.available ? 'orange' : 'default'}>
            {data.gaps.available ? `${data.gaps.count} 条` : '未获取'}
          </Tag>
        </div>
        {!data.gaps.available ? (
          <p className="text-[11px] text-text-tertiary mt-1">{data.gaps.reason || 'cipipe 未返回未关联资源'}</p>
        ) : (
          <>
            <p className="text-[11px] text-text-secondary mt-1">
              金额 {money(data.gaps.amount, currency)}
              {data.gaps.truncated ? '（最多前 1000 条，可能不完整）' : ''}
            </p>
            <div className="mt-1 space-y-0.5">
              {data.gaps.top.map((g) => (
                <div key={`${g.product_code}:${g.resource_id}`} className="flex justify-between gap-2 text-[11px]">
                  <span className="text-text-secondary truncate" title={g.resource_id}>
                    {g.product_name || g.product_code} · <span className="font-mono">{g.resource_id.slice(0, 18)}</span>
                  </span>
                  <span className="text-text-primary whitespace-nowrap">{money(g.amount, currency)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {data.warnings.length > 0 && (
        <div className="text-[11px] text-yellow-500 space-y-0.5">
          {data.warnings.map((w) => <div key={w}>· {w}</div>)}
        </div>
      )}

      <p className="text-[11px] text-text-tertiary border-t border-border/60 pt-2">
        账单 T+1，金额为原始账单口径（应付/实付以 cipipe 为准）；本页不做分摊、单位成本或预测。
      </p>
    </div>
  );
}
