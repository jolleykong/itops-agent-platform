import type { Request, Response } from 'express';
import { Router } from 'express';
import { reportService } from '../services/reportService';
import { requireRole } from '../../../middleware/auth';
import { getErrorMessage } from '../../../utils/errorHelpers';
import { logger } from '../../../utils/logger';
import { dashboardCrudService } from '../services/dashboardCrudService';
import { buildHostCoverage } from '../services/hostCoverageService';
import { getBilling, getBillingFacts } from '../services/billingService';
import { userRepository } from '../../../repositories';

const router = Router();

router.get('/templates', (_req: Request, res: Response) => {
  try {
    const templates = reportService.getTemplates();
    res.json({ success: true, data: templates });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.get('/templates/:id', (req: Request, res: Response) => {
  try {
    const template = reportService.getTemplate(req.params.id);
    if (!template) {
      return res.status(404).json({ success: false, error: '模板不存在' });
    }
    res.json({ success: true, data: template });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.post('/templates', (req: Request, res: Response) => {
  try {
    const { name, description, type, content, variables } = req.body;
    const template = reportService.createTemplate({
      name,
      description,
      type,
      content,
      variables,
      is_preset: false
    });
    res.status(201).json({ success: true, data: template });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.put('/templates/:id', requireRole('admin', 'operator'), (req: Request, res: Response) => {
  try {
    const { name, description, content, variables } = req.body;
    const template = reportService.updateTemplate(req.params.id, {
      name,
      description,
      content,
      variables
    });
    if (!template) {
      return res.status(404).json({ success: false, error: '模板不存在' });
    }
    res.json({ success: true, data: template });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.delete('/templates/:id', requireRole('admin', 'operator'), (req: Request, res: Response) => {
  try {
    const deleted = reportService.deleteTemplate(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: '模板不存在或为预设模板不可删除' });
    }
    res.json({ success: true, message: '模板已删除' });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.get('/', (req: Request, res: Response) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 20;
    const reports = reportService.getReports(limit);
    res.json({ success: true, data: reports });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.get('/analytics', (_req: Request, res: Response) => {
  try {
    const data = dashboardCrudService.getReportAnalytics();

    res.json({
      success: true,
      data: {
        alertTrends: data.alertTrends,
        analysisStats: data.analysisStats,
        remediationStats: data.remediationStats,
        topDiagnoses: data.topDiagnoses
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: (error as Error).message });
  }
});

// ── Zabbix 主机 ↔ CI 覆盖率（只读观察口径，2026-12-11） ──
router.get('/host-coverage', async (req: Request, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    let org = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    if (!org || org.toUpperCase() === 'ALL') org = '';
    const uid = (req as Request & { user?: { id: string } }).user?.id;
    if (uid) {
      const scope = userRepository.getScope(uid);
      if (!scope.isPlatformAdmin && scope.orgIds.length > 0) {
        if (org && !scope.orgIds.includes(org)) {
          return res.status(403).json({ success: false, message: '无权访问该组织' });
        }
        if (!org && scope.orgIds.length === 1) {
          org = scope.orgIds[0];
        } else if (!org && scope.orgIds.length > 1) {
          return res.status(403).json({ success: false, message: '当前账号关联多个组织，请先选择组织' });
        }
      }
    }
    const data = await buildHostCoverage(org || undefined, { force });
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('Failed to build host coverage:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

// ── 管理驾驶舱 · 云账单（只读，2026-12-11） ──

type BillingScopeResult =
  | { ok: true; org?: string }
  | { ok: false; status: number; message: string };

/**
 * 账单比资产敏感：非平台管理员只能看自己 org，绝不向 cipipe 请求 ALL。
 * 平台管理员可 ALL，是否放行由 cipipe 侧 billing_all_scope 决定。
 */
function resolveBillingScope(
  req: Request & { user?: { id: string } },
  requestedOrg: string,
): BillingScopeResult {
  const uid = req.user?.id;
  if (!uid) return { ok: false, status: 403, message: '未认证，不能查看账单' };
  const scope = userRepository.getScope(uid);
  if (scope.isPlatformAdmin) {
    return { ok: true, org: requestedOrg || undefined };
  }
  if (scope.orgIds.length === 0) {
    return { ok: false, status: 403, message: '当前账号未绑定组织，不能查看账单' };
  }
  if (requestedOrg && !scope.orgIds.includes(requestedOrg)) {
    return { ok: false, status: 403, message: '无权访问该组织' };
  }
  if (requestedOrg) return { ok: true, org: requestedOrg };
  if (scope.orgIds.length === 1) return { ok: true, org: scope.orgIds[0] };
  return { ok: false, status: 403, message: '当前账号关联多个组织，请先选择组织再查看账单' };
}

/** source= 只做格式收敛；真正的权限边界是 org，先 resolveBillingScope 再传 source。 */
function parseSourceParam(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const ids = value
    .split(',')
    .map((s) => s.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 20);
  return ids.length > 0 ? ids.join(',') : undefined;
}

router.get('/billing', async (req: Request & { user?: { id: string } }, res: Response) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    let org = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    if (!org || org.toUpperCase() === 'ALL') org = '';
    const from = typeof req.query.from === 'string' ? req.query.from.slice(0, 20) : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.slice(0, 20) : undefined;
    const source = parseSourceParam(req.query.source);
    const scope = resolveBillingScope(req, org);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const data = await getBilling({ org: scope.org, from, to, source, force });
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('Failed to build billing summary:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

router.get('/billing/facts', async (req: Request & { user?: { id: string } }, res: Response) => {
  try {
    let org = typeof req.query.org === 'string' ? req.query.org.trim() : '';
    if (!org || org.toUpperCase() === 'ALL') org = '';
    const from = typeof req.query.from === 'string' ? req.query.from.slice(0, 20) : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.slice(0, 20) : undefined;
    const source = parseSourceParam(req.query.source);
    const productCode = typeof req.query.product_code === 'string' ? req.query.product_code.slice(0, 120) : '';
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, limitRaw)) : 20;
    const scope = resolveBillingScope(req, org);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const data = await getBillingFacts({ org: scope.org, from, to, source, productCode, limit });
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('Failed to build billing facts:', error);
    res.status(500).json({ success: false, message: getErrorMessage(error) });
  }
});

router.get('/:id/export', async (req: Request, res: Response) => {
  try {
    const format = (req.query.format as 'pdf' | 'word' | 'markdown') || 'markdown';
    const exported = await reportService.exportReport(req.params.id, format);
    const report = reportService.getReport(req.params.id);
    
    const fileExtension = format === 'pdf' ? 'pdf' : format === 'word' ? 'doc' : 'md';
    res.setHeader('Content-Type', exported.type);
    // 清理文件名中的非法字符（HTTP 头不允许中文/特殊符号）
    // Content-Disposition filename 仅允许可打印 ASCII，过滤非 ASCII 和特殊字符
    let safeName = 'report';
    if (report?.name) {
      // 只保留字母、数字、点、连字符、下划线、空格
      const cleaned = report.name.replace(/[^a-zA-Z0-9.\-_ ]/g, '').trim().slice(0, 80);
      safeName = cleaned || 'report';
    }
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.${fileExtension}"`);
    res.send(exported.content);
  } catch (error: unknown) {
    const errMsg = typeof error === 'object' && error !== null
      ? (getErrorMessage(error) || String(error))
      : String(error);
    res.status(500).json({ success: false, error: errMsg });
  }
});

router.get('/scheduled/all', (_req: Request, res: Response) => {
  try {
    const reports = reportService.getScheduledReports();
    res.json({ success: true, data: reports });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const report = reportService.getReport(req.params.id);
    if (!report) {
      return res.status(404).json({ success: false, error: '报告不存在' });
    }
    res.json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.post('/generate', requireRole('admin', 'operator'), (req: Request, res: Response) => {
  try {
    const { templateId, variables, format } = req.body;
    const report = reportService.generateReport(templateId, variables, format);
    res.status(201).json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.get('/scheduled/:id', (req: Request, res: Response) => {
  try {
    const report = reportService.getScheduledReport(req.params.id);
    if (!report) {
      return res.status(404).json({ success: false, error: '定时报告不存在' });
    }
    res.json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.post('/scheduled', (req: Request, res: Response) => {
  try {
    const { name, template_id, cron_expression, enabled, recipients, format } = req.body;
    const report = reportService.createScheduledReport({
      name,
      template_id,
      cron_expression,
      enabled: enabled !== undefined ? enabled : true,
      recipients,
      format: format || 'markdown'
    });
    res.status(201).json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.put('/scheduled/:id', requireRole('admin', 'operator'), (req: Request, res: Response) => {
  try {
    const { name, template_id, cron_expression, enabled, recipients, format } = req.body;
    const report = reportService.updateScheduledReport(req.params.id, {
      name,
      template_id,
      cron_expression,
      enabled,
      recipients,
      format
    });
    if (!report) {
      return res.status(404).json({ success: false, error: '定时报告不存在' });
    }
    res.json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

router.delete('/scheduled/:id', requireRole('admin', 'operator'), (req: Request, res: Response) => {
  try {
    const deleted = reportService.deleteScheduledReport(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: '定时报告不存在' });
    }
    res.json({ success: true, message: '定时报告已删除' });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// ── 融合分析数据（供报告使用） ──

export default router;
