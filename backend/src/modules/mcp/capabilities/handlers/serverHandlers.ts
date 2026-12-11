import { textResult, jsonResult } from '../shared';
import { executeCommand } from '../../../../modules/servers/services/sshService';
import { serversRepo } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';
import { shellPath, shellQuote, shellNumber } from '../shellQuote';

export const serverHandlers: Record<string, CapabilityHandler> = {
  'server.list': async (args) => {
    try {
      const servers = serversRepo.listWithFilters({
        groupId: args.groupId,
        status: args.status,
        search: args.search,
        limit: args.limit || 50,
      });
      return jsonResult(servers, `找到 ${(servers as unknown[])?.length || 0} 台服务器`);
    } catch (err) {
      return textResult(`查询服务器失败: ${(err as Error).message}`, true);
    }
  },
  'server.detail': async (args) => {
    try {
      const server = serversRepo.getById(args.serverId as string);
      if (!server) return textResult(`服务器 ${args.serverId} 不存在`, true);
      return jsonResult(server, `服务器 ${(server as any).name} 详情`);
    } catch (err) {
      return textResult(`查询服务器详情失败: ${(err as Error).message}`, true);
    }
  },
  'ssh.exec': async (args, _ctx) => {
    try {
      const result = await executeCommand(args.serverId as string, args.command as string);
      return textResult(
        `执行结果 (${result.success ? '✅ 成功' : '❌ 失败'})\n输出:\n${result.stdout}${result.stderr ? `\n错误:\n${result.stderr}` : ''}\n用时: ${result.duration}ms`,
      );
    } catch (err) {
      return textResult(`SSH 执行失败: ${(err as Error).message}`, true);
    }
  },
  'ssh.viewFile': async (args, _ctx) => {
    try {
      const lines = shellNumber(args.lines, 100);
      const command = `tail -n ${lines} ${shellPath(args.filePath)}`;
      const result = await executeCommand(args.serverId as string, command);
      return textResult(
        `文件: ${args.filePath}\n${result.stdout}${result.stderr ? `\n错误: ${result.stderr}` : ''}`,
      );
    } catch (err) {
      return textResult(`查看文件失败: ${(err as Error).message}`, true);
    }
  },
  'server.hostLoad': async (args, _ctx) => {
    try {
      const commands = ['uptime', 'free -h', 'df -h', 'iostat -x 1 1', 'vmstat 1 1'].join(
        ' && echo -e "\\n---\\n" && ',
      );
      const result = await executeCommand(args.serverId as string, commands);
      return textResult(result.stdout);
    } catch (err) {
      return textResult(`获取负载信息失败: ${(err as Error).message}`, true);
    }
  },
  'server.processes': async (args, _ctx) => {
    try {
      const sortFlag = args.sortBy === 'mem' ? '-%mem' : '-%cpu';
      const command = `ps aux --sort=${sortFlag} | head -${shellNumber(args.limit, 20)}`;
      const result = await executeCommand(args.serverId as string, command);
      return textResult(result.stdout);
    } catch (error: unknown) {
      return textResult(`获取进程列表失败: ${(error as Error).message}`, true);
    }
  },
  'server.networkStatus': async (args, _ctx) => {
    try {
      const commands = ['ip addr show', 'ss -tuln', 'ip route show', 'ping -c 4 8.8.8.8'].join(
        ' && echo -e "\\n---\\n" && ',
      );
      const result = await executeCommand(args.serverId as string, commands);
      return textResult(result.stdout);
    } catch (err) {
      return textResult(`网络检查失败: ${(err as Error).message}`, true);
    }
  },
  'server.findLargeFiles': async (args, _ctx) => {
    try {
      const directory = String(args.directory || '/');
      const minSizeMB = shellNumber(args.minSizeMB, 100);
      const limit = shellNumber(args.limit, 10);
      const command = `find ${shellPath(directory)} -type f -size +${minSizeMB}M -exec ls -lh {} \\; 2>/dev/null | head -${limit}`;
      const result = await executeCommand(args.serverId as string, command);
      return textResult(
        `查找目录: ${directory}\n最小文件大小: ${minSizeMB} MB\n${result.stdout}`,
      );
    } catch (err) {
      return textResult(`查找大文件失败: ${(err as Error).message}`, true);
    }
  },
  'server.logs': async (args, _ctx) => {
    try {
      let command = 'journalctl';
      if (args.unit) command += ` -u ${shellQuote(args.unit)}`;
      if (args.level) command += ` -p ${args.level}`;
      command += ` --since ${shellQuote(args.since || '1 hour ago')} -n ${shellNumber(args.lines, 100)}`;
      const result = await executeCommand(args.serverId as string, command);
      return textResult(
        `系统日志 (${args.unit || '所有单元'}, ${args.since || '1 hour ago'}):\n${result.stdout}`,
      );
    } catch (err) {
      return textResult(`查询日志失败: ${(err as Error).message}`, true);
    }
  },
  'server.services': async (args, _ctx) => {
    try {
      let command = 'systemctl';
      if (args.listAll) {
        command += ' list-units --type=service';
      } else if (args.unit) {
        command += ` status ${shellQuote(args.unit)}`;
      } else {
        command += ' --failed --type=service';
      }
      const result = await executeCommand(args.serverId as string, command);
      return textResult(`服务状态:\n${result.stdout}`);
    } catch (err) {
      return textResult(`服务检查失败: ${(err as Error).message}`, true);
    }
  },
};
