# 多入口触发节点

系统预装 manual_trigger（Run manually）、schedule_trigger（Run on a schedule）、webhook_trigger（When a request arrives），均为 start_only，没有输入端口或数据输出，输出端口为 next。节点设置来自 JSON 安装定义。自定义节点仍支持 HTTP；本批 Trigger 为系统能力。

一张 Workflow 可以包含多条互不连接的路径，也可让多个 Trigger 连接到同一个下游。每次触发创建独立 execution，只保存并执行该入口可达的子图。共用节点不会等待另一入口；跨执行输入不会自动合并。不属于该路径的节点不出现在该执行的节点记录中。绑定不能依赖其他入口才可达的节点，发布时会逐入口检查。

包含 Trigger 时，每个无入边节点必须是 Trigger。无 Trigger 的图继续使用原有手动执行规则。已发布版本和旧执行不可编辑；顶层 Workflow.trigger 元数据已移除，触发定义统一放在节点中。

## 手动运行、试运行、任务与预测

正式运行、草稿试运行、Task 执行及各预估请求支持 entry_node_id。单一 Trigger 可省略并自动选择；多个 Trigger 必须明确选择。手动运行也可选择 Schedule/Webhook 节点，用于调试，无需先启用自动触发。试运行不会注册真实定时器或 Webhook。

执行详情和列表返回 entry_node_id、trigger_revision。自动执行保存入口节点的 revision，手动执行为 null。幂等键复用时，显式改变入口会返回 409；省略入口的已有幂等请求返回原记录，不重新选择入口。每次执行（包括正式执行）保存独立 execution_snapshots，保证调度、队列估算和历史预测使用同一子图。

未保存画布的 estimate 同样接收 entry_node_id，只估算选中的路径。Trigger 的基础耗时仅表示入口处理开销，不把等待下一次定时触发的日历时间计入执行耗时。历史样本按节点集合隔离，避免另一入口的整图耗时污染本路径。统计、趋势、节点表现支持 entry_node_id 查询参数；趋势筛选入口时必须同时指定 workflow_id。省略则汇总原范围内所有执行。

## 发布与启用

发布只生成快照，不会首次注册或启用触发器。若 Workflow 已有触发器配置，发布成功后会自动把配置同步到新版本，同时保留全局启用/暂停状态、相同节点的单独启用状态、运行身份与 Webhook 配置。需要 workflows.read、workflows.publish；新版本启用时还需 workflows.execute，版本引用凭据时需 credentials.use。同步失败不会撤销已发布版本，可通过 GET 状态发现旧版本仍在运行，并在 Workflow controls 中重试切换。

一个 Workflow 当前只有一份激活配置，包含该版本的所有 Trigger。已注册的配置在发布时自动跟随新版本；PUT /api/workflows/{workflow_id}/triggers 仍可手动切换版本。发布不会立即执行 Workflow；启用的 Schedule 会从新版本的下一次计划时间开始运行。暂停停止新入队，不取消已经创建的执行；节点外部副作用不能撤回。成员权限在入队及每次节点领取时复查。定时扫描发现运行身份无权限或资源已删除时自动暂停对应入口，并记录审计及节点 disabled_reason。

GET /api/workflows/{workflow_id}/triggers 返回全局 revision、各节点自己的 revision、enabled、effective_enabled、run_as、下次时间与 Webhook 配置；尚未配置返回 404。effective_enabled 为总开关与节点开关的交集，只控制自动入队，仍可通过手动运行接口调试。

PUT /api/workflows/{workflow_id}/triggers/{node_id} 接收该节点的 revision、enabled，可选 rotate_secret 和 webhook。修改时该节点与总配置 revision 都递增，其他节点保持不变。调用者成为该节点的 run_as；启用时检查该路径的执行与凭据权限。非 Webhook 节点不能传 webhook 或 rotate_secret=true。省略 webhook 保留原配置；提供对象则完整替换。新 Webhook 节点首次启用时若没有密钥，响应会生成并返回密钥。并发冲突返回 409，重新 GET 后决定是否重试。

同版本总开关更新保留各节点开关、revision、运行身份与密钥，并重新计算启用中的定时器。版本切换保留同 ID、同类型节点的运行身份、单独开关及 Webhook 配置和密钥；新 Schedule/Manual 节点默认启用，新 Webhook 节点默认暂停，需先配置密钥再启用。节点版本切换会创建新的节点 revision。需要先配置再开放时，先注册 enabled=false，配置节点后再开启总开关。

