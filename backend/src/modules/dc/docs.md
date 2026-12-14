# dc 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 数据中心/CMDB 视图：机房、机柜、U 位、设备、PDU/UPS、供电与线缆、关系图、下钻、资源统计。
- 既提供本地 DCIM 数据，也提供 cipipe CMDB 的只读门户与关系聚合。
- 不拥有资产真相：cipipe 是 CMDB 权威；本模块的 `dc_*` 表是机房/机柜/槽位等本地数据。

## 2. 数据模型与主要接口

- 本地表：`dc_rooms`、`dc_racks`、`dc_rack_slots`、`dc_pdus`、`dc_device_lifecycle`、`dc_power_panels`、`dc_power_feeds`、`dc_cables`、`dc_orgs`。
- 只读 CI 数据：通过 `core/cmdb` 查询 cipipe 兼容层，聚合为关系图/链路/资源统计。
- 主要路由：`/api/v1/dc/*`、`/dc-infrastructure/*`、`/api/v1/dc/ci-relations`、`/api/v1/dc/resource-stats`、`/api/v1/dc/hierarchy`、`/api/v1/dc/chain`。
- 缓存：`dc_report_cache` 保存资源统计/关系摘要/层级快照。

## 3. 处理规则 / 状态机

- U 位：分配/移位/移除需冲突检测（区间相交 409）、容量校验（超 U 数 400）、型号 u_height 继承、生命周期落库。
- 关系图：节点 key=`<class>:<name>`；边按父规则（host/db/rack/storage/network/uses）构建；VM 沿宿主→物理机继承机柜。
- 关系图节点补充 `monitored`（有 `zbx_hostid`）；健康格用它区分无监控主机。
- 资源统计按 org scope 过滤；ALL/单租户同一聚合口径；缓存 5–10 分钟。
- 机房/机柜删除有事务与 FK 约束；不要直接物理删 CI（cipipe 不物理删除）。

## 4. 依赖

- cipipe：CI/属性/关系/生命周期/组织，是资产唯一权威。
- monitor：Zabbix 可用性/指标、账单/覆盖率。
- alerts：告警贴 CI 后的活动告警。
- repositories：`dcRepository` 的机房/机柜/槽位/PDU/线缆等子仓储。
- frontend：`modules/dc`、`modules/cmdb-portal`。

## 5. 已知的坑与不要照抄的地方

- iTop 仅作为历史数据来源（`itop-import`）；代码不再对接 iTop REST，也不要新增这类依赖。
- 关系图 `所在机房` 边方向是 Rack→Location；反向映射会让机房层为空（已修）。
- 图节点很多，前端必须做聚合/截断，不要一次渲染上千格。
- `monitored` 只表示有没有 Zabbix hostid，不表示监控在线；在线状态看 `zbx_available`。
- 本地 `dc_*` 设备/槽位不是 cipipe 资产副本，不要把两者混成唯一口径。
- 组织映射先按 `dc_orgs.code ↔ cipipe Organization.code`，再退回名称；只按名称匹配会在组织改名后把机房错归默认组织。
- `/dc/hierarchy`、`/dc/ci-relations`、`/dc/resource-stats` 对非平台管理员按 `user_org` 收窄；多组织未选组织返回 403，不回退 ALL。
