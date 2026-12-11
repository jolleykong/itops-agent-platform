/**
 * CI 治理只读代理（2026-12-09）
 *
 * 前端不直连 cipipe（跨域/登录态/内网地址），统一由 aiops 后端代理：
 *   GET /api/v1/cipipe/classes
 *   GET /api/v1/cipipe/platform-stats?org=
 *   GET /api/v1/cipipe/cis?class=&q=&org=&lifecycle=&limit=&offset=
 *   GET /api/v1/cipipe/cis/:id
 *   GET /api/v1/cipipe/cis/:id/impact?depth=&direction=
 *   GET /api/v1/cipipe/lifecycle?org=&lifecycle=&q=&limit=&offset=
 *   GET /api/v1/cipipe/status
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { cipipeGet } from './services/cipipeClient';
import { listLifecycle } from './services/cipipeLifecycleService';
import { logger } from '../../utils/logger';
import { getErrorMessage } from '../../utils/errorHelpers';

const router = Router();

router.get('/status', async (_req, res) => {
  const r = await cipipeGet('/classes');
  res.status(r.ok ? 200 : 502).json({ success: r.ok, message: r.ok ? 'ok' : r.error });
});

router.get('/classes', async (_req, res) => {
  const r = await cipipeGet('/classes');
  if (!r.ok) logger.warn(`[cipipe] classes: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/platform-stats', async (req, res) => {
  const r = await cipipeGet('/platform-stats', { org: req.query.org });
  if (!r.ok) logger.warn(`[cipipe] platform-stats: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/cis', async (req, res) => {
  const r = await cipipeGet('/cis', {
    q: req.query.q,
    class: req.query.class,
    org: req.query.org,
    lifecycle: req.query.lifecycle,
    limit: req.query.limit,
    offset: req.query.offset,
  });
  if (!r.ok) logger.warn(`[cipipe] list: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/lifecycle', async (req: Request, res: Response) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;
    const offsetRaw = Number(req.query.offset);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
    const data = await listLifecycle({
      org: typeof req.query.org === 'string' ? req.query.org : undefined,
      lifecycle: typeof req.query.lifecycle === 'string' ? req.query.lifecycle : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      limit,
      offset,
    });
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('[cipipe] lifecycle list failed:', error);
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
});

router.get('/cis/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'id 不合法' });
  const r = await cipipeGet(`/cis/${id}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/cis/:id/impact', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'id 不合法' });
  const r = await cipipeGet(`/cis/${id}/impact`, {
    depth: req.query.depth ?? 2,
    direction: req.query.direction ?? 'both',
  });
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

export default router;
