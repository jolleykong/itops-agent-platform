import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildHierarchy } from '../services/cmdbHierarchyService';
import { cachedReport } from '../services/reportCache';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';

const router = Router();

/**
 * GET /hierarchy — CMDB 看板的三级导航数据（企业 → 机房 → 机柜）
 *   ?refresh=1  跳过 3 分钟缓存
 *
 * 只读接口：读 dc_orgs / dc_rooms（本地库）+ iTop Location / Rack（REST）。
 * 不写 iTop、不写 cipipe。
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const r = await cachedReport('hierarchy',
      () => buildHierarchy(true),
      { force, ttlMs: 10 * 60 * 1000 });
    res.json({ success: true, data: r.data });
  } catch (error: unknown) {
    logger.error('Failed to build CMDB hierarchy:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
