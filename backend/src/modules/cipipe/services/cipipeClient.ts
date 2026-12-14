/**
 * cipipe 原生 CMDB API 客户端（只读，2026-12-09）
 *
 * aiops 的「CI 治理」页面走 cipipe /api/v1/cmdb，不再读 iTop。
 * 当前只读；写操作保留在 cipipe 控制台。
 */
import axios from 'axios';
import { logger } from '../../../utils/logger';

const BASE = (process.env.CIPIPE_API_BASE || 'http://cipipe-api:8080').replace(/\/$/, '');
const TIMEOUT = Number(process.env.CIPIPE_API_TIMEOUT_MS || 30000);

// ── cipipe 鉴权（client 级，2026-12-11） ──
// 优先级：CIPIPE_TOKEN（Bearer）> CIPIPE_PASS / CIPIPE_ADMIN_PASS（X-Cipipe-Pass）> none。
// 只打印方式，绝不打印值。cipipe 对 CMDB 读接口上的多余头会忽略，已实测 200。
type CipipeAuthMode = 'token' | 'pass' | 'none';

const CIPIPE_TOKEN = (process.env.CIPIPE_TOKEN || '').trim();
const CIPIPE_PASS = (process.env.CIPIPE_PASS || process.env.CIPIPE_ADMIN_PASS || '').trim();
const CIPIPE_AUTH_MODE: CipipeAuthMode = CIPIPE_TOKEN ? 'token' : CIPIPE_PASS ? 'pass' : 'none';

logger.info(`cipipe 鉴权方式：${CIPIPE_AUTH_MODE}`);

function cipipeAuthHeaders(): Record<string, string> {
  if (CIPIPE_AUTH_MODE === 'token') return { Authorization: `Bearer ${CIPIPE_TOKEN}` };
  if (CIPIPE_AUTH_MODE === 'pass') return { 'X-Cipipe-Pass': CIPIPE_PASS };
  return {};
}

export interface CipipeResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  /** HTTP 状态码（有响应时）；用于区分权限拒绝与网络失败 */
  status?: number;
}

export interface CipipeSourceCi {
  id: number;
  type: string;
  name: string;
  org_id: string;
  lifecycle: string;
}

/** 按采集源对象解析 CI（source_object 唯一判据，不猜 IP/名字） */
export async function resolveCipipeSourceObject(
  source: string,
  key: string,
): Promise<CipipeResult<{ found: boolean; ci?: CipipeSourceCi; source?: string; key?: string }>> {
  return cipipeGet('/resolve', { source, key });
}

export async function cipipeGet<T = unknown>(
  path: string,
  params?: Record<string, unknown>,
): Promise<CipipeResult<T>> {
  return cipipeRequest<T>(`/cmdb${path}`, params);
}

/** cipipe 根路径 /api/v1/*（账单契约用），不拼 /cmdb 前缀 */
export async function cipipeRootGet<T = unknown>(
  path: string,
  params?: Record<string, unknown>,
): Promise<CipipeResult<T>> {
  return cipipeRequest<T>(path, params);
}

async function cipipeRequest<T>(
  path: string,
  params?: Record<string, unknown>,
): Promise<CipipeResult<T>> {
  return cipipeRequestUrl<T>(`${BASE}/api/v1${path}`, params);
}

