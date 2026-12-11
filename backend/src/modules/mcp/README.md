# MCP 模块 (`mcp/`)

> **DDD 限界上下文**：MCP (Model Context Protocol) 工具协议
> **聚合根**：`Tool`、`ExternalServer`、`ApprovalTicket`
> **最后刷新**：2026-07-22

## 职责
MCP (Model Context Protocol) 工具协议管理：工具注册与发现、JSON-RPC 网关、外部 MCP Server 生命周期管理、安全门控、审批票据。

## 内部结构
```
mcp/
├── routes.ts              # 模块路由入口（透穿到 services/mcp/gateway.ts）
├── services/              # 23 业务服务（含 1 个测试文件，无 routes/ 子目录）
│   ├── gateway.ts          ← JSON-RPC + REST + SSE 主入口
│   ├── externalServerManager.ts
│   ├── securityGate.ts     ← 工具调用安全门（精简主类 178 行）
│   │   └── securityGate/   ← 10 个子模块（2026-07-21 v2.18 拆分，按 6 层架构）
│   │       ├── layer1ReadOnly.ts          (L1：只读模式 42 行)
│   │       ├── layer2Approval.ts         (L2：审批票据 131 行)
│   │       ├── layer3Injection.ts        (L3：Prompt Injection 52 行)
│   │       ├── layer4CredentialLeak.ts   (L4：凭证泄露 42 行)
│   │       ├── layer5Isolation.ts        (L5：上下文隔离 36 行)
│   │       ├── layer6Audit.ts            (L6：审计日志 77 行)
│   │       ├── orchestrator.ts           (check + checkOutput 6 层编排 105 行)
│   │       ├── patterns.ts               (INJECTION_PATTERNS + CREDENTIAL_PATTERNS 81 行)
│   │       ├── types.ts                  (类型 barrel 74 行)
│   │       └── index.ts                  (barrel export 37 行)
│   ├── toolRegistry.ts     ← 工具注册中心（从 core 能力注册表生成）
│   ├── toolSchema.ts       ← Zod → JSON Schema
│   ├── externalClient/     ← Stdio / SSE 传输适配
│   ├── gateway/            ← approvalFlow / routeRegistration / toolInvocation
│   └── toolDefinitions/    ← 启动注册（定义在 core/capabilities/builtins）
├── index.ts               # 模块导出
└── README.md
```

路由实现位于 `services/mcp/gateway.ts`，该文件是完整的 Express Router，包含所有 MCP 协议端点。

## API 端点（受保护，路径前缀 `/api/v1/mcp/*`）
- `GET  /api/v1/mcp/health`              健康检查
- `GET  /api/v1/mcp/manifest`            工具清单
- `POST /api/v1/mcp/call`                工具调用（REST）
- `POST /api/v1/mcp/rpc`                 JSON-RPC 2.0 入口
- `GET  /api/v1/mcp/sse`                 SSE 传输端点
- `POST /api/v1/mcp/message`             SSE 消息端点
- `GET  /api/v1/mcp/external/status`     外部服务器状态
- `POST /api/v1/mcp/external/register`   注册外部服务器
- `POST /api/v1/mcp/external/start/:id`  启动外部服务器
- `POST /api/v1/mcp/external/start`      启动所有外部服务器
- `POST /api/v1/mcp/external/stop/:id`   停止外部服务器
- `DELETE /api/v1/mcp/external/:id`      注销外部服务器
- `POST /api/v1/mcp/approval/create`     创建审批票据
- `POST /api/v1/mcp/approval/approve`    审批通过
- `GET  /api/v1/mcp/approval/:ticketId`  查询票据状态
- `GET  /api/v1/mcp/audit`               审计日志
- `GET  /api/v1/mcp/security/config`     安全门配置
- `GET  /api/v1/capabilities`             能力注册表只读列表（q/module/limit/offset）

> **路径前缀**：`backend/src/modules/_registry.ts` 第 80 行 `{ path: '/api/v1/mcp', router: mcpRoutes }` —— **注意 MCP 模块的 mount path 是 `/api/v1/mcp`，与 `ai/` 模块 routes.ts 第 22 行 `router.use('/mcp', mcpGateway)` 组合后在 `/api/v1/mcp/mcp/*` 形成双前缀路径，AI 内部使用此路径**。详见 [`backend/src/modules/ai/README.md`](../ai/README.md)。

## 审批门覆盖范围（2026-12-11 核对）

**覆盖的调用链**：

```
POST /api/v1/mcp/rpc | /message | /call
  → toolRegistry.invoke
    → Zod 校验 args
    → securityGate.check（L1 只读 → L2 审批 → L3 注入 → L5 隔离）
      → tool.handler → servers.executeCommand
```

`ssh.exec`（任意命令）与 `ssh.viewFile`（任意文件读取）声明 `requiresApproval=true`，L2 强制要求 `__approval_ticket`。票据现在同时绑定：

- `toolName`：票据只能用于创建时指定的工具；
- `userId`：只能由申请人本人使用；
- `argsHash`：SHA-256（稳定 JSON）绑定 `serverId + command` 等精确参数；
- 一次性：执行检查通过即消费，不能复用；
- 审批人必须是 `admin`，且不能批准自己的票据（`/approval/approve`）。

创建票据时必须提供将要执行的精确参数（服务端按工具 schema 归一化）：

```json
POST /api/v1/mcp/approval/create
{"toolName":"ssh.exec","reason":"重启前检查","args":{"serverId":"srv-1","command":"uptime"}}
```

审批通过后，JSON-RPC `tools/call` 的 `params` 顶层携带 `__approval_ticket`：

```json
{"name":"ssh.exec","arguments":{"serverId":"srv-1","command":"uptime"},"__approval_ticket":"mcp_approval_..."}
```

**不走审批、但只读的诊断工具**：`server.hostLoad`、`server.processes`、
`server.networkStatus`、`server.findLargeFiles`、`server.logs`、`server.services`。
它们只执行固定模板命令；所有用户可控参数在拼接前经过单引号转义（`capabilities/shellQuote.ts`），
因此不能通过 `; | && $() \`` 等字符把只读工具变成任意命令执行。

**明确不在 MCP 审批门内的通道**：

- `POST /api/v1/servers/:id/exec`：人工 REST 通道，要求 `admin/operator` 角色并写审计，不经过 MCP 票据；
- workflow provider `ssh-exec`（`modules/workflow/services/workflowProviderRegistry.ts`）：由工作流/修复审批链控制；
- `modules/auto` 的修复执行、`modules/servers` 的合规巡检等内部调用：各自属于人工/修复/巡检流程，不是 MCP 工具调用。

**已关闭的绕过**：旧 Agent 工具 `ssh-exec` / `view-file` 曾直接调用 `servers.executeCommand`，
绕过 MCP 安全门；现已停用（`modules/ai/services/agents/agentTools/sshTools.ts`），
Agent 只能通过 MCP 的 `ssh.exec` / `ssh.viewFile` 执行。

## 依赖关系
- 依赖 `services/mcp/` 下的 toolRegistry, securityGate, externalServerManager, gateway
- 被前端 `modules/mcp/` 通过 REST API 调用
- 可被外部 MCP 客户端（Claude Desktop、Cursor 等）通过 SSE/JSON-RPC 连接
