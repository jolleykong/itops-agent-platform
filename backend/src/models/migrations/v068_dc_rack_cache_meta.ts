/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * Migration v068 — 机房看板缓存元数据（2026-12-04）
 *
 * 背景：看板不再直连 iTop，而是读 dc_rack_slots（由同步按机柜全量对齐）。
 * 但"iTop 挂了机柜、U 位为空"的设备本来就没有槽位行，看板仍要显式列出来，
 * 所以把每次刷新的结果（未登记 U 位清单 + 刷新时间）落一张小表，
 * 读侧只查库，iTop 的压力与看板访问量彻底解耦。
 */
const v068DcRackCacheMeta: Migration = {
  id: '20250101000068',
  version: 68,
  name: 'dc_rack_cache_meta',
  description: 'Cache metadata for data-room board (unplaced devices + refreshed_at)',

  up: async (db: any) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS dc_rack_cache_meta (
        rack_id       TEXT PRIMARY KEY,
        unplaced      TEXT,
        refreshed_at  TEXT
      )
    `);
    logger.info('✅ v068 完成：dc_rack_cache_meta（看板缓存元数据）');
  },

  down: async (db: any) => {
    db.exec('DROP TABLE IF EXISTS dc_rack_cache_meta');
  },
};

export default v068DcRackCacheMeta;
