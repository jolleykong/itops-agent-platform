/**
 * 内置能力启动注册入口。
 *
 * 定义在 ./builtins（只含 zod schema + 元数据），handler 实现由模块侧传入，
 * core 不 import 任何 modules/ 代码。注册幂等：重复调用只生效一次。
 */

import { BUILTIN_CAPABILITIES } from './builtins';
import { capabilityRegistry } from './registry';
import type { CapabilityHandler } from './types';

export function registerBuiltinCapabilities(handlers: Record<string, CapabilityHandler>): number {
  return capabilityRegistry.registerBuiltin(BUILTIN_CAPABILITIES, handlers);
}
