# ITOps 平台项目长期备注（workspace 级脱敏版，整理于 2026-11-30）

> **本文件是最新定论，历史日志 `.workbuddy/memory/2026-11-*.md`（append-only）只作证据链；两者冲突时以本文件为准。**
> 专项细节见 `MEMORY-details.md`。**本文件是脱敏版（进 Git）；真实凭据版在本地 `.workbuddy/memory/MEMORY.md`，不进 Git。**
> 每次动手前先读根 `HANDOFF.md`：占用锁、git 基线、服务器/tag 占用。

## 0. 铁律（违反必出事）
- **本地 macOS 是代码唯一权威源**；10.0.1.116 只构建/运行/调试。发版顺序：本地改+验证→升版本+commit+tag(`kkv-<版本>`,HEAD净)→推 GitHub→scp 逐文件+sleep1+双端 MD5→按 tag build+`up -d`+冒烟。提交前凭据扫描；汇报含 tag/commit/GitHub/服务器版本/验证证据。
- **git 是交接真值**：开工核对三仓库 status 与 HANDOFF 基线；脏仓库无归属声明→停手问用户，不清理不覆盖。谁改谁提交。
- **串行化**：tag 与服务器 10.0.1.116 全局互斥，操作前在 HANDOFF 登记占用；另一侧见占用只等待/只读。
- **别给一次性数据修正搭机制**（2026-11-30 用户否决）：静态数据的错就在静态数据里改（改台账/直接改数据），代码只修真逻辑缺陷；新增任何抽象/配置/机制先问。
- **命名以当前采集为准，不信旧记忆**：硬件/BMC 名一律 `SVR-MGMT-<带外IP>-<说明>`；旧 `svr-iLo-*`/小写 `svr-MGMT-*` 是脏数据（细节见 §4）。

## 1. 工作区与项目
- 唯一根 `/Users/kongyan/AI_Project`（无日期层；旧路径停用，历史日志按新路径解读）。
- 子项目：`projects/itops-fork`（aiops 平台，main→github.com:jolleykong/itops-agent-platform）、`projects/iTop`（CMDB 定制，kk-dev）、`projects/cipipe`（**CI 关系治理平台**，治理结果单向回写 iTop；Python 3.13 venv）。产出 `output/` + 根目录 3 份台账 CSV。
- 称谓：`itop`→iTop；`aitop/aiop/aiops/aitops`→itops-fork；`sync`/资产治理单元→cipipe（区分已停用的 itop-sync/cmdb-sync/sync.py）。不确定先问。
- **架构定位**：iTop=纯 CMDB/DB（只存数据+生命周期、不治理）；cipipe=写入前的治理层。治理必过 cipipe、写入单向、消费端只读 iTop、静态数据也是治理输入（不能绕过 cipipe 直写 iTop）。详见 `output/架构定位总纲-2026-11-27.md`。
- 双工具入口：WorkBuddy 读 `.workbuddy/memory/`；OpenCode 读根 `AGENTS.md`（软链实体在 itops-fork/docs/workspace/）。
- cipipe 发布例外：运行时数据只在服务器卷（容器内 `/data/cipipe.db`，2026-11-30 生产已迁 MariaDB 库 `cipipe`）；netobs/enrich/push 等数据操作必须在服务器容器内跑（`docker exec cipipe-api python -m cipipe.cli ...`），本地只改码+提交，禁止本地新建运行库。

## 2. 环境与当前版本
- 服务器 kksvr 10.0.1.116；expect `/tmp/sshrun.sh`+`/tmp/scprun.sh`（<redacted>；/tmp 会清理需重建；连续建连过多触发 sshd 限流等 5~10 分钟）。
- itops-fork 源码 `/root/kk/itops-agent-platform-main`，生产 `/opt/itops`，前端宿主 8080；**restart 不换镜像，up -d 才换**。build：`docker build -f docker/Dockerfile.backend(-frontend) -t itops-{backend,frontend}:kkv-<版本> .`（chown 2-3 分钟）。
- 当前版本：itops `kkv-3.2.17`，iTop `kkv-3.1.9`，cipipe `kkv-0.5.45`。
- PG 开发实例 itops-pg:5433（宿主 5432 是 Zabbix 系统 PG，不可动）。

