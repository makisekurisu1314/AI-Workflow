# Workflow 统计、执行趋势与节点表现

## 接口

- GET /api/analytics/workflows/{workflow_id}/statistics
- GET /api/analytics/workflows/{workflow_id}/nodes
- GET /api/analytics/executions/trend?workspace_id={workspace_id}
- GET /api/analytics/workflows/{workflow_id}/report
- POST /api/analytics/ai/recommendation/{workflow_id}

使用 Bearer access token。没有新增独立 Analytics 权限，沿用 workflows.read。只包含未删除 Workspace、未删除 Workflow；任务关联执行还要满足当前 tasks.manage 或当前执行人的 tasks.work、当前验收人的 tasks.review。跨 Workspace 的 workflow_id 返回 404。统计不是 Workspace 全部成员可见的全局任务汇总。

## 统计口径

以执行 created_at 选择 [from,to) 区间，状态使用查询时的当前状态。创建于范围外、结束于范围内的执行不计入；创建于范围内、结束于范围外的执行仍计入。统计结果会随执行状态和当前权限变化。

返回 total_executions、queued_executions、running_executions、completed_executions、failed_executions、cancelled_executions。排队与运行分开；total 是这五类的合计。

success_rate 是 completed / (completed + failed)，取值 0–1；没有完成或失败样本时返回 null，取消不计入分母。

average_turnaround_ms 为有效终态记录的 finished_at - created_at 均值，单位毫秒，包含排队时间。包括完成、失败、取消；缺失或结束早于创建的时间不计入均值。duration_samples 表示有效样本数；没有样本时均值 null。现有时间字段不能提供纯运行耗时，此接口不混用这两个指标。

空数据仍返回完整响应和零计数，不返回 404。不存在、已删除或没有成员访问资格的资源返回 404；成员缺少 workflows.read 返回 403。

## 时间与版本筛选

三个接口均支持 mode（默认 published）、from、to（RFC3339）、version（正整数）。统计默认最近 30 天。to 默认当前 UTC；只传 from 时使用该 from 和当前时间，只传 to 时从 to 向前取默认窗口。时间统一截取到 MongoDB 毫秒精度；from 必须早于 to，最大跨度 366 天，支持年份 1970–9998。版本没有执行时正常返回零。

趋势额外要求 workspace_id，可指定 workflow_id；version 必须同时指定 workflow_id。

| period | 默认时间范围 | 默认 interval |
| --- | --- | --- |
| day | 最近 1 天 | hour |
| week | 最近 7 天 | day |
| month（默认） | 最近 30 天 | day |
| year | 最近 365 天 | month |

interval 可显式指定 hour、day、week、month，最多 1000 个时间桶。period 是默认滚动窗口，不是自然月／年；显式 from/to 优先，interval 未指定时仍根据 period 选择。

时间桶使用 UTC 自然边界，周一为每周起点。bucket_start 可能早于 from，首尾桶仅统计请求范围内的数据。空桶补零并按时间升序。趋势 data 为包含 workspace_id、workflow_id、version、from、to、interval、points 的对象。

## 存储与审计

MongoDB 聚合先按 Workspace、Workflow、版本及创建时间过滤，再按 Workflow 和 Task 权限过滤，最后分组。使用对应创建时间索引，聚合最长 10 秒；存储不可用或超时返回 503 ANALYTICS_UNAVAILABLE。不把执行输入、输出、节点内容或附件读回 API。

成功读取及拒绝／失败请求接入 analytics.access 审计。分析查询不修改执行数据。执行引擎已新增节点 started_at/finished_at；历史耗时预测和规则建议已实现，详见 [prediction.md](prediction.md)；外部 AI 建议仍为 planned。

## PowerShell

