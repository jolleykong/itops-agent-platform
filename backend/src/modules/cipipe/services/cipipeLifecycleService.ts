/**
 * cipipe 生命周期只读读模型（2026-12-11）
 *
 * 生命周期唯一权威是 cipipe 的 ci.lifecycle_state。本服务只做聚合：
 *   - 列表：GET /api/v1/cmdb/cis（名称/类型/组织/lifecycle_state/最近采集）
 *   - 最近变更：GET /api/v1/cmdb/audit（全局最近 ci_history，按 ci_id 取最新一条）
 *
 * 不提供任何写操作；不读 aiops 本地的 dc.lifecycles。
 */

import { cipipeGet } from './cipipeClient';
import { logger } from '../../../utils/logger';

const LIFECYCLE_LIMIT_MAX = 200;
const HISTORY_SCAN_LIMIT = 1000;

export interface CipipeLifecycleRow {
  id: string;
  name: string;
  ci_type: string;
  org_id: string;
  org_name: string;
  lifecycle_state: string;
  source: string | null;
  last_changed_at: string | null;
  last_seen_at: string | null;
}

export interface CipipeLifecycleResult {
  available: boolean;
  reason: string | null;
  note: string | null;
  items: CipipeLifecycleRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface CipipeLifecycleQuery {
  org?: string;
  lifecycle?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

interface CipipeListItem {
  id: number;
  ci_type?: string;
  display_name?: string;
  org_id?: string;
  org_name?: string;
  lifecycle_state?: string;
  first_seen_at?: string;
  last_seen_at?: string;
}

interface CipipeHistoryItem {
  ci_id: number;
  source_id?: string;
  changed_at?: string;
  attr?: string;
  action?: string;
}

function unavailable(reason: string, limit: number, offset: number): CipipeLifecycleResult {
  return { available: false, reason, note: null, items: [], total: 0, limit, offset };
}

export async function listLifecycle(query: CipipeLifecycleQuery = {}): Promise<CipipeLifecycleResult> {
  const limit = Math.max(1, Math.min(LIFECYCLE_LIMIT_MAX, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  const org = query.org?.trim() || undefined;
  const q = query.q?.trim().slice(0, 200) || undefined;
  const requestedLifecycle = query.lifecycle?.trim() || undefined;
  const lifecycle = requestedLifecycle && ['active', 'stale', 'obsolete'].includes(requestedLifecycle)
    ? requestedLifecycle
    : undefined;

  const listRes = await cipipeGet<{ ok: boolean; total?: number; items?: CipipeListItem[] }>('/cis', {
    org,
    q,
    lifecycle,
    limit,
    offset,
  });
  if (!listRes.ok) {
    return unavailable(listRes.error || 'cipipe 请求失败', limit, offset);
  }
  if (!listRes.data?.ok) {
    return unavailable('cipipe 返回失败', limit, offset);
  }

  const rawItems = listRes.data.items || [];
  const total = Number(listRes.data.total) || rawItems.length;

  // 最近变更：全局 ci_history 里按 ci_id 取最新一条。
  // 取不到时仍返回列表，只把 source / last_changed_at 标为未提供。
  const historyMap = new Map<number, CipipeHistoryItem>();  let note: string | null = null;
  if (rawItems.length > 0) {
    const historyRes = await cipipeGet<{ ok: boolean; items?: CipipeHistoryItem[] }>('/audit', {
      limit: HISTORY_SCAN_LIMIT,
    });
    if (!historyRes.ok || !historyRes.data?.ok) {
      note = `最近变更记录未获取：${historyRes.error || 'cipipe 无返回'}`;
    } else {
      for (const row of historyRes.data.items || []) {
        // 后端按 id 倒序返回，第一次出现即该 CI 的最新变更
        if (!historyMap.has(row.ci_id)) historyMap.set(row.ci_id, row);
      }
    }
  }

  const items: CipipeLifecycleRow[] = rawItems.map((row) => {
    const history = historyMap.get(Number(row.id));
    return {
      id: String(row.id),
      name: row.display_name || `CI ${row.id}`,
      ci_type: row.ci_type || '',
      org_id: row.org_id || '',
      org_name: row.org_name || '',
      lifecycle_state: row.lifecycle_state || '',
      source: history?.source_id || null,
      last_changed_at: history?.changed_at || null,
      last_seen_at: row.last_seen_at || null,
    };
  });

  if (!note && items.some((item) => !item.last_changed_at)) {
    note = '部分 CI 没有最近变更记录，来源与最近变更显示“未提供”';
  }

  logger.info(
    `[cipipe] lifecycle list org=${org || 'all'} state=${lifecycle || 'all'} items=${items.length}/${total} history=${historyMap.size}`,
  );

  return { available: true, reason: null, note, items, total, limit, offset };
}
