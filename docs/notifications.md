# Notifications

站内收件箱已接入 Task、Workspace、Execution，以及任务截止时间后台提醒。现有接口无需改变；NotificationKind 扩展为以下事件。

## API

所有接口需要 Bearer access token；只能操作自己的通知，其他人的通知返回 404。

| Method | Path | 用途 |
| --- | --- | --- |
| GET | /api/notifications | 按 ID 倒序分页，before、limit（默认 20，最大 100）、unread_only、kind |
| GET | /api/notifications/unread-count | data.unread_count |
| GET | /api/notifications/{notification_id} | 详情，不自动标记已读 |
| PUT | /api/notifications/{notification_id}/read | 标记已读，重复操作成功 |
| PUT | /api/notifications/read-all | 全部已读，返回 data.updated_count |
| DELETE | /api/notifications/{notification_id} | 软删除，再次操作返回 404 |

列表 data 是数组；下一页使用最后一项 id 作为 before，直到空数组。read_at=null 表示未读。查询不支持未定义参数。

## 事件与收件人

| kind | 收件人 |
| --- | --- |
| task_assigned / task_unassigned | 新／旧执行人 |
| task_review_assigned / task_review_unassigned | 新／旧验收人 |
| task_submitted | 当前验收人 |
| task_approved / task_changes_requested | 执行人 |
| task_cancelled / task_updated | 执行人、验收人 |
| workspace_invited | 邀请邮箱对应的已有账号 |
| workspace_invitation_revoked | 邀请邮箱对应的已有账号；包括角色或成员变更导致的自动撤销 |
| workspace_invitation_declined | 仍在 workspace 的邀请人、当前 owner |
| workspace_member_joined | 当前 owner；接受邀请时也通知仍在 workspace 的邀请人 |
| workspace_member_left | 当前 owner |
| workspace_member_removed | 被移除成员、当前 owner |
| workspace_role_changed | 角色分配或有效权限变更的成员，包括自定义角色权限变更 |
| workspace_ownership_transferred | 新、旧 owner |
| execution_completed / execution_failed / execution_cancelled | 独立执行通知仍有读取权限的发起人；任务执行通知仍可查看任务的发起人、执行人、验收人 |
| task_due_soon / task_overdue | 扫描时仍可查看任务的执行人、验收人 |

同一事件、同一类型、同一收件人只写一条。不向操作人自己发通知，系统事件 actor_id=null。任务普通事件不通知已退出 workspace 的成员；被移除通知是明确例外。附件变更不发通知。

邀请创建时邮箱没有对应账号，不生成站内通知，也不会在以后注册时回填；现有邀请邮件及个人邀请列表继续可用。

通知只保存 kind、actor_id、workspace_id、resource_type、resource_id 和时间等元数据，不复制任务标题、执行输出、反馈、密码、邀请 token 或加入码。前端根据 kind 显示文本。resource_type 为 task、workspace、workspace_invitation 或 execution；邀请资源 ID 是 invitation_id，可用于现有个人邀请 API。资源详情始终执行当前权限检查。退出 workspace 后历史通知仍保留，但不授予资源访问权限。

## 统一写入与事务

notification_writer::NotificationEvent 是公共基础写入实现；各业务生产者负责选择事件、资源与合法收件人，再传入已有 MongoDB ClientSession。写入使用 upsert 和唯一索引 (source_event_id, recipient_id, kind)，不覆盖已有通知的 read_at/deleted。audit_event_id 在数据库内关联原始审计事件，不在 API 中暴露。

Task 变更、Workspace 成员/角色/邀请变更、Execution 终态变更与通知同事务提交，任何失败整体回滚。批量创建任务的幂等重放不会重复通知。通知已读、删除、全部已读有审计 outbox；全部已读使用事务快照，新到达通知可能保持未读。

成员、角色、邀请和加入码的写入现在需要 MongoDB replica set 或 mongos。Standalone 返回 503 TRANSACTIONS_REQUIRED；事务竞争返回 409，客户端重新读取资源后重试。加入码操作本身不发送通知。

新增业务通知时扩展 NotificationKind、OpenAPI 和对应生产者，在业务事务内调用统一写入入口。不要在请求中另起后台任务发送，避免业务提交后进程退出而漏发。source_event_id 默认为审计 ID，邀请子事件加 invitation_id；截止时间提醒使用稳定的 task+deadline 逻辑事件 ID。

