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

// ── 账单端点鉴权（只用于 /billing*，不影响 CMDB/资产请求） ──
// 优先级：CIPIPE_TOKEN（Bearer）> CIPIPE_PASS / CIPIPE_ADMIN_PASS（X-Cipipe-Pass）> none。
// 日志只打印方式，绝不打印值。
type CipipeAuthMode = 'token' | 'pass' | 'none';

const CIPIPE_TOKEN = (process.env.CIPIPE_TOKEN || '').trim();
const CIPIPE_PASS = (process.env.CIPIPE_PASS || process.env.CIPIPE_ADMIN_PASS || '').trim();
const CIPIPE_AUTH_MODE: CipipeAuthMode = CIPIPE_TOKEN ? 'token' : CIPIPE_PASS ? 'pass' : 'none';

logger.info(`cipipe 鉴权方式：${CIPIPE_AUTH_MODE}`);

function billingAuthHeaders(): Record<string, string> {
  if (CIPIPE_AUTH_MODE === 'token') return { Authorization: `Bearer ${CIPIPE_TOKEN}` };
  if (CIPIPE_AUTH_MODE === 'pass') return { 'X-Cipipe-Pass': CIPIPE_PASS };
  return {};
}

export interface CipipeResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  /** HTTP 状态码（有响应时）；用于区分「端点不存在」和「权限拒绝」 */
  status?: number;
}

export interface CipipeBillingCallResult<T = unknown> extends CipipeResult<T> {
  /** 实际命中的端点：v2=/api/v1/billing/*，legacy=/api/v1/cmdb/billing/* */
  endpoint?: 'v2' | 'legacy';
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
  options?: { billingAuth?: boolean },
): Promise<CipipeResult<T>> {
  return cipipeRequest<T>(`/cmdb${path}`, params, options?.billingAuth === true);
}

/** cipipe 根路径 /api/v1/*（账单新契约用），不拼 /cmdb 前缀 */
export async function cipipeRootGet<T = unknown>(
  path: string,
  params?: Record<string, unknown>,
  options?: { billingAuth?: boolean },
): Promise<CipipeResult<T>> {
  return cipipeRequest<T>(path, params, options?.billingAuth === true);
}

