import { textResult, jsonResult } from '../shared';
import { networkDeviceRepository } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';

export const networkHandlers: Record<string, CapabilityHandler> = {
  'network.device.list': async (args) => {
    try {
      const devices = networkDeviceRepository.listWithFilters({
        deviceType: args.deviceType,
        vendor: args.vendor,
        status: args.status,
        limit: args.limit || 50,
      });
      return jsonResult(devices, `找到 ${(devices as unknown[])?.length || 0} 台网络设备`);
    } catch (err) {
      return textResult(`查询网络设备失败: ${(err as Error).message}`, true);
    }
  },
  'network.topology': async (args) => {
    try {
      const { topologyService } =
        await import('../../../../modules/network/services/topologyService');
      const topology = await (topologyService as any).getTopology?.(args.rootDeviceId, args.depth);
      return jsonResult(topology || { message: '拓扑数据正在收集中' }, '网络拓扑');
    } catch (err) {
      return textResult(`查询拓扑失败: ${(err as Error).message}`, true);
    }
  },
};
