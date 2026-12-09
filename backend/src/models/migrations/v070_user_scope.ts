/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Migration } from './migrationFramework';
import { logger } from '../../utils/logger';

/**
 * v070 — 用户多租户作用域（2026-12-09）
 *
 * users.is_platform_admin：平台管理员（看 ALL、编辑平台菜单）
 * user_org：用户 → 组织（租户）角色
 * user_tenant：用户 → 租户角色（预留给 tenant 独立实体）
 *
 * 迁移当天保持零感知：现有 role=admin 全部置为平台管理员；
 * 其他用户默认无 org/tenant 绑定，菜单仍按 business 域可见。
 */
const v070UserScope: Migration = {
  id: '20250101000070',
  version: 70,
  name: 'user_scope',
  description: 'Add platform admin flag and org/tenant membership tables',

  up: async (db: any) => {
    logger.info('🔄 user scope: is_platform_admin + user_org/user_tenant ...');
    try { db.exec('ALTER TABLE users ADD COLUMN is_platform_admin INTEGER DEFAULT 0'); } catch { /* exists */ }
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_org (
        user_id TEXT NOT NULL,
        org_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'observer',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, org_id)
      );
      CREATE TABLE IF NOT EXISTS user_tenant (
        user_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'observer',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, tenant_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_org_org ON user_org(org_id);
      CREATE INDEX IF NOT EXISTS idx_user_tenant_tenant ON user_tenant(tenant_id);
    `);
    try { db.exec("UPDATE users SET is_platform_admin=1 WHERE role='admin'"); } catch { /* ignore */ }
    logger.info('✅ user scope ready');
  },

  down: async (db: any) => {
    try { db.exec('DROP TABLE IF EXISTS user_tenant'); } catch { /* ignore */ }
    try { db.exec('DROP TABLE IF EXISTS user_org'); } catch { /* ignore */ }
    try { db.exec('ALTER TABLE users DROP COLUMN is_platform_admin'); } catch { /* ignore */ }
  },
};

export default v070UserScope;