/** 少数 cipipe 页面级只读接口不在 /api/v1 下（如 /datasource）。 */
async function cipipeRequestUrl<T>(
  url: string,
  params?: Record<string, unknown>,
): Promise<CipipeResult<T>> {
  const headers = cipipeAuthHeaders();
  try {
    const res = await axios.get<T>(url, {
      params,
      timeout: TIMEOUT,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
    return { ok: true, data: res.data, status: res.status };
  } catch (e) {
    const err = e as { response?: { status?: number; data?: unknown }; message?: string };
    return {
      ok: false,
      status: err.response?.status,
      error: err.response?.status
        ? `cipipe ${err.response.status}: ${JSON.stringify(err.response.data).slice(0, 300)}`
        : (err.message || 'cipipe 请求失败'),
    };
  }
}

// ── 取证包用的只读接口（2026-12-11） ──

export interface CipipeCiBrief {
  id: number;
  type: string;
  name: string;
  org_id: string;
}

export async function getCipipeCi(
  ciId: string | number,
): Promise<CipipeResult<{ ok: boolean; ci?: Record<string, unknown> }>> {
  return cipipeGet(`/cis/${ciId}`);
}

export async function getCipipeCiChain(
  ciId: string | number,
): Promise<CipipeResult<{ ok: boolean; hops?: unknown[]; gaps?: unknown[] }>> {
  return cipipeGet(`/cis/${ciId}/chain`);
}

export async function getCipipeCiImpact(
  ciId: string | number,
  depth = 2,
  direction: 'down' | 'up' | 'both' = 'both',
): Promise<CipipeResult<{ ok: boolean; nodes?: unknown[]; edges?: unknown[] }>> {
  return cipipeGet(`/cis/${ciId}/impact`, { depth, direction });
}

export async function getCipipeAudit(
  ciId: string | number,
  limit = 50,
): Promise<CipipeResult<{ ok: boolean; items?: unknown[] }>> {
  return cipipeGet('/audit', { ci_id: ciId, limit });
}

// ── 云账单只读封装（cipipe 0.9 单路径，2026-12-11） ──
//
// 端点：/api/v1/billing/{summary,facts,coverage,gaps}，参数 date_from/date_to。
// 旧 /api/v1/cmdb/billing/* 仅 deprecated 兼容，aiops 不再调用。

export interface CipipeBillingSummary {
  ok: boolean;
  from?: string;
  to?: string;
  date_from?: string;
  date_to?: string;
  org?: string;
  sources?: string[];
  rows?: number;
  amount?: string;
  currency?: string;
  by_currency?: Array<Record<string, unknown>>;
  by_org?: Array<Record<string, unknown>>;
  by_source?: Array<Record<string, unknown>>;
  by_product?: Array<Record<string, unknown>>;
  by_date?: Array<Record<string, unknown>>;
  by_coverage?: Array<Record<string, unknown>>;
}

export interface CipipeBillingCoverage {
  ok: boolean;
  currency?: string;
  amount?: string;
  rows?: number;
  by_currency?: Array<Record<string, unknown>>;
  by_coverage?: Array<Record<string, unknown>>;
  by_source?: Array<Record<string, unknown>>;
  coverage?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
}

export interface CipipeBillingGap {
  source_id?: string;
  resource_id?: string;
  org_id?: string;
  product_code?: string;
  product_name?: string;
  coverage?: string;
  amount?: string;
  rows?: number;
  period_from?: string;
  period_to?: string;
}

export interface CipipeBillingFact {
  id?: number | string;
  ci_id?: number | string | null;
  resource_id?: string;
  org_id?: string;
  source_id?: string;
  product_code?: string;
  product_name?: string;
  coverage?: string;
  period?: string;
  amount?: string;
  rows?: number;
}

export interface CipipeBillingFactsPage {
  ok: boolean;
  count?: number;
  limit?: number;
  offset?: number;
  items?: CipipeBillingFact[];
}

export async function billingSummary(params: {
  org?: string;
  dateFrom?: string;
  dateTo?: string;
  source?: string;
}): Promise<CipipeResult<CipipeBillingSummary>> {
  return cipipeRootGet<CipipeBillingSummary>('/billing/summary', {
    org: params.org,
    date_from: params.dateFrom,
    date_to: params.dateTo,
    source: params.source,
  });
}

export async function billingCoverage(params: {
  org?: string;
  dateFrom?: string;
  dateTo?: string;
  source?: string;
}): Promise<CipipeResult<CipipeBillingCoverage>> {
  return cipipeRootGet<CipipeBillingCoverage>('/billing/coverage', {
    org: params.org,
    date_from: params.dateFrom,
    date_to: params.dateTo,
    source: params.source,
  });
}

export async function billingGaps(params: {
  limit?: number;
  group?: 'product' | 'resource' | 'source';
  coverage?: string;
  org?: string;
  dateFrom?: string;
  dateTo?: string;
  source?: string;
} = {}): Promise<CipipeResult<{ ok: boolean; count?: number; items?: CipipeBillingGap[] }>> {
  return cipipeRootGet('/billing/gaps', {
    limit: params.limit ?? 1000,
    group: params.group || 'resource',
    coverage: params.coverage || 'asset_uncollected',
    org: params.org,
    date_from: params.dateFrom,
    date_to: params.dateTo,
    source: params.source,
  });
}

export async function billingFacts(params: {
  org?: string;
  dateFrom?: string;
  dateTo?: string;
  productCode?: string;
  resourceId?: string;
  ciId?: string | number;
  period?: string;
  source?: string;
  limit?: number;
  offset?: number;
}): Promise<CipipeResult<CipipeBillingFactsPage>> {
  return cipipeRootGet<CipipeBillingFactsPage>('/billing/facts', {
    org: params.org,
    date_from: params.dateFrom,
    date_to: params.dateTo,
    product_code: params.productCode,
    resource_id: params.resourceId,
    ci_id: params.ciId,
    period: params.period,
    source: params.source,
    limit: params.limit ?? 500,
    offset: params.offset ?? 0,
  });
}

/** 数据源清单（仅用于区分“源不存在”与“该源无账单”，不读凭据） */
export interface CipipeDataSourceItem {
  id: string;
  provider?: string;
  account?: string;
  org?: string;
  org_id?: string;
  options?: { region?: string };
}

export async function listCipipeDataSources(): Promise<CipipeResult<{ ok: boolean; items?: CipipeDataSourceItem[] }>> {
  return cipipeRequestUrl(`${BASE}/datasource`);
}
