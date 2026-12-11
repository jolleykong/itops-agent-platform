/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v075 — 事件关联组状态机（2026-12-11）
 *
 * v001 的 CHECK 只允许 open/resolved/closed；新增 confirmed（已确认）。
 * MariaDB 用 DROP CONSTRAINT / DROP CHECK 两种语法兜底；SQLite 忽略。
 */
const v075CorrelationStatus: Migration = {
  id: '20250101000075',
  version: 75,
  name: 'alert_correlation_status_confirmed',
  description: 'Allow confirmed status on alert_correlation_groups',

  up: async (db: any) => {
    logger.info('🔄 alert_correlation_groups status: +confirmed ...');
    try { db.exec('ALTER TABLE alert_correlation_groups DROP CONSTRAINT status'); } catch { /* ignore */ }
    try { db.exec('ALTER TABLE alert_correlation_groups DROP CHECK status'); } catch { /* ignore */ }
    try {
      db.exec("ALTER TABLE alert_correlation_groups ADD CONSTRAINT status CHECK (status IN ('open','confirmed','resolved','closed'))");
    } catch { /* SQLite / 已存在 */ }
  },

  down: async () => {
    // 保留 confirmed 数据；不回收约束，避免回滚时因存量行失败。
  },
};

export default v075CorrelationStatus;
