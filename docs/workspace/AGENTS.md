# 工作区交接说明（2026-11-27）

本目录是 ITOps / iTop CMDB / Zabbix 监控的开发与运维工作区：
`/Users/kongyan/AI_Project`
（2026-11-27 从 `/Users/kongyan/WorkBuddy/2026-11-13-17-09-26` 整体迁入；同日用户又将内容从
`AI_Project/2026-11-13-17-09-26` 上提一层，**本目录即最终工作区根，无日期层**。原 WorkBuddy 会话已归档。
历史文档与日志里出现的旧路径，一律按新路径解读。）

## 新会话启动（2026-12-30 起）

- **新会话第一件事**读 `docs/agent-state/PROJECT_BRIEF.md`（稳定项目上下文/环境/优先级/入口地图）与 `HANDOFF.md` 当前状态，再读本次任务 handoff/task；只读与任务相关的文件，不默认全仓扫描、不整读历史归档或大文档。规则见 `docs/agent-state/TOKEN_PLAYBOOK.md`。
- 一个会话一个任务；新主题新开会话；上下文约 60–70%、约 30 轮工具调用或任务交付后写短交接换会话。新会话不重读完整历史，只读 brief + 当前任务卡/相关文件。
- 读取与输出精简：先 grep/glob 再按行 read；日志/diff 取关键片段；测试按 T0/T1/T2 分级，同版本不重复跑；收尾回执 ≤30 行/2KB（commit/测试计数/未做风险）。

## 三层协作协议（DSH ⇄ OC ⇄ Hermes）

当前只有三个 agent 参与协作，**WorkBuddy 已停用，其角色由 DSH 完全取代**（历史文档中出现 WorkBuddy 的记述按归档处理，不再作为现行规则）。

| 角色 | 身份 | 职责 |
|---|---|---|
| **DSH** | 产品设计与验证方 | 写 handoff、定验收门禁、判断"是否忠实实现设计"；不读 OC subsession |
| **OC** | 唯一实现与 sub 编排中心 | 读 handoff、拆 sub、实现、汇总实现回执；不把 sub 会话 ID 给外部 |
| **Hermes** | 远程触发与状态查询方 | 发任务、查状态、回收结果；不做编码判断、不拆 sub |
| TUI | 人工窗口 | 人工看进度/干预用，**不是通信通道** |

- **唯一事实源**：任务状态 `docs/agent-state/tasks.json`；handoff `docs/handoffs/<task_id>.md`；实现回执 `docs/receipts/<task_id>.md`。目录说明见 `docs/README.md`。状态记录 `task_id -> handoff 版本 -> OC 主会话 -> sub 列表 -> 验收命令结果 -> DSH 验证状态`。
- **通信方式**：OC 以服务模式运行（`opencode serve` 或 `opencode acp`），保留 TUI 作为人工前端；Hermes 与 DSH 作为 client 通过 HTTP/ACP/MCP 与 OC 服务实例通信。**不允许 DSH/Hermes 直接驱动 OC 的 TUI。**
- **并发纪律**：同一 session 只允许一方发 prompt（并发第二方会收到 409）。权限请求/澄清问题只由一方处理，避免 TUI、Hermes、DSH 抢占同一 session。
- **handoff 必含**：task_id / 版本、目标与非目标、接口与行为契约、允许修改的文件范围、**测试范围（定向命令）与提交前 CI 等价门禁命令**（cipipe: `.ops-secrets/prepush-gate.sh cipipe`；cpops: `.ops-secrets/prepush-gate.sh cpops`）、已知风险、需要 OC 确认的问题。
- **OC 开工前回写"理解确认"**（实现范围、计划拆的 sub、歧义/阻塞、预计变更文件），DSH 确认或修正后才大规模实现。
- **OC 完成后输出"实现回执"**（task_id / handoff 版本、变更文件 + diff 摘要、各 sub 产出摘要、执行过的命令 + 退出码、验收结果、未决问题）。
- **验证规则**：OC 提交前必须跑通 CI 等价门禁（`.ops-secrets/prepush-gate.sh cipipe|cpops`，cipipe 用 `.ops-secrets/run-cipipe-tests-fast.sh` 跑全量；不再以“全量慢”跳过）；回执附实际计数/退出码/耗时。DSH 复核**不重复执行 OC 已通过的全量测试**：只跑静态门禁（ruff/check_docs 等）、看回执证据，部署后做 live/抽检验证。门禁失败把失败证据回 OC 修；涉及对外契约、安全边界、跨模块接口变更必须回 DSH 验证；OC 纯内部小修可闭环，但提交信息标注 `OC-only`。
- **测试与 CI 纪律**：迭代期只跑受影响/新增用例（T0），提交前跑一次全量+CI 等价 gate；**CI 报红当轮必须修完并补齐对应测试/fake 桩/schema 快照/docs，再进入下一任务**（常见：新增 `ensure_*` 步骤未更新 `tests/test_engine_loop.py` 假连接与 `docs/schema.sql`；归一/裁决改动未更新既有断言；mypy/覆盖率未跑）。同一 commit 已通过的测试不重复跑；快速测试见 `docs/agent-state/TOKEN_PLAYBOOK.md` §4（cipipe 36 用例 981s→12.5s，全量约 6 分钟）。
- **会话与进度**：每个任务用新的/短 OC 会话，不把多个任务塞进月长主会话；任务超过 5 分钟必须回一行进度（DSH→用户，OC→DSH），禁止长时间静默。
- **禁止**：Hermes 传大段设计上下文 / 拆 sub / 做编码质量判断；DSH 直接读 OC subsession 或绕过 handoff 让 OC 大改；OC 暴露 sub 会话 ID 或绕过 handoff 版本扩大范围；任何一方与 TUI 并发驱动同一 session。

