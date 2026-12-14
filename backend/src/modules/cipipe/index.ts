/**
 * cipipe 模块
 *
 * 职责：cipipe 只读代理、账单读模型、CMDB 原生查询 provider。
 * 依赖：无（通过 CIPIPE_API_BASE 访问外部 cipipe）。
 */

export { default as routes } from './routes';
export { cipipeNativeProvider, registerCipipeCmdbProvider } from './services/cmdbQueryProvider';
