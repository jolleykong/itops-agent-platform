/**
 * AI 工作台 API（2026-12-11）
 *
 * 只读：行为列表 + 总览；巡检明细复用现有 /inspection-center。
 */

import api from '@/lib/api';

export interface AiAction {
  id: string;
  user_id?: string | null;
  username?: string | null;
  org_id?: string | null;
  capability: string;
  params_summary?: string | null;
  status: 'success' | 'error';
  error_message?: string | null;
  duration_ms?: number | null;
  task_id?: string | null;
  created_at: string;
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
    bySource?: {
      ai_action: number;
      agent_execution: number;
      remediation_execution: number;
      ai_remediation: number;
    };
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
  resources: {
    generatedAt: string;
    source?: { itop: boolean; zabbix: boolean; cached: boolean };
    totals: {
      ci: number;
      servers: number;
      virtualMachines: number;
      databases: number;
      dbClusters: number;
      storageSystems: number;
      volumes: number;
      networkDevices: number;
      networkLinks: number;
      vlans: number;
      hypervisors: number;
    };
    power?: {
      servers: { inUse: number; off: number; unknown: number; monitored: number };
      virtualMachines: { running: number; stopped: number; suspended: number; unknown: number };
    };
    gaps?: string[];
  } | null;
  resourceGap: string | null;
  capacity: {
    available: false;
    reason: string;
    fields: string[];
  };
}

export type WorkbenchTimelineSource =
  'ai_action' | 'agent_execution' | 'remediation_execution' | 'ai_remediation';

export interface WorkbenchTimelineItem {
  id: string;
  source: WorkbenchTimelineSource;
  title: string;
  actor: string | null;
  org_id: string | null;
  status: string;
  started_at: string;
  duration_ms: number | null;
  summary: string;
  ref: string;
}

export interface InspectionItem {
  id: string;
  device_id?: string | null;
  device_name?: string | null;
  device_ip?: string | null;
  source: 'inspection' | 'analysis';
  type: string;
  status: string;
  summary?: string | null;
  duration_ms?: number | null;
  created_at: string;
}

export const workbenchApi = {
  async listActions(params?: { limit?: number; q?: string }): Promise<AiAction[]> {
    const { data } = await api.get('/ai/workbench/actions', { params });
    return Array.isArray(data) ? data : [];
  },

  async listTimeline(params?: {
    limit?: number;
    source?: WorkbenchTimelineSource;
    q?: string;
  }): Promise<WorkbenchTimelineItem[]> {
    const { data } = await api.get('/ai/workbench/timeline', { params });
    return Array.isArray(data) ? data : [];
  },

  async getSummary(org?: string): Promise<WorkbenchSummary> {
    const { data } = await api.get('/ai/workbench/summary', {
      params: org ? { org } : undefined,
    });
    return data as WorkbenchSummary;
  },

  async listInspections(limit = 100): Promise<InspectionItem[]> {
    const { data } = await api.get('/inspection-center', { params: { limit } });
    return Array.isArray(data) ? data : [];
  },
};
