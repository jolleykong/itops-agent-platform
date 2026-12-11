/**
 * aiActionRepository — AI 行为记录（2026-12-11）
 *
 * 每一次 AI 工具调用写一条，供 AI 工作台与审计使用。
 * 只追加，不修改；参数只存摘要，避免把大对象/凭据写入。
 */
import { randomUUID } from 'crypto';
import db from '../models/database';

export interface AiActionRecord {
  id: string;
  user_id?: string | null;
  org_id?: string | null;
  capability: string;
  params_summary?: string | null;
  status: 'success' | 'error';
  error_message?: string | null;
  duration_ms?: number | null;
  task_id?: string | null;
  created_at: string;
}

export interface AiActionInput {
  userId?: string;
  orgId?: string;
  capability: string;
  params?: unknown;
  status: 'success' | 'error';
  error?: string;
  durationMs?: number;
  taskId?: string;
}

export function record(input: AiActionInput): void {
  try {
    let params = '';
    try {
      params = JSON.stringify(input.params ?? {}).slice(0, 800);
    } catch {
      params = String(input.params ?? '').slice(0, 800);
    }
    db.prepare(
      `INSERT INTO ai_actions
       (id, user_id, org_id, capability, params_summary, status, error_message, duration_ms, task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      input.userId || null,
      input.orgId || null,
      input.capability,
      params,
      input.status,
      input.error ? String(input.error).slice(0, 500) : null,
      input.durationMs ?? null,
      input.taskId || null,
    );
  } catch {
    // 审计失败不影响主流程
  }
}

export function list(limit = 100): AiActionRecord[] {
  try {
    return db.prepare(
      'SELECT * FROM ai_actions ORDER BY created_at DESC LIMIT ?',
    ).all(Math.max(1, Math.min(500, limit))) as AiActionRecord[];
  } catch {
    return [];
  }
}
