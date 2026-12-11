/**
 * 能力注册表（进程内单例）
 *
 * - 各模块启动时登记能力（模块 → core）
 * - 重复 name 直接报错，避免静默覆盖
 * - 内置能力注册是幂等的：重复调用只生效一次
 */

import type {
  BuiltinCapabilityDefinition,
  Capability,
  CapabilityHandler,
  CapabilitySummary,
} from './types';
import { logger } from '../../utils/logger';

export interface CapabilityListFilter {
  q?: string;
  module?: string;
  limit?: number;
  offset?: number;
}

export class CapabilityRegistry {
  private capabilities = new Map<string, Capability>();
  private builtinsRegistered = false;

  /** 登记单个能力；重复 name 抛错 */
  register(capability: Capability): void {
    if (!capability.name || !capability.title || !capability.description) {
      throw new Error('Capability requires name, title and description');
    }
    if (this.capabilities.has(capability.name)) {
      throw new Error(`Capability "${capability.name}" already registered`);
    }
    this.capabilities.set(capability.name, capability);
    logger.debug(`Capability registered: ${capability.name} (${capability.riskLevel})`);
  }

  /** 批量登记；任一重复则抛错（不静默覆盖） */
  registerAll(capabilities: Capability[]): void {
    for (const capability of capabilities) this.register(capability);
    logger.info(`Registered ${capabilities.length} capabilities`);
  }

  /**
   * 注册内置能力（幂等）。
   *
   * 先把所有 handlerRef 解析完再落表：缺 handler 时整体失败，避免半注册状态。
   */
  registerBuiltin(
    definitions: BuiltinCapabilityDefinition[],
    handlers: Record<string, CapabilityHandler>,
  ): number {
    if (this.builtinsRegistered) return 0;

    const missing = definitions.map((d) => d.handlerRef).filter((ref) => !handlers[ref]);
    if (missing.length > 0) {
      throw new Error(`Capability handler missing: ${missing.join(', ')}`);
    }
    const names = new Set<string>();
    for (const definition of definitions) {
      if (names.has(definition.name)) {
        throw new Error(`Capability "${definition.name}" duplicated in builtin definitions`);
      }
      names.add(definition.name);
    }
    const duplicates = definitions.map((d) => d.name).filter((name) => this.capabilities.has(name));
    if (duplicates.length > 0) {
      throw new Error(`Capability "${duplicates[0]}" already registered`);
    }

    for (const definition of definitions) {
      this.register({
        ...definition,
        handler: handlers[definition.handlerRef],
        enabled: definition.enabled !== false,
      });
    }
    this.builtinsRegistered = true;
    logger.info(`Registered ${definitions.length} builtin capabilities`);
    return definitions.length;
  }

  get(name: string): Capability | undefined {
    return this.capabilities.get(name);
  }

  has(name: string): boolean {
    return this.capabilities.has(name);
  }

  getAll(): Capability[] {
    return Array.from(this.capabilities.values());
  }

  get count(): number {
    return this.capabilities.size;
  }

  /** 只读摘要列表（不含 handler），支持关键字 / 模块过滤与分页 */
  listSummaries(filter: CapabilityListFilter = {}): { items: CapabilitySummary[]; total: number } {
    const q = (filter.q || '').trim().toLowerCase();
    const module = (filter.module || '').trim();

    let items = this.getAll().filter((c) => {
      if (module && c.module !== module) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    items = items.sort((a, b) => a.name.localeCompare(b.name));
    const total = items.length;
    const offset = Math.max(0, filter.offset || 0);
    const limit = Math.min(Math.max(1, filter.limit || 200), 500);
    return { items: items.slice(offset, offset + limit).map(toSummary), total };
  }

  getDiagnostics(): {
    total: number;
    byModule: Record<string, number>;
    byRisk: Record<string, number>;
  } {
    const byModule: Record<string, number> = {};
    const byRisk: Record<string, number> = {};
    for (const c of this.capabilities.values()) {
      byModule[c.module] = (byModule[c.module] || 0) + 1;
      byRisk[c.riskLevel] = (byRisk[c.riskLevel] || 0) + 1;
    }
    return { total: this.capabilities.size, byModule, byRisk };
  }
}

function toSummary(c: Capability): CapabilitySummary {
  return {
    name: c.name,
    title: c.title,
    description: c.description,
    riskLevel: c.riskLevel,
    requiredRole: c.requiredRole,
    module: c.module,
    tags: c.tags,
    domain: c.domain,
  };
}

export const capabilityRegistry = new CapabilityRegistry();
