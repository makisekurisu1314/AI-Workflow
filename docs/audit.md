# Audit 基础设计

当前实现提供通用事件结构、请求上下文、业务文档内 outbox、持久重试及日志告警和受保护的状态接口。业务变更与成功事件在同一个 MongoDB 文档内原子保存。Workflow、凭据、节点注册、Execution 和 Task 写操作通过跨集合事务检查 Workspace 权限；Workspace 成员/角色/邀请更新和通知全部已读也使用事务，因此需要 replica set 或 sharded cluster；其他现有单文档流程支持 standalone MongoDB。

## 代码分层

| 文件 | 职责 |
| --- | --- |
| `src/modules/audit/domain.rs` | 事件结构、结果类型、事件名称常量 |
| `src/modules/audit/infrastructure/bson_models.rs` | 独立 AuditEventDocument、领域转换与 BSON 日期适配 |
| `src/modules/audit/application/audit.rs` | `AuditLog` 接口、当前上下文、统一写入及失败处理 |
| `src/modules/audit/api/audit.rs` | 请求上下文、请求拒绝和失败事件、响应 request ID |
| `src/modules/audit/infrastructure/mongo_audit_log.rs` | MongoDB 写入与索引 |

SMTP 使用 audit 接口。Repository 将成功事件与业务更新一起保存；service 和 HTTP 中间件通过本地持久队列记录邮件结果、拒绝和请求失败。

## 数据结构

新事件写入 `audit_events`，结构版本为 1。不提供旧审计集合迁移。

| 字段 | 含义 |
| --- | --- |
| `id` | 服务器生成的唯一不透明字符串；批量撤销使用批次 ID 与 Session ID 组合，具有唯一索引 |
| `schema_version` | 事件结构版本 |
| `occurred_at` | 事件创建时间，MongoDB BSON Date |
| `recorded_at` | Mongo 实现提交写入前记录的时间，BSON Date；不是数据库提交时间 |
| `action` | `core::audit::action` 中定义的稳定名称 |
| `actor.kind` / `actor.id` | anonymous、user 或 system；身份未验证时不把目标账号当作执行者 |
| `target.resource_type` / `target.id` | 被操作的 user、session、workflow 等资源 |
| `workspace_id` | 业务所属 Workspace；账号级操作为空 |
| `outcome` | success、denied、failure、skipped |
| `reason_code` | 稳定原因码，不存储底层数据库或 SMTP 错误全文 |
| `context.request_id` | 本次 HTTP 请求 ID |
| `context.correlation_id` | 跨请求业务关联 ID，例如邮件申请、发送与确认 |
| `context.method` / `context.route` | HTTP 方法与匹配的路由模板；不记录原始 URL 或 query |
| `context.peer_ip` | TCP 对端地址，可能是反向代理；不信任客户端提供的转发 IP 头 |
| `context.user_agent` | 去掉控制字符、最多 512 个字符；属于客户端提供的未验证信息 |
| `context.session_id` | 应用内部 Session ID，不是 access token 或 refresh token |
| `metadata` | 明确定义的字段，不接受任意请求 JSON |

当前 metadata 支持 operation、http_status、initiator、changed_fields、auth_method、email_purpose、job_id。资料修改只记录修改的字段名，不存储字段值。邮件事件区分 verification、reset、email_change、email_changed_notification。

不记录密码、密码 hash、Google ID token、access/refresh token、邮件 token 或 token hash、Cookie、Authorization、完整请求 body、完整邮件地址及邮件正文。

## 事件语义

