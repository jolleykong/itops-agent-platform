/**
 * CMDB 查询实现注册（S1/S2）
 *
 * 两个实现：
 * - cipipe-compat：cipipe 的 iTop 兼容端点（/webservices/rest.php），当前默认；
 * - cipipe-native：cipipe 原生批量查询（/api/v1/cmdb/objects），字段派生同源，
 *   但走稳定契约，便于逐步下线兼容层。
 *
 * 选择：settings.CMDB_PROVIDER 或环境变量 CMDB_PROVIDER = compat | native。
 * 灰度期默认 compat；验证一致后再切 native。
 */

import axios from 'axios';
import { logger } from '../../../utils/logger';
import { settingsRepository } from '../../../repositories';
import { registerCmdbProvider, type CmdbQueryProvider } from '../../../core/cmdb';
import { credentialService } from '../../auth/services/credentialService';
import { getCipipeApiUrl, itopClient } from './itopClient';

export const cipipeCompatProvider: CmdbQueryProvider = {
  name: 'cipipe-compat',
  isConfigured: () => itopClient.isConfigured(),
  getObjects: (className, oql, outputFields) => itopClient.getObjects(className, oql, outputFields),
  getRelated: (className, key, relation, outputFields) =>
    itopClient.getRelated(className, key, relation, outputFields),
};

function nativeBase(): string {
  return getCipipeApiUrl().replace(/\/webservices\/rest\.php$/, '').replace(/\/$/, '');
}

function nativeTimeout(): number {
  const raw = settingsRepository.getValue('CIPIPE_TIMEOUT_MS')
    ?? settingsRepository.getValue('ITOP_TIMEOUT_MS');
  const n = raw ? parseInt(raw, 10) : 60_000;
  return Number.isFinite(n) && n > 0 ? n : 60_000;
}

function nativeHeaders(): Record<string, string> {
  const token = credentialService.getCredential('cipipe')
    || credentialService.getCredential('itop');
  return token ? { 'X-Cipipe-Pass': token } : {};
}

export const cipipeNativeProvider: CmdbQueryProvider = {
  name: 'cipipe-native',
  isConfigured: () => Boolean(nativeBase()),
  async getObjects<T = Record<string, unknown>>(className, oql, outputFields) {
    const base = nativeBase();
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
        if (!data || data.ok !== true) {
          return { success: false, error: String(data?.error ?? '原生 CMDB 查询失败') };
        }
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
  async getRelated<T = Record<string, unknown>>(className, key, relation, outputFields) {
    // 关系查询用原生详情接口：先取关系列表，再按类取回对象字段。
    // 当前 dc 服务未使用该路径；实现保持可用，避免未来切换时留空洞。
    try {
      const base = nativeBase();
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

/** 幂等注册；按 settings/env 选择实现。 */
export function registerConfiguredCmdbProvider(): void {
  const mode = (settingsRepository.getValue('CMDB_PROVIDER')
    ?? process.env.CMDB_PROVIDER
    ?? 'compat').trim().toLowerCase();
  const provider = mode === 'native' ? cipipeNativeProvider : cipipeCompatProvider;
  registerCmdbProvider(provider);
  logger.info(`[cmdb] provider=${provider.name} (CMDB_PROVIDER=${mode})`);
}
