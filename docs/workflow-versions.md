# Workflow 发布与版本快照

发布创建独立的只读定义版本，不启动执行，也不把当前画布改为 active。原 Workflow 仍为 draft，继续编辑不会影响历史快照。发布后可通过[执行接口](executions.md)运行指定版本；触发器启用/暂停见 [触发节点](triggers.md)；支持将历史版本恢复到当前草稿；删除单个历史版本尚未实现。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| POST | /api/workflows/{workflow_id}/publish | 完整校验并创建快照，201 |
| GET | /api/workflows/{workflow_id}/versions | 版本元数据列表，按 version 降序 |
| GET | /api/workflows/{workflow_id}/versions/{version} | 返回完整快照 |

发布需要 workflows.read + workflows.publish；如果引用凭据还需要 credentials.use。owner/admin 默认具有 publish，member/viewer 默认没有，可通过自定义角色授权。版本列表/详情需要当前 Workspace 的 workflows.read，不授予执行或凭据使用权限。

发布请求：

```json
{"revision":7,"version_note":"First release"}
```

revision 必须等于当前 Workflow revision；version_note 可省略/null，去掉首尾空白后最多 500 字符，空文本存为 null。服务端分配从 1 开始递增的 version。成功后原 Workflow revision 从 7 变为 8，published_version 指向新版本，status 保持 draft。响应 data.source_revision=7、data.published_revision=8；后续编辑使用 8。version、Workflow revision 与各节点定义的 version 分别计数，不能混用。

重复提交旧 revision 返回 409 WORKFLOW_CONFLICT；拿到发布后的当前 revision 但没有编辑又发布，返回 409 WORKFLOW_ALREADY_PUBLISHED。任何成功的草稿编辑会增加 revision，之后允许再发布；不做内容哈希去重。若提交结果因断网不确定，先查询 Workflow 的 published_version/revision 与版本列表，再决定下一步。

事务中读取当前草稿，复查成员身份、publish/read 权限和 Workspace 状态，并验证非空无环图、端口、placement、必填 setting、binding 类型与上游关系、节点定义已发布、负责人仍为成员、凭据有效且类型匹配。引用未执行分支的输出会在执行阶段失败。请求与画布编辑、角色变更、节点停用、凭据删除都参与 Workspace 文档写冲突检查。

workflow_versions 保存名称、描述、画布节点/连线、variables、使用的完整节点定义、凭据 ID，以及版本号、源 revision、发布后 revision、发布人、时间和备注。没有修改版本的 API；后续定义停用、新版本发布或草稿修改不会重写已有快照。node_definitions 的数据来自发布事务读取的固定定义，并非查询历史版本时再从当前注册表取值。

秘密值、加密密文均不复制到版本中。凭据 ID 继续指向当前凭据，因此轮换 secret 会影响将来使用该 ID 的运行；不是密码材料的历史备份。历史快照持有的引用会累积到 Workflow 内部 published_credential_ids。即使草稿移除了引用、更新版本也不再使用，旧快照仍会阻止删除该凭据，返回 CREDENTIAL_IN_USE。有非终态执行时不能删除 Workflow。删除整个 Workflow 后，版本记录保留但接口不可访问；这些历史引用不再阻止删除凭据。

每 Workflow 最多 1000 个版本；每快照 BSON 最多 8 MiB。版本号、快照、Workflow revision/published_version、历史凭据引用和 workflow.published 审计同事务提交。唯一索引为 workflow_id + version。需要 MongoDB replica set 或 mongos；standalone 返回 503 WORKFLOW_TRANSACTIONS_REQUIRED。普通冲突不自动重试整个发布，未知提交结果只重试同一事务 commit。

版本列表默认 limit=20，最多 100。例如 GET /api/workflows/{id}/versions?before=12&limit=20 返回 version < 12 的版本；用末项 version 作为下一页 before。列表不含大画布和节点定义，详情才返回完整快照。全部响应 no-store；版本响应不提供 executable 常量，运行授权和 HTTP 策略由实际执行入口检查。Workflow 软删除或 Workspace 删除后，版本列表和详情也不可访问。

