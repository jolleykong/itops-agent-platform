/**
 * 数据源统一注册/解析层（2026-12-11，第一阶段：只读收拢）
 *
 * 只扫描现有配置来源，归一成统一条目；不改各模块现有读取逻辑。
 * 后续切换点：Zabbix / ES / cipipe / LLM 的读取路径改为先调用 resolveDataSource()。
 *
 * 安全约束：
 *   - authRef 只放引用名（credential:/env:/settings:/表名），绝不放值；
 *   - 不读取/解密凭据内容，只判断 credentialRepository 是否存在；
 *   - 响应不包含 URL、密码、token、api_key。
 */

import { settingsRepository, credentialRepository, aiModelRepository } from '../../../repositories';
import { alertProviderConfigService } from '../../alerts/services/alertProviderConfigService';
import { userRepository } from '../../../repositories';

export type DataSourceKind = 'monitor' | 'log' | 'cmdb' | 'llm';
export type DataSourceHealth = 'ok' | 'failed' | 'unknown';
export type DataSourceLevel = 'tenant' | 'platform' | 'none';

export interface DataSourceEntry {
  id: string;
  kind: DataSourceKind;
  orgId: string | null;
  name: string;
  configured: boolean;
  health: DataSourceHealth;
  source: string;
  /** 凭据引用名，不含任何值 */
  authRef: string | null;
}

export interface DataSourceResolveResult {
  kind: DataSourceKind;
  orgId: string | null;
  level: DataSourceLevel;
  item: DataSourceEntry | null;
  reason: string | null;
}

const KIND_LABELS: Record<DataSourceKind, string> = {
  monitor: '监控',
  log: '日志',
  cmdb: 'CMDB',
  llm: 'LLM',
};

const KIND_ORDER: Record<DataSourceKind, number> = { monitor: 0, log: 1, cmdb: 2, llm: 3 };

export function isDataSourceKind(value: string): value is DataSourceKind {
  return value === 'monitor' || value === 'log' || value === 'cmdb' || value === 'llm';
}

function hasCredential(provider: string): boolean {
  try {
    return Boolean(credentialRepository.getByProvider(provider));
  } catch {
    return false;
  }
}

function setting(name: string): string {
  try {
    return (settingsRepository.getValue(name) || '').trim();
  } catch {
    return '';
  }
}

function orgOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  for (const key of ['org_id', 'orgId', 'org']) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function parseTagsOrg(tags?: string | null): string | null {
  if (!tags) return null;
  try {
    return orgOf(JSON.parse(tags));
  } catch {
    return null;
  }
}

function normalizeHealth(value: unknown): DataSourceHealth {
  const text = String(value || '').toLowerCase();
  if (['ok', 'success', 'healthy', 'passed', 'pass'].includes(text)) return 'ok';
  if (['failed', 'failure', 'error', 'unhealthy'].includes(text)) return 'failed';
  return 'unknown';
}

function platformZabbix(): DataSourceEntry {
  const configured = Boolean(setting('ZABBIX_URL'));
  const authRef = hasCredential('zabbix_api_token')
    ? 'credential:zabbix_api_token'
    : hasCredential('zabbix_username')
      ? 'credential:zabbix_username'
      : null;
  return {
    id: 'zabbix:platform',
    kind: 'monitor',
    orgId: null,
    name: 'Zabbix（平台采集）',
    configured,
    health: 'unknown',
    source: 'monitor/zabbixConnectionStore',
    authRef,
  };
}

function zabbixProviderEntries(): DataSourceEntry[] {
  try {
    return alertProviderConfigService.listConfigs()
      .filter((c) => `${c.provider_id} ${c.name}`.toLowerCase().includes('zabbix'))
      .map((c) => {
        const cfg = c.config || {};
        const secretKeys = ['token', 'apiToken', 'api_token', 'password', 'pass', 'secret'];
        const hasSecret = secretKeys.some((k) => {
          const v = (cfg as Record<string, unknown>)[k];
          return typeof v === 'string' && v.trim().length > 0;
        });
        return {
          id: `zabbix:provider:${c.id}`,
          kind: 'monitor' as const,
          orgId: orgOf(cfg),
          name: c.name || `Zabbix 数据源 ${c.id.slice(0, 8)}`,
          configured: c.enabled !== false,
          health: 'unknown' as const,
          source: 'alerts/alert-provider-configs',
          authRef: hasSecret ? `alert_provider_config:${c.id}` : null,
        };
      });
  } catch {
    return [];
  }
}

function elasticsearchEntry(): DataSourceEntry {
  const configured = Boolean(setting('ES_URL'));
  const authRef = hasCredential('es_password')
    ? 'credential:es_password'
    : hasCredential('es_username')
      ? 'credential:es_username'
      : null;
  return {
    id: 'es:platform',
    kind: 'log',
    orgId: null,
    name: 'Elasticsearch（平台日志）',
    configured,
    health: 'unknown',
    source: 'monitor/elasticsearchConnectionStore',
    authRef,
  };
}