| Action | 记录时机 |
| --- | --- |
| `user.registered` | 用户创建成功；Google 注册附带 auth_method |
| `auth.login` | Session 创建成功之后，auth_method 区分 password/google |
| `auth.refresh_rotated` | refresh hash 原子轮换完成；不表示后续 access token 一定签发成功 |
| `auth.session_revoked` | 撤销指定或当前 Session；无有效 Session 的 logout 为 skipped |
| `auth.sessions_revoked` | 用户的全部 Session 撤销完成 |
| `user.profile_updated` | 姓名更新完成 |
| `user.email_verified` / `user.password_reset` | 一次性邮件 token 消费成功 |
| `user.password_changed` / `user.google_linked` | 对应账号修改成功 |
| `user.email_change_requested` / `user.email_changed` | 新邮箱申请保存成功、或新邮箱确认完成 |
| `user.token_issued` | 验证或重置 token 保存成功，附带 purpose 和 correlation ID |
| `auth.reauthenticated` | 当前记录密码校验失败、身份不匹配及重新验证限流 |
| `email.queued` | 邮件进入进程内队列；被限流跳过时记录 skipped |
| `email.delivery` | SMTP 提交成功、失败或因账号状态而跳过 |
| `api.request` | 已登记账号路由返回 4xx/5xx；metadata.operation 表示请求的操作 |
| `workflow.created` / `workflow.updated` / `workflow.deleted` | Workflow 事务内保存成功事件；附带 workspace_id |

`email.delivery` 成功表示 SMTP 接受发送，不保证收件箱送达。后台邮件事件的 actor 为 system/email_worker，metadata.initiator 保留发起者。

请求结果和业务结果分开记录。例如密码已经更新，但后续 Session 数据库清理失败，可以同时出现 `user.password_changed: success` 和 `api.request: failure`，两者通过 request_id 关联，不把已发生的变更描述为未发生。

只有身份被验证后才设置用户 actor。未验证身份时，已查到的账号可以是 target，但不是 actor。普通 logout 通过有效 refresh Session 识别用户。

HTTP 请求 ID 由服务器生成，忽略外部传入的同名 ID，并在响应的 `X-Request-ID` 返回。成功的普通资料读取不逐条审计；拒绝和失败会记录。未知路由、未登记的其他业务路由、服务器之外的网络错误不属于当前审计覆盖范围。

## 邮件关联

注册验证及密码重置任务保存关联 ID 到一次性 token 的数据库记录中，成功消费时恢复它。邮箱修改申请也保存独立关联 ID，确认后发往旧邮箱的通知继承该 ID。

请求 ID 区分各次 HTTP 请求；correlation_id 串联整个流程；job_id 区分各封邮件。一次性 token 必须包含关联 ID，不再接受缺少该字段的旧记录。

## 持久投递与失败策略

用户、Session、Workflow 的变更在同一次 MongoDB 写入中追加 `_audit_outbox`。每个文档最多积压 256 条，满后拒绝继续变更，不裁剪事件。应用数据库使用 majority + journal 写入确认。批量撤销是逐文档原子操作，多个 Session 不是一个事务；Workflow 的 Workspace 写入与 Workflow 变更则在同一事务中；部分成功时，各已变更文档仍保留对应事件。

后台 worker 扫描 users、refresh_sessions、workflows、workspaces、node_types、credentials、executions、tasks 和 audit_outbox，以事件 id 幂等 upsert 到 audit_events，确认成功后才移除源事件。失败持久保存 attempts、next_attempt_at 和固定原因码，指数退避并加入抖动，达到告警阈值后仍持续重试。确认删除失败也会重试；处理可能重复，最终集合中的同一事件 id 只有一条。存在积压的 Session 暂停 purge_at TTL，清空后恢复。

不关联业务文档的事件先写入 AUDIT_SPOOL_DIR 内 BSON 文件，flush/sync 后改名；后台转存 MongoDB audit_outbox，确认后才删除文件。重启会继续读取；超过 60 秒的完整临时文件也可恢复。损坏文件保留并告警。本地目录必须放在持久卷并限制访问；磁盘故障或文件写入失败仍可能造成这些独立事件丢失，此时输出固定错误和告警，不改变已经发生的业务结果。

最终 audit_events 暂时不可用不会撤销已提交的业务变更；源文档无法保存事件或容量耗尽时，业务写入失败。请求失败事件与已提交的业务成功事件可以同时存在，通过 request_id 关联。邮件发送队列仍是进程内队列，本设计的持久性仅覆盖审计事件，不保证 SMTP 任务跨重启恢复。

## 日志告警与状态接口

