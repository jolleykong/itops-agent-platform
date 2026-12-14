import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Empty, Progress, Segmented, Spin, Statistic, Tag } from 'antd';
import { ChevronDown, ChevronRight, Wallet } from 'lucide-react';
import api from '../../../../lib/api';
import { useDataScope } from '../../../../shared/contexts/DataScopeContext';

interface BillingGapTop {
  resource_id: string;
  product_code: string;
  product_name: string;
  amount: string;
  org_id: string;
}

interface BillingCurrencyTotal {
  currency: string;
  amount: string;
  rows: number;
}

interface BillingBySource {
  source_id: string;
  provider: string;
  account: string;
  region: string;
  currency: string;
  amount: string;
  rows: number;
}

interface BillingCoverageBySource {
  source_id: string;
  coverage: string;
  currency: string;
  amount: string;
  rows: number;
  percent: number;
}

interface BillingCoverageBucket {
  key: string;
  amount: string;
  rows: number;
  percent: number;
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
  source: string | null;
  sourceStatus: 'none' | 'ok' | 'empty' | 'unknown';
  rows: number;
  amount: string;
  currency: string;
  currencies: BillingCurrencyTotal[];
  bySource: BillingBySource[];
  by_org: Array<Record<string, unknown>>;
  by_product: Array<Record<string, unknown>>;
  by_date: Array<Record<string, unknown>>;
  coverage: {
    available: boolean;
    reason: string | null;
    totalAmount: string;
    currency: string;
    buckets: BillingCoverageBucket[];
    bySource?: BillingCoverageBySource[];
  };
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

interface BillingFactsData {
  available: boolean;
  reason: string | null;
  warning: string | null;
  product_code: string;
  total: number;
  truncated: boolean;
  items: Array<{
    resource_id: string;
    product_code: string;
    product_name: string;
    amount: string;
    rows: number;
    period_from: string;
    period_to: string;
  }>;
}

const COVERAGE_LABELS: Record<string, { label: string; color: string }> = {
  mapped: { label: '已建档资产', color: '#22c55e' },
  asset_uncollected: { label: '未建档资产', color: '#f59e0b' },
  service: { label: '服务类', color: '#3b82f6' },
  no_resource: { label: '无资源实例', color: '#94a3b8' },
  unmatched: { label: '未匹配', color: '#ef4444' },
};

function money(value: unknown, currency = 'CNY'): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const prefix = currency === 'CNY' ? '¥' : `${currency} `;
  return `${prefix}${n.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback;
}

export default function BillingCard() {
  const { orgId } = useDataScope();
  const [selectedProduct, setSelectedProduct] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'source' | 'org'>('org');
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['billing', orgId || 'all', sourceFilter || 'all'],
    queryFn: () =>
      api
        .get('/reports/billing', {
          params: {
            ...(orgId ? { org: orgId } : {}),
            ...(sourceFilter ? { source: sourceFilter } : {}),
          },
        })
        .then((r) => r.data as BillingData),
    staleTime: 60_000,
  });

  const { data: facts, isFetching: factsLoading } = useQuery({
    queryKey: ['billing-facts', orgId || 'all', sourceFilter || 'all', selectedProduct],
    queryFn: () =>
      api
        .get('/reports/billing/facts', {
          params: {
            product_code: selectedProduct,
            limit: 20,
            ...(orgId ? { org: orgId } : {}),
            ...(sourceFilter ? { source: sourceFilter } : {}),
          },
        })
        .then((r) => r.data as BillingFactsData),
    enabled: !!selectedProduct,
    staleTime: 60_000,
  });

  const toolbar = (
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <Segmented
        size="small"
        value={viewMode}
        onChange={(v) => setViewMode(v as 'source' | 'org')}
        options={[
          { label: '按数据源', value: 'source' },
          { label: '组织聚合', value: 'org' },
        ]}
      />
      {sourceFilter && (
        <button
          type="button"
          onClick={() => {
            setSourceFilter(null);
            setSelectedProduct(null);
          }}
          className="text-[11px] px-2 py-1 rounded border border-border/60 text-text-secondary hover:text-text-primary"
        >
          清除筛选：{sourceFilter}
        </button>
      )}
    </div>
  );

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
    const emptyText = sourceFilter
      ? data.sourceStatus === 'unknown'
        ? `数据源 ${sourceFilter} 不存在或无权访问，请检查源 ID`
        : `数据源 ${sourceFilter} 在所选时间窗没有账单`
      : data.scope.mode === 'org'
        ? '该租户未接入账单'
        : '尚未采集到云账单';
    return (
      <div className="space-y-3">
        {toolbar}
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
        <p className="text-xs text-text-secondary mt-2">
          {sourceFilter
            ? '可清除筛选查看组织全部数据源；源 ID 来自 cipipe 数据源配置。'
            : '账单由 cipipe 采集；未接入时不显示 0 或空图。'}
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

  const sourceCurrencyTotals = new Map<string, number>();
  for (const s of data.bySource) {
    sourceCurrencyTotals.set(s.currency, (sourceCurrencyTotals.get(s.currency) || 0) + Number(s.amount || 0));
  }

  return (
    <div className="space-y-3">
      {toolbar}
      <div className="flex items-start justify-between gap-2 flex-wrap">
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
        <div className="text-xs text-text-secondary text-right space-y-1">
          <div className="flex items-center gap-1 justify-end">
            <Tag color={data.scope.mode === 'org' ? 'blue' : 'purple'}>
              {data.scope.mode === 'org' ? '本组织' : 'ALL（管理视角）'}
            </Tag>
            {sourceFilter && <Tag color="cyan">源：{sourceFilter}</Tag>}
            {data.cached && <span className="text-text-tertiary">缓存</span>}
          </div>
          <div>{data.rows} 行 · {currency}</div>
          <div>{data.from || '—'} ~ {data.to || '—'}</div>
        </div>
      </div>

      {data.currencies.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {data.currencies.map((c) => (
            <Tag key={c.currency}>{c.currency}：{money(c.amount, c.currency)}</Tag>
          ))}
        </div>
      )}

      {viewMode === 'source' ? (
        <div>
          <div className="text-xs font-medium text-text-primary mb-1">
            按数据源<span className="text-[10px] text-text-tertiary ml-1">同币种内占比</span>
          </div>
          {data.bySource.length === 0 ? (
            <p className="text-[11px] text-text-tertiary">当前筛选下没有数据源汇总</p>
          ) : (
            <div className="space-y-1.5">
              {data.bySource.map((s) => {
                const total = sourceCurrencyTotals.get(s.currency) || 0;
                const pct = total > 0 ? (Number(s.amount || 0) / total) * 100 : 0;
                const active = sourceFilter === s.source_id;
                return (
                  <button
                    key={`${s.source_id}:${s.currency}`}
                    type="button"
                    onClick={() => {
                      setSourceFilter(s.source_id);
                      setSelectedProduct(null);
                    }}
                    className={`w-full text-left rounded border px-2 py-1.5 transition-colors ${
                      active
                        ? 'border-blue-500/60 bg-blue-500/10'
                        : 'border-border/60 hover:border-blue-500/40'
                    }`}
                    title={`${s.provider || s.source_id} / ${s.account || '—'} / ${s.region || '—'}`}
                  >
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="truncate">
                        <span className="font-mono">{s.source_id}</span>
                        <span className="text-text-tertiary"> · {s.account || '—'} · {s.region || '—'}</span>
                      </span>
                      <span className="text-text-primary whitespace-nowrap">{money(s.amount, s.currency)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[10px] text-text-tertiary mt-0.5">
                      <span>{s.rows} 行 · {s.currency}</span>
                      <span>{pct.toFixed(1)}%</span>
                    </div>
                    <Progress percent={Math.min(100, pct)} showInfo={false} size="small" />
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-[10px] text-text-tertiary mt-1">
            点击任一源只看该源；占比按同币种内计算，不跨币种相加。
          </p>
        </div>
      ) : (
        <>
      <div>
        <div className="text-xs font-medium text-text-primary mb-1">资产关联度</div>
        {!data.coverage.available ? (
          <p className="text-[11px] text-text-tertiary">{data.coverage.reason || 'cipipe 未返回关联度统计'}</p>
        ) : (
          <div className="space-y-1">
            {data.coverage.buckets.map((b) => {
              const meta = COVERAGE_LABELS[b.key] || { label: b.key, color: '#94a3b8' };
              return (
                <div key={b.key}>
                  <div className="flex justify-between text-[11px] text-text-secondary">
                    <span>{meta.label}</span>
                    <span>{money(b.amount, data.coverage.currency)} · {b.percent}%</span>
                  </div>
                  <Progress
                    percent={Math.min(100, b.percent)}
                    showInfo={false}
                    size="small"
                    strokeColor={meta.color}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <div className="text-xs font-medium text-text-primary mb-1">
          Top 产品（前 5）<span className="text-[10px] text-text-tertiary ml-1">点击查看 Top 资源</span>
        </div>
        <div className="space-y-1.5">
          {products.map((p) => {
            const code = text(p.product_code, text(p.product_name, ''));
            const name = text(p.product_name, text(p.product_code, '未知产品'));
            const amount = Number(p.amount ?? 0);
            const expanded = selectedProduct === code;
            return (
              <div key={code || name}>
                <button
                  type="button"
                  onClick={() => setSelectedProduct(expanded ? null : code)}
                  className="w-full text-left"
                >
                  <div className="flex justify-between text-[11px] text-text-secondary">
                    <span className="truncate mr-2 flex items-center gap-1">
                      {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                      {name}
                    </span>
                    <span className="whitespace-nowrap">{money(amount, currency)}</span>
                  </div>
                  <Progress percent={Math.round((amount / maxProduct) * 100)} showInfo={false} size="small" />
                </button>
                {expanded && (
                  <div className="ml-4 mt-1 mb-2 border-l border-border/60 pl-2">
                    {factsLoading ? (
                      <Spin size="small" />
                    ) : !facts?.available ? (
                      <p className="text-[11px] text-text-tertiary">{facts?.reason || '明细未取到'}</p>
                    ) : facts.items.length === 0 ? (
                      <p className="text-[11px] text-text-tertiary">该产品没有资源明细</p>
                    ) : (
                      <div className="space-y-0.5">
                        {facts.items.map((f) => (
                          <div key={f.resource_id} className="flex justify-between gap-2 text-[11px]">
                            <span className="text-text-secondary truncate font-mono" title={f.resource_id}>
                              {f.resource_id || '无资源 ID'}
                            </span>
                            <span className="text-text-primary whitespace-nowrap">{money(f.amount, currency)}</span>
                          </div>
                        ))}
                        {facts.truncated && (
                          <p className="text-[10px] text-yellow-500">仅聚合最多 2000 行明细，可能不完整</p>
                        )}
                        {facts.warning && (
                          <p className="text-[10px] text-yellow-500">{facts.warning}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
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
        </>
      )}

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
