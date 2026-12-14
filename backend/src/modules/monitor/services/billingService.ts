/**
 * 管理驾驶舱 · 云账单读模型（2026-12-11）
 *
 * 数据源：cipipe /api/v1/billing/{summary,coverage,gaps,facts}（0.9 单路径）。
 * - 只透传原始账单口径，不做分摊、预算、单位成本或预测；
 * - 60 秒进程内缓存，key = scope + date_from + date_to；
 * - cipipe 不可用返回 available:false + reason，不返回 0 假数据。
 *
 * 旧口径说明：/cost-analysis 的容器/VM 资源折算未改，仍按旧费率估算，待报告层切换后废弃。
 */

import {
  billingSummary,
  billingCoverage,
  billingGaps,
  billingFacts,
  listCipipeDataSources,
} from '../../cipipe/services/cipipeClient';
import type { CipipeBillingGap, CipipeBillingFact } from '../../cipipe/services/cipipeClient';
import { logger } from '../../../utils/logger';
import {
  emptyCoverage,
  emptyGaps,
  normalizeBreakdown,
  normalizeBySource,
  normalizeCoverage,
  normalizeCurrencies,
  num,
  unavailable,
} from './billingNormalize';
import type {
  BillingFactsResult,
  BillingQuery,
  BillingResult,
} from './billingTypes';

export type {
  BillingCoverageBucket,
  BillingCoverageSection,
  BillingCurrencyTotal,
  BillingFactsResult,
  BillingGapTop,
  BillingGapsSection,
  BillingQuery,
  BillingResult,
} from './billingTypes';

const CACHE_TTL_MS = 60 * 1000;
const GAPS_LIMIT = 1000;
const GAP_TOP_N = 3;
const FACTS_PAGE_LIMIT = 500;
const FACTS_MAX_ROWS = 2000;

interface CacheEntry {
  at: number;
  data: BillingResult;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<BillingResult>>();

function cacheKey(query: BillingQuery): string {
  return `${query.org || 'all'}|${query.source || 'all'}|${query.from || '-'}|${query.to || '-'}`;
}

async function compute(query: BillingQuery): Promise<BillingResult> {
  const dateFrom = query.from;
  const dateTo = query.to;
  const source = query.source?.trim() || undefined;
  const [summaryRes, coverageRes, gapsRes] = await Promise.all([
    billingSummary({ org: query.org, dateFrom, dateTo, source }),
    billingCoverage({ org: query.org, dateFrom, dateTo, source }),
    billingGaps({
      limit: GAPS_LIMIT,
      group: 'resource',
      coverage: 'asset_uncollected',
      org: query.org,
      dateFrom,
      dateTo,
      source,
    }),
  ]);

  if (!summaryRes.ok) return unavailable(summaryRes.error || 'cipipe 账单接口请求失败', query);
  const summary = summaryRes.data;
  if (!summary?.ok) return unavailable('cipipe 账单接口返回失败', query);

  const warnings: string[] = [];
  const currencies = normalizeCurrencies(summary);
  const primary = currencies[0] || { currency: (summary.currency || 'CNY').toUpperCase(), amount: '0', rows: 0 };
  if (currencies.length > 1) {
    warnings.push(`多币种：图表按主币种 ${primary.currency} 展示，分币种合计见上方列表。`);
  }

  // 源筛选为空时区分“源存在但窗口内无账单”和“源不存在/无权”。
  // 只在空结果时多查一次 /datasource，避免正常路径增加延迟。
  let sourceStatus: BillingResult['sourceStatus'] = source ? (num(summary.rows) > 0 ? 'ok' : 'empty') : 'none';
  if (source && num(summary.rows) === 0) {
    const wanted = source.split(',').map((s) => s.trim()).filter(Boolean);
    const listRes = await listCipipeDataSources();
    if (listRes.ok && listRes.data?.ok) {
      const items = listRes.data.items || [];
      const missing = wanted.some((id) => !items.some((it) =>
        it.id === id && (!query.org || !it.org_id || it.org_id === query.org)));
      sourceStatus = missing ? 'unknown' : 'empty';
    } else {
      sourceStatus = 'unknown';
      warnings.push('无法确认数据源是否存在，空结果可能来自源不存在或该时间窗无账单。');
    }
  }

  let coverage = emptyCoverage(null, primary.currency);
  if (coverageRes.ok && coverageRes.data?.ok) {
    const raw = coverageRes.data.by_coverage || coverageRes.data.coverage || coverageRes.data.items || [];
    coverage = normalizeCoverage(raw, primary.currency, coverageRes.data.by_source);
  } else if (coverageRes.status !== 403 && summary.by_coverage?.length) {
    coverage = normalizeCoverage(summary.by_coverage, primary.currency);
  } else {
    coverage = emptyCoverage(coverageRes.error || 'cipipe 未返回关联度统计', primary.currency);
    warnings.push('关联度统计未取到，账单汇总仍可用。');
  }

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
    from: summary.date_from || summary.from || dateFrom || null,
    to: summary.date_to || summary.to || dateTo || null,
    org: summary.org || query.org || null,
    source: source || null,
    sourceStatus,
    rows: num(summary.rows),
    amount: primary.amount,
    currency: primary.currency,
    currencies,
    bySource: normalizeBySource(summary.by_source),
    by_org: normalizeBreakdown(summary.by_org, primary.currency),
    by_product: normalizeBreakdown(summary.by_product, primary.currency),
    by_date: normalizeBreakdown(summary.by_date, primary.currency),
    coverage,
    gaps,
    warnings,
  };

