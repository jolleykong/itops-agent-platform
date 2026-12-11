import { textResult, jsonResult } from '../shared';
import { racksRepo } from '../../../../repositories';
import { devicesRepo } from '../../../../repositories';
import { workflowsRepo } from '../../../../repositories';
import { tasksRepo } from '../../../../repositories';
import { dbConnectionRepository } from '../../../../repositories';
import { scriptsRepo } from '../../../../repositories';
import { backupRepository } from '../../../../repositories';
import { userRepository } from '../../../../repositories';
import { serversRepo } from '../../../../repositories';
import { alertRepository } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';

export const infraHandlers: Record<string, CapabilityHandler> = {
  'dc.rack.list': async (args) => {
    try {
      const racks = racksRepo.list({
        roomId: args.roomId,
        status: args.status,
        limit: args.limit || 50,
      });
      return jsonResult(racks, `找到 ${racks.length} 个机柜`);
    } catch (err) {
      return textResult(`查询机柜失败: ${(err as Error).message}`, true);
    }
  },
  'dc.device.list': async (args) => {
    try {
      const devices = devicesRepo.listDcDevices({
        rackId: args.rackId,
        deviceType: args.deviceType,
        limit: args.limit || 100,
      });
      return jsonResult(devices, `找到 ${(devices as unknown[])?.length || 0} 台设备`);
    } catch (err) {
      return textResult(`查询数据中心设备失败: ${(err as Error).message}`, true);
    }
  },
  'workflow.list': async (args) => {
    try {
      const workflows = workflowsRepo.listWithFilters({
        status: args.status,
        limit: args.limit || 20,
      });
      return jsonResult(workflows, `找到 ${workflows.length} 个工作流`);
    } catch (err) {
      return textResult(`查询工作流失败: ${(err as Error).message}`, true);
    }
  },
  'workflow.task.list': async (args) => {
    try {
      const tasks = tasksRepo.list({
        status: args.status,
        hostId: args.hostId,
        limit: args.limit || 20,
      });
      return jsonResult(tasks, `找到 ${tasks.length} 个任务`);
    } catch (err) {
      return textResult(`查询任务失败: ${(err as Error).message}`, true);
    }
  },
  'database.list': async (args) => {
    try {
      const databases = dbConnectionRepository.listWithFilters({
        dbType: args.dbType,
        limit: args.limit || 20,
      });
      return jsonResult(databases, `找到 ${(databases as unknown[])?.length || 0} 个数据库`);
    } catch (err) {
      return textResult(`查询数据库失败: ${(err as Error).message}`, true);
    }
  },
  'infra.script.list': async (args) => {
    try {
      const scripts = scriptsRepo.listForMcp({
        scriptType: args.scriptType,
        search: args.search,
        limit: args.limit || 20,
      });
      return jsonResult(scripts, `找到 ${(scripts as unknown[])?.length || 0} 个脚本`);
    } catch (err) {
      return textResult(`查询脚本失败: ${(err as Error).message}`, true);
    }
  },
  'infra.backup.list': async (args) => {
    try {
      const backups = backupRepository.list({
        backupType: args.backupType,
        limit: args.limit || 20,
      });
      return jsonResult(backups, `找到 ${(backups as unknown[]).length} 条备份记录`);
    } catch (err) {
      return textResult(`查询备份失败: ${(err as Error).message}`, true);
    }
  },
  'auth.user.list': async (args) => {
    try {
      const users = userRepository.listWithFilters({
        role: args.role,
        status: args.status,
        limit: args.limit || 20,
      });
      return jsonResult(users, `找到 ${users.length} 个用户`);
    } catch (err) {
      return textResult(`查询用户失败: ${(err as Error).message}`, true);
    }
  },
  'database.info': async (_args, _ctx) => {
    try {
      const serverCount = serversRepo.countAll();
      const alertCount = alertRepository.countAll();
      const userCount = userRepository.countAll();
      return jsonResult(
        { serverCount, alertCount, userCount },
        `数据库信息统计:\n- 服务器数量: ${serverCount}\n- 告警数量: ${alertCount}\n- 用户数量: ${userCount}`,
      );
    } catch (err) {
      return textResult(`获取数据库统计失败: ${(err as Error).message}`, true);
    }
  },
};
