# ITOps 平台项目长期备注（workspace 级脱敏副本，2026-12-31 同步）

> 本文件是 `.workbuddy/memory/MEMORY.md` 的 Git 副本（脱敏）；冲突以本地权威版为准。
> 机械细节见本地 `.workbuddy/memory/MEMORY-details.md`；过程证据在本地 `.workbuddy/memory/`（旧日志 `.md.gz`，近期 `.md`）与 `archive/`。
> 每次动手前先读根 `HANDOFF.md`：占用锁、git 基线、版本。不要在本目录写明文凭据。

## 0. 铁律（违反必出事）
0. **变更之前先备份（用户 12-14 ES 治理明确，适用于所有 ES 治理变更）**：配置=cp 带时间戳；ES 模板/ILM/设置=GET 导出 JSON；**索引删除=SLM 快照先行且必须验证可恢复（删不可逆，配置备份救不了数据）**；cpops 配置=记录 extra_config 原值。每项独立备份点，禁止改完再补。
1. **本地 macOS 是代码唯一权威源**：10.0.1.116 只构建/运行/调试。发版=本地改+验证→升版本→commit→tag `kkv-<版本>`(HEAD 净)→分开推 main/tag→scp 逐文件+sleep1+双端 MD5→按 tag build→`up -d`→冒烟。提交前凭据扫描；汇报必含 tag/commit/GitHub/服务器版本/验证证据。
2. **git 是交接真值**：开工核对三仓库 status 与 HANDOFF 基线；脏仓库无归属→停手问用户。谁改谁提交。
3. **串行化**：tag 与服务器全局互斥，操作前 HANDOFF 登记占用；见占用只读/等待。
4. **别给一次性数据修正搭机制**：静态数据错就地改数据，代码只修真缺陷；新增抽象/配置/机制先问。
5. **不自建常驻机制**：只做被要求的改造，不自作主张加定时任务/守门脚本；验证用一次性脚本跑完即止。
6. **命名以当前采集为准**：BMC `SVR-MGMT-<带外IP>-<说明>`，OS `SVR-<hostname>-<备注>`；旧 `svr-iLo-*` / 小写 `svr-MGMT-*` 是脏数据。

## 1. 工作区 / 项目 / 称谓
- 根 `/Users/kongyan/AI_Project`（无日期层）；产出 `output/` + 根 3 份台账 CSV。
- `projects/itops-fork`=aiops（main→github.com:jolleykong/itops-agent-platform）；`projects/iTop`=iTop 定制（kk-dev）；`projects/cipipe`=CI 治理层（Py3.13 venv）；`projects/zabbixdashboard`=监控可视化（ky_explore→内网仓，不推 GitHub）。
- 称谓：`itop`→iTop；`aitop/aiop/aiops/aitops`→itops-fork；`sync`→cipipe（旧 itop-sync/cmdb-sync 已停用）。不确定先问。
- **目标态（12-09 定调）：iTop 退役，CMDB 完全由 cipipe 承接**。过渡态才是 iTop 纯 CMDB + cipipe 写入前治理层；新设计不得以 iTop 表结构为依据。详见 `output/架构定位总纲-2026-11-27.md`。
- **平台定位（12-10 定调）**：aiops、cipipe 是实验项目，**cpops（zabbixdashboard）是最终底座**、纯消费端。**cpops 除看板模块及其直接支撑外都是可替换区**，追平 aiops 代差是短期重点；设计文档**五份一套**在 `output/`，以总纲 **v3** §2.4/§2A 为准。DSH 出设计，OC 实现。
- **规划文档按交付对象分目录（12-11 整理）**：`output/给cpops/`（总纲、CI 关系展示、AI 运维闭环三份）、`output/给cipipe/`（集成模式定夺、租户统一实现说明）、`output/给aiops/`（aiops 平台设计、超融合展示 v3、多租户报告 scope、多租户菜单）、`output/通用/`（需求清单）。新设计文档按对象放对应目录；`output/` 根下其余是历史报告、脚本、数据，未动。
- **追平里程碑（12-10 晚定调）**：aiops 领先的能力全部进 cpops 待实现清单（总纲 §2A.3），"追平 aiops 基础能力和底座强度"是先于最终目标的里程碑（§2A.6）；P2b 结束即达成。通知渠道/配置管理/备份/伸缩排在里程碑之后。
- **cipipe 与 cpops 的关系（12-10 晚定夺）**：**不合并代码库，cipipe 做"可嵌入组件"**——同一镜像可单独部署也可进 cpops compose；租户共享主键不同步；不走进程内（API 是 `ThreadingHTTPServer`）；不用 submodule/subtree/符号链接，改引用（开发按路径、发版按镜像 tag）。切换时机默认=cpops 成为唯一平台后。**租户权威恒为 cipipe**（cpops 无自己的组织表，`user_org.org_id` 按值存 cipipe 的 ID，不跨库不同步）。见 `output/给cipipe/cipipe集成模式定夺-2026-12-10.md`。
- **cipipe 规则四层（12-11 定调，总体设计 v1）**：95 个判定点（R-01~R-95）分属**不变量（只改代码）/ 环境规则（规则集）/ 策略（配置中心）/ 人工决定（库）**，每条只属一层；规则页只展示 23 个，需按 `rules.py` 登记补全。干净环境重放的验收标准是"原始输入 + 导出的人工决定 = 现网关系"，须先登记服务器占用。已知死字段：模板规则 `needs_bmc` 定类时不读取。见 `output/给cipipe/cipipe总体设计-2026-12-11.md`。
- **界面风格权威源（12-14 定调）**：`VoltAgent/awesome-design-md`（MIT，134 个品牌 DESIGN.md）为唯一外部参考权威——权威的是 Stitch DESIGN.md **格式/方法论**（YAML 语义 token + 十节正文：色板角色/排版层级/Do's&Don'ts/响应式），**不照搬品牌视觉**；借同类气质（linear.app 近黑+四级表面+单一强调色、sentry/databricks/vercel/palantir 的 DevOps 密度），不抄色值与营销排版。本项目自建 `projects/zabbixdashboard/DESIGN.md` 作风格单一事实源（OpenCode 建），已拍板约定（#0E1013 纯色底/1px #262C36 描边分层/禁渐变发光呼吸动画/状态色四档/强调色<5%/圆角 8px/零 emoji）按权威格式归位、冲突时本项目约定优先。不克隆仓库、不引入 lint 链。见 `output/通用/界面风格权威源-design-md规范-2026-12-14.md`。
- 分工：DSH 维护 `.workbuddy/memory/` 与工作区交接文档；OC 读根 `AGENTS.md`（实体在 itops-fork/docs/workspace/），负责源码/项目文档。
- cipipe 运行时数据只在服务器 MariaDB；netobs/enrich/push 必须 `docker exec cipipe-api python -m cipipe.cli ...`，本地只改码，禁建本地运行库。

