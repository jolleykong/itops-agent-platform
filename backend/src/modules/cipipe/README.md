# cipipe 只读客户端

本模块代理 aiops 对 cipipe `/api/v1/cmdb/*` 与账单 `/api/v1/billing/*` 的只读请求。前端不直连 cipipe。

## CMDB 查询 provider（2026-12-15）

iTop 兼容层删除后，dc 等模块通过 `core/cmdb` 契约读取 CMDB，唯一实现是本模块的
`services/cmdbQueryProvider.ts`（`cipipe-native`，走 `/api/v1/cmdb/objects`）。
`CMDB_PROVIDER` 环境变量仅保留迁移期兼容，不再参与选择。

## 账单鉴权（2026-12-11）

cipipe 0.9 的账单接口要求身份。aiops 按以下优先级读取部署环境变量：

1. `CIPIPE_TOKEN` → 请求头 `Authorization: Bearer <token>`；
2. 否则 `CIPIPE_PASS`（兼容旧名 `CIPIPE_ADMIN_PASS`）→ 请求头 `X-Cipipe-Pass: <value>`；
3. 都没有 → 不带鉴权头，cipipe 返回 401，aiops 原样透出原因（不回退旧接口绕过权限）。

启动日志只打印 `cipipe 鉴权方式：token/pass/none`，不打印任何凭据值。

**鉴权头由 client 统一加**：只要配置了 `CIPIPE_TOKEN` 或 `CIPIPE_PASS`，所有 cipipe 请求
（CMDB 与 `/api/v1/billing/*`）都带同一份鉴权头；没配置则都不带。cipipe 对 CMDB 读接口上的
多余鉴权头会忽略（实测带 `X-Cipipe-Pass` / `Authorization` 仍返回 200），不会改变资产查询行为。

账单只走 `/api/v1/billing/{summary,facts,coverage,gaps}` 单路径；旧 `/api/v1/cmdb/billing/*`
已 deprecated，aiops 不再调用。

cipipe 0.11.5 起四个账单接口都支持 `source=`（单源或逗号分隔）；summary/coverage 返回
`by_source`，gaps 支持 `group=source`。aiops 只做 org 收窄后的源过滤与归一，不本地落库、
不分摊。空结果时额外读 cipipe 根路径 `/datasource` 判断源是否存在（只读，不读凭据）。

## 账单 ALL 权限

- aiops 侧：非平台管理员只能看自己 org，单 org 自动收窄，多 org 未选返回 403，绝不向 cipipe 请求 ALL；
- 平台管理员可请求 ALL，但是否放行由 cipipe 侧配置 `billing_all_scope` 决定；
- aiops 通过 `CIPIPE_PASS` 或 `CIPIPE_TOKEN` 提供账单身份，不能用前端用户 token 代替。
- `/cipipe/cis`、`/cipipe/lifecycle`、`/cipipe/cis/:id`、`/cipipe/cis/:id/impact`、`/cipipe/platform-stats` 同样先做 org 收窄：非平台管理员只能看本组织（多组织未选 → 403），详情按 CI 的 `org_id` 校验。

## 安全说明

- 不要把真实口令写入仓库、镜像或文档；在部署环境/密钥管理系统中注入。
- 环境变量可通过容器配置、`docker inspect`、进程环境读取，属于已知弱点；轮换时同时更新 cipipe 与 aiops。
