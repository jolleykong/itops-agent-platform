/**
 * 运维大屏健康格模型（2026-12-11）
 *
 * 纯函数：规模密度、设备/机柜/机房聚合、异常优先排序、影响权重。
 * 数据来自 /dc/ci-relations 的节点/边 + /alerts 的 ci_id 活动告警。
 */

export type HealthLevel = 'device' | 'rack' | 'room';

export interface HealthGraphNode {
  id?: number;
  key: string;
  class: string;
  name: string;
  monitored?: boolean;
}

export interface HealthGraphEdge {
  from: string;
  to: string;
  axis: string;
  relation: string;
}

export interface HealthAlert {
  ci_id?: string | null;
  severity?: string;
  title?: string;
}

export interface HealthDevice {
  key: string;
  id?: number;
  name: string;
  roomKey: string;
  roomName: string;
  rackKey: string;
  rackName: string;
  monitored: boolean;
  alertCount: number;
  severity: string;
}

export interface HealthCell {
  key: string;
  label: string;
  sub: string;
  level: HealthLevel;
  total: number;
  alerting: number;
  alertCount: number;
  severity: string;
  monitored: number;
  unmonitored: number;
  impact: number;
  tier: 0 | 1 | 2;
  roomKey?: string;
  rackKey?: string;
}

export const SEV_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

/** 三档规模密度：≤300 一主机，301–1000 一机柜，>1000 一机房 */
export function suggestDensityLevel(totalHosts: number): HealthLevel {
  if (totalHosts <= 300) return 'device';
  if (totalHosts <= 1000) return 'rack';
  return 'room';
}

function maxSeverity(a: string, b: string): string {
  return (SEV_RANK[b] ?? 0) > (SEV_RANK[a] ?? 0) ? b : a;
}

function buildDevices(
  nodes: HealthGraphNode[],
  edges: HealthGraphEdge[],
  alerts: HealthAlert[],
): HealthDevice[] {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const rackOf = new Map<string, string>();
  const roomOfRack = new Map<string, string>();
  const vmToHv = new Map<string, string>();
  const hvToServer = new Map<string, string>();
  for (const e of edges) {
    if (e.axis === 'rack') {
      if (e.relation === '所在机柜') rackOf.set(e.from, e.to);
      else if (e.relation === '所在机房') roomOfRack.set(e.from, e.to);
    } else if (e.axis === 'host') {
      if (e.relation === '虚拟化宿主') vmToHv.set(e.from, e.to);
      else if (e.relation === '物理服务器') hvToServer.set(e.from, e.to);
    }
  }

  const rackKeyFor = (n: HealthGraphNode): string | undefined => {
    const direct = rackOf.get(n.key);
    if (direct) return direct;
    if (n.class === 'VirtualMachine') {
      const hv = vmToHv.get(n.key);
      if (hv) {
        const hvRack = rackOf.get(hv);
        if (hvRack) return hvRack;
        const srv = hvToServer.get(hv);
        if (srv) return rackOf.get(srv);
      }
    }
    if (n.class === 'Hypervisor') {
      const srv = hvToServer.get(n.key);
      if (srv) return rackOf.get(srv);
    }
    return undefined;
  };

  const alertMap = new Map<number, { count: number; severity: string }>();
  for (const a of alerts) {
    const id = a.ci_id ? Number(a.ci_id) : NaN;
    if (!Number.isFinite(id)) continue;
    const sev = String(a.severity || 'info');
    const cur = alertMap.get(id) || { count: 0, severity: '' };
    cur.count += 1;
    cur.severity = maxSeverity(cur.severity, sev);
    alertMap.set(id, cur);
  }

  const devices = nodes.filter(
    (n) => (n.class === 'Server' || n.class === 'VirtualMachine')
      && n.name && !/Unassigned/i.test(n.name),
  );

  return devices.map((n) => {
    const rackKey = rackKeyFor(n);
    const roomKey = rackKey ? roomOfRack.get(rackKey) : undefined;
    const alert = n.id ? alertMap.get(n.id) : undefined;
    return {
      key: n.key,
      id: n.id,
      name: n.name,
      roomKey: roomKey || '__no_room__',
      roomName: roomKey ? (byKey.get(roomKey)?.name || '未分机房') : '未分机房',
      rackKey: rackKey || '__no_rack__',
      rackName: rackKey ? (byKey.get(rackKey)?.name || '未入柜') : '未入柜',
      monitored: n.monitored === true,
      alertCount: alert?.count || 0,
      severity: alert?.severity || '',
    };
  });
}