使用已有登录 access token、Workspace ID 和 Workflow ID：

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $accessToken" }
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/statistics" -Headers $headers
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/statistics?version=1" -Headers $headers
$trend = Invoke-RestMethod "$base/api/analytics/executions/trend?workspace_id=$workspaceId&period=week" -Headers $headers
$trend.data.points | Format-Table bucket_start, total_executions, completed_executions, failed_executions
Invoke-RestMethod "$base/api/analytics/executions/trend?workspace_id=$workspaceId&workflow_id=$workflowId&version=1&period=day&interval=hour" -Headers $headers
$from = [Uri]::EscapeDataString([DateTime]::UtcNow.AddDays(-7).ToString("o"))
$to = [Uri]::EscapeDataString([DateTime]::UtcNow.ToString("o"))
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/statistics?from=$from&to=$to" -Headers $headers
```

请求同一 Workflow、版本和 from/to 时，趋势每个状态的合计应与统计对应计数一致；运行中的任务变化可能让先后两次查询不同。本文仅提供手动命令，不执行请求、不创建测试数据。


## 节点表现

GET /api/analytics/workflows/{workflow_id}/nodes 支持 from、to、version，使用相同的创建时间范围、Workspace 和 Task 权限过滤。响应 data 包含 workspace_id、workflow_id、version、from、to、nodes。

每个节点按 Workflow 发布版本和 node_id 独立统计，避免同一节点跨版本改变配置后混合数据。名称、类型、类型版本来自对应发布快照；草稿改名不影响结果。元数据异常缺失时这些字段为 null，计数仍保留。结果按 version、node_id 升序，超过 1000 组返回 400，请缩小范围或指定 version。

- total_runs：该版本该节点出现在可见执行记录中的次数，包括未开始或跳过。
- started_runs：具有 started_at 的次数，包括还在运行及开始后取消的记录。
- pending_runs、running_runs、completed_runs、failed_runs、skipped_runs、cancelled_runs：当前各状态次数，其合计为 total_runs。
- failure_rate：failed / (completed + failed)，0–1；没有结果样本时 null。跳过、取消、未开始、运行中不计入分母。
- average_duration_ms、min_duration_ms、max_duration_ms：有效已结束样本的耗时统计；duration_samples 为样本数。

节点被 worker 选中后记录 started_at，准备配置或凭据失败也计为已开始的失败。完成、失败、取消时记录 finished_at；分支跳过和未开始即取消的节点只有 finished_at，不参与耗时计算。计时包含节点准备与状态持久化过程的观察开销，不包含选中前的排队时间，不代表纯 HTTP 请求或 CPU 耗时。

耗时样本包括已完成、失败和开始后取消，要求起止时间有效且结束不早于开始。运行中的节点不计入平均耗时。进程中断时无法知道实际停止时刻，租约恢复记录的是发现中断的时间，可能包含租约等待时间。

历史数据如果没有节点时间戳，不会推算或补造时间；其状态计数仍可聚合，但无有效时间戳的记录不进入耗时样本。没有执行数据返回 nodes=[]，不补造不存在的执行样本。

```powershell
$nodes = Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/nodes" -Headers $headers
$nodes.data.nodes | Format-Table version, node_name, total_runs, started_runs, failed_runs, failure_rate, average_duration_ms, duration_samples
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/nodes?version=1" -Headers $headers
Invoke-RestMethod "$base/api/analytics/workflows/$workflowId/nodes?from=$from&to=$to&version=1" -Headers $headers
```

新执行的节点时间可从 GET /api/executions/{instance_id} 的 nodes[].started_at / finished_at 查看。应分别观察正常、失败、分支跳过和取消场景；本文没有自动执行这些请求。


## 草稿试运行筛选

默认 mode=published 排除草稿。指定 mode=draft 可单独统计试运行，需额外 workflows.update，不能与 version 同传。响应返回 mode；草稿节点 version=null，按 source_revision 与 node_id 分组，名称取独立试运行快照。详情和 Shell 示例见 [draft-test-runs.md](draft-test-runs.md)。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。

## JSON 报告导出

`GET /api/analytics/workflows/{workflow_id}/report` returns a downloadable JSON attachment containing the statistics, trend, node performance and deterministic rule-based recommendations. It supports the same `mode`, `from`, `to`, `version` and `entry_node_id` filters. Draft mode additionally requires `workflows.update`. The report uses the normal analytics task-visibility filters and does not call an AI provider.

The report may include `slowest_observed_node` when a node has at least five measured runs and positive average duration, and `frequent_failures` when at least five completed or failed runs have a failure rate of at least 20%. Recommendations are inspection hints; they do not modify workflows.

```powershell
Invoke-WebRequest "$base/api/analytics/workflows/$workflowId/report?from=$from&to=$to" `
    -Headers $headers -OutFile '.\workflow-analytics.json'
```

## AI 分析建议

`POST /api/analytics/ai/recommendation/{workflow_id}` accepts `{"analysis_type":"performance"}`. Supported types are `performance`, `reliability`, `bottlenecks` and `optimization`. It uses the most recent 30-day published analytics, optionally narrowed with `entry_node_id`, and requires `workflows.read` plus `credentials.use` for AI access. The Workspace's configured AI connection or enabled platform default is used. Existing AI quotas apply; the endpoint also allows ten requests per actor per 15 minutes per process.

Only aggregate workflow counts and up to twelve nodes with the highest failure/duration metrics are sent to the model. Execution inputs, outputs, mail content and credentials are not included. The API validates the structured response and node references, returns at most eight recommendations, and never applies changes automatically. Treat the returned advice as model-generated guidance that may be incomplete or incorrect.
