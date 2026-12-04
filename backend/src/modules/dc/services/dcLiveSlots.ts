/**
 * dcSlotsCache — 机房看板的 U 位读取层（2026-12-04 改版）
 *
 * ## 定位：**缓存**，不是真相
 * 真相是 iTop。这个模块只做两件事：
 *   1. 读：把 `dc_rack_slots`（由同步按机柜全量对齐后写入）整理成看板要的形状，
 *      并带上 `dc_rack_cache_meta` 里的"未登记 U 位"和刷新时间 —— **请求时不碰 iTop**；
 *   2. 让上层知道数据有多新：`refreshedAt` + `source`。
 *
 * 为什么不直连 iTop：看板是高频、多用户的展示面，iTop 是 PHP 单体，
 * 每刷一次就发 OQL 会把压力直接压到它身上。同步侧每 60 秒只发 1 次
 * `SELECT DatacenterDevice WHERE rack_id > 0`，把结果对齐进缓存，看板只读库。
 *
 * 一致性保证（原来副本会漂的四个原因，已在 cmdb-sync 侧修掉）：
 *   删除 / 移动 / 无 IP 占位设备 / 状态变化，由 `reconcileRacks()` 全量 diff 处理。
 */

import db from '../../../models/database';
import { logger } from '../../../utils/logger';

export interface LiveSlot {
  id: string;
  rack_id: string;
  device_id: string;
  device_type: string;
  start_u: number;
  end_u: number;
  position_face: string;
  notes: string | null;
  device_name: string;
  ip_address: string;
  device_status: string | null;
  cpu_usage?: number | null;
  memory_usage?: number | null;
  place_source?: 'cache';
}

export interface UnplacedItem {
  device_name: string;
  device_type: string;
  reason: string;
}

export interface RackPayload {
  slots: LiveSlot[];
  unplaced: UnplacedItem[];
  source: 'cache';
  refreshedAt: string | null;
}

/** 读缓存（无 iTop 调用）。rackId 为空则返回全部。 */
export function readSlots(rackId?: string): { byRack: Map<string, RackPayload>; refreshedAt: string | null } {
  const where = rackId ? 'WHERE s.rack_id = ?' : '';
  const args = rackId ? [rackId] : [];
  const rows = db.prepare(`
    SELECT s.*,
      COALESCE(ser.name, nd.name, vm.name, pdu.name, s.device_id) as device_name,
      COALESCE(ser.ip_address, nd.ip_address, pdu.ip_address, '') as ip_address,
      COALESCE(
        CASE WHEN ser.id IS NULL THEN NULL WHEN ser.enabled = 1 THEN 'online' ELSE 'offline' END,
        nd.status, vm.status, pdu.status
      ) as device_status,
      (SELECT cpu_usage FROM server_metrics WHERE server_id = ser.id ORDER BY collected_at DESC LIMIT 1) as cpu_usage,
      (SELECT memory_usage FROM server_metrics WHERE server_id = ser.id ORDER BY collected_at DESC LIMIT 1) as memory_usage
    FROM dc_rack_slots s
    LEFT JOIN servers ser ON s.device_type='server' AND s.device_id = ser.id
    LEFT JOIN network_devices nd ON s.device_type IN ('network_device','storage') AND s.device_id = nd.id
    LEFT JOIN virtual_machines vm ON s.device_type='vm_host' AND s.device_id = vm.id
    LEFT JOIN dc_pdus pdu ON (s.device_type='pdu' OR s.device_type='ups') AND s.device_id = pdu.id
    ${where}
    ORDER BY s.rack_id, s.start_u
  `).all(...args) as Array<Record<string, unknown>>;

  const meta = new Map<string, { unplaced: UnplacedItem[]; refreshedAt: string | null }>();
  try {
    const ms = db.prepare('SELECT rack_id, unplaced, refreshed_at FROM dc_rack_cache_meta').all() as
      Array<{ rack_id: string; unplaced: string | null; refreshed_at: string | null }>;
    for (const m of ms) {
      let list: UnplacedItem[] = [];
      try { list = JSON.parse(m.unplaced || '[]'); } catch { list = []; }
      meta.set(String(m.rack_id), { unplaced: list, refreshedAt: m.refreshed_at });
    }
  } catch (e) {
    logger.warn(`[DC] 读取 dc_rack_cache_meta 失败（迁移 v068 未执行？）：${e instanceof Error ? e.message : e}`);
  }

  const byRack = new Map<string, RackPayload>();
  let newest: string | null = null;
  for (const r of rows) {
    const id = String(r.rack_id ?? '');
    let payload = byRack.get(id);
    if (!payload) {
      const m = meta.get(id);
      payload = {
        slots: [], unplaced: m?.unplaced ?? [], source: 'cache', refreshedAt: m?.refreshedAt ?? null,
      };
      byRack.set(id, payload);
      if (m?.refreshedAt && (!newest || m.refreshedAt > newest)) newest = m.refreshedAt;
    }
    payload.slots.push({
      id: String(r.id),
      rack_id: id,
      device_id: String(r.device_id),
      device_type: String(r.device_type),
      start_u: Number(r.start_u),
      end_u: Number(r.end_u),
      position_face: String(r.position_face ?? 'front'),
      notes: (r.notes as string | null) ?? null,
      device_name: String(r.device_name ?? r.device_id ?? ''),
      ip_address: String(r.ip_address || ''),
      device_status: (r.device_status as string | null) ?? null,
      cpu_usage: (r.cpu_usage as number | null) ?? null,
      memory_usage: (r.memory_usage as number | null) ?? null,
      place_source: 'cache',
    });
  }
  // 没有槽位但有元数据的机柜（整柜空 + 有未登记设备）也要出现
  for (const [id, m] of meta) {
    if (byRack.has(id)) continue;
    if (rackId && id !== rackId) continue;
    byRack.set(id, { slots: [], unplaced: m.unplaced, source: 'cache', refreshedAt: m.refreshedAt });
    if (m.refreshedAt && (!newest || m.refreshedAt > newest)) newest = m.refreshedAt;
  }
  return { byRack, refreshedAt: newest };
}
