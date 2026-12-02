/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * Migration v066 — 允许 network_devices 共用同一个管理 IP
 *
 * ## 为什么必须去掉唯一约束
 *
 * 用户场景：**交换机堆叠**。硬件是两台，服务层只有一个管理地址。
 * 原表 `ip_address TEXT NOT NULL UNIQUE`（v001 chunk_5），同步逻辑遇到
 * 同 IP 就 "IP 已存在，关联到已有设备" 并直接返回对方的 id —— 结果：
 *
 * 1. 第二台永远进不了 network_devices；
 * 2. 更糟的是返回了**别人的 id**，机柜槽位会写到那台设备身上。
 *
 * 实测（2026-12-02）：iTop 里 `NET-10.0.20.1-CORE SWITCH`（U35，已由 cipipe
 * 静态声明恢复为 production），但 aiops 里 10.0.20.1 被旧记录
 * `NET-10.240.22.254-S-4500X-1-2` 占着 → U35 一直是空。
 *
 * ## 做法
 *
 * 去掉 UNIQUE，保留普通索引（按 IP 查仍然要快）。同 IP 允许多行，
 * 由名字区分；同步侧不再"关联到别人"，而是正常建行。
 *
 * ⚠️ SQLite 的 UNIQUE 是内联约束，不能 DROP INDEX；本地开发库会降级
 *    （同 IP 仍只允许一台），生产是 MariaDB，不受影响。
 */
const v066NetworkIpAllowShared: Migration = {
  id: '20250101000066',
  version: 66,
  name: 'network_devices_shared_ip',
  description: 'Allow multiple network_devices to share one management IP (switch stacks)',

  up: async (db: any) => {
    logger.info('🔄 Dropping UNIQUE(ip_address) on network_devices (switch stack support)...');
    let dropped = false;
    try {
      db.exec('ALTER TABLE network_devices DROP INDEX ip_address');
      dropped = true;
      logger.info('✅ UNIQUE(ip_address) dropped');
    } catch (e) {
      // SQLite：内联 UNIQUE 删不掉，只能降级；MySQL 若索引名不同也会走到这里
      logger.warn(
        `⚠️ 无法删除 ip_address 唯一索引（${e instanceof Error ? e.message : String(e)}）；` +
        '同 IP 的多台设备（堆叠）在该库上仍会被拒，生产 MariaDB 应无此问题'
      );
    }

    // 普通索引兜底（原来的 idx_network_devices_ip 还在，这里只保证存在）
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_network_devices_ip ON network_devices(ip_address)');
    } catch (e) {
      logger.warn(`创建 ip 普通索引失败：${e instanceof Error ? e.message : String(e)}`);
    }

    logger.info(dropped
      ? '✅ v066 完成：同 IP 可挂多台网络设备（堆叠/双机）'
      : '⚠️ v066 降级完成：仅去重逻辑调整，唯一约束仍在');
  },

  down: async (db: any) => {
    try {
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ip_address ON network_devices(ip_address)');
    } catch (e) {
      logger.warn(`回滚 v066 失败：${e instanceof Error ? e.message : String(e)}`);
    }
  },
};

export default v066NetworkIpAllowShared;
