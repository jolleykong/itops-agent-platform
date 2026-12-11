/**
 * 审批票据参数绑定（2026-12-11）
 *
 * 票据不只绑定工具名，还绑定调用者与规范化参数哈希：
 *   - 批准 A 命令后不能改参数执行 B；
 *   - 票据只能使用一次；
 *   - 审批人必须是 admin，且不能批准自己的票据（在 gateway 层校验）。
 */

import { createHash } from 'crypto';

/** 稳定 JSON：对象键排序，数组保持顺序，忽略 undefined */
function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((key) => obj[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 计算工具参数的稳定 SHA-256；空参数也有固定哈希 */
export function hashToolArgs(args?: Record<string, unknown>): string {
  return createHash('sha256').update(canonical(args ?? {})).digest('hex');
}

/**
 * REST 命令通道的审批目标（不是 MCP 工具，不进入 toolRegistry）。
 * 复用同一张进程内票据 Map，绑定 serverId + 原始 command。
 */
export const SERVER_COMMAND_APPROVAL_TOOL = 'server.command.exec';

export function serverCommandApprovalArgs(
  serverId: string,
  command: string,
): Record<string, unknown> {
  return { serverId, command };
}

export function serverCommandApprovalHash(serverId: string, command: string): string {
  return hashToolArgs(serverCommandApprovalArgs(serverId, command));
}

export { canonical as canonicalToolArgs };