async function cipipeRequest<T>(
  path: string,
  params?: Record<string, unknown>,
  billingAuth = false,
): Promise<CipipeResult<T>> {
  try {
    const res = await axios.get<T>(`${BASE}/api/v1${path}`, {
      params,
      timeout: TIMEOUT,
      ...(billingAuth ? { headers: billingAuthHeaders() } : {}),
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

/** 新端点不可用时才回退（404/405/网络错误）；403/业务 ok:false 不回退。 */
function shouldFallback(result: CipipeResult<unknown>): boolean {
  return result.status === undefined || result.status === 404 || result.status === 405;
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

// ── 云账单只读封装（2026-12-11；2026-12-11 晚对齐 cipipe 0.9.0 新契约） ──
//
// 新契约：/api/v1/billing/{summary,facts,coverage,gaps}，参数 date_from/date_to。
// 旧契约：/api/v1/cmdb/billing/*，参数 from/to。
// 仅当新端点 404/405/网络不可达时回退；403 或业务 ok:false 不回退，避免绕过权限。

export interface CipipeBillingSummary {
  ok: boolean;
  from?: string;
  to?: string;
  date_from?: string;
  date_to?: string;
  org?: string;
  rows?: number;
  amount?: string;
  currency?: string;
  /** 新契约的多币种分列；元素形如 { currency, amount, rows } */
  by_currency?: Array<Record<string, unknown>>;
  by_org?: Array<Record<string, unknown>>;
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

export async function billingSummary(params: {
  org?: string;
  from?: string;
  to?: string;
}): Promise<CipipeBillingCallResult<CipipeBillingSummary>> {
  const v2 = await cipipeRootGet<CipipeBillingSummary>('/billing/summary', {
    org: params.org,
    date_from: params.from,
    date_to: params.to,
  }, { billingAuth: true });
  if (v2.ok && (v2.data as { ok?: boolean } | undefined)?.ok !== false) {
    return { ...v2, endpoint: 'v2' };
  }
  if (!shouldFallback(v2)) {
    return { ...v2, endpoint: 'v2' };
  }
  const legacy = await cipipeGet<CipipeBillingSummary>('/billing/summary', {
    org: params.org,
    from: params.from,
    to: params.to,
  }, { billingAuth: true });
  return {
    ...legacy,
    endpoint: 'legacy',
    error: legacy.ok ? undefined : `v2: ${v2.error || '不可用'}；legacy: ${legacy.error || '不可用'}`,
  };
}

export async function billingCoverage(params: {
  org?: string;
  from?: string;
  to?: string;
}): Promise<CipipeBillingCallResult<CipipeBillingCoverage>> {
  const v2 = await cipipeRootGet<CipipeBillingCoverage>('/billing/coverage', {
    org: params.org,
    date_from: params.from,
    date_to: params.to,
  }, { billingAuth: true });
  return { ...v2, endpoint: 'v2' };
}

export async function billingGaps(params: {
  limit?: number;
  group?: 'product' | 'resource';
  coverage?: string;
  org?: string;
  from?: string;
  to?: string;
} = {}): Promise<CipipeBillingCallResult<{ ok: boolean; count?: number; items?: CipipeBillingGap[] }>> {
  const v2 = await cipipeRootGet<{ ok: boolean; count?: number; items?: CipipeBillingGap[] }>(
    '/billing/gaps',
    {
      limit: params.limit ?? 1000,
      group: params.group || 'resource',
      coverage: params.coverage || 'asset_uncollected',
      org: params.org,
      date_from: params.from,
      date_to: params.to,
    },
    { billingAuth: true },
  );
  if (v2.ok && (v2.data as { ok?: boolean } | undefined)?.ok !== false) {
    return { ...v2, endpoint: 'v2' };
  }
  if (!shouldFallback(v2)) {
    return { ...v2, endpoint: 'v2' };
  }
  const legacy = await cipipeGet<{ ok: boolean; count?: number; items?: CipipeBillingGap[] }>(
    '/billing/gaps',
    {
      limit: params.limit ?? 1000,
      group: params.group || 'resource',
      coverage: params.coverage || 'asset_uncollected',
    },
    { billingAuth: true },
  );
  return {
    ...legacy,
    endpoint: 'legacy',
    error: legacy.ok ? undefined : `v2: ${v2.error || '不可用'}；legacy: ${legacy.error || '不可用'}`,
  };
}

export async function billingFacts(params: {
  org?: string;
  from?: string;
  to?: string;
  productCode?: string;
  resourceId?: string;
  ciId?: string | number;
  period?: string;
  limit?: number;
  offset?: number;
}): Promise<CipipeBillingCallResult<{ ok: boolean; count?: number; items?: CipipeBillingFact[] }>> {
  const v2 = await cipipeRootGet<{ ok: boolean; count?: number; items?: CipipeBillingFact[] }>(
    '/billing/facts',
    {
      org: params.org,
      date_from: params.from,
      date_to: params.to,
      product_code: params.productCode,
      resource_id: params.resourceId,
      ci_id: params.ciId,
      period: params.period,
      limit: params.limit ?? 200,
      offset: params.offset ?? 0,
    },
    { billingAuth: true },
  );
  if (v2.ok && (v2.data as { ok?: boolean } | undefined)?.ok !== false) {
    return { ...v2, endpoint: 'v2' };
  }
  if (!shouldFallback(v2)) {
    return { ...v2, endpoint: 'v2' };
  }
  const legacy = await cipipeGet<{ ok: boolean; count?: number; items?: CipipeBillingFact[] }>(
    '/billing/facts',
    {
      ci_id: params.ciId,
      resource_id: params.resourceId,
      period: params.period,
      limit: params.limit ?? 1000,
      offset: params.offset ?? 0,
    },
    { billingAuth: true },
  );
  return {
    ...legacy,
    endpoint: 'legacy',
    error: legacy.ok ? undefined : `v2: ${v2.error || '不可用'}；legacy: ${legacy.error || '不可用'}`,
  };
}