function cipipeEntry(): DataSourceEntry {
  const authRef = process.env.CIPIPE_TOKEN
    ? 'env:CIPIPE_TOKEN'
    : process.env.CIPIPE_PASS
      ? 'env:CIPIPE_PASS'
      : process.env.CIPIPE_ADMIN_PASS
        ? 'env:CIPIPE_ADMIN_PASS'
        : null;
  return {
    id: 'cipipe:platform',
    kind: 'cmdb',
    orgId: null,
    name: 'cipipe CMDB / 账单',
    configured: Boolean(process.env.CIPIPE_API_BASE),
    health: 'unknown',
    source: 'modules/cipipe/cipipeClient',
    authRef,
  };
}

function llmEntries(): DataSourceEntry[] {
  let models: Awaited<ReturnType<typeof aiModelRepository.listAll>> = [];
  try {
    models = aiModelRepository.listAll();
  } catch {
    models = [];
  }
  if (models.length === 0) {
    const hasDoubao = Boolean(setting('DOUBAO_API_KEY') || process.env.DOUBAO_API_KEY);
    const hasOpenai = Boolean(setting('OPENAI_API_KEY') || process.env.OPENAI_API_KEY);
    if (!hasDoubao && !hasOpenai) return [];
    return [{
      id: 'llm:platform',
      kind: 'llm',
      orgId: null,
      name: 'LLM（平台默认）',
      configured: true,
      health: 'unknown',
      source: 'settings/llm',
      authRef: hasDoubao ? 'settings:DOUBAO_API_KEY' : 'settings:OPENAI_API_KEY',
    }];
  }
  return models.map((m) => ({
    id: `llm:${m.id}`,
    kind: 'llm' as const,
    orgId: parseTagsOrg(m.tags),
    name: `LLM · ${m.name}`,
    configured: m.enabled === 1 && Boolean(m.api_key || m.api_base),
    health: normalizeHealth(m.last_test_status),
    source: 'ai/ai_models',
    authRef: m.api_key ? `ai_models:${m.id}.api_key` : m.api_base ? `ai_models:${m.id}.api_base` : null,
  }));
}

/** 扫描现有配置，返回统一清单（不含任何凭据值） */
export function listDataSources(): DataSourceEntry[] {
  const entries = [platformZabbix(), ...zabbixProviderEntries(), elasticsearchEntry(), cipipeEntry(), ...llmEntries()];
  return entries.sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || String(a.orgId || '').localeCompare(String(b.orgId || ''))
    || a.name.localeCompare(b.name),
  );
}

/** 纯函数：按管理员/组织范围过滤；平台级 + 自己组织，保留其他租户不可见 */
export function filterDataSourcesByScope(
  entries: DataSourceEntry[],
  isPlatformAdmin: boolean,
  orgIds: string[],
): DataSourceEntry[] {
  if (isPlatformAdmin) return entries;
  return entries.filter((e) => !e.orgId || orgIds.includes(e.orgId));
}

/** 非平台管理员过滤：平台级 + 自己组织；其他租户专属源不可见 */
export function filterDataSourcesForUser(
  entries: DataSourceEntry[],
  userId: string,
): DataSourceEntry[] {
  const scope = userRepository.getScope(userId);
  return filterDataSourcesByScope(entries, scope.isPlatformAdmin, scope.orgIds);
}

/**
 * 解析顺序：本租户专属 → 平台级 → 未接入。不静默落到其他租户。
 */
export function resolveDataSource(
  entries: DataSourceEntry[],
  kind: DataSourceKind,
  orgId?: string | null,
): DataSourceResolveResult {
  const usable = entries.filter((e) => e.kind === kind && e.configured);
  const tenant = orgId ? usable.find((e) => e.orgId === orgId) : undefined;
  if (tenant) return { kind, orgId: orgId || null, level: 'tenant', item: tenant, reason: null };
  const platform = usable.find((e) => !e.orgId && e.id.endsWith(':platform'))
    || usable.find((e) => !e.orgId);
  if (platform) return { kind, orgId: orgId || null, level: 'platform', item: platform, reason: null };
  const allOfKind = entries.filter((e) => e.kind === kind);
  const relevant = allOfKind.filter((e) => !e.orgId || !orgId || e.orgId === orgId);
  const reason = relevant.length > 0
    ? `${KIND_LABELS[kind]}数据源存在但未启用或缺少凭据`
    : `该租户未接入${KIND_LABELS[kind]}`;
  return {
    kind,
    orgId: orgId || null,
    level: 'none',
    item: null,
    reason,
  };
}
