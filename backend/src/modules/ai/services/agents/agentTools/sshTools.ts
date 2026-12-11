/**
 * 旧 Agent 工具注册入口（2026-12-11 安全收敛）
 *
 * 原 ssh-exec / view-file 直接调用 servers.executeCommand，绕过 MCP 安全门：
 *   agentCore.executeToolCall → agentToolRegistry → sshTools.execute → sshRunShell
 *
 * 这两条路径已停用；Agent 现在只能通过 MCP 工具 `ssh.exec` / `ssh.viewFile`
 * 执行，统一经过 toolRegistry.invoke → securityGate（审批票据 + 参数绑定）。
 * 保留本文件与导出，避免 `agentTools/index.ts` 的 import 断裂。
 */
import { logger } from '../../../../../utils/logger';

export function registerSshTools(): void {
  logger.info(
    '[agentTools] legacy ssh-exec/view-file retired; use MCP ssh.exec/ssh.viewFile (approval-gated)',
  );
}
