/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v072 — 数据中心报表缓存（2026-12-09）
 *
 * 资源工作台 / CMDB 看板的聚合结果冷构建需要 7~20s（遍历 CMDB + Zabbix）。
 * 之前只有进程内 Map 缓存：后端重启或 TTL 到期后，第一个打开页面的用户
 * 必须同步等待。把结果持久化到库里，重启后可以先返回旧值，再后台刷新。
 */
const v072DcReportCache: Migration = {
  id: '20250101000072',
  version: 72,
  name: 'dc_report_cache',
  description: 'Persistent cache for resource workbench / CMDB board reports',

  up: async (db: any) => {
    logger.info('🔄 creating dc_report_cache ...');
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dc_report_cache (
          cache_key   TEXT PRIMARY KEY,
          payload     LONGTEXT NOT NULL,
          generated_at DATETIME NOT NULL
        )
      `);
    } catch {
      // SQLite / 老库：TEXT 等价
      db.exec(`
        CREATE TABLE IF NOT EXISTS dc_report_cache (
          cache_key   TEXT PRIMARY KEY,
          payload     TEXT NOT NULL,
          generated_at TEXT NOT NULL
        )
      `);
    }
  },

  down: async (db: any) => {
    // 只删缓存表，不涉及业务数据。
    db.exec('DROP TABLE IF EXISTS dc_report_cache');
    logger.info('↩️ dc_report_cache dropped');
  },
};

export default v072DcReportCache;
