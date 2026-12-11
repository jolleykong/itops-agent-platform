# cipipe 只读客户端

本模块代理 aiops 对 cipipe `/api/v1/cmdb/*` 与账单 `/api/v1/billing/*` 的只读请求。前端不直连 cipipe。

## 账单鉴权（2026-12-11）

cipipe 0.9 的账单接口要求身份。aiops 按以下优先级读取部署环境变量：

1. `CIPIPE_TOKEN` → 请求头 `Authorization: Bearer <token>`；
2. 否则 `CIPIPE_PASS`（兼容旧名 `CIPIPE_ADMIN_PASS`）→ 请求头 `X-Cipipe-Pass: <value>`；
3. 都没有 → 不带鉴权头，cipipe 返回 401，aiops 原样透出原因（不回退旧接口绕过权限）。

启动日志只打印 `cipipe 鉴权方式：token/pass/none`，不打印任何凭据值。

**鉴权头只加在账单请求**（`billingSummary` / `billingCoverage` / `billingGaps` / `billingFacts`，
包括新 `/api/v1/billing/*` 与旧 `/api/v1/cmdb/billing/*` 回退）；现有 CMDB/资产请求不带鉴权头，避免改变既有行为。

## 账单 ALL 权限

- aiops 侧：非平台管理员只能看自己 org，单 org 自动收窄，多 org 未选返回 403，绝不向 cipipe 请求 ALL；
- 平台管理员可请求 ALL，但是否放行由 cipipe 侧配置 `billing_all_scope` 决定；
- aiops 通过 `CIPIPE_PASS` 或 `CIPIPE_TOKEN` 提供账单身份，不能用前端用户 token 代替。

## 安全说明

- 不要把真实口令写入仓库、镜像或文档；在部署环境/密钥管理系统中注入。
- 环境变量可通过容器配置、`docker inspect`、进程环境读取，属于已知弱点；轮换时同时更新 cipipe 与 aiops。
