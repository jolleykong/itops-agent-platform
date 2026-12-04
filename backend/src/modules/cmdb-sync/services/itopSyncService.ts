/**
 * itopSyncService — iTop CMDB 双向同步核心编排服务
 *
 * 仿照 modules/network/services/snmpPollingService.ts 的 start/stop + setInterval 模式。
 *
 * 同步流程（Pull）:
 *   1. 从 settings/credentials 读取 iTop 配置
 *   2. 按顺序同步: Location → Rack → Server → DatacenterDevice
 *   3. 每个 CI 调用 itopClient.getObjects() → 字段映射 → upsert（见 cmdbSyncWriter）
 *   4. 写入 cmdb_sync_log + 更新 cmdb_sync_state（同一事务，保证原子性）
 *
 * 数据写入逻辑收敛在 cmdbSyncWriter.ts（避免本文件超过 500 行 ESLint 限制）。
 */

import { randomUUID } from 'crypto';
/* eslint-disable no-restricted-imports -- 需要 db.transaction() 包裹同步事务，
   保证「数据写入 + idMap 更新」原子性（better-sqlite3 的事务 API 必须直接持有 db 实例）*/
import db from '../../../models/database';
import { logger } from '../../../utils/logger';
import { cmdbSyncStateRepo, cmdbSyncLogRepo, type CmdbSyncLogInput } from '../../../repositories';
import { itopClient } from './itopClient';
import { itopConfigService } from './itopConfigService';

import {
  upsertRoom,
  upsertRack,
  upsertServer,
  upsertDatacenterDevice,
  syncDeviceSlot,
  findRoomIdByName,
  retirePlatformCI,
  reconcileRacks,
  type RackDeviceRecord,
} from './cmdbSyncWriter';

// ============================================================
// 类型 & 字段映射
// ============================================================

export interface SyncResult {
  success: boolean;
  batchId: string;
  durationMs: number;
  summary: Record<string, { pulled: number; created: number; updated: number; retired: number; errors: number }>;
  message: string;
}

interface ITopServer {
  name: string;
  /** iTop 生命周期状态：production/stock/implementation/obsolete；obsolete 为已退役，不同步 */
  status?: string;
  managementip?: string;
  svrbizip_name?: string;
  osfamily_name?: string;
  /** iTop Rack 数字 id（Server extends DatacenterDevice，自带 rack_id 外键） */
  rack_id?: string;
  /** 结构化 U 位（iTop kkv-3.1.6）：台账写入，比 description 里的「位置:Uxx」可靠 */
  rack_u_start?: string | number;
  rack_u_end?: string | number;
  /** 资产字段：BMC FRU 补齐成果（svr-MGMT 硬件层齐全；台账登记 CI 走导入时写入） */
  description?: string;
  serialnumber?: string;
  model_name?: string;
  brand_name?: string;
}
interface ITopRack {
  name: string;
  nb_u?: number;
  organization_name?: string;
  location_name?: string;
}
interface ITopLocation {
  name: string;
  address?: string;
  country?: string;
  city?: string;
}
interface ITopDatacenterDevice {
  name: string;
  /** iTop 生命周期状态（obsolete 为已退役，不同步） */
  status?: string;
  description?: string;
  managementip?: string;
  finalclass?: string;
  /** iTop Rack 数字 id */
  rack_id?: string;
  /** 结构化 U 位（iTop kkv-3.1.6）：Server/NetworkDevice/StorageSystem 都继承 */
  rack_u_start?: string | number;
  rack_u_end?: string | number;
  /** 资产字段（台账导入的设备多为空，空值不覆盖平台已有值） */
  networkdevicetype_id_friendlyname?: string;
  serialnumber?: string;
  model_name?: string;
  brand_name?: string;
}

/** 每个 CI 类型的同步策略（策略模式，消除 syncXxx 的重复骨架） */
interface SyncStrategy<TFields> {
  ciType: string;
  oql: string;
  outputFields: string;
  /** 从 iTop 字段构造入参，执行 upsert，返回平台 ID 和动作 */
  upsert: (
    fields: TFields,
    ctx: { existingId: string | undefined; idMap: Record<string, string> },
  ) => { platformId: string; action: 'create' | 'update' | 'skip'; table?: string; message?: string };
}

// ============================================================
// 同步服务（单例）
// ============================================================

