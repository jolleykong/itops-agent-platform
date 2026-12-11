/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v074 — AI 行为记录（2026-12-11）
 *
 * 每一次 AI 工具调用写一条：发起用户、租户、能力名、参数摘要、结果状态、耗时。
 * 这是 AI 工作台与审计的统一数据源；先记录 MCP 工具调用，后续再接 Agent 调用。
 */
const v074AiActions: Migration = {
  id: '20250101000074',
  version: 74,
  name: 'ai_actions',
  description: 'Record every AI tool call for audit and AI workbench',

  up: async (db: any) => {
    logger.info('🔄 ai_actions ...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_actions (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        org_id TEXT,
        capability TEXT NOT NULL,
        params_summary TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        duration_ms INTEGER,
        task_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ai_actions_created ON ai_actions(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_actions_capability ON ai_actions(capability);
      CREATE INDEX IF NOT EXISTS idx_ai_actions_user ON ai_actions(user_id);
    `);
  },

  down: async (db: any) => {
    try { db.exec('DROP TABLE IF EXISTS ai_actions'); } catch { /* ignore */ }
  },
};

export default v074AiActions;
