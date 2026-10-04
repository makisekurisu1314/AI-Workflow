# Workflow 耗时预测与执行对比

历史试运行数据用于耗时估计及规则建议，现已加入基础回退与统一误差口径，见 [unified-prediction.md](unified-prediction.md)。无需发布，也不依赖外部 AI 服务。首次拖入或配置未完成的节点现在可使用独立的基础模型与 [实时画布预估](canvas-estimates.md)，本文的历史统计口径保持不变。

## API

| Method | Path | 用途 |
| --- | --- | --- |
| POST | /api/workflows/{workflow_id}/estimate | 校验草稿，预览总耗时与节点耗时预测，不执行节点 |
| POST | /api/workflows/{workflow_id}/test-runs | 启动试运行，同时冻结当时的预测 |
| GET | /api/executions/{instance_id}/analysis | 查询冻结预测、实际耗时、误差及节点耗时占比 |

预测请求为 `{"revision":3,"input":{}}`。revision 必须是当前草稿 revision，input 与试运行使用同样的字符串字段规则。预测需要 workflows.read、workflows.update、workflows.execute；涉及凭据时需要 credentials.use。完整节点、设置、绑定、图和凭据校验与试运行一致；草稿过期返回 409。预览不会创建执行、发布版本或改变草稿 revision；内部事务使用现有写入栅栏协调权限与草稿修改，需要 MongoDB replica set/mongos。

执行对比使用执行详情的当前权限规则。草稿需要 read+update；正式任务执行仍受任务可见性限制。成功读取记录 analytics.access，operation 分别是 draft_estimate 和 execution_analysis；失败请求使用现有 API 审计。试运行保存预测与 execution.test_started 审计属于同一事务。

## 样本与计算

- 历史只使用相同 Workspace、Workflow 和完全相同 input 的完成／失败记录，排除取消和未完成记录。草稿只使用草稿试运行；正式执行只使用相同发布版本的非 Task 执行；Task 只使用相同任务、当前执行者和固定发布版本的执行。三类历史互不混用，任务重新分配后不会使用前任执行者的样本。
- 默认查看最近 90 天按创建时间倒序的最多 100 条完成或失败记录，再筛选完全相同的 input。扫描上限不是匹配样本数；达到上限且仍有记录时 sample_limit_reached=true。
- 总耗时使用成功完成且时间有效的记录，计算 finished_at - created_at，包含历史排队及调度时间。默认至少 5 个有效样本才返回 median_ms、p10_ms、p90_ms，采用排序后线性插值。
- 优先使用同 revision；不足时使用执行图未变化的其他 revision。节点匹配比较类型及版本、设置、绑定、上游依赖、input、variables 和 trigger，忽略名称、画布位置和不改变连接含义的 edge ID。修改变量会保守地使相关历史匹配失效。
- 节点耗时只使用该节点成功完成且时间有效的记录，既可来自成功执行，也可来自后来其他节点失败的执行。失败与 NODE_TIMEOUT 单独计数；未启动、跳过和取消节点不参与预测。
- 若图发生变化，只复用配置与上游依赖未变化的节点样本；总耗时没有足够匹配样本时返回 history_basis=insufficient_data、turnaround=null；最终 prediction 仍可通过节点历史／基础模型组合得到。不会把所有条件分支的节点耗时相加当成总耗时。

节点 duration=null 表示有效耗时样本不足；successful_samples、failed_samples、timeout_samples 保留实际计数。节点 history_basis 表示历史候选来源；basis 和 prediction 表示最终选择。

P10–P90 是历史分布范围，不是经过校准的置信区间，也不保证下一次完成时间。总耗时预测是成功完成条件下的估计；没有预测成功概率。当前队列已有有界近似模型，见 [queue-prediction.md](queue-prediction.md)。外部接口状态、数据变化、凭据原地更新、未来入队及 CPU/数据库竞争仍未建模，同样输入也可能触发不同路径。

## 预测冻结与误差

每次新的草稿试运行、正式执行和 Task 执行都会自动计算并保存自己的最终 estimate（包含 prediction），不要求先调用预览。预览和启动之间可能出现新样本，因此两次结果可能不同。重复 request_key 返回原执行及原预测，不重新计算。后续新增样本、编辑草稿或重启服务不会修改已有执行保存的预测。

GET 执行详情也返回 estimate。没有保存过预测的旧执行为 null；不会利用执行完成后的数据补算“运行前预测”。历史合法草稿记录仍可作为未来预测的样本。

analysis 返回：