let timer: ReturnType<typeof setInterval> | null = null;
/** 本轮拉到的挂柜设备（供 reconcileRacks 做按柜 diff） */
const rackRecords: RackDeviceRecord[] = [];
let rackTimer: ReturnType<typeof setInterval> | null = null;
let initialTimer: ReturnType<typeof setTimeout> | null = null;
let syncInProgress = false;

/**
 * 完整同步流程
 */
async function syncAll(): Promise<SyncResult> {
  const batchId = randomUUID();
  const startTime = Date.now();
  const summary: SyncResult['summary'] = {};

  if (syncInProgress) {
    return { success: false, batchId, durationMs: 0, summary, message: '上一次同步仍在进行中，已跳过' };
  }
  if (!itopClient.isConfigured()) {
    return { success: false, batchId, durationMs: 0, summary, message: 'iTop 未配置，跳过同步' };
  }

  syncInProgress = true;
  logger.info(`🔄 [CMDB-Sync] 开始同步 batch=${batchId}`);
  rackRecords.length = 0;

  try {
    await syncCIs(locationStrategy, batchId, summary);
    await syncCIs(rackStrategy, batchId, summary);
    await syncCIs(serverStrategy, batchId, summary);
    await syncCIs(datacenterDeviceStrategy, batchId, summary);

    // 机柜全量对齐（2026-12-04）：把本轮拉到的**全部挂柜设备**按机柜 diff，
    // 新增/移动/**删除**（改名、退役、iTop 已删）一次做掉，两阶段先腾后落。
    // 逐台 upsert 永远做不到"删除"，副本里就会长期留着旧行。
    const rep = reconcileRacks(rackRecords);
    logger.info(`📐 [CMDB-Sync] 机柜对齐：${rep.racks} 柜 新增=${rep.placed} 移动=${rep.moved} `
      + `删除=${rep.deleted} 未定位=${rep.unplaced} 跳过=${rep.skipped}`);

    const durationMs = Date.now() - startTime;
    const totalErrors = Object.values(summary).reduce((sum, s) => sum + s.errors, 0);
    logger.info(`✅ [CMDB-Sync] 同步完成 batch=${batchId} 耗时=${durationMs}ms 错误=${totalErrors}`);

    return {
      success: totalErrors === 0,
      batchId,
      durationMs,
      summary,
      message: totalErrors === 0 ? '同步成功' : `同步完成，但有 ${totalErrors} 个错误`,
    };
  } catch (error) {
    const durationMs = Date.now() - startTime;
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`❌ [CMDB-Sync] 同步失败 batch=${batchId}:`, error as Error);
    return { success: false, batchId, durationMs, summary, message: msg };
  } finally {
    syncInProgress = false;
  }
}

// ============================================================
// 通用同步骨架（策略驱动）
// ============================================================

/**
 * 参与「退役反向清理」的 CI 类型。
 * Location / Rack 生命周期独立（机柜即使闲置也要保留布局），不能按 status 删除。
 */
const RETIRE_ENABLED_CI_TYPES = new Set(['Server', 'DatacenterDevice']);

/**
 * 对单个 CI 类型执行：取数 → 分批 upsert → 记日志 → 更新 state
 *
 * 事务边界：按 200 条一批提交，「本批数据写入 + idMap 更新」在同一事务内，
 * 保证中途失败时不会留下「数据已写但 idMap 未更新」的脏状态（否则下次同步会重复创建）。
 * 批与批之间让出 event loop —— 见下方循环处的说明。
 */
