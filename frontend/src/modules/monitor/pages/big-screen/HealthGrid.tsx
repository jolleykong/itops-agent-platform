import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Card, Empty } from 'antd';
import { ChevronRight, Home, Layers, MonitorCheck, Server } from 'lucide-react';
import api from '../../../../lib/api';
import {
  buildHealthModel,
  cellsInScope,
  type HealthAlert,
  type HealthCell,
  type HealthGraphEdge,
  type HealthGraphNode,
  type HealthLevel,
} from './healthGridModel';

const SEV_COLOR: Record<string, string> = {
  critical: '#cf1322',
  high: '#d46b08',
  medium: '#d48806',
  low: '#1677ff',
  info: '#8c8c8c',
};
const NORMAL_COLOR = '#bfbfbf';
const UNMONITORED_COLOR = '#faad14';

const LEVEL_LABEL: Record<HealthLevel, string> = {
  device: '主机',
  rack: '机柜',
  room: '机房',
};

interface HealthGraphLite {
  nodes?: HealthGraphNode[];
  edges?: HealthGraphEdge[];
}

export default function HealthGrid() {
  const [level, setLevel] = useState<HealthLevel>('room');
  const [roomKey, setRoomKey] = useState<string | undefined>();
  const [rackKey, setRackKey] = useState<string | undefined>();
  const [showNormal, setShowNormal] = useState(false);

  const { data: graph, isLoading: graphLoading, isError: graphError } = useQuery({
    queryKey: ['big-screen-health-graph'],
    queryFn: async () => {
      const { data: raw } = await api.get('/dc/ci-relations');
      return ((raw as { data?: HealthGraphLite }).data ?? raw) as HealthGraphLite;
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });

  const { data: activeAlerts, isError: alertError } = useQuery({
    queryKey: ['big-screen-active-alerts'],
    queryFn: async () => {
      const { data: raw } = await api.get('/alerts', { params: { status: 'new', limit: 500 } });
      return (Array.isArray(raw) ? raw : (raw as { data?: unknown[] }).data ?? []) as HealthAlert[];
    },
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  const model = useMemo(() => {
    if (!graph?.nodes?.length) return null;
    return buildHealthModel(graph.nodes, graph.edges || [], activeAlerts || []);
  }, [graph, activeAlerts]);

  const cells = useMemo<HealthCell[]>(() => {
    if (!model) return [];
    return cellsInScope(model, level, { roomKey, rackKey });
  }, [model, level, roomKey, rackKey]);

  const roomLabel = useMemo(() => {
    if (!model || !roomKey) return '';
    return model.cells.room.find((c) => c.key === roomKey)?.label
      || model.devices.find((d) => d.roomKey === roomKey)?.roomName
      || roomKey;
  }, [model, roomKey]);

  const rackLabel = useMemo(() => {
    if (!model || !rackKey) return '';
    return model.cells.rack.find((c) => c.key === rackKey)?.label
      || model.devices.find((d) => d.rackKey === rackKey)?.rackName
      || rackKey;
  }, [model, rackKey]);

  const actionable = cells.filter((c) => c.tier < 2);
  const normal = cells.filter((c) => c.tier === 2);
  const visibleActionable = actionable.slice(0, 300);
  const visibleNormal = showNormal ? normal : normal.slice(0, 60);
  const visible = [...visibleActionable, ...visibleNormal];

  const reset = (next: HealthLevel = 'room') => {
    setLevel(next);
    setRoomKey(undefined);
    setRackKey(undefined);
    setShowNormal(false);
  };

  const applyAuto = () => {
    if (!model) return;
    setLevel(model.suggestedLevel);
    setRoomKey(undefined);
    setRackKey(undefined);
    setShowNormal(false);
  };

  const drill = (cell: HealthCell) => {
    if (cell.level === 'room') {
      setRoomKey(cell.key);
      setRackKey(undefined);
      setLevel('rack');
    } else if (cell.level === 'rack') {
      setRoomKey(cell.roomKey);
      setRackKey(cell.rackKey);
      setLevel('device');
    }
    setShowNormal(false);
  };

  const title = `健康度方格墙${model ? ` · ${model.total} 台 / 异常 ${model.alerting}` : ''}`;
  const extra = model ? (
    <span className="text-xs text-text-secondary">
      {LEVEL_LABEL[level]}层 · 建议 {LEVEL_LABEL[model.suggestedLevel]}层
    </span>
  ) : null;

  return (
    <Card size="small" title={title} extra={extra}>
      {graphError || alertError ? (
        <Alert type="error" showIcon message="健康格数据加载失败" description="CMDB 关系图或告警接口不可用" />
      ) : graphLoading ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="CMDB 关系图加载中" />
      ) : !model ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="CMDB 关系图无数据" />
      ) : model.total === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前数据域没有主机" />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-1 text-xs text-text-secondary">
              <button
                onClick={() => reset('room')}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-background"
              >
                <Home className="w-3 h-3" /> 集团
              </button>
              {roomKey && (
                <>
                  <ChevronRight className="w-3 h-3 text-text-tertiary" />
                  <button
                    onClick={() => { setLevel('rack'); setRackKey(undefined); }}
                    className="px-1.5 py-0.5 rounded hover:bg-background max-w-[160px] truncate"
                  >
                    {roomLabel}
                  </button>
                </>
              )}
              {rackKey && (
                <>
                  <ChevronRight className="w-3 h-3 text-text-tertiary" />
                  <span className="px-1.5 py-0.5 text-text-primary max-w-[160px] truncate">{rackLabel}</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1">
              <Button size="small" onClick={applyAuto} icon={<MonitorCheck className="w-3.5 h-3.5" />}>
                自动密度（{LEVEL_LABEL[model.suggestedLevel]}）
              </Button>
              {(['room', 'rack', 'device'] as const).map((l) => (
                <Button
                  key={l}
                  size="small"
                  type={level === l ? 'primary' : 'default'}
                  onClick={() => reset(l)}
                  icon={l === 'room' ? <Layers className="w-3.5 h-3.5" /> : l === 'rack' ? <Layers className="w-3.5 h-3.5" /> : <Server className="w-3.5 h-3.5" />}
                >
                  {LEVEL_LABEL[l]}
                </Button>
              ))}
            </div>
          </div>

          <div className="text-xs text-text-secondary mb-2 space-y-0.5">
            <div>
              共 {model.total} 台主机，{model.alerting} 台有活动告警，{model.unmonitored} 台无 Zabbix 监控。
              排序：有告警 &gt; 无监控 &gt; 正常；同级按严重度、告警数、业务影响排序。
            </div>
            <div className="text-text-tertiary">
              影响权重 = 设备数 × 严重度（critical 4 / high 3 / medium 2 / low 1；无告警 0）。
              告警按 CI 的 rack/room 归属叠加；未贴 CI 的告警不进入方格墙。
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(112px,1fr))', gap: 6 }}>
            {visible.map((c) => {
              const color = c.severity ? (SEV_COLOR[c.severity] || NORMAL_COLOR) : c.tier === 1 ? UNMONITORED_COLOR : NORMAL_COLOR;
              const clickable = c.level !== 'device';
              return (
                <div
                  key={`${c.level}:${c.key}`}
                  onClick={() => { if (clickable) drill(c); }}
                  title={[
                    c.label,
                    c.sub,
                    c.total > 1 ? `${c.total} 台` : '',
                    c.alertCount > 0 ? `${c.alertCount} 告警 / ${c.alerting} 台` : '',
                    c.tier === 1 ? '无监控' : '',
                    `影响权重 ${c.impact}`,
                  ].filter(Boolean).join(' · ')}
                  style={{
                    background: c.tier === 0 ? `${color}22` : c.tier === 1 ? '#fffbe6' : '#f5f5f5',
                    border: `1px solid ${c.tier === 0 ? color : c.tier === 1 ? '#ffe58f' : '#e5e7eb'}`,
                    borderRadius: 6,
                    padding: '6px 8px',
                    minHeight: 58,
                    cursor: clickable ? 'pointer' : 'default',
                  }}
                >
                  <div className="flex items-center gap-1 min-w-0">
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block', flexShrink: 0 }} />
                    <span className="text-[11px] truncate" style={{ color: c.tier === 0 ? color : '#595959' }}>{c.label}</span>
                  </div>
                  <div className="text-[10px] text-text-tertiary mt-1 truncate">
                    {[c.sub, c.total > 1 ? `${c.total} 台` : ''].filter(Boolean).join(' · ')}
                  </div>
                  {c.alertCount > 0 && (
                    <div className="text-[10px] flex items-center justify-between" style={{ color }}>
                      <span>{c.alertCount} 告警</span>
                      <span>{c.alerting} 台异常</span>
                    </div>
                  )}
                  {c.tier === 1 && (
                    <div className="text-[10px]" style={{ color: UNMONITORED_COLOR }}>无监控</div>
                  )}
                </div>
              );
            })}
          </div>

          {normal.length > 0 && (
            <div className="mt-2">
              <button
                onClick={() => setShowNormal((v) => !v)}
                className="text-xs text-blue-500 hover:text-blue-600"
              >
                {showNormal ? `收起正常格（${normal.length}）` : `展开正常格（${normal.length}，默认置后）`}
              </button>
            </div>
          )}
          {actionable.length > visibleActionable.length && (
            <div className="text-xs text-text-secondary mt-2">异常格过多，当前仅显示前 {visibleActionable.length} 格。</div>
          )}
          {actionable.length === 0 && normal.length > 0 && !showNormal && (
            <div className="text-xs text-text-tertiary mt-1">当前没有异常；正常格默认折叠。</div>
          )}
        </>
      )}
    </Card>
  );
}
