import type { Request, Response } from 'express';
import { Router } from 'express';
import { aiRemediationService } from '../services/remediation/aiRemediationService';
import { authenticateToken, requireRole } from '../../../middleware/auth';
import { logger } from '../../../utils/logger';
import { approvalsRepo } from '../../../repositories';

const router = Router();

// 真实统计：MTTR + 成功率 + 告警降噪率 + 趋势（必须在 /:id 之前）
router.get('/stats', authenticateToken, (_req: Request, res: Response) => {
  try {
    const stats = aiRemediationService.getStats();
    const noise = aiRemediationService.getNoiseFilterRate();
    res.json({
      success: true,
      data: {
        ...stats,
        noiseFilter: noise,
        // 给前端一些便捷字段
        mttrMinutes:
          stats.mttrSeconds !== null && stats.mttrSeconds !== undefined
            ? stats.mttrSeconds / 60
            : null,
        mttrDisplay:
          stats.mttrSeconds !== null && stats.mttrSeconds !== undefined
            ? stats.mttrSeconds < 60
              ? `${Math.round(stats.mttrSeconds)}s`
              : stats.mttrSeconds < 3600
                ? `${(stats.mttrSeconds / 60).toFixed(1)} min`
                : `${(stats.mttrSeconds / 3600).toFixed(1)} h`
            : null,
      },
    });
  } catch (error) {
    logger.error('Failed to get AI remediation stats:', error);
    res.status(500).json({ success: false, message: 'Failed to get AI remediation stats' });
  }
});

// 获取所有 AI 修复记录
router.get('/', authenticateToken, (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const records = aiRemediationService.listRecords(limit);
    res.json({ success: true, data: records });
  } catch (error) {
    logger.error('Failed to list AI remediations:', error);
    res.status(500).json({ success: false, message: 'Failed to list AI remediations' });
  }
});

// 根据 ID 获取 AI 修复记录
router.get('/:id', authenticateToken, (req: Request, res: Response) => {
  try {
    const record = aiRemediationService.getRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, message: 'AI remediation not found' });
    }
    res.json({ success: true, data: record });
  } catch (error) {
    logger.error('Failed to get AI remediation:', error);
    res.status(500).json({ success: false, message: 'Failed to get AI remediation' });
  }
});

// 根据告警 ID 获取 AI 修复记录
router.get('/alert/:alertId', authenticateToken, (req: Request, res: Response) => {
  try {
    const record = aiRemediationService.getByAlertId(req.params.alertId);
    if (!record) {
      return res
        .status(404)
        .json({ success: false, message: 'AI remediation not found for this alert' });
    }
    res.json({ success: true, data: record });
  } catch (error) {
    logger.error('Failed to get AI remediation by alert:', error);
    res.status(500).json({ success: false, message: 'Failed to get AI remediation' });
  }
});

// 批准 AI 修复方案（前端 2026-07-06 接入）
// 注意：这里只更新 ai_remediations 记录状态，不恢复已暂停的工作流。
// 工作流真正恢复必须走 POST /api/v1/approvals/:approvalId/approve。
router.post(
  '/:id/approve',
  authenticateToken,
  requireRole('admin', 'operator'),
  (req: Request, res: Response) => {
    try {
      const record = aiRemediationService.getRecord(req.params.id);
      if (!record) {
        return res.status(404).json({ success: false, message: 'AI remediation not found' });
      }
      aiRemediationService.updateStatus(req.params.id, 'approved');

      const pendingApproval = record.task_id
        ? approvalsRepo.getPendingByTask(record.task_id)
        : undefined;
      res.json({
        success: true,
        message: pendingApproval
          ? '已标记修复记录为 approved；工作流仍在等待审批，请调用 POST /api/v1/approvals/:approvalId/approve 恢复执行'
          : 'AI 修复方案已批准（仅记录状态）',
        data: {
          id: req.params.id,
          status: 'approved',
          workflowPaused: !!pendingApproval,
          approvalId: pendingApproval?.id,
          resumeEndpoint: pendingApproval
            ? `/api/v1/approvals/${pendingApproval.id}/approve`
            : undefined,
        },
      });
    } catch (error) {
      logger.error('Failed to approve AI remediation:', error);
      res.status(500).json({ success: false, message: 'Failed to approve AI remediation' });
    }
  },
);

// 拒绝 AI 修复方案（前端 2026-07-06 接入）
// 同样只改记录状态；要终止工作流需走 POST /api/v1/approvals/:approvalId/reject。
router.post('/:id/reject', authenticateToken, (req: Request, res: Response) => {
  try {
    const record = aiRemediationService.getRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, message: 'AI remediation not found' });
    }
    aiRemediationService.updateStatus(req.params.id, 'rejected');

    const pendingApproval = record.task_id
      ? approvalsRepo.getPendingByTask(record.task_id)
      : undefined;
    res.json({
      success: true,
      message: pendingApproval
        ? '已标记修复记录为 rejected；工作流仍暂停，请调用 POST /api/v1/approvals/:approvalId/reject 终止'
        : 'AI 修复方案已拒绝（仅记录状态）',
      data: {
        id: req.params.id,
        status: 'rejected',
        workflowPaused: !!pendingApproval,
        approvalId: pendingApproval?.id,
        rejectEndpoint: pendingApproval
          ? `/api/v1/approvals/${pendingApproval.id}/reject`
          : undefined,
      },
    });
  } catch (error) {
    logger.error('Failed to reject AI remediation:', error);
    res.status(500).json({ success: false, message: 'Failed to reject AI remediation' });
  }
});

export default router;
