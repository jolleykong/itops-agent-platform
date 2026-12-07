import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildResourceStats } from '../services/resourceStatsService';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';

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
    const data = await buildResourceStats(force, org);
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('Failed to build resource stats:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
