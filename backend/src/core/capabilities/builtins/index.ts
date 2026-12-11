import type { BuiltinCapabilityDefinition } from '../types';
import { monitorCapabilities } from './monitor';
import { serverCapabilities } from './server';
import { networkCapabilities } from './network';
import { containerCapabilities } from './container';
import { aiCapabilities } from './ai';
import { infraCapabilities } from './infra';

/** 内置能力定义：元数据 + handlerRef，不含任何模块实现（core 不依赖 modules） */
export const BUILTIN_CAPABILITIES: BuiltinCapabilityDefinition[] = [
  ...monitorCapabilities,
  ...serverCapabilities,
  ...networkCapabilities,
  ...containerCapabilities,
  ...aiCapabilities,
  ...infraCapabilities,
];