GET /api/internal/audit/status 使用独立的 Authorization: Bearer <AUDIT_MONITOR_TOKEN>，不接受用户 JWT。token 至少 32 字节；未配置或凭据无效返回 401。健康返回 200，异常返回 503；两者均为 {success:true,data:状态}，并设置 Cache-Control: no-store。

状态包含本地文件积压、数据库积压、最老事件等待秒数、最大重试次数、单文档积压、损坏文件数、扫描状态和进程计数器。数据库无法扫描时 database_pending 为 null，不当成零。scanned_at 和 last_delivery_at 使用 Unix 秒，后者为 0 表示尚无投递。计数器重启清零；delivered_total 是处理计数，不是跨实例唯一事件数。本接口反映当前实例及其看到的数据库队列；各实例本地 spool 需分别监控。

积压超量/超时、重试、损坏文件、扫描失败和 worker 心跳过期使状态异常。worker 向 stderr 输出 audit_alert，在异常开始、持续异常达到间隔和恢复时记录。进程完全退出无法自己写日志，部署监控应轮询本接口并处理连接失败。audit_worker_status 保存实例快照，24 小时后 TTL 清理；audit_events 不自动清理。

配置统一位于 AppConfig.audit，默认值见 .env.example：

| 配置 | 默认值 / 用途 |
| --- | --- |
| AUDIT_SPOOL_DIR | .audit-spool，持久文件目录 |
| AUDIT_POLL_INTERVAL_MS / AUDIT_BATCH_SIZE | 1000 / 100，轮询间隔与每轮每源批量 |
| AUDIT_RETRY_BASE_MS / AUDIT_RETRY_MAX_MS | 1000 / 60000，退避范围 |
| AUDIT_OPERATION_TIMEOUT_MS | 5000，单次数据库操作超时 |
| AUDIT_ALERT_PENDING_COUNT | 1000，积压告警阈值 |
| AUDIT_ALERT_OLDEST_SECONDS | 300，等待时间阈值及近期 spool 写入失败告警窗口 |
| AUDIT_ALERT_ATTEMPTS | 5，高重试告警阈值，不是丢弃上限 |
| AUDIT_ALERT_INTERVAL_SECONDS | 60，持续异常日志间隔 |
| AUDIT_MONITOR_TOKEN | 独立监控凭据，不写入日志或响应 |
| AUDIT_ALERT_WEBHOOK_URL | 留空；当前只使用日志告警和状态接口 |

当前没有审计编辑/删除 API。数据库防篡改权限、独立凭据、备份、归档、磁盘容量管理和保留期限仍需要部署及后续设计。

## 新业务如何接入

1. 在 core::audit::action 增加稳定名称，并在 service 确认身份、权限和上下文。
2. Repository 使用 audit_outbox::event/append 或 append_pipeline，将成功事件与业务更新一起保存，并使用 bounded 限制积压。新集合加入 SOURCES，建立相同索引。
3. 删除业务文档前必须先保留待投递事件，例如使用软删除；不能直接删除含 outbox 的文档。
4. 独立事件使用 audit::record；后台任务显式携带上下文，task-local 不自动传递给 spawn。
5. 新路由在 api::routes::audit::request_action 登记操作名，统一记录请求拒绝和失败。只扩展明确允许的 metadata 字段，不记录请求原文或秘密。

## MongoDB 查询示例

以下为 mongosh 查询，不是对外 API。

```javascript
db.audit_events.find({}).sort({ occurred_at: -1 }).limit(20)
db.audit_events.find({ "context.request_id": "请求ID" }).sort({ occurred_at: 1 })
db.audit_events.find({ "context.correlation_id": "关联ID" }).sort({ occurred_at: 1 })
db.audit_events.find({ "actor.id": "用户ID" }).sort({ occurred_at: -1 })
db.audit_events.find({ action: "api.request", "metadata.operation": "auth.login" }).sort({ occurred_at: -1 })
```

启动时建立事件 ID、请求 ID、关联 ID、执行者、目标资源、Workspace 和 action 的查询索引；不自动设置 TTL 或删除旧记录。

## 并发撤销与索引恢复

