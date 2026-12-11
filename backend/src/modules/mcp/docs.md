# mcp 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 对外提供 MCP / JSON-RPC 工具网关，对内把各模块用例登记为统一能力。
- 负责工具清单、参数校验、安全门、审批票据、外部 MCP Server 生命周期、审计。
- 不负责具体业务执行：能力实现仍在各业务模块，MCP 只做协议与安全层。

## 2. 数据模型与主要接口

- 能力定义在 `core/capabilities/builtins`：name/title/description/inputSchema/riskLevel/requiredRole/module/tags/handlerRef。
- `modules/mcp/capabilities/handlers` 提供 handler 实现；`toolRegistry` 从能力注册表生成 MCP 工具。
- 审批票据在进程内 Map：ticketId/toolName/userId/argsHash/approved/usedAt。
- 路由：`/api/v1/mcp/{rpc,call,message,sse,manifest,health}`、`/api/v1/mcp/approval/*`、`/api/v1/capabilities`、`/api/v1/data-sources` 由 settings 模块提供。

## 3. 处理规则 / 审批门

- 调用链：gateway → `toolRegistry.invoke` → Zod 校验 → `securityGate.check` → handler → `ai_actions` 审计。
- 安全门 6 层：L1 只读、L2 审批、L3 注入、L5 隔离、执行、L4 输出凭证。
- `ssh.exec` / `ssh.viewFile` 需审批；票据绑定 toolName、userId、参数 SHA-256，一次性消费。
- REST 命令通道复用同一票据 Map：`toolName=server.command.exec`，绑定 `{serverId, command}`，仍需 admin 审批且禁止自批。
- `/approval/approve` 仅 admin，且不能批准自己的票据。
- 只读诊断命令必须转义用户参数；`ssh.exec` 等任意命令/任意文件读取不得绕过审批。
- 旧 Agent 工具 `ssh-exec` / `view-file` 已停用，Agent 只能走 MCP。

## 4. 依赖

- core：能力注册表、类型。
- repositories：`ai_actions` 审计、用户/工具数据。
- servers：SSH 命令执行。
- 各业务模块：告警、监控、容器、网络、K8s、数据库等能力实现。
- 外部 MCP Server：通过 `externalClient` / `externalServerManager` 接入。

## 5. 已知的坑与不要照抄的地方

- 不要在 `toolRegistry` 里重新手写工具清单；唯一来源是能力注册表。
- 票据是进程内状态，重启丢失、多实例不共享；不要把它当持久审批。
- 审批票据只能使用一次；执行失败或后续安全层拦截后需重新审批。
- `billing` 的解耦：MCP 不负责 cipipe 账单鉴权；`cipipeClient` 统一带 `CIPIPE_TOKEN`/`CIPIPE_PASS`。
- workflow provider `ssh-exec` 是 MCP 之外的独立命令通道；`POST /server-commands/:id/exec` 也必须带 `server.command.exec` 审批票据。
