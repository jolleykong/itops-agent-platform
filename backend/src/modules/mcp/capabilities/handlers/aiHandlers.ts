import { textResult, jsonResult } from '../shared';
import { remediationPolicyRepository } from '../../../../repositories';
import { remediationAuditRepository } from '../../../../repositories';
import { knowledgeRepository } from '../../../../repositories';
import { chatSessionRepository } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';

export const aiHandlers: Record<string, CapabilityHandler> = {
  'remediation.policy.list': async (args) => {
    try {
      const policies = remediationPolicyRepository.listForMcp(
        args.enabled !== undefined ? (args.enabled ? 1 : 0) : undefined,
        args.limit || 20,
      );
      return jsonResult(policies, `找到 ${policies.length} 条修复策略`);
    } catch (err) {
      return textResult(`查询修复策略失败: ${(err as Error).message}`, true);
    }
  },
  'remediation.audit': async (args) => {
    try {
      const { audits } = remediationAuditRepository.listWithJoins({
        status: args.status,
        limit: args.limit || 20,
      });
      return jsonResult(audits, `找到 ${audits?.length || 0} 条修复审计`);
    } catch (err) {
      return textResult(`查询修复审计失败: ${(err as Error).message}`, true);
    }
  },
  'aiops.knowledge': async (args) => {
    try {
      const results = knowledgeRepository.searchMcp({
        query: args.query,
        category: args.category,
        limit: args.limit || 5,
      });
      return jsonResult(results, `找到 ${results?.length || 0} 条知识`);
    } catch (err) {
      return textResult(`查询知识图谱失败: ${(err as Error).message}`, true);
    }
  },
  'aiops.session.list': async (args) => {
    try {
      const sessions = chatSessionRepository.listWithMessageCount({
        status: args.status,
        limit: args.limit || 10,
      });
      return jsonResult(sessions, `找到 ${(sessions as unknown[]).length} 个会话`);
    } catch (err) {
      return textResult(`查询会话失败: ${(err as Error).message}`, true);
    }
  },
};