## 交接板与 git 纪律

- **共享交接板**：根目录 `HANDOFF.md`（**不属于任何 git 仓库**，写它不会弄脏仓库）。开工第一步读它，确认占用锁、git 基线、服务器/tag 占用；收工/切换前更新它（当前 harness、时间、改了哪些文件、新 HEAD、下一步）。模板在文件内。
- **git 是交接真值**：开工先核对各仓库 `git status` 与 HANDOFF 基线。遇到脏仓库且 HANDOFF 未声明归属 → **停手问用户**，不猜、不清理、不 `checkout --` / `reset --hard` / `clean`。谁改的谁提交；提交前做凭据扫描。文档提交可不升版本，代码提交按下方发布纪律升版本+tag。
- **发布/服务器串行化**：tag（`kkv-*`）与服务器 `10.0.1.116` 是全局互斥资源。发布或上服务器操作前，必须在 HANDOFF 登记占用；另一方见到占用就只做本地只读工作或等待。不得两方同时切镜像、同时 scp、同时打同名 tag。
- **冲突即停**：任何不一致（HEAD 对不上、文件被对方改过、HANDOFF 时间戳异常）都先停下，向用户报告后再动。宁可多问一句，不覆盖对方工作。

## 记忆与文档入口

- **长期结论**：`.workbuddy/memory/MEMORY.md`（历史目录名，现由 DSH 维护）— 按主题收录部署、数据库兼容层、iTop、zbx2itop、Zabbix、机房看板、安全等结论与铁律。先读它。
- **过程日志**：`.workbuddy/memory/2026-11-*.md` — append-only，包含完整踩坑与证据链，不要覆写。
- **cipipe 治理史**：`projects/cipipe/docs/governance-log.md`
- **报告/导出**：`output/`；根目录 3 份机柜台账 CSV。
- DSH 使用 `.workbuddy/memory/`（历史路径）；OC 使用本文件作为入口，两者指向同一套事实源。
- 版本副本：工作区级文档的 Git 副本在 `projects/itops-fork/docs/workspace/`；其中 `MEMORY.md` 是脱敏版，本地 `.workbuddy/memory/MEMORY.md` 是真实版（含生产凭据，不进 Git）。根目录的本文件和 `2026-11-27.md` 是指向仓库副本的软链接。

## 子项目

| 目录 | 用途 | 分支 / 远端 |
|---|---|---|
| `projects/itops-fork` | aiops 平台后端与前端 | main → github.com:jolleykong/itops-agent-platform |
| `projects/iTop` | iTop 定制（纯 CMDB 裁剪、db 外置） | kk-dev |
| `projects/cipipe` | CI 治理与快照（Python 3.13 venv） | main |
| `projects/zabbixdashboard` | Zabbix 可视化监控巡检平台（Vue 3 + FastAPI），功能移植目标仓库；只推原仓库，不推 GitHub | ky_explore → git-inner.cpgroupcloud.com:devops/zabbixdashboard |

## 称谓映射与歧义处理

