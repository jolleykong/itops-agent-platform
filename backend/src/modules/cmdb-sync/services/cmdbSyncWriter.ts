/**
 * cmdbSyncWriter — iTop CI → 平台表的数据写入层
 *
 * 为什么不直接用 dcRepository/serverRepository？
 *   现有 repository 的 create 方法是给「平台原生 CRUD」设计的，字段集与 iTop 同步所需的
 *   （如 servers.ip_address / network_devices 的最小字段集）不完全匹配。
 *   强行复用会导致字段错配或需要给 repo 加大量「仅为同步用」的方法，反而增加耦合。
 *
 *   因此本文件作为 cmdb-sync 模块专属的数据写入层（类似 modules/dc 里的 writer 模式），
 *   把裸 SQL 收敛到这里，让 itopSyncService.ts 只负责编排（取数 → 映射 → 写入 → 记日志）。
 *
 * 所有写入都接受一个外部传入的 db 事务上下文（better-sqlite3 Transaction），
 * 由 itopSyncService 决定事务边界，保证「数据写入 + idMap 更新」原子性。
 */

/* eslint-disable no-restricted-imports -- cmdb-sync 专属写入层：需要直接执行同步专用 SQL
   （servers/network_devices 的现有 repo create 方法字段集与 iTop 同步需求不匹配，
    强行复用会导致字段错配。详见本文件头注释）*/
import db from '../../../models/database';
import { roomsRepo, racksRepo, pdusRepo, cmdbSyncStateRepo } from '../../../repositories';
import type { DcRackCreateInput } from '../../../repositories/dcRepository/types';
import { logger } from '../../../utils/logger';

// ============================================================
// Location → dc_rooms
// ============================================================

