/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * Migration v065 — 企业（dc_orgs）+ 机房归属
 *
 * ## 为什么要企业这一级
 *
 * CMDB 看板原本没有层级：开图时按「子节点数 2..10」自动挑一个 CI 当中心，
 * 实测挑中了机柜 LGY-2-15 —— 于是「第一级」变成了机柜，用户没法按
 * 企业 → 机房 → 机柜 往下看。
 *
 * ## 为什么新建表而不是用 iTop organization
 *
 * iTop 的 organization 现有 8 条几乎都是演示数据
 * （My Company/Department、Customer、Demo、HR Department、Sales Department…），
 * 不是真实企业。而用户后续要做多租户，需要企业级独立可扩展
 * （租户隔离、配额、账单都挂这一级），塞进 iTop 的演示组织里会被绑死。
 *
 * ## 表结构
 *
 * dc_orgs 只做「层级根 + 多租户锚点」，不复制 iTop 的业务属性。
 * dc_rooms.org_id 指向企业，机房本体的数据仍在 dc_rooms（与数据中心管理模块共用）。
 *
 * ⚠️ 主键用 VARCHAR 不用 TEXT：MySQL 下 TEXT 不能做 PRIMARY KEY
 *    （ERROR 1170 BLOB/TEXT column used in key specification without a key length），
 *    这个坑在 cipipe 的 portvlan 表上踩过一次。
 */
const v065DcOrgs: Migration = {
  id: '20250101000065',
  version: 65,
  name: 'dc_orgs',
  description: 'Add dc_orgs (enterprise level) and dc_rooms.org_id for CMDB hierarchy',

  up: async (db: any) => {
    logger.info('🔄 Creating dc_orgs and linking dc_rooms.org_id...');

    db.exec(`
      CREATE TABLE IF NOT EXISTS dc_orgs (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        code VARCHAR(64) DEFAULT '',
        description TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at VARCHAR(32),
        updated_at VARCHAR(32)
      );
    `);

    // dc_rooms.org_id：机房归属企业。用 ADD COLUMN 而非重建表，
    // 避免动到 dc_racks 的外键（v058/v063 已经为 DC 外键踩过坑）。
    const cols = db.prepare("PRAGMA table_info('dc_rooms')").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('org_id')) {
      db.exec(`ALTER TABLE dc_rooms ADD COLUMN org_id VARCHAR(64);`);
      logger.info('  dc_rooms.org_id added');
    }

    // 建一条默认企业，并把现有 3 个机房都挂到它下面。
    //
    // 名字先用「默认企业」占位 —— 真实公司名需要业务确认，
    // 猜一个写死反而会在多租户时变成脏数据。code 用 DEFAULT 便于程序判断。
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const existing = db.prepare('SELECT COUNT(*) AS c FROM dc_orgs').get() as { c: number };
    if (existing.c === 0) {
      db.prepare(
        `INSERT INTO dc_orgs (id, name, code, description, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'org-default',
        '默认企业',
        'DEFAULT',
        '建库时自动创建的企业级根节点。多租户落地后按租户拆分为多条。',
        0,
        now,
        now,
      );
      logger.info('  dc_orgs: 默认企业 created');
    }

    // 存量机房回填企业（只填空值，不覆盖已有归属）
    const backfilled = db
      .prepare(`UPDATE dc_rooms SET org_id = 'org-default' WHERE org_id IS NULL OR org_id = ''`)
      .run() as { changes?: number };
    logger.info(`✅ dc_orgs ready, ${backfilled?.changes ?? 0} room(s) linked`);
  },

  down: async (db: any) => {
    // 只回滚新增结构。dc_rooms.org_id 的 DROP COLUMN 在旧 SQLite 上不支持，
    // 且丢列会丢失归属信息，故只清理表。
    try {
      db.exec('DROP TABLE IF EXISTS dc_orgs;');
    } catch (err) {
      logger.warn('v065 down: DROP TABLE 失败，跳过', err);
    }
  },
};

export default v065DcOrgs;