## 截止时间提醒

配置统一在 AppConfig.notification；启动应用时启动 notification_worker。

| 环境变量 | 默认值 | 范围 |
| --- | --- | --- |
| NOTIFICATION_POLL_INTERVAL_SECONDS | 60 | 5–3600 |
| NOTIFICATION_DUE_SOON_SECONDS | 86400 | 60–2592000 |
| NOTIFICATION_BATCH_SIZE | 100 | 1–1000，每轮每类提醒的最大任务数 |

- 未完成且未取消的任务进入提前提醒窗口后发送 task_due_soon；到期后发送 task_overdue。
- 已经逾期的任务直接发送逾期提醒，不补提前提醒。服务恢复后会扫描仍符合条件的任务，较大积压分轮处理。
- 同一个任务、截止时间、收件人和提醒类型最多一条；多实例共享唯一索引和任务事务标记。删除通知不会让提醒重新生成。
- 修改截止时间按新时间重新计算；清空截止时间、完成或取消任务后不再生成提醒。已经发送的通知作为历史记录保留。
- 重新分配会重新检查新收件人，原收件人不会因相同截止时间再次收到同类提醒。将日期改回已经提醒过的时间，也不会再次提醒同一收件人。
- 每次投递在事务内重新读取任务状态、截止时间及权限，并写入任务扫描标记。任务或成员并发变更会导致事务竞争，后续轮次重试。
- 无权限收件人会被跳过，本轮任务仍记录已检查；仅恢复权限不会回填同一轮提醒。重新分配或变更截止时间会重新检查。
- worker 出错输出日志并在下一轮继续；提醒记录 task.deadline_reminder 审计事件。无符合条件收件人时审计结果为 skipped。

## 用户通知偏好

GET /api/notifications/preferences 返回当前登录用户偏好；PUT 同路径全量替换，三个字段都必填，不接受重复或未知通知类型。

```json
{"in_app": true, "email": false, "disabled_kinds": []}
```

默认站内开启、邮件关闭。disabled_kinds 同时关闭对应类型的站内和邮件通知。偏好影响新事件，不隐藏以前收到的通知，不回填曾关闭的通知。邮件与站内独立，可以只收邮件。后台发送前再检查邮件偏好，关闭后尚未开始的邮件会跳过；已经开始的 SMTP 发送不能撤回。认证、重置密码和 Workspace 邀请邮件不受此偏好影响。

## SMTP 通知

复用 AppConfig.smtp 和现有 SMTP 配置。业务事务将 email_status=pending 写入通知文档，后台以 120 秒租约抢占，进程重启后可恢复，不依赖内存队列。发送使用当前已验证邮箱，发送前检查通知删除状态、当前偏好、租约。

默认最多尝试 8 次，失败按 60、120、240 秒等指数退避，最大间隔 1 小时。失败及回写错误记录日志，每次结果写 notification.email_delivery 审计。最终失败保留 email_status=failed；不无限重试。SMTP 接受邮件不代表最终送达收件箱。

SMTP 与 MongoDB 不能原子提交；SMTP 成功但状态回写失败时重试可能重复发送。每条通知使用固定 Message-ID，邮件服务是否去重取决于服务实现，不保证恰好一次。邮件是通用事件提示和资源 ID，不包含任务正文、附件、输出、邀请 token 或登录凭据；不创建前端页面。

## SSE 实时刷新

`GET /api/updates/stream` 使用 Bearer Authorization。连接就绪时发送 `ready`，之后通过 `update` 事件发送 `{"topic":"inbox"}` 等刷新提示。收件箱更新仅发送给通知收件人。可加 `workspace_id` 同时收到有权限的工作区更新。

浏览器使用 fetch 流读取 SSE。前端在短时间内合并同类更新，并重新查询当前可见的数据。连接关闭后重连并重新同步，断线期间使用定时刷新。服务端设置 X-Accel-Buffering: no，连接数用 NOTIFICATION_STREAM_MAX_CONNECTIONS 限制。

## 历史清理

默认通知内容保留 90 天（包括未读）；用户删除的内容保留最多 7 天，或达到总保留期时提前清理。配置更改会应用于已有数据。清理批量执行，跳过尚有审计 outbox 或待发送/发送中邮件的通知。

