/**
 * itopConfigService — CMDB 数据源配置（cipipe，2026-12-09）
 *
 * aiops 不再读 iTop：CMDB 唯一权威是 cipipe。配置键统一为 CIPIPE_*，
 * 旧 ITOP_* 只在读取时作为迁移期回退（v071 迁移已复制）。
 *
 * 非密配置 → settings 表（CIPIPE_API_BASE / CIPIPE_SYNC_*）
 * 密钥     → credentials 表（provider='cipipe'，AES-256-GCM 加密）
 */

import { settingsRepository } from '../../../repositories';
import { credentialService } from '../../auth/services/credentialService';
import { itopClient, getCipipeApiUrl } from './itopClient';
import type { ITopClientConfig } from './itopClient';

// ============================================================
// 类型定义
// ============================================================

export interface ITopConfigOutput {
  apiBase: string;
  authUser: string;
  syncEnabled: boolean;
  syncIntervalMinutes: number;
  timeoutMs: number;
  sslVerify: boolean; // 是否校验 SSL 证书
  tokenConfigured: boolean; // 是否已配置认证信息（不返回明文）
}

export interface ITopConfigInput {
  apiBase?: string;
  authUser?: string;
  authToken?: string; // 可选：不传则不修改
  syncEnabled?: boolean;
  syncIntervalMinutes?: number;
  timeoutMs?: number;
  sslVerify?: boolean;
}

export interface ITopTestResult {
  success: boolean;
  message: string;
  latencyMs?: number;
}

// ============================================================
// 配置管理
// ============================================================

