import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Loader2,
  AlertTriangle,
  RefreshCw,
  Network,
  FileText,
  GitCompare,
  Activity,
  Package,
  CheckCircle2,
} from 'lucide-react';
import clsx from 'clsx';
import api from '../../../lib/api';
import { useToast } from '../../../contexts/ToastContext';
import { formatTime } from './alertCorrelationTypes';

interface EvidenceLogEntry {
  host: string;
  available: boolean;
  reason?: string;
  category: string;
  index: string;
  total_hits: number;
  took_ms: number;
  level_stats: Array<{ key: string; count: number }>;
  pattern_stats: Array<{ pattern: string; count: number }>;
  samples: Array<{ timestamp?: string; level?: string; message: string }>;
}

interface TopologyHop {
  seq: number;
  relation: string;
  status: string;
  reason?: string;
}

interface ImpactNode {
  id: number;
  name: string;
  type: string;
  depth: number;
}

interface EvidencePack {
  id: string;
  group_id: string;
  collected_at: string;
  window_start: string | null;
  window_end: string | null;
  topology: {
    ci?: { id?: number; name?: string; type?: string; org_id?: string } | null;
    chain?: { available: boolean; reason?: string; hops?: TopologyHop[]; gaps?: TopologyHop[]; hop_count?: number };
    impact?: { available: boolean; reason?: string; node_count?: number; edge_count?: number; nodes?: ImpactNode[] };
  } | null;
  logs: {
    available: boolean;
    reason?: string;
    hosts?: EvidenceLogEntry[];
  } | null;
  metrics: { available: boolean; reason?: string } | null;
  changes: {
    available: boolean;
    reason?: string;
    count?: number;
    items?: Array<{
      id: number;
      attr: string;
      action: string;
      old_value: string;
      new_value: string;
      source_id?: string;
      changed_at: string;
    }>;
  } | null;
  warnings: string[];
}

interface IncidentEvidencePanelProps {
  groupId: string;
}

