/**
 * AI 工作台只读接口（2026-12-11）
 *
 * GET /api/v1/ai/workbench/actions?limit=&q=
 * GET /api/v1/ai/workbench/timeline?limit=&source=&q=
 * GET /api/v1/ai/workbench/summary?org=
 *
 * routes 只做参数校验与转发，聚合逻辑在 services/workbenchService.ts。
 */

import type { Request, Response } from 'express';
import { Router } from 'express';
import {
  getSummary,
  listActions,
  listTimeline,
  WorkbenchForbiddenError,
} from '../services/workbenchService';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';

const router = Router();

router.get('/actions', (req: Request, res: Response) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, limitRaw)) : 100;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : undefined;
    res.json({ success: true, data: listActions(limit, q) });
  } catch (error: unknown) {
    logger.error('Failed to list AI workbench actions:', error);
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
});

router.get('/timeline', (req: Request, res: Response) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 100;
    const source = typeof req.query.source === 'string' ? req.query.source.slice(0, 40) : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : undefined;
    res.json({ success: true, data: listTimeline({ limit, source, q }) });
  } catch (error: unknown) {
    logger.error('Failed to list AI workbench timeline:', error);
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
});

router.get('/summary', async (req: Request, res: Response) => {
  try {
    const user = (req as Request & { user?: { id: string } }).user;
    const org = typeof req.query.org === 'string' ? req.query.org : undefined;
    const data = await getSummary(user?.id, org);
    res.json({ success: true, data });
  } catch (error: unknown) {
    if (error instanceof WorkbenchForbiddenError) {
      return res.status(403).json({ success: false, error: error.message });
    }
    logger.error('Failed to build AI workbench summary:', error);
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
});

export default router;
