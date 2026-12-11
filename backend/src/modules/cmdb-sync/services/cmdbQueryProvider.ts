/**
 * cipipe 兼容层查询实现（S1）
 *
 * 当前 dc 服务的查询都通过 cipipe 的 iTop 兼容端点（`/webservices/rest.php`）。
 * 这里把它注册成 core 的 CmdbQueryProvider，让 dc 服务只依赖 core/cmdb。
 *
 * 2026-12-11：传输层已经指向 cipipe（itopClient 内部 getCipipeApiUrl），
 * 本文件是「实现可替换」的接缝：后续 S2 增加 cipipe 原生实现时，
 * 在这里按 settings 选择注册哪一个，dc 服务无需改动。
 */

import { registerCmdbProvider, type CmdbQueryProvider } from '../../../core/cmdb';
import { itopClient } from './itopClient';

export const cipipeCompatProvider: CmdbQueryProvider = {
  name: 'cipipe-compat',
  isConfigured: () => itopClient.isConfigured(),
  getObjects: (className, oql, outputFields) => itopClient.getObjects(className, oql, outputFields),
  getRelated: (className, key, relation, outputFields) =>
    itopClient.getRelated(className, key, relation, outputFields),
};

let registered = false;

/** 幂等注册，供 serviceRegistry 与测试重复调用。 */
export function registerCipipeCompatProvider(): void {
  if (registered) return;
  registerCmdbProvider(cipipeCompatProvider);
  registered = true;
}
