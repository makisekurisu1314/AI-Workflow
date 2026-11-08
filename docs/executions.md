# Workflow 执行

执行使用明确指定的已发布 `version`。修改草稿、发布新版本、停用注册表中的定义，都不会改写已有快照。自动定时和 Webhook 通过 Trigger 节点及激活配置启动；支持失败或取消后的整条路径重跑；尚无循环、脚本执行或从失败节点续跑。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| POST | /api/workflows/{workflow_id}/instances | 启动指定版本，返回 202 |
| GET | /api/workflows/{workflow_id}/executions | 执行摘要列表，before/limit 分页 |
| GET | /api/executions/{instance_id} | 自动执行详情、节点状态及输出 |
| POST | /api/executions/{instance_id}/cancel | 按 revision 取消 |

启动和取消需要 `workflows.read` + `workflows.execute`，默认 owner/admin 拥有；普通 member 不自动获得执行权限。快照引用凭据时，启动者还需要 `credentials.use`。每次领取节点复查启动者的当前权限，读取凭据时复查 use 权限。正在执行的外部请求不受权限撤销的追溯影响。

分配任务的执行使用 `/api/tasks/{task_id}/executions`，仅被分配人且拥有 `tasks.work` 可启动固定版本，无需一般 workflows.execute。Task 的负责人分配、提交和验收独立于执行引擎，详见 [任务](tasks.md)。

GET 需要当前 Workspace 成员身份和 workflows.read，包括查看节点输出。API 不返回内部领取信息、启动输入、解析后的设置、秘密或完整 HTTP 响应。独立执行输出可被同 Workspace 的 workflow 读者查看；Task 执行还要求任务可见权限。Workflow 执行列表只列独立执行，Task 历史通过任务执行列表读取；不要将远端敏感字段映射到公开输出。所有响应 no-store。时间字段为 ISO 8601 UTC 字符串；数据库使用 BSON Date。

## 调度规则

状态为 queued、running、completed、failed、cancelled。每个进程启动一个后台 worker；每次只领取一个节点，同一次执行内节点依次执行。多个服务进程通过 MongoDB 事务竞争领取，不会同时获得同一节点。每 Workspace 最多 100 个非终态执行。

无 Trigger 的图以无入边节点作为入口；有 Trigger 时只执行选中入口可达的子图。一个节点等待所有直接上游完成或 skipped；至少一条入边被选中才执行，否则 skipped 并继续向下传播。合流采用“所有上游已结束，任一入边被激活”的规则。条件节点比较字符串变量，equals/not_equals 区分大小写，选择 true 或 false 端口并输出 matched。启动 input 覆盖同名快照 variables。变量不存在或不是字符串会失败。

HTTP 成功后选择定义中的全部输出端口。工作流没有人工节点，也没有 waiting 状态。

bindings 的 node_output 来源读取已完成上游的声明输出，input 来源读取本次执行的字符串输入并绑定到字符串设置。缺失输入会以 SETTING_RESOLUTION_FAILED 失败，不回退到 variables 或 setting 默认值。引用到未执行分支的输出时会以 SETTING_RESOLUTION_FAILED 失败，不会静默回退默认值。任一节点失败结束整个执行并取消其余未完成节点。

## 持久化、并发与恢复

需要 MongoDB replica set 或 mongos。standalone 的执行写请求返回 503 TRANSACTIONS_REQUIRED。

`request_key` 在 workflow + 启动者范围唯一。相同 key、task_id、version 和 input 返回同一执行；内容不同返回 409。并发启动可能因事务竞争先返回 409，使用原 key 和原请求重试即可，不要换 key。终态也保留 key，以防网络重试重复调用外部服务。

取消执行使用 execution revision，与 workflow revision 无关；重复、过时或终态操作返回 409。GET 最新详情后判断是否仍需要提交。领取与结果持久化、活跃计数及审计 outbox 在事务中提交。有 queued/running 执行时删除 Workflow 或 Workspace 返回 409；未结束 Task 也阻止删除，需先验收或取消任务。

领取有效期 180 秒，单节点执行预算 130 秒。服务重启后 queued 会继续调度。已领取但未持久化结果的节点过期后变成 failed / EXECUTION_INTERRUPTED，不自动重放。该状态表示外部副作用可能已经发生；必须到外部服务核对。取消后晚到的结果无法覆盖取消状态，但取消不能撤回已发出的 HTTP 请求。

审计包括 execution.started、execution.cancelled、execution.completed、execution.failed，以及领取凭据时的 credential.execution_authorized。后者表示已授权取得凭据供该节点使用，不代表远端请求成功。审计不保存 input、任务 result、节点 output、HTTP body 或 secret。

## HTTP 配置

```dotenv
EXECUTION_HTTP_ALLOWED_HOSTS=discord.com,api.example.com
EXECUTION_POLL_INTERVAL_MS=1000
```

上述域名只是配置示例，按实际服务填写。默认白名单为空，HTTP 节点以 HTTP_DESTINATION_DENIED 失败；condition 不受影响。修改配置后重启服务。

只允许精确 DNS 域名，不支持通配符、IP 字面值、非 HTTPS 或非 443 端口。解析 DNS 后拒绝私有/保留 IPv4，将已验证公网 IPv4 固定到该次 HTTP client；第一批仅使用 IPv4，IPv6-only 服务无法执行。禁用代理与跳转；TLS 证书仍按原域名验证。响应读取过程中实施大小限制。

