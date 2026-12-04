/**
 * dcLiveSlots — 机房看板的 U 位**直接读 iTop**（2026-12-04）
 *
 * ## 为什么不再用 dc_rack_slots 当数据源
 *
 * `dc_rack_slots` 是 cmdb-sync 从 iTop 抄过来的**副本**。副本天然会漂：
 * 逐台同步遇到"对调/换位"会互相挡住（LGY-1-16 就出现过 4 台卡在旧 U、
 * 两个区间空着），而 CMDB 看板是直读 iTop 的 —— 两个看板于是各说各话。
 *
 * 用户定则：**cipipe → iTop → 看板，中间不加中间商**。
 * 所以这里改成：
 *   1. U 位（哪台在哪、占几个 U、什么类型）**一律取 iTop 实时值**；
 *   2. 平台自己的信息（设备 id、IP、CPU/内存、在线状态）只用来补展示字段，
 *      不再参与"位置"计算；
 *   3. 台账里 U 为空/0 的设备 iTop 仍然挂着机柜 → 返回 `unplaced`，
 *      让看板明确显示"未登记 U 位"，而不是让它凭空消失。
 *
 * iTop 不可用（未配置/请求失败）时降级回 dc_rack_slots，并标 `source: 'local'`，
 * 前端可据此提示"当前为缓存数据"。
 */

import db from '../../../models/database';
import { logger } from '../../../utils/logger';
import { itopClient } from '../../cmdb-sync/services/itopClient';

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
  /** 'itop' = 位置来自 iTop 实时；'local' = 降级缓存 */
  place_source?: 'itop' | 'local';
}

export interface LiveRackPayload {
  slots: LiveSlot[];
  unplaced: Array<{ rack_id: string; device_name: string; device_type: string; reason: string }>;
  source: 'itop' | 'local';
  degraded?: string;
}

const CACHE_MS = 3_000;
let cache: { at: number; data: Map<string, LiveRackPayload> } | null = null;

