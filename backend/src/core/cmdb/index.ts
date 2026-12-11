/**
 * CMDB 查询契约（core）
 *
 * 目的：把 dc 模块的只读查询从具体的 iTop/cipipe 传输实现里解耦。
 * - core 只定义形状与注册表，不依赖任何 modules/；
 * - 具体实现由组装层（serviceRegistry）注册，当前是 cipipe 兼容层；
 * - 迁移到 cipipe 原生 API 时只换实现，dc 服务不动。
 *
 * 形状刻意与现有 iTop core/get 返回保持一致，保证 S1 切换零行为变化。
 */

export interface CmdbObject<T = Record<string, unknown>> {
  key: string | number;
  class: string;
  fields: T;
}

export interface CmdbObjects<T = Record<string, unknown>> {
  objects: Record<string, CmdbObject<T>>;
  count: number;
}

export interface CmdbResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * 只读 CMDB 查询能力。写操作不在本契约内：治理写走 cipipe 的治理 API，
 * 消费端不应直接改 CMDB。
 */
export interface CmdbQueryProvider {
  /** 实现名，便于日志与灰度排查：cipipe-compat / cipipe-native */
  readonly name: string;
  isConfigured(): boolean;
  getObjects<T = Record<string, unknown>>(
    className: string,
    oql?: string,
    outputFields?: string,
  ): Promise<CmdbResult<CmdbObjects<T>>>;
  getRelated<T = Record<string, unknown>>(
    className: string,
    key: string | number,
    relation: string,
    outputFields?: string,
  ): Promise<CmdbResult<CmdbObjects<T>>>;
}

let provider: CmdbQueryProvider | null = null;

/** 由组装层在启动时调用；重复注册以后者为准（便于测试替换）。 */
export function registerCmdbProvider(next: CmdbQueryProvider): void {
  provider = next;
}

export function getCmdbProvider(): CmdbQueryProvider | null {
  return provider;
}

/** 测试用：清空注册，避免跨用例串实现。 */
export function resetCmdbProvider(): void {
  provider = null;
}

function notRegistered<T>(): CmdbResult<T> {
  return { success: false, error: 'CMDB 查询实现未注册' };
}

/**
 * dc 服务统一入口。未注册时返回失败而不是抛异常 —— 与现有查询失败
 * （返回 null / 空列表）的降级行为一致，不让看板整页 500。
 */
export const cmdbQuery: CmdbQueryProvider = {
  get name() {
    return provider?.name ?? 'unregistered';
  },
  isConfigured() {
    return provider?.isConfigured() ?? false;
  },
  getObjects<T = Record<string, unknown>>(className: string, oql?: string, outputFields?: string) {
    return provider ? provider.getObjects<T>(className, oql, outputFields) : Promise.resolve(notRegistered());
  },
  getRelated<T = Record<string, unknown>>(
    className: string,
    key: string | number,
    relation: string,
    outputFields?: string,
  ) {
    return provider
      ? provider.getRelated<T>(className, key, relation, outputFields)
      : Promise.resolve(notRegistered());
  },
};
