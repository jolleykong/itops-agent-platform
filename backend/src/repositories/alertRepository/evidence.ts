// ── incident_evidence 子 repository ──
//
// 事件聚合根复用 alert_correlation_groups，一个组可多次采集取证包，
// 读最新一条。只存引用 / 摘要 / 命中数，不存原始大日志。

import db from '../../models/database';

export interface IncidentEvidenceRecord {
  id: string;
  group_id: string;
  collected_at: string;
  window_start?: string | null;
  window_end?: string | null;
  topology_json?: string | null;
  logs_json?: string | null;
  metrics_json?: string | null;
  changes_json?: string | null;
  warnings_json?: string | null;
}

export interface IncidentEvidenceInsertInput {
  id: string;
  group_id: string;
  collected_at: string;
  window_start?: string | null;
  window_end?: string | null;
  topology_json?: string | null;
  logs_json?: string | null;
  metrics_json?: string | null;
  changes_json?: string | null;
  warnings_json?: string | null;
}

export const evidenceRepo = {
  insert(input: IncidentEvidenceInsertInput): void {
    db.prepare(`
      INSERT INTO incident_evidence
        (id, group_id, collected_at, window_start, window_end,
         topology_json, logs_json, metrics_json, changes_json, warnings_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.group_id,
      input.collected_at,
      input.window_start ?? null,
      input.window_end ?? null,
      input.topology_json ?? null,
      input.logs_json ?? null,
      input.metrics_json ?? null,
      input.changes_json ?? null,
      input.warnings_json ?? null,
    );
  },

  /** 读最新一条取证包（按采集时间倒序，id 兜底） */
  latestByGroup(groupId: string): IncidentEvidenceRecord | undefined {
    return db.prepare(`
      SELECT * FROM incident_evidence
      WHERE group_id = ?
      ORDER BY collected_at DESC, id DESC
      LIMIT 1
    `).get(groupId) as IncidentEvidenceRecord | undefined;
  },

  /** 该组采集次数（时间线展示“已有取证包”） */
  countByGroup(groupId: string): number {
    return (db.prepare(
      'SELECT COUNT(*) as count FROM incident_evidence WHERE group_id = ?',
    ).get(groupId) as { count: number }).count;
  },
};
