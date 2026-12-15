# ⚡ ITOps Agent Platform

AI 多 Agent 协作的智能运维平台：告警接入 → 关联降噪 → 诊断 → 审批 → 执行 → 验证闭环，同时提供 CMDB、机房看板、容器/虚拟化、网络设备、工作流与 MCP 工具网关。

- 当前版本：**3.3.16**（tag `kkv-3.3.16`）
- 许可证：MPL-2.0（见 [LICENSE](LICENSE)；2026-05-27 之前提交的代码为 MIT）

---

## 1. 定位

ITOps Agent Platform 面向企业内网运维：

- **告警与事件**：多来源 webhook 接入、指纹去重、关联分组、降噪、通知、AARS 自动响应。
- **AI 运维**：LLM 多模型、Agent、根因分析（RCA）、AI 修复建议、知识库、Copilot、AI 工作台。
- **CMDB 与资产**：统一从 **cipipe 原生接口**读取 CI、关系、生命周期与云账单；不再对接 iTop。
- **基础设施**：服务器/SSH、Docker 与虚拟机、Kubernetes、网络设备、机房机柜与拓扑。
- **自动化**：可视化工作流、定时任务、修复策略、自动伸缩、配置管理。

## 2. 技术栈

| 层     | 技术                                                                       |
| ------ | -------------------------------------------------------------------------- |
| 运行时 | Node.js **20.19.5**（见 `.nvmrc`）、TypeScript 5                           |
| 后端   | Express 4、better-sqlite3 / mysql2、Socket.IO 4、ssh2、dockerode、net-snmp |
| 前端   | React 18、Vite 5、Ant Design 5、Tailwind CSS 3、React Query、@xyflow/react |
| 数据库 | 生产 **MariaDB**；开发/测试 **SQLite**（`DB_DRIVER=sqlite` 默认）          |
| 部署   | Docker + Docker Compose + Nginx                                            |

## 3. 架构

### 3.1 分层（4A / DDD）

```
core/          技术架构层：能力注册表、CMDB 查询契约、通用能力
modules/       应用架构层：25 个模块目录（24 个业务模块 + linkage 后端横切）
  <module>/
    routes/    只做参数校验、鉴权、调 service、返回
    services/  业务规则与状态机
repositories/  数据架构层：SQL / 仓储
middleware/    auth、validation、rateLimit 等
shared/        共享类型、上下文与工具
```

业务规则（工作流状态机、告警处理、审批权限）放在 services，不在 routes 或 repository 硬编码。

### 3.2 模块清单

后端 `backend/src/modules/` 共 25 个目录：

| 模块                | 职责                                                     |
| ------------------- | -------------------------------------------------------- |
| `ai`                | LLM、Agent、RCA、知识库、Copilot、AI 修复、AI 工作台     |
| `alerts`            | 告警接入、关联、降噪、通知、AARS、取证包                 |
| `audit`             | 审计日志                                                 |
| `auth`              | JWT、RBAC、凭据加密                                      |
| `auto`              | 修复策略/执行、自动伸缩                                  |
| `backup`            | 备份、加密、恢复                                         |
| `change-management` | 变更记录与审批                                           |
| `cipipe`            | cipipe 只读代理、账单读模型、CMDB 原生查询 provider      |
| `config-management` | 配置模板、配置修复、Compose                              |
| `containers`        | Docker、虚拟机、快照/迁移                                |
| `database`          | 数据库连接管理                                           |
| `dc`                | 机房、机柜、U 位、电力、层级与关系图                     |
| `import-export`     | CSV/JSON 导入导出                                        |
| `infra`             | 基础设施与工具类接口                                     |
| `kubernetes`        | Kubernetes 集群、Pod、Node                               |
| `linkage`           | 巡检联动统计（仅后端）                                   |
| `mcp`               | MCP/JSON-RPC 网关、工具注册、securityGate、审批票据      |
| `monitor`           | 监控、大屏、报告、Zabbix/ES/Prometheus、账单、主机覆盖率 |
| `network`           | 网络设备、SNMP、拓扑、VNC                                |
| `notification`      | 通知渠道与模板                                           |
| `scripts`           | 脚本、终端、命令分发                                     |
| `servers`           | 服务器、SSH、命令通道、信息采集                          |
| `settings`          | 系统设置、数据源清单                                     |
| `tool-links`        | 工具箱链接                                               |
| `workflow`          | 工作流引擎、调度、队列、执行器                           |