/** finalclass/名字 → 看板槽位类型（与 cmdb-sync 的 slotType 口径一致） */
function slotTypeOf(finalclass: string, name: string, hasIp: boolean): string {
  const fc = (finalclass || '').toLowerCase();
  if (fc.includes('storage')) return 'storage';
  if (fc.includes('pdu')) return 'pdu';
  if (fc.includes('ups')) return 'ups';
  if (/#\d+$/.test(name)) return 'shadow';
  if (/-SW\d+$/i.test(name)) return 'stack_member';
  if (fc.includes('server')) return 'server';
  if (fc.includes('network') || fc.includes('switch') || fc.includes('router')
    || fc.includes('firewall') || fc.includes('loadbalancer')) return 'network_device';
  return hasIp ? 'network_device' : 'other';
}

function pickNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 平台侧补充展示信息（按设备名索引；位置字段不参与） */
function loadEnrichment(): Map<string, Record<string, unknown>> {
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
  `).all() as Array<Record<string, unknown>>;
  const map = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const name = String(r.device_name ?? '').trim();
    if (name) map.set(name, r);
  }
  return map;
}

/** 平台旧槽位（降级用；也是"编辑/删除"要落的那张表的 id） */
function loadLocalSlots(): Map<string, LiveSlot[]> {
  const rows = db.prepare(`
    SELECT s.*,
      COALESCE(ser.name, nd.name, vm.name, pdu.name, s.device_id) as device_name,
      COALESCE(ser.ip_address, nd.ip_address, pdu.ip_address, '') as ip_address,
      COALESCE(
        CASE WHEN ser.id IS NULL THEN NULL WHEN ser.enabled = 1 THEN 'online' ELSE 'offline' END,
        nd.status, vm.status, pdu.status
      ) as device_status
    FROM dc_rack_slots s
    LEFT JOIN servers ser ON s.device_type='server' AND s.device_id = ser.id
    LEFT JOIN network_devices nd ON s.device_type IN ('network_device','storage') AND s.device_id = nd.id
    LEFT JOIN virtual_machines vm ON s.device_type='vm_host' AND s.device_id = vm.id
    LEFT JOIN dc_pdus pdu ON (s.device_type='pdu' OR s.device_type='ups') AND s.device_id = pdu.id
    ORDER BY s.rack_id, s.start_u
  `).all() as Array<Record<string, unknown>>;
  const map = new Map<string, LiveSlot[]>();
  for (const r of rows) {
    const rackId = String(r.rack_id ?? '');
    const list = map.get(rackId) ?? [];
    list.push(r as unknown as LiveSlot);
    map.set(rackId, list);
  }
  return map;
}

/**
 * 组装每个平台机柜的实时槽位。返回 rackId → payload。
 * iTop 失败时返回 null，由调用方降级。
 */
async function buildLive(): Promise<Map<string, LiveRackPayload> | null> {
  if (!itopClient.isConfigured()) return null;
  const rackRes = await itopClient.getObjects<{ name?: string }>('Rack', 'SELECT Rack', 'name');
  if (!rackRes.success || !rackRes.data) {
    logger.warn('[DC] 机房看板取 iTop 机柜失败，降级到本地槽位缓存');
    return null;
  }
  const itopRackByName = new Map<string, number>();
  for (const o of Object.values(rackRes.data.objects)) {
    const n = String(o.fields?.name ?? '').trim();
    if (n) itopRackByName.set(n, Number(o.key));
  }

  const devRes = await itopClient.getObjects<Record<string, unknown>>(
    'DatacenterDevice',
    'SELECT DatacenterDevice WHERE rack_id > 0',
    'name,finalclass,rack_id,rack_u_start,rack_u_end,status,managementip',
  );
  if (!devRes.success || !devRes.data) {
    logger.warn('[DC] 机房看板取 iTop 柜内设备失败，降级到本地槽位缓存');
    return null;
  }

  const byItopRack = new Map<number, Array<{ name: string; finalclass: string; u: number; ue: number; ip: string }>>();
  for (const o of Object.values(devRes.data.objects)) {
    const f = o.fields || {};
    const name = String(f.name ?? '').trim();
    const rackId = pickNum(f.rack_id);
    if (!name || !rackId) continue;
    const u = pickNum(f.rack_u_start);
    const ue = pickNum(f.rack_u_end) || u;
    const list = byItopRack.get(rackId) ?? [];
    list.push({ name, finalclass: String(f.finalclass ?? ''), u, ue, ip: String(f.managementip ?? '') });
    byItopRack.set(rackId, list);
  }

  const enrich = loadEnrichment();
  const local = loadLocalSlots();
  const racks = db.prepare('SELECT id, name FROM dc_racks').all() as Array<{ id: string; name: string }>;
  const out = new Map<string, LiveRackPayload>();

  for (const rack of racks) {
    const itopId = itopRackByName.get(rack.name);
    const devs = itopId ? (byItopRack.get(itopId) ?? []) : [];
    const localRows = local.get(rack.id) ?? [];
    if (!itopId) {
      // 平台有柜、iTop 没有：保留本地缓存，但标明来源
      out.set(rack.id, { slots: localRows.map((s) => ({ ...s, place_source: 'local' })), unplaced: [], source: 'local', degraded: 'iTop 中无同名机柜' });
      continue;
    }
    const slots: LiveSlot[] = [];
    const unplaced: LiveRackPayload['unplaced'] = [];
    for (const d of devs) {
      const e = enrich.get(d.name) || {};
      const type = slotTypeOf(d.finalclass, d.name, Boolean(d.ip || e.ip_address));
      if (d.u <= 0) {
        unplaced.push({ rack_id: rack.id, device_name: d.name, device_type: type, reason: 'iTop 挂了机柜，但 U 位为空/0' });
        continue;
      }
      slots.push({
        id: String(e.id ?? `itop:${rack.id}:${d.name}`),
        rack_id: rack.id,
        device_id: String(e.device_id ?? d.name),
        device_type: type,
        start_u: d.u,
        end_u: d.ue >= d.u ? d.ue : d.u,
        position_face: String(e.position_face ?? 'front'),
        notes: (e.notes as string | null) ?? null,
        device_name: d.name,
        ip_address: String(e.ip_address || d.ip || ''),
        device_status: (e.device_status as string | null) ?? null,
        cpu_usage: (e.cpu_usage as number | null) ?? null,
        memory_usage: (e.memory_usage as number | null) ?? null,
        place_source: 'itop',
      });
    }
    slots.sort((a, b) => a.start_u - b.start_u);
    out.set(rack.id, { slots, unplaced, source: 'itop' });
  }
  return out;
}

/** 取全部机柜（机房看板 /dc/slots/batch） */
export async function liveSlotsByRack(): Promise<Map<string, LiveRackPayload>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const live = await buildLive();
  if (live) {
    cache = { at: Date.now(), data: live };
    return live;
  }
  const local = loadLocalSlots();
  const map = new Map<string, LiveRackPayload>();
  for (const [rackId, slots] of local) {
    map.set(rackId, { slots: slots.map((s) => ({ ...s, place_source: 'local' })), unplaced: [], source: 'local', degraded: 'iTop 不可用，展示本地缓存' });
  }
  return map;
}

export function invalidateLiveSlotCache(): void {
  cache = null;
}