async function syncCIs<TFields>(
  strategy: SyncStrategy<TFields>,
  batchId: string,
  summary: SyncResult['summary'],
): Promise<void> {
  const { ciType } = strategy;
  const stats = { pulled: 0, created: 0, updated: 0, retired: 0, errors: 0 };
  const start = Date.now();

  const result = await itopClient.getObjects<TFields>(
    ciType,
    strategy.oql,
    strategy.outputFields,
  );

  if (!result.success || !result.data) {
    stats.errors++;
    const errMsg = result.error ?? `获取 ${ciType} 失败`;
    cmdbSyncLogRepo.insert({ sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: 'error', message: errMsg });
    cmdbSyncStateRepo.upsert(ciType, {
      last_sync_at: new Date().toISOString(),
      last_sync_duration_ms: Date.now() - start,
      last_count: 0,
      last_status: 'error',
      last_error: errMsg,
    });
    summary[ciType] = stats;
    return;
  }

  const idMap = cmdbSyncStateRepo.getIdMap(ciType);

  // ── 坏映射自愈（2026-12-02）──
  // 历史上"同 IP 已存在 → 关联到已有设备"的旧逻辑，会让两个 iTop 对象指向
  // 同一个平台记录。之后每轮同步两个对象轮流 UPDATE 那一行：名字来回翻，
  // 其中一台永远不出现（实测 5 组：1281↔4176 CORE SWITCH 就在里面，
  // 导致 U35 在机柜里一直是空的）。
  // 这里把"一个平台 id 被多个 iTop 对象指向"的映射全部作废，让它们各自重建，
  // 与 iTop 的 CI 数保持一致。
  {
    const rev = new Map<string, string[]>();
    for (const [itopId, pid] of Object.entries(idMap)) {
      if (!pid) continue;
      const list = rev.get(pid);
      if (list) list.push(itopId);
      else rev.set(pid, [itopId]);
    }
    let dropped = 0;
    for (const ids of rev.values()) {
      if (ids.length <= 1) continue;
      for (const itopId of ids) {
        idMap[itopId] = '';
        dropped++;
      }
      logger.warn(
        `[CMDB-Sync] 检测到 ${ids.length} 个 iTop 对象指向同一平台记录（${ids.join(',')}），已作废映射交给各自重建`
      );
    }
    if (dropped) logger.warn(`[CMDB-Sync] 共作废 ${dropped} 条坏映射（ciType=${ciType}）`);
  }

  // 错误归集：只写「N errors」在界面上等于没写，必须带出真实原因与样例对象。
  // key = 归一化后的错误文本，value = { 次数, 首个 itopId 样例 }
  const errorGroups = new Map<string, { count: number; sampleId?: string }>();
  const recordError = (itopId: string | undefined, msg: string) => {
    const key = msg.replace(/\s+/g, ' ').trim().slice(0, 600);
    const g = errorGroups.get(key);
    if (g) g.count++;
    else errorGroups.set(key, { count: 1, sampleId: itopId });
  };
  const formatErrors = (): string | null => {
    if (errorGroups.size === 0) return null;
    const lines = [...errorGroups.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 5)
      .map(([msg, g]) => `×${g.count} ${msg}${g.sampleId ? `（示例 iTop id=${g.sampleId}）` : ''}`);
    return [`${stats.errors} 条失败`, ...lines].join('\n');
  };

  // 分批提交：原实现把整类 CI 包在单个事务里同步执行，Server 类 1500+ 条会产生近万次
  // 同步 DB 往返。MySQL 兼容层在主线程用 Atomics.wait 等待结果，这段时间 event loop 完全
  // 冻结 → keep-alive 连接读不到对端 FIN，恢复后报 "socket hang up"。
  // 改为每批一个事务，批间 setImmediate 让出 event loop，网络 IO 得以处理。
  const entries = Object.values(result.data.objects);
  const BATCH_SIZE = 200;

  const updateState = () =>
    cmdbSyncStateRepo.upsert(ciType, {
      last_sync_at: new Date().toISOString(),
      last_sync_duration_ms: Date.now() - start,
      last_count: stats.pulled,
      last_status: stats.errors > 0 ? 'partial' : 'success',
      last_error: formatErrors(),
      itop_id_map: JSON.stringify(idMap),
    });

  // 空结果也要落一次 state（记录本次同步成功但无数据）
  if (entries.length === 0) {
    updateState();
  }

  for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
    const slice = entries.slice(offset, offset + BATCH_SIZE);
    // 本批日志先收集、再一次性多行写入（详见 cmdbSyncLogRepo.insertMany 的注释）
    const pendingLogs: CmdbSyncLogInput[] = [];

    // 事务：保证「本批 upsert 数据 + idMap 落库」的原子性
    const tx = db.transaction(() => {
      for (const obj of slice) {
        stats.pulled++;
        const fields = obj.fields;
        const itopId = String(obj.key);

        try {
          // iTop 是 CI 生命周期的唯一事实源：obsolete（已退役）对象不再属于有效资产，
          // 名字含 __DUP_ 的是 cipipe 治理时的退役副本。两者都不应出现在机房看板。
          // 关键：这里同时做「反向清理」——若平台侧已同步过该对象（idMap 命中），
          // 删除平台记录与机柜槽位，避免 iTop 侧标 obsolete 后平台仍残留幽灵设备。
          const rawStatus = (fields as { status?: string }).status;
          const rawName = String((fields as { name?: string }).name ?? '');
          if (RETIRE_ENABLED_CI_TYPES.has(ciType) && (rawStatus === 'obsolete' || rawName.includes('__DUP_'))) {
            stats.retired++;
            const platformId = idMap[itopId];
            if (platformId) {
              const removed = retirePlatformCI(ciType, platformId, rawName);
              delete idMap[itopId];
              pendingLogs.push({
                sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: 'retire',
                itop_id: itopId, platform_id: platformId, platform_table: ciType === 'Server' ? 'servers' : 'devices',
                success: true,
                message: `iTop 已退役（status=${rawStatus ?? 'n/a'}），清理平台记录与 ${removed.slots} 个机柜槽位`,
              });
            } else {
              pendingLogs.push({
                sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: 'skip',
                itop_id: itopId, success: true, message: `iTop 已退役（status=${rawStatus ?? 'n/a'}），未入平台`,
              });
            }
            continue;
          }

          const res = strategy.upsert(fields, { existingId: idMap[itopId], idMap });
          idMap[itopId] = res.platformId;

          if (res.action === 'skip') {
            pendingLogs.push({
              sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: 'skip',
              itop_id: itopId, platform_id: res.platformId || null,
              platform_table: res.table ?? null, success: true, message: res.message,
            });
            continue;
          }

          if (res.action === 'create') stats.created++;
          else stats.updated++;

          pendingLogs.push({
            sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: res.action,
            itop_id: itopId, platform_id: res.platformId, platform_table: res.table ?? null,
            success: true, message: res.message,
          });
        } catch (err) {
          stats.errors++;
          const msg = err instanceof Error ? err.message : String(err);
          recordError(itopId, msg);
          pendingLogs.push({
            sync_batch_id: batchId, direction: 'pull', ci_type: ciType, action: 'error',
            itop_id: itopId, success: false,
            message: `iTop id=${itopId}: ${msg}`,
          });
        }
      }

      cmdbSyncLogRepo.insertMany(pendingLogs);
      updateState();
    });

    tx();
    pendingLogs.length = 0;

    // 批间让出 event loop：处理积压的 socket 读写（含对端 FIN），避免被误判为连接中断
    await new Promise((resolve) => setImmediate(resolve));
  }

  summary[ciType] = stats;
  logger.info(
    `📍 [CMDB-Sync] ${ciType}: pulled=${stats.pulled} created=${stats.created} updated=${stats.updated} retired=${stats.retired}`,
  );
}

