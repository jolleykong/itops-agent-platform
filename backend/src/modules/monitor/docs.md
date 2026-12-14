# monitor 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 提供监控与观测能力：Zabbix / Elasticsearch / Prometheus 查询、健康检查、自监控、大屏、报告、成本/账单。
- 负责把外部监控数据转成页面/报告需要的只读读模型，不负责告警处理与资产建模。
- 统一读模型包括资源利用率、日志证据、账单、主机↔CI 覆盖率。

## 2. 数据模型与主要接口

- 连接配置：`ZABBIX_URL` / `ES_URL` 在 settings；token/username/password 在 credentials（加密）。
- `dc_report_cache`：大屏/报告缓存键值（部分统计使用）；账单/覆盖率使用进程内短缓存。
- 主要路由：`/api/v1/dashboard/*`、`/api/v1/reports/*`、`/api/v1/monitor/zabbix/*`、`/api/v1/monitor/prometheus/*`、`/api/v1/monitor/elasticsearch/*`、`/api/v1/cost-analysis/*`。
- 读模型服务：`billingService`（账单）、`hostCoverageService`（Zabbix↔CI）、`logEvidenceService`（ES 摘要）、`resourceStatsService`（dc 侧统计）。

## 3. 处理规则 / 状态机

- Zabbix：JSON-RPC，优先 token，其次 username/password login；host.get 分页/单页上限由接口决定。
- ES 日志证据：强制 host.name + 时间窗过滤，只返回聚合/截断样本，默认 5s 超时、7 天留存窗口。
- 账单：只走 cipipe `/api/v1/billing/*`（0.11.5），参数 `date_from/date_to`，可选 `source=`（单源或逗号分隔）；60s 缓存按 org+source+时间窗隔离；facts 按 500 行分页直到短页，硬上限 2000。
- 按源视图：summary `by_source` 归一为 `bySource`（source_id/provider/account/region/currency/amount/rows）；占比只在同币种内计算，不跨币种相加。
- 源筛选先做 org 收窄再传 cipipe；空结果用 `/datasource` 区分“源存在但窗口内无账单”和“源不存在/无权”。
- 主机覆盖率：Zabbix hostid → cipipe `source_object` → `ci.org_id`；无映射进 gaps，不计入分母。
- 成本分析 `/cost-analysis` 仍是旧资源折算费率，不是账单口径。

## 4. 依赖

- cipipe：CMDB、账单、source_object。
- dc：CMDB 关系图、资源统计、报告缓存。
- alerts：活动告警/事件（大屏健康格）。
- containers/servers/network：采集数据。
- settings/credentials：连接配置与凭证引用。

## 5. 已知的坑与不要照抄的地方

- Zabbix 多实例时 hostid 可能冲突；映射必须带 source_id，不能只按 hostid 猜。
- ES 日志只做摘要，不要把原文全量拉进页面/LLM；留存期外的窗口会为空。
- 账单 facts 单页上限 500 且没有 total；不要只取一页就聚合。
- 多币种时 `bySource` 各币种独立，占比不能把 CNY/USD 加在一起；主币种只用于组织聚合图表。
- 未接入数据源时返回 `available:false + reason`，不要显示 0 假数据。
- 大屏健康格告警接口 limit=500，超过会少计；不要把截断后的数当全量。
