import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildTenants } from '../services/tenantService';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';
import { userRepository } from '../../../repositories';

const router = Router();

/**
 * GET /tenants — 资源工作台的租户（iTop Organization）选项
 *   ?refresh=1 跳过 5 分钟缓存
 *
 * 只读接口：不写 iTop，不写本地库。
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await buildTenants(force);
    const uid = (req as Request & { user?: { id: string } }).user?.id;
    if (uid) {
      const scope = userRepository.getScope(uid);
      if (!scope.isPlatformAdmin && scope.orgIds.length > 0) {
        const allowed = new Set(scope.orgIds);
        payload.tenants = payload.tenants.filter((t) => allowed.has(t.id));
      }
    }
    res.json({ success: true, data: payload });
  } catch (error: unknown) {
    logger.error('Failed to build tenants:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
