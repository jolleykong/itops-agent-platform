/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v073 — 告警贴 CI（2026-12-11）
 *
 * 告警带 Zabbix hostid 时，用 cipipe 的 source_object 解析成 CI，
 * 把 ci_id / org_id 落到 alerts 行；后续事件、RCA、AI 工作台都按 CI/租户收窄。
 * 解析不到时两列为空，不猜。
 */
const v073AlertCiScope: Migration = {
  id: '20250101000073',
  version: 73,
  name: 'alert_ci_scope',
  description: 'Add ci_id/org_id to alerts for CMDB-backed event scoping',

  up: async (db: any) => {
    logger.info('🔄 alert ci scope: ci_id/org_id ...');
    try { db.exec('ALTER TABLE alerts ADD COLUMN ci_id TEXT'); } catch { /* exists */ }
    try { db.exec('ALTER TABLE alerts ADD COLUMN org_id TEXT'); } catch { /* exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_alerts_ci ON alerts(ci_id)'); } catch { /* exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_alerts_org ON alerts(org_id)'); } catch { /* exists */ }
  },

  down: async (db: any) => {
    try { db.exec('DROP INDEX IF EXISTS idx_alerts_ci'); } catch { /* ignore */ }
    try { db.exec('DROP INDEX IF EXISTS idx_alerts_org'); } catch { /* ignore */ }
    try { db.exec('ALTER TABLE alerts DROP COLUMN ci_id'); } catch { /* ignore */ }
    try { db.exec('ALTER TABLE alerts DROP COLUMN org_id'); } catch { /* ignore */ }
  },
};

export default v073AlertCiScope;