## 2. 环境与发版坑
- 服务器 10.0.1.116；expect `/tmp/sshrun.sh`、`/tmp/scprun.sh`（/tmp 会清理；建连过密触发 sshd 限流 5~10 分钟）。itops-fork 生产 `/opt/itops` 前端 8080；**restart 不换镜像，up -d 才换**。版本以 HANDOFF「当前版本」为准。
- PG 开发实例 itops-pg:5433（宿主 5432 是 Zabbix 系统 PG，不可动）。
- **tag 仓库级共享**：前端升版本跳过后端已用号；推 main 与 tag 分开（远端已有同名 tag 会整体拒绝）。
- aiops 前端本地 `node_modules` 不全，本地 tsc 报错是基线噪音；判据=服务器 `docker build -f docker/Dockerfile.frontend`（容器内 npm ci + tsc 全过）。
- **116 是临时主机（12-15 用户明确）→ 刻意不做部署自动化**：不要在 116 上投入 CI/CD、编排或常驻机制；发布用手工 runbook（干净目录切换 + `up -d --force-recreate`）+ 数据库备份回滚 + HANDOFF 串行化。代码权威仍在本地，116 可随时替换；备份/恢复与迁移可预演比自动化更重要。

## 3. 数据库 / 兼容层
- 生产全 MariaDB：aiops-mariadb（宿主 23306），库 `itop`/`aiops`/`cipipe`；backend 须接入 itop_default 才能按名解析。`DB_DRIVER=mysql`，后端 3001。
- **机柜缓存 `dc_rack_slots`**：看板只读；3.2.43 起 cmdb-sync 只刷元数据（`refreshRackMeta`）不增删槽位——iTop 位置变了缓存不跟随。根治需槽位键统一成设备名后重开 `reconcileRacks`（牵动电缆/PDU，单独排期）。
- SQLite 仅技术保留（`/app/data/app.db` 已清），**禁止当数据源**；本地 `var/snapshot-server.db` 只读不回推。查数一律 `docker exec aiops-mariadb mysql ...`。
- `network_devices.device_type` 白名单含 storage（v067）；v009 列级 CHECK 必须 `MODIFY COLUMN ... LONGTEXT DEFAULT 'unknown'` 抹掉再补表级约束。
- 兼容层=better-sqlite3 同形门面 + mysql2 worker_threads；方言坑见 details。
- **Atomics.wait 冻结 event loop**：两个远端同时 socket hang up=本端阻塞；循环同步写库超几十次分批(200)+批间 `setImmediate`；HTTP 只重试连接类+5xx（3 次退避）；`syncDriver.ts` 的 `Atomics.store` lost-wakeup 未修。

