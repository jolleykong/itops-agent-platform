import type { Request, Response } from 'express';
import { Router } from 'express';
import { capabilityRegistry } from '../../../core/capabilities/registry';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';

const router = Router();

/**
 * 能力注册表只读列表（需要登录）。
 * 不返回 handler / handlerRef，避免暴露内部实现。
 *
 * GET /api/v1/capabilities?q=&module=&limit=&offset=
 */
router.get('/capabilities', (req: Request, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const module = typeof req.query.module === 'string' ? req.query.module : undefined;
    const limit = parseInt(req.query.limit as string, 10) || 200;
    const offset = parseInt(req.query.offset as string, 10) || 0;
    const { items, total } = capabilityRegistry.listSummaries({ q, module, limit, offset });
    res.json({ success: true, data: { items, total } });
  } catch (err: unknown) {
    logger.error('Failed to list capabilities:', err);
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
});

export default router;
