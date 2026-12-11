/**
 * AI 工作台读模型（2026-12-11）
 *
 * 只做汇总，不写库、不触发 AI 调用。四个模块的数据来源：
 *   - AI 行为   → ai_actions
 *   - AI 巡检   → linkage 巡检中心（SNMP / SSH / 合规）
 *   - 态势感知  → alerts / 关联组 / CMDB 资源统计
 *   - 容量感知  → cipipe 容量字段尚未接入，明确返回“未采集”
 *
 * 依赖规则：本文件位于 service 层，可读 repository；
 * 其它模块的数据一律走其 service，不直连 repository。
 */

import {
  listAiActions,
  userRepository,
  type AiActionRecord,
} from '../../../repositories';
import { alertCrudService } from '../../alerts/services/alertCrudService';
import { alertCorrelationService } from '../../alerts/services/alertCorrelationService';
import { linkageService } from '../../linkage/services/linkageService';
import { buildResourceStats } from '../../dc/services/resourceStatsService';
import { cachedReport } from '../../dc/services/reportCache';
import type { ResourceStats } from '../../dc/services/resourceStatsService';
import { logger } from '../../../utils/logger';

export interface WorkbenchAction extends AiActionRecord {
  username?: string | null;
}

export interface WorkbenchSummary {
  generatedAt: string;
  ai: {
    total: number;
    last24h: number;
    success: number;
    error: number;
    avgDurationMs: number | null;
    topCapabilities: Array<{ capability: string; count: number }>;
  };
  alerts: {
    total: number;
    byStatus: Array<{ status: string; count: number }>;
    bySeverity: Array<{ severity: string; count: number }>;
    byOrg: Array<{ orgId: string | null; count: number }>;
  };
  correlation: {
    totalGroups: number;
    openGroups: number;
    confirmedGroups: number;
    resolvedGroups: number;
    autoDetected: number;
    avgGroupSize: number;
  };
  inspection: {
    total: number;
    inspections: number;
    analyses: number;
    success: number;
    failed: number;
  };
  resources: ResourceStats | null;
  resourceGap: string | null;
  capacity: {
    available: false;
    reason: string;
    fields: string[];
  };
}

/** 越权访问组织数据时抛出，由 routes 映射为 403 */
export class WorkbenchForbiddenError extends Error {
  constructor(message = '无权访问该组织') {
    super(message);
    this.name = 'WorkbenchForbiddenError';
  }
}

function enrichUsernames(records: AiActionRecord[]): WorkbenchAction[] {
  const cache = new Map<string, string | null>();
  return records.map((r) => {
    let username: string | null = null;
    if (r.user_id) {
      if (!cache.has(r.user_id)) {
        const u = userRepository.getByIdSafe(r.user_id);
        cache.set(r.user_id, u?.username ?? null);
      }
      username = cache.get(r.user_id) ?? null;
    }
    return { ...r, username };
  });
}

/** AI 行为列表（支持关键字过滤） */
export function listActions(limit = 100, q?: string): WorkbenchAction[] {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return enrichUsernames(listAiActions(safeLimit, q));
}

function summarizeActions(actions: AiActionRecord[]) {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  let last24h = 0;
  let success = 0;
  let error = 0;
  let durationSum = 0;
  let durationCount = 0;
  const capabilityCount = new Map<string, number>();

  for (const a of actions) {
    if (a.created_at && a.created_at >= cutoff) last24h += 1;
    if (a.status === 'success') success += 1;
    else error += 1;
    if (a.duration_ms !== null && a.duration_ms !== undefined && Number.isFinite(a.duration_ms)) {
      durationSum += a.duration_ms;
      durationCount += 1;
    }
    capabilityCount.set(a.capability, (capabilityCount.get(a.capability) ?? 0) + 1);
  }

  const topCapabilities = Array.from(capabilityCount.entries())
    .map(([capability, count]) => ({ capability, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    total: actions.length,
    last24h,
    success,
    error,
    avgDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
    topCapabilities,
  };
}

function summarizeOrgs(alerts: Array<{ org_id?: string | null }>) {
  const counts = new Map<string, number>();
  for (const a of alerts) {
    const key = a.org_id || '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([orgId, count]) => ({ orgId: orgId || null, count }))
    .sort((a, b) => b.count - a.count);
}

interface ResourceScopeResult {
  org?: string;
  emptyReason?: string;
}

/**
 * 复用 /dc/resource-stats 的租户收窄规则：
 * 平台管理员可看全部；单组织用户强制收窄；多组织用户未选组织时不汇总。
 */
function resolveResourceScope(userId?: string, requestedOrg?: string): ResourceScopeResult {
  const org = requestedOrg?.trim() || undefined;
  if (!userId) return { org };

  const scope = userRepository.getScope(userId);
  if (scope.isPlatformAdmin || scope.orgIds.length === 0) return { org };

  if (org && !scope.orgIds.includes(org)) {
    throw new WorkbenchForbiddenError();
  }
  if (!org && scope.orgIds.length === 1) return { org: scope.orgIds[0] };
  if (!org) {
    return { emptyReason: '当前账号关联多个组织，未选择组织时不汇总资源' };
  }
  return { org };
}

async function loadResourceStats(
  userId?: string,
  requestedOrg?: string,
): Promise<{ resources: ResourceStats | null; gap: string | null }> {
  const scope = resolveResourceScope(userId, requestedOrg);
  if (scope.emptyReason) return { resources: null, gap: scope.emptyReason };
  const key = `rs:${scope.org || 'all'}`;
  try {
    const r = await cachedReport(
      key,
      () => buildResourceStats(true, scope.org),
      { ttlMs: 10 * 60 * 1000 },
    );
    return { resources: r.data, gap: null };
  } catch (err) {
    logger.warn(`[ai-workbench] resource stats failed: ${(err as Error).message}`);
    return { resources: null, gap: '资源统计暂不可用（CMDB 数据源未返回）' };
  }
}

/** AI 工作台总览 */
export async function getSummary(
  userId?: string,
  requestedOrg?: string,
): Promise<WorkbenchSummary> {
  const actions = listAiActions(500);
  const alertStats = alertCrudService.getStats();
  const recentAlerts = alertCrudService.listAlerts({ limit: '500' });
  const correlationStats = alertCorrelationService.getStats();
  const confirmed = alertCorrelationService.getGroups({
    status: 'confirmed',
    limit: 1,
    offset: 0,
  }).total;
  const inspection = linkageService.getInspectionCenter(undefined, undefined, undefined, 50);
  const { resources, gap } = await loadResourceStats(userId, requestedOrg);

  return {
    generatedAt: new Date().toISOString(),
    ai: summarizeActions(actions),
    alerts: {
      total: alertStats.total,
      byStatus: alertStats.byStatus,
      bySeverity: alertStats.bySeverity,
      byOrg: summarizeOrgs(recentAlerts),
    },
    correlation: {
      totalGroups: correlationStats.total_groups,
      openGroups: correlationStats.open_groups,
      confirmedGroups: confirmed,
      resolvedGroups: correlationStats.resolved_groups,
      autoDetected: correlationStats.auto_detected,
      avgGroupSize: correlationStats.avg_group_size,
    },
    inspection: {
      total: inspection.counts.total,
      inspections: inspection.counts.inspections,
      analyses: inspection.counts.analyses,
      success: inspection.counts.success,
      failed: inspection.counts.failed,
    },
    resources,
    resourceGap: gap,
    capacity: {
      available: false,
      reason: '容量字段未采集',
      fields: ['资源用量趋势', '预计写满时间', '扩缩容建议'],
    },
  };
}
