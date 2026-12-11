/**
 * 管理驾驶舱 · 云账单读模型（2026-12-11）
 *
 * 数据源：cipipe /api/v1/cmdb/billing/{summary,gaps}
 * - 只透传原始账单口径，不做分摊、预算、单位成本或预测；
 * - 5 分钟进程内缓存，key = scope + from + to；
 * - cipipe 不可用返回 available:false + reason，不返回 0 假数据。
 */

import { billingSummary, billingGaps } from '../../cipipe/services/cipipeClient';
import type { CipipeBillingGap } from '../../cipipe/services/cipipeClient';
import { logger } from '../../../utils/logger';

const CACHE_TTL_MS = 5 * 60 * 1000;
const GAPS_LIMIT = 1000;
const GAP_TOP_N = 3;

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

export interface BillingResult {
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
  gaps: BillingGapsSection;
  warnings: string[];
}

export interface BillingQuery {
  org?: string;
  from?: string;
  to?: string;
  force?: boolean;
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

function unavailable(reason: string, query: BillingQuery): BillingResult {
  return {
    available: false,
    reason,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: query.org ? { mode: 'org', orgId: query.org } : { mode: 'all' },
    from: query.from || null,
    to: query.to || null,
    org: query.org || null,
    rows: 0,
    amount: '0',
    currency: 'CNY',
    by_org: [],
    by_product: [],
    by_date: [],
    gaps: {
      available: false,
      reason: null,
      amount: '0',
      count: 0,
      truncated: false,
      top: [],
    },
    warnings: [],
  };
}

function emptyGaps(reason: string | null): BillingGapsSection {
  return { available: false, reason, amount: '0', count: 0, truncated: false, top: [] };
}

async function compute(query: BillingQuery): Promise<BillingResult> {
  const [summaryRes, gapsRes] = await Promise.all([
    billingSummary({ org: query.org, from: query.from, to: query.to }),
    billingGaps(GAPS_LIMIT),
  ]);

  if (!summaryRes.ok) {
    return unavailable(summaryRes.error || 'cipipe 账单接口请求失败', query);
  }
  const summary = summaryRes.data;
  if (!summary?.ok) {
    return unavailable('cipipe 账单接口返回失败', query);
  }

  const warnings: string[] = [];
  let gaps: BillingGapsSection = emptyGaps(null);

  if (!gapsRes.ok || !gapsRes.data?.ok) {
    gaps = emptyGaps(gapsRes.error || 'cipipe 未返回未关联资源');
    warnings.push('未关联资源清单未获取，账单汇总仍可用。');
  } else {
    const allItems = (gapsRes.data.items || []) as CipipeBillingGap[];
    const filtered = query.org
      ? allItems.filter((item) => (item.org_id || '') === query.org)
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
    gaps = {
      available: true,
      reason: null,
      amount: amount.toFixed(2),
      count: filtered.length,
      truncated,
      top,
    };
    if (truncated) {
      warnings.push(`未关联资源最多取前 ${GAPS_LIMIT} 条，金额可能不完整。`);
    }
  }

  if (query.org && !gaps.available) {
    warnings.push('租户视图只展示本组织数据；未关联资源跨组织清单不参与汇总。');
  }

  const result: BillingResult = {
    available: true,
    reason: null,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: query.org ? { mode: 'org', orgId: query.org } : { mode: 'all' },
    from: summary.from || query.from || null,
    to: summary.to || query.to || null,
    org: summary.org || query.org || null,
    rows: num(summary.rows),
    amount: String(summary.amount ?? '0'),
    currency: summary.currency || 'CNY',
    by_org: summary.by_org || [],
    by_product: summary.by_product || [],
    by_date: summary.by_date || [],
    gaps,
    warnings,
  };

  logger.info(
    `billing[${query.org || 'all'}] ${result.from}~${result.to}: rows=${result.rows} amount=${result.amount} ${result.currency} gaps=${gaps.count}`,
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