## 3. 数据库与存储（2026-11-30 重大变更）
- **生产全 MariaDB**：统一实例 aiops-mariadb（宿主 23306），库 `itop`(凭据 <redacted>) + `cipipe`；容器挂 bridge+itop_default（alias aiops-mariadb），backend 需接入 itop_default 才能按名解析。`DB_DRIVER=mysql` 触发，tsx 直读 `/app/src`，端口 3001。
- **cipipe 治理库生产已是 MariaDB 的 `cipipe` 库**（不再是 SQLite；早期"独立 SQLite 库"结论作废）。本地 `var/snapshot-server.db` 只读快照、不回推。
- **SQLite 仅技术保留**：`/app/data/app.db` 2026-11-30 已**清空**（108 表数据全清+VACUUM，350MB→2MB，111 张表结构保留，servers=0），仅保留 SQLite 兼容能力，**不再含当前环境数据**。备份 `/root/app.db.bak-20261130`。以后**禁止把 app.db 当数据源**——查数据一律查 MariaDB（`docker exec aiops-mariadb mysql ...`）。
- MariaDB 兼容层：不改 1000+ 处 `db.prepare`，加 better-sqlite3 同形门面；mysql2 在 worker_threads，主线程 `receiveMessageOnPort`+`Atomics.wait`。方言坑：`sql` 保留字反引号/databases 表名/pragma_table_info/剥列级 REFERENCES/派生表补别名/相关子查询改聚合(无 LATERAL)/datetime→DATE_ADD/start of day→CURDATE/run().changes 需 `flags:['FOUND_ROWS']`。
- **Atomics.wait 冻结 event loop**：两个不同远端同时 socket hang up=本端 event loop 阻塞，别查远端。循环里同步 DB 写入超几十次必须分批(200)+批间 `await setImmediate`；HTTP 只重试连接类错误+5xx(3 次退避)。
- `syncDriver.ts` 的 `Atomics.store` 在 wait 之后有 lost-wakeup（每次查询可能白等 25ms，未修）。
- 限流 `app.use(mod.path, rateLimiter, router)`，匹配 `req.baseUrl+req.path`；/dc、/cmdb-sync、/monitor、/topology 只读 6000/60s。

## 4. 命名与身份（当前事实，别用旧名）
- **硬件/BMC 名**：一律 `SVR-MGMT-<带外IP>-<说明>`（大写 SVR）。旧 `svr-iLo-*` / 小写 `svr-MGMT-*` 是 11-24 一次性导入的脏数据，** aiops.servers 里仍可能有残留，但不是事实**。`-iLO` 命名只剩字符串巧合（如 `-Heilongjiang`）。
- OS 主机可见名 `SVR-<hostname>-<备注>`（如 `SVR-obdb01-196`、`SVR-zydb41`）；gv$instance 报的是裸主机名（`obdb01`/`zydb41`）。`osNameMatchesHost` 三规则：裸名相等 / 剥 `svr-` 前缀后剩余段等于或以 `host-` 开头 / 剥纯数字尾巴后相等（`obdb01-196`↔`obdb01`）。
- **改名传播**：`name_refresh.refresh_names` 按 object_key 找已有 CI，只改 display_name+别名、不碰关系/属性/身份（绕开 `_maybe_promote_name` 的 view_rank 护主名）；api POST `/names/refresh`+`/recompute/full`（口令管控），web 治理总览两个按钮。改名传播到 iTop 仍需 export-itop + load-itop **两次**（Synchro 两阶段：新建对象同轮对外键不可见）。
- **VM 命名统一（2026-11-30）**：-VM 层与 OS 合并的对象主名用 -VM（OS 已被吸收）；无 guest 层而保留 OS 名的 VS/VR 是「缺 VMware guest 监控」的信号，别强行造 -VM 名。改主名必须同步改 `ci_attribute.name` 并设 priority=1+pinned=1，否则 `_maybe_promote_name` 会因 priority 高被改回（单刷 display_name 无效）。
- **架构定位边界（2026-11-30 审计结论，别按不存在的架构设计）**：
  ① **多租户=规划未实现**：`Source` 只有 provider/scope/account，全代码无 tenant 实体，
  `domain=provider:scope:account` 是采集单位不是租户边界，全库共用一份 ci/alias/relation。
  ② **多源输出=只有 iTop 一个出口**：`targets/` 下只有 itop.py，固定 6 个 Synchro DS；
  加第二个 CMDB 要重写 target 层，不是加 adapter。
  ③ **关系解析限本源**：`reconcile` 用 `object_ci(source.id, key)` 解两端，目标在本源无
  映射则该边丢失（2026-11-30 起记入 `unresolved_relations` + 日志，不再静默）；边归属
  首个声明它的源（PK 不含 source_id），本轮缺席会按 source_id 清理（门禁通过才删）。
  ④ **主名唯一写入口**：`store.set_primary_name()` 同时写 ci.display_name 与
  ci_attribute.name；arbiter 不再裁决 name（否则两套名字漂移，曾 476/1056 不一致）。
  ⑤ **鉴权**：单口令（env→`/data/.admin_pass`→随机生成），所有受管操作写
  `/data/audit.log`（JSONL）；无用户体系/租户隔离。
  ⑥ **工程**：cli.py 已拆（cli.py/cli_cmds.py/cli_common.py）；web.py 是单页模板
  （66KB HTML/CSS/JS），刻意不拆——硬拆字符串边界易错、收益低。
