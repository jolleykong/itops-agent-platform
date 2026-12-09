import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildRelationGraph, buildRelationSummary } from '../services/ciRelationGraphService';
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
          const data = summary
            ? await buildRelationSummary(includeDup, force, forced)
            : await buildRelationGraph(includeDup, force, forced);
          return res.json({ success: true, data });
        }
      }
    }
    if (req.query.summary === '1' || req.query.summary === 'true') {
      const data = await buildRelationSummary(includeDup, force, org);
      res.json({ success: true, data });
      return;
    }
    const data = await buildRelationGraph(includeDup, force, org);
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('Failed to build CI relation graph:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