// ============================================================
// 各 CI 类型的同步策略
// ============================================================

const locationStrategy: SyncStrategy<ITopLocation> = {
  ciType: 'Location',
  oql: 'SELECT Location',
  outputFields: 'name, address, country, city, status',
  upsert: (fields, { existingId }) => ({
    platformId: upsertRoom(existingId, {
      name: fields.name,
      description: [fields.address, fields.city, fields.country].filter(Boolean).join(', ') || undefined,
    }),
    action: existingId ? 'update' : 'create',
    table: 'dc_rooms',
  }),
};

const rackStrategy: SyncStrategy<ITopRack> = {
  ciType: 'Rack',
  oql: 'SELECT Rack',
  outputFields: 'name, nb_u, organization_name, location_name, status',
  upsert: (fields, { existingId }) => {
    // 查找关联的机房：优先在已同步的 idMap 里按 location_name 找，找不到再查库
    const roomId = fields.location_name ? findRoomIdByName(fields.location_name) : null;
    const res = upsertRack(existingId, fields, roomId);
    return { platformId: res.id, action: res.action, table: 'dc_racks' };
  },
};

const serverStrategy: SyncStrategy<ITopServer> = {
  ciType: 'Server',
  oql: 'SELECT Server',
  outputFields:
    'name, managementip, svrbizip_name, osfamily_name, organization_name, status, serialnumber, rack_id, rack_u_start, rack_u_end, nb_u, description, model_name, brand_name',
  upsert: (fields, { existingId }) => {
    const res = upsertServer(existingId, fields);
    // 挂柜关系：rack_id 经 Rack idMap 解析后写 dc_rack_slots；
    // description 携带台账「位置:Uxx」标注 → 台账起始 U 命中（缺失则自动占位）
    const slot = syncDeviceSlot(res.id, 'server', fields.rack_id, fields.description,
      fields.rack_u_start, fields.rack_u_end);
    if (fields.rack_id) {
      rackRecords.push({ itopRackId: String(fields.rack_id), name: String(fields.name ?? ''),
        finalclass: 'Server', status: fields.status, u: Number(fields.rack_u_start) || 0,
        uEnd: Number(fields.rack_u_end) || 0, nbU: Number(fields.nb_u) || 0 });
    }
    return {
      platformId: res.id,
      action: res.action,
      table: 'servers',
      message: [res.message, slot.message].filter(Boolean).join('；') || undefined,
    };
  },
};