- **VM 电源状态进 CMDB（2026-12-01）**：iTop `VirtualMachine.power_state`
  （running/stopped/suspended/unknown，delta 加的枚举 + details 展示项 + 中英标签）；
  数据源是 vCenter `runtime.powerState`，经 cipipe 属性 `power_state` 导出。
  DS `zbx-vms` 已登记该列（update=1/reconcile=0），staging 列 iTop 自动补。
  ⚠️ 100 台 VM（Hyper-V、agent 视角机）无该数据，落 unknown 是诚实的；delta 写法见 §5 铁律⑦⑧。
- **CM 关系 CSV 导出（2026-11-30）**：web 治理总览「导出 CM 关系 CSV（含历史）」按钮，POST `/export/cm-relations` 走 X-Cipipe-Pass 口令（AUTH_ONLY_PATHS：需鉴权但非写操作）；`cm_export.export_cm_relations_csv` 导关系边+两端CI详情（名称/类型/状态/IP/SN），含全部状态+孤立CI（rel_type=（无关系））。新增需鉴权的读接口时别塞 MUTATING_PATHS，用单独 AUTH_ONLY_PATHS 集合。
- **vCenter VM 采集已否决（0.5.26 已 revert）**：vCenter 源只采 DVS/DVPG；补 VM 采集暴露治理库重复空壳 CI，引入 19 个 strong_mismatch 冲突。先清理空壳 CI。
- **主名被监控视角抢占（2026-11-30 根治）**：`_view_rank` 须让 BMC 优先于 proxy，且 `re_proxy_tpl` 要含 `Redis by Zabbix agent`——否则 Redis 监控(host rank10)抢物理机主名成 DB-REDIS-*、BMC SNMPv3 含 SNMP 被降 proxy(40)，Server DS 产 Redis 名→iTop 缺硬件 Server。⚠️ web 规则编辑器把规则全量快照持久化在 `/data/rules.yaml` 覆盖代码默认值，改代码必须同步改该文件。实证 obdb01 的 BMC(10.240.0.32,SN821070505) 与 XEDPServer10(10.0.10.196,SN821065681) 是两台机器，SN 兜底不成立。
- **多视角 CI 防误下线**：同一 CI 可被物理机/Redis/BMC 多个 source_object 映射；`reconcile.ci_still_seen()` 检查本源本轮是否还有其他映射被 touch，有则 keep，避免单视角消失整台标 stale（2026-11-30 修）。
- **带外管理口 mgmt0**：iTop 171 个 `mgmt0` 物理接口早存在且带 MAC、`ipaddress` 全空——要补 IP 不是建接口。`cipipe mgmtport report|sync`（kkv-0.5.6）已落 29 台；剩 120 台后缀是型号/用途需人工台账。

