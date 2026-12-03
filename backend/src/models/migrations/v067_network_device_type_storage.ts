/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { isMysql } from '../database/driverInfo';
import { logger } from '../../utils/logger';

/**
 * Migration v067 — network_devices.device_type 白名单补 'storage'
 *
 * ## 问题（2026-12-03 实测）
 *
 * kkv-3.2.23 起，`upsertDatacenterDevice` 对 finalclass 含 storage 的对象
 * 写入 `device_type='storage'`（存储不是网络设备，槽位/看板要有独立标签）。
 * 但 v009 建表时把该列写成窄枚举：
 *
 *   CHECK (device_type IN ('switch','router','firewall','loadbalancer','wlc','ap','gateway','unknown'))
 *
 * 于是每轮 CMDB-Sync 都有 12 条 DatacenterDevice 报
 * `CONSTRAINT \`network_devices.device_type\` failed`（iTop id 1262/1277/1337/
 * 1338/1339/3606/3607/3608/3609/3610/4178/4221，全部是 StorageSystem），
 * 而且异常把该对象的**槽位同步一起中断**——存储设备的名字与 U 位从此不再刷新。
 *
 * ## 做法
 *
 * v009 的 CHECK 是**列级内联约束**（MariaDB 里名字恰好也叫 `device_type`）。
 * 实测 `ALTER TABLE ... DROP CONSTRAINT device_type` 对它**无效**——约束仍留在
 * 列定义里（`device_type longtext ... CHECK (...)`），写入照样被拒。
 * 所以必须先 `MODIFY COLUMN device_type LONGTEXT DEFAULT 'unknown'` 把列级
 * CHECK 抹掉，再补一条含 'storage' 的表级约束。
 *
 * SQLite 的 CHECK 同样无法 ALTER，这里降级跳过；
 * 写入侧已加"枚举不合法 → 回落 'unknown'"的兜底，开发库不会因此中断同步。
 */
const DEVICE_TYPES = [
  'switch',
  'router',
  'firewall',
  'loadbalancer',
  'wlc',
  'ap',
  'gateway',
  'storage',
  'unknown',
];

const v067NetworkDeviceTypeStorage: Migration = {
  id: '20250101000067',
  version: 67,
  name: 'network_device_type_storage',
  description: "Allow device_type='storage' in network_devices (StorageSystem rows)",

  up: async (db: any) => {
    if (!isMysql()) {
      logger.warn("v067 network_devices.device_type 白名单：SQLite 无法 ALTER CHECK，跳过（写入侧回落 'unknown'）");
      return;
    }

    const checks = db
      .prepare(
        `SELECT CONSTRAINT_NAME AS name, CHECK_CLAUSE AS clause
           FROM information_schema.CHECK_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'network_devices'`,
      )
      .all() as Array<{ name: string; clause: string }>;

    const typeChecks = checks.filter((c) => String(c.clause || '').toLowerCase().includes('device_type'));
    if (typeChecks.length && typeChecks.every((c) => String(c.clause).includes("'storage'"))) {
      logger.info("✓ v067 已是宽枚举（含 'storage'），跳过");
      return;
    }

    for (const c of typeChecks) {
      try {
        db.exec(`ALTER TABLE network_devices DROP CONSTRAINT \`${c.name}\``);
        logger.info(`  → 已删除旧约束 ${c.name}`);
      } catch (e) {
        logger.warn(`删除约束 ${c.name} 失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 关键：抹掉**列级**内联 CHECK（DROP CONSTRAINT 对它无效，实测 2026-12-03）
    try {
      db.exec("ALTER TABLE network_devices MODIFY COLUMN device_type LONGTEXT DEFAULT 'unknown'");
    } catch (e) {
      logger.warn(`重建 device_type 列定义失败：${e instanceof Error ? e.message : String(e)}`);
    }

    const list = DEVICE_TYPES.map((t) => `'${t}'`).join(',');
    try {
      db.exec(
        `ALTER TABLE network_devices ADD CONSTRAINT chk_network_devices_device_type `
        + `CHECK (device_type IN (${list}))`,
      );
      logger.info("✅ v067 完成：network_devices.device_type 允许 'storage'");
    } catch (e) {
      logger.warn(`添加宽枚举约束失败：${e instanceof Error ? e.message : String(e)}`);
    }

    // 复核：任何残留的窄枚举都会让 StorageSystem 继续失败，必须明确报出来
    const after = db
      .prepare(
        `SELECT CONSTRAINT_NAME AS name, CHECK_CLAUSE AS clause
           FROM information_schema.CHECK_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'network_devices'`,
      )
      .all() as Array<{ name: string; clause: string }>;
    const narrow = after.filter(
      (c) => String(c.clause || '').toLowerCase().includes('device_type') && !String(c.clause).includes("'storage'"),
    );
    if (narrow.length) {
      logger.warn(`⚠️ 仍有窄枚举约束残留：${narrow.map((c) => c.name).join(', ')}（storage 设备将回落 unknown）`);
    }
  },

  down: async (db: any) => {
    if (!isMysql()) return;
    try {
      db.exec('ALTER TABLE network_devices DROP CONSTRAINT chk_network_devices_device_type');
      db.exec(
        "ALTER TABLE network_devices ADD CONSTRAINT device_type CHECK (device_type IN "
        + "('switch','router','firewall','loadbalancer','wlc','ap','gateway','unknown'))",
      );
      logger.info('v067 回滚完成（storage 行需先人工处理，否则回滚会失败）');
    } catch (e) {
      logger.warn(`回滚 v067 失败：${e instanceof Error ? e.message : String(e)}`);
    }
  },
};

export default v067NetworkDeviceTypeStorage;