密钥只在生成或轮换的响应返回，GET 不返回。单节点 rotate_secret=true 或更换 provider 会轮换该节点密钥。响应丢失时 GET 最新节点 revision，再请求单节点轮换即可。

## 定时触发

节点 setting 包含 cron 和 timezone。cron 使用五字段：分钟、小时、日期、月份、星期；星期采用 cron crate 的 1=Sunday 至 7=Saturday，也可用 SUN/MON 等名称。支持范围、列表和步长；日期和星期同时受限时需同时匹配。timezone 使用 IANA 名称，如 Asia/Kuala_Lumpur。默认每天当地时间 09:00：0 9 * * *。不支持秒级调度。日期转换与夏令时由 chrono-tz 和 cron 库处理；本轮未做 DST 实测。

到期入队、下一次时间、执行快照、计数和执行审计同一事务提交，多实例扫描不会重复创建同一次到期执行。重启后对积压的每个触发入口合并补发一次，下一次从当前时刻计算，不重放全部错过的时刻。执行容量满或数据库失败不会推进到期时间，后续扫描重试。不同触发时刻允许创建重叠执行，受 Workspace 活跃执行上限约束。

## Webhook

POST webhook_path 接收原始 JSON，不要求 request_key/input 包装。只接受未压缩 application/json 或 application/*+json。按节点 webhook.provider 验证原始字节，再解析 JSON；不能用另一 provider 的认证方式代替。

| provider | 认证 | 投递 ID | 事件过滤字段 |
| --- | --- | --- | --- |
| json | X-Webhook-Secret | Idempotency-Key，或 delivery_id_pointer 指向的字符串 | 不支持 events 过滤 |
| github | X-Hub-Signature-256，sha256= 加 HMAC-SHA256 十六进制摘要 | X-GitHub-Delivery | X-GitHub-Event，如 push、issues |
| gitlab | X-Gitlab-Token | webhook-id，缺少时使用 Idempotency-Key | X-Gitlab-Event，如 Push Hook |

将响应中的 webhook_secret 填入平台 Webhook Secret/Secret token。GitHub 按[官方签名协议](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)验证原始请求体；GitLab 按[官方请求头协议](https://docs.gitlab.com/user/project/integrations/webhooks/)支持普通 Secret token，本批不支持其 signing-token 协议。GitLab 的 X-Gitlab-Webhook-UUID 和 X-Gitlab-Event-UUID 不作为投递幂等键。重复认证或投递头会拒绝。

webhook.input_mapping 的键是执行输入名称，值包含 pointer（JSON Pointer）、format（text 默认，或 json）、required（默认 true）和可选 default。text 接受字符串、数字、布尔值并转成字符串；对象和数组需用 json 序列化为字符串。缺失/null 使用 default；无默认值且 required=true 则 400，否则省略。空映射生成空 input，不自动复制事件。最多 64 个映射，映射配置和最终 input 分别限制为 8192 字节。节点可用 bindings.message={"source":"input","field":"title"} 将映射后的 title 绑定到 message 等字符串设置，详见 [节点数据映射](node-data-mapping.md)。

例如 GitHub issue 标题映射：

```json
{
  "revision": 1,
  "enabled": true,
  "webhook": {
    "provider": "github",
    "events": ["issues"],
    "input_mapping": {
      "title": {"pointer": "/issue/title"},
      "action": {"pointer": "/action"},
      "labels": {"pointer": "/issue/labels", "format": "json", "required": false}
    }
  }
}
```

events 为空接受所有事件；配置后按事件头精确匹配。认证成功的 GitHub ping 和未匹配事件返回 200 + ignored/reason，不创建 execution。成功入队返回 202 + execution ID、状态、入口；读取输出需要正常用户鉴权。

投递 ID 限制为 1–100 个 ASCII 字母、数字、下划线或连字符。请求键在 Workflow、入口、节点 revision 范围内去重；相同 ID 的原始字节必须一致，否则返回 409（即使变化字段没有映射也一样）。单节点更新或切换版本建立新的幂等范围；修改其他节点、同版本总开关暂停/恢复不改变该入口范围。去重依赖执行记录保留，不是永久事件档案。

入口状态、身份和配置版本在执行入队事务中重新检查，暂停/轮换与在途入队冲突时返回 409，可按当前配置重试。暂停不取消已入队执行。默认按实际连接 IP 限流，不信任转发头；反向代理需考虑共享出口 IP 限制。

数据库保存密钥 hash；GitHub 签名验证另需保存 AES-256-GCM 加密密钥，使用现有 CREDENTIAL_ENCRYPTION_KEY，认证上下文绑定 Workflow 与节点 ID。明文不写入 URL、节点 setting、快照或审计；原始请求体不保存；执行记录保存其 hash 和映射后的 input，投递记录只保存有限元数据。映射配置应只选执行所需字段。

## 配置与存储

TRIGGER_WEBHOOK_MAX_BODY_BYTES 默认 1048576（1 MiB），范围 1024–16777216；通过 AppConfig.trigger 管理。

TRIGGER_POLL_INTERVAL_SECONDS 默认 5，范围 1–60。
TRIGGER_BATCH_SIZE 默认 50，范围 1–200，每轮最多尝试的定时入口数。
TRIGGER_WEBHOOK_REQUESTS_PER_WINDOW 默认 300，范围 1–10000；窗口为 15 分钟，每进程计数。

新增 workflow_triggers collection，每个配置过的 Workflow 一条记录，保存版本、运行身份、revision、节点到期时间、Webhook provider、映射、hash/加密密钥和审计 outbox。暂停保留记录。每次执行的独立快照会增加 execution_snapshots 数量；执行历史仍未自动清理；投递记录使用独立 TTL。

本批完成编译、格式和静态文档检查；未启动服务、执行 API、发出第三方请求或创建测试数据。运行中取消、并发调度、进程中断与夏令时仍需之后集中实测。升级前应结束旧版本仍在排队或运行的正式 execution；旧正式记录没有独立快照，本批不补写或兼容其继续执行。

## PowerShell

以下使用已有 $base、$headers（Bearer token）、$workflowId；Workflow 已发布且含 Webhook 节点。代码仅供手动验证，本批未执行。

```powershell
$body = @{ revision = 0; version = 1; enabled = $false } | ConvertTo-Json
$activation = Invoke-RestMethod "$base/api/workflows/$workflowId/triggers" -Method Put -Headers $headers -ContentType 'application/json' -Body $body
$hook = $activation.data.nodes | Where-Object kind -eq 'webhook' | Select-Object -First 1
$secret = $hook.webhook_secret
$nodeId = $hook.node_id
$nodeBody = @{
    revision = $hook.revision
    enabled = $true
    webhook = @{
        provider = 'json'
        input_mapping = @{ approval = @{ pointer = '/result'; required = $true } }
    }
} | ConvertTo-Json -Depth 10
$activation = Invoke-RestMethod "$base/api/workflows/$workflowId/triggers/$nodeId" -Method Put -Headers $headers -ContentType 'application/json' -Body $nodeBody
$enable = @{ revision = $activation.data.revision; version = $activation.data.version; enabled = $true } | ConvertTo-Json
$activation = Invoke-RestMethod "$base/api/workflows/$workflowId/triggers" -Method Put -Headers $headers -ContentType 'application/json' -Body $enable
$deliveryId = [guid]::NewGuid().ToString('N')
$hookBody = @{ result = 'yes' } | ConvertTo-Json -Compress
Invoke-RestMethod "$base/api/hooks/$workflowId/$nodeId" -Method Post -Headers @{ 'X-Webhook-Secret' = $secret; 'Idempotency-Key' = $deliveryId } -ContentType 'application/json' -Body $hookBody
$current = Invoke-RestMethod "$base/api/workflows/$workflowId/triggers" -Headers $headers
$hook = $current.data.nodes | Where-Object node_id -eq $nodeId
$pause = @{ revision = $hook.revision; enabled = $false } | ConvertTo-Json
Invoke-RestMethod "$base/api/workflows/$workflowId/triggers/$nodeId" -Method Put -Headers $headers -ContentType 'application/json' -Body $pause
```

接入 GitHub/GitLab 时通过相同单节点 PUT 更换 provider 与 events/mapping，并将响应的新密钥更新到平台，再由平台发送 JSON。不要将 GitHub JSON 重新序列化后验证签名。

## Webhook 投递记录

每次通过 HTTP 前置检查且命中已注册 Webhook 的请求都会新增一条 webhook_deliveries 记录；服务器生成独立 delivery_id。重复投递也各有记录，但成功去重后关联同一个 execution_id。成功或忽略响应增加 delivery_id，错误响应维持原错误格式，可通过管理列表查看记录。

GET /api/workflows/{workflow_id}/triggers/{node_id}/deliveries 支持 before、limit（默认 20，1–100）、status。返回 data.items 与 data.next_cursor，按服务器生成的 ID 倒序。GET 同路径 /{delivery_id} 查看详情。需要 workflows.read 和 workflows.publish，查询始终限制在对应 Workflow/节点；入口已从新版移除时仍可在保留期内查历史。

Workflow controls 的 Webhook deliveries 标签使用 `GET /api/workflows/{workflow_id}/webhook-deliveries` 查询整个流程。它使用相同的权限、筛选和游标格式，也会返回现行版本已移除的入口记录。新接收的 accepted 记录通过 `execution_queued` 和 `duplicate_delivery` 区分新入队和既有执行，旧记录可能只有关联的执行 ID。

| status | 含义 |
| --- | --- |
| processing | 已记录接收，尚未确认结果；进程中断或数据库故障可能保留此状态，不保证仍在处理 |
| accepted | 已关联执行，包括幂等重复投递；不代表执行已成功 |
| ignored | 验签后忽略，如 ping 或 event_filtered |
| rejected | 入口停用、认证失败、JSON/投递 ID/字段映射不合法 |
| failed | 入队冲突、容量不足、资源不存在或存储/执行器不可用 |

记录包含 provider、激活 revision、节点 revision、版本、接收/完成/过期时间、reason 和 execution_id。reason 使用固定代码，例如 authentication_failed、invalid_json、invalid_delivery_id、invalid_input_mapping、dispatch_conflict。不会保存请求体、认证头、签名、原始投递 ID 或映射后的 input。HTTP 层限流、非法路径、媒体类型、重复请求头、超大/不可读请求体，以及未知入口不产生此集合记录。

accepted 与新执行入队/幂等返回在同一事务内提交。异常结束的 processing 不会自动重放，因为未保存请求体；由发送方用相同投递 ID 和相同内容重发，原有执行幂等规则仍有效。投递状态不是执行状态，需通过 execution_id 查询执行结果。

TRIGGER_DELIVERY_RETENTION_DAYS 默认 30，范围 1–365，由 AppConfig.trigger 管理。写入时确定 expires_at，MongoDB TTL 异步删除；列表和详情立即排除已过期记录。修改配置只影响新记录。删除投递记录不删除执行、快照或审计，也不改变执行幂等键。

POST /api/workflows/{workflow_id}/triggers/{node_id}/deliveries/{delivery_id}/retry 接收 revision（关联执行当前 revision）和 request_key。关联执行为 failed/cancelled 时，复用已完成步骤的输出并继续执行，受执行与凭据权限约束。原投递记录保持不变，新执行 retry_of 指向原 execution_id。未创建执行的拒绝、过滤或入队失败需由发送方修正后重新投递。

```powershell
$deliveryBase = "$base/api/workflows/$workflowId/triggers/$nodeId/deliveries"
$page = Invoke-RestMethod "$deliveryBase`?limit=20" -Headers $headers
$page.data.items
$deliveryId = Read-Host 'Delivery ID'
$delivery = (Invoke-RestMethod "$deliveryBase/$deliveryId" -Headers $headers).data
if ($delivery.execution_id) {
    $execution = (Invoke-RestMethod "$base/api/executions/$($delivery.execution_id)" -Headers $headers).data
    if ($execution.status -in @('failed', 'cancelled')) {
        $retry = @{ revision = $execution.revision; request_key = [guid]::NewGuid().ToString('N') } | ConvertTo-Json -Compress
        Invoke-RestMethod "$deliveryBase/$deliveryId/retry" -Method Post -Headers $headers -ContentType 'application/json' -Body $retry
    }
}
```

这批只做编译、格式及文档静态检查，没有运行以上命令或创建测试数据。