max_retries 仅用于 GET 的传输失败；POST/PUT/PATCH/DELETE 不自动重试，HTTP 状态失败也不自动重试。所有尝试共用 130 秒预算。默认不发出任何测试请求。秘密按节点领取时的当前凭据版本解密，不写入快照、执行文档或日志；不要记录 reqwest Request 或原始远端错误。

## PowerShell

使用已登录的 `$token` 和已发布的 `$workflowId`：

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $token" }
$startBody = @{
    version = 1
    request_key = [guid]::NewGuid().ToString("N")
    input = @{ approved = "yes" }
} | ConvertTo-Json -Depth 10 -Compress

$run = Invoke-RestMethod "$base/api/workflows/$workflowId/instances" -Method Post -Headers $headers -ContentType "application/json" -Body $startBody
$instanceId = $run.data.id

$run = Invoke-RestMethod "$base/api/executions/$instanceId" -Headers $headers
$run.data | ConvertTo-Json -Depth 20

Invoke-RestMethod "$base/api/workflows/$workflowId/executions?limit=20" -Headers $headers
```

遇到启动 409/连接断开时保留 `$startBody` 原样重试，不要生成新的 request_key。完整手动流程见 [Shell API 验证指南](powershell-api-guide.md)，独立任务说明见 [任务](tasks.md)。


执行进入 completed、failed、cancelled 时在同一事务中生成站内通知，收件人和权限规则见 [notifications.md](notifications.md)。


节点运行记录现在包含 started_at、finished_at。未开始节点的 started_at 为 null；跳过和未开始即取消只记录结束时间。租约中断以发现中断的时间作为结束时间。节点分析的计数与耗时口径见 [analytics.md](analytics.md#节点表现)。


草稿无需发布即可通过 POST /api/workflows/{workflow_id}/test-runs 试运行；独立快照、权限、幂等及与正式数据隔离见 [draft-test-runs.md](draft-test-runs.md)。执行摘要新增 mode 和 source_revision，草稿 version=null；原执行列表默认只含正式执行。

Worker 将空队列、状态推进和领取节点区分处理。只有队列为空或领取发生并发冲突时，才按 EXECUTION_POLL_INTERVAL_MS 等待；完成一条执行或处理失败状态后，会立即继续检查队列，避免已有积压时每结束一条执行额外等待一个轮询周期。


多入口执行和独立快照规则见 [触发节点](triggers.md)。

## 失败或取消后重跑

POST /api/executions/{instance_id}/retry，body 包含原执行 revision 与新的 request_key；Task 执行还须提供当前 task_revision。仅 failed/cancelled 可重跑，其他状态返回 409。返回 202 和新的执行记录，retry_of 指向原记录，列表与详情均返回该字段。原记录、结果和预测保持不变，新执行重新估算耗时。

使用原 execution_snapshots、input、入口、mode 与发布版本，不读取当前草稿，也不切换最新发布版本。所有路径节点重新开始，成功节点也会再次执行，可能重复发送消息或创建外部资源。本接口不会恢复失败节点、复用旧输出、修改 input 或自动重试。需要修改输入或草稿时使用正常启动/试运行接口。

重跑以当前调用者身份执行。事务内重新检查 Workspace 权限、凭据权限、活跃容量；草稿另需 workflows.update。Task 由当前 assigned_to 发起，须有 tasks.work，Task 必须允许执行且没有活跃执行，并提供最新 task_revision；创建执行、更新 Task、计数、快照与审计同事务提交。外部凭据按实际运行时的当前值解析。

Webhook/定时来源可手动重跑，不要求原 Trigger 仍开启，不推进定时器，不作为原事件的再次自动投递。新执行 trigger_revision=null，retry_of 保留来源关系。原快照或活跃 Workflow 不存在时返回 404，不回退加载其他版本。

同一 Workflow 与调用者范围内，网络重试保持同一个 request_key 和请求体，返回已创建记录；改成其他原执行或不兼容请求会 409。不同 key 表示不同重跑，可产生多条执行，仍受 Task 与容量限制。原执行终态 revision 不递增。

```powershell
$original = (Invoke-RestMethod "$base/api/executions/$executionId" -Headers $headers).data
$retryBody = @{ revision = $original.revision; request_key = [guid]::NewGuid().ToString('N') }
if ($original.task_id) {
    $task = (Invoke-RestMethod "$base/api/tasks/$($original.task_id)" -Headers $headers).data
    $retryBody.task_revision = $task.revision
}
$retryJson = $retryBody | ConvertTo-Json -Compress
$retried = Invoke-RestMethod "$base/api/executions/$executionId/retry" -Method Post -Headers $headers -ContentType 'application/json' -Body $retryJson
$retried.data
```

示例仅供手动验证；本次未执行 API 或数据库测试。

GitHub、Google 和 Microsoft OAuth 连接在执行前读取当前凭据，必要时刷新令牌。令牌分别限制发往 api.github.com、sheets.googleapis.com 和 graph.microsoft.com，且仍受 EXECUTION_HTTP_ALLOWED_HOSTS 与现有网络限制约束。供应商返回 401 时将对应版本标记为需要重新授权，不自动重放 HTTP 操作。详见 [OAuth 连接](oauth-connections.md)。

节点映射现支持结构化 JSON input、object/array 输出、JSON Pointer 与字符串模板；Workflow variables 仍为字符串。输入总大小仍为 8192 字节，详细规则见 [节点数据映射](node-data-mapping.md#嵌套字段数组与字符串模板)。

历史数据的 preview/archive 策略、持久目录、监控接口和归档后 API 行为见 [数据保留与归档](data-retention.md)。默认关闭，任务执行不自动清理。
