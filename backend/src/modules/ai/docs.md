# ai 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 聚合 AI 能力：LLM 调用、Agent 执行、根因分析（RCA）、AI 修复、知识库、Copilot、AI 工作台。
- 负责把告警、日志、CMDB、任务等上下文组装给模型，并把结论落成建议/分析记录。
- 不拥有告警/CMDB/执行通道：这些仍由 alerts、cipipe/dc、servers/auto 负责。

## 2. 数据模型与主要接口

- `ai_models`：provider_type/api_base/model_id/api_key（密文）/enabled/last_test_status。
- `ai_remediations`：修复建议/诊断/风险等级/状态/执行结果；只保留建议与结果，不存原始大日志。
- `agent_executions`：agent_id/name/input_text/output_text/status/execution_time_ms/metadata。
- `ai_actions`：每次 MCP 工具调用一条（用户/能力/参数摘要/状态/耗时），AI 工作台与审计共用。
- 知识库/会话：`knowledge_*`、`chat_sessions` 等。
- 主要路由：`/api/v1/agents/*`、`/api/v1/ai-models/*`、`/api/v1/ai-remediations/*`、`/api/v1/root-cause-analysis/*`、`/api/v1/ai/workbench/*`。

## 3. 处理规则 / 流程

- RCA：按告警/CI 收集上下文（CMDB、ES 日志证据、任务/变更），输出结论、依据、建议；不直接改业务数据。
- AI 修复：建议 → 审批 → 执行 → 验证 → 回滚；执行属于 `auto`/workflow 链路，AI 模块不绕过审批。
- Agent：`agentCore` 先查旧 `agentToolRegistry`，再走 `agentMcpAdapter`；旧 `ssh-exec/view-file` 已停用，命令走 MCP。
- AI 工作台：`workbenchService` 只读聚合 `ai_actions`、`agent_executions`、`remediation_executions`、`ai_remediations` 四类来源。
- 成本/账单：`/cost-analysis` 仍是旧资源折算；驾驶舱账单由 monitor `billingService` 读 cipipe。

## 4. 依赖

- mcp：工具注册、安全门、审批、`ai_actions` 审计。
- alerts：告警与关联组、取证包。
- servers：SSH 执行通道（受审批约束）。
- monitor：ES 日志证据、Zabbix 指标、报告/账单。
- dc / cipipe：CMDB、拓扑、资源统计。
- LLM providers：Doubao/OpenAI/LocalAI 适配器；知识库 QAnything。

## 5. 已知的坑与不要照抄的地方

- 不要把 AI 做成 harness：业务能力应在各域登记，AI 只通过注册表/MCP 调用。
- 不要用 `agentMcpAdapter` 绕过安全门；它没有票据时 `ssh.exec` 会被拒绝，这是预期。
- 不要把完整 input_text/output_text 直接塞进工作台/接口；只返回截断摘要。
- 不要把 `agent_executions` / `remediation_executions` 再写入 `ai_actions`，否则工作台重复计数。
- AI 修复执行不要直接调 `servers.executeCommand` 绕过审批；现有修复链有自己的审批与回滚。
- `/ai-remediations/:id/approve` 只改记录状态；有暂停工作流时必须再调 `/api/v1/approvals/:id/approve` 才恢复执行。
- 工作流成功结束会把 `ai_remediations.status` 回写 `completed`；命令哈希不一致/多目标属于拒绝，节点会失败而不是成功。
