/** 账单字段归一（cipipe 0.9 契约，2026-12-11） */

import type {
  BillingBySource,
  BillingCoverageBySource,
  BillingCoverageSection,
  BillingCurrencyTotal,
  BillingGapsSection,
  BillingQuery,
  BillingResult,
} from './billingTypes';

export function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback;
}

/** 从聚合项里取指定币种金额：兼容 amount / amounts[币种] / amount_cny / CNY */
function amountOf(item: Record<string, unknown>, currency: string): number {
  const itemCurrency = text(item.currency).toUpperCase();
  if (itemCurrency && itemCurrency !== 'MIXED' && itemCurrency !== currency.toUpperCase()) return 0;
  if (item.amount !== undefined) return num(item.amount);
  const amounts = item.amounts;
  if (amounts && typeof amounts === 'object') {
    const map = amounts as Record<string, unknown>;
    const key = Object.keys(map).find((k) => k.toUpperCase() === currency.toUpperCase());
    if (key) return num(map[key]);
  }
  return num(item[`amount_${currency.toLowerCase()}`] ?? item[currency] ?? item[currency.toLowerCase()]);
}

export function normalizeCurrencies(summary: {
  currency?: string;
  amount?: string;
  rows?: number;
  by_currency?: Array<Record<string, unknown>>;
}): BillingCurrencyTotal[] {
  const fromList = (summary.by_currency || [])
    .map((c) => ({
      currency: text(c.currency, text(summary.currency, 'CNY')).toUpperCase(),
      amount: String(c.amount ?? '0'),
      rows: num(c.rows),
    }))
    .filter((c) => c.currency && c.currency !== 'MIXED');
  if (fromList.length > 0) return fromList.sort((a, b) => num(b.amount) - num(a.amount));
  return [{
    currency: text(summary.currency, 'CNY').toUpperCase(),
    amount: String(summary.amount ?? '0'),
    rows: num(summary.rows),
  }];
}

export function normalizeBreakdown(
  list: Array<Record<string, unknown>> | undefined,
  currency: string,
): Array<Record<string, unknown>> {
  return (list || [])
    .filter((item) => {
      const c = text(item.currency).toUpperCase();
      return !c || c === 'MIXED' || c === currency.toUpperCase();
    })
    .map((item) => ({ ...item, amount: String(amountOf(item, currency)) }));
}

/** 按源汇总：保留多币种，不做跨币种合计。 */
export function normalizeBySource(
  list: Array<Record<string, unknown>> | undefined,
): BillingBySource[] {
  return (list || [])
    .map((item) => ({
      source_id: text(item.source_id),
      provider: text(item.provider),
      account: text(item.account),
      region: text(item.region),
      currency: text(item.currency, 'CNY').toUpperCase(),
      amount: String(item.amount ?? '0'),
      rows: num(item.rows),
    }))
    .filter((item) => item.source_id)
    .sort((a, b) => a.currency.localeCompare(b.currency) || num(b.amount) - num(a.amount));
}

function normalizeCoverageBySource(
  list: Array<Record<string, unknown>> | undefined,
  currency: string,
): BillingCoverageBySource[] {
  return (list || [])
    .map((item) => ({
      source_id: text(item.source_id),
      coverage: text(item.coverage, 'unknown'),
      currency: text(item.currency, 'CNY').toUpperCase(),
      amount: String(item.amount ?? '0'),
      rows: num(item.rows),
      percent: num(item.ratio_percent),
    }))
    .filter((item) => item.source_id && item.currency === currency.toUpperCase());
}

export function normalizeCoverage(
  raw: Array<Record<string, unknown>>,
  currency: string,
  bySourceRaw?: Array<Record<string, unknown>>,
): BillingCoverageSection {
  const buckets = raw
    .map((item) => {
      const key = text(item.coverage, text(item.key, text(item.status, 'unknown')));
      return { key, amount: amountOf(item, currency), rows: num(item.rows) };
    })
    .filter((b) => b.key);
  const total = buckets.reduce((sum, b) => sum + b.amount, 0);
  return {
    available: buckets.length > 0,
    reason: buckets.length > 0 ? null : 'cipipe 未返回关联度统计',
    totalAmount: total.toFixed(2),
    currency,
    buckets: buckets
      .map((b) => ({ ...b, amount: b.amount.toFixed(2), percent: total > 0 ? Math.round((b.amount / total) * 1000) / 10 : 0 }))
      .sort((a, b) => num(b.amount) - num(a.amount)),
    bySource: normalizeCoverageBySource(bySourceRaw, currency),
  };
}

export function emptyCoverage(reason: string | null, currency: string): BillingCoverageSection {
  return { available: false, reason, totalAmount: '0', currency, buckets: [], bySource: [] };
}

export function emptyGaps(reason: string | null): BillingGapsSection {
  return { available: false, reason, amount: '0', count: 0, truncated: false, top: [] };
}

export function unavailable(reason: string, query: BillingQuery): BillingResult {
  return {
    available: false,
    reason,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: query.org ? { mode: 'org', orgId: query.org } : { mode: 'all' },
    from: query.from || null,
    to: query.to || null,
    org: query.org || null,
    source: query.source || null,
    sourceStatus: query.source ? 'unknown' : 'none',
    rows: 0,
    amount: '0',
    currency: 'CNY',
    currencies: [],
    bySource: [],
    by_org: [],
    by_product: [],
    by_date: [],
    coverage: emptyCoverage(null, 'CNY'),
    gaps: emptyGaps(null),
    warnings: [],
  };
}
