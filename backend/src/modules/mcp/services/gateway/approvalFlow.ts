/**
 * gateway/approvalFlow.ts — 审批票据 API + 安全审计 + 外部 MCP Server 管理 API
 */

import type { Request, Response } from 'express';
import type { Router } from 'express';
import { securityGate } from '../securityGate';
import { SERVER_COMMAND_APPROVAL_TOOL } from '../securityGate/approvalBinding';
import { toolRegistry } from '../toolRegistry';
import { externalServerManager } from '../externalServerManager';
import { requireRole } from '../../../../middleware/auth';
import { z } from 'zod';

/** REST 命令通道的审批参数：只绑定 serverId + 原始 command */
const restCommandApprovalArgsSchema = z.object({
  serverId: z.string().min(1, 'serverId is required'),
  command: z.string().min(1, 'command is required').max(10000),
});

/**
 * 注册审批流程 + 安全审计 + 外部 MCP Server 管理路由
 */
export function registerApprovalFlowRoutes(router: Router): void {
  /**
   * POST /api/v1/mcp/approval/create
   * 创建审批票据（用于需要审批的破坏性操作）
   */
  router.post('/approval/create', (req: Request & { user?: { id: string } }, res: Response) => {
    try {
      const { toolName, userId, reason, ttlMs, args, argsHash } = req.body as {
        toolName?: string;
        userId?: string;
        reason?: string;
        ttlMs?: number;
        args?: Record<string, unknown>;
        argsHash?: string;
      };
      if (!toolName || !reason) {
        res.status(400).json({ error: 'toolName and reason are required' });
        return;
      }
      const tool = toolRegistry.get(toolName);
      const isRestCommandApproval = toolName === SERVER_COMMAND_APPROVAL_TOOL;
      if (!isRestCommandApproval) {
        if (!tool) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
        if (!tool.annotations.requiresApproval) {
          res.status(400).json({ error: `Tool ${toolName} does not require approval` });
          return;
        }
      }

      // 票据绑定调用者与精确参数：审批人看到的就是即将执行的参数。
      const requester = req.user?.id || userId;
      if (!requester) {
        res.status(400).json({ error: 'authenticated user or userId is required' });
        return;
      }
      let normalizedArgs: Record<string, unknown> | undefined;
      if (isRestCommandApproval) {
        // 合成审批目标：不是 MCP 工具，但复用同一张票据 Map 与审批接口。
        const parsed = restCommandApprovalArgsSchema.safeParse(args);
        if (!parsed.success) {
          res.status(400).json({
            error: `${SERVER_COMMAND_APPROVAL_TOOL} requires args.serverId and args.command`,
            details: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`),
          });
          return;
        }
        normalizedArgs = parsed.data;
      } else if (args !== undefined && tool) {
        const parsed = tool.inputSchema.safeParse(args);
        if (!parsed.success) {
          res.status(400).json({
            error: 'args do not match tool schema',
            details: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`),
          });
          return;
        }
        normalizedArgs = parsed.data as Record<string, unknown>;
      }
      if (argsHash && args !== undefined) {
        res.status(400).json({ error: 'provide either args or argsHash, not both' });
        return;
      }
      const safeTtl = Math.min(Math.max(Number(ttlMs) || 300_000, 60_000), 86_400_000);
      const ticket = securityGate.createApprovalTicket(
        toolName,
        requester,
        reason,
        safeTtl,
        normalizedArgs,
        typeof argsHash === 'string' && /^[a-f0-9]{64}$/i.test(argsHash) ? argsHash : undefined,
      );
      res.json({ ticketId: ticket.ticketId, argsHash: ticket.argsHash, expiresAt: new Date(ticket.expiresAt).toISOString() });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /api/v1/mcp/approval/approve
   * 审批通过票据（仅 admin；不能批准自己的票据）
   */
  router.post('/approval/approve', requireRole('admin'), (req: Request & { user?: { id: string } }, res: Response) => {
    try {
      const { ticketId } = req.body;
      const approverId = req.user?.id;
      if (!ticketId || !approverId) {
        res.status(400).json({ error: 'ticketId is required and caller must be authenticated' });
        return;
      }
      const ticket = securityGate.getApprovalTicket(ticketId);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found or expired' });
        return;
      }
      if (ticket.userId === approverId) {
        res.status(403).json({ error: 'Cannot approve your own ticket' });
        return;
      }
      const success = securityGate.approve(ticketId, approverId);
      if (!success) {
        res.status(404).json({ error: 'Ticket not found or expired' });
        return;
      }
      res.json({ approved: true, approvedBy: approverId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * GET /api/v1/mcp/approval/:ticketId
   * 查询审批票据状态
   */
  router.get('/approval/:ticketId', (req: Request, res: Response) => {
    const ticket = securityGate.getApprovalTicket(req.params.ticketId);
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    res.json({
      ticketId: ticket.ticketId,
      toolName: ticket.toolName,
      userId: ticket.userId,
      reason: ticket.reason,
      approved: ticket.approved,
      approvedBy: ticket.approvedBy,
      argsHash: ticket.argsHash,
      argsPreview: ticket.argsPreview,
      usedAt: ticket.usedAt ? new Date(ticket.usedAt).toISOString() : null,
      createdAt: new Date(ticket.createdAt).toISOString(),
      expiresAt: new Date(ticket.expiresAt).toISOString(),
    });
  });

  /**
   * GET /api/v1/mcp/audit
   * 查询安全审计日志（最近 50 条）
   */
  router.get('/audit', (_req: Request, res: Response) => {
    res.json(securityGate.getAuditLog(50));
  });

  /**
   * GET /api/v1/mcp/security/config
   * 查询安全门配置
   */
  router.get('/security/config', (_req: Request, res: Response) => {
    res.json(securityGate.getConfig());
  });

  // ============================================================
  // 外部 MCP Server 管理 API
  // ============================================================

  /**
   * GET /api/v1/mcp/external/status
   * 查询所有外部 MCP Server 的连接状态
   */
  router.get('/external/status', (_req: Request, res: Response) => {
    res.json(externalServerManager.getStatus());
  });

  /**
   * POST /api/v1/mcp/external/register
   * 注册外部 MCP Server 配置
   */
  router.post('/external/register', (req: Request, res: Response) => {
    try {
      const config = req.body;
      if (!config.id || !config.namespace || !config.transport) {
        res.status(400).json({ error: 'id, namespace, and transport are required' });
        return;
      }
      externalServerManager.register(config);
      res.json({ registered: true, id: config.id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /api/v1/mcp/external/start/:id
   * 启动指定外部 MCP Server
   */
  router.post('/external/start/:id', async (req: Request, res: Response) => {
    try {
      await externalServerManager.start(req.params.id);
      res.json({ started: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /api/v1/mcp/external/start
   * 启动所有已注册的外部 MCP Server
   */
  router.post('/external/start', async (_req: Request, res: Response) => {
    try {
      const results = await externalServerManager.startAll();
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /api/v1/mcp/external/stop/:id
   * 停止指定外部 MCP Server
   */
  router.post('/external/stop/:id', (req: Request, res: Response) => {
    try {
      externalServerManager.stop(req.params.id);
      res.json({ stopped: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * DELETE /api/v1/mcp/external/:id
   * 注销外部 MCP Server
   */
  router.delete('/external/:id', (req: Request, res: Response) => {
    try {
      externalServerManager.unregister(req.params.id);
      res.json({ unregistered: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });
}