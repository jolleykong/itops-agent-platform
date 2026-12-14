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
 *
 * 租户边界（2026-12-15）：org 过滤在 aiops 侧先做，再传给 cipipe。
 * 非平台管理员不能借 org 参数跨组织，也不能在未选组织时回退成 ALL。
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { cipipeGet } from './services/cipipeClient';
import { listLifecycle } from './services/cipipeLifecycleService';
import { userRepository } from '../../repositories';
import { logger } from '../../utils/logger';
import { getErrorMessage } from '../../utils/errorHelpers';

const router = Router();

type ScopedRequest = Request & { user?: { id: string } };

type OrgScope =
  | { ok: true; org?: string; orgIds: string[]; isPlatformAdmin: boolean }
  | { ok: false; status: number; message: string };

function queryOrg(req: Request): string {
  return typeof req.query.org === 'string' ? req.query.org.trim() : '';
}

function resolveOrgScope(req: ScopedRequest, requestedOrg: string, allowMultiOrg = false): OrgScope {
  const uid = req.user?.id;
  if (!uid) return { ok: false, status: 403, message: '未认证' };
  const scope = userRepository.getScope(uid);
  if (scope.isPlatformAdmin) {
    return { ok: true, org: requestedOrg || undefined, orgIds: scope.orgIds, isPlatformAdmin: true };
  }
  if (scope.orgIds.length === 0) {
    return { ok: false, status: 403, message: '当前账号未绑定组织' };
  }
  if (requestedOrg && !scope.orgIds.includes(requestedOrg)) {
    return { ok: false, status: 403, message: '无权访问该组织' };
  }
  if (requestedOrg) return { ok: true, org: requestedOrg, orgIds: scope.orgIds, isPlatformAdmin: false };
  if (scope.orgIds.length === 1) {
    return { ok: true, org: scope.orgIds[0], orgIds: scope.orgIds, isPlatformAdmin: false };
  }
  // 详情类接口没有 org 参数：允许多组织用户在“自己的 org 集合”内按对象归属校验。
  if (allowMultiOrg) return { ok: true, orgIds: scope.orgIds, isPlatformAdmin: false };
  return { ok: false, status: 403, message: '当前账号关联多个组织，请先选择组织' };
}

/** 非平台管理员只能看本组织对象；缺 org 的对象不向租户展示。 */
function canAccessOrg(scope: OrgScope, orgId: string | undefined): boolean {
  if (!scope.ok) return false;
  if (scope.isPlatformAdmin) return true;
  return typeof orgId === 'string' && orgId !== '' && scope.orgIds.includes(orgId);
}

function scopeError(res: Response, scope: OrgScope): scope is { ok: true; org?: string; orgIds: string[]; isPlatformAdmin: boolean } {
  if (!scope.ok) {
    res.status(scope.status).json({ success: false, message: scope.message });
    return false;
  }
  return true;
}

router.get('/status', async (_req, res) => {
  const r = await cipipeGet('/classes');
  res.status(r.ok ? 200 : 502).json({ success: r.ok, message: r.ok ? 'ok' : r.error });
});

router.get('/classes', async (_req, res) => {
  const r = await cipipeGet('/classes');
  if (!r.ok) logger.warn(`[cipipe] classes: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/platform-stats', async (req: ScopedRequest, res) => {
  const scope = resolveOrgScope(req, queryOrg(req));
  if (!scopeError(res, scope)) return;
  const r = await cipipeGet('/platform-stats', { org: scope.org });
  if (!r.ok) logger.warn(`[cipipe] platform-stats: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/cis', async (req: ScopedRequest, res) => {
  const scope = resolveOrgScope(req, queryOrg(req));
  if (!scopeError(res, scope)) return;
  const r = await cipipeGet('/cis', {
    q: req.query.q,
    class: req.query.class,
    org: scope.org,
    lifecycle: req.query.lifecycle,
    limit: req.query.limit,
    offset: req.query.offset,
  });
  if (!r.ok) logger.warn(`[cipipe] list: ${r.error}`);
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/lifecycle', async (req: ScopedRequest, res: Response) => {
  try {
    const scope = resolveOrgScope(req, queryOrg(req));
    if (!scopeError(res, scope)) return;
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;
    const offsetRaw = Number(req.query.offset);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
    const data = await listLifecycle({
      org: scope.org,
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

router.get('/cis/:id', async (req: ScopedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'id 不合法' });
  const scope = resolveOrgScope(req, '', true);
  if (!scopeError(res, scope)) return;
  const r = await cipipeGet<{ ok: boolean; ci?: { org_id?: string } }>(`/cis/${id}`);
  if (r.ok && !canAccessOrg(scope, r.data?.ci?.org_id)) {
    return res.status(403).json({ success: false, message: '无权访问该 CI' });
  }
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

router.get('/cis/:id/impact', async (req: ScopedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'id 不合法' });
  const scope = resolveOrgScope(req, '', true);
  if (!scopeError(res, scope)) return;
  const detail = await cipipeGet<{ ok: boolean; ci?: { org_id?: string } }>(`/cis/${id}`);
  if (!detail.ok) {
    return res.status(502).json({ success: false, message: detail.error || 'cipipe 查询失败' });
  }
  if (!canAccessOrg(scope, detail.data?.ci?.org_id)) {
    return res.status(403).json({ success: false, message: '无权访问该 CI' });
  }
  const r = await cipipeGet(`/cis/${id}/impact`, {
    depth: req.query.depth ?? 2,
    direction: req.query.direction ?? 'both',
  });
  res.status(r.ok ? 200 : 502).json({ success: r.ok, data: r.data, message: r.error });
});

export default router;
