/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * Migration v069 — cmdb_sync_log.timestamp 改为 DATETIME 并建完整索引
 *
 * 背景（2026-12-09）：timestamp 原为 LONGTEXT，索引只能建前缀（191 字节），
 * `ORDER BY timestamp DESC` 无法使用索引，745k 行时一次查询 40~50s。
 * 该查询和同步共用同一个 MySQL worker，慢查询会把配置页、测试连接一起拖住。
 *
 * 改为 DATETIME + 完整索引后，`ORDER BY timestamp DESC LIMIT 200` 走索引。
 * SQLite 下 MODIFY COLUMN 不支持，会跳过；SQLite 的 TEXT 索引本身可用。
 */
const v069CmdbSyncLogTimestampDatetime: Migration = {
  id: '20250101000069',
  version: 69,
  name: 'cmdb_sync_log_timestamp_datetime',
  description: 'Make cmdb_sync_log.timestamp DATETIME and index it fully',

  up: async (db: any) => {
    logger.info('🔄 cmdb_sync_log: timestamp -> DATETIME ...');

    // 幂等：已经是 DATETIME 就不再 ALTER（745k 行重建很慢）
    let mysql = false;
    let needAlter = false;
    try {
      const rows = db.prepare(
        "SELECT DATA_TYPE AS t FROM information_schema.columns " +
        "WHERE table_schema = DATABASE() AND table_name = 'cmdb_sync_log' " +
        "AND column_name = 'timestamp'").all() as Array<{ t: string }>;
      mysql = true;
      needAlter = !rows[0] || String(rows[0].t).toLowerCase() !== 'datetime';
    } catch {
      // SQLite 没有 information_schema；TEXT 索引本身可用
      mysql = false;
    }
    if (mysql && needAlter) {
      try {
        db.exec('ALTER TABLE cmdb_sync_log MODIFY COLUMN timestamp DATETIME NULL');
      } catch (e) {
        logger.warn(`cmdb_sync_log timestamp 改 DATETIME 失败: ${(e as Error).message}`);
      }
    }

    // 幂等：索引已是完整列（SUB_PART 为空）就不重建
    let needIndex = true;
    if (mysql) {
      try {
        const idx = db.prepare(
          "SELECT SUB_PART AS sub FROM information_schema.statistics " +
          "WHERE table_schema = DATABASE() AND table_name = 'cmdb_sync_log' " +
          "AND index_name = 'idx_cmdb_sync_log_timestamp' LIMIT 1").get() as { sub: number | null } | undefined;
        needIndex = !idx || idx.sub !== null;
      } catch { /* ignore */ }
    }
    if (needIndex) {
      try { db.exec('DROP INDEX IF EXISTS idx_cmdb_sync_log_timestamp'); } catch { /* ignore */ }
      try {
        db.exec('CREATE INDEX IF NOT EXISTS idx_cmdb_sync_log_timestamp ON cmdb_sync_log(timestamp DESC)');
      } catch (e) {
        logger.warn(`cmdb_sync_log timestamp 索引重建失败: ${(e as Error).message}`);
      }
    }
    logger.info('✅ cmdb_sync_log timestamp ready');
  },

  down: async (db: any) => {
    try { db.exec('DROP INDEX IF EXISTS idx_cmdb_sync_log_timestamp'); } catch { /* ignore */ }
    try { db.exec('ALTER TABLE cmdb_sync_log MODIFY COLUMN timestamp LONGTEXT NULL'); } catch { /* ignore */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_cmdb_sync_log_timestamp ON cmdb_sync_log(timestamp(191) DESC)'); } catch { /* ignore */ }
  },
};

export default v069CmdbSyncLogTimestampDatetime;
