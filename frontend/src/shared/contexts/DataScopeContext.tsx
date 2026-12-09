/**
 * 全局数据域上下文（2026-12-09）
 *
 * ALL / 具体企业从页面私有状态提升为全局 scope；当前用 URL ?org= 承载，
 * 这样刷新/分享链接保持同一作用域，后续接入用户权限时只需改 setScope 的校验。
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../lib/api';

export interface ScopeOption {
  id: string;
  name: string;
  count?: number;
}

export interface DataScopeValue {
  mode: 'all' | 'org';
  orgId?: string;
  options: ScopeOption[];
  loading: boolean;
  setScope: (mode: 'all' | 'org', orgId?: string) => void;
}

const DataScopeContext = createContext<DataScopeValue | undefined>(undefined);

export function DataScopeProvider({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const [options, setOptions] = useState<ScopeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const orgId = params.get('org') ?? '';

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await api.get('/dc/tenants');
        const payload = (res as unknown as { data?: { tenants?: ScopeOption[] } }).data
          ?? (res as unknown as { tenants?: ScopeOption[] });
        if (alive) setOptions(payload?.tenants ?? []);
      } catch {
        if (alive) setOptions([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const value = useMemo<DataScopeValue>(() => ({
    mode: orgId ? 'org' : 'all',
    orgId: orgId || undefined,
    options,
    loading,
    setScope: (mode, id) => {
      const q = new URLSearchParams(params);
      if (mode === 'all') q.delete('org');
      else if (id) q.set('org', id);
      setParams(q, { replace: true });
    },
  }), [orgId, options, loading, params, setParams]);

  return <DataScopeContext.Provider value={value}>{children}</DataScopeContext.Provider>;
}

export function useDataScope(): DataScopeValue {
  const ctx = useContext(DataScopeContext);
  if (!ctx) throw new Error('useDataScope must be used within DataScopeProvider');
  return ctx;
}
