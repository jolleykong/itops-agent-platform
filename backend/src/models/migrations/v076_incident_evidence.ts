/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v076 — 事件取证包（2026-12-11）
 *
 * 事件聚合根复用 alert_correlation_groups，不新建 incident 表。
 * 一个关联组可多次采集，读最新一条；只存引用 / 摘要 / 命中数，
 * 原始大日志留在 ES，不写本表。
 */
const v076IncidentEvidence: Migration = {
  id: '20250101000076',
  version: 76,
  name: 'incident_evidence',
  description: 'Evidence packs (references and summaries) for alert correlation groups',

  up: async (db: any) => {
    logger.info('🔄 incident_evidence ...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS incident_evidence (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        collected_at DATETIME NOT NULL,
        window_start DATETIME,
        window_end DATETIME,
        topology_json TEXT,
        logs_json TEXT,
        metrics_json TEXT,
        changes_json TEXT,
        warnings_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_incident_evidence_group ON incident_evidence(group_id, collected_at);
      CREATE INDEX IF NOT EXISTS idx_incident_evidence_collected ON incident_evidence(collected_at);
    `);

    // 时间线需要确认/关闭时间；状态转移逻辑不变，只补记录时间戳。
    try { db.exec('ALTER TABLE alert_correlation_groups ADD COLUMN confirmed_at DATETIME'); } catch { /* exists */ }
    try { db.exec('ALTER TABLE alert_correlation_groups ADD COLUMN closed_at DATETIME'); } catch { /* exists */ }
  },

  down: async (db: any) => {
    try { db.exec('DROP TABLE IF EXISTS incident_evidence'); } catch { /* ignore */ }
  },
};

export default v076IncidentEvidence;
