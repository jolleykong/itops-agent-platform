# alerts 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 接收多来源告警（Zabbix / Prometheus / 云监控 / 自定义 webhook），归一成统一告警事实。
- 负责告警去重、规则匹配、设备/CI 关联、关联分组、降噪、通知、自动响应（AARS）。
- 事件聚合根复用 `alert_correlation_groups`，不另建 incident 表；取证包只存引用与摘要。
- 不负责 CMDB 资产真相：CI 归属以 cipipe 的 `source_object` 为准。

## 2. 数据模型与主要接口

- `alerts`：原始告警事实（source/severity/title/content/metadata/status/ci_id/org_id/created_at）。
- `alert_correlation_groups` + `alert_correlation_members`：事件聚合；状态 `open/confirmed/resolved/closed`。
- `incident_evidence`（v076）：`group_id/collected_at/window_*/topology_json/logs_json/metrics_json/changes_json/warnings_json`，多次采集读最新。
- `alert_device_associations`、`alert_noise_reduction`、`alert_workflow_mappings`、`aars_response_logs` 等。
- 主要路由：`/api/v1/alerts`、`/api/v1/webhooks/*`、`/api/v1/alert-correlation/*`、`/api/v1/alert-noise/*`、`/api/v1/alert-auto-response/*`。

## 3. 处理规则 / 状态机

- Webhook 入口公开，仅 IP 过滤 + 限流 + 签名校验；适配器先归一成标准告警。
- 去重按 `source + 触发器 + 对象` 指纹；恢复事件按 external_id/source+host 自动解决。
- 贴 CI：Zabbix 告警用 `metadata.zabbix_hostid` 调 cipipe `resolve(source='zabbix')`，写 `ci_id/org_id`；解析不到不丢，留在未关联。
- 关联分组：时间窗 + 同设备 + 关键词打分；组内根因由 `is_root` 标记。
- 状态机：`open → confirmed → resolved → closed`；确认/解决/关闭只改组状态，不重写原始告警。
- 取证包：拓扑/日志/变更摘要 + warnings；指标未接入时明确留空，不造假。

## 4. 依赖

- cipipe：`resolve` 贴 CI、`chain/impact` 拓扑、`audit` 变更。
- monitor：ES 日志证据（`logEvidenceService`）摘要。
- ai：RCA、根因分析。
- servers：自动响应/修复时通过命令通道执行（审批在各自链路）。
- repositories：`alertRepository` 的 12 个子仓储。

## 5. 已知的坑与不要照抄的地方

- 不要按 IP/名字猜设备归属；Zabbix hostid 去 cipipe `source_object` 才是唯一判据。
- 历史 iTop OQL 不支持 `IS NULL`；现在统一走 cipipe 原生接口，旧 OQL 只用于读历史数据。
- 组状态列有 CHECK 约束；新增状态必须走迁移，不能只改代码。
- 取证包不能存原始大日志，只存引用/命中数/脱敏摘要；指标未接入不要填 0。
- 大屏/列表接口有 limit 上限（如 500 告警），计数可能被截断，不要在报告里当成全量。
- `/alerts` 列表与详情按登录用户的 `user_org` 收窄：非平台管理员看不到其他组织（以及未归属组织）的告警；平台管理员不过滤。
