import { z } from 'zod';
import type { BuiltinCapabilityDefinition } from '../types';

export const networkCapabilities: BuiltinCapabilityDefinition[] = [
  {
    name: 'network.device.list',
    title: '查询网络设备列表',
    description: '查询所有网络设备（交换机、路由器、防火墙等），包含型号、固件、端口数、管理 IP。',
    module: 'network',
    tags: ['network', 'readonly', 'network_inspection'],
    domain: 'network_inspection',
    inputSchema: z.object({
      deviceType: z.string().optional().describe('设备类型'),
      vendor: z.string().optional().describe('厂商'),
      status: z.enum(['online', 'offline', 'unknown']).optional().describe('在线状态'),
      limit: z.number().min(1).max(100).default(50).describe('返回数量'),
    }),
    riskLevel: 'readonly',
    requiredRole: 'viewer',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      requiresApproval: false,
    },
    handlerRef: 'network.device.list',
    enabled: true,
  },
  {
    name: 'network.topology',
    title: '查询网络拓扑',
    description: '查询网络拓扑结构和设备间连接关系。',
    module: 'network',
    tags: ['network', 'readonly', 'network_inspection'],
    domain: 'network_inspection',
    inputSchema: z.object({
      rootDeviceId: z.string().optional().describe('根设备 ID（不传则返回完整拓扑）'),
      depth: z.number().min(1).max(5).default(2).describe('拓扑深度'),
    }),
    riskLevel: 'readonly',
    requiredRole: 'viewer',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      requiresApproval: false,
    },
    handlerRef: 'network.topology',
    enabled: true,
  },
];
