import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Layers,
  Loader2,
  Link2,
  ChevronRight,
  Bell,
  Zap,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import api from '../../../lib/api';
import { useToast } from '../../../contexts/ToastContext';
import AlertCorrelationGroupDetail from '../components/AlertCorrelationGroupDetail';
import { severityColors, statusLabels } from '../components/alertCorrelationTypes';
import type { CorrelationGroup } from '../components/alertCorrelationTypes';

export default function AlertCorrelationGroups() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [searchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') || 'all');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [showGroupDetail, setShowGroupDetail] = useState(false);

  // 关联组列表
  const { data: groupsData, isLoading, isError, error } = useQuery({
    queryKey: ['alert-correlation-groups', statusFilter],
    queryFn: () =>
      api
        .get('/alert-correlation/groups', {
          params: { status: statusFilter === 'all' ? undefined : statusFilter, limit: 50 },
        })
        .then((r) => ({
          groups: r.data.groups as CorrelationGroup[],
          total: r.data.total as number,
        })),
  });

  const groups = groupsData?.groups || [];

  // 统计数据
  const { data: stats } = useQuery({
    queryKey: ['alert-correlation-stats'],
    queryFn: () => api.get('/alert-correlation/stats').then((r) => r.data),
  });

  // 触发自动关联
  const triggerAuto = useMutation({
    mutationFn: () => api.post('/alert-correlation/auto'),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['alert-correlation-groups'] });
      queryClient.invalidateQueries({ queryKey: ['alert-correlation-stats'] });
      const grouped = (res as { data?: { data?: { grouped?: number } } }).data?.data?.grouped ?? 0;
      toast.success(`自动关联完成: ${grouped} 条告警已分组`);
    },
    onError: (err: Error) => toast.error(`自动关联失败：${err.message || '未知错误'}`),
  });

  return (
    <div className="h-full overflow-auto p-6">
      <div className="space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-text-primary mb-2 flex items-center gap-3">
              <Layers className="w-7 h-7 text-purple-400" />
              告警关联聚合
            </h1>
            <p className="text-text-secondary">将相关告警自动归组，快速定位故障根因</p>
          </div>
        </div>

        {/* 统计 + 操作 */}
        <div className="grid grid-cols-5 gap-4">
          {[
            { label: '总关联组', value: stats?.total_groups || 0, color: 'text-blue-400' },
            { label: '待处理', value: stats?.open_groups || 0, color: 'text-status-failed' },
            { label: '已解决', value: stats?.resolved_groups || 0, color: 'text-status-success' },
            { label: '自动发现', value: stats?.auto_detected || 0, color: 'text-purple-400' },
            { label: '平均组大小', value: stats?.avg_group_size || 0, color: 'text-emerald-400' },
          ].map((stat, idx) => (
            <div key={idx} className="bg-surface rounded-xl p-4 border border-border">
              <p className={clsx('text-2xl font-bold', stat.color)}>{stat.value}</p>
              <p className="text-xs text-text-secondary mt-1">{stat.label}</p>
            </div>
          ))}
        </div>

        {/* 筛选 + 操作 */}
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {['all', 'open', 'confirmed', 'resolved', 'closed'].map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={clsx(
                  'px-3 py-1.5 rounded-lg text-xs font-medium transition-all',
                  statusFilter === status
                    ? 'bg-purple-500/10 text-purple-400 border border-purple-500/30'
                    : 'text-text-secondary hover:text-text-primary border border-transparent',
                )}
              >
                {status === 'all' ? '全部' : statusLabels[status] || status}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerAuto.mutate()}
              disabled={triggerAuto.isPending}
              className="px-3 py-1.5 text-xs bg-surface border border-border text-text-secondary rounded-lg hover:bg-surface/80 transition-all disabled:opacity-50 flex items-center gap-1.5"
            >
              {triggerAuto.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5" />
              )}
              立即关联
            </button>
          </div>
        </div>

        {/* 关联组列表 */}
        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-8 h-8 animate-spin text-text-tertiary" />
          </div>
        ) : isError ? (
          <div className="flex items-start gap-2 p-4 rounded-xl border border-status-failed/30 bg-status-failed/5 text-status-failed text-sm">
            <X className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span>关联组列表加载失败：{(error as Error)?.message || '接口无返回'}</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-text-tertiary">
            <Layers className="w-12 h-12 mb-3 opacity-30" />
            <p className="text-sm">
              {statusFilter === 'open' ? '暂无待处理的关联组' : '暂无关联组'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {groups.map((group: CorrelationGroup) => (
              <div
                key={group.id}
                onClick={() => {
                  setSelectedGroupId(group.id);
                  setShowGroupDetail(true);
                }}
                className={clsx(
                  'bg-surface rounded-xl border p-4 cursor-pointer transition-all hover:border-purple-400/30',
                  group.status === 'open' ? 'border-border' : 'border-border/50 opacity-75',
                )}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={clsx(
                        'w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0',
                        group.status === 'open' ? 'bg-purple-500/10' : 'bg-slate-500/10',
                      )}
                    >
                      {group.auto_detected ? (
                        <Zap
                          className={clsx(
                            'w-5 h-5',
                            group.status === 'open' ? 'text-purple-400' : 'text-slate-400',
                          )}
                        />
                      ) : (
                        <Link2
                          className={clsx(
                            'w-5 h-5',
                            group.status === 'open' ? 'text-purple-400' : 'text-slate-400',
                          )}
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="font-medium text-text-primary truncate">{group.title}</p>
                        <span
                          className={clsx(
                            'text-xs px-2 py-0.5 rounded-full border',
                            severityColors[group.severity] || 'bg-slate-500/10 text-slate-400',
                          )}
                        >
                          {group.severity}
                        </span>
                        <span
                          className={clsx(
                            'text-xs px-2 py-0.5 rounded-full',
                            group.status === 'open'
                              ? 'bg-yellow-500/10 text-yellow-400'
                              : group.status === 'confirmed'
                                ? 'bg-blue-500/10 text-blue-400'
                                : 'bg-emerald-500/10 text-emerald-400',
                          )}
                        >
                          {statusLabels[group.status] || group.status}
                        </span>
                        {group.auto_detected === 1 && (
                          <span className="text-xs text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded-full">
                            自动发现
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-xs text-text-secondary">
                        <span className="flex items-center gap-1">
                          <Bell className="w-3 h-3" />
                          {group.member_count || group.alert_count} 条告警
                        </span>
                        <span>
                          {group.created_at ? new Date(group.created_at).toLocaleString() : ''}
                        </span>
                        {group.device_ids && <span>设备: {group.device_ids}</span>}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <ChevronRight className="w-4 h-4 text-text-tertiary" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 详情模态框：详情 / 事件回溯 / 取证包 */}
      {showGroupDetail && selectedGroupId && (
        <AlertCorrelationGroupDetail
          groupId={selectedGroupId}
          onClose={() => setShowGroupDetail(false)}
          onDeleted={() => {
            setSelectedGroupId(null);
            setShowGroupDetail(false);
          }}
        />
      )}
    </div>
  );
}
