/**
 * 数据源统一清单 / 解析（只读，2026-12-11）
 *
 * GET /api/v1/data-sources
 * GET /api/v1/data-sources/resolve?kind=&org=
 *
 * 不改各模块读取逻辑；写入仍在各模块配置页。
 */

import type { Request, Response } from 'express';
import { Router } from 'express';
import { userRepository } from '../../../repositories';
import {
  filterDataSourcesForUser,
  isDataSourceKind,
  listDataSources,
  resolveDataSource,
} from '../services/dataSourceRegistryService';
import { logger } from '../../../utils/logger';
import { getErrorMessage } from '../../../utils/errorHelpers';

const router = Router();

type ScopedRequest = Request & { user?: { id: string } };

router.get('/', (req: ScopedRequest, res: Response) => {
  try {
    const uid = req.user?.id;
    if (!uid) return res.status(403).json({ success: false, message: '未认证' });
    const entries = filterDataSourcesForUser(listDataSources(), uid);
    res.json({ success: true, data: { items: entries, total: entries.length } });
  } catch (error: unknown) {
    logger.error('Failed to list data sources:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

router.get('/resolve', (req: ScopedRequest, res: Response) => {
  try {
    const uid = req.user?.id;
    if (!uid) return res.status(403).json({ success: false, message: '未认证' });
    const kind = String(req.query.kind || '').trim();
    if (!isDataSourceKind(kind)) {
      return res.status(400).json({ success: false, message: 'kind 必须是 monitor/log/cmdb/llm' });
    }
    let org = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    if (org.toUpperCase() === 'ALL') org = '';

    const scope = userRepository.getScope(uid);
    if (!scope.isPlatformAdmin) {
      if (org && !scope.orgIds.includes(org)) {
        return res.status(403).json({ success: false, message: '无权访问该组织' });
      }
      if (!org && scope.orgIds.length === 1) {
        org = scope.orgIds[0];
      } else if (!org && scope.orgIds.length > 1) {
        return res.status(400).json({ success: false, message: '当前账号关联多个组织，请先选择组织' });
      }
    }

    const result = resolveDataSource(listDataSources(), kind, org || undefined);
    res.json({ success: true, data: result });
  } catch (error: unknown) {
    logger.error('Failed to resolve data source:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

export default router;
