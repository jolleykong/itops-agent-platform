import type { CapabilityHandler } from '../../../../core/capabilities/types';
import { monitorHandlers } from './monitorHandlers';
import { serverHandlers } from './serverHandlers';
import { networkHandlers } from './networkHandlers';
import { containerHandlers } from './containerHandlers';
import { aiHandlers } from './aiHandlers';
import { infraHandlers } from './infraHandlers';

/** MCP 工具处理器（模块侧实现，core 只持有 handlerRef） */
export const mcpToolHandlers: Record<string, CapabilityHandler> = {
  ...monitorHandlers,
  ...serverHandlers,
  ...networkHandlers,
  ...containerHandlers,
  ...aiHandlers,
  ...infraHandlers,
};
