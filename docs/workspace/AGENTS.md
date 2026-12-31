# 工作区规则（AI 入口）

工作区根：`/Users/kongyan/AI_Project`（无日期层；历史文档中的旧路径按此解读）。
- 稳定事实（项目/仓库/环境/口径）：`docs/agent-state/PROJECT_BRIEF.md`
- 动态状态（锁/版本/健康/最近任务）：`HANDOFF.md`
- 省 token 与交付规范：`docs/agent-state/TOKEN_PLAYBOOK.md`

## 新会话启动
1. 读 `docs/agent-state/PROJECT_BRIEF.md` + `HANDOFF.md`。
2. 再读本次任务的 handoff 与回执（`docs/handoffs/<task_id>.md`、`docs/receipts/<task_id>.md`）；任务状态用 `docs/agent-state/check_status.py <task_id>` 取单条。
3. 只读任务相关文件：先 `grep/glob` 再按行 `read`；不整读历史归档、大设计、日志、MEMORY.md。
4. 一个会话一个任务；上下文约 60–70% 或 ~30 轮工具调用后写短交接换会话。

## 协作协议（DSH ⇄ OC ⇄ Hermes）
| 角色 | 职责 |
|---|---|
| DSH | 设计/研究/验收；写 handoff 与门禁；不读 OC subsession |
| OC | 唯一实现方；读 handoff、拆 sub、实现、汇总回执；不外传 sub 会话 ID |
| Hermes | 发任务/查状态/回收结果；不做编码判断、不拆 sub |
| TUI | 人工窗口，不是通信通道 |

- 唯一事实源：任务状态 `docs/agent-state/tasks.json`；handoff `docs/handoffs/<task_id>.md`；回执 `docs/receipts/<task_id>.md`；目录/脚本见 `docs/README.md`。
- OC 以服务模式（`opencode serve`）运行，DSH/Hermes 经 HTTP/ACP 通信，不驱动 TUI；同一 session 只允许一方发 prompt（否则 409）。
- **模型固定（2026-12-31 用户要求）**：发给 OC 的会话/子会话**必须使用 opencode-go 的 DeepSeek V4.1 Flash 1214**（显式 model=`opencode-go/deepseek-v4.1-flash`），**禁止 GLM 模型**；opencode-go server default 是 glm-5.3，**禁止依赖默认模型**，派单必须显式指定 model。
- handoff 必含：task_id/版本、目标与非目标、接口与行为契约、允许改的文件、定向测试 + 提交前 gate 命令、已知风险、待确认问题（短结构见 TOKEN_PLAYBOOK §2）。
- OC 开工前回写"理解确认"（范围/拆分/歧义/预计改动），DSH 确认后大规模实现；完成后写回执（模板见 TOKEN_PLAYBOOK §7）。
- 验证：OC 提交前必须跑 `.ops-secrets/prepush-gate.sh cipipe|cpops`（含全量）；DSH 不重复跑全量，只做静态复核 + 部署后 live/抽检。对外契约/安全边界/跨模块接口必须回 DSH；纯内部小修可 `OC-only` 闭环。
- 禁止：Hermes 传设计上下文/拆 sub；DSH 读 OC subsession 或绕过 handoff 扩大范围；OC 绕过 handoff 扩大范围或暴露 sub ID。

## git / 发布
- 本地 macOS 先落地：实现+验证 → 升版本 → commit/tag → 推远端 → 部署 116 → 冒烟。服务器只构建/运行，临时热修必须回本地重做。
- 默认只发布并行=开发环境；**非用户明确要求不动 rc、不打 tag、不发 Release**。
- tag（`kkv-*`）与服务器 `10.0.1.116` 是全局互斥资源：操作前在 `HANDOFF.md` 登记占用。
- 开工核对各仓库 `git status` 与 HANDOFF 基线；脏且无归属 → 停手问用户，不猜、不清理（禁 `checkout --`/`reset --hard`/`clean`）。谁改谁提交；提交前凭据扫描。
- 报告必须给出：版本、commit、推送结果、服务器验证证据；未完成不得称"已发布"。

## 安全 / 操作铁律
- 不在源码/文档/日志/聊天写明文口令；不打印密钥；生产凭据只在环境读取。
- 不要在未注入 `ENCRYPT_KEY` 的 `docker exec` 里 import app（会生成错误 `install.key` 破坏 install.json 解密）。
- 改 `.env` 后必须 `docker compose up -d`（`restart` 不重载 env）；删目录/镜像前核对容器 bind mount。
- iTop OQL：不支持 `IS NULL`；`status != 'x'` 会连 NULL 排除；IP 字段 `managementip`；同步过滤 obsolete/`__DUP_`。
- Oracle：MCP/node-oracledb 必须 Thick 客户端（Instant Client 23.26 + node 22.22.2）；破坏性操作前查执行计划与约束。
- 同步写库分批并让出 event loop；生产用 MariaDB，SQLite 仅回滚。
- 长期结论：`.workbuddy/memory/MEMORY.md`（20KB，按主题 grep 后读相关段，不默认整读；不进 Git，脱敏副本在 itops-fork/docs/workspace/）；过程日志 `.workbuddy/memory/2026-*.md`/旧 `.md.gz` 只追加，仅按需 zgrep。

## 称谓映射
- `itop`/`iTop` → `projects/iTop`；`aiops`/`aitop`/`aiop` → `projects/itops-fork`。
- `sync`/`资产治理单元` → 通常 `projects/cipipe`（旧 itop-sync 已由 cipipe 接管）。不确定先问。
- 子项目/分支/远端见 `PROJECT_BRIEF.md` §1。