## 4. 命名 / 身份 / 治理判据
- **三层不合并（12-04 定则，identity.py）**：mgmt（BMC/iDRAC/iLO）、Hypervisor（ESXi）、OS（agent）是三个视角，serial/uuid 相同也**只能 runs_on 关联不能合并**。带 `hv_name` 只认 hypervisor CI，带 `SVR-MGMT-*` 只认带外 CI；同管理 IP 两个 Zabbix 主机→一个 mgmt CI；**不同管理 IP 绝不合并**（.117≠.107）。
- **分层判定兼容 str/list（12-04 事故）**：`Record.weak_ids` 值是字符串，逐字符迭代会让 `startswith("SVR-MGMT-")` 永不成立→层次隔离失效。已加 `identity._as_list()` + `record.display_name` 兜底 + 回归用例。
- **`source_object` 是"有没有人管"的唯一判据**：active 但 0 来源对象=从未采集/申报="老设备"。排查看板不准：①看板响应 vs iTop 同源；②cipipe `lifecycle_state` vs iTop `status`；③有无 `source_object`。
- **主名唯一写入口 `store.set_primary_name()`**；改主名须同步 `ci_attribute.name` 且 priority=1+pinned=1，否则 `_maybe_promote_name` 改回。VM：-VM 层与 OS 合并主名用 -VM；无 guest 层却保留 OS 名的 VS/VR=缺 VMware guest 监控信号。
- `_view_rank` 让 BMC 优先 proxy，`re_proxy_tpl` 须含 `Redis by Zabbix agent`。⚠️ web 规则编辑器把全量快照持久化在 `/data/rules.yaml` 覆盖代码默认值，改代码必须同步改该文件。SN 兜底不成立（obdb01 vs XEDPServer10 实证）。
- **改名传播**：`name_refresh.refresh_names` 按 object_key 只改 display_name+别名；API `POST /names/refresh` + `/recompute/full`（口令）；传 iTop 需 export/load 两次（Synchro 两阶段）。闭环：restart itop-sync→Job1 淘汰→itops 拉取→清 servers 残留（先备份）。
- **按名字认领要小心大小写**：MariaDB 默认 collation 下 `display_name='test'` 命中「TEST」，必须 `BINARY` 或先比 id。
- iTop Synchro 对象的 `status` 不可 REST 写（整条失败）；写多字段时一个字段被拒=整条失败。
- **冲突裁决（12-03）**：「忽略」只置 resolved=1 **不持久**（判重只认 resolved=0，下轮重插）；「裁决」=merge/split/suppress，suppress 写 `conflict_suppress` sha1 指纹（事实变了重报）。`rack_u_conflict` 裁决另写 `rack_u_decision`（唯一键 rack+device），push 按它执行：rack_ledger=清占用方 U 再写台账、rack_itop=台账该行不写 iTop。
- 带外 mgmt0：iTop 171 个接口有 MAC、`ipaddress` 全空——补 IP 不是建接口；`cipipe mgmtport report|sync` 已落 29 台，剩 120 台需人工台账。
- 架构边界（11-30 审计）：关系解析限本源（目标无映射丢边记 `unresolved_relations`；边归属首个声明源，缺席按 source_id 清、门禁通过才删）；多源输出当前只有 iTop 一个出口；鉴权单口令+`/data/audit.log`；web.py 66KB 单页模板刻意不拆。