发布审计为 workflow.published，包含 workflow_id、workflow_version、source_revision、发布人和请求上下文，不包含快照内容或凭据秘密。执行器复查当前权限及凭据权限，执行已发布快照。注册表定义停用不会阻断已发布快照；要停止已有执行需调用取消接口。

PowerShell 示例，使用现有的 $base、$token 和 $workflowId：

```powershell
$headers = @{ Authorization = "Bearer $token" }
$current = Invoke-RestMethod -Uri "$base/api/workflows/$workflowId" -Headers $headers
$body = @{ revision = $current.data.revision; version_note = "First release" } | ConvertTo-Json
$published = Invoke-RestMethod -Uri "$base/api/workflows/$workflowId/publish" -Method POST -Headers $headers -ContentType "application/json" -Body $body
$published.data
Invoke-RestMethod -Uri "$base/api/workflows/$workflowId/versions?limit=20" -Headers $headers
$version = $published.data.version
Invoke-RestMethod -Uri "$base/api/workflows/$workflowId/versions/$version" -Headers $headers
```

先填齐画布必填配置与引用再发布。此批增加新的 workflow_versions 集合与索引，未改写或删除现有数据库数据。

验证：cargo check --locked、格式检查、OpenAPI 校验通过；临时程序验证快照 BSON 往返（包括时间与 flatten 字段）、独立画布数据、版本 DTO、默认角色发布权限和路由构造，实际序列化响应通过 OpenAPI schema 校验。临时源码及输出已清理，未保留测试文件。未进行真实 MongoDB 事务/权限并发集成验证。

## 恢复历史版本为草稿

POST /api/workflows/{workflow_id}/versions/{version}/restore，body={"revision":当前草稿revision}。需要 workflows.read、workflows.update；引用凭据时需要 credentials.use。只能恢复到 draft 状态的 Workflow，归档等状态返回 409 WORKFLOW_NOT_DRAFT。

恢复会覆盖当前未发布修改，包括名称、描述、节点、节点设置与 bindings、连线、variables，保留快照中的 Node/Edge ID。不会为被覆盖的草稿自动创建备份。需要保留时先自行保存画布，或将当前有效草稿发布为一个版本。

返回 data.workflow、data.nodes、data.edges、data.variables，其中 workflow.revision 递增 1，status 仍为 draft。published_version 保留目前的最新版本号，不改成恢复来源的版本号；之后发布会继续递增版本号。当前创建者、创建时间、活跃计数和历史凭据引用保留。

数据库事务复查当前权限、画布、注册表中对应版本的节点定义、凭据可用性与类型，并通过当前 revision 防止覆盖并发修改；节点定义停用或凭据不可用会拒绝整个恢复，不写入半份草稿。这里恢复的是可编辑草稿，不把旧快照的节点定义重新安装回注册表。

已有 Task、排队/运行中的 execution、原 workflow_versions、Webhook/定时激活配置都继续使用各自已固定的快照。恢复不自动执行、不自动发布，也不轮换 Trigger 密钥。要上线恢复内容，应使用新的草稿 revision 发布，再显式切换 Trigger 的版本。

恢复与 workflow.version_restored 审计 outbox 同事务提交，记录来源版本和该版本的 source_revision。HTTP 响应不确定时先 GET 当前草稿确认；重复发送旧 revision 会 409，不静默再次覆盖。

```powershell
$restoreVersion = 1
$current = Invoke-RestMethod "$base/api/workflows/$workflowId" -Headers $headers
$restoreBody = @{ revision = $current.data.revision } | ConvertTo-Json -Compress
$restored = Invoke-RestMethod "$base/api/workflows/$workflowId/versions/$restoreVersion/restore" -Method Post -Headers $headers -ContentType 'application/json' -Body $restoreBody
$restored.data.workflow
$restored.data.nodes
$restored.data.variables
```

本次只完成编译、格式和文档静态检查，未运行此命令或数据库实测。