function Section({
  icon: Icon,
  title,
  children,
  right,
}: {
  icon: typeof Network;
  title: string;
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-background">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/50">
        <span className="flex items-center gap-2 text-xs font-medium text-text-primary">
          <Icon className="w-3.5 h-3.5 text-text-secondary" />
          {title}
        </span>
        {right}
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

function Unavailable({ reason }: { reason?: string }) {
  return (
    <p className="text-xs text-text-tertiary flex items-start gap-1.5">
      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-yellow-500" />
      {reason || '未采集到数据'}
    </p>
  );
}

export default function IncidentEvidencePanel({ groupId }: IncidentEvidencePanelProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['incident-evidence', groupId],
    queryFn: () => api.get(`/alert-correlation/groups/${groupId}/evidence`).then(r => r.data as EvidencePack | null),
    enabled: !!groupId,
  });

  const collect = useMutation({
    mutationFn: () => api.post(`/alert-correlation/groups/${groupId}/evidence`).then(r => r.data as EvidencePack),
    onSuccess: (pack) => {
      queryClient.setQueryData(['incident-evidence', groupId], pack);
      queryClient.invalidateQueries({ queryKey: ['incident-timeline', groupId] });
      toast.success(`取证包已采集${pack.warnings.length ? `（${pack.warnings.length} 条提示）` : ''}`);
    },
    onError: (err: Error) => {
      toast.error(`取证包采集失败：${err.message || '未知错误'}`);
    },
  });

  const collectButton = (
    <button
      onClick={() => collect.mutate()}
      disabled={collect.isPending}
      className="px-2.5 py-1 text-xs bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 rounded-lg hover:bg-cyan-500/20 transition-all disabled:opacity-50 flex items-center gap-1.5"
    >
      {collect.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
      {data ? '重新采集' : '采集取证包'}
    </button>
  );

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8 text-text-tertiary">
        <Loader2 className="w-5 h-5 animate-spin mr-2" />
        <span className="text-sm">加载取证包…</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-start gap-2 p-3 rounded-lg border border-status-failed/30 bg-status-failed/5 text-status-failed text-sm">
        <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <span>取证包加载失败：{(error as Error)?.message || '接口无返回'}</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-background/50 p-6 flex flex-col items-center justify-center text-center">
        <Package className="w-9 h-9 text-text-tertiary opacity-50 mb-2" />
        <p className="text-sm text-text-secondary">该事件尚未采集取证包</p>
        <p className="text-xs text-text-tertiary mt-1 mb-3">
          会收集拓扑、日志、变更摘要；采不到的分区会写明原因。
        </p>
        {collectButton}
      </div>
    );
  }

  const chain = data.topology?.chain;
  const impact = data.topology?.impact;
  const logs = data.logs;
  const logHosts = logs?.hosts ?? [];
  const changes = data.changes;
  const metrics = data.metrics;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-medium text-text-primary">取证包</h4>
          <p className="text-xs text-text-tertiary mt-0.5">
            采集于 {formatTime(data.collected_at)} · 窗口 {formatTime(data.window_start)} ~ {formatTime(data.window_end)}
          </p>
        </div>
        {collectButton}
      </div>

      {data.warnings.length > 0 && (
        <div className="p-3 rounded-lg border border-yellow-500/30 bg-yellow-500/5">
          <p className="text-xs font-medium text-yellow-400 mb-1 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />
            采集提示（{data.warnings.length}）
          </p>
          <ul className="space-y-0.5">
            {data.warnings.map((w, i) => (
              <li key={i} className="text-xs text-yellow-200/80">· {w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <Section
          icon={Network}
          title="拓扑"
          right={data.topology?.ci?.name ? (
            <span className="text-[11px] text-text-tertiary truncate max-w-[45%]">{data.topology.ci.name}</span>
          ) : undefined}
        >
          {!data.topology ? (
            <Unavailable reason="未找到根因 CI，未采集拓扑" />
          ) : (
            <div className="space-y-2">
              {chain?.available ? (
                <div className="text-xs text-text-secondary">
                  <span className="text-text-primary">依赖链</span>：{chain.hop_count ?? 0} 跳
                  {chain.gaps && chain.gaps.length > 0 && (
                    <span className="text-yellow-400 ml-1">· {chain.gaps.length} 处缺口</span>
                  )}
                  {chain.hops && chain.hops.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {chain.hops.map((hop, i) => (
                        <span
                          key={i}
                          className={clsx(
                            'px-1.5 py-0.5 rounded border text-[11px]',
                            hop.status === 'ok'
                              ? 'border-emerald-500/30 text-emerald-400 bg-emerald-500/5'
                              : 'border-yellow-500/30 text-yellow-400 bg-yellow-500/5',
                          )}
                        >
                          {hop.relation}:{hop.status}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <Unavailable reason={chain?.reason || '依赖链未采集'} />
              )}
              {impact?.available ? (
                <p className="text-xs text-text-secondary">
                  <span className="text-text-primary">影响范围</span>：{impact.node_count ?? 0} 个节点 / {impact.edge_count ?? 0} 条关系
                </p>
              ) : (
                <Unavailable reason={impact?.reason || '影响范围未采集'} />
              )}
              {impact?.nodes && impact.nodes.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {impact.nodes.slice(0, 8).map(node => (
                    <span key={node.id} className="px-1.5 py-0.5 rounded bg-surface border border-border/60 text-[11px] text-text-secondary">
                      {node.name || node.id}
                    </span>
                  ))}
                  {impact.nodes.length > 8 && (
                    <span className="text-[11px] text-text-tertiary">+{impact.nodes.length - 8}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </Section>

        <Section icon={FileText} title="日志">
          {logHosts.length === 0 ? (
            <Unavailable reason={logs?.reason || '未识别到主机名，未采集日志'} />
          ) : (
            <div className="space-y-2">
              {logHosts.map(entry => (
                <div key={entry.host} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-text-primary font-mono truncate">{entry.host}</span>
                    {entry.available ? (
                      <span className="text-emerald-400 flex items-center gap-1 flex-shrink-0">
                        <CheckCircle2 className="w-3 h-3" />
                        {entry.total_hits} 条命中
                      </span>
                    ) : (
                      <span className="text-yellow-400 flex-shrink-0">未取到</span>
                    )}
                  </div>
                  {!entry.available ? (
                    <p className="text-text-tertiary mt-0.5">{entry.reason || 'ES 无返回'}</p>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {entry.level_stats.slice(0, 4).map(s => (
                          <span key={s.key} className="px-1.5 py-0.5 rounded bg-surface border border-border/60 text-[11px] text-text-secondary">
                            {s.key}: {s.count}
                          </span>
                        ))}
                        {entry.pattern_stats.slice(0, 4).map(s => (
                          <span key={s.pattern} className="px-1.5 py-0.5 rounded bg-surface border border-border/60 text-[11px] text-text-secondary">
                            {s.pattern}: {s.count}
                          </span>
                        ))}
                      </div>
                      {entry.samples.length > 0 && (
                        <div className="mt-1 space-y-0.5">
                          {entry.samples.map((sample, i) => (
                            <p key={i} className="text-[11px] text-text-tertiary font-mono truncate" title={sample.message}>
                              {sample.message}
                            </p>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section icon={GitCompare} title="变更">
          {!changes?.available ? (
            <Unavailable reason={changes?.reason || '变更记录未采集'} />
          ) : !changes.items || changes.items.length === 0 ? (
            <p className="text-xs text-text-tertiary">近 {changes.count ?? 0} 条变更记录为空</p>
          ) : (
            <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
              {changes.items.slice(0, 10).map(item => (
                <div key={item.id} className="text-xs border-b border-border/40 pb-1 last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-text-primary font-mono truncate">{item.attr}</span>
                    <span className="text-text-tertiary flex-shrink-0">{formatTime(item.changed_at)}</span>
                  </div>
                  <p className="text-text-secondary break-words">
                    {item.action}：{item.old_value || '∅'} → {item.new_value || '∅'}
                  </p>
                </div>
              ))}
              {(changes.items.length > 10 || (changes.count ?? 0) > 10) && (
                <p className="text-[11px] text-text-tertiary">仅展示最近 10 条，共 {changes.count ?? changes.items.length} 条</p>
              )}
            </div>
          )}
        </Section>

        <Section icon={Activity} title="指标">
          {!metrics?.available ? (
            <Unavailable reason={metrics?.reason || '指标快照未接入'} />
          ) : (
            <p className="text-xs text-text-secondary">指标快照已采集</p>
          )}
        </Section>
      </div>
    </div>
  );
}