## 4.5 机房 / 租户 / 报告 scope
- 归属链 `tenant → room → rack → U 位`，`source.room_id` 挂机房；room 是登记表，空机房必须存在；`rack.room` 旧自由文本只读，新口径 `rack.room_id`。
- 绑定唯一：一柜一源只能属一个机房；配置文件 `room:`/`tenant:` 只补空不覆盖人工绑定。`room check` 八条只报告不改。
- 现网：来广营(loc 7)=16 柜 182 设备 2 源；木樨园(loc 8)=3 柜 0 设备。
- **报告 scope（12-09 拍板）**：`ALL`（全体求和，管理视角）或 `具体企业`（org 过滤）。ALL 是**拉全量一次聚合**，不是逐租户求和；计数相加、占比分子分母各自求和再除、Top N 重 group by、唯一值去重。observer 可看 ALL，写操作永远带 org scope。设计见 `output/给aiops/多租户报告数据层scope设计-2026-12-09.md`。
- **身份/租户/组织模型（12-14 定案，概念层）**：租户=商业/隔离边界，组织=管理/归属边界，用户=认证主体，角色=功能权限（`user_roles→role_permissions`），Scope=数据权限（运行时算不落库）。**两条正交轴 + 一条包含链**：tenant 1─N org 1─N ci（`ci.tenant_id` 派生，位置优先）；`user_tenant` 定数据边界、`user_org` 定租户内精度（空=看租户全部组织，挂部分=只看那些，且组织必须属已绑租户否则无效）。多租户=切换看（X-Tenant-Id 单选），只有平台管理员 ALL 一屏聚合。数据权限作用点落 **org** 不落 tenant（cipipe raw CI 无 tenant_id，tenant 只做入口收敛）；报告 ALL 与账单 ALL（`billing_all_scope`）两套配置独立。底座核心=`resolve_scope()` 纯函数，禁止各接口各写租户判定。概念稿 `output/通用/身份与多租户产品底座设计-2026-12-14.md` + 实施稿 `租户与组织一致性方案-2026-12-14.md`。

## 5. iTop CMDB（过渡态，逐步退役）
- 3.3.0-1，/opt/itop，口令在 `/opt/itop/.env`；裁剪纯 CMDB（45→29 模块，kkv-3.1.0）。
- 数据模型定制只走 `docker/datamodel-prod/production.delta.xml` + `apply-datamodel.sh`；八条铁律写前必读 details。已建 `DBCluster` + `DBServer` 四个定制字段。
- 退役不占柜：obsolete 一律 `rack_id/rack_u_start/rack_u_end=0`；`stock` 保留；清完还要删 cipipe `rack_slot` 对应行否则 push 会挂回。
- REST 铁坑：`comment` 是 json_data 顶层参数；OQL 不支持 `IS NULL`，`status!='x'` 排除 NULL；IP 键 `managementip`；接口 `name` 在 `networkinterface`；空外键返回整数 0；OQL 无 LIMIT；`SELECT DatacenterDevice` 要 `WHERE finalclass != 'Server'`。
- 回写：`targets/itop.py`→`itop_load.py` 写 `synchro_data_*`→REST 触发 synchro_exec；对账键 `name`；`provision_ds.php` 未登记 attrs 强制 update=0；`ci_attribute.pinned` 挡覆盖。

## 6. CI 关系模型
- 两条链：位置链「机房→机柜→物理设备」（唯一占 U）；服务链「DBCluster→DBServer→Server 宿主」（不占 U）。DBServer 两父 `system_id`=宿主、`dbcluster_id`=集群。
- 集群派生（`dbclusters.py` REST upsert）：同监听地址跨≥2 宿主才建；回环/空跳过；全 Oracle→oracle-rac 否则 shared-listener；`DB-CLUSTER-<ip>`。当前 21 集群/95 实例。
- RAC 双节点判定在数据库层：gv$instance 报各节点 host_name；cipipe `_gv_instance_map`+`gv_runs_on`，aiops `zabbixDbMapService` TTL 5min 双向派生。坑：item 按 key_ 搜、lastvalue 不过 `_clean`；多宿主不能 `break` 只取第一条（rows 加 `hosts` 全量）。
- Hypervisor→Server 断链：`targets/itop.py` `_display_names_map` server_id 优先=关系边→BMC display_name→BMC alias；Synchro 两阶段 load 两次。
- 机柜链：rack.csv 机柜与 iTop 19 个 Rack 同名；cipipe `rackpos report|sync --csv`（SN>iLO IP>业务IP）；aiops 优先级结构化 U>description 正则>自动占位。
- 展开链：`ciChain.localHardwareParents(osName)` 按 BMC 名后缀反查，要求 `SVR-MGMT-IP-<业务名>`；后缀是型号则走数据修正（改名→export/load 两次→重启后端）。
- 应用服务（P5）：服务→宿主承载，服务→多库 uses（多对多不占 U，前端虚线）；iTop `AppService`+`AppServiceUsesDB`；缺真实服务清单。