function aggregate(
  devices: HealthDevice[],
  level: HealthLevel,
): HealthCell[] {
  if (level === 'device') {
    return devices.map((d) => {
      const tier: HealthCell['tier'] = d.alertCount > 0 ? 0 : d.monitored ? 2 : 1;
      return {
        key: `device:${d.key}`,
        label: d.name,
        sub: [d.roomName, d.rackName].filter(Boolean).join(' / '),
        level,
        total: 1,
        alerting: d.alertCount > 0 ? 1 : 0,
        alertCount: d.alertCount,
        severity: d.severity,
        monitored: d.monitored ? 1 : 0,
        unmonitored: d.monitored ? 0 : 1,
        impact: (SEV_RANK[d.severity] ?? 0),
        tier,
        roomKey: d.roomKey,
        rackKey: d.rackKey,
      };
    });
  }

  const groups = new Map<string, HealthCell & { rackSet: Set<string> }>();
  for (const d of devices) {
    const isRack = level === 'rack';
    const key = isRack ? d.rackKey : d.roomKey;
    const label = isRack ? d.rackName : d.roomName;
    const sub = isRack ? d.roomName : '';
    const cur = groups.get(key) || {
      key,
      label,
      sub,
      level,
      total: 0,
      alerting: 0,
      alertCount: 0,
      severity: '',
      monitored: 0,
      unmonitored: 0,
      impact: 0,
      tier: 2 as const,
      roomKey: d.roomKey,
      rackKey: isRack ? d.rackKey : undefined,
      rackSet: new Set<string>(),
    };
    cur.total += 1;
    if (d.alertCount > 0) {
      cur.alerting += 1;
      cur.alertCount += d.alertCount;
      cur.severity = maxSeverity(cur.severity, d.severity);
    }
    if (d.monitored) cur.monitored += 1;
    else cur.unmonitored += 1;
    cur.rackSet.add(d.rackKey);
    groups.set(key, cur);
  }

  return [...groups.values()].map(({ rackSet, ...cell }) => {
    const tier: HealthCell['tier'] = cell.alertCount > 0 ? 0 : cell.monitored === 0 ? 1 : 2;
    const sub = level === 'room'
      ? `${rackSet.size} 个机柜`
      : cell.sub;
    return {
      ...cell,
      sub,
      tier,
      impact: cell.total * (SEV_RANK[cell.severity] ?? 0),
    };
  });
}

function sortCells(cells: HealthCell[]): HealthCell[] {
  return cells.sort((a, b) =>
    a.tier - b.tier
    || (SEV_RANK[b.severity] ?? 0) - (SEV_RANK[a.severity] ?? 0)
    || b.alertCount - a.alertCount
    || b.impact - a.impact
    || b.total - a.total
    || a.label.localeCompare(b.label),
  );
}

export interface HealthModel {
  total: number;
  alerting: number;
  unmonitored: number;
  devices: HealthDevice[];
  cells: Record<HealthLevel, HealthCell[]>;
  suggestedLevel: HealthLevel;
}

export function buildHealthModel(
  nodes: HealthGraphNode[],
  edges: HealthGraphEdge[],
  alerts: HealthAlert[],
): HealthModel {
  const devices = buildDevices(nodes, edges, alerts);
  const cells = {
    device: sortCells(aggregate(devices, 'device')),
    rack: sortCells(aggregate(devices, 'rack')),
    room: sortCells(aggregate(devices, 'room')),
  };
  return {
    total: devices.length,
    alerting: devices.filter((d) => d.alertCount > 0).length,
    unmonitored: devices.filter((d) => !d.monitored).length,
    devices,
    cells,
    suggestedLevel: suggestDensityLevel(devices.length),
  };
}

/** 按机房/机柜范围取聚合格（下钻用） */
export function cellsInScope(
  model: HealthModel,
  level: HealthLevel,
  scope?: { roomKey?: string; rackKey?: string },
): HealthCell[] {
  let devices = model.devices;
  if (scope?.roomKey) devices = devices.filter((d) => d.roomKey === scope.roomKey);
  if (scope?.rackKey) devices = devices.filter((d) => d.rackKey === scope.rackKey);
  return sortCells(aggregate(devices, level));
}
