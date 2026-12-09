/**
 * 机房看板（简化版，2026-12-09）
 *
 * 去掉旧 2D/3D 场景与深色视觉，改为与资源工作台一致的白底卡片；
 * 机柜点击跳到「机房看板 → U 位」Tab，继续沿用数据中心管理的交互。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, Col, Empty, Input, List, Row, Spin, Statistic, Tag } from 'antd';
import { Activity, Building2, LayoutGrid, Search, Server, Thermometer } from 'lucide-react';
import useDataRoom from './useDataRoom';

export default function DataRoomView() {
  const navigate = useNavigate();
  const { loading, racks, overview, alerts } = useDataRoom();
  const [q, setQ] = useState('');
  const s = overview?.summary;

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return racks;
    return racks.filter((r) => r.name.toLowerCase().includes(kw)
      || (r.roomName || '').toLowerCase().includes(kw));
  }, [racks, q]);

  const byRoom = useMemo(() => {
    const m = new Map<string, typeof filtered>();
    for (const r of filtered) {
      const k = r.roomName || '未归属机房';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return [...m.entries()];
  }, [filtered]);

  if (loading) {
    return <div className="h-[420px] flex items-center justify-center"><Spin /></div>;
  }

  return (
    <div className="space-y-4">
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="机房" value={byRoom.length} prefix={<Building2 size={16} />} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="机柜" value={s?.totalRacks ?? racks.length} prefix={<LayoutGrid size={16} />} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="设备" value={s?.totalDevices ?? 0} prefix={<Server size={16} />} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="告警设备" value={s?.alertDevices ?? 0} prefix={<Activity size={16} />} valueStyle={{ color: (s?.alertDevices ?? 0) > 0 ? '#cf1322' : undefined }} /></Card></Col>
      </Row>

      <Card
        size="small"
        title={<span className="flex items-center gap-2"><Thermometer size={16} />机房 / 机柜</span>}
        extra={<Input allowClear prefix={<Search size={12} />} placeholder="搜索机柜 / 机房" style={{ width: 220 }} value={q} onChange={(e) => setQ(e.target.value)} />}
      >
        {!byRoom.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无机房/机柜数据" /> : (
          <div className="space-y-4">
            {byRoom.map(([room, list]) => (
              <div key={room}>
                <div className="text-sm font-medium text-text-secondary mb-2">{room}</div>
                <Row gutter={[8, 8]}>
                  {list.map((r) => (
                    <Col xs={24} sm={12} md={8} lg={6} xl={4} key={r.id}>
                      <Card
                        size="small"
                        hoverable
                        onClick={() => navigate(`/data-room?tab=slots&rack=${encodeURIComponent(r.id)}`)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <b className="truncate">{r.name}</b>
                          {r.alertCount > 0 && <Tag color="red">{r.alertCount}</Tag>}
                        </div>
                        <div className="text-xs text-text-tertiary mt-1">
                          {r.deviceCount} 台设备 · U {r.usedU}/{r.totalU}
                        </div>
                      </Card>
                    </Col>
                  ))}
                </Row>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card size="small" title="最近告警">
        <List
          size="small"
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警" /> }}
          dataSource={alerts.slice(0, 8)}
          renderItem={(a) => (
            <List.Item>
              <div className="flex items-center gap-2 min-w-0">
                <Tag color={a.severity === 'critical' ? 'red' : a.severity === 'high' ? 'orange' : 'blue'}>{a.severity}</Tag>
                <span className="truncate">{a.title}</span>
              </div>
            </List.Item>
          )}
        />
      </Card>
    </div>
  );
}
