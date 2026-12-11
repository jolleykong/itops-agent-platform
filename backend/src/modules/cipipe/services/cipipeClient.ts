/**
 * cipipe 原生 CMDB API 客户端（只读，2026-12-09）
 *
 * aiops 的「CI 治理」页面走 cipipe /api/v1/cmdb，不再读 iTop。
 * 当前只读；写操作保留在 cipipe 控制台。
 */
import axios from 'axios';

const BASE = (process.env.CIPIPE_API_BASE || 'http://cipipe-api:8080').replace(/\/$/, '');
const TIMEOUT = Number(process.env.CIPIPE_API_TIMEOUT_MS || 30000);

export interface CipipeResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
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
  try {
    const res = await axios.get<T>(`${BASE}/api/v1/cmdb${path}`, {
      params,
      timeout: TIMEOUT,
    });
    return { ok: true, data: res.data };
  } catch (e) {
    const err = e as { response?: { status?: number; data?: unknown }; message?: string };
    return {
      ok: false,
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

// ── 云账单只读封装（2026-12-11） ──

export interface CipipeBillingSummary {
  ok: boolean;
  from?: string;
  to?: string;
  org?: string;
  rows?: number;
  amount?: string;
  currency?: string;
  by_org?: Array<Record<string, unknown>>;
  by_product?: Array<Record<string, unknown>>;
  by_date?: Array<Record<string, unknown>>;
}

export interface CipipeBillingGap {
  source_id?: string;
  resource_id?: string;
  org_id?: string;
  product_code?: string;
  product_name?: string;
  amount?: string;
  rows?: number;
  period_from?: string;
  period_to?: string;
}

export async function billingSummary(params: {
  org?: string;
  from?: string;
  to?: string;
}): Promise<CipipeResult<CipipeBillingSummary>> {
  return cipipeGet('/billing/summary', params);
}

export async function billingGaps(
  limit = 1000,
): Promise<CipipeResult<{ ok: boolean; count?: number; items?: CipipeBillingGap[] }>> {
  return cipipeGet('/billing/gaps', { limit });
}