前端 `frontend/src/modules/` 为对应的页面模块（含 `cmdb-portal` 等）。

### 3.3 能力注册表与 MCP 安全门

- 能力定义在 `core/capabilities/builtins/`（名称、入参 schema、风险级别、所需角色、审批标注）。
- `modules/mcp` 从注册表生成 MCP 工具，不手写工具清单。
- 调用链：gateway → `toolRegistry.invoke` → Zod 校验 → `securityGate.check` → handler → 审计。
- securityGate 分层：只读、审批票据、注入检测、凭证泄漏、上下文隔离、审计。
- 审批票据绑定 `toolName + userId + 参数 SHA-256`，一次性消费，admin 审批且禁止自批；REST 命令通道复用同一票据 Map（`server.command.exec`）。

### 3.4 工作流与 AI 修复

- `modules/workflow`：节点注册表、执行器、审批暂停/恢复、定时调度、队列。
- `modules/ai/services/remediation/`：AI 诊断 → 命令建议 → 生成「审批 → 执行 → 验证 → 回滚」工作流 → 回写 `ai_remediations` 状态。
- `modules/auto`：策略化修复（匹配、冷却、限流、验证、回滚、历史）。

### 3.5 CMDB 数据通路（cipipe 原生）

- 统一走 cipipe `/api/v1/cmdb/*` 与 `/api/v1/billing/*`。
- `modules/cipipe/services/cmdbQueryProvider.ts` 是唯一 CMDB provider（`cipipe-native`，读取 `/api/v1/cmdb/objects`，按 `total/count` 分页）。
- **iTop 兼容层、`cmdb-sync` 模块、`itopClient`、iTop 定时同步已删除**；`CMDB_PROVIDER` 仅迁移期兼容，代码不再据此选择实现。
- iTop 来源的历史数据与 `itop-import` 记录保留在数据库中，只作历史数据。
- 数据源清单与账单权限：非平台管理员只能看本人组织；多组织未选组织时返回 403。

## 4. 快速开始

### 4.1 本地开发

```bash
npm run install:all       # 安装 root/backend/frontend 依赖
npm run dev               # 同时启动后端 :3001 与前端 :3000
```

或用 Docker 开发环境：

```bash
cd local-dev && ./start-dev.sh    # Windows: start-dev.bat
```

### 4.2 构建

```bash
npm run build             # backend tsc + frontend vite build
```

### 4.3 测试与检查

```bash
cd backend && npm test    # vitest
cd frontend && npm test   # vitest
npm run check:arch        # 架构检查
npm run check:boundaries  # 跨模块 service import 登记检查
npm run check:deps        # dependency-cruiser
npm run check:circular    # 循环依赖
npm run format:check      # Prettier
```

### 4.4 Docker / 部署

```bash
npm run docker:build
npm run docker:up
./deploy.sh               # Windows: deploy.ps1
```

## 5. 环境变量

只列变量名与用途；值由部署环境注入，不写入仓库。

