import { textResult, jsonResult } from '../shared';
import { dockerService } from '../../../../modules/containers/services/dockerService';
import { containerRepository } from '../../../../repositories';
import { virtualMachineRepository } from '../../../../repositories';
import type { CapabilityHandler } from '../../../../core/capabilities/types';

export const containerHandlers: Record<string, CapabilityHandler> = {
  'container.list': async (args) => {
    try {
      const containers = containerRepository.list({
        dockerHostId: args.hostId,
        status: args.status,
        limit: args.limit || 50,
      });
      return jsonResult(containers, `找到 ${(containers as unknown[])?.length || 0} 个容器`);
    } catch (err) {
      return textResult(`查询容器失败: ${(err as Error).message}`, true);
    }
  },
  'vm.list': async (args) => {
    try {
      const vms = virtualMachineRepository.list({
        status: args.status,
        hostId: args.hostId,
        limit: args.limit || 50,
      });
      return jsonResult(vms, `找到 ${vms.length} 台虚拟机`);
    } catch (err) {
      return textResult(`查询虚拟机失败: ${(err as Error).message}`, true);
    }
  },
  'k8s.cluster.summary': async (args) => {
    try {
      const { kubernetesService } =
        await import('../../../../modules/kubernetes/services/kubernetesService');
      const summary = await (kubernetesService as any).getClusterSummary?.(args.clusterId);
      return jsonResult(summary || { message: 'K8s 集群数据正在同步中' }, 'K8s 集群摘要');
    } catch (err) {
      return textResult(`查询 K8s 集群失败: ${(err as Error).message}`, true);
    }
  },
  'k8s.pod.list': async (args) => {
    try {
      const { kubernetesService } =
        await import('../../../../modules/kubernetes/services/kubernetesService');
      const pods = await (kubernetesService as any).listPods?.(
        args.clusterId,
        args.namespace,
        args.labelSelector,
        args.limit,
      );
      return jsonResult(pods || [], `Pod 列表`);
    } catch (err) {
      return textResult(`查询 Pod 失败: ${(err as Error).message}`, true);
    }
  },
  'docker.container.list': async (args, _ctx) => {
    try {
      const containers = await dockerService.listContainers(Boolean(args.all));
      return jsonResult(
        containers,
        `Docker 容器列表 (共 ${containers.length} 个):\n${containers.map((c) => `• ${(c as unknown as Record<string, unknown>).name} (${(c as unknown as Record<string, unknown>).state}) ${(c as unknown as Record<string, unknown>).image}`).join('\n')}`,
      );
    } catch (err) {
      return textResult(`获取容器列表失败: ${(err as Error).message}`, true);
    }
  },
  'docker.image.list': async (_args, _ctx) => {
    try {
      const images = await dockerService.listImages();
      return jsonResult(
        images,
        `Docker 镜像列表 (共 ${images.length} 个):\n${images.map((img: any) => `• ${img.tags?.join(', ') || 'untagged'} (${img.size} bytes)`).join('\n')}`,
      );
    } catch (err) {
      return textResult(`获取镜像列表失败: ${(err as Error).message}`, true);
    }
  },
  'docker.container.logs': async (args, _ctx) => {
    try {
      const logs = await dockerService.getContainerLogs(
        args.containerId as string,
        Number(args.tail) || 100,
      );
      return textResult(`容器 ${args.containerId} 日志 (最近 ${args.tail || 100} 行):\n${logs}`);
    } catch (err) {
      return textResult(`获取容器日志失败: ${(err as Error).message}`, true);
    }
  },
  'docker.container.stats': async (args, _ctx) => {
    try {
      const stats = await dockerService.getContainerStats(args.containerId as string);
      return jsonResult(stats, `容器 ${args.containerId} 资源统计`);
    } catch (err) {
      return textResult(`获取容器统计失败: ${(err as Error).message}`, true);
    }
  },
  'docker.container.info': async (args, _ctx) => {
    try {
      const info = await dockerService.getContainer(args.containerId as string);
      return jsonResult(info, `容器 ${args.containerId} 详细信息`);
    } catch (err) {
      return textResult(`获取容器详情失败: ${(err as Error).message}`, true);
    }
  },
  'docker.system.info': async (_args, _ctx) => {
    try {
      const info = await dockerService.getSystemInfo();
      return jsonResult(info, 'Docker 系统信息');
    } catch (err) {
      return textResult(`获取 Docker 系统信息失败: ${(err as Error).message}`, true);
    }
  },
  'docker.volume.list': async (_args, _ctx) => {
    try {
      const volumes = await dockerService.listVolumes();
      return jsonResult(
        volumes,
        `Docker 卷列表 (共 ${volumes.length} 个):\n${volumes.map((v: any) => `• ${v.name} (${v.driver})`).join('\n')}`,
      );
    } catch (err) {
      return textResult(`获取卷列表失败: ${(err as Error).message}`, true);
    }
  },
  'docker.network.list': async (_args, _ctx) => {
    try {
      const networks = await dockerService.listNetworks();
      return jsonResult(
        networks,
        `Docker 网络列表 (共 ${networks.length} 个):\n${networks.map((n) => `• ${n.name} (${n.driver})`).join('\n')}`,
      );
    } catch (err) {
      return textResult(`获取网络列表失败: ${(err as Error).message}`, true);
    }
  },
};