export function upsertRoom(
  existingId: string | undefined,
  fields: { name: string; description?: string },
): string {
  if (existingId) {
    // roomsRepo.update 要求完整 DcRoomUpdateInput，这里只同步 name/description
    db.prepare(`
      UPDATE dc_rooms SET name = ?, description = ?, updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(fields.name, fields.description ?? '', existingId);
    return existingId;
  }
  const newId = crypto.randomUUID();
  roomsRepo.create({
    id: newId,
    name: fields.name,
    description: fields.description ?? '',
  });
  return newId;
}

// ============================================================
// Rack → dc_racks
// ============================================================

/**
 * 机柜 3D 自动布局：同机房机柜按名称排序，每 6 台一排（间距 3.2m）
 * 只对坐标仍为 (0,0) 的未布局机柜生效，不覆盖手动拖动过的位置
 */
function ensureRackLayout(roomId: string, rackId: string): void {
  const rack = db.prepare('SELECT position_x, position_z FROM dc_racks WHERE id = ?').get(rackId) as
    | { position_x: number; position_z: number }
    | undefined;
  if (!rack || (Number(rack.position_x) !== 0 || Number(rack.position_z) !== 0)) return;
  const racks = db.prepare('SELECT id FROM dc_racks WHERE room_id = ? ORDER BY name').all(roomId) as { id: string }[];
  const idx = racks.findIndex((r) => r.id === rackId);
  if (idx < 0) return;
  const row = Math.floor(idx / 6) + 1;
  const col = idx % 6;
  db.prepare(
    "UPDATE dc_racks SET position_x = ?, position_z = ?, row_number = ?, updated_at = datetime('now','localtime') WHERE id = ?",
  ).run(col * 3.2, row * 3.2, row, rackId);
}

/**
 * @returns { id, action } 新建或更新的平台 ID；若缺少 room_id 则 throw 以触发 skip
 */
export function upsertRack(
  existingId: string | undefined,
  fields: { name: string; nb_u?: number; location_name?: string },
  roomId: string | null,
): { id: string; action: 'create' | 'update' } {
  // dc_racks.room_id 是 NOT NULL（见 v028_dc_infrastructure），缺机房时不能写入
  if (!roomId) {
    throw new Error(
      `机柜 ${fields.name} 无法关联到机房（location_name="${fields.location_name ?? ''}" 未同步或为空），跳过`,
    );
  }

  // existingId 来自同步状态里的 itop_id_map，可能指向已被删除的行（去重清理、手工删柜）。
  // 此时 UPDATE 会静默影响 0 行、后续 syncDeviceSlot 又会用悬空 rack_id 插槽位（FK 失败），
  // 因此先确认行还在。
  const alive = existingId
    ? (db.prepare('SELECT id FROM dc_racks WHERE id = ?').get(existingId) as { id: string } | undefined)
    : undefined;

  if (alive) {
    // 只更新 name / total_u / room_id（COALESCE 保留原值）
    // nb_u 坑：iTop 机柜 nb_u 常为空 → REST 返回 '' → `'' ?? 42` 不兜空串 → total_u 存成 ''。
    // 必须显式数值化，空/0 一律回退 42U 标准柜。
    const totalU = Number(fields.nb_u) > 0 ? Number(fields.nb_u) : 42;
    db.prepare(`
      UPDATE dc_racks SET name = ?, total_u = ?, room_id = COALESCE(?, room_id), updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(fields.name, totalU, roomId, alive.id);
    ensureRackLayout(roomId, alive.id);
    return { id: alive.id, action: 'update' };
  }

  // 幂等兜底：idMap 是同步状态的一部分，一旦丢失/重置（换库、清 state、手工删行），
  // 仅靠 existingId 会在同一机房内重复建柜 —— 现网曾出现 19 组同名机柜（一个空柜一个实柜）。
  // 因此在 create 前按 (room_id, name) 再查一次，命中即转为更新。
  const dup = db
    .prepare('SELECT id FROM dc_racks WHERE room_id = ? AND name = ? ORDER BY id LIMIT 1')
    .get(roomId, fields.name) as { id: string } | undefined;
  if (dup) {
    const totalUdup = Number(fields.nb_u) > 0 ? Number(fields.nb_u) : 42;
    db.prepare(`UPDATE dc_racks SET total_u = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
      .run(totalUdup, dup.id);
    ensureRackLayout(roomId, dup.id);
    return { id: dup.id, action: 'update' };
  }

  const totalU = Number(fields.nb_u) > 0 ? Number(fields.nb_u) : 42;
  const newId = crypto.randomUUID();
  const input: DcRackCreateInput = {
    id: newId,
    name: fields.name,
    room_id: roomId,
    total_u: totalU,
  };
  racksRepo.create(input);
  ensureRackLayout(roomId, newId);
  return { id: newId, action: 'create' };
}

// ============================================================
// Server → servers
// ============================================================

export interface ServerUpsertResult {
  id: string;
  action: 'create' | 'update' | 'skip';
  message?: string;
}

/**
 * 注意：servers.ip_address 在 v001 schema 中并无 UNIQUE 约束
 * （只有 network_devices.ip_address 和 credentials 表的 ip_address 是 UNIQUE）。
 * 因此这里不再做 IP 冲突预检——直接写入即可。
 *
 * iTop 字段映射：
 *   managementip → ip_address（管理 IP，优先）
 *   svrbizip_name     → 备用（业务 IP，managementip 为空时用）
 *   osfamily_name     → os
 *   brand/model/serial → description 资产行（「品牌: x；型号: y；SN: z」），
 *                        servers 表无独立资产列，落 description；iTop description 兜底
 */
export function upsertServer(
  existingId: string | undefined,
  fields: {
    name: string;
    managementip?: string;
    svrbizip_name?: string;
    osfamily_name?: string;
    description?: string;
    serialnumber?: string;
    model_name?: string;
    brand_name?: string;
  },
): ServerUpsertResult {
  const ip = fields.managementip || fields.svrbizip_name || '';

  // 资产行：iTop 有品牌/型号/SN（BMC FRU 补齐成果）则组合；否则沿用 iTop description
  const assetParts: string[] = [];
  if (fields.brand_name) assetParts.push(`品牌: ${fields.brand_name}`);
  if (fields.model_name) assetParts.push(`型号: ${fields.model_name}`);
  if (fields.serialnumber) assetParts.push(`SN: ${fields.serialnumber}`);
  const desc = assetParts.length > 0
    ? [assetParts.join('；'), fields.description].filter(Boolean).join('；')
    : (fields.description ?? '');

  if (existingId) {
    const updateWith = (setIp: boolean) =>
      db.prepare(`
      UPDATE servers
      SET name = ?, os = ?, hostname = COALESCE(NULLIF(?, ''), hostname)${setIp ? ', ip_address = ?' : ''},
          description = CASE WHEN ? != '' THEN ? ELSE description END,
          updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(...(setIp
        ? [fields.name, fields.osfamily_name ?? '', ip, ip || null, desc, desc, existingId]
        : [fields.name, fields.osfamily_name ?? '', ip, desc, desc, existingId]));

    try {
      updateWith(true);
      return { id: existingId, action: 'update' };
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      // 该 IP 已被别的服务器行占用（RAC SCAN VIP 多节点共用）→ 不覆盖 IP，其余字段照常更新
      if (!/UNIQUE|Duplicate entry/i.test(msg)) throw e;
      updateWith(false);
      return {
        id: existingId,
        action: 'update',
        message: `管理 IP ${ip} 已被其他服务器占用，本次未更新 IP`,
      };
    }
  }

  const newId = crypto.randomUUID();
  const insertServer = (ipValue: string | null) =>
    db.prepare(`
    INSERT INTO servers (id, name, hostname, port, username, password, use_ssh_key, os, os_type, ip_address, description, enabled, tags, created_at, updated_at)
    VALUES (?, ?, ?, 22, '', NULL, 0, ?, 'linux', ?, ?, 1, '[]', datetime('now','localtime'), datetime('now','localtime'))
  `).run(newId, fields.name, ip || fields.name, fields.osfamily_name ?? '', ipValue, desc);

  try {
    insertServer(ip || null);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // 同一个管理 IP 被多个 CI 共用（典型：RAC 的 SCAN VIP 被 5 个节点共享），
    // 而 servers.ip_address 上有唯一索引 → 退化成「不带 IP 写入」，
    // 避免整台服务器因为 IP 冲突而丢失（IP 可在平台手工补）。
    if (!/UNIQUE|Duplicate entry/i.test(msg)) throw e;
    insertServer(null);
    return {
      id: newId,
      action: 'create',
      message: `管理 IP ${ip} 已被其他服务器占用（唯一索引），已按无 IP 写入；未同步 SSH 密码/密钥`,
    };
  }

  return {
    id: newId,
    action: 'create',
    message: '未同步 SSH 密码/密钥，请在平台手动配置',
  };
}

/**
 * 退役 CI 的反向清理：iTop 侧对象变为 obsolete / 名为 __DUP_ 副本时，
 * 删除平台侧对应记录与机柜槽位，避免退役对象残留在机房看板。
 *
 * 只按 idMap 命中到的「本同步管线创建的记录」删除 —— 平台手工录入、带凭证、
 * 有告警/线缆关联的设备不受影响（它们没有 idMap 映射，不会走到这里）。
 */
export function retirePlatformCI(
  ciType: string,
  platformId: string,
  ciName?: string,
): { removed: boolean; slots: number } {
  let table: 'servers' | 'network_devices' | 'dc_pdus' | null = null;
  if (ciType === 'Server') {
    table = 'servers';
    // 同步创建的服务器没有凭证 / zabbix_hostid；若被人工补过，保留记录仅摘槽位
    const row = db.prepare('SELECT password, private_key, zabbix_hostid FROM servers WHERE id = ?').get(platformId) as
      | { password?: string | null; private_key?: string | null; zabbix_hostid?: string | null }
      | undefined;
    if (row && !row.password && !row.private_key && !row.zabbix_hostid) {
      db.prepare('DELETE FROM servers WHERE id = ?').run(platformId);
    } else {
      table = null;
    }
  } else if (ciType === 'DatacenterDevice') {
    // 先判断在哪张表：network_devices 优先，其次 dc_pdus
    const inNd = db.prepare('SELECT 1 FROM network_devices WHERE id = ?').get(platformId);
    if (inNd) {
      db.prepare('DELETE FROM network_devices WHERE id = ?').run(platformId);
      table = 'network_devices';
    } else {
      const inPdu = db.prepare('SELECT 1 FROM dc_pdus WHERE id = ?').get(platformId);
      if (inPdu) {
        db.prepare('DELETE FROM dc_pdus WHERE id = ?').run(platformId);
        table = 'dc_pdus';
      }
    }
  }

  // 摘除机柜槽位：device_id = 平台记录 id；rack 内映射随记录失效
  const slotTypes = ciType === 'Server' ? ['server'] : ['network_device', 'pdu', 'ups', 'other'];
  const placeholders = slotTypes.map(() => '?').join(',');
  const slotRes = db.prepare(
    `DELETE FROM dc_rack_slots WHERE device_id = ? AND device_type IN (${placeholders})`,
  ).run(platformId, ...slotTypes);
  let slotCount = slotRes.changes;

  // 无 IP 设备（存储/命名交换机）以「设备名」作占位 device_id（device_type='other'），
  // 不落在任何设备表里，上面按 id 删除匹配不到 —— 必须再按 CI 名清一次。
  if (ciName) {
    slotCount += db.prepare(
      "DELETE FROM dc_rack_slots WHERE device_id = ? AND device_type = 'other'",
    ).run(ciName).changes;
  }

  return { removed: table !== null, slots: slotCount };
}

// ============================================================
// DatacenterDevice → network_devices / dc_pdus
// ============================================================

export interface DeviceUpsertResult {
  id: string;
  action: 'create' | 'update' | 'skip';
  table: 'network_devices' | 'dc_pdus';
  message?: string;
}

/**
 * network_devices.device_type 的 CHECK 枚举映射（v009_network_complete_coverage）：
 * iTop NetworkDeviceType 名称 / finalclass → 平台枚举值
 */
function mapNetworkDeviceType(iTopTypeName?: string, finalClass?: string): string {
  const s = `${iTopTypeName ?? ''} ${finalClass ?? ''}`.toLowerCase();
  if (/switch|交换/.test(s)) return 'switch';
  if (/firewall|防火/.test(s)) return 'firewall';
  if (/router|路由/.test(s)) return 'router';
  if (/load.?balanc|负载/.test(s)) return 'loadbalancer';
  if (/wlc|无线控制/.test(s)) return 'wlc';
  if (/\bap\b|接入点/.test(s)) return 'ap';
  if (/gateway|网关/.test(s)) return 'gateway';
  return 'unknown';
}

/**
 * 判断异常是否为 device_type 的 CHECK 白名单拒绝。
 * MariaDB: "CONSTRAINT `network_devices.device_type` failed" / MySQL: "Check constraint ... violated"
 * SQLite:  "CHECK constraint failed: device_type"
 */
function isDeviceTypeRejected(e: unknown): boolean {
  const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return msg.includes('device_type') && (msg.includes('check') || msg.includes('constraint'));
}

/**
 * 根据 finalclass 分流：
 *   pdu / ups 类 → dc_pdus
 *   其他（switch / router / firewall 等）→ network_devices（要求唯一 IP）
 *
 * iTop 字段映射：
 *   managementip     → ip_address（管理 IP）
 *   finalclass            → 设备类型判断（NetworkDevice / PDU / UPS ...）
 *   networkdevicetype_id_friendlyname → device_type 枚举映射（Switch/Firewall/Router...）
 *   brand_name / model_name → vendor / model（台账导入的设备这些字段常为空，空值不覆盖）
 */
export function upsertDatacenterDevice(
  existingId: string | undefined,
  fields: {
    name: string;
    description?: string;
    managementip?: string;
    finalclass?: string;
    networkdevicetype_id_friendlyname?: string;
    serialnumber?: string;
    model_name?: string;
    brand_name?: string;
  },
): DeviceUpsertResult {
  // IP 兜底：台账导入的设备 name 即管理 IP（iTop 里 managementip 未关联 → managementip 为空）
  const ip = fields.managementip || (/^\d{1,3}(\.\d{1,3}){3}$/.test(fields.name.trim()) ? fields.name.trim() : '');
  const finalClass = (fields.finalclass ?? '').toLowerCase();
  const isPDU = finalClass.includes('pdu') || finalClass.includes('ups');
  let deviceType = mapNetworkDeviceType(fields.networkdevicetype_id_friendlyname, fields.finalclass);
  // 存储不是网络设备（2026-12-03）：落库类型决定槽位类型与后续 CI 解析路径。
  // 之前一律 network_device → 机房看板把它标成"网络设备"，
  // CMDB 看板按 NetworkDevice 去 iTop 查又查不到（真实类是 StorageSystem）。
  if (finalClass.includes('storage')) deviceType = 'storage';

  if (isPDU) {
    const pduType = finalClass.includes('ups') ? 'ups' : 'pdu';
    const model = fields.model_name || fields.description || '';
    if (existingId) {
      db.prepare(`
        UPDATE dc_pdus SET name = ?, type = COALESCE(NULLIF(?, ''), type),
          model = CASE WHEN ? != '' THEN ? ELSE model END,
          updated_at = datetime('now','localtime')
        WHERE id = ?
      `).run(fields.name, pduType, model, model, existingId);
      return { id: existingId, action: 'update', table: 'dc_pdus' };
    }
    const newId = crypto.randomUUID();
    pdusRepo.create({
      id: newId,
      name: fields.name,
      type: pduType,
      status: 'active',
      ip_address: ip,
      model,
    });
    return { id: newId, action: 'create', table: 'dc_pdus' };
  }

  // network_devices 分支
  // network_devices.ip_address 是 NOT NULL UNIQUE（见 v006_network_device_credentials），
  // 无 IP 的设备必须跳过；IP 冲突时关联到已有记录。
  //
  // 枚举兜底（2026-12-03）：device_type 有 CHECK 白名单，'storage' 这类新值在
  // 老库（迁移 v067 未执行 / SQLite 开发库）上会被拒。以前 UPDATE 分支不捕异常，
  // 一条坏行会把该对象的槽位同步一起中断（实测 12 台 StorageSystem 全部丢槽位），
  // 所以这里退化成 'unknown' 再试一次，宁可少个标签也不能断链。
  if (existingId) {
    const updateRow = (type: string) => db.prepare(`
      UPDATE network_devices SET name = ?,
        device_type = CASE WHEN ? != 'unknown' THEN ? ELSE device_type END,
        vendor = CASE WHEN ? != '' THEN ? ELSE vendor END,
        model = COALESCE(NULLIF(?, ''), model),
        updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(fields.name, type, type, fields.brand_name ?? '', fields.brand_name ?? '', fields.model_name ?? '', existingId);

    try {
      updateRow(deviceType);
    } catch (e) {
      if (deviceType === 'unknown' || !isDeviceTypeRejected(e)) throw e;
      logger.warn(`[CMDB-Sync] ${fields.name} 的 device_type=${deviceType} 被库约束拒绝，回落 unknown`);
      updateRow('unknown');
    }
    return { id: existingId, action: 'update', table: 'network_devices' };
  }

  if (!ip) {
    return {
      id: '',
      action: 'skip',
      table: 'network_devices',
      message: `${fields.name} 无 IP 地址，跳过（network_devices 要求唯一 IP）`,
    };
  }

  // 同 IP 处理（2026-12-02 改）：**不再"关联到已有设备"**。
  //
  // 旧逻辑遇到同 IP 就返回对方的 id —— 对交换机堆叠（两台硬件一个管理地址）
  // 是灾难：第二台永远进不了表，而且返回别人的 id 会让机柜槽位写到那台设备身上。
  // 实测：iTop 的 NET-10.0.20.1-CORE SWITCH（U35，production）因为 10.0.20.1
  // 被旧记录占着，U35 在 aiops 一直是空的。
  //
  // 现在：同 IP + 同名 → 复用；同 IP + 不同名 → 正常新建（迁移 v066 已去掉唯一约束）。
  const ipOwner = db.prepare('SELECT id, name FROM network_devices WHERE ip_address = ?').get(ip) as
    | { id: string; name: string }
    | undefined;
  if (ipOwner) {
    if ((ipOwner.name || '').trim() === (fields.name || '').trim()) {
      return {
        id: ipOwner.id,
        action: 'skip',
        table: 'network_devices',
        message: `IP ${ip} 已由同名设备占用，复用`,
      };
    }
    logger.warn(
      `[CMDB-Sync] IP ${ip} 已被「${ipOwner.name}」占用，按共享地址处理（堆叠/双机）：${fields.name}`
    );
  }

  const newId = crypto.randomUUID();
  const insertRow = (type: string) => db.prepare(`
      INSERT INTO network_devices (id, name, ip_address, vendor, model, device_type, status, snmp_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'online', 1, datetime('now','localtime'), datetime('now','localtime'))
    `).run(newId, fields.name, ip, fields.brand_name || 'unknown', fields.model_name ?? '', type);
  try {
    try {
      insertRow(deviceType);
    } catch (e) {
      if (deviceType === 'unknown' || !isDeviceTypeRejected(e)) throw e;
      logger.warn(`[CMDB-Sync] ${fields.name} 的 device_type=${deviceType} 被库约束拒绝，回落 unknown`);
      insertRow('unknown');
    }
  } catch (e) {
    return {
      id: '',
      action: 'skip',
      table: 'network_devices',
      message: `${fields.name} 写入失败（IP ${ip}）：${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return { id: newId, action: 'create', table: 'network_devices' };
}

// ============================================================
// 辅助：按名称查机房（Rack 关联用）
// ============================================================

export function findRoomIdByName(name: string): string | null {
  const room = db.prepare('SELECT id FROM dc_rooms WHERE name = ?').get(name) as
    | { id: string }
    | undefined;
  return room?.id ?? null;
}

// ============================================================
// 挂柜关系 → dc_rack_slots（方案 A：让 3D 机房看到机柜内设备）
//
// 数据流：iTop Server/DatacenterDevice.rack_id（iTop 数字 id）
//        → Rack idMap（rackStrategy 先行同步，iTop id → dc_racks.id）
//        → dc_rack_slots(rack_id, device_id, start_u, end_u)
//
// U 位来源优先级：
//   1) description 中的台账标注「位置：Uxx」（台账 2026-11-24v2 导入时写入）
//   2) 机柜内首个空闲 U 位（sync Server 的 description 被 zbx2itop DS 锁定、
//      无台账 U 位 → 自动占位，后续可在平台 UI 调整）
// ============================================================

// description 实测格式（台账导入）：'位置:U30（台账 2026-11-24） 位置:U32（台账 2026-11-24v2）'
// — v1/v2 标注并存（半角冒号），必须取最后一个匹配（最新的 v2 标注）
const U_POSITION_RE = /位置[:：]\s*U(\d+)/gi;

/** 从 description 解析台账 U 位号；多条标注并存时取最后一条（最新） */
export function parseUPosition(description?: string): number | null {
  if (!description) return null;
  const matches = [...description.matchAll(U_POSITION_RE)];
  if (matches.length === 0) return null;
  const u = parseInt(matches[matches.length - 1][1], 10);
  return Number.isFinite(u) && u > 0 ? u : null;
}

/**
 * 结构化 U 位（iTop kkv-3.1.6 的 rack_u_start / rack_u_end）→ 起始 U。
 *
 * 为什么优先于 description 正则：
 *   description 是 Synchro `update=1` 字段，每轮同步（4h）用采集值整段覆盖，
 *   台账写进去的「位置:Uxx」活不过一轮。rack_u_start 不在任何 DS 列里，
 *   Synchro 不会碰，是真正稳定的位置来源。
 *
 * REST 对未填的整型字段返回 0 或空串，两者都视为「没有」。
 */
export function parseStructuredU(start?: string | number | null,
                                end?: string | number | null): number | null {
  const s = Number(start);
  if (!Number.isFinite(s) || s <= 0) return null;
  return Math.trunc(s);
}

/** 结构化结束 U（可空）：有值且 ≥ 起始 U 才算数 */
export function parseStructuredUEnd(end?: string | number | null,
                                    startU?: number | null): number | null {
  const e = Number(end);
  if (!Number.isFinite(e) || e <= 0) return null;
  const e2 = Math.trunc(e);
  if (startU !== null && startU !== undefined && e2 < startU) return null;
  return e2;
}

/** iTop Rack 数字 id → 平台 dc_racks.id（经 cmdb_sync_state 的 Rack idMap） */
export function findRackPlatformId(itopRackId: string): string | null {
  if (!itopRackId) return null;
  const idMap = cmdbSyncStateRepo.getIdMap('Rack');
  return idMap[String(itopRackId)] ?? null;
}

/** 机柜 total_u（iTop nb_u 常为空，容错回 42U 标准柜） */
function rackTotalU(rackId: string): number {
  const rack = db.prepare('SELECT total_u FROM dc_racks WHERE id = ?').get(rackId) as
    | { total_u: number }
    | undefined;
  const totalU = Number(rack?.total_u);
  return Number.isFinite(totalU) && totalU > 0 ? totalU : 42;
}

/** 在机柜内找首个可容纳 needU 个连续 U 位的起始位；满则 null */
function findFreeStartU(rackId: string, needU: number): number | null {
  const totalU = rackTotalU(rackId);
  const rows = db
    .prepare('SELECT start_u, end_u FROM dc_rack_slots WHERE rack_id = ?')
    .all(rackId) as { start_u: number; end_u: number }[];
  const occupied = new Set<number>();
  for (const r of rows) {
    for (let u = r.start_u; u <= r.end_u; u++) occupied.add(u);
  }
  for (let u = 1; u + needU - 1 <= totalU; u++) {
    let free = true;
    for (let k = 0; k < needU; k++) {
      if (occupied.has(u + k)) {
        free = false;
        break;
      }
    }
    if (free) return u;
  }
  return null;
}

/** 指定 U 位区间 [startU, endU] 是否被该机柜内其他槽位占用 */
function isSpanOccupied(rackId: string, startU: number, endU: number, excludeSlotId?: string): boolean {
  const rows = db
    .prepare('SELECT start_u, end_u FROM dc_rack_slots WHERE rack_id = ? AND id != COALESCE(?, \'\')')
    .all(rackId, excludeSlotId ?? null) as { start_u: number; end_u: number }[];
  return rows.some((r) => r.start_u <= endU && r.end_u >= startU);
}

/**
 * 设备默认高度（U）：仅在 iTop 没有结构化 U 区间（rack_u_start/rack_u_end）时兜底。
 *
 * 历史设计按类型猜（server=2U），那是「还没有结构化 U 位」时期的权宜。
 * 现在 iTop 的结构化区间才是事实源，兜底再猜 2U 只会把 1U 机抬成 2U：
 * 密集机柜里相邻三台 1U 互相压占，后进的那台被挤去自动占位 ——
 * 位置看着有，其实全错位。为兼容旧数据，兜底统一 1U。
 *
 * 真 2U/4U 设备要准确占位，应在 iTop 给 rack_u_end（或台账「位置」写区间 8-9）。
 */
function deviceHeightU(_deviceType: 'server' | 'network_device' | 'pdu' | 'ups' | 'other'): number {
  return 1;
}

export interface SlotSyncResult {
  action: 'create' | 'update' | 'skip';
  message?: string;
}

/**
 * 同步单台设备的挂柜关系（幂等，随每轮 sync 重算）
 *
 * 规则：
 *   - iTop 无机柜关联且平台已有槽位 → 摘除槽位（解除挂柜，iTop 是唯一事实源）
 *   - 设备未落库（platformId 空）且无槽位 → skip
 *   - 已有槽位：同柜时先对齐台账起始 U（区间空闲才移动），再按高度校准 end_u；换柜保留台账起始 U
 *   - 无槽位：台账起始 U + 高度可用则直落（区间冲突顺延），否则自动占首个空闲区间
 *   - 高度口径：结构化 U 区间优先（iTop 事实源），缺省兜底 1U
 *
 * @param deviceId   平台设备 id（servers.id / network_devices.id / dc_pdus.id / 占位=设备名）
 * @param deviceType dc_rack_slots.device_type：'server' | 'network_device' | 'storage' | 'stack_member' | 'shadow' | 'pdu' | 'ups' | 'other'
 */
export function syncDeviceSlot(
  deviceId: string,
  deviceType: 'server' | 'network_device' | 'storage' | 'stack_member' | 'shadow' | 'pdu' | 'ups' | 'other',
  itopRackId: string | undefined,
  description?: string,
  /** 结构化起始 U（iTop rack_u_start，kkv-3.1.6）；优先于 description 正则 */
  structuredU?: string | number | null,
  /** 结构化结束 U（iTop rack_u_end）；台账常只给起始 U，此时为空 */
  structuredUEnd?: string | number | null,
): SlotSyncResult {
  // 同一 device_id 只应有一个槽位（2026-12-03）：
  // 以前按 (device_id, device_type) 查，类型一变（如 network_device → storage、
  // other → stack_member）就查不到旧行，于是**新建一条**，同一 U 位出现两条。
  // 现在优先同类型，没有就取同 device_id 的任意一条并就地改类型。
  let existing = deviceId
    ? (db
        .prepare('SELECT id, rack_id, start_u, end_u, device_type FROM dc_rack_slots '
          + 'WHERE device_id = ? ORDER BY CASE WHEN device_type = ? THEN 0 ELSE 1 END, id LIMIT 1')
        .get(deviceId, deviceType) as
        | { id: string; rack_id: string; start_u: number; end_u: number; device_type: string }
        | undefined)
    : undefined;
  if (existing && existing.device_type !== deviceType) {
    db.prepare("UPDATE dc_rack_slots SET device_type = ?, updated_at = datetime('now','localtime') WHERE id = ?")
      .run(deviceType, existing.id);
    existing.device_type = deviceType;
  }

  // iTop 侧已无机柜关联（rack_id 清零/未同步）→ 摘除平台槽位（数据源是唯一事实）
  const rackId = findRackPlatformId(String(itopRackId ?? ''));
  if (!rackId) {
    if (existing) {
      db.prepare('DELETE FROM dc_rack_slots WHERE id = ?').run(existing.id);
      return { action: 'update', message: '解除挂柜（iTop 侧已取消机柜关联）' };
    }
    return { action: 'skip', message: deviceId ? '机柜未关联，跳过挂柜' : '设备未落库，跳过挂柜' };
  }

  // ⚠️ 必须 structSpan || 默认值，**不能取 max** —— 见下方 needU 说明。
  const structStart = parseStructuredU(structuredU);
  const structEnd = parseStructuredUEnd(structuredUEnd, structStart);
  const structSpan = structStart !== null && structEnd !== null
    ? structEnd - structStart + 1
    : 0;
  // 高度口径：结构化 U 区间**优先且唯一**（iTop 是唯一事实源）。
  // 没有结构化区间时兜底 1U（不再按类型猜 2U，见 deviceHeightU）。
  //
  // ⚠️ 这里必须是 structSpan || 默认值，**不能取 max**：
  // 台账明确写「U16」而模型是 1U 机（Lenovo 3350M5 = x3550 M5 = 1U）时，
  // 取 max 会把 1U 抬成 2U，在密集 1U 机柜里让相邻三台机器互相压占，
  // 后进的那台被挤到「自动占位」—— 位置看着有，其实全错位。
  const needU = structSpan > 0 ? structSpan : deviceHeightU(deviceType);

  // 台账未登记 U 位（2026-12-02）：iTop 有 rack_id 但 U 为空/0 时**不造位置**。
  // 以前这里会挑一个空闲 U 位并写「台账 Ux 区间冲突，自动占位」—— 消费端
  // 替治理层做了决定，结果是伪设备反复压占真实设备的 U。现在直接回收槽位。
  // 只看结构化字段：description 里的「位置:Uxx」是历史导入残留，
  // 一旦回退去读它，清理过的伪设备又会带着旧 U 回来（2026-12-02 实测踩过）。
  if (structStart === null || Number(structStart) <= 0) {
    if (existing) {
      db.prepare('DELETE FROM dc_rack_slots WHERE id = ?').run(existing.id);
      return { action: 'update', message: '台账未登记 U 位，已回收槽位（不占位）' };
    }
    return { action: 'skip', message: '台账未登记 U 位，不占位' };
  }

  // ── 已有槽位：台账 U 对齐 / 高度校准 / 换柜 ──
  if (existing) {
    // 台账 U 位只认结构化字段（description 会被 Synchro 覆盖，且会带出旧值）
    const descU = structStart;

    if (existing.rack_id === rackId) {
      // 1) 台账起始 U 对齐（iTop 是唯一事实源）：目标区间空闲且在柜内才移动，被占则保持原位
      let startU = existing.start_u;
      let alignNote = '';
      if (
        descU !== null && descU !== existing.start_u &&
        descU + needU - 1 <= rackTotalU(rackId) &&
        !isSpanOccupied(rackId, descU, descU + needU - 1, existing.id)
      ) {
        startU = descU;
        alignNote = needU > 1 ? `对齐台账 U${descU}-${descU + needU - 1}（${needU}U）` : `对齐台账 U${descU}`;
      }
      const spanEnd = startU + needU - 1;
      if (startU === existing.start_u && existing.end_u === spanEnd) {
        return {
          action: 'skip',
          message: descU !== null && descU !== existing.start_u
            ? '挂柜关系未变化（台账 U 区间被占，保持原位）'
            : '挂柜关系未变化',
        };
      }
      if (!isSpanOccupied(rackId, startU, spanEnd, existing.id)) {
        db.prepare(
          "UPDATE dc_rack_slots SET start_u = ?, end_u = ?, updated_at = datetime('now','localtime') WHERE id = ?",
        ).run(startU, spanEnd, existing.id);
        return {
          action: 'update',
          message: alignNote || `高度按类型默认校准为 U${startU}-${spanEnd}（${needU}U）`,
        };
      }
      // 2) 高度扩展冲突 → 重新占位
      const free = findFreeStartU(rackId, needU);
      if (free === null) return { action: 'skip', message: '高度校准失败：机柜无空闲连续 U 位，保持原槽位' };
      db.prepare(
        "UPDATE dc_rack_slots SET start_u = ?, end_u = ?, updated_at = datetime('now','localtime') WHERE id = ?",
      ).run(free, free + needU - 1, existing.id);
      return { action: 'update', message: `高度校准冲突，重新占位 U${free}-${free + needU - 1}` };
    }

    // 3) 换柜：新柜里的位置**以台账为准**（descU）。旧柜的 U 号在新柜没有意义，
    //    照搬会把设备塞到新柜的同一 U 号上 —— 那里通常已被别人占着。
    //    台账 U 被占/超容时退回旧 U，再不成自动占位。
    const cands: number[] = descU !== null && descU !== existing.start_u
      ? [descU, existing.start_u]
      : [existing.start_u];
    for (const candU of cands) {
      const candEnd = candU + needU - 1;
      if (candEnd <= rackTotalU(rackId) && !isSpanOccupied(rackId, candU, candEnd, existing.id)) {
        db.prepare(
          "UPDATE dc_rack_slots SET rack_id = ?, start_u = ?, end_u = ?, updated_at = datetime('now','localtime') WHERE id = ?",
        ).run(rackId, candU, candEnd, existing.id);
        return { action: 'update', message: `换柜到 U${candU}-${candEnd}` };
      }
    }
    const free = findFreeStartU(rackId, needU);
    if (free === null) {
      return { action: 'skip', message: '换柜失败：目标机柜无空闲连续 U 位' };
    }
    db.prepare(
      "UPDATE dc_rack_slots SET rack_id = ?, start_u = ?, end_u = ?, updated_at = datetime('now','localtime') WHERE id = ?",
    ).run(rackId, free, free + needU - 1, existing.id);
    return { action: 'update', message: `换柜，占 U${free}-${free + needU - 1}` };
  }

  // ── 新挂柜：台账起始 U + 类型高度，区间冲突顺延 ──
  const descU = structStart;
  let startU: number | null = null;
  let note = '';
  if (descU !== null && descU + needU - 1 <= rackTotalU(rackId) && !isSpanOccupied(rackId, descU, descU + needU - 1)) {
    startU = descU;
    note = needU > 1 ? `台账 U${descU}-${descU + needU - 1}（${needU}U）` : `台账 U${descU}`;
  }
  if (startU === null) {
    const free = findFreeStartU(rackId, needU);
    if (free === null) return { action: 'skip', message: '机柜无空闲 U 位，跳过挂柜' };
    startU = free;
    // 2026-12-02：不允许消费端"发明位置"而不留痕。
    // 有台账但被占 → 冲突占位；完全没台账 → 明确标"未登记"，前端会打标，
    // 引导去 cipipe 补台账（cipipe 是 U 位的治理源头，iTop 只是存储）。
    note = descU !== null
      ? `台账 U${descU} 区间冲突（待人工确认）`
      : '未登记 U 位（待补 cipipe 台账）';
  }
  const endU = startU + needU - 1;
  db.prepare(
    `INSERT INTO dc_rack_slots (id, rack_id, device_id, device_type, start_u, end_u, position_face, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'front', ?, datetime('now','localtime'), datetime('now','localtime'))`,
  ).run(crypto.randomUUID(), rackId, deviceId, deviceType, startU, endU, note);
  return {
    action: 'create',
    message: needU > 1 ? `挂柜 U${startU}-${endU}（${note}）` : `挂柜 U${startU}（${note}）`,
  };
}

// ============================================================
// 机柜重排：先腾后落（2026-12-03）
// ============================================================
// 同步是**逐台**处理的，机柜里一旦发生"换位/对调"（A→U22、B→U4），
// 每台的目标 U 都被对方占着，`syncDeviceSlot` 只能"保持原位"——
// 于是 iTop 已经是新排布，aiops 看板却永远停在旧排布（实测 LGY-1-16：
// 4 台卡在旧 U，16/19/22 三个区间在平台侧直接空着）。
//
// 修法：同步过程中把"目标位置"收集起来，全部处理完后按机柜做一次两阶段：
//   ① 释放：目标位置与当前不一致的槽位先删掉（腾空）；
//   ② 落位：按目标区间重新插入。
// 只处理**本轮有目标位置**的设备，其他槽位（人工占位、未登记 U）一概不碰。

export interface SlotIntent {
  /** iTop Rack 的原始 id（数字），内部再换平台 id */
  itopRackId: string;
  deviceId: string;
  deviceType: 'server' | 'network_device' | 'storage' | 'stack_member' | 'shadow' | 'pdu' | 'ups' | 'other';
  startU: number;
  endU: number;
  note?: string;
}

const slotQueue = new Map<string, SlotIntent>();

export function resetSlotQueue(): void {
  slotQueue.clear();
}

/** 登记一条"这台设备最终应该在哪"。没有结构化 U/没有机柜的不要登记。 */
export function queueSlotIntent(intent: SlotIntent): void {
  slotQueue.set(`${intent.itopRackId}|${intent.deviceId}`, intent);
}

export function reconcileQueuedSlots(): { racks: number; released: number; placed: number; skipped: number } {
  const byRack = new Map<string, SlotIntent[]>();
  for (const it of slotQueue.values()) {
    const rackId = findRackPlatformId(it.itopRackId);
    if (!rackId) continue;
    const list = byRack.get(rackId);
    if (list) list.push(it);
    else byRack.set(rackId, [it]);
  }
  let released = 0;
  let placed = 0;
  let skipped = 0;

  for (const [rackId, intents] of byRack) {
    const tx = db.transaction(() => {
      const rows = db
        .prepare('SELECT id, device_id, start_u, end_u, notes FROM dc_rack_slots WHERE rack_id = ?')
        .all(rackId) as { id: string; device_id: string; start_u: number; end_u: number; notes?: string }[];
      const byDev = new Map(rows.map((r) => [r.device_id, r]));
      const intentDev = new Set(intents.map((i) => i.deviceId));

      // 需要挪动的目标：现状与目标不一致（或根本没有槽位）
      const moving = intents.filter((it) => {
        const cur = byDev.get(it.deviceId);
        return !cur || Number(cur.start_u) !== it.startU || Number(cur.end_u) !== it.endU;
      });
      const movingDev = new Set(moving.map((m) => m.deviceId));

      // 障碍物 = 本轮**不挪动**的槽位（人工占位、无台账设备、位置已正确者）
      const obstacles = rows
        .filter((r) => !movingDev.has(r.device_id))
        .map((r) => ({ startU: Number(r.start_u), endU: Number(r.end_u) }));
      const taken = (st: number, en: number) =>
        obstacles.some((o) => st <= o.endU && o.startU <= en);

      for (const it of moving) {
        // 先判断能不能落：落不下就**保持原样**，绝不能"先删了再放不回去"
        // （早期实现是两趟：先全删再放 → 目标被占时槽位直接被删光，每轮同步反复腾空）
        if (taken(it.startU, it.endU)) {
          skipped++;
          continue;
        }
        const cur = byDev.get(it.deviceId);
        if (cur) {
          db.prepare('DELETE FROM dc_rack_slots WHERE id = ?').run(cur.id);
          released++;
        }
        db.prepare(
          `INSERT INTO dc_rack_slots (id, rack_id, device_id, device_type, start_u, end_u, position_face, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'front', ?, datetime('now','localtime'), datetime('now','localtime'))`,
        ).run(
          crypto.randomUUID(), rackId, it.deviceId, it.deviceType, it.startU, it.endU,
          it.note ?? '按 iTop 结构化 U 位重排',
        );
        obstacles.push({ startU: it.startU, endU: it.endU });
        placed++;
      }

      // 位置已正确的行：清理过期备注（旧「台账 Uxx / 区间冲突」会误显示待确认）
      for (const it of intents) {
        if (movingDev.has(it.deviceId)) continue;
        const cur = byDev.get(it.deviceId);
        const note = String(cur?.notes ?? '');
        if (cur && note && (note.includes('台账 U') || note.includes('待人工确认'))) {
          db.prepare("UPDATE dc_rack_slots SET notes = ?, updated_at = datetime('now','localtime') WHERE id = ?")
            .run('按 iTop 结构化 U 位重排', cur.id);
        }
      }
    });
    tx();
  }
  return { racks: byRack.size, released, placed, skipped };
}

// ============================================================
// 机柜全量对齐（2026-12-04）：把 dc_rack_slots 变成 iTop 的"可靠缓存"
// ============================================================
// 旧同步是**逐台 upsert**，天生做不好三件事：
//   ① 删除：iTop 里对象改名/删除/退役后，没有任何路径会去删那条旧槽位
//      （实测残留 11 条，含把 UUID 当设备名的行）；
//   ② 移动：目标 U 被占时只能"保持原位"，整柜偏移（LGY-2-22 整排 +6U）永远修不掉；
//   ③ 无 IP 设备：storage / 交换机这类拿设备名当 device_id，进不了"先腾后落"队列。
// 现在改成**按机柜全量对齐**：拿本轮拉到的全部挂柜设备，逐个机柜 diff
// （新增 / 移动 / 删除 / 未定位），两阶段先腾后落，且以 iTop 为唯一真相。

export interface RackDeviceRecord {
  itopRackId: string;
  name: string;
  finalclass?: string;
  status?: string;
  u: number;
  uEnd: number;
  /** iTop nb_u = 设备高度；rack_u_end 缺失时用它算区间（实测 OQL 偶尔不返回 end） */
  nbU?: number;
}

function slotTypeFor(finalclass: string, name: string): string {
  const fc = (finalclass || '').toLowerCase();
  if (fc.includes('storage')) return 'storage';
  if (fc.includes('pdu')) return 'pdu';
  if (fc.includes('ups')) return 'ups';
  if (/#\d+$/.test(name)) return 'shadow';
  if (/-SW\d+$/i.test(name)) return 'stack_member';
  if (fc.includes('server')) return 'server';
  if (fc.includes('network') || fc.includes('switch') || fc.includes('router')
    || fc.includes('firewall') || fc.includes('loadbalancer')) return 'network_device';
  return 'other';
}

/** 设备名 → 平台主键（servers / network_devices）；找不到返回 null，调用方用名字占位 */
function deviceIdByName(name: string): string | null {
  const n = (name || '').trim();
  if (!n) return null;
  const s = db.prepare('SELECT id FROM servers WHERE name = ? LIMIT 1').get(n) as { id: string } | undefined;
  if (s) return s.id;
  const nd = db.prepare('SELECT id FROM network_devices WHERE name = ? LIMIT 1').get(n) as { id: string } | undefined;
  return nd ? nd.id : null;
}

export function reconcileRacks(records: RackDeviceRecord[]): {
  racks: number; placed: number; moved: number; deleted: number; unplaced: number; skipped: number;
} {
  const byRack = new Map<string, RackDeviceRecord[]>();
  for (const r of records) {
    if (!r.itopRackId) continue;
    const list = byRack.get(r.itopRackId);
    if (list) list.push(r);
    else byRack.set(r.itopRackId, [r]);
  }

  let placed = 0; let moved = 0; let deleted = 0; let unplaced = 0; let skipped = 0; let racks = 0;

  for (const [itopRackId, list] of byRack) {
    const rackId = findRackPlatformId(itopRackId);
    if (!rackId) continue;
    racks++;
    const tx = db.transaction(() => {
      // ── 目标态 ──
      const desired = new Map<string, { type: string; u: number; ue: number; h?: number }>();
      const unplacedList: Array<{ device_name: string; device_type: string; reason: string }> = [];
      for (const r of list) {
        const key = deviceIdByName(r.name) ?? r.name;
        if (r.u > 0) {
          // 区间口径：rack_u_end 优先；缺失/异常时用 nb_u（高度）算，
          // 否则所有设备都会被写成 1U —— 正是"看板只显示一格"的成因。
          const height = Number(r.nbU) || 0;
          const ue = r.ue > r.u ? r.ue : (height > 1 ? r.u + height - 1 : r.u);
          desired.set(key, { type: slotTypeFor(r.finalclass ?? '', r.name), u: r.u, ue, h: height });
        } else {
          unplaced++;
          unplacedList.push({
            device_name: r.name,
            device_type: slotTypeFor(r.finalclass ?? '', r.name),
            reason: `iTop 挂了机柜，U 位为空/0（status=${r.status ?? '-'}）`,
          });
        }
      }
      // 缓存元数据：看板读它拿"未登记 U 位"和"数据刷新时间"，不再自己查 iTop
      try {
        db.prepare('INSERT INTO dc_rack_cache_meta(rack_id, unplaced, refreshed_at) VALUES(?,?,?) '
          + 'ON DUPLICATE KEY UPDATE unplaced=VALUES(unplaced), refreshed_at=VALUES(refreshed_at)')
          .run(rackId, JSON.stringify(unplacedList), new Date().toISOString());
      } catch {
        db.prepare('INSERT INTO dc_rack_cache_meta(rack_id, unplaced, refreshed_at) VALUES(?,?,?) '
          + 'ON CONFLICT(rack_id) DO UPDATE SET unplaced=excluded.unplaced, refreshed_at=excluded.refreshed_at')
          .run(rackId, JSON.stringify(unplacedList), new Date().toISOString());
      }

      const rows = db.prepare('SELECT id, device_id, start_u, end_u FROM dc_rack_slots WHERE rack_id = ?')
        .all(rackId) as { id: string; device_id: string; start_u: number; end_u: number }[];
      const current = new Map(rows.map((r) => [String(r.device_id), r]));

      // 跨度兜底：iTop 的 rack_u_end 与 nb_u 都为空时（实测存在这种设备），
      // 沿用现有槽位的跨度 —— 字段缺失不等于设备变矮，缩成 1U 会让看板少占一格。
      for (const [key, want] of desired) {
        if (want.ue > want.u) continue;
        const cur = current.get(key);
        if (cur && Number(cur.start_u) === want.u && Number(cur.end_u) > Number(cur.start_u)) {
          want.ue = Number(cur.end_u);
        }
      }

      // ① 删除：iTop 本轮没有这台（改名/删除/退役）或已无 U 位。
      //    这是"副本永远多出几行"的根因 —— 逐台 upsert 从不回扫。
      for (const [key, row] of current) {
        if (!desired.has(key)) {
          db.prepare('DELETE FROM dc_rack_slots WHERE id = ?').run(row.id);
          current.delete(key);
          deleted++;
        }
      }

      // ② 分出"不动"和"要挪"
      const stay: Array<{ u: number; ue: number }> = [];
      const movers: Array<{ key: string; type: string; u: number; ue: number }> = [];
      for (const [key, want] of desired) {
        const cur = current.get(key);
        if (cur && Number(cur.start_u) === want.u && Number(cur.end_u) === want.ue) {
          stay.push({ u: want.u, ue: want.ue });
        } else {
          movers.push({ key, ...want });
        }
      }

      // ③ 落位：占用 = 不动的槽位 + 已落位的。反复扫直到没有进展，
      //    这样"对调"能自己解开（A 让出 U4 后 B 才落得进去），而不会互相挡死。
      //    确实落不下的（被人工占位/未纳管对象压着）**保留原槽位**，不删不塞。
      const occ = [...stay];
      let pending = movers;
      const placeOne = (m: { key: string; type: string; u: number; ue: number }) => {
        const cur = current.get(m.key);
        if (cur) db.prepare('DELETE FROM dc_rack_slots WHERE id = ?').run(cur.id);
        db.prepare(
          `INSERT INTO dc_rack_slots (id, rack_id, device_id, device_type, start_u, end_u, position_face, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'front', 'iTop 同步', datetime('now','localtime'), datetime('now','localtime'))`,
        ).run(crypto.randomUUID(), rackId, m.key, m.type, m.u, m.ue);
        occ.push({ u: m.u, ue: m.ue });
        current.set(m.key, { id: 'new', device_id: m.key, start_u: m.u, end_u: m.ue });
        if (cur) moved++; else placed++;
      };
      for (;;) {
        const next: typeof pending = [];
        for (const m of pending) {
          if (occ.some((o) => m.u <= o.ue && o.u <= m.ue)) next.push(m);
          else placeOne(m);
        }
        if (next.length === pending.length) { skipped += next.length; break; }
        pending = next;
        if (!pending.length) break;
      }
    });
    tx();
  }
  return { racks, placed, moved, deleted, unplaced, skipped };
}


/**
 * 只刷新"未定位"元数据（2026-12-04，临时收敛态）。
 *
 * 全量 diff（reconcileRacks）在真实数据上暴露了两个还没解决的前提：
 *   ① 槽位 device_id 可能是平台 UUID，也可能是设备名（无 IP 占位设备），
 *      按名字反查 UUID 存在一对多（同名多条 servers 记录），键对不上就会误删；
 *   ② 目标 U 被"非本轮纳管"的占位行压着时只能跳过，整柜重排会反复腾空。
 * 在把键口径统一（全部用设备名做槽位键）之前，先只做**安全的那一半**：
 * 更新每柜的"未登记 U 位"清单与刷新时间，绝不增删槽位行。
 * 位置的增删仍走既有逐台同步 + reconcileQueuedSlots（已验证收敛）。
 */
export function refreshRackMeta(records: RackDeviceRecord[]): { racks: number; unplaced: number } {
  const byRack = new Map<string, RackDeviceRecord[]>();
  for (const r of records) {
    if (!r.itopRackId) continue;
    const list = byRack.get(r.itopRackId);
    if (list) list.push(r);
    else byRack.set(r.itopRackId, [r]);
  }
  let unplaced = 0;
  let racks = 0;
  const now = new Date().toISOString();
  for (const [itopRackId, list] of byRack) {
    const rackId = findRackPlatformId(itopRackId);
    if (!rackId) continue;
    racks++;
    const missing = list
      .filter((r) => r.u <= 0)
      .map((r) => ({
        device_name: r.name,
        device_type: slotTypeFor(r.finalclass ?? '', r.name),
        reason: `iTop 挂了机柜，U 位为空/0（status=${r.status ?? '-'}）`,
      }));
    unplaced += missing.length;
    try {
      db.prepare('INSERT INTO dc_rack_cache_meta(rack_id, unplaced, refreshed_at) VALUES(?,?,?) '
        + 'ON DUPLICATE KEY UPDATE unplaced=VALUES(unplaced), refreshed_at=VALUES(refreshed_at)')
        .run(rackId, JSON.stringify(missing), now);
    } catch {
      db.prepare('INSERT INTO dc_rack_cache_meta(rack_id, unplaced, refreshed_at) VALUES(?,?,?) '
        + 'ON CONFLICT(rack_id) DO UPDATE SET unplaced=excluded.unplaced, refreshed_at=excluded.refreshed_at')
        .run(rackId, JSON.stringify(missing), now);
    }
  }
  return { racks, unplaced };
}
