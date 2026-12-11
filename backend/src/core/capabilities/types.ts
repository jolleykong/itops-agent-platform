/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 能力注册表类型（Capability Manifest）
 *
 * 能力 = 一个用例命令或查询。定义只描述“能力是什么”，不依赖任何业务模块：
 * - core 只持有元数据、输入 schema 与 handlerRef；
 * - 各模块在启动时提供 handler 实现并注册。
 *
 * 这样 core 不反向依赖 modules，AI 与 MCP 只读同一份登记表。
 */

import type { z } from 'zod';

/** 风险等级（与 MCP RiskLevel 的取值保持一致） */
export type CapabilityRiskLevel = 'readonly' | 'low' | 'medium' | 'high' | 'destructive';

/** 所需角色（登记用，本轮不改变现有 MCP 鉴权行为） */
export type CapabilityRole = 'viewer' | 'operator' | 'admin' | 'platform_admin';

/** 与 MCP 工具注解一一对应；riskLevel 单独放在能力顶层 */
export interface CapabilityAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  requiresApproval: boolean;
}

/** 能力调用上下文（由调用方适配，core 不依赖 MCP 类型） */
export interface CapabilityContext {
  userId?: string;
  username?: string;
  sessionId?: string;
  traceId?: string;
  securityChecked: boolean;
  rawParams?: Record<string, unknown>;
}

/** 能力处理器；返回值由调用通道各自解释（MCP 侧即 ToolCallResult） */
export type CapabilityHandler = (
  args: Record<string, any>,
  context: CapabilityContext,
) => Promise<unknown>;

export interface Capability {
  /** 全局唯一名称，格式 `域.名称` */
  name: string;
  /** 人类可读标题 */
  title: string;
  /** 用途说明（给人和 AI 看） */
  description: string;
  /** Zod 入参 schema */
  inputSchema: z.ZodObject<any>;
  /** 风险等级 */
  riskLevel: CapabilityRiskLevel;
  /** 所需角色（元数据，当前未强制） */
  requiredRole: CapabilityRole;
  /** 所属模块 */
  module: string;
  /** 标签：模块 / 读写 / 领域等 */
  tags: string[];
  /** 兼容 MCP 的领域分组 */
  domain?: string;
  /** 安全注解 */
  annotations: CapabilityAnnotations;
  /** 处理器引用名（模块侧按此名绑定实现） */
  handlerRef?: string;
  /** 已绑定的处理器；启动注册时由模块注入 */
  handler?: CapabilityHandler;
  /** 是否启用 */
  enabled?: boolean;
}

/** 内置能力定义：只有元数据与 handlerRef，不含实现 */
export type BuiltinCapabilityDefinition = Omit<Capability, 'handler'> & {
  handlerRef: string;
};

/** 对外只读摘要（接口不返回 handler） */
export interface CapabilitySummary {
  name: string;
  title: string;
  description: string;
  riskLevel: CapabilityRiskLevel;
  requiredRole: CapabilityRole;
  module: string;
  tags: string[];
  domain?: string;
}
