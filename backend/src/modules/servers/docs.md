# servers 模块说明（给 AI 读）

## 1. 这个模块解决什么问题

- 管理服务器资产清单、分组、SSH 密钥、远程命令执行、信息/指标采集、合规扫描。
- 对外提供人工运维通道，也为 monitor/containers/network/MCP 提供执行与采集能力。
- 不是 CMDB 权威：资产真相在 cipipe；本模块的 `servers` 表是运行时/凭证/执行用途的本地副本。

## 2. 数据模型与主要接口

- `servers`：name/ip/hostname/status/group_id/conn_type/ssh_key_id/zabbix_hostid 等。
- `server_groups`、`ssh_keys`、`server_command_history`（执行审计）。
- `sshService/sshCommandExecutor.ts`：连接池、超时、输出截断 100KB、失败重试、命令历史。
- `sshService/sshComplianceService.ts`：合规检查项与结果。
- 主要路由：`/api/v1/servers/*`、`/api/v1/server-commands/*`、`/api/v1/server-groups/*`、`/api/v1/server-management/*`、`/api/v1/ssh-keys/*`。

## 3. 处理规则 / 状态机

- 路由写操作按角色：`admin/operator`；删除/密钥写通常要求 admin。
- `executeCommand` 是底层执行入口：会记录历史、更新 last_connected、失败返回结构化结果，不抛给调用方。
- 连接优先复用 `sshPool`；一次性 `sshKeyId` 连接不入池、用后关闭。
- 合规扫描只调用只读检查命令；信息/指标采集通过 serverInfoCollector。
- 审批不在此模块内：MCP `ssh.exec` 与 REST `/server-commands/:id/exec` 都走 securityGate 票据；workflow 命令通道有自己的审批节点。

## 4. 依赖

- repositories：`serverRepository`、`sshKeysRepo`、命令历史仓储。
- monitor：Zabbix 可用性/指标（zabbix_hostid）。
- containers/network：Docker host、SNMP 凭证、拓扑。
- mcp：`ssh.exec` / `ssh.viewFile` / 诊断工具 handler 调用本模块执行。

## 5. 已知的坑与不要照抄的地方

- `executeCommand` 接受字符串命令，调用方必须自行保证参数安全；只读诊断要转义/白名单，不能把用户输入直接拼 shell。
- 不要在 service 里假设“调用方已审批”；审批属于上层链路（REST 入口已强制校验 `server.command.exec` 票据）。
- 不要把 `servers` 当 CMDB 唯一清单：cipipe 退役/生命周期变化后，本地副本可能滞后。
- SSH 凭证只存引用/密文，不要在日志/响应里回传密码或私钥。
- 多次连续 SSH 操作注意连接池与 remote sshd 限流，避免短时间密集建连。
