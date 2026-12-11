import { textResult, jsonResult } from '../shared';
import { alertConfigsRepo } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';

export const monitorHandlers: Record<string, CapabilityHandler> = {
  'alert.list': async (args) => {
    try {
      const alerts = alertConfigsRepo.listNotifications({
        level: args.severity,
        status: args.status,
        limit: args.limit || 20,
        offset: args.offset || 0,
      });
      return jsonResult(alerts, `找到 ${alerts?.length || 0} 条告警`);
    } catch (err) {
      return textResult(`查询告警失败: ${(err as Error).message}`, true);
    }
  },
  'alert.analyze': async (args, _ctx) => {
    try {
      const { rootCauseAnalysisService } =
        await import('../../../../modules/ai/services/rca/rootCauseAnalysisService');
      const result = await rootCauseAnalysisService.analyze(args.alertId as string);
      return jsonResult(result, '告警根因分析完成');
    } catch (err) {
      return textResult(`根因分析失败: ${(err as Error).message}`, true);
    }
  },
  'alert.correlate': async (args) => {
    try {
      const { alertCorrelationService } =
        await import('../../../../modules/alerts/services/alertCorrelationService');
      const correlated = (alertCorrelationService as any).findCorrelated
        ? (alertCorrelationService as any).findCorrelated(args.alertId, args.timeWindowMinutes)
        : { message: '告警关联服务正在初始化中', alerts: [] };
      return jsonResult(correlated, '告警关联分析完成');
    } catch (err) {
      return textResult(`关联分析失败: ${(err as Error).message}`, true);
    }
  },
  'monitor.health': async () => {
    try {
      const { healthService } = await import('../../../../modules/monitor/services/healthService');
      const health = await healthService.checkHealth();
      return jsonResult(health, `系统健康状态: ${health.status}`);
    } catch (err) {
      return textResult(`查询健康状态失败: ${(err as Error).message}`, true);
    }
  },
  'monitor.metrics': async (args) => {
    try {
      const { selfMonitorService } =
        await import('../../../../modules/monitor/services/selfMonitorService');
      const report = selfMonitorService.getLastReport();
      return jsonResult(
        { report, query: args },
        report ? '系统指标（最近一次检查）' : '监控数据正在初始化',
      );
    } catch (err) {
      return textResult(`查询指标失败: ${(err as Error).message}`, true);
    }
  },
};
