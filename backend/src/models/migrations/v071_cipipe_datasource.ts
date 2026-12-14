/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v071 — CMDB 数据源切换到 cipipe（2026-12-09）
 *
 * 背景：cipipe 已接替 iTop 成为 CMDB 唯一权威；aiops 的 CMDB 读取
 * 必须全部走 cipipe（原生 API 或 cipipe 的 iTop 兼容只读层），
 * 不再依赖 iTop 实例。
 *
 * 做法：把历史 `ITOP_*` 配置复制到 `CIPIPE_*`，运行时优先读 `CIPIPE_*`。
 * 只做复制，不删除旧键，便于回滚与排查。
 */
const KEYS: Array<[string, string]> = [
  ['ITOP_API_BASE', 'CIPIPE_API_BASE'],
  ['ITOP_AUTH_USER', 'CIPIPE_AUTH_USER'],
  ['ITOP_SYNC_ENABLED', 'CIPIPE_SYNC_ENABLED'],
  ['ITOP_SYNC_INTERVAL_MINUTES', 'CIPIPE_SYNC_INTERVAL_MINUTES'],
  ['ITOP_TIMEOUT_MS', 'CIPIPE_TIMEOUT_MS'],
  ['ITOP_SSL_VERIFY', 'CIPIPE_SSL_VERIFY'],
];

const v071CipipeDatasource: Migration = {
  id: '20250101000071',
  version: 71,
  name: 'cipipe_datasource',
  description: 'Copy ITOP_* CMDB settings into CIPIPE_* keys',

  up: async (db: any) => {
    logger.info('🔄 CMDB datasource: ITOP_* -> CIPIPE_* ...');
    for (const [from, to] of KEYS) {
      try {
        const existing = db.prepare('SELECT value FROM settings WHERE key = ?').get(to) as
          | { value: string | null }
          | undefined;
        if (existing) continue;
        const old = db.prepare('SELECT value FROM settings WHERE key = ?').get(from) as
          | { value: string | null }
          | undefined;
        if (!old || old.value === null) continue;
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(to, old.value);
        logger.info(`  ${from} -> ${to}`);
      } catch (e) {
        logger.warn(`cmdb datasource 复制 ${from} 失败：${(e as Error).message}`);
      }
    }
  },

  down: async (_db: any) => {
    // 故意不删除 CIPIPE_*：值可能已被用户修改，且旧 ITOP_* 键仍在，回滚只需改读取优先级。
    logger.info('↩️ cipipe datasource migration down: CIPIPE_* keys kept (no destructive rollback)');
  },
};

export default v071CipipeDatasource;
