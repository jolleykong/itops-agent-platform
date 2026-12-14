import type { Request, Response } from 'express';
import { Router } from 'express';
import { buildHierarchy } from '../services/cmdbHierarchyService';
import { cachedReport } from '../services/reportCache';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';
import { userRepository } from '../../../repositories';

const router = Router();

/**
 * GET /hierarchy — CMDB 看板的三级导航数据（企业 → 机房 → 机柜）
 *   ?refresh=1  跳过 3 分钟缓存
 *
 * 只读接口：读 dc_orgs / dc_rooms（本地库）+ iTop Location / Rack（REST）。
 * 不写 iTop、不写 cipipe。
 *
 * 非平台管理员按 user_org 收窄返回的 orgs/rooms/racks；缓存里始终是全量，
 * 过滤只作用于本次响应，不写回缓存。
 */
router.get('/', async (req: Request & { user?: { id: string } }, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const r = await cachedReport('hierarchy',
      () => buildHierarchy(true),
      { force, ttlMs: 10 * 60 * 1000 });

    const uid = req.user?.id;
    if (!uid) return res.status(403).json({ success: false, message: '未认证' });
    const scope = userRepository.getScope(uid);
    if (scope.isPlatformAdmin) {
      return res.json({ success: true, data: r.data });
    }

    const allowed = new Set(scope.orgIds);
    const orgs = r.data.orgs.filter((o) => allowed.has(o.id));
    const orgIds = new Set(orgs.map((o) => o.id));
    const rooms = r.data.rooms.filter((room) => orgIds.has(room.orgId));
    const roomIds = new Set(rooms.map((room) => room.id));
    const racks = r.data.racks.filter((rack) => roomIds.has(rack.roomId));

    res.json({
      success: true,
      data: {
        ...r.data,
        orgs,
        rooms,
        racks,
        gaps: [
          ...r.data.gaps,
          allowed.size === 0
            ? '当前账号未绑定组织，层级导航为空'
            : '已按当前账号组织范围收窄',
        ],
      },
    });
  } catch (error: unknown) {
    logger.error('Failed to build CMDB hierarchy:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