- actual_turnaround_ms：终态实际总耗时；运行中为 null。
- error_ms：actual_compared_ms 减去冻结 prediction.expected_ms，正数表示实际更慢。
- absolute_error_percent：绝对误差 / actual_compared_ms × 100；实际为零时为 null。
- nodes[].duration_ms：已经结束且有有效起止时间的节点耗时。
- nodes[].measured_node_time_percent：占已测量节点耗时之和的百分比，不包含排队间隙；总和为零时为 null。
- nodes[].slowest：实际耗时最长的正耗时节点，并列时均为 true。

只有成功完成且保存了最终点预测的执行才计算整体误差；turnaround 预测比较总耗时，node_execution 预测比较节点耗时之和。失败、取消、运行中仍可查看已有节点测量，但不会把提前终止的耗时当成预测偏差。

## 建议代码

| code | 触发条件 | 可检查方向 |
| --- | --- | --- |
| slowest_observed_node | 有足够样本的节点中，中位耗时最高且大于零 | 检查外部请求耗时、响应体大小及是否有重复请求 |
| high_duration_variability | 有足够样本且 P90 ≥ max(中位数, 1ms) × 2 | 检查外部服务波动、限流或输入相关处理时间 |
| frequent_failures | 成功有效样本加失败样本达到最小数量，失败占比 ≥ 20% | 检查节点错误码、设置及凭据 |
| frequent_timeouts | 同一分母下 NODE_TIMEOUT 占比 ≥ 20% | 检查外部服务延迟与当前超时限制 |

这些是排查提示，不能证明某项修改一定更快；不会自动修改节点、增加重试或改变工作流并发方式。

## 配置

由 AppConfig.prediction 管理，修改后重启服务：

```dotenv
PREDICTION_LOOKBACK_DAYS=90
PREDICTION_SAMPLE_LIMIT=100
PREDICTION_MINIMUM_SAMPLES=5
```

lookback 支持 1–365 天，sample_limit 支持 5–200，minimum_samples 支持 3–sample_limit。预测计算总预算为 10 秒，超时或数据库错误返回 503 EXECUTION_STORAGE_UNAVAILABLE；不会把存储故障包装成“没有样本”。启动试运行时预测失败则整笔事务不提交，可使用同一个 request_key 重试。新增 Workspace/Workflow/mode/created_at/id 索引由启动初始化创建。

## PowerShell

以下命令由你手动运行。先准备合法草稿及 access token；试运行仍会产生真实 HTTP 副作用。

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $accessToken" }
$draft = Invoke-RestMethod "$base/api/workflows/$workflowId" -Headers $headers
$inputData = @{}
$previewBody = @{
    revision = $draft.data.revision
    input = $inputData
} | ConvertTo-Json -Depth 20 -Compress
$prediction = Invoke-RestMethod "$base/api/workflows/$workflowId/estimate" -Method Post -Headers $headers -ContentType "application/json" -Body $previewBody
$prediction.data | ConvertTo-Json -Depth 20

$runBody = @{
    revision = $draft.data.revision
    request_key = "predict-$([Guid]::NewGuid().ToString('N'))"
    input = $inputData
} | ConvertTo-Json -Depth 20 -Compress
$run = Invoke-RestMethod "$base/api/workflows/$workflowId/test-runs" -Method Post -Headers $headers -ContentType "application/json" -Body $runBody
$executionId = $run.data.id
$run.data.estimate | ConvertTo-Json -Depth 20

