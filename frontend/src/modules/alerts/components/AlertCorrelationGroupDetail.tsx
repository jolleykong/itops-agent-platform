import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Layers,
  X,
  Loader2,
  AlertTriangle,
  Trash2,
  Shield,
  CheckCircle2,
  ExternalLink,
  Bell,
  Clock,
} from 'lucide-react';
import clsx from 'clsx';
import api from '../../../lib/api';
import { useToast } from '../../../contexts/ToastContext';
import IncidentTimelinePanel from './IncidentTimelinePanel';
import IncidentEvidencePanel from './IncidentEvidencePanel';
import {
  severityColors,
  statusLabels,
  statusColors,
  formatTime,
} from './alertCorrelationTypes';
import type { GroupDetail, GroupMember } from './alertCorrelationTypes';

interface AlertCorrelationGroupDetailProps {
  groupId: string;
  onClose: () => void;
  onDeleted: () => void;
}

type DetailTab = 'detail' | 'timeline' | 'evidence';

const TABS: Array<{ key: DetailTab; label: string }> = [
  { key: 'detail', label: '事件详情' },
  { key: 'timeline', label: '事件回溯' },
  { key: 'evidence', label: '取证包' },
];

export default function AlertCorrelationGroupDetail({
  groupId,
  onClose,
  onDeleted,
}: AlertCorrelationGroupDetailProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<DetailTab>('detail');

  const { data: detail, isLoading, isError, error } = useQuery({
    queryKey: ['alert-correlation-group-detail', groupId],
    queryFn: () => api.get(`/alert-correlation/groups/${groupId}`).then(r => r.data as GroupDetail),
    enabled: !!groupId,
  });

  const invalidateGroup = () => {
    queryClient.invalidateQueries({ queryKey: ['alert-correlation-groups'] });
    queryClient.invalidateQueries({ queryKey: ['alert-correlation-stats'] });
    queryClient.invalidateQueries({ queryKey: ['alert-correlation-group-detail', groupId] });
    queryClient.invalidateQueries({ queryKey: ['incident-timeline', groupId] });
  };

  const confirmGroup = useMutation({
    mutationFn: () => api.post(`/alert-correlation/groups/${groupId}/confirm`, {}),
    onSuccess: () => {
      invalidateGroup();
      toast.success('关联组已确认');
    },
    onError: (err: Error) => toast.error(`确认失败：${err.message || '未知错误'}`),
  });

  const closeGroup = useMutation({
    mutationFn: () => api.post(`/alert-correlation/groups/${groupId}/close`, {}),
    onSuccess: () => {
      invalidateGroup();
      toast.success('关联组已关闭');
    },
    onError: (err: Error) => toast.error(`关闭失败：${err.message || '未知错误'}`),
  });

  const resolveGroup = useMutation({
    mutationFn: () => api.post(`/alert-correlation/groups/${groupId}/resolve`, {}),
    onSuccess: () => {
      invalidateGroup();
      toast.success('关联组已标记为已解决');
    },
    onError: (err: Error) => toast.error(`解决失败：${err.message || '未知错误'}`),
  });

  const deleteGroup = useMutation({
    mutationFn: () => api.delete(`/alert-correlation/groups/${groupId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-correlation-groups'] });
      queryClient.invalidateQueries({ queryKey: ['alert-correlation-stats'] });
      toast.success('关联组已删除');
      onDeleted();
    },
    onError: (err: Error) => toast.error(`删除失败：${err.message || '未知错误'}`),
  });

  const group = detail?.group;
  const members = detail?.members || [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface rounded-xl border border-border p-6 w-full max-w-3xl shadow-2xl max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-medium text-text-primary text-lg min-w-0">
            <span className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-purple-400 flex-shrink-0" />
              <span className="truncate">{group?.title || '关联组详情'}</span>
            </span>
          </h3>
          <button
            onClick={onClose}
            className="p-1 text-text-tertiary hover:text-text-primary transition-colors flex-shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 页签 */}
        <div className="flex gap-1 border-b border-border mb-4">
          {TABS.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={clsx(
                'px-3 py-2 text-sm -mb-px border-b-2 transition-colors',
                tab === t.key
                  ? 'border-purple-400 text-purple-400'
                  : 'border-transparent text-text-secondary hover:text-text-primary',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto pr-1">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-6 h-6 animate-spin text-text-tertiary" />
            </div>
          ) : isError || !detail || !group ? (
            <div className="flex items-start gap-2 p-3 rounded-lg border border-status-failed/30 bg-status-failed/5 text-status-failed text-sm">
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <span>关联组加载失败：{(error as Error)?.message || '接口无返回'}</span>
            </div>
          ) : tab === 'timeline' ? (
            <IncidentTimelinePanel groupId={groupId} />
          ) : tab === 'evidence' ? (
            <IncidentEvidencePanel groupId={groupId} />
          ) : (
            <div className="space-y-4">
              {/* 组信息 */}
              <div className="flex flex-wrap gap-2">
                <span
                  className={clsx(
                    'text-xs px-2.5 py-1 rounded-full border',
                    severityColors[group.severity] || 'bg-slate-500/10 text-slate-400 border-slate-500/30',
                  )}
                >
                  {group.severity}
                </span>
                <span
                  className={clsx(
                    'text-xs px-2.5 py-1 rounded-full border',
                    statusColors[group.status] || 'bg-slate-500/10 text-slate-400 border-slate-500/30',
                  )}
                >
                  {statusLabels[group.status] || group.status}
                </span>
                <span className="text-xs text-text-secondary bg-background px-2.5 py-1 rounded-full">
                  {members.length} 条告警
                </span>
                {group.auto_detected === 1 && (
                  <span className="text-xs text-purple-400 bg-purple-500/10 px-2.5 py-1 rounded-full">
                    自动关联
                  </span>
                )}
                <span className="text-xs text-text-secondary bg-background px-2.5 py-1 rounded-full flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  创建于 {formatTime(group.created_at)}
                </span>
              </div>

              {group.root_cause && (
                <div className="p-3 rounded-lg bg-background border border-border/60">
                  <p className="text-xs text-text-tertiary mb-1">根因说明</p>
                  <p className="text-sm text-text-primary break-words">{group.root_cause}</p>
                </div>
              )}

              {/* 成员告警列表 */}
              <h4 className="text-sm font-medium text-text-primary">关联告警</h4>
              <div className="space-y-2">
                {members.map((member: GroupMember) => (
                  <div
                    key={member.id}
                    className={clsx(
                      'p-3 rounded-lg border',
                      member.is_root
                        ? 'bg-purple-500/5 border-purple-500/30'
                        : 'bg-background border-border/50',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {member.is_root && (
                          <span className="text-xs text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded-full flex-shrink-0">
                            根因
                          </span>
                        )}
                        <div
                          className={clsx(
                            'text-xs px-2 py-0.5 rounded-full flex-shrink-0',
                            severityColors[member.severity || 'low'],
                          )}
                        >
                          {member.severity}
                        </div>
                        <p className="text-sm text-text-primary truncate">{member.title}</p>
                      </div>
                      <button
                        onClick={() => navigate(`/alerts?highlight=${member.alert_id}`)}
                        className="flex-shrink-0 p-1 text-text-tertiary hover:text-primary transition-colors"
                        title="查看告警"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {member.content && (
                      <p className="text-xs text-text-secondary mt-1 ml-1 line-clamp-2">{member.content}</p>
                    )}
                    <div className="text-xs text-text-tertiary mt-1 ml-1 flex items-center gap-1">
                      <Bell className="w-3 h-3" />
                      {formatTime(member.alert_created_at)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 操作按钮 */}
        {group && (
          <div className="flex items-center justify-end gap-2 mt-4 pt-4 border-t border-border">
            {group.status === 'open' && (
              <button
                onClick={() => confirmGroup.mutate()}
                disabled={confirmGroup.isPending}
                className="px-4 py-2 bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 rounded-lg hover:bg-yellow-500/20 transition-all text-sm flex items-center gap-2 disabled:opacity-50"
              >
                <Shield className="w-4 h-4" />
                确认事件
              </button>
            )}
            {(group.status === 'open' || group.status === 'confirmed') && (
              <button
                onClick={() => resolveGroup.mutate()}
                disabled={resolveGroup.isPending}
                className="px-4 py-2 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-lg hover:bg-emerald-500/20 transition-all text-sm flex items-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                标记已解决
              </button>
            )}
            {group.status === 'resolved' && (
              <button
                onClick={() => closeGroup.mutate()}
                disabled={closeGroup.isPending}
                className="px-4 py-2 bg-slate-500/10 border border-slate-500/30 text-slate-400 rounded-lg hover:bg-slate-500/20 transition-all text-sm flex items-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                关闭事件
              </button>
            )}
            <button
              onClick={() => deleteGroup.mutate()}
              disabled={deleteGroup.isPending}
              className="px-4 py-2 bg-status-failed/10 border border-status-failed/30 text-status-failed rounded-lg hover:bg-status-failed/20 transition-all text-sm flex items-center gap-2 disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
              删除组
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
