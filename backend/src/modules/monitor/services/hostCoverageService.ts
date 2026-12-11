/**
 * Zabbix 主机 ↔ CI 覆盖率（只读观察口径，2026-12-11）
 *
 * 唯一判据：hostid → source_object(source_id='zabbix', object_key=hostid) → ci.org_id。
 * 不按 IP/name 反查，不把无映射主机计入分母。
 *
 * 数据来源：
 *   - Zabbix host.get（通过 zabbixConnectionStore 的持久化配置）
 *   - cipipe /api/v1/cmdb/resolve（单个 hostid 解析，并发受控）
 *   - cipipe /api/v1/cmdb/orgs（组织名 / zabbix 来源数量，best-effort）
 *
 * 缓存：进程内 5 分钟；key = all / org:<id>。失败结果不缓存。
 *
 * 旧口径说明：resourceStatsService.os.coverage.zabbixHosts 仍按 ci.zbx_hostid
 * 属性计数，未走 source_object；该口径待报告层切换后废弃，本服务只新增观察值，
 * 不改旧统计结果。
 */

import { zabbixConnectionStore } from './zabbixConnectionStore';
import { zabbixService } from './zabbixService';
import type { ZabbixHostDetail } from './zabbixService';
import { cipipeGet, resolveCipipeSourceObject } from '../../cipipe/services/cipipeClient';
import { logger } from '../../../utils/logger';

const CACHE_TTL_MS = 5 * 60 * 1000;
const RESOLVE_CONCURRENCY = 8;
const GAPS_MAX = 200;

export interface HostCoverageOrgCount {
  org_id: string;
  org_name: string;
  count: number;
}

export interface HostCoverageGap {
  hostid: string;
  name: string;
  ip: string;
}

export interface HostCoverageResult {
  available: boolean;
  reason: string | null;
  generatedAt: string;
  cached: boolean;
  scope: { mode: 'all' | 'org'; orgId?: string };
  /** Zabbix host.get 全量主机数（不受 org scope 影响；租户视图等于本组织有效映射数） */
  totalZabbixHosts: number;
  /** 有 source_object 映射且 CI 未退役的 hostid 数（设计 §4.4 的分母） */
  zabbixHosts: number;
  /** 有映射的 hostid 数（含 CI 已退役，便于对账） */
  mappedHosts: number;
  /** 无 source_object 映射的 hostid 数（租户视图固定 0） */
  unmappedHosts: number;
  /** 有映射但 CI 已退役的 hostid 数 */
  retiredMappedHosts: number;
  byOrg: HostCoverageOrgCount[];
  gaps: HostCoverageGap[];
  gapsTruncated: boolean;
  warnings: string[];
}

interface ResolveOutcome {
  host: ZabbixHostDetail;
  found: boolean;
  ci?: { id: number; org_id: string; lifecycle: string };
  error?: string;
}