$detail = Invoke-RestMethod "$base/api/executions/$executionId" -Headers $headers
$detail.data.status
$analysis = Invoke-RestMethod "$base/api/executions/$executionId/analysis" -Headers $headers
$analysis.data | ConvertTo-Json -Depth 20
$analysis.data.nodes | Format-Table node_id, duration_ms, measured_node_time_percent, slowest
```

新 Workflow 没有历史时 turnaround=null，但有基础模型时 prediction 不为空。相同 revision 和 input 默认累计至少 5 次有效成功试运行之后，下一次预览或试运行才会采用节点历史；不足时仍可使用基础节点成本和队列模型。已经开始的执行不会在后来样本充足时改写冻结预测。运行未结束时可稍后手动再次查询 analysis。

本阶段未实现根据实时队列重新计算剩余时间、机器学习模型、自动节点改写或 Task 截止时间预测。

## 正式执行与 Task 执行

`POST /api/workflows/{workflow_id}/instances` 和 `POST /api/tasks/{task_id}/executions` 不需要增加请求字段，创建响应和执行详情直接返回 `data.estimate`。`GET /api/executions/{execution_id}/analysis` 使用冻结值计算误差。权限、Task 当前执行者检查、凭据权限、固定发布版本、单任务单活动执行和幂等重放规则保持一致。预测、执行和审计在同一事务保存。

`estimate.history_scope` 分别为 `draft_workflow`、`published_version`、`task_assignee`。发布版本历史充足时 `history_basis=same_version`；没有足够历史时使用固定节点定义中的基础耗时提示，再应用当前队列模型。未知节点成本仍可能导致 `prediction=null`，不会虚构时间。发布后的草稿编辑不会影响正式执行使用的定义。旧执行不补算预测，但满足筛选条件的实际耗时仍可作为新执行样本。

草稿 `/estimate` 保持原请求格式；正式版本和 Task 的独立预览见下文。Task 预测仅覆盖一次 Workflow 执行，不包含人工准备、提交等待、验收等待或截止时间达成概率。

## 正式预览和运行进度

| 方法 | 路径 | 请求 |
| --- | --- | --- |
| POST | `/api/workflows/{workflow_id}/versions/{version}/estimate` | `{"input":{}}` |
| POST | `/api/tasks/{task_id}/estimate` | `{"revision":1,"input":{}}` |
| GET | `/api/executions/{instance_id}/progress` | 无 |

两个预览接口返回 `data` 中的 WorkflowEstimate，与启动时预测结构一致。正式版本需要 workflows.read、workflows.execute；Task 需要 workflows.read、tasks.work 且必须是当前执行者，不要求 workflows.execute。有凭据引用时还需要 credentials.use。Task revision 过期、状态不可运行或已有活动执行返回 409。预览只读取快照，不改 Task、不创建执行、不调用外部节点、不占用队列容量；下一次启动会重新鉴权和预测。预览和启动之间的变化可能导致结果不同。

进度接口沿用执行详情权限，返回状态、revision、generated_at、observed_at、各状态节点数量、active_node_id、elapsed_ms 和剩余时间。成功完成、失败、取消均为 terminal，剩余时间均为 0；必须检查 status，不能把 0 当作成功。节点数量不是时间加权的完成百分比。

`remaining_basis=frozen_turnaround_countdown` 表示从启动时冻结的总耗时中减去已经经过的时间，不重新评估当前排队或节点成本。超过期望值时 `prediction_overdue=true`，`remaining_expected_ms` 和 `expected_completion_at` 为 null；超过原上界时 `remaining_max_ms` 也为 null。仍在运行不能用零倒计时承诺马上结束。

缺少冻结预测，或者原预测只有 node_execution（不含排队）时，remaining_basis=unavailable，剩余时间为 null，warnings 说明原因。旧执行不会在读取时补写预测。

前端可每 2–5 秒查询进度，terminal 后停止。优先按 revision，再按 generated_at 丢弃迟到响应；相同 revision 下倒计时仍会随时间更新。observed_at 是本次读取的执行状态更新时间，查询返回时状态可能已变化。所有接口均 no-store，成功及失败访问接入现有审计。

本批仅做编译和格式检查；正式预览、任务越权、竞态、倒计时与终态场景留到集中 API 验证。

### 正式版本、Task 预览与进度命令

准备 `$base`、`$accessToken`、`$workflowId`、`$version`、`$taskId` 和 `$executionId`。Task 预览使用当前执行者的 token。这些命令只做预览和查询，不启动执行；访问会产生审计记录。

```powershell
$headers = @{ Authorization = "Bearer $accessToken" }
$previewBody = @{ input = @{} } | ConvertTo-Json -Depth 20 -Compress
$preview = Invoke-RestMethod "$base/api/workflows/$workflowId/versions/$version/estimate" -Method Post -Headers $headers -ContentType "application/json" -Body $previewBody
$preview.data | ConvertTo-Json -Depth 20

$taskDetail = Invoke-RestMethod "$base/api/tasks/$taskId" -Headers $headers
$taskPreviewBody = @{
    revision = $taskDetail.data.revision
    input = @{}
} | ConvertTo-Json -Depth 20 -Compress
$taskPreview = Invoke-RestMethod "$base/api/tasks/$taskId/estimate" -Method Post -Headers $headers -ContentType "application/json" -Body $taskPreviewBody
$taskPreview.data | ConvertTo-Json -Depth 20

$progress = Invoke-RestMethod "$base/api/executions/$executionId/progress" -Headers $headers
$progress.data | ConvertTo-Json -Depth 20
```
