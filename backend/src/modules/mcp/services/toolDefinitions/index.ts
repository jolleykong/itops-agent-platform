/**
 * MCP 平台工具启动注册。
 *
 * 定义已迁到 core/capabilities/builtins（元数据 + schema），
 * handler 实现保留在 modules/mcp/capabilities/handlers。
 * toolRegistry 只从能力注册表生成，不再手工维护工具清单。
 */

import { registerBuiltinCapabilities } from '../../../../core/capabilities/registerBuiltin';
import { mcpToolHandlers } from '../../capabilities/handlers';
import { toolRegistry } from '../toolRegistry';
import { logger } from '../../../../utils/logger';

export function registerAllPlatformTools(): void {
  const newlyRegistered = registerBuiltinCapabilities(mcpToolHandlers);
  const total = toolRegistry.syncFromCapabilities();
  logger.info(
    `Registered ${total} MCP platform tools from capability registry (new capabilities: ${newlyRegistered})`,
  );
}
