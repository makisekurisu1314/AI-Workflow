# Workspace 任务

Task 是分配给员工的工作，Workflow 是自动处理步骤。Workflow 内没有人工节点。每个 Task 固定关联同 Workspace 的已发布 Workflow 版本，后续发布不会影响已有任务。

## 生命周期

`pending → in_progress → pending_review → completed`

负责人退回：`pending_review → changes_requested → in_progress → pending_review`。启动新执行进入 in_progress；执行成功仍保持 in_progress，员工提交后才进入 pending_review。退回后必须重新成功执行，不能复用上一次执行提交。管理员可取消未结束任务。

## 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | /api/workspaces/{workspace_id}/tasks | 创建并指定员工、验收人、版本、截止时间和优先级 |
| POST | /api/workspaces/{workspace_id}/tasks/batch | 向多名员工各创建一条任务，整批原子提交 |
| GET | /api/workspaces/{workspace_id}/tasks | before/limit 摘要列表，默认 20，最多 100 |
| GET | /api/tasks/my | 跨 Workspace 的我的任务，支持筛选与搜索 |
| GET | /api/tasks/{task_id} | 详情、附件及历次提交、审核记录 |
| PUT | /api/tasks/{task_id} | 修改标题、说明、截止时间和优先级 |
| POST | /api/tasks/{task_id}/attachments | 上传附件，返回更新后的 Task |
| GET | /api/tasks/{task_id}/attachments/{attachment_id} | 鉴权下载附件原始字节 |
| DELETE | /api/tasks/{task_id}/attachments/{attachment_id} | 删除未被提交引用的附件 |
| PUT | /api/tasks/{task_id}/assignment | 改派员工或验收人 |
| POST | /api/tasks/{task_id}/executions | 运行任务固定版本，返回 202 |
| GET | /api/tasks/{task_id}/executions | 该任务全部执行历史，before/limit 分页 |
| POST | /api/tasks/{task_id}/submit | 提交最新成功执行及成果说明 |
| POST | /api/tasks/{task_id}/review | approved=true 验收；false 退回，必须填写反馈 |
| POST | /api/tasks/{task_id}/cancel | 取消未结束任务 |

