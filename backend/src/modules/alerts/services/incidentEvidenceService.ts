/**
 * =============================================================================
 * 事件回溯 + 取证包
 * =============================================================================
 * 事件聚合根复用 alert_correlation_groups（不新建 incident 表）：
 *   - timeline(groupId)：关联组、成员告警时间、状态时间、是否已有取证包
 *   - collect(groupId)：采集拓扑 / 日志 / 变更 / 指标摘要，只存引用与摘要
 *   - get(groupId)：最新一条取证包
 *
 * 外部依赖全部静默降级：采不到的写 warnings，不阻断其它分区。
 * =============================================================================
 */

import { randomUUID } from 'crypto';
import { alertRepository } from '../../../repositories';
import type { AlertRecord } from '../../../repositories';
import {
  getCipipeCi,
  getCipipeCiChain,
  getCipipeCiImpact,
  getCipipeAudit,
} from '../../cipipe/services/cipipeClient';
import { getLogEvidence, patternsFromTitle } from '../../monitor/services/logEvidenceService';
import type { LogEvidenceSummary } from '../../monitor/services/logEvidenceService';
import { logger } from '../../../utils/logger';

const LOG_WINDOW_BEFORE_MS = 30 * 60 * 1000;
const LOG_WINDOW_AFTER_MS = 10 * 60 * 1000;
const MAX_LOG_HOSTS = 3;
const MAX_LOG_SAMPLES = 3;
const MAX_TOPOLOGY_NODES = 50;
const MAX_CHANGES = 50;
const TEXT_LIMIT = 300;

// ====================== 类型 ======================

export interface IncidentTimelineEvent {
  type: 'created' | 'confirmed' | 'resolved' | 'closed' | 'alert' | 'evidence';
  at: string;
  label: string;
  detail?: string;
  alert_id?: string;
  severity?: string;
}

export interface IncidentTimeline {
  group: Record<string, unknown>;
  status_times: {
    created_at: string | null;
    confirmed_at: string | null;
    resolved_at: string | null;
    closed_at: string | null;
  };
  members: Array<Record<string, unknown>>;
  events: IncidentTimelineEvent[];
  has_evidence: boolean;
  evidence_count: number;
  latest_evidence_at: string | null;
}

export interface EvidenceLogEntry {
  host: string;
  available: boolean;
  reason?: string;
  category: string;
  index: string;
  window: { fromMs: number; toMs: number };
  total_hits: number;
  took_ms: number;
  level_stats: Array<{ key: string; count: number }>;
  pattern_stats: Array<{ pattern: string; count: number }>;
  samples: Array<{ timestamp?: string; level?: string; message: string }>;
}

export interface EvidencePack {
  id: string;
  group_id: string;
  collected_at: string;
  window_start: string | null;
  window_end: string | null;
  topology: Record<string, unknown> | null;
  logs: Record<string, unknown> | null;
  metrics: Record<string, unknown> | null;
  changes: Record<string, unknown> | null;
  warnings: string[];
}

export class IncidentEvidenceNotFoundError extends Error {
  constructor(message = '关联组不存在') {
    super(message);
    this.name = 'IncidentEvidenceNotFoundError';
  }
}

// ====================== 工具 ======================

