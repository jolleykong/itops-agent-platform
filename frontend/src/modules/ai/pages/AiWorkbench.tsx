/**
 * AI 工作台（2026-12-11）
 *
 * 只读读模型：AI 行为 / AI 巡检 / 态势感知 / 容量感知。
 * 设计依据：aiops 平台设计 §7.3、cpops 闭环设计 §9。
 */

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Tabs, Tag } from 'antd';
import { RefreshCw } from 'lucide-react';
import { workbenchApi } from '../workbenchApi';
import AiActionsTab from './ai-workbench/AiActionsTab';
import AiInspectionTab from './ai-workbench/AiInspectionTab';
import SituationTab from './ai-workbench/SituationTab';
import CapacityTab from './ai-workbench/CapacityTab';

export default function AiWorkbench() {
  const [tab, setTab] = useState('actions');
  const { data: summary, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['ai-workbench-summary'],
    queryFn: () => workbenchApi.getSummary(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  return (
    <div className="h-full overflow-auto p-6">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-text-primary">AI 工作台</h1>
            <p className="text-text-secondary text-sm">
              AI 行为留痕、现有巡检结果、态势与容量的只读汇总。每个数字都来自已有接口。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {summary && (
              <span className="text-xs text-text-secondary">
                生成于 {new Date(summary.generatedAt).toLocaleTimeString()}
              </span>
            )}
            <Button
              size="small"
              icon={<RefreshCw className={isFetching ? 'animate-spin' : ''} />}
              onClick={() => refetch()}
            >
              刷新
            </Button>
          </div>
        </div>

        {isError && (
          <Alert
            type="error"
            showIcon
            message="AI 工作台总览加载失败"
            description={(error as Error)?.message || '请稍后重试'}
          />
        )}

        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            {
              key: 'actions',
              label: <span>AI 行为 <Tag className="ml-1">{summary?.ai.total ?? 0}</Tag></span>,
              children: <AiActionsTab summary={summary} />,
            },
            {
              key: 'inspection',
              label: <span>AI 巡检 <Tag className="ml-1">{summary?.inspection.total ?? 0}</Tag></span>,
              children: <AiInspectionTab summary={summary} />,
            },
            {
              key: 'situation',
              label: '态势感知',
              children: <SituationTab summary={summary} />,
            },
            {
              key: 'capacity',
              label: '容量感知',
              children: <CapacityTab summary={summary} />,
            },
          ]}
        />

        {isLoading && (
          <div className="text-xs text-text-secondary">正在加载总览…</div>
        )}
      </div>
    </div>
  );
}
