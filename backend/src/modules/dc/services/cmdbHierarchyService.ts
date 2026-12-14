/**
 * CMDB 看板层级服务 —— 企业 → 机房 → 机柜（2026-11-29）
 *
 * ## 背景
 *
 * 看板原本没有层级概念：开图时按「子节点数 2..10」自动挑一个 CI 当中心，
 * 实测挑中机柜 LGY-2-15，于是「第一级」变成了机柜，用户无法按
 * 企业 → 机房 → 机柜 往下看，也无法切换到别的机柜。
 *
 * ## 三级的数据来源（刻意不统一，各有理由）
 *
 * | 级别 | 来源 | 为什么 |
 * |---|---|---|
 * | 组织 | cipipe Organization（CMDB CI 同一套组织） | 与 CI 详情 / 资源统计的数据域保持同一逻辑 |
 * | 机房 | iTop Location | 与 CMDB 同源，机柜已有 location_id 归属，无歧义 |
 * | 机柜 | iTop Rack | CMDB 的机柜对象，设备挂在它下面 |
 *
 * ## 机房 ↔ 企业的关联
 *
 * dc_rooms 与 iTop Location 是两套并行数据（名字相同：来广营 / 木樨园 / ZBX待分类暂存区）。
 * 这里按 **name 精确匹配** 把 location 映射到 dc_rooms.org_id。
 * 不匹配时归到默认企业，并在 gaps 里报出来 —— 静默归错比报错更糟。
 *
 * ## 机柜 → 机房
 *
 * 用 iTop 的 `physicaldevice.location_id`（REST 直接可取）。
 * 不用名字前缀（LGY/MXY）推断 —— 那是猜，改个名就错。
 */
import { cmdbQuery } from '../../../core/cmdb';
import { logger } from '../../../utils/logger';
import db from '../../../models/database';
import { isStaleStatus, isDupResidue } from './ciFilters';

export interface OrgNode {
  id: string;
  name: string;
  code: string;
  roomCount: number;
}

export interface RoomNode {
  /** iTop Location id（机房以 iTop 为准） */
  id: string;
  name: string;
  orgId: string;
  rackCount: number;
  /** dc_rooms 里对应的 UUID，供跳转数据中心管理页 */
  dcRoomId?: string;
}

export interface RackNode {
  /** iTop Rack id */
  id: string;
  name: string;
  roomId: string;
  /** 机柜内设备数（Server / NetworkDevice / StorageSystem） */
  deviceCount: number;
  totalU: number;
}

export interface HierarchyPayload {
  orgs: OrgNode[];
  rooms: RoomNode[];
  racks: RackNode[];
  gaps: string[];
  generatedAt: string;
}

const CACHE_TTL_MS = 3 * 60 * 1000;
let cache: { at: number; data: HierarchyPayload } | null = null;

