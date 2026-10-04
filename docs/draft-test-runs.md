# 草稿试运行

开发流程：编辑草稿 → 校验 → 试运行 → 查看节点结果 → 发布。试运行无需 publish，也不会新增发布版本或改变草稿 revision。

## 接口

| Method | Path | 用途 |
| --- | --- | --- |
| POST | /api/workflows/{workflow_id}/test-runs | 校验并运行当前草稿的独立快照 |
| GET | /api/workflows/{workflow_id}/test-runs | before/limit 分页列出试运行 |
| GET | /api/executions/{instance_id} | 查询状态、节点输出及节点时间 |
| POST | /api/executions/{instance_id}/cancel | 取消，body 使用执行记录 revision |

POST 请求：

```json
{"revision": 3, "request_key": "draft-run-001", "input": {}}
```

revision 是 Workflow 当前草稿版本号。返回 202；执行记录包含 mode=draft、version=null、source_revision=3。正式执行为 mode=published、version=发布版本号，source_revision 为发布快照源 revision。

## 权限与校验

创建试运行需要 workflows.read、workflows.update、workflows.execute；引用凭据还需要 credentials.use。查看列表或详情需要 read+update；取消需要 read+update+execute。worker 领取每个节点前重新检查启动者的权限。没有新增专属试运行权限。

仅 draft 状态接受试运行。草稿 revision 过期返回 409；节点、连线、入口/出口、必填设置、绑定、定义及凭据使用完整快照校验，错误沿用 Workflow 校验响应（例如 422 INVALID_NODE_SETTINGS 带字段问题）。没有执行器的节点返回 422 EXECUTOR_UNAVAILABLE。

## 快照与并发

在同一 MongoDB 事务中读取草稿、锁定 revision、固定节点定义和设置、保存 execution_snapshots 以及排队执行。运行过程中编辑或发布草稿不影响当次快照，不会创建 workflow_versions 条目。执行器只读取当次快照；凭据保留引用，不把秘密复制到快照中，实际执行仍检查凭据是否可用。

使用已有的请求幂等规则：同一个 Workflow、用户、request_key 对应一次执行，正式／试运行共享键空间。相同键、模式、revision 和输入返回原执行；参数不同返回 409。草稿随后修改时，原请求的幂等重放仍返回原执行；新试运行需使用新的 key 和当前 revision。

试运行复用队列、节点时间、超时、租约、取消和 Workspace 并发上限。不会自动重试已发出的外部请求。需要 MongoDB replica set 或 mongos。

## 正式数据隔离

- 原 GET /api/workflows/{workflow_id}/executions 只返回正式独立执行，GET test-runs 返回试运行。
- 试运行没有 task_id，不能作为 Task 提交、验收或完成凭据。
- 试运行不发送业务执行完成／失败通知，开发者通过执行详情查看结果。
- Workflow 统计、趋势、节点表现默认 mode=published，排除试运行。使用 mode=draft 单独查询开发数据，此时还需要 workflows.update，不能同时提供 version。
- 草稿节点表现按 source_revision+node_id 分组；version=null，名称和类型来自试运行快照。正式节点仍按发布版本分组。
- 创建试运行记录 execution.test_started；后续终态及取消继续使用执行审计，并保留 source_revision。

试运行会真实调用 HTTP 和第三方服务，不是 mock，不保证没有副作用；使用测试账号和测试凭据。此批不增加前端页面或假执行器。

## PowerShell

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $accessToken" }
$draft = Invoke-RestMethod "$base/api/workflows/$workflowId" -Headers $headers
$body = @{
    revision = $draft.data.revision
    request_key = "draft-$([Guid]::NewGuid().ToString('N'))"
    input = @{}
} | ConvertTo-Json -Depth 10 -Compress
$run = Invoke-RestMethod "$base/api/workflows/$workflowId/test-runs" -Method Post -Headers $headers -ContentType "application/json" -Body $body
$executionId = $run.data.id
$detail = Invoke-RestMethod "$base/api/executions/$executionId" -Headers $headers
$detail.data.nodes | Format-Table node_id, status, started_at, finished_at, error_code
Invoke-RestMethod "$base/api/workflows/$workflowId/test-runs?limit=20" -Headers $headers
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/statistics?mode=draft" -Headers $headers
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/nodes?mode=draft" -Headers $headers
Invoke-RestMethod "$base/api/analytics/executions/trend?workspace_id=$workspaceId&workflow_id=$workflowId&mode=draft" -Headers $headers
```

需要取消时重新读取执行详情，以最新 execution revision 调用取消接口；已终止的执行返回 409。示例不会自动运行或创建测试数据。

执行持久化结构新增必填 mode、source_revision，version 改为可空。当前开发版不提供旧记录迁移；旧格式执行数据不能直接当作新格式使用。本次没有删除或修改现有数据库。新格式记录由服务重启后的执行创建。

## 耗时预测

每次新试运行自动保存运行前 estimate。预览 POST /api/workflows/{workflow_id}/estimate，结束后 GET /api/executions/{instance_id}/analysis 查看误差与节点耗时占比。样本口径、配置和 Shell 命令见 [prediction.md](prediction.md)。

节点映射现支持结构化 JSON input、object/array 输出、JSON Pointer 与字符串模板；Workflow variables 仍为字符串。输入总大小仍为 8192 字节，详细规则见 [节点数据映射](node-data-mapping.md#嵌套字段数组与字符串模板)。
