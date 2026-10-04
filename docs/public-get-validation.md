# 无认证公开 GET 实测

本次通过真实 Workflow HTTP 节点调用 `GET https://jsonplaceholder.typicode.com/posts/1`。这是 [JSONPlaceholder 官方指南](https://jsonplaceholder.typicode.com/guide/)提供的读取示例。

节点没有 credential_field、credential_injection、Authorization 或请求 body。动态路径使用整数设置 post_id，响应映射为 post_id、user_id、title 和 HTTP status。

## 结果

- 10 次成功运行，均返回 HTTP 200，post_id=1、user_id=1，title 正常映射。
- 节点实际耗时中位数：87.5 ms；历史 P10–P90：75.6–107.2 ms。
- 完整执行耗时中位数：738.5 ms；历史 P10–P90：580.7–816.8 ms。
- 前 5 次成功运行使用基础提示，第 6 次成功运行开始使用历史预测。
- 后 5 次历史预测的完整耗时平均绝对误差：94.6 ms；平均绝对百分比误差：15.62%。样本较少，仅代表本机这批请求。
- 冻结预测、误差计算、成功样本筛选及结束后的 active_execution_count=0 均已核对。

另保留 1 次环境网络权限阻止的失败运行，错误为 HTTP_TRANSPORT_FAILED。Shell 直接访问同样报告 socket 权限错误；在获准联网的环境重启服务后成功。该失败未进入成功耗时样本。总计保留 11 条 Execution，没有创建 Credential。

## 配置与数据

已在当前 `.env` 的 EXECUTION_HTTP_ALLOWED_HOSTS 中追加 `jsonplaceholder.typicode.com`，保留原域名。服务已重启以加载配置，没有修改业务代码或其他节点的基础提示。

| 项目 | 值 |
| --- | --- |
| Workspace | `01M36G7YHJ9VGVE342HDHMCCA7` |
| Workflow | `01M36G7YZEA77FS9M852JK5WN9` |
| Node type | `custom_read_public_post`，版本 1 |
| 节点设置 | `{"post_id":1}` |

这些数据属于独立验证账号。可使用 [节点注册 JSON](examples/public-get-node.json) 在自己的 Workspace 注册相同节点。该 JSON 中的 duration_hint 是示例基础提示；当前 Workflow 已优先采用实测历史，并未把这次测量改成跨 Workflow 的全局模型。

所有执行 ID、冻结预测和观测结果见 [实测 JSON](public-get-validation.json)，不包含登录凭据。

## 在自己的 Workspace 重现

在项目根目录，先准备自己的 `$accessToken` 和有管理权限的 `$workspaceId`。目标 Workspace 尚未注册该名称的版本 1 时执行：

```powershell
$base = 'http://127.0.0.1:8080'
$headers = @{ Authorization = "Bearer $accessToken" }
$definition = Get-Content ./docs/examples/public-get-node.json -Raw
$nodeType = Invoke-RestMethod "$base/api/workspaces/$workspaceId/node-types" -Method Post -Headers $headers -ContentType 'application/json' -Body $definition
$publishBody = @{ revision = $nodeType.data.revision } | ConvertTo-Json -Compress
Invoke-RestMethod "$base/api/workspaces/$workspaceId/node-types/custom_read_public_post/versions/1/publish" -Method Post -Headers $headers -ContentType 'application/json' -Body $publishBody
$workflow = Invoke-RestMethod "$base/api/workspaces/$workspaceId/workflows" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"Public GET example"}'
$workflowId = $workflow.data.id
$nodeBody = @{
    revision = $workflow.data.revision
    node_type = 'custom_read_public_post'
    node_type_version = 1
    name = 'Read a sample post'
    position = @{ x = 0; y = 0 }
    setting = @{ post_id = 1 }
} | ConvertTo-Json -Depth 10 -Compress
$canvas = Invoke-RestMethod "$base/api/workflows/$workflowId/nodes" -Method Post -Headers $headers -ContentType 'application/json' -Body $nodeBody
$runBody = @{
    revision = $canvas.data.workflow.revision
    request_key = [guid]::NewGuid().ToString('N')
    input = @{}
} | ConvertTo-Json -Depth 10 -Compress
$run = Invoke-RestMethod "$base/api/workflows/$workflowId/test-runs" -Method Post -Headers $headers -ContentType 'application/json' -Body $runBody
$executionId = $run.data.id
Invoke-RestMethod "$base/api/executions/$executionId" -Headers $headers | ConvertTo-Json -Depth 20
Invoke-RestMethod "$base/api/executions/$executionId/analysis" -Headers $headers | ConvertTo-Json -Depth 20
```

启动是异步的，若尚未完成，稍后再次查询最后两个接口。启动遇到 409 时保留原 runBody 重试；成功后要产生新样本，才换新的 request_key。达到 5 次匹配成功样本后，下一次运行开始使用历史预测。

此结果验证通用 GET 请求，不代表 Discord 等服务的耗时，也没有验证慢响应、网络超时或运行中取消。