| 变量                                                                                                | 用途                                           |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `NODE_ENV`、`PORT`、`FRONTEND_URL`                                                                  | 运行环境、后端端口、前端地址                   |
| `DB_DRIVER`                                                                                         | `sqlite`（默认）/ `mysql`；`pg` 尚未启用       |
| `DATABASE_PATH`                                                                                     | SQLite 文件路径（`DB_DRIVER=sqlite`）          |
| `DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER`、`DB_PASSWORD`                                           | MariaDB 连接（`DB_DRIVER=mysql`）              |
| `DB_STATEMENT_TIMEOUT_MS`                                                                           | 单条 SQL 超时                                  |
| `JWT_SECRET`、`JWT_EXPIRES_IN`                                                                      | JWT 签名与有效期                               |
| `ENCRYPTION_SECRET`                                                                                 | 凭据静态加密密钥（未设置时由 JWT_SECRET 派生） |
| `ADMIN_INITIAL_PASSWORD`                                                                            | 初始管理员口令（仅首次初始化；登录后强制修改） |
| `CIPIPE_API_BASE`、`CIPIPE_API_TIMEOUT_MS`                                                          | cipipe 地址与超时                              |
| `CIPIPE_TOKEN`、`CIPIPE_PASS`、`CIPIPE_ADMIN_PASS`                                                  | cipipe 鉴权（Bearer 或 `X-Cipipe-Pass`）       |
| `CMDB_PROVIDER`                                                                                     | 迁移期兼容变量，已忽略（统一 cipipe-native）   |
| `WEBHOOK_VERIFY_ENABLED`、`WEBHOOK_SECRET`、`WEBHOOK_IP_WHITELIST`                                  | 告警 webhook 签名校验与 IP 白名单              |
| `RATE_LIMIT_MAX`、`RATE_LIMIT_WINDOW_MS`、`RATE_LIMIT_READ_MAX`、`RATE_LIMIT_WHITELIST`             | 限流                                           |
| `DOUBAO_API_KEY/API_BASE/MODEL`、`OPENAI_API_KEY/API_BASE/MODEL`、`LOCAL_AI_API_KEY/API_BASE/MODEL` | LLM 供应商（也可在设置页配置）                 |
| `ALERT_WEBHOOK_URL`、`ALERT_EMAIL_HOST/PORT/USER/PASS/TO`                                           | 告警外部通知                                   |
| `DATA_DIR`、`UPLOAD_DIR`、`COMPOSE_DATA_DIR`、`DOCKER_SOCKET`                                       | 数据/上传/Compose/Docker 路径                  |
| `BACKUP_CRON`、`BACKUP_ENCRYPTION_ENABLED`                                                          | 备份调度与加密                                 |
| `LOG_LEVEL`                                                                                         | 日志级别                                       |

Zabbix、Elasticsearch、AI 模型等多数集成在「系统设置」中维护，不必写环境变量。

## 6. 文档入口

| 入口                                           | 内容                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| [AGENTS.md](AGENTS.md)                         | AI 编程工具统一入口、项目铁律                                     |
| `.trae/rules/`                                 | architecture / frontend / testing / security / powershell 等规则  |
| `backend/src/modules/<module>/docs.md`         | 面向 AI 的模块说明（当前：ai、alerts、dc、mcp、monitor、servers） |
| `backend/src/modules/<module>/README.md`       | 各模块结构与接口                                                  |
| [docs/](docs/)                                 | 设计文档、迁移说明、工作区交接                                    |
| [docs/workspace/](docs/workspace/)             | 双 harness 协作协议、记忆与版本对齐                               |
| [ai-tool-configs/](ai-tool-configs/)           | 其他 AI 工具的派生配置模板（非源真相）                            |
| [项目愿景与社区共建.md](项目愿景与社区共建.md) | 项目愿景                                                          |

## 7. 已知限制

来自 2026-12-15 的内部审计（详见 `output/audit-aiops-2026-12-15.md`，不随仓库发布）：

- **租户维度**：`/servers` 的 `servers` 表没有 org 字段；告警关联组没有 `org_id`。这两个接口目前只能靠角色或后续 schema 解决。
- **命令审批**：workflow 的 `ssh-exec` provider 是否审批取决于工作流是否配置 approval 节点，尚无强制约束（待决策）。
- **类型债**：后端 `tsc --noEmit` 仍有 15 个既有错误（隐式 any、可选值收窄、旧模型字段缺失等）。
- **架构检查**：`check:arch` 仍有 5 个既有违规（dc 的 5 个 service 直接 import db）。
- **静默降级**：部分 CMDB 查询失败会返回空列表（ciChain、ciRelationGraph、dataSourceRegistry、workbench），页面可能显示为空；Dashboard 与顶栏计数失败时显示 0。
- **缓存/票据**：设备画像缓存按 IP；审批票据是进程内 Map，重启丢失、多实例不共享。
- **ES 兼容**：`hits.total` 按对象 `{value}` 读取，ES 6 的 number 形态不兼容。

## 8. 参与贡献

- 提交前读 [AGENTS.md](AGENTS.md) 与 `.trae/rules/`。
- 分支/PR 流程见 `.github/` 模板；CI 包含 lint、tsc、架构与依赖检查。
- 不要在源码、文档、日志里写明文口令或密钥。
