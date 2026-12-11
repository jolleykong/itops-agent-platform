import { useQuery } from '@tanstack/react-query';
import {
  Loader2,
  AlertTriangle,
  Bell,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  PlusCircle,
  PackageCheck,
} from 'lucide-react';
import clsx from 'clsx';
import api from '../../../lib/api';
import { formatTime, statusColors, statusLabels } from './alertCorrelationTypes';

interface TimelineEvent {
  type: 'created' | 'confirmed' | 'resolved' | 'closed' | 'alert' | 'evidence';
  at: string;
  label: string;
  detail?: string;
  alert_id?: string;
  severity?: string;
}

interface TimelineStatusTimes {
  created_at: string | null;
  confirmed_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
}

interface TimelineResponse {
  group: { id: string; status: string; title: string };
  status_times: TimelineStatusTimes;
  events: TimelineEvent[];
  has_evidence: boolean;
  evidence_count: number;
  latest_evidence_at: string | null;
}

interface IncidentTimelinePanelProps {
  groupId: string;
}

const eventStyles: Record<TimelineEvent['type'], { icon: typeof Bell; className: string }> = {
  created: { icon: PlusCircle, className: 'text-purple-400 bg-purple-500/10' },
  alert: { icon: Bell, className: 'text-orange-400 bg-orange-500/10' },
  confirmed: { icon: ShieldCheck, className: 'text-blue-400 bg-blue-500/10' },
  resolved: { icon: CheckCircle2, className: 'text-emerald-400 bg-emerald-500/10' },
  closed: { icon: XCircle, className: 'text-slate-400 bg-slate-500/10' },
  evidence: { icon: PackageCheck, className: 'text-cyan-400 bg-cyan-500/10' },
};

export default function IncidentTimelinePanel({ groupId }: IncidentTimelinePanelProps) {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['incident-timeline', groupId],
    queryFn: () => api.get(`/alert-correlation/groups/${groupId}/timeline`).then(r => r.data as TimelineResponse),
    enabled: !!groupId,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8 text-text-tertiary">
        <Loader2 className="w-5 h-5 animate-spin mr-2" />
        <span className="text-sm">加载事件回溯…</span>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="flex items-start gap-2 p-3 rounded-lg border border-status-failed/30 bg-status-failed/5 text-status-failed text-sm">
        <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <span>事件回溯加载失败：{(error as Error)?.message || '接口无返回'}</span>
      </div>
    );
  }

  const times: Array<{ label: string; value: string | null }> = [
    { label: '创建', value: data.status_times.created_at },
    { label: '确认', value: data.status_times.confirmed_at },
    { label: '解决', value: data.status_times.resolved_at },
    { label: '关闭', value: data.status_times.closed_at },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium text-text-primary">事件回溯</h4>
        <div className="flex items-center gap-2">
          <span
            className={clsx(
              'text-xs px-2 py-0.5 rounded-full border',
              statusColors[data.group.status] || 'bg-slate-500/10 text-slate-400 border-slate-500/30',
            )}
          >
            {statusLabels[data.group.status] || data.group.status}
          </span>
          <span className="text-xs text-text-tertiary">
            取证包 {data.has_evidence ? `已采集 ${data.evidence_count} 次` : '未采集'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {times.map(item => (
          <div key={item.label} className="bg-background rounded-lg border border-border/60 px-3 py-2">
            <p className="text-[11px] text-text-tertiary">{item.label}</p>
            <p className="text-xs text-text-primary mt-0.5 break-all">{formatTime(item.value)}</p>
          </div>
        ))}
      </div>

      {data.events.length === 0 ? (
        <div className="py-6 text-center text-sm text-text-tertiary">暂无时间线事件</div>
      ) : (
        <ol className="relative border-l border-border/60 ml-2 space-y-3 pl-4">
          {data.events.map((event, idx) => {
            const style = eventStyles[event.type] || eventStyles.alert;
            const Icon = style.icon;
            return (
              <li key={`${event.type}-${event.at}-${idx}`} className="relative">
                <span
                  className={clsx(
                    'absolute -left-[25px] top-0.5 w-5 h-5 rounded-full flex items-center justify-center',
                    style.className,
                  )}
                >
                  <Icon className="w-3 h-3" />
                </span>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-text-primary break-words">{event.label}</p>
                    {event.detail && (
                      <p className="text-xs text-text-secondary mt-0.5 break-words">{event.detail}</p>
                    )}
                  </div>
                  <span className="text-xs text-text-tertiary flex-shrink-0 whitespace-nowrap">
                    {formatTime(event.at)}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