修改请求必须带 Task revision。启动还带 request_key 和可选 input；不接受自行指定版本。具体请求及返回结构以 [OpenAPI](openapi.yaml) 为准，完整命令在 [Shell 指南第 10 节](powershell-api-guide.md#10-执行任务提交与验收)。

## 权限

所有操作要求当前 Workspace 成员身份及 workflows.read。

- tasks.manage：创建、改派、取消并查看所有任务，默认 owner/admin。
- tasks.work：只执行、提交分配给自己的任务，默认 owner/admin/member。
- tasks.review：只验收指定自己负责的任务，默认 owner/admin/member。

员工与验收人必须不同且有对应权限。管理员不能代替员工提交或代替指定验收人验收；可以先改派。普通成员列表只显示自己的执行或验收任务。Task 执行详情和历史沿用此可见范围，Workflow 执行列表仅列独立执行。

员工运行任务不需要 workflows.execute；该权限仍控制一般 Workflow 执行。使用凭据的版本要求员工拥有 credentials.use，在创建/改派、启动及每个节点领取时复查。撤销权限不会撤回已发送的外部请求。

## 并发与边界

MongoDB 必须支持事务。一个 Task 同时最多一个活跃执行，每 Workspace 最多 100。request_key 在 Workflow + 启动者范围唯一，绑定 task_id/version/input；原请求重试返回原执行。409 后需重新读取状态；不要自动换 key 重试外部操作。

提交核对最新执行属于同 Task、Workspace、版本和当前员工，且状态 completed；失败、取消或他人的执行不能提交。revision 与事务保证并发提交、验收只有一次成功。最多保留 100 次提交，每次成果/反馈最多 8192 UTF-8 bytes。

改派/取消前必须结束或取消活跃执行。只更换验收人保留状态、提交和当前执行引用；更换员工（包括 pending_review）回到 pending，保留历史和附件并清空当前执行引用。旧未验收提交只作历史记录，新员工必须重新执行并提交。员工被移除不会封禁账号，任务可由管理员改派；验收人离开可换验收人。

未完成/未取消任务增加 Workflow/Workspace active_task_count，阻止删除；验收或取消原子释放计数。Execution 计数也在事务里维护。直接删数据库文档会破坏计数，不提供自动兼容或修复旧结构。

Task 写操作与 audit outbox 一起提交；execution.started 审计附 task_id，任务创建、改派、提交、验收、退回、取消各有事件。审计不包含成果正文、审核反馈、执行输入或输出。

当前成果支持文字说明、Execution 引用和附件 ID；任务分配、提交及验收通知见 [notifications.md](notifications.md)。

## 我的任务与筛选

`GET /api/tasks/my` 默认合并分配给自己、由自己验收的任务。即使是管理员，也不会在这里混入其他人的任务。已退出、已删除的 Workspace 和失去对应权限的任务不显示；可用 workspace_id 限定范围。

两个任务列表均支持以下参数，条件以 AND 组合：

| 参数 | 含义 |
| --- | --- |
| status | pending / in_progress / pending_review / changes_requested / completed / cancelled |
| priority | low / medium / high / urgent |
| overdue | true：当前逾期任务；false：非逾期，含已结束或无截止时间任务 |
| due_after / due_before | 截止时间的含边界范围，RFC 3339 日期；不包含无截止时间任务 |
| assigned_to | 员工用户 ID |
| reviewer_id | 验收人用户 ID |
| workflow_id | Workflow ID |
| role | assigned 查看自己执行的；reviewer 查看自己验收的；省略则不额外限制 |
| q | 标题或描述中的关键词，不区分大小写，按普通文本匹配，不执行正则表达式 |
| before / limit | 按 ID 倒序，下一页 before 使用本页最后一项 id；默认 20，最多 100 |

q 去除首尾空白，空字符串不限制搜索，最多 100 字符，不接受控制字符。分页先过滤权限，再收集结果，不会因为无权查看的任务占位而提前返回空页。不存在或不可访问的 workspace_id 在我的任务接口中返回空数组；Workspace 列表继续按原规则返回 403/404。切换筛选或搜索词时重置 before。

搜索使用字面子串匹配而非全文分词；MongoDB 查询预算为五秒，超时返回存储不可用错误，不返回不完整结果。API 返回 TaskSummary 数组，包含 workspace_id，详情继续使用任务详情接口。

## 截止时间与优先级

创建时 priority 可省略，默认 medium；due_at 可省略或 null。时间接受带时区的 RFC 3339 字符串，API 统一返回 UTC，数据库保存 BSON Date。可以填写过去的日期。截止时间早于当前时间且任务未 completed/cancelled 时，响应 overdue=true；不写入额外的逾期状态，也不自动取消或禁止提交。优先级只标记任务和用于筛选，不改变 Workflow 执行队列顺序。

PUT /api/tasks/{task_id} 要求 tasks.manage、当前 revision 和未结束任务；完整提交 title、description、priority，due_at 缺省或 null 会清空。允许在自动执行期间修改这些资料，修改增加 Task revision。已结束任务保持原资料。

## 附件

AppConfig.task.attachment_max_bytes 对应环境变量 TASK_ATTACHMENT_MAX_BYTES，默认 5242880（5 MiB），范围 1–8388608（8 MiB）。修改后重启 API。每 Task 最多保留 20 个附件，包括已提交文件。

上传使用 POST /api/tasks/{task_id}/attachments?revision=...&filename=...，filename 先 URL 编码。Content-Type 必须为 application/octet-stream，请求体是文件原始字节，不使用 multipart 或 JSON/base64。只接收非空文件，文件名最多 255 UTF-8 bytes、不能是路径或包含控制字符。成功返回 201 和最新 Task，其中 attachments 包含 id、filename、size、sha256、uploaded_by、uploaded_at。列表摘要不携带附件。

管理员或当前被分配员工可在 pending/in_progress/changes_requested 且没有活跃执行时上传。删除要求同样条件，员工仅能删自己上传的文件，管理员可删任意未提交文件。Task 有查看权限的人均可下载；下载仍要求当前登录及 Workspace 权限，不生成公共 URL，固定 attachment、application/octet-stream、nosniff 和 no-store。

提交请求可带 attachment_ids 数组，省略视为空；ID 必须来自当前 Task。只引用 ID，不重复保存文件。任何历史提交引用的文件都不可删除，即使该提交被退回，验收历史仍可追溯。附件不可原位覆盖，替换需要上传新文件。

MongoDB task_attachments 保存独立 BSON Binary，Task 保存元数据，避免将大文件塞进 Task 或列表结果。上传、删除与 Task revision、审计在同一事务提交，没有数据库外的临时文件。下载成功记录附件访问事件；文件内容和文件名不写入审计。任务终态保留附件，Workspace 软删除后按现有权限规则不可访问，不自动物理回收。

## 批量分配

POST /api/workspaces/{workspace_id}/tasks/batch 提供 workflow_id、workflow_version、title、description、priority、due_at、assignee_ids、reviewer_id、request_key。一次 1–25 位员工，不能重复，验收人不能包含在员工列表中。每人独立执行、提交和验收；不是多人共享同一个 Task，也不修改已有任务。

要求 tasks.manage；检查每位员工的当前成员身份、tasks.work、workflows.read 及必要的 credentials.use，并检查验收权限。整批事务保存所有任务、计数和每条独立审计；其中一个失败，整批不创建。相同 Workspace + 发起人 + request_key 重试相同规范化请求（员工顺序也相同），返回原任务 ID 的当前详情，不重复创建；内容变化返回 409。网络中断或事务冲突时保留原请求重试，勿更换 key。

应用尚未发布，不提供旧 Task 结构兼容。旧文档缺少 priority、attachments 或提交 attachment_ids 时需重建相关开发数据与活跃计数；本次不自动修改数据库。


任务分配、提交、验收及截止时间站内提醒已接入；后台扫描配置、去重及重新分配规则见 [notifications.md](notifications.md)。


## 成员离开后的交接

GET /api/workspaces/{workspace_id}/tasks?needs_handoff=true 需要 workflows.read 和 tasks.manage，返回未终结且员工或验收人已离开、缺少 workflows.read 或对应 tasks.work/tasks.review 权限的任务。角色变更同样会被识别。needs_handoff=false 返回参与者满足这些权限的未终结任务；省略保留原行为。筛选不检查 credentials.use，凭据权限仍在改派和执行时校验。

交接状态根据当前成员及权限计算，不保存标记或新增 collection。支持组合原有条件和 before/limit 分页，筛选后填充结果。/api/tasks/my 使用此参数返回 400；非任务管理员在 Workspace 列表使用返回 403。

退出或移除成员照常完成，不自动改派给 owner。管理员通过 PUT /api/tasks/{task_id}/assignment 提交最新 revision、assigned_to、reviewer_id 完成交接，也可在成员离开前操作。两位目标需为有对应权限的不同成员。有活跃执行时返回 409，先取消或等待执行结束，再读取最新 revision；已经发出的外部请求不能撤回。

只换验收人保留成果；换员工重新待办。终态任务不交接，历史 submitted_by、reviewed_by、uploaded_by 不改变，验收人不能验收自己的提交。交接复用 task.assigned 审计和分配通知，退出者不接收 Workspace 任务通知。分配与成员更新共享 Workspace 写入栅栏，并发撤权或任务修改会产生事务冲突。

```powershell
$handoffs = Invoke-RestMethod "$base/api/workspaces/$workspaceId/tasks?needs_handoff=true&limit=20" -Headers $headers
$handoffs.data | Select-Object id, title, status, revision, assigned_to, reviewer_id, active_execution_count
$taskId = Read-Host '要交接的任务 ID'
$newAssigneeId = Read-Host '新员工 ID；只换验收人则填写原员工 ID'
$newReviewerId = Read-Host '新验收人 ID'
$current = Invoke-RestMethod "$base/api/tasks/$taskId" -Headers $headers
$body = @{
    revision = $current.data.revision
    assigned_to = $newAssigneeId
    reviewer_id = $newReviewerId
} | ConvertTo-Json
Invoke-RestMethod "$base/api/tasks/$taskId/assignment" -Method Put -Headers $headers -ContentType 'application/json' -Body $body
```

本轮只做编译与格式检查，没有执行上述请求或创建测试数据。
# Task list pagination

Both task list endpoints accept `page` and `limit` for numbered pages and return `data.items` and `data.total`. Numbered personal pages also require `workspace_id`. Visibility and filters are applied before sorting and paging. `sort` accepts `created`, `due`, `priority` or `title`. `active_only=true` excludes completed and cancelled tasks. Legacy callers can omit `page` and still use `before` or the manager-only `needs_handoff` filter with the array response.