  logger.info(
    `billing[${query.org || 'all'}] ${result.from}~${result.to}: rows=${result.rows} amount=${result.amount} ${result.currency} coverage=${coverage.buckets.length} gaps=${gaps.count}`,
  );
  return result;
}

/** 读取账单汇总；60 秒内同 scope/时间窗复用缓存，失败不缓存。 */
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

/**
 * 产品下钻：按 cipipe facts 的 500 行硬上限分页循环，直到短页；
 * 最多取 2000 行，触顶标记 truncated。
 */
export async function getBillingFacts(query: {
  org?: string;
  from?: string;
  to?: string;
  source?: string;
  productCode?: string;
  limit?: number;
}): Promise<BillingFactsResult> {
  const productCode = (query.productCode || '').trim();
  if (!productCode) {
    return { available: false, reason: '缺少 product_code', warning: null, product_code: '', total: 0, truncated: false, items: [] };
  }
  const limit = Math.max(1, Math.min(50, Number(query.limit) || 20));
  const facts: CipipeBillingFact[] = [];
  let offset = 0;
  let truncated = false;
  let warning: string | null = null;

  while (facts.length < FACTS_MAX_ROWS) {
    const res = await billingFacts({
      org: query.org,
      dateFrom: query.from,
      dateTo: query.to,
      source: query.source,
      productCode,
      limit: FACTS_PAGE_LIMIT,
      offset,
    });
    if (!res.ok || !res.data?.ok) {
      if (facts.length === 0) {
        return {
          available: false,
          reason: res.error || 'cipipe 账单明细接口未返回',
          warning: null,
          product_code: productCode,
          total: 0,
          truncated: false,
          items: [],
        };
      }
      warning = `第 ${offset / FACTS_PAGE_LIMIT + 1} 页明细获取失败，仅聚合已取到的 ${facts.length} 行。`;
      truncated = true;
      break;
    }
    const items = res.data.items || [];
    facts.push(...items);
    const pageLimit = res.data.limit || FACTS_PAGE_LIMIT;
    if (items.length < pageLimit) break;
    offset += pageLimit;
    if (facts.length >= FACTS_MAX_ROWS) {
      truncated = true;
      break;
    }
  }

  const sourceIds = new Set((query.source || '').split(',').map((s) => s.trim()).filter(Boolean));
  const filtered = facts.filter((f) => {
    if (f.product_code && f.product_code !== productCode) return false;
    if (query.org && f.org_id && f.org_id !== query.org) return false;
    if (sourceIds.size > 0 && f.source_id && !sourceIds.has(f.source_id)) return false;
    if (query.from && f.period && f.period < query.from) return false;
    if (query.to && f.period && f.period > query.to) return false;
    return true;
  });

  const byResource = new Map<string, { product_name: string; amount: number; rows: number; from: string; to: string }>();
  for (const f of filtered) {
    const key = f.resource_id || `fact-${f.id ?? ''}`;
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
    warning,
    product_code: productCode,
    total: byResource.size,
    truncated,
    items,
  };
}
