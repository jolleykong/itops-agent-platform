/**
 * 管理驾驶舱 · 云账单读模型（2026-12-11）
 *
 * 数据源：cipipe 新契约 /api/v1/billing/*（cipipe 0.9.0），旧 /api/v1/cmdb/billing/* 回退。
 * - 只透传原始账单口径，不做分摊、预算、单位成本或预测；
 * - 5 分钟进程内缓存，key = scope + date_from + date_to；
 * - cipipe 不可用返回 available:false + reason，不返回 0 假数据。
 *
 * 旧口径说明：/cost-analysis 的容器/VM 资源折算未改，仍按旧费率估算，待报告层切换后废弃。
 */

import {
  billingSummary,
  billingCoverage,
  billingGaps,
  billingFacts,
} from '../../cipipe/services/cipipeClient';
import type {
  CipipeBillingGap,
  CipipeBillingFact,
} from '../../cipipe/services/cipipeClient';
import { logger } from '../../../utils/logger';

const CACHE_TTL_MS = 5 * 60 * 1000;
const GAPS_LIMIT = 1000;
const GAP_TOP_N = 3;
const FACTS_LIMIT = 1000;

export interface BillingGapTop {
  resource_id: string;
  product_code: string;
  product_name: string;
  amount: string;
  org_id: string;
}

export interface BillingGapsSection {
  available: boolean;
  reason: string | null;
  amount: string;
  count: number;
  truncated: boolean;
  top: BillingGapTop[];
}

export interface BillingCurrencyTotal {
  currency: string;
  amount: string;
  rows: number;
}

export interface BillingCoverageBucket {
  key: string;
  amount: string;
  rows: number;
  percent: number;
}

export interface BillingCoverageSection {
  available: boolean;
  reason: string | null;
  totalAmount: string;
  currency: string;
  buckets: BillingCoverageBucket[];
}

export interface BillingResult {
  available: boolean;
  reason: string | null;
  generatedAt: string;
  cached: boolean;
  scope: { mode: 'all' | 'org'; orgId?: string };
  endpoint: 'v2' | 'legacy';
  from: string | null;
  to: string | null;
  org: string | null;
  rows: number;
  amount: string;
  currency: string;
  currencies: BillingCurrencyTotal[];
  by_org: Array<Record<string, unknown>>;
  by_product: Array<Record<string, unknown>>;
  by_date: Array<Record<string, unknown>>;
  coverage: BillingCoverageSection;
  gaps: BillingGapsSection;
  warnings: string[];
}

export interface BillingQuery {
  org?: string;
  from?: string;
  to?: string;
  force?: boolean;
}