const datacenterDeviceStrategy: SyncStrategy<ITopDatacenterDevice> = {
  ciType: 'DatacenterDevice',
  // Server 是 DatacenterDevice 的子类：不过滤会把 1477 台 Server 重复拉进本轮
  // （按名字占位挂柜产生双份槽位）。排除后仅剩真正的机房设备（NetworkDevice/PDU/UPS/StorageSystem...）
  oql: "SELECT DatacenterDevice WHERE finalclass != 'Server'",
  outputFields:
    'name, description, managementip, finalclass, organization_name, serialnumber, rack_id, rack_u_start, rack_u_end, nb_u, networkdevicetype_id_friendlyname, model_name, brand_name, status',
  upsert: (fields, { existingId }) => {
    const res = upsertDatacenterDevice(existingId, fields);
    // 挂柜关系：U 位优先从 description 台账标注「位置：Uxx」解析
    const finalClass = (fields.finalclass ?? '').toLowerCase();
    // storage（2026-12-03）：存储不是网络设备，槽位类型独立，前端才有正确标签。
    // stack_member：无 IP 的交换机堆叠/VSS 成员（名字以 -SW1/-SW2 结尾），
    // 它们靠"设备名占位"挂柜，若一律标 other，看板会显示成"其他"。
    const slotType: 'pdu' | 'ups' | 'network_device' | 'storage' | 'stack_member' | 'other' =
      res.table === 'dc_pdus' ? (finalClass.includes('ups') ? 'ups' : 'pdu')
      : res.table === 'network_devices' ? (finalClass.includes('storage') ? 'storage' : 'network_device')
      : (/-SW\d+$/i.test(String(fields.name ?? '')) ? 'stack_member' : 'other');
    if (fields.rack_id) {
      rackRecords.push({ itopRackId: String(fields.rack_id), name: String(fields.name ?? ''),
        finalclass: String(fields.finalclass ?? ''), status: fields.status,
        u: Number(fields.rack_u_start) || 0,
        uEnd: Number(fields.rack_u_end) || 0, nbU: Number(fields.nb_u) || 0 });
    }
    let slot;
    if (res.id) {
      slot = syncDeviceSlot(res.id, slotType, fields.rack_id, fields.description,
        fields.rack_u_start, fields.rack_u_end);
    } else {
      // 无 IP（名字占位）——**即使 iTop 侧没有机柜关联也要进来一次**（2026-12-03）：
      // syncDeviceSlot 的"rack 未关联 → 回收槽位"分支只有被调用才会执行。
      // 以前写成 `else if (fields.rack_id)`，于是对象被解除挂柜后，
      // 平台侧的历史槽位永远留在原 U 上（实测 4 条堆叠成员槽位清不掉）。
      // 无 IP 设备（Unity 存储、命名交换机、堆叠成员）无法进 network_devices，
      // 用设备名做占位挂柜。
      //
      // 2026-12-03 修：这里以前硬编码 'other'，所以上面的 slotType 算得再对
      // 也到不了槽位（实测 4 台堆叠成员一直显示"其他"）。堆叠/VSS 成员的名字
      // 带 -SW1/-SW2 后缀，按后缀判成 stack_member，看板才有正确标签。
      // shadow（2026-12-03 用户定则）：影子设备 = 静态设备的"无独立身份"版本，
      // 名字是 <主设备名>#2/#3。它照样占 U，但没有管理地址、不建任何关系、
      // 不参与监控对账 —— 堆叠/VSS 的第二台就靠它表达物理存在。
      // 兼容早期的 -SWn 命名（LGY-1-15 第一版用过，已回退）。
      const phName = String(fields.name ?? '');
      const phType: 'shadow' | 'other' = /(#\d+|-SW\d+)$/i.test(phName) ? 'shadow' : 'other';
      slot = syncDeviceSlot(phName, phType, fields.rack_id, fields.description,
        fields.rack_u_start, fields.rack_u_end);
    }
    return {
      platformId: res.id,
      action: res.action,
      table: res.table,
      message: [res.message, slot?.message].filter(Boolean).join('；') || undefined,
    };
  },
};

// ============================================================
// 启动/停止定时同步
// ============================================================

export function startSync(intervalMinutes?: number): void {
  if (timer) return;

  const intervalMs = (intervalMinutes ?? itopConfigService.getSyncIntervalMinutes()) * 60 * 1000;

  // 启动后 10 秒先跑一次
  initialTimer = setTimeout(() => {
    if (itopConfigService.isSyncEnabled()) {
      syncAll().catch((err) => logger.error('[CMDB-Sync] 初始同步失败:', err as Error));
    }
  }, 10_000);

  timer = setInterval(() => {
    if (itopConfigService.isSyncEnabled()) {
      syncAll().catch((err) => logger.error('[CMDB-Sync] 定时同步失败:', err as Error));
    }
  }, intervalMs);

  logger.info(
    `🔄 [CMDB-Sync] 定时同步已启动，间隔 ${intervalMinutes ?? itopConfigService.getSyncIntervalMinutes()} 分钟`,
  );
}

export function stopSync(): void {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
    logger.info('⏹️ [CMDB-Sync] 定时同步已停止');
  }
}

