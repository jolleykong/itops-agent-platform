import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildResourceStats } from '../services/resourceStatsService';
import { cachedReport } from '../services/reportCache';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';
import { userRepository } from '../../../repositories';

const router = Router();

/**
 * GET /resource-stats — 资源工作台统计（只读聚合）
 *   ?refresh=1  跳过 5 分钟缓存强制重算
 *   ?org=<id>   单租户视图（iTop Organization）；缺省=全体管理视角
 *
 * 数据源：iTop REST（CMDB 权威）+ Zabbix（内核/在线状态，可选）。
 * 不写 iTop、不写 Zabbix、不写本地库。
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const org = typeof req.query.org === 'string' ? req.query.org : undefined;
    const uid = (req as Request & { user?: { id: string } }).user?.id;
    if (uid) {
      const scope = userRepository.getScope(uid);
      if (!scope.isPlatformAdmin && scope.orgIds.length > 0) {
        if (org && !scope.orgIds.includes(org)) {
          return res.status(403).json({ success: false, message: '无权访问该组织' });
        }
        if (!org && scope.orgIds.length === 1) {
          // 单租户用户没有 ALL 视角：强制收窄到本组织
          const forced = scope.orgIds[0];
          const r = await cachedReport(`rs:${forced}`,
            () => buildResourceStats(true, forced),
            { force, ttlMs: 10 * 60 * 1000 });
          return res.json({ success: true, data: r.data });
        }
        if (!org && scope.orgIds.length > 1) {
          // 多组织用户未选组织时不能回退到 ALL（会跨租户）。
          return res.status(403).json({ success: false, message: '当前账号关联多个组织，请先选择组织' });
        }
      }
    }
    const r = await cachedReport(`rs:${org || 'all'}`,
      () => buildResourceStats(true, org),
      { force, ttlMs: 10 * 60 * 1000 });
    res.json({ success: true, data: r.data });
  } catch (error: unknown) {
    logger.error('Failed to build resource stats:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
