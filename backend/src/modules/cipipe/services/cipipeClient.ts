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
