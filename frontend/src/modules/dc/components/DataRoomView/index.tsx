/**
 * 机房看板（2026-12-09 恢复机柜视角 + 浅色统一）
 *
 * 保留原有看板的核心视角：
 *   - 机房平面视图（按排分组的机柜卡片，Room2DView）
 *   - 点击机柜打开机柜立面图（RackFrontView：U 位、设备、CI 关系级联）
 * 视觉改为与「资源工作台」一致的浅色卡片（paper 配色），不再使用深色大屏悬浮层。
 */
import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Col, Empty, Input, Row, Spin, Statistic, Tag } from 'antd';
import { Activity, Building2, LayoutGrid, RefreshCw, Search, Server } from 'lucide-react';
import RackFrontView from './RackFrontView';
import Room2DView from './Room2DView';
import useDataRoom from './useDataRoom';
import { getSchemeByKey } from './theme';

export default function DataRoomView() {
  const navigate = useNavigate();
  const {
    loading,
    racks,
    overview,
    alerts,
    selectedRack,
    rackSlots,
    rackUnplaced,
    refreshedAt,
    slotDetailOpen,
    fetchRackSlots,
    setSelectedRack,
    setSlotDetailOpen,
  } = useDataRoom();

  const [searchQuery, setSearchQuery] = useState('');
  // 与资源工作台一致的浅色配色，固定 paper，不再切换深色大屏
  const scheme = useMemo(() => getSchemeByKey('paper'), []);

  const filteredRacks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return racks;
    return racks.filter(r => r.name.toLowerCase().includes(q) || r.roomName?.toLowerCase().includes(q));
  }, [racks, searchQuery]);

  const handleRackClick = useCallback((rackId: string) => {
    const rack = racks.find(r => r.id === rackId);
    if (rack) {
      setSelectedRack(rack);
      setSlotDetailOpen(true);
      fetchRackSlots(rackId);
    }
  }, [racks, setSelectedRack, setSlotDetailOpen, fetchRackSlots]);

  const handleCloseRack = useCallback(() => {
    setSlotDetailOpen(false);
    setSelectedRack(null);
  }, [setSlotDetailOpen, setSelectedRack]);

  const summary = overview?.summary;
  const roomCount = useMemo(() => new Set(racks.map(r => r.roomName).filter(Boolean)).size, [racks]);
  const alertCount = summary?.alertDevices ?? alerts.length;

  if (loading) {
    return <div className="h-[420px] flex items-center justify-center"><Spin /></div>;
  }

  return (
    <div className="space-y-4">
      {/* KPI（与资源工作台一致的白底卡片） */}
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="机房" value={roomCount} prefix={<Building2 size={16} />} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="机柜" value={summary?.totalRacks ?? racks.length} prefix={<LayoutGrid size={16} />} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="设备" value={summary?.totalDevices ?? 0} prefix={<Server size={16} />} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title="告警设备"
              value={alertCount}
              prefix={<Activity size={16} />}
              valueStyle={{ color: alertCount > 0 ? '#cf1322' : undefined }}
            />
          </Card>
        </Col>
      </Row>

      {/* 机房平面视图 + 机柜立面图 */}
      <Card
        size="small"
        title={<span className="flex items-center gap-2"><LayoutGrid size={16} />机房平面视图</span>}
        extra={(
          <div className="flex items-center gap-2">
            {refreshedAt && (
              <span className="text-[11px] text-text-tertiary">
                更新于 {new Date(refreshedAt).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
            )}
            <Input
              allowClear
              prefix={<Search size={12} />}
              placeholder="搜索机柜 / 机房"
              style={{ width: 220 }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <Button size="small" icon={<RefreshCw size={14} />} onClick={() => navigate('/data-room?tab=overview')}>
              管理
            </Button>
          </div>
        )}
        styles={{ body: { padding: 0 } }}
      >
        <div className="relative" style={{ height: 560 }}>
          {filteredRacks.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的机柜" />
            </div>
          ) : (
            <Room2DView
              racks={filteredRacks}
              onRackClick={handleRackClick}
              selectedRackId={selectedRack?.id || null}
              scheme={scheme}
              embedded
            />
          )}

          {slotDetailOpen && selectedRack && (
            <RackFrontView
              rack={selectedRack}
              slots={rackSlots}
              unplaced={rackUnplaced}
              refreshedAt={refreshedAt}
              onClose={handleCloseRack}
              scheme={scheme}
            />
          )}
        </div>
      </Card>

      {/* 最近告警 */}
      <Card size="small" title="最近告警">
        {alerts.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警" />
        ) : (
          <div className="space-y-1.5">
            {alerts.slice(0, 6).map((a, i) => (
              <div key={i} className="flex items-center gap-2 min-w-0 text-sm">
                <Tag color={a.severity === 'critical' ? 'red' : a.severity === 'warning' ? 'orange' : 'blue'}>
                  {a.severity}
                </Tag>
                <span className="text-text-tertiary text-xs font-mono">{a.time}</span>
                <span className="truncate">{a.title}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