- `itop` / `iTop` → `projects/iTop`（iTop CMDB 定制）
- `aitop` / `aiop` / `aiops` / `aitops` 及相近叫法 → `projects/itops-fork`（aiops 平台）。注意与 `iTop` 仅一字之差，不要混为一谈。
- `sync` / `资产治理单元` → 通常指 `projects/cipipe`。但 `sync` 也可能指已被 cipipe 接管的旧 `itop-sync` / `cmdb-sync/sync.py`；itops-fork 内的 `cmdb-sync` 模块已于 3.3.16 删除。**不确定时必须先问用户确认，不得猜。**
- 用户临时用了陌生或不确定叫法 → 先用一句话回问确认对象，再动手。

## 操作纪律（摘要，完整版见 MEMORY.md）

1. **发布**：itops-backend/frontend、itop-sync、itop-web 每次改动必须升小版本 + 打 tag `kkv-<版本>` + 基于 tag 构建；提交前做凭据扫描。当前 itops 侧 `kkv-3.2.17`，iTop 侧 `kkv-3.1.7`，cipipe 侧 `kkv-0.5.27`（以根 `HANDOFF.md`「当前版本」为准，此处随发布同步更新）。
2. **切换镜像**：改 `/opt/{itops,itop}/docker-compose.yml` 的 image tag 后 `docker compose up -d`；`restart` 不换镜像；旧 compose 留 `.bak`。
3. **远程操作**：服务器 `10.0.1.116`，expect 脚本 `/tmp/sshrun.sh`、`/tmp/scprun.sh`（`/tmp` 会清理，需重建）；scp 逐文件传 + sleep 1 + 双端 MD5 校验。
4. **数据库兼容层**：生产用 MariaDB（`aiops` + `itop` 同实例），SQLite 仅回滚；循环里同步 DB 写入超几十次必须分批 + 批间让出 event loop，否则冻结 event loop 引发 `socket hang up`。
5. **iTop OQL**：不支持 `IS NULL`；`status != 'x'` 会连 NULL 一起排除；REST 的 IP 字段是 `managementip`。同步必须过滤 obsolete / `__DUP_` 退役对象。
6. **Oracle 访问**：MCP / node-oracledb 必须走 Thick 客户端（Instant Client 23.26 + node 22.22.2），Thin 不支持 10G/11G verifier 与 11g 协议；破坏性操作前必查 `DBA_HIST_SQL_PLAN` + `V$SQL_PLAN` + 约束关联。
7. **安全**：不要在源码、文档、日志里写明文口令；密钥与密文同库是已知弱点，生产凭证在生产环境读取。

## 环境提示

- 移动工作区后，`projects/cipipe/.venv` 中 7 个脚本会残留旧绝对路径（pip 系列 shebang、activate 系列、`pyvenv.cfg`），需批量替换后 venv 才可用。
- `projects/cipipe/scripts/kk-release.sh` 用 `$(BASH_SOURCE)` 动态定位，不依赖工作区位置。
-  conncheck：3 个 git 仓库（cipipe / iTop / itops-fork）移动前均干净，HEAD 分别为 `11de443`、`76879bb`、`f8c4137`。

## 工作流与代码权威源（2026-11-27 用户定调）

- **铁律：本地 macOS 先落地，服务器后验证。** `10.0.1.116` 只承担构建、运行、调试，不承担代码权威；不得把服务器上的临时改动当作最终产出，也不得在本地尚无提交/标签时先改服务器。
- 标准顺序：
  1. 本地实现 + 验证（lint/tsc/测试/凭据扫描）→ 升版本 → commit + tag → `git status` 干净且 tag 指向 HEAD。**这一步是本地可靠检查点。**
  2. 推送 commit 和 tag 到 GitHub，核对远端一致。
  3. 从本地已打 tag 的产物 scp/sync 到 `10.0.1.116`；逐文件传 + sleep 1 + 双端 MD5；保留旧 compose `.bak`。
  4. 服务器按 tag 构建镜像、`docker compose up -d`、冒烟/调试。
  5. 若调试产生代码变更，必须回到本地重做第 1-2 步再重新部署；服务器临时热修只用于定位，不进最终版本。
- cipipe 的运行时数据仍只在服务器卷；本地 `var/snapshot-server.db` 是只读排查快照，不回推，也不视为代码产出。
- 汇报必须给出：本地版本/tag、commit、GitHub 推送结果、服务器部署版本与验证证据；任一步未完成不得声称“已完成发布”。