## 5. iTop CMDB（10.0.1.116:8081）
- 3.3.0-1，栈 /opt/itop，口令只在 /opt/itop/.env；裁剪为纯 CMDB（45→29 模块，kkv-3.1.0），工具 `docker/tools/mkcrop.php`（须手写 selected_modules 跑 unattended-install.php，uid 33）。
- **数据模型定制铁律**：只走 `docker/datamodel-prod/production.delta.xml`+`docker/tools/apply-datamodel.sh`。①注释放文件尾（头注释让取根取到注释、`LoadDelta` 直接 return，编译照打 installed! 但模型没变，极隐蔽）；②根加 `load="strict"`；③新类 define 必须带 `_created_in`；④编译输出不要 grep 过滤；⑤"改 delta→编译→REST 回读"三步验完；⑥`AttributeEnum.<value>` 必须带 `<code>` 子节点；⑦给已有类改 presentation 必须带 `_delta` 标记（祖先 `_delta="merge"` + 新项 `_delta="define"`），漏了 strict 模式直接报错（显式报错，不是静默丢字段）；⑧枚举取值字典 key 是 `Class:<类>/Attribute:<属性>/Value:<取值>`，写成 `ENUM:...` 编译不报错但界面照旧生码（静默失效）。新类还需 `<methods/>`（缺了报 Missing unique tag、delta 整体不加载）；FunctionalCI 子类 org_id 必填；core/create 返回 key 是 `Class::id`；core/delete 强制 comment。
- 已建类：`DBCluster`(listener_ip/cluster_type/dbservers_list，继承 FunctionalCI 无 status) + `DBServer.dbcluster_id/dbcluster_name/db_topology/db_listener_ip`。
- REST：POST json_data；外键友好名 `_id_friendlyname`；不存在字段静默忽略；OQL 无 LIMIT；`SELECT DatacenterDevice` 含子类 Server 要 `WHERE finalclass != 'Server'`。**铁坑**：OQL 不支持 `IS NULL`；`status!='x'` 连 NULL 一起排除；IP 键是 `managementip`（写 `managementip_name` 静默忽略）；接口 `name` 在 `networkinterface` 表不在 `functionalci`；空外键 REST 返回整数 `0` 不是 `""`。
- itop-sync 改码三处同步：`/root/kk/iTop/docker/cmdb-sync`(构建源)、`/opt/itop/cmdb-sync`(部署+mount)、本地 projects/iTop；镜像内置 vc_sn_map.json 且保留 bind mount。行级错误看 `priv_sync_replica.status_last_error`；字段分表(name 在 functionalci、status 在叶表)。
- 回写链路：`targets/itop.py` 产行→`itop_load.py` 写 `synchro_data_*`→REST 触发 synchro_exec；对账键 `name`(大小写不敏感)；`provision_ds.php` 未登记 attrs 强制 update=0；`ci_attribute.pinned` 挡采集覆盖。DBServer status 是定制 active/inactive（无 obsolete）。

## 6. CI 关系模型与集群（2026-11-30 最新）
- **两条链并存**：位置链「机房→机柜→物理设备」（**唯一占机柜容量**）；服务链「DBCluster→DBServer 实例→Server 宿主」（不占容量）。DBServer 两个父：`system_id`=宿主、`dbcluster_id`=集群。一个节点多库=该 Server 下挂多个 DBServer，不是新层级。
- **集群派生**（cipipe `dbclusters.py`，REST upsert 不走 Synchro）：同监听地址**跨 ≥2 台宿主才建**（单机多库如水产 .22 四实例不建）；回环/空地址跳过；全 Oracle→oracle-rac 否则 shared-listener；命名 `DB-CLUSTER-<ip>`。
- **当前**：21 集群 / 95 实例进集群 / rac-member 95 / standalone 14 / local-only 2 / unknown 3（早期 10 集群/84 实例是旧值）。OBDB=`DB-CLUSTER-10.240.24.195`。
- **db_topology 枚举**：`rac-member/standalone/local-only/unknown`，优先级成员>占位宿主(unknown)>回环(local-only)>单点；unknown 必须在 local-only 前。
- **RAC 双节点判定关键**：答案在**数据库层**——Oracle by ODBC 模板 gv$instance item（`db.odbc.get[gv_instance_map,...]`，item 5712112/5712198）报各节点 host_name。SCAN IP 不在节点网卡、inventory.name 只记一个节点，单看 Zabbix host 字段只能得单宿主。cipipe connector `_gv_instance_map`+`gv_runs_on` 把 gv 节点经 idx+_pick_carrier 追加 runs_on。aiops 侧 `zabbixDbMapService` TTL 5min 消费同一 item 做 DBServer↔OsHost 双向派生。
- **gv$instance 两个坑**：item 按 name 搜含 `$`/括号匹配不到→必须 `search key_="gv_instance_map"`；lastvalue 过 `_clean` 会把逗号换空格破坏 JSON→直接 `str().strip()`。Zabbix 7.4 token 放 HTTP 头 `Authorization: Bearer <token>`（不是 body auth、不是 X-Auth-Token）。
- **多宿主派生修复**：`dbclusters.derive` 不能 `break` 只取第一条 runs_on（RAC 双节点会全落一台→误判单机多库）；rows 加 `hosts` 全量列表，`plan_clusters` 用 hosts 判跨机，host 保留主宿主。教训：**派生输入被截断时，分类逻辑再对也白搭**。
- **Hypervisor→Server 断链修复**：`targets/itop.py` 加 `_display_names_map`，`server_id` 优先级=关系边→ci.display_name(BMC)→ci_alias.display_name(BMC)；补 Server 行同源。Synchro 两阶段：新建 Server 对外键解析不可见，需 load 两次（16→30/37）。
- **机柜链**：用户 `Desktop/rack.csv`「机柜」列就是 iTop 19 个 Rack 名，一一同名无需映射。iTop `kkv-3.1.6` 在 DatacenterDevice 加 `rack_u_start/rack_u_end`（结构化）；cipipe `kkv-0.5.10` `rackpos report|sync --csv`（匹配 SN>iLO IP>业务IP）；aiops `kkv-3.2.13` 优先级结构化 U>description 正则>自动占位，高度统一 1U（`deviceHeightU()` 恒 1）。有柜 249/389。

