import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildRelationGraph, buildRelationSummary } from '../services/ciRelationGraphService';
import { cachedReport } from '../services/reportCache';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';
import { userRepository } from '../../../repositories';

const router = Router();

/**
 * GET /ci-relations — CMDB 全量 CI 关系图（一次构建）
 *   ?summary=1   只返回统计与孤立样例（看板首屏，响应小）
 *   ?dup=1       包含 __DUP_* 同步残渣（默认剔除）
 *   ?org=<id>    单租户视图（iTop Organization）；缺省=全体
 *   ?refresh=1   跳过 5 分钟缓存强制重建（前端「重新构建」按钮）
 * 只读接口：不写 iTop、不写 cipipe。
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const includeDup = req.query.dup === '1' || req.query.dup === 'true';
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
          const summary = req.query.summary === '1' || req.query.summary === 'true';
          const key = `rel:${summary ? 'summary' : 'graph'}:${includeDup ? 1 : 0}:${forced}`;
          const cacheOpts = { force, ttlMs: 10 * 60 * 1000 };
          // 分开调用，避免 summary/graph 两种返回类型合并成 union。
          const r = summary
            ? await cachedReport(key, () => buildRelationSummary(includeDup, true, forced), cacheOpts)
            : await cachedReport(key, () => buildRelationGraph(includeDup, true, forced), cacheOpts);
          return res.json({ success: true, data: r.data });
        }
        if (!org && scope.orgIds.length > 1) {
          // 多组织用户未选组织时不能回退到 ALL（会跨租户）。
          return res.status(403).json({ success: false, message: '当前账号关联多个组织，请先选择组织' });
        }
      }
    }
    if (req.query.summary === '1' || req.query.summary === 'true') {
      const key = `rel:summary:${includeDup ? 1 : 0}:${org || 'all'}`;
      const r = await cachedReport(key,
        () => buildRelationSummary(includeDup, true, org),
        { force, ttlMs: 10 * 60 * 1000 });
      res.json({ success: true, data: r.data });
      return;
    }
    const key = `rel:graph:${includeDup ? 1 : 0}:${org || 'all'}`;
    const r = await cachedReport(key,
      () => buildRelationGraph(includeDup, true, org),
      { force, ttlMs: 10 * 60 * 1000 });
    res.json({ success: true, data: r.data });
  } catch (error: unknown) {
    logger.error('Failed to build CI relation graph:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