## 7. Zabbix（7.4.16）
- API token 放 HTTP 头 `Authorization: Bearer`；线上 10.240.22.34 只能走 API；`host.get` 要显式 selectXxx。
- **inventory 写入权分工（12-01）**：官方模板保默认可升级，定制全放 `(ITOPS)` 克隆、host 只绑克隆（OS 445+mgmt 117，0 失败）；OS 克隆摘 serialno_a/model/vendor，mgmt 克隆摘 name/os/objectid。代价：换绑后 item 新对象、趋势断点，官方升级需重跑 clone+rebind。
- LLD host（ESXi/Guest）接口和模板被 API 硬锁，标签可手写且 LLD 只重写 `automatic=1`——跨平面关联只能靠标签；原型继承模板则 tags 只读。
- 网络设备/Unity/XtremIO/模板/LLD 坑见 details。

## 8. 前端 / 安全 / ES 治理（定论）

- 纯 2D Room2DView（3D 永久移除）；i18n `dcRoom3D`=机房看板、`cmdbTopology`=CMDB看板。
- 菜单四层：`navigation.ts` 静态定义 → `/settings/navigation` + `MENU_LAYOUT` 后端配置 → `menuLayout.ts` 合并 → `Layout.tsx` 渲染；配置只存顺序/名称/分组，图标与路由来自静态定义，缺失项自动补回。CMDB看板已移出侧栏（`/cmdb-topology`→`/workbench?tab=topology`）。
- 安全：凭证 AES-256-GCM（密钥与密文同库=已知弱点）；serverCommandAgent 可下发任意 shell；方向=监控走 Zabbix 只读零信任、AI 处置走受限账号+审批。**任何命令不经人审批不执行**；AI 生成命令两阶段（先人审批执行；剧本就位后默认选剧本、生成命令降为兜底）。
- 限流：`app.use(mod.path, rateLimiter, router)` 匹配 baseUrl+path；/dc、/cmdb-sync、/monitor、/topology 只读 6000/60s。
- 前端零碎：axios 拦截器统一解包 `{success,data}`；`dc_rack_slots` 主键是 id 不是 slot_id；容器临时 JWT 用 JWT_SECRET+jsonwebtoken（users.id 是 TEXT 主键，漏 id→401）；剪贴板 copy 事件+clipboardData.setData 主降级+textarea execCommand 兜底。
- 权限判定单点：`backend/app/core/scope.py` 的 `resolve_scope()`（D1-D6、allows_org/as_org_param/mode/granted_orgs）；新接口用 `Scope = Depends(get_scope)`，不另造权限判定。
- CMDB UI 原型（12-14）：借产品逻辑不借演示数据/视觉；采纳 CI 双状态分离、作用域路径面包屑、影响分析"候选而非已发生"、风险评分权重可配、变更→告警→事件→工单→根因→审批时间线。详见 `output/给cpops/cpops-CMDB原型借鉴评估与扩展清单-2026-12-14.md`。
- ES 定位：cpops 是纯消费端（只读、零写操作）；采集与索引规划在集群/采集侧，cpops 登记期望态、对账、出偏差。凭据只在环境/会话内，不落盘。
- ES 字段事实：无通用 `level` 字段，各 family 用各自级别字段；错误口径 A（level）/B（ASA 报文）按源探测；networklog 的 `log.source.address.keyword` 才是真实设备 IP，`host.name` 是采集机名；`@timestamp` 是采集时间；`hits.total` 默认 1 万截断，计数用 `_count`。改口径前先核对源字段。
- ES 日志栈入口：`backend/app/services/elastic/client.py`、`elastic_service.py`、`es_insight.py`、`elastic_analysis.py`、`modules/elastic/routes.py`；前端 `EsStatsBoard`。
- 12-14 的 ES 实测/变更/执行记录（C1–C7、N1–N4、G1–G7、存储与重写试点等过程证据）已归档 `.workbuddy/memory/archive/2026-12-14-es-governance-notes.md.gz`；供给契约与治理设计在 `output/通用/`。

## 9. 协作约定（用户定，12-15）

- 不替 OC 管任务调度/拆分，它自己会分配子会话；给它的指令只写目标、设计文档路径、约束/红线、验收标准，不指定"先派谁、怎么分步"。
- 除用户明确要求外，不主动调用 opencode、不自动下发任务/发消息；只在用户点名时操作，且不干涉其内部调度。
- **与 OpenCode 协作约定（12-15 用户明确）**：不要替 OpenCode 管任务调度/拆分，它自己会分配 subsession。给它的指令只写目标、设计文档路径、约束/红线、验收标准；不要指定"先派谁、怎么分步派单"这类调度安排。

- **OpenCode 操作权限（12-15 用户明确）**：除用户明确要求外，不主动调用 opencode、不自动下发任务/发消息；只在用户点名时才操作，且不干涉其内部调度。
