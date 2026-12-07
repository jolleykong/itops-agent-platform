/**
 * tenantService — 资源工作台的租户（组织）选项
 *
 * 现状（2026-12-07）：cipipe 的「多租户」仍是规划态，没有独立 tenant 实体；
 * 资源上唯一可用的隔离边界是 iTop `FunctionalCI.org_id`（Organization）。
 * aiops 的 `dc_orgs` 目前只做「企业 → 机房」层级根，尚未绑定资源，因此
 * 工作台切换维度先用 iTop organization，避免造一个空菜单。
 *
 * 只返回**有 CI 的组织**：iTop 里 8 条 Organization 多数是演示数据，
 * 全部列出来只会让菜单变成噪声。演示组织一旦挂了资源，自然会出现。
 */
import { itopClient } from '../../cmdb-sync/services/itopClient';
import { isDupResidue } from './ciFilters';
import { logger } from '../../../utils/logger';

export interface TenantOption {
  id: string;
  name: string;
  /** 该组织下未退役、非 __DUP_ 的 CI 数 */
  count: number;
}

export interface TenantPayload {
  generatedAt: string;
  tenants: TenantOption[];
  gaps: string[];
}

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { at: number; data: TenantPayload } | null = null;

function fieldStr(fields: Record<string, unknown>, key: string): string {
  const v = fields[key];
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

export function invalidateTenants(): void {
  cache = null;
}

export async function buildTenants(force = false): Promise<TenantPayload> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.data;
  }
  const gaps: string[] = [];
  const map = new Map<string, TenantOption>();
  try {
    const res = await itopClient.getObjects<Record<string, unknown>>(
      'FunctionalCI', 'SELECT FunctionalCI', 'name,org_id,org_id_friendlyname',
    );
    if (!res.success || !res.data) {
      gaps.push(`iTop FunctionalCI 查询失败：${res.error ?? '未知错误'}`);
    } else {
      for (const entry of Object.values(res.data.objects)) {
        const name = fieldStr(entry.fields, 'name');
        if (isDupResidue(name)) continue;
        const id = fieldStr(entry.fields, 'org_id');
        if (!id || id === '0') continue;
        const label = fieldStr(entry.fields, 'org_id_friendlyname') || `Organization #${id}`;
        const hit = map.get(id);
        if (hit) hit.count += 1;
        else map.set(id, { id, name: label, count: 1 });
      }
    }
  } catch (err) {
    gaps.push(`iTop FunctionalCI 查询异常：${(err as Error).message}`);
  }
  const tenants = [...map.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  if (!tenants.length) {
    gaps.push('没有带 organization 的 CI，租户维度暂不可用。');
  }
  const data: TenantPayload = {
    generatedAt: new Date().toISOString(),
    tenants,
    gaps,
  };
  cache = { at: Date.now(), data };
  logger.info(`tenants: ${tenants.length} 个有资源的组织`);
  return data;
}