export const itopConfigService = {
  /**
   * 获取当前 iTop 配置（token 掩码显示）
   */
  getConfig(): ITopConfigOutput {
    const apiBase = settingsRepository.getValue('CIPIPE_API_BASE')
      ?? settingsRepository.getValue('ITOP_API_BASE')
      ?? getCipipeApiUrl();
    const authUser = settingsRepository.getValue('CIPIPE_AUTH_USER')
      ?? settingsRepository.getValue('ITOP_AUTH_USER')
      ?? 'aiops';
    const syncEnabledStr = settingsRepository.getValue('CIPIPE_SYNC_ENABLED')
      ?? settingsRepository.getValue('ITOP_SYNC_ENABLED');
    const syncIntervalStr = settingsRepository.getValue('CIPIPE_SYNC_INTERVAL_MINUTES')
      ?? settingsRepository.getValue('ITOP_SYNC_INTERVAL_MINUTES');
    const timeoutStr = settingsRepository.getValue('CIPIPE_TIMEOUT_MS')
      ?? settingsRepository.getValue('ITOP_TIMEOUT_MS');
    const sslVerifyStr = settingsRepository.getValue('CIPIPE_SSL_VERIFY')
      ?? settingsRepository.getValue('ITOP_SSL_VERIFY');
    const token = credentialService.getCredential('cipipe')
      ?? credentialService.getCredential('itop');

    return {
      apiBase,
      authUser,
      syncEnabled: syncEnabledStr === 'true',
      syncIntervalMinutes: syncIntervalStr ? parseInt(syncIntervalStr, 10) : 30,
      timeoutMs: timeoutStr ? parseInt(timeoutStr, 10) : 60000,
      // 默认 false:企业内网 iTop 常用自签名/内部 CA,默认不校验更易接入
      sslVerify: sslVerifyStr !== null && sslVerifyStr === 'true',
      tokenConfigured: !!token,
    };
  },

  /**
   * 保存 iTop 配置
   */
  saveConfig(input: ITopConfigInput): ITopConfigOutput {
    const updates: Record<string, string> = {};

    if (input.apiBase !== undefined) {
      updates.CIPIPE_API_BASE = input.apiBase;
    }
    if (input.authUser !== undefined) {
      updates.CIPIPE_AUTH_USER = input.authUser;
    }
    if (input.syncEnabled !== undefined) {
      updates.CIPIPE_SYNC_ENABLED = input.syncEnabled ? 'true' : 'false';
    }
    if (input.syncIntervalMinutes !== undefined) {
      updates.CIPIPE_SYNC_INTERVAL_MINUTES = String(input.syncIntervalMinutes);
    }
    if (input.timeoutMs !== undefined) {
      updates.CIPIPE_TIMEOUT_MS = String(input.timeoutMs);
    }
    if (input.sslVerify !== undefined) {
      updates.CIPIPE_SSL_VERIFY = input.sslVerify ? 'true' : 'false';
    }

    if (Object.keys(updates).length > 0) {
      settingsRepository.upsertMany(updates);
    }

    // 认证信息单独存储（加密）
    if (input.authToken !== undefined && input.authToken !== '') {
      credentialService.setCredential('cipipe', input.authToken);
    }

    return this.getConfig();
  },

  /**
   * 测试 iTop API 连通性
   */
  async testConnection(overrideConfig?: {
    apiBase?: string;
    authUser?: string;
    authToken?: string;
    sslVerify?: boolean;
  }): Promise<ITopTestResult> {
    // 如果传入了覆盖配置，用覆盖值测试；否则用已存储配置
    if (overrideConfig?.apiBase && overrideConfig?.authToken) {
      const config: ITopClientConfig = {
        apiUrl: overrideConfig.apiBase,
        authUser: overrideConfig.authUser ?? 'admin',
        authPwd: overrideConfig.authToken,
        sslVerify: overrideConfig.sslVerify ?? false,
      };
      const start = Date.now();
      const result = await itopClient.testWithConfig(config);
      const latencyMs = Date.now() - start;

      return {
        success: result.success,
        message: result.success
          ? `连接成功，响应时间 ${latencyMs}ms`
          : result.error ?? '连接失败',
        latencyMs,
      };
    }

    // 用已存储的配置测试
    const apiUrl = getCipipeApiUrl();
    const authPwd = credentialService.getCredential('cipipe')
      ?? credentialService.getCredential('itop');
    if (!apiUrl || !authPwd) {
      return {
        success: false,
        message: 'cipipe 未配置：请先设置 API 地址和认证信息',
      };
    }

    const start = Date.now();
    const timeoutStr = settingsRepository.getValue('CIPIPE_TIMEOUT_MS')
      ?? settingsRepository.getValue('ITOP_TIMEOUT_MS');
    const timeoutMs = timeoutStr ? parseInt(timeoutStr, 10) : 60000;
    const sslVerify = (settingsRepository.getValue('CIPIPE_SSL_VERIFY')
      ?? settingsRepository.getValue('ITOP_SSL_VERIFY')) === 'true';
    const result = await itopClient.testWithConfig({
      apiUrl,
      authUser: settingsRepository.getValue('CIPIPE_AUTH_USER')
        ?? settingsRepository.getValue('ITOP_AUTH_USER')
        ?? 'aiops',
      authPwd,
      timeoutMs,
      sslVerify,
    });
    const latencyMs = Date.now() - start;

    return {
      success: result.success,
      message: result.success
        ? `连接成功，响应时间 ${latencyMs}ms`
        : result.error ?? '连接失败',
      latencyMs,
    };
  },

  /**
   * 同步是否已启用
   */
  isSyncEnabled(): boolean {
    return (settingsRepository.getValue('CIPIPE_SYNC_ENABLED')
      ?? settingsRepository.getValue('ITOP_SYNC_ENABLED')) === 'true';
  },

  /**
   * 获取同步间隔（分钟）
   */
  getSyncIntervalMinutes(): number {
    const str = settingsRepository.getValue('CIPIPE_SYNC_INTERVAL_MINUTES')
      ?? settingsRepository.getValue('ITOP_SYNC_INTERVAL_MINUTES');
    return str ? parseInt(str, 10) : 30;
  },
};

export default itopConfigService;