- **展开链与硬件名后缀（2026-11-30）**：ciChain 的 `localHardwareParents(osName)` 按 BMC 名后缀反查硬件，要求 `SVR-MGMT-IP-<业务名>` 的后缀=业务名。若治理库硬件后缀是型号（如 obdb 的 `SVR-MGMT-10.240.0.32-obdb01`曾漏写进 iTop，iTop 只有另一台 `SVR-MGMT-10.0.10.196-XEDPServer10`，SN 不同），OsHost 就展开不到硬件。修法走数据：名称刷新→export-itop→load-itop 两次→重启后端同步，不写代码。
- **应用服务静态声明+uses 轴**（P5）：服务→宿主是承载，服务→多库是 uses 依赖（多对多、不占容量、前端虚线）。iTop `AppService`+`AppServiceUsesDB`；cipipe `appdeps report|sync`；声明文件放数据卷 /data/ledger/。临时数据已清，缺真实服务清单。详见 output/app-service-decl-2026-11-30.md。

## 7. Zabbix 终态（7.4.16，详见 MEMORY-details.md）
- API：Bearer token 放 HTTP 头 `Authorization`；线上 10.240.22.34。集中监控 Oracle 的 `{$ORACLE.HOST}` 多为 SCAN IP；ODBC 凭据在 item username/password（连接串不含），ODBC item SQL 在 params。
- 网络设备组 gid=31；token 在 credentials 表 `zabbix_api_token`，SNMP 团体 public 在 `snmp_credentials`。
- 顶部注意：查 Zabbix 主机/模板时，用 `host.get` 要带 `selectParentTemplates`/`selectTags`/`selectInventory`/`selectInterfaces` 才返回内容。

## 8. 前端机房看板（详见 MEMORY-details.md）
- 纯 2D Room2DView（3D 已永久移除）；i18n `dcRoom3D`=机房看板、`cmdbTopology`=CMDB看板。
- ciChainService 层级：机柜→Server→Hypervisor→VM(-VM)→VmOs→DBServer；`osHostChain` 的 parents=`localHardwareParents`（BMC 命名约定反查硬件 Server），children=DBServer（iTop system_id_friendlyname + gv$instance 派生）。
- axios 拦截器统一解包 `{success,data}`；`dc_rack_slots` 主键 id 不是 slot_id。
- Playwright(channel=chrome) 无头直测线上（/Users/kongyan/node_modules）；容器临时 JWT 用 JWT_SECRET+jsonwebtoken（users.id 是 TEXT 主键，漏 id→401）；临时账号测完删。
- 剪贴板（http 非安全上下文）：copy 事件+clipboardData.setData 主降级+textarea execCommand 兜底。
- 安全现状：凭证 AES-256-GCM（密钥与密文同库=弱点）；serverCommandAgent 可下发任意 shell；方向=监控走 Zabbix 只读零信任、AI 处置走白名单剧本+受限账号+审批。