logout 识别有效 refresh cookie 后，使用稳定 Session ID 撤销；仅 revoked_at 为空的文档写入撤销事件，重复撤销不重复产生状态变更审计。已经在识别之前完成轮换的旧 cookie 仍按无有效 Session 处理。

logout-all 在用户文档内原子更新 session_version 并保存 auth.sessions_revoked 事件。旧版本 Session 即使在清理之后插入也无法认证；读取新版本后发起的登录正常有效。物理清理只处理该次旧凭据版本，清理失败不会恢复已经失效的凭据。邮件 token 不受 session_version 影响。

创建用户、Google 绑定、确认邮箱修改和创建 Session 前确保相应索引存在。审计 worker 每轮先确保审计唯一索引与队列索引存在，失败则停止该轮投递并报告异常。已有重复数据时索引重建失败，不自动删除重复数据。运行中任意时刻 drop 数据库仍无法保证安全：删除可能发生在索引检查和写入之间。清空开发数据库应先停服务，再启动恢复全部索引。

Workspace 创建、修改和软删除使用 workspace.created、workspace.updated、workspace.deleted，附带 workspace_id；成功事件与业务文档原子保存。失败请求使用 api.request，metadata.operation 标明 Workspace 操作。

成员与角色事件包括 workspace.invitation_created、workspace.member_joined、workspace.member_removed、workspace.member_role_changed、workspace.role_created、workspace.role_updated、workspace.role_deleted。角色分配记录 role/previous_role，角色权限修改记录 permissions/previous_permissions；它们是系统权限名称，不接受任意请求内容。邀请申请、SMTP 投递和接受通过 correlation_id 关联。相关记录与 Workspace 的 membership_version 更新一起原子保存。

加入码变更、邀请撤销和主动退出分别记录 workspace.join_code_changed、workspace.invitation_revoked、workspace.member_left。加入码事件只记录 reset/enable/disable 操作，不记录码值；邀请撤销关联原 correlation_id。这些变更使用 Workspace 版本条件并与 outbox 原子提交。

收件人拒绝邀请记录 workspace.invitation_declined。永久邀请在 accepted/declined/revoked 时保留终态并清除 token hash，状态变更与 outbox 原子提交；同一邀请的处理通过 correlation_id 关联。

画布变更使用 workflow.canvas_updated，target 指向节点或连线，metadata.workflow_id 指向所属 Workflow，metadata.operation 区分增删改；不记录节点 setting 内容。

自定义节点注册生命周期事件为 node_type.created、node_type.updated、node_type.published、node_type.disabled，target 为类型名称与版本、workspace_id 为归属 Workspace。node_types 加入持久审计 outbox 扫描，事件与定义变更在权限事务内原子提交，内容只记录变更字段名，不保存配置和执行请求内容。

凭据增改删动作 credential.created/updated/deleted 使用 credentials 集合内的事务 outbox，与密文变更同时提交。仅记录 ID、Workspace 和字段名，不记录 secret、nonce、ciphertext。失败请求继续由统一请求审计记录；执行引擎读取凭据时另记 credential.execution_authorized。

Workflow 发布动作 workflow.published 使用 Workflow 事务 outbox，与版本记录和历史凭据引用同时提交；metadata 增加 workflow_version 和 source_revision，快照正文不进入审计。

Task 的 task.created/assigned/submitted/approved/changes_requested/cancelled 事件与状态在事务中写入 tasks outbox。execution.started/completed/failed/cancelled 记录包含关联的 metadata.task_id；人工节点事件已移除。审计不保存任务成果、验收反馈或执行输入/输出正文。Task 创建、结束与 Workflow/Workspace 活跃任务计数，以及任务执行计数均原子提交。

任务资料修改记录 task.updated；附件上传/删除记录 task.attachment_added/deleted 并包含 metadata.attachment_id，二进制与 Task 元数据使用同一事务，事件仍保存在 tasks outbox。鉴权下载记录 task.attachment_access，通过通用审计持久队列投递。批量创建为每条任务生成独立事件 ID 并标记 operation=batch_create，复用请求上下文，不因幂等重试重复生成成功事件。task_attachments、task_batches 不额外持有 outbox，审计与任务同事务保存。不记录文件名、文件内容或文件摘要。