interface CacheEntry {
  at: number;
  data: HostCoverageResult;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<HostCoverageResult>>();

function cacheKey(org?: string): string {
  return org ? `org:${org}` : 'all';
}

function unavailable(reason: string, org?: string): HostCoverageResult {
  return {
    available: false,
    reason,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: org ? { mode: 'org', orgId: org } : { mode: 'all' },
    totalZabbixHosts: 0,
    zabbixHosts: 0,
    mappedHosts: 0,
    unmappedHosts: 0,
    retiredMappedHosts: 0,
    byOrg: [],
    gaps: [],
    gapsTruncated: false,
    warnings: [],
  };
}

function hostIp(host: ZabbixHostDetail): string {
  const interfaces = host.interfaces || [];
  const main = interfaces.find((i) => i.main === '1') || interfaces[0];
  return main?.ip || main?.dns || '';
}

async function resolveAll(hosts: ZabbixHostDetail[]): Promise<ResolveOutcome[]> {
  const out: ResolveOutcome[] = new Array(hosts.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(RESOLVE_CONCURRENCY, hosts.length) }, async () => {
    while (cursor < hosts.length) {
      const index = cursor++;
      const host = hosts[index];
      try {
        const res = await resolveCipipeSourceObject('zabbix', host.hostid);
        if (!res.ok) {
          out[index] = { host, found: false, error: res.error || 'cipipe resolve 失败' };
        } else if (res.data?.found && res.data.ci) {
          out[index] = {
            host,
            found: true,
            ci: {
              id: res.data.ci.id,
              org_id: res.data.ci.org_id || '',
              lifecycle: res.data.ci.lifecycle || '',
            },
          };
        } else {
          out[index] = { host, found: false };
        }
      } catch (err) {
        out[index] = { host, found: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

async function compute(org?: string): Promise<HostCoverageResult> {
  const zabbix = zabbixConnectionStore.get();
  if (!zabbix) return unavailable('Zabbix 未配置（缺少 ZABBIX_URL）', org);

  const auth = await zabbixConnectionStore.resolveAuth(zabbix);
  if (!auth) return unavailable('Zabbix 认证失败（token 或用户名/密码不可用）', org);

  const hostsRes = await zabbixService.getHostsDetail(auth, undefined, {
    url: zabbix.url,
    timeoutMs: zabbix.timeoutMs,
  });
  if (!hostsRes.success) {
    return unavailable(`Zabbix host.get 失败：${hostsRes.error || '未知错误'}`, org);
  }
  const hosts = hostsRes.data || [];
  if (hosts.length === 0) {
    return {
      ...unavailable('', org),
      available: true,
      reason: null,
      warnings: ['Zabbix 返回 0 台主机'],
    };
  }

  const outcomes = await resolveAll(hosts);
  const resolveErrors = outcomes.filter((o) => o.error).length;
  if (resolveErrors === hosts.length) {
    return unavailable(`cipipe resolve 全部失败：${outcomes[0]?.error || '未知错误'}`, org);
  }

  // best-effort：组织名 + zabbix 来源数量
  const warnings: string[] = [];
  if (resolveErrors > 0) {
    warnings.push(`${resolveErrors} 个 hostid 的 cipipe resolve 失败，未计入统计；可稍后重试。`);
  }
  const orgNames = new Map<string, string>();
  const orgsRes = await cipipeGet<{
    ok: boolean;
    orgs?: Array<{ id: string; name: string }>;
    sources?: Array<{ id: string; provider?: string }>;
  }>('/orgs', {});
  if (orgsRes.ok && orgsRes.data?.ok) {
    for (const o of orgsRes.data.orgs || []) orgNames.set(o.id, o.name);
    const zabbixSources = (orgsRes.data.sources || []).filter((s) => {
      const text = `${s.id || ''} ${s.provider || ''}`.toLowerCase();
      return text.includes('zabbix') || text.includes('zbx');
    });
    if (zabbixSources.length > 1) {
      warnings.push(
        `cipipe 检测到 ${zabbixSources.length} 个 zabbix 来源；本次按 source_id='zabbix' 解析，hostid 冲突时可能误映射。`,
      );
    }
  } else {
    warnings.push('cipipe /orgs 未取到，组织名缺失，不影响映射计数。');
  }

  const mapped = outcomes.filter((o) => o.found && o.ci);
  const unmapped = outcomes.filter((o) => !o.found);
  const retired = mapped.filter((o) => o.ci!.lifecycle === 'obsolete');
  const valid = mapped.filter((o) => o.ci!.lifecycle !== 'obsolete');

  if (org) {
    const scoped = valid.filter((o) => o.ci!.org_id === org);
    return {
      available: true,
      reason: null,
      generatedAt: new Date().toISOString(),
      cached: false,
      scope: { mode: 'org', orgId: org },
      totalZabbixHosts: scoped.length,
      zabbixHosts: scoped.length,
      mappedHosts: scoped.length,
      unmappedHosts: 0,
      retiredMappedHosts: 0,
      byOrg: [{ org_id: org, org_name: orgNames.get(org) || org, count: scoped.length }],
      gaps: [],
      gapsTruncated: false,
      warnings: [
        ...warnings,
        '租户视图只显示本组织已映射主机；无归属主机不在租户视图展示。',
      ],
    };
  }

  const byOrgMap = new Map<string, number>();
  for (const o of valid) {
    const orgId = o.ci!.org_id || '';
    byOrgMap.set(orgId, (byOrgMap.get(orgId) ?? 0) + 1);
  }
  const byOrg = [...byOrgMap.entries()]
    .map(([orgId, count]) => ({
      org_id: orgId,
      org_name: orgNames.get(orgId) || (orgId ? orgId : '未归属组织'),
      count,
    }))
    .sort((a, b) => b.count - a.count || a.org_name.localeCompare(b.org_name));

  const gaps = unmapped.slice(0, GAPS_MAX).map((o) => ({
    hostid: o.host.hostid,
    name: o.host.name || o.host.host || '',
    ip: hostIp(o.host),
  }));

  logger.info(
    `hostCoverage: total=${hosts.length} valid=${valid.length} mapped=${mapped.length} ` +
      `unmapped=${unmapped.length} retired=${retired.length} orgs=${byOrg.length} errors=${resolveErrors}`,
  );

  return {
    available: true,
    reason: null,
    generatedAt: new Date().toISOString(),
    cached: false,
    scope: { mode: 'all' },
    totalZabbixHosts: hosts.length,
    zabbixHosts: valid.length,
    mappedHosts: mapped.length,
    unmappedHosts: unmapped.length,
    retiredMappedHosts: retired.length,
    byOrg,
    gaps,
    gapsTruncated: unmapped.length > GAPS_MAX,
    warnings,
  };
}

/**
 * 读取覆盖率；5 分钟内同 scope 复用缓存。
 * 失败结果不缓存，下一次请求会重试。
 */
export async function buildHostCoverage(
  org?: string,
  opts: { force?: boolean } = {},
): Promise<HostCoverageResult> {
  const key = cacheKey(org);
  const hit = cache.get(key);
  if (!opts.force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.data, cached: true };
  }
  const running = inflight.get(key);
  if (running) return running;

  const promise = compute(org)
    .then((data) => {
      if (data.available) cache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}
