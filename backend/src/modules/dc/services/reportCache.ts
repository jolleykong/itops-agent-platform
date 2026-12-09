/**
 * reportCache — 资源工作台 / CMDB 看板的持久化缓存（2026-12-09）
 *
 * 目标：页面永远先拿到可用数据，冷构建不再让用户干等。
 *
 * 策略：stale-while-revalidate
 *   1. 内存 → DB 顺序读缓存；
 *   2. 命中且未过期：直接返回；
 *   3. 命中但已过期：立即返回旧值，同时后台单飞刷新；
 *   4. 未命中：等待构建（只有真正第一次），构建完成后写内存 + DB；
 *   5. `force`（用户点刷新）：等待重算，保证「刷新」语义。
 */
import db from '../../../models/database';
import { logger } from '../../../utils/logger';

interface CacheRow {
  payload: string;
  generated_at: string;
}

interface MemEntry<T> {
  data: T;
  at: number;
}

const mem = new Map<string, MemEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

function readDb<T>(key: string): MemEntry<T> | null {
  try {
    const row = db.prepare(
      'SELECT payload, generated_at FROM dc_report_cache WHERE cache_key = ?',
    ).get(key) as CacheRow | undefined;
    if (!row) return null;
    const at = Date.parse(row.generated_at) || 0;
    return { data: JSON.parse(row.payload) as T, at };
  } catch (e) {
    logger.warn(`reportCache read ${key} failed: ${(e as Error).message}`);
    return null;
  }
}

function writeDb(key: string, payload: unknown): void {
  try {
    db.prepare(
      `INSERT INTO dc_report_cache (cache_key, payload, generated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload = excluded.payload, generated_at = excluded.generated_at`,
    ).run(key, JSON.stringify(payload), new Date().toISOString());
  } catch (e) {
    logger.warn(`reportCache write ${key} failed: ${(e as Error).message}`);
    try {
      db.prepare(
        `INSERT INTO dc_report_cache (cache_key, payload, generated_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE payload = VALUES(payload), generated_at = VALUES(generated_at)`,
      ).run(key, JSON.stringify(payload), new Date().toISOString());
    } catch { /* 缓存失败不影响主流程 */ }
  }
}

function refresh<T>(key: string, build: () => Promise<T>): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = (async () => {
    const data = await build();
    const at = Date.now();
    mem.set(key, { data, at });
    writeDb(key, data);
    return data;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export interface CachedOptions {
  /** 用户显式刷新：等待重算 */
  force?: boolean;
  /** 缓存有效期；到期后先返回旧值再后台刷新 */
  ttlMs?: number;
}

export async function cachedReport<T>(
  key: string,
  build: () => Promise<T>,
  opts: CachedOptions = {},
): Promise<{ data: T; cached: boolean; refreshing: boolean }> {
  const ttl = opts.ttlMs ?? 5 * 60 * 1000;
  let hit = mem.get(key) as MemEntry<T> | undefined;
  if (!hit) {
    hit = readDb<T>(key) ?? undefined;
    if (hit) mem.set(key, hit);
  }

  if (opts.force) {
    const data = await refresh(key, build);
    return { data, cached: false, refreshing: false };
  }
  if (hit) {
    const stale = Date.now() - hit.at >= ttl;
    if (stale) {
      // 后台刷新，不阻塞响应
      void refresh(key, build).catch((e) => {
        logger.warn(`reportCache revalidate ${key} failed: ${(e as Error).message}`);
      });
    }
    return { data: hit.data, cached: true, refreshing: stale };
  }
  const data = await refresh(key, build);
  return { data, cached: false, refreshing: false };
}

/** 启动预热：只填默认（ALL）视角，避免第一个用户等冷构建 */
export async function warmReportCache(): Promise<void> {
  const { buildResourceStats } = await import('./resourceStatsService');
  const { buildRelationSummary } = await import('./ciRelationGraphService');
  const { buildHierarchy } = await import('./cmdbHierarchyService');
  const jobs: Array<[string, () => Promise<unknown>]> = [
    ['rs:all', () => buildResourceStats(false)],
    ['rel:summary:0:all', () => buildRelationSummary(false, false)],
    ['hierarchy', () => buildHierarchy(true)],
  ];
  for (const [key, build] of jobs) {
    try {
      await cachedReport(key, build, { force: true, ttlMs: 5 * 60 * 1000 });
      logger.info(`[reportCache] warmed ${key}`);
    } catch (e) {
      logger.warn(`[reportCache] warm ${key} failed: ${(e as Error).message}`);
    }
  }
}