function fieldStr(fields: Record<string, unknown>, key: string): string | undefined {
  const v = fields[key];
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

/** 设备类：它们的 rack_id 决定机柜里的设备数 */
const DEVICE_CLASSES = ['Server', 'NetworkDevice', 'StorageSystem'] as const;

/**
 * 统计每个机柜的设备数。
 *
 * iTop REST 没有聚合能力，只能把设备的 rack_id 拉回来本地数。
 * 只取 rack_id 一个字段，几百条记录的响应很小。
 * 失败时返回空表而不是抛错 —— 设备数显示 0 比整页 500 好。
 */
async function countDevicesByRack(): Promise<{ counts: Map<string, number>; failed: string[] }> {
  const counts = new Map<string, number>();
  const failed: string[] = [];
  for (const cls of DEVICE_CLASSES) {
    try {
      const res = await cmdbQuery.getObjects<Record<string, unknown>>(
        cls,
        `SELECT ${cls}`,
        'name,rack_id,status',
      );
      if (!res.success || !res.data) {
        failed.push(cls);
        continue;
      }
      for (const entry of Object.values(res.data.objects)) {
        const rackId = fieldStr(entry.fields, 'rack_id');
        if (!rackId) continue;
        // 计数口径要与机柜展开一致：退役/重复对象不算"柜内设备"
        const status = fieldStr(entry.fields, 'status');
        const nm = fieldStr(entry.fields, 'name') ?? '';
        if (isStaleStatus(status) || isDupResidue(nm)) continue;
        counts.set(rackId, (counts.get(rackId) ?? 0) + 1);
      }
    } catch (err) {
      failed.push(cls);
      logger.warn(`cmdbHierarchy: 统计 ${cls} 的 rack_id 失败 ${(err as Error).message}`);
    }
  }
  return { counts, failed };
}

export async function buildHierarchy(force = false): Promise<HierarchyPayload> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;

  const gaps: string[] = [];

  // ── 1. 组织：与 CI / 资源统计共用 cipipe Organization ──
  const orgRows: Array<{ id: string; name: string; code: string }> = [];
  try {
    const res = await cmdbQuery.getObjects<Record<string, unknown>>(
      'Organization',
      'SELECT Organization',
      'name,code',
    );
    if (res.success && res.data) {
      for (const [objKey, entry] of Object.entries(res.data.objects)) {
        const id = String(entry.key ?? objKey).replace(/^Organization::/, '');
        orgRows.push({
          id,
          name: fieldStr(entry.fields, 'name') ?? id,
          code: fieldStr(entry.fields, 'code') ?? '',
        });
      }
    } else {
      gaps.push(`cipipe Organization 查询失败：${res.error ?? '未知错误'}`);
    }
  } catch (err) {
    gaps.push(`cipipe Organization 查询异常：${(err as Error).message}`);
  }
  if (orgRows.length === 0) {
    // 兼容旧库：cipipe 未返回组织时退回 dc_orgs，保证页面不空
    const fallback = db
      .prepare('SELECT id, name, code FROM dc_orgs ORDER BY sort_order, name')
      .all() as Array<{ id: string; name: string; code: string }>;
    orgRows.push(...fallback);
    gaps.push('cipipe Organization 为空，已临时使用 dc_orgs 作为组织列表');
  }

  // ── 2. dc_rooms：拿 org_id 与 name，用于把机房映射到组织 ──
  const dcRoomRows = db
    .prepare('SELECT id, name, org_id FROM dc_rooms')
    .all() as Array<{ id: string; name: string; org_id: string | null }>;
  const roomByName = new Map(dcRoomRows.map((r) => [r.name.trim(), r]));
  const dcOrgRows = db
    .prepare('SELECT id, name, code FROM dc_orgs')
    .all() as Array<{ id: string; name: string; code: string | null }>;
  const dcOrgNameById = new Map(dcOrgRows.map((o) => [o.id, o.name.trim()]));
  const dcOrgCodeById = new Map(
    dcOrgRows
      .filter((o) => (o.code || '').trim())
      .map((o) => [o.id, (o.code || '').trim().toLowerCase()]),
  );
  const orgByName = new Map(orgRows.map((o) => [o.name.trim().toLowerCase(), o.id]));
  const orgByCode = new Map(
    orgRows
      .filter((o) => (o.code || '').trim())
      .map((o) => [(o.code || '').trim().toLowerCase(), o.id]),
  );
  const defaultOrgId = orgRows[0]?.id ?? 'org-default';
  /**
   * dc_rooms.org_id → dc_orgs → cipipe Organization。
   * 先按稳定 code 匹配，再退回 name：组织改名不应改变归属。
   */
  const mapRoomOrg = (dcOrgId: string | null | undefined): string | undefined => {
    if (!dcOrgId) return undefined;
    const code = dcOrgCodeById.get(dcOrgId);
    if (code && orgByCode.has(code)) return orgByCode.get(code);
    const name = dcOrgNameById.get(dcOrgId)?.trim().toLowerCase();
    return name ? orgByName.get(name) : undefined;
  };

  // ── 3. iTop Location（机房）──
  const roomList: RoomNode[] = [];
  let locOk = false;
  try {
    const res = await cmdbQuery.getObjects<Record<string, unknown>>(
      'Location',
      'SELECT Location',
      'name',
    );
    if (res.success && res.data) {
      locOk = true;
      for (const [objKey, entry] of Object.entries(res.data.objects)) {
        const id = String(entry.key ?? objKey).replace(/^Location::/, '');
        const name = fieldStr(entry.fields, 'name') ?? id;
        const dcRoom = roomByName.get(name.trim());
        const orgId = mapRoomOrg(dcRoom?.org_id) ?? defaultOrgId;
        if (!dcRoom) {
          gaps.push(`cipipe 机房「${name}」在 dc_rooms 里没有对应记录，已暂归默认组织`);
        } else if (!mapRoomOrg(dcRoom.org_id)) {
          gaps.push(`机房「${name}」的 dc_orgs 在 cipipe 组织里按 code/名称都匹配不到，已暂归默认组织`);
        }
        roomList.push({
          id,
          name,
          orgId,
          rackCount: 0,
          dcRoomId: dcRoom?.id,
        });
      }
    } else {
      gaps.push(`iTop Location 查询失败：${res.error ?? '未知错误'}`);
    }
  } catch (err) {
    gaps.push(`cipipe Location 查询异常：${(err as Error).message}`);
  }

  // dc_rooms 里有、iTop 没有的机房：仍要出现在下拉里，否则用户在数据中心管理页
  // 建好的机房在看板上会「消失」。但 racks 为空（机柜归属以 iTop 为准）。
  if (locOk) {
    const itopRoomNames = new Set(roomList.map((r) => r.name.trim()));
    for (const r of dcRoomRows) {
      if (!itopRoomNames.has(r.name.trim())) {
        gaps.push(`dc_rooms 的机房「${r.name}」在 cipipe Location 里不存在，机柜归属无法确定`);
        roomList.push({
          id: `dc:${r.id}`,
          name: r.name,
          orgId: mapRoomOrg(r.org_id) ?? defaultOrgId,
          rackCount: 0,
          dcRoomId: r.id,
        });
      }
    }
  }

  // ── 4. iTop Rack（机柜）+ 设备数 ──
  const rackList: RackNode[] = [];
  try {
    const [rackRes, dev] = await Promise.all([
      cmdbQuery.getObjects<Record<string, unknown>>(
        'Rack',
        'SELECT Rack',
        'name,location_id,nb_u',
      ),
      countDevicesByRack(),
    ]);

    if (dev.failed.length) {
      gaps.push(`设备数统计不全（${dev.failed.join('/')} 查询失败），相关机柜显示 0`);
    }

    if (rackRes.success && rackRes.data) {
      const roomIdSet = new Set(roomList.map((r) => r.id));
      for (const [objKey, entry] of Object.entries(rackRes.data.objects)) {
        const id = String(entry.key ?? objKey).replace(/^Rack::/, '');
        const name = fieldStr(entry.fields, 'name') ?? id;
        const roomId = fieldStr(entry.fields, 'location_id') ?? '';
        const nbU = Number(fieldStr(entry.fields, 'nb_u') ?? 0) || 0;
        if (roomId && !roomIdSet.has(roomId)) {
          gaps.push(`机柜「${name}」的机房 id=${roomId} 不在机房清单里`);
        }
        if (!roomId) {
          gaps.push(`机柜「${name}」未设置所属机房（iTop location_id 为空）`);
        }
        rackList.push({
          id,
          name,
          roomId,
          deviceCount: dev.counts.get(id) ?? 0,
          totalU: nbU,
        });
      }
    } else {
      gaps.push(`iTop Rack 查询失败：${rackRes.error ?? '未知错误'}`);
    }
  } catch (err) {
    gaps.push(`iTop Rack 查询异常：${(err as Error).message}`);
  }

  // 机房机柜数回填
  const rackPerRoom = new Map<string, number>();
  for (const r of rackList) {
    if (r.roomId) rackPerRoom.set(r.roomId, (rackPerRoom.get(r.roomId) ?? 0) + 1);
  }
  for (const r of roomList) r.rackCount = rackPerRoom.get(r.id) ?? 0;

  // 组织机房数回填
  const orgs: OrgNode[] = orgRows.map((o) => ({
    id: o.id,
    name: o.name,
    code: o.code ?? '',
    roomCount: roomList.filter((r) => r.orgId === o.id).length,
  }));

  rackList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  roomList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const data: HierarchyPayload = {
    orgs,
    rooms: roomList,
    racks: rackList,
    gaps,
    generatedAt: new Date().toISOString(),
  };
  cache = { at: Date.now(), data };
  logger.info(
    `cmdbHierarchy: ${orgs.length} 组织 / ${roomList.length} 机房 / ${rackList.length} 机柜`,
  );
  return data;
}