通知已读、全部已读、删除分别记录 notification.read、notification.read_all、notification.deleted；后台截止时间扫描记录 task.deadline_reminder，actor 为 system。业务通知与原业务事件同事务写入，内部 audit_event_id 关联原事件。

通知偏好保存记录 notification.preferences_updated，偏好文档内原子追加 outbox；SMTP 通知每次回写投递结果记录 notification.email_delivery，操作状态包括 sent、pending、failed、skipped。历史通知清理不会删除仍待投递的审计事件。

Workflow 统计及执行趋势记录 analytics.access，operation 分别为 statistics、execution_trend，并记录 Workspace 范围；不记录统计对象的输入输出数据。

节点表现查询记录 analytics.access，operation 为 node_performance，与 Workflow 统计和趋势共享权限过滤。节点时间戳随执行状态在原事务内保存。

草稿试运行创建记录 execution.test_started，包含 source_revision；后续执行状态沿用 execution 审计。快照与排队记录在同一事务保存，不产生 Workflow 发布事件。

草稿预测 POST /api/workflows/{workflow_id}/estimate 与执行对比 GET /api/executions/{instance_id}/analysis 使用 analytics.access，成功 operation 分别为 draft_estimate、execution_analysis；失败由 API 请求审计记录。每次新试运行的预测与执行记录及 execution.test_started outbox 在同一事务保存。输入、配置、凭据和节点输出不会写入预测访问审计。

未保存画布预估 POST /api/workspaces/{workspace_id}/canvas/estimate 的成功访问使用 analytics.access / canvas_estimate；失败沿用 API 请求审计。仅记录 Workspace 范围，不记录画布、设置、绑定、输入或凭据。响应 body.request_id 是客户端关联号，与服务端 X-Request-ID 审计关联号独立。

画布预估在提供 workflow_id 时仍使用 analytics.access / canvas_estimate，并记录该 Workflow ID。预估不会单独持久化预测 document，但访问审计仍会增长；当前 audit_events 没有自动 TTL 保留策略。


workflow.triggers_configured 记录触发器启用、暂停、切换版本、单节点配置/密钥轮换及授权失效自动暂停，outbox 位于 workflow_triggers；单节点变更 operation=configure_node，entry_node_id 标识目标。自动执行沿用 execution.started，operation 为 schedule/webhook，系统 actor 与 run_as initiator 分开记录；entry_node_id 标识入口，不记录 Webhook 密钥或输入。

手动整条路径重跑沿用 execution.started，operation=retry，metadata.retry_of 记录原执行 ID；target 指向新执行。快照、计数与审计 outbox 在同一入队事务写入，不记录输入与凭据。

workflow.version_restored 记录历史版本恢复到草稿，包含来源 workflow_version/source_revision 与 changed_fields；草稿更新和审计 outbox 同事务保存。失败请求由 API 审计记录，不记录画布内容或凭据。

OAuth 凭据变更使用现有事务 outbox：credential.oauth_connected、credential.oauth_refreshed、credential.oauth_reauth_required、credential.oauth_disconnected。事件不保存令牌、授权码或 PKCE verifier；请求审计沿用路由模板。

历史数据的 preview/archive 策略、持久目录、监控接口和归档后 API 行为见 [数据保留与归档](data-retention.md)。默认关闭，任务执行不自动清理。
# Workspace activity pagination

`GET /api/workspaces/{workspace_id}/activity?page=1&limit=9&type=all` returns `data.items` and `data.total`. The `type` filter accepts `all`, `workflows`, `executions`, `tasks`, `workspace`, or `credentials` and applies before paging audit records. Omitting `page` returns the recent workspace activity as an array.

`GET /api/updates/stream?workspace_id={workspace_id}` sends workspace and inbox refresh hints on one connection. Dashboard refreshes statistics on the `execution_finished` topic after a completion, failure, or cancellation is written to the audit log. The topic contains no execution payload. Clients re-read their current data after reconnecting.