export interface BillingFactsResult {
  available: boolean;
  reason: string | null;
  endpoint: 'v2' | 'legacy';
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

interface CacheEntry {
  at: number;
  data: BillingResult;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<BillingResult>>();

function cacheKey(query: BillingQuery): string {
  return `${query.org || 'all'}|${query.from || '-'}|${query.to || '-'}`;
}

function num(value: unknown): number {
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

function normalizeCurrencies(summary: {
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

function primaryCurrency(currencies: BillingCurrencyTotal[], fallback?: string): BillingCurrencyTotal {
  return currencies[0] || { currency: text(fallback, 'CNY').toUpperCase(), amount: '0', rows: 0 };
}

function normalizeBreakdown(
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

function normalizeCoverage(
  raw: Array<Record<string, unknown>>,
  currency: string,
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
  };
}

function emptyCoverage(reason: string | null, currency: string): BillingCoverageSection {
  return { available: false, reason, totalAmount: '0', currency, buckets: [] };
}

function emptyGaps(reason: string | null): BillingGapsSection {
  return { available: false, reason, amount: '0', count: 0, truncated: false, top: [] };
}

function unavailable(reason: string, query: BillingQuery): BillingResult {
  return {
    available: false,
    reason,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: query.org ? { mode: 'org', orgId: query.org } : { mode: 'all' },
    endpoint: 'v2',
    from: query.from || null,
    to: query.to || null,
    org: query.org || null,
    rows: 0,
    amount: '0',
    currency: 'CNY',
    currencies: [],
    by_org: [],
    by_product: [],
    by_date: [],
    coverage: emptyCoverage(null, 'CNY'),
    gaps: emptyGaps(null),
    warnings: [],
  };
}

async function compute(query: BillingQuery): Promise<BillingResult> {
  const [summaryRes, coverageRes, gapsRes] = await Promise.all([
    billingSummary({ org: query.org, from: query.from, to: query.to }),
    billingCoverage({ org: query.org, from: query.from, to: query.to }),
    billingGaps({
      limit: GAPS_LIMIT,
      group: 'resource',
      coverage: 'asset_uncollected',
      org: query.org,
      from: query.from,
      to: query.to,
    }),
  ]);

  if (!summaryRes.ok) {
    return unavailable(summaryRes.error || 'cipipe 账单接口请求失败', query);
  }
  const summary = summaryRes.data;
  if (!summary?.ok) {
    return unavailable('cipipe 账单接口返回失败', query);
  }

  const warnings: string[] = [];
  const currencies = normalizeCurrencies(summary);
  const primary = primaryCurrency(currencies, summary.currency);
  if (currencies.length > 1) {
    warnings.push(`多币种：图表按主币种 ${primary.currency} 展示，分币种合计见上方列表。`);
  }

  // 关联度：优先新 /billing/coverage；404/网络失败时回退 summary.by_coverage。
  let coverage = emptyCoverage(null, primary.currency);
  if (coverageRes.ok && coverageRes.data?.ok) {
    const raw = coverageRes.data.by_coverage || coverageRes.data.coverage || coverageRes.data.items || [];
    coverage = normalizeCoverage(raw, primary.currency);
  } else if (coverageRes.status !== 403 && summary.by_coverage?.length) {
    coverage = normalizeCoverage(summary.by_coverage, primary.currency);
  } else {
    coverage = emptyCoverage(coverageRes.error || 'cipipe 未返回关联度统计', primary.currency);
    warnings.push('关联度统计未取到，账单汇总仍可用。');
  }

  // 未关联资源：新/旧 /billing/gaps，group=resource + asset_uncollected。
  let gaps = emptyGaps(null);
  if (!gapsRes.ok || !gapsRes.data?.ok) {
    gaps = emptyGaps(gapsRes.error || 'cipipe 未返回未关联资源');
    warnings.push('未关联资源清单未获取，账单汇总仍可用。');
  } else {
    const allItems = (gapsRes.data.items || []) as CipipeBillingGap[];
    const filtered = query.org
      ? allItems.filter((item) => !item.org_id || item.org_id === query.org)
      : allItems;
    const amount = filtered.reduce((sum, item) => sum + num(item.amount), 0);
    const top = [...filtered]
      .sort((a, b) => num(b.amount) - num(a.amount))
      .slice(0, GAP_TOP_N)
      .map((item) => ({
        resource_id: item.resource_id || '',
        product_code: item.product_code || '',
        product_name: item.product_name || item.product_code || '',
        amount: String(item.amount ?? '0'),
        org_id: item.org_id || '',
      }));
    const truncated = allItems.length >= GAPS_LIMIT;
    gaps = { available: true, reason: null, amount: amount.toFixed(2), count: filtered.length, truncated, top };
    if (truncated) warnings.push(`未关联资源最多取前 ${GAPS_LIMIT} 条，金额可能不完整。`);
  }

  const result: BillingResult = {
    available: true,
    reason: null,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: query.org ? { mode: 'org', orgId: query.org } : { mode: 'all' },
    endpoint: summaryRes.endpoint || 'v2',
    from: summary.from || summary.date_from || query.from || null,
    to: summary.to || summary.date_to || query.to || null,
    org: summary.org || query.org || null,
    rows: num(summary.rows),
    amount: primary.amount,
    currency: primary.currency,
    currencies,
    by_org: normalizeBreakdown(summary.by_org, primary.currency),
    by_product: normalizeBreakdown(summary.by_product, primary.currency),
    by_date: normalizeBreakdown(summary.by_date, primary.currency),
    coverage,
    gaps,
    warnings,
  };

  logger.info(
    `billing[${query.org || 'all'}] ${result.from}~${result.to} endpoint=${result.endpoint}: rows=${result.rows} amount=${result.amount} ${result.currency} coverage=${coverage.buckets.length} gaps=${gaps.count}`,
  );
  return result;
}

/** 读取账单汇总；5 分钟内同 scope/时间窗复用缓存，失败不缓存。 */
export async function getBilling(query: BillingQuery = {}): Promise<BillingResult> {
  const key = cacheKey(query);
  const hit = cache.get(key);
  if (!query.force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.data, cached: true };
  }
  const running = inflight.get(key);
  if (running) return running;

  const p = compute(query)
    .then((data) => {
      if (data.available) cache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** 产品下钻：按资源聚合 amount，Top N；新端点直查 product_code，旧端点取 1000 行后本地过滤。 */
export async function getBillingFacts(query: {
  org?: string;
  from?: string;
  to?: string;
  productCode?: string;
  limit?: number;
  force?: boolean;
}): Promise<BillingFactsResult> {
  const productCode = (query.productCode || '').trim();
  if (!productCode) {
    return { available: false, reason: '缺少 product_code', endpoint: 'v2', product_code: '', total: 0, truncated: false, items: [] };
  }
  const limit = Math.max(1, Math.min(50, Number(query.limit) || 20));
  const res = await billingFacts({
    org: query.org,
    from: query.from,
    to: query.to,
    productCode,
    limit: FACTS_LIMIT,
    offset: 0,
  });
  if (!res.ok || !res.data?.ok) {
    return {
      available: false,
      reason: res.error || 'cipipe 账单明细接口未返回',
      endpoint: res.endpoint || 'v2',
      product_code: productCode,
      total: 0,
      truncated: false,
      items: [],
    };
  }
  const facts = (res.data.items || []) as CipipeBillingFact[];
  const filtered = facts.filter((f) => {
    if (res.endpoint === 'legacy' && productCode && f.product_code !== productCode) return false;
    if (query.org && f.org_id && f.org_id !== query.org) return false;
    if (query.from && f.period && f.period < query.from) return false;
    if (query.to && f.period && f.period > query.to) return false;
    return true;
  });
  const byResource = new Map<string, { product_name: string; amount: number; rows: number; from: string; to: string }>();
  for (const f of filtered) {
    const key = f.resource_id || `fact-${f.id ?? Math.random()}`;
    const cur = byResource.get(key) || {
      product_name: f.product_name || f.product_code || productCode,
      amount: 0,
      rows: 0,
      from: f.period || '',
      to: f.period || '',
    };
    cur.amount += num(f.amount);
    cur.rows += 1;
    if (f.period && (!cur.from || f.period < cur.from)) cur.from = f.period;
    if (f.period && (!cur.to || f.period > cur.to)) cur.to = f.period;
    byResource.set(key, cur);
  }
  const items = [...byResource.entries()]
    .map(([resourceId, v]) => ({
      resource_id: resourceId,
      product_code: productCode,
      product_name: v.product_name,
      amount: v.amount.toFixed(2),
      rows: v.rows,
      period_from: v.from,
      period_to: v.to,
    }))
    .sort((a, b) => num(b.amount) - num(a.amount))
    .slice(0, limit);

  return {
    available: true,
    reason: null,
    endpoint: res.endpoint || 'v2',
    product_code: productCode,
    total: byResource.size,
    truncated: res.endpoint === 'legacy' && facts.length >= FACTS_LIMIT,
    items,
  };
}