export function isSyncing(): boolean {
  return syncInProgress;
}

// 机柜缓存刷新函数定义在下方（先声明后使用由 function 提升保证），
// 注意必须挂到导出对象上 —— 只 export function 的话 serviceRegistry 调不到
// （2026-12-04 实测启动即崩：startRackCacheRefresh is not a function）。
export const itopSyncService = {
  syncAll,
  startSync,
  stopSync,
  isSyncing,
  refreshRackCache,
  startRackCacheRefresh,
  stopRackCacheRefresh,
};

export default itopSyncService;


// ============================================================
// 机柜缓存轻量刷新（2026-12-04）
// ============================================================
// 看板只读 dc_rack_slots（缓存），iTop 的压力由这里控制：
// 每分钟**只发 1 次** OQL（不拉 Server/Location/Rack，不做 upsert），
// 把结果按机柜 diff 进缓存。用户点开看板多少次都不会多压 iTop 一分。
export async function refreshRackCache(): Promise<{ ok: boolean; racks?: number; error?: string }> {
  if (!itopClient.isConfigured()) return { ok: false, error: 'iTop 未配置' };
  const res = await itopClient.getObjects<Record<string, unknown>>(
    'DatacenterDevice',
    'SELECT DatacenterDevice WHERE rack_id > 0',
    'name,finalclass,status,rack_id,rack_u_start,rack_u_end,nb_u',
  );
  if (!res.success || !res.data) return { ok: false, error: res.error ?? '拉取失败' };
  const records: RackDeviceRecord[] = [];
  for (const o of Object.values(res.data.objects)) {
    const f = o.fields || {};
    const rackId = Number(f.rack_id) || 0;
    if (!rackId) continue;
    records.push({
      itopRackId: String(rackId),
      name: String(f.name ?? ''),
      finalclass: String(f.finalclass ?? ''),
      status: String(f.status ?? ''),
      u: Number(f.rack_u_start) || 0,
      uEnd: Number(f.rack_u_end) || 0,
      nbU: Number(f.nb_u) || 0,
    });
  }
  const rep = reconcileRacks(records);
  logger.info(`📐 [Rack-Cache] 刷新：${rep.racks} 柜 新增=${rep.placed} 移动=${rep.moved} `
    + `删除=${rep.deleted} 未定位=${rep.unplaced} 跳过=${rep.skipped}`);
  return { ok: true, racks: rep.racks };
}

export function startRackCacheRefresh(seconds = 60): void {
  if (rackTimer) return;
  rackTimer = setInterval(() => {
    refreshRackCache().catch((e) => logger.warn(`[Rack-Cache] 刷新失败：${e instanceof Error ? e.message : e}`));
  }, seconds * 1000);
  logger.info(`📐 [Rack-Cache] 机柜缓存刷新已启动，间隔 ${seconds}s（每轮 1 次 OQL）`);
}

export function stopRackCacheRefresh(): void {
  if (rackTimer) { clearInterval(rackTimer); rackTimer = null; }
}