function toMs(value: unknown): number | null {
  if (!value) return null;
  const ms = new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function clip(value: unknown, limit = TEXT_LIMIT): string {
  const text = value === null || value === undefined ? '' : String(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 写库时间统一用 `YYYY-MM-DD HH:MM:SS`（本地时区）。
 * SQLite 与 MariaDB 的 DATETIME 都按字面量接受，避免 ISO 的 T/Z
 * 在 MariaDB 严格模式下被拒绝。
 */
function formatDbTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 基本脱敏：口令 / token / 手机号 / 身份证。IP 保留（设计明确允许）。 */
export function sanitizeText(input: string): string {
  return input
    .replace(/(password|passwd|pwd)\s*[=:]\s*\S+/gi, '$1=***')
    .replace(/(token|api[_-]?key|secret|authorization)\s*[=:]\s*\S+/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer ***')
    .replace(/\b1[3-9]\d{9}\b/g, '***')
    .replace(/\b\d{17}[\dXx]\b/g, '***')
    .replace(/\b\d{15}\b/g, '***');
}

function alertMeta(alert: AlertRecord | undefined): Record<string, unknown> {
  if (!alert?.metadata) return {};
  if (typeof alert.metadata === 'string') return parseJson<Record<string, unknown>>(alert.metadata, {});
  return alert.metadata as unknown as Record<string, unknown>;
}

function hostCandidates(alert: AlertRecord | undefined): string[] {
  const meta = alertMeta(alert);
  const values = [meta.zabbix_host, meta.host, meta.hostname, meta.instance, meta.zabbix_host_ip];
  return values
    .map(v => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function summarizeLog(host: string, summary: LogEvidenceSummary): EvidenceLogEntry {
  return {
    host,
    available: summary.available,
    reason: summary.reason,
    category: summary.category,
    index: summary.index,
    window: summary.window,
    total_hits: summary.totalHits,
    took_ms: summary.tookMs,
    level_stats: summary.levelStats,
    pattern_stats: summary.patternStats,
    samples: summary.samples.slice(0, MAX_LOG_SAMPLES).map(s => ({
      timestamp: s.timestamp,
      level: s.level,
      message: sanitizeText(clip(s.message)),
    })),
  };
}

// ====================== 服务 ======================

class IncidentEvidenceService {
  /**
   * 事件回溯时间线：状态时间 + 成员告警时间，按时间正序。
   */
  timeline(groupId: string): IncidentTimeline | null {
    const detail = alertRepository.correlations.getGroupDetail(groupId);
    if (!detail.group) return null;

    const group = detail.group as unknown as Record<string, unknown>;
    const members = detail.members as unknown as Array<Record<string, unknown>>;
    const events: IncidentTimelineEvent[] = [];

    const createdAt = (group.created_at as string | undefined) ?? null;
    const confirmedAt = (group.confirmed_at as string | undefined) ?? null;
    const resolvedAt = (group.resolved_at as string | undefined) ?? null;
    const closedAt = (group.closed_at as string | undefined) ?? null;

    if (createdAt) {
      events.push({ type: 'created', at: createdAt, label: '事件创建', detail: '关联分组生成' });
    }
    for (const m of members) {
      const at = (m.alert_created_at as string | undefined) || (m.created_at as string | undefined);
      if (!at) continue;
      events.push({
        type: 'alert',
        at,
        label: `告警：${clip(m.title ?? m.alert_id, 120)}`,
        detail: [m.severity, m.is_root ? '根因' : '关联'].filter(Boolean).join(' · '),
        alert_id: m.alert_id as string | undefined,
        severity: m.severity as string | undefined,
      });
    }
    if (confirmedAt) {
      events.push({ type: 'confirmed', at: confirmedAt, label: '事件已确认', detail: clip(group.root_cause, 120) });
    }
    if (resolvedAt) {
      events.push({ type: 'resolved', at: resolvedAt, label: '事件已解决', detail: clip(group.root_cause, 120) });
    }
    if (closedAt) {
      events.push({ type: 'closed', at: closedAt, label: '事件已关闭' });
    }

    const latest = alertRepository.evidence.latestByGroup(groupId);
    const count = alertRepository.evidence.countByGroup(groupId);
    if (latest) {
      events.push({
        type: 'evidence',
        at: latest.collected_at,
        label: '已采集取证包',
        detail: `第 ${count} 次采集`,
      });
    }

    events.sort((a, b) => (toMs(a.at) ?? 0) - (toMs(b.at) ?? 0));

    return {
      group,
      status_times: {
        created_at: createdAt,
        confirmed_at: confirmedAt,
        resolved_at: resolvedAt,
        closed_at: closedAt,
      },
      members,
      events,
      has_evidence: count > 0,
      evidence_count: count,
      latest_evidence_at: latest?.collected_at ?? null,
    };
  }

  /**
   * 采集取证包：只存引用 / 摘要 / 命中数，原始日志留给 ES。
   */
  async collect(groupId: string): Promise<EvidencePack> {
    const detail = alertRepository.correlations.getGroupDetail(groupId);
    if (!detail.group) throw new IncidentEvidenceNotFoundError();

    const group = detail.group;
    const members = detail.members as unknown as Array<Record<string, unknown>>;
    const warnings: string[] = [];

    const alertRows = members
      .map(m => ({ member: m, alert: alertRepository.getById(String(m.alert_id)) }))
      .filter((x): x is { member: Record<string, unknown>; alert: AlertRecord } => !!x.alert);

    // ── 根因 CI：root_alert_id 优先，其次成员中第一个非空 ci_id ──
    let ciId = '';
    if (group.root_alert_id) {
      ciId = String(alertRepository.getById(group.root_alert_id)?.ci_id || '');
    }
    if (!ciId) {
      const found = alertRows.find(x => x.alert.ci_id);
      ciId = found ? String(found.alert.ci_id) : '';
    }
    if (!ciId) {
      warnings.push('未找到根因 CI：告警尚未贴到 CMDB，拓扑 / 变更 / 指标无法采集');
    }

    // ── 时间窗：首次告警前 30 分钟 ~ 最后告警后 10 分钟 ──
    const times = [
      toMs(group.created_at),
      ...alertRows.map(x => toMs(x.member.alert_created_at) ?? toMs(x.alert.created_at)),
    ].filter((v): v is number => v !== null);
    const startMs = (times.length ? Math.min(...times) : Date.now()) - LOG_WINDOW_BEFORE_MS;
    const endMs = (times.length ? Math.max(...times) : Date.now()) + LOG_WINDOW_AFTER_MS;

    // ── CI 摘要（供日志主机名兜底） ──
    let ciName = '';
    let ciBrief: Record<string, unknown> | null = null;
    if (ciId) {
      const ciRes = await getCipipeCi(ciId);
      if (ciRes.ok && ciRes.data?.ok) {
        const ci = ciRes.data.ci || {};
        ciName = String(ci.display_name || ci.name || '');
        ciBrief = {
          id: ci.id,
          name: ciName,
          type: ci.ci_type || '',
          org_id: ci.org_id || '',
          lifecycle: ci.lifecycle_state || '',
        };
      } else {
        warnings.push(`CI ${ciId} 详情未取到：${ciRes.error || 'cipipe 无返回'}`);
      }
    }

    // ── 拓扑 / 日志 / 变更并行采集，各自降级 ──
    const topologyPromise = this.collectTopology(ciId, ciBrief, warnings);
    const logsPromise = this.collectLogs(alertRows, ciName, group.title, startMs, endMs, warnings);
    const changesPromise = this.collectChanges(ciId, warnings);
    const [topology, logs, changes] = await Promise.all([topologyPromise, logsPromise, changesPromise]);

    // 指标：本期没有统一指标接口，明确留空，不造假。
    const metrics = { available: false, reason: '指标快照未接入（本期无统一指标接口）' };
    warnings.push('指标快照未接入：本期没有统一指标接口，未采集指标数据');

    const pack: EvidencePack = {
      id: randomUUID(),
      group_id: groupId,
      collected_at: formatDbTime(Date.now()),
      window_start: formatDbTime(startMs),
      window_end: formatDbTime(endMs),
      topology,
      logs,
      metrics,
      changes,
      warnings: unique(warnings),
    };

    alertRepository.evidence.insert({
      id: pack.id,
      group_id: pack.group_id,
      collected_at: pack.collected_at,
      window_start: pack.window_start,
      window_end: pack.window_end,
      topology_json: JSON.stringify(pack.topology),
      logs_json: JSON.stringify(pack.logs),
      metrics_json: JSON.stringify(pack.metrics),
      changes_json: JSON.stringify(pack.changes),
      warnings_json: JSON.stringify(pack.warnings),
    });

    logger.info(
      `🧾 [incidentEvidence] group=${groupId} ci=${ciId || '-'} logs=${(pack.logs?.hosts as unknown[] | undefined)?.length ?? 0} warnings=${pack.warnings.length}`,
    );
    return pack;
  }

  /**
   * 读最新取证包；没有采集过返回 null。
   */
  get(groupId: string): EvidencePack | null {
    const row = alertRepository.evidence.latestByGroup(groupId);
    if (!row) return null;
    return {
      id: row.id,
      group_id: row.group_id,
      collected_at: row.collected_at,
      window_start: row.window_start ?? null,
      window_end: row.window_end ?? null,
      topology: parseJson<Record<string, unknown> | null>(row.topology_json, null),
      logs: parseJson<Record<string, unknown> | null>(row.logs_json, null),
      metrics: parseJson<Record<string, unknown> | null>(row.metrics_json, null),
      changes: parseJson<Record<string, unknown> | null>(row.changes_json, null),
      warnings: parseJson<string[]>(row.warnings_json, []),
    };
  }

  // ---------------------- 分区采集 ----------------------

  private async collectTopology(
    ciId: string,
    ciBrief: Record<string, unknown> | null,
    warnings: string[],
  ): Promise<Record<string, unknown> | null> {
    if (!ciId) return null;

    const chain: Record<string, unknown> = { available: false };
    const impact: Record<string, unknown> = { available: false };

    const chainRes = await getCipipeCiChain(ciId);
    if (chainRes.ok && chainRes.data?.ok) {
      const hops = (chainRes.data.hops || []) as Array<Record<string, unknown>>;
      const gaps = (chainRes.data.gaps || []) as Array<Record<string, unknown>>;
      chain.available = true;
      chain.hops = hops;
      chain.gaps = gaps;
      chain.hop_count = hops.length;
      if (gaps.length > 0) {
        warnings.push(`拓扑链有 ${gaps.length} 处缺口（${gaps.map(g => String(g.relation || '')).join(', ')}）`);
      }
    } else {
      chain.reason = chainRes.error || 'cipipe chain 无返回';
      warnings.push(`拓扑链未取到：${chain.reason as string}`);
    }

    const impactRes = await getCipipeCiImpact(ciId, 2, 'both');
    if (impactRes.ok && impactRes.data?.ok) {
      const nodes = (impactRes.data.nodes || []) as Array<Record<string, unknown>>;
      const edges = (impactRes.data.edges || []) as Array<Record<string, unknown>>;
      impact.available = true;
      impact.node_count = nodes.length;
      impact.edge_count = edges.length;
      impact.truncated = nodes.length > MAX_TOPOLOGY_NODES;
      impact.nodes = nodes.slice(0, MAX_TOPOLOGY_NODES);
    } else {
      impact.reason = impactRes.error || 'cipipe impact 无返回';
      warnings.push(`影响范围未取到：${impact.reason as string}`);
    }

    return { ci: ciBrief, chain, impact };
  }

  private async collectLogs(
    alertRows: Array<{ member: Record<string, unknown>; alert: AlertRecord }>,
    ciName: string,
    groupTitle: string,
    startMs: number,
    endMs: number,
    warnings: string[],
  ): Promise<Record<string, unknown> | null> {
    const hosts = unique([
      ...alertRows.flatMap(x => hostCandidates(x.alert)),
      ...(ciName ? [ciName] : []),
    ]).slice(0, MAX_LOG_HOSTS);

    if (hosts.length === 0) {
      warnings.push('未能从告警或 CI 中识别主机名，日志证据跳过');
      return { available: false, reason: '未识别到主机名', hosts: [] };
    }

    const extraPatterns = patternsFromTitle(groupTitle);
    const results = await Promise.all(
      hosts.map(async host => {
        try {
          const summary = await getLogEvidence({
            hostName: host,
            fromMs: startMs,
            toMs: endMs,
            extraPatterns,
            maxSamples: MAX_LOG_SAMPLES,
          });
          if (!summary.available && summary.reason) {
            warnings.push(`日志证据（${host}）未取到：${summary.reason}`);
          }
          return summarizeLog(host, summary);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          warnings.push(`日志证据（${host}）异常：${reason}`);
          return null;
        }
      }),
    );

    const entries = results.filter((x): x is EvidenceLogEntry => !!x);
    return {
      available: entries.some(e => e.available),
      hosts: entries,
      query: { from_ms: startMs, to_ms: endMs, patterns: extraPatterns },
    };
  }

  private async collectChanges(ciId: string, warnings: string[]): Promise<Record<string, unknown> | null> {
    if (!ciId) return null;
    const res = await getCipipeAudit(ciId, MAX_CHANGES);
    if (!res.ok || !res.data?.ok) {
      warnings.push(`变更记录未取到：${res.error || 'cipipe audit 无返回'}`);
      return { available: false, reason: res.error || 'cipipe audit 无返回', items: [] };
    }
    const items = ((res.data.items || []) as Array<Record<string, unknown>>).slice(0, MAX_CHANGES).map(item => ({
      id: item.id,
      attr: item.attr,
      action: item.action,
      old_value: sanitizeText(clip(item.old_value)),
      new_value: sanitizeText(clip(item.new_value)),
      source_id: item.source_id,
      changed_at: item.changed_at,
      note: sanitizeText(clip(item.note)),
    }));
    return { available: true, count: items.length, items };
  }
}

export const incidentEvidenceService = new IncidentEvidenceService();