清理后移除 actor、workspace、资源引用、时间与投递状态等内容，仅保留 id、source_event_id、recipient_id、kind 和隐藏/清理标记作为去重记录。记录不可通过通知 API 读取，也不会因旧任务截止时间重新触发而恢复。最小去重记录目前长期保留，不等于整条文档物理删除；审计日志继续遵循自身保留策略。

| 环境变量 | 默认值 | 范围 |
| --- | --- | --- |
| NOTIFICATION_RETENTION_DAYS | 90 | 1–3650 |
| NOTIFICATION_DELETED_RETENTION_DAYS | 7 | 1–365 |
| NOTIFICATION_EMAIL_MAX_ATTEMPTS | 8 | 1–20 |
| NOTIFICATION_DELIVERY_POLL_SECONDS | 5 | 1–60 |
| NOTIFICATION_STREAM_MAX_CONNECTIONS | 128 | 1–10000，每个服务实例 |

以上参数统一在 AppConfig.notification，修改 .env 后重启生效。SMTP worker 和提醒/清理 worker 独立运行，慢速 SMTP 不阻塞截止时间扫描。

## 当前边界

已完成站内通知、通知偏好、SMTP 通知、SSE 和历史清理。/api/internal/notifications 仍是 planned，不允许客户端任意创建通知；现有业务通过统一事务入口生成通知。SSE 已满足单向刷新用途，此批不另加 WebSocket。

## PowerShell

使用收件人的 access token；创建任务的人通常不会收到自己的操作通知。

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $accessToken" }
$inbox = Invoke-RestMethod "$base/api/notifications?limit=20&unread_only=true" -Headers $headers
$inbox.data | Format-Table id, kind, resource_type, resource_id, actor_id, read_at
Invoke-RestMethod "$base/api/notifications/unread-count" -Headers $headers
Invoke-RestMethod "$base/api/notifications?kind=workspace_invited" -Headers $headers
Invoke-RestMethod "$base/api/notifications?kind=execution_failed" -Headers $headers
Invoke-RestMethod "$base/api/notifications?kind=task_due_soon" -Headers $headers
Invoke-RestMethod "$base/api/notifications?kind=task_overdue" -Headers $headers
if ($inbox.data.Count -gt 0) {
    $notificationId = $inbox.data[0].id
    Invoke-RestMethod "$base/api/notifications/$notificationId" -Headers $headers
    Invoke-RestMethod "$base/api/notifications/$notificationId/read" -Method Put -Headers $headers
    Invoke-RestMethod "$base/api/notifications/$notificationId" -Method Delete -Headers $headers
}
Invoke-RestMethod "$base/api/notifications/read-all" -Method Put -Headers $headers
```

手动观察提醒：将任务截止时间设为几分钟后，使用执行人或验收人账号查询 task_due_soon，待截止时间经过后查询 task_overdue。重复扫描、应用重启后同类提醒应只有一条。修改截止时间后按新的时间再提醒；取消任务后不再生成提醒。此处只提供手动操作说明，不会自动运行请求或创建测试数据。


## 偏好与 SSE 的 PowerShell 命令

以下只提供手动调用示例，没有自动执行请求或发送邮件。开启邮件后只对后续业务事件生效。

```powershell
Invoke-RestMethod "$base/api/notifications/preferences" -Headers $headers
$preferences = @{ in_app = $true; email = $true; disabled_kinds = @("task_updated") } | ConvertTo-Json -Compress
Invoke-RestMethod "$base/api/notifications/preferences" -Method Put -Headers $headers -ContentType "application/json" -Body $preferences
curl.exe -N -H "Authorization: Bearer $accessToken" "$base/api/updates/stream"
```

SSE 保持连接直到服务器关闭或按 Ctrl+C 中断。关闭通知邮件时，将完整偏好中的 email 改成 false 再 PUT。

草稿试运行（execution.mode=draft）不生成业务执行通知；正式执行通知规则不变。
# Inbox pagination

`GET /api/notifications?page=1&limit=5` returns `data.items` and `data.total`. `workspace_id`, `kind`, `read` and `period` (`day`, `week`, `month`) narrow the inbox before counting and paging. Omit `page` to use the existing `before` cursor and array response.
