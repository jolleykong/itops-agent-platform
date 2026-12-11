// 告警关联组（事件聚合根）前端共享类型与展示映射

export interface CorrelationGroup {
  id: string;
  title: string;
  status: string;
  severity: string;
  alert_count: number;
  device_ids: string;
  root_alert_id?: string;
  root_cause?: string;
  auto_detected: number;
  created_at: string;
  updated_at: string;
  resolved_at?: string;
  confirmed_at?: string;
  closed_at?: string;
  member_count: number;
}

export interface GroupMember {
  id: string;
  group_id: string;
  alert_id: string;
  title?: string;
  content?: string;
  severity?: string;
  source?: string;
  status?: string;
  is_root: number;
  alert_created_at?: string;
}

export interface GroupDetail {
  group: CorrelationGroup;
  members: GroupMember[];
}

export const severityColors: Record<string, string> = {
  critical: 'bg-status-failed/10 text-status-failed border-status-failed/30',
  high: 'bg-orange-500/10 text-orange-400 border-orange-500/30',
  medium: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30',
  low: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
};

export const statusLabels: Record<string, string> = {
  open: '待处理',
  confirmed: '已确认',
  resolved: '已解决',
  closed: '已关闭',
};

export const statusColors: Record<string, string> = {
  open: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30',
  confirmed: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
  resolved: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
  closed: 'bg-slate-500/10 text-slate-400 border-slate-500/30',
};

export function formatTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}
