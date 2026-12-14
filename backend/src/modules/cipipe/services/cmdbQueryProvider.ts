/**
 * CMDB 查询实现注册（S1/S2，2026-12-15 收敛为 cipipe 原生）
 *
 * 唯一实现：cipipe-native → GET /api/v1/cmdb/objects（objects 是 dict，按 total/count 分页）。
 * iTop 兼容层与 compat 分支已删除；`CMDB_PROVIDER` 环境变量仅保留为迁移期兼容，
 * 不再参与选择。
 *
 * dc 服务只依赖 core/cmdb 的 CmdbQueryProvider 契约，不直接 import 本文件。
 */

import axios from 'axios';
import { logger } from '../../../utils/logger';
import { settingsRepository } from '../../../repositories';
import { registerCmdbProvider, type CmdbQueryProvider } from '../../../core/cmdb';
import { credentialService } from '../../auth/services/credentialService';

/** cipipe 根地址：settings.CIPIPE_API_BASE > 环境变量 > 容器网络默认值。 */
function cipipeBase(): string {
  const configured = settingsRepository.getValue('CIPIPE_API_BASE')
    ?? process.env.CIPIPE_API_BASE
    ?? '';
  const base = configured.trim() || 'http://cipipe-api:8080';
  return base.replace(/\/webservices\/rest\.php$/, '').replace(/\/$/, '');
}

function nativeTimeout(): number {
  const raw = settingsRepository.getValue('CIPIPE_TIMEOUT_MS');
  const n = raw ? parseInt(raw, 10) : 60_000;
  return Number.isFinite(n) && n > 0 ? n : 60_000;
}

function nativeHeaders(): Record<string, string> {
  const token = credentialService.getCredential('cipipe');
  return token ? { 'X-Cipipe-Pass': token } : {};
}

export const cipipeNativeProvider: CmdbQueryProvider = {
  name: 'cipipe-native',
  isConfigured: () => Boolean(cipipeBase()),
  async getObjects<T = Record<string, unknown>>(
    className: string,
    oql?: string,
    outputFields?: string,
  ) {
    const base = cipipeBase();
    const pageSize = 5000;
    const objects: Record<string, { key: string | number; class: string; fields: T }> = {};
    let offset = 0;
    try {
      for (;;) {
        const { data } = await axios.get(`${base}/api/v1/cmdb/objects`, {
          params: {
            class: className,
            key: oql ?? `SELECT ${className}`,
            fields: outputFields ?? '*',
            limit: pageSize,
            offset,
          },
          timeout: nativeTimeout(),
          headers: nativeHeaders(),
          validateStatus: () => true,
        });
        if (data?.ok !== true) {
          return { success: false, error: String(data?.error ?? '原生 CMDB 查询失败') };
        }
        // cipipe 契约：objects 是 { key: {key,class,fields} } 的 dict，不是数组。
        const page = (data.objects ?? {}) as Record<string, { key: string | number; class: string; fields: T }>;
        for (const [k, v] of Object.entries(page)) objects[k] = v;
        const total = Number(data.total ?? 0);
        offset += Number(data.count ?? 0);
        if (offset >= total || Number(data.count ?? 0) === 0) break;
      }
      return { success: true, data: { objects, count: Object.keys(objects).length } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  async getRelated<T = Record<string, unknown>>(
    _className: string,
    key: string | number,
    relation: string,
    outputFields?: string,
  ) {
    // 关系查询用原生详情接口：先取关系列表，再按类取回对象字段。
    // 当前 dc 服务未使用该路径；实现保持可用，避免未来切换时留空洞。
    try {
      const base = cipipeBase();
      const detail = await axios.get(`${base}/api/v1/cmdb/cis/${key}`, {
        timeout: nativeTimeout(), headers: nativeHeaders(), validateStatus: () => true,
      });
      if (!detail.data?.ok) {
        return { success: false, error: String(detail.data?.error ?? 'CI 不存在') };
      }
      const rels = (detail.data.relations ?? []).filter(
        (r: { rel_type?: string }) => r.rel_type === relation,
      );
      const objects: Record<string, { key: string | number; class: string; fields: T }> = {};
      for (const r of rels) {
        const sub = await this.getObjects<T>(r.type, String(r.ci_id), outputFields);
        if (sub.success && sub.data) Object.assign(objects, sub.data.objects);
      }
      return { success: true, data: { objects, count: Object.keys(objects).length } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

/** 幂等注册；不再读 CMDB_PROVIDER 选择实现。 */
export function registerCipipeCmdbProvider(): void {
  const legacy = (settingsRepository.getValue('CMDB_PROVIDER') ?? process.env.CMDB_PROVIDER ?? '').trim();
  if (legacy && legacy.toLowerCase() !== 'native') {
    logger.warn(`[cmdb] CMDB_PROVIDER=${legacy} 已忽略：iTop 兼容层已删除，统一使用 cipipe-native`);
  }
  registerCmdbProvider(cipipeNativeProvider);
  logger.info('[cmdb] provider=cipipe-native');
}
