# 统一预测与执行误差

画布预估和保存草稿预估现在使用同一选择逻辑。前端读取最终选中的 prediction，不需要自行判断先用历史还是基础模型。

## 选择顺序

1. 每个节点优先使用足够数量、配置及上游依赖匹配的历史成功节点耗时；不足时使用固定版本定义中的 duration_hint。
2. 历史整图总耗时保留在 turnaround 和 unadjusted_prediction，作为原始证据和未修正对照。
3. 根据当前节点成本、全局活动队列和配置的 worker 数量模拟节点轮转，得到含等待与调度的 turnaround 预测；不会再次叠加历史整图等待。队列未知或超过扫描上限时，回退为 node_execution 并明确标记。
4. 可能执行的节点既没有匹配历史也没有基础提示时，总预测为 null。分支不确定时可返回范围，expected_ms=null。

历史筛选仍受 AppConfig.prediction 的时间范围、样本上限和最小数量约束，默认最近 90 天、最多扫描 100 条完成／失败记录、至少 5 个有效样本。仅使用同 Workspace、同 Workflow 且 input 完全相同的样本。草稿、非任务正式执行、Task 执行互相隔离；正式执行限定相同发布版本，Task 进一步限定相同任务和当前执行者。

历史 turnaround 包含过去样本的排队与调度耗时。最终 prediction 已加入当前队列的有界模拟，配置、近似规则与局限见 [queue-prediction.md](queue-prediction.md)。它不测量 CPU 或 MongoDB 锁竞争，不保证并发准确率。新建正式执行和 Task 执行也保存 estimate 并提供预测误差；旧执行不会补算运行前预测。

未保存的画布不能只凭 source_revision 相同就复用历史。服务端对照真实历史快照的执行配置指纹；修改设置、绑定、连接、变量或输入，会影响对应匹配。相同节点类型但不同 Node ID 不自动共享经验。当前仍不做跨 Workflow 的类型统计。

## 统一结果结构

```json
{
  "basis": "baseline",
  "metric": "node_execution",
  "range_kind": "composed_range",
  "min_ms": 200.0,
  "expected_ms": 1000.0,
  "max_ms": 5000.0,
  "samples": 0
}
```

| 字段 | 含义 |
| --- | --- |
| basis | history、baseline 或 mixed |
| metric | turnaround 含估计排队／调度；node_execution 只表示节点执行耗时之和 |
| range_kind | historical_percentiles 是原始历史 P10/P90；declared_range 是作者基础范围；composed_range 是图组合范围 |
| expected_ms | 预计耗时；路径不确定时为 null |
| samples | 单个直接历史预测的有效样本数；基础和图组合结果为 0，各节点保留自己的样本数 |

组合几个节点的分位数不等于整张图的分位数，因此 composed_range 不标成“P10–P90”或置信区间。基础值也不会伪装成历史样本。

读取位置：

- 画布接口：data.total、data.nodes[].prediction；data.node_execution 保留不含排队的节点组合。
- 队列解释：data.queue；试运行详情通过 data.estimate.queue 读取。
- 草稿、正式版本及 Task 预览：data.prediction、data.nodes[].prediction。
- 启动或查看执行：data.estimate.prediction、data.estimate.nodes[].prediction。
- 执行分析：data.estimate.prediction，并读取 comparison_metric、actual_compared_ms、error_ms。
- 执行进度：GET /api/executions/{instance_id}/progress，读取节点状态计数、remaining_basis 和 remaining_expected_ms；当前是冻结总耗时倒计时，不重新计算实时队列。

原始证据仍独立返回：画布 nodes[].duration 是注册定义的基础提示；保存草稿的 turnaround、nodes[].duration 是历史统计。history_basis 解释原始历史匹配来源，basis 表示最终选择。不要因 turnaround=null 或 history_basis=insufficient_data 就忽略已经存在的基础预测。

## 画布接入

原接口不变：POST /api/workspaces/{workspace_id}/canvas/estimate。

新建且未保存的 Workflow 不带 workflow_id，直接使用基础模型。编辑已有 Workflow 时可增加 workflow_id，服务端自动获取该 Workflow 的匹配历史，同时仍采用请求中的完整未保存画布。不会把当前数据库画布误当作请求画布。

workflow_id 必须属于 URL 指定 Workspace 且未删除；否则返回 404。仍需要 workflows.read + workflows.update，不要求执行或凭据使用权限。历史查询在 MongoDB 快照事务中读取，要求 replica set/mongos；不写入画布、执行、执行快照或独立预测集合。数据库故障返回错误，不悄悄伪装成“没有历史”。

已有的 300ms 防抖、request_id、canvas_revision 和丢弃过期响应规则不变。前端先用节点定义即时显示基础提示，服务器响应后读取 nodes[].prediction 和 total 替换；显示来源与 metric，避免把“节点约 1 秒”说成“点击后一定 1 秒结束”。请求中的 variables/input 必须反映当前编辑器完整内容；trigger 使用已保存 Workflow 当前配置。

## 冻结与对比

每次新的草稿试运行、正式执行和 Task 执行，会在入队事务中保存最终选中的基础／历史／混合预测，不需要先调用预览。请求幂等重放返回原预测，后续样本不会修改它。

执行成功后：

- turnaround 预测与 finished_at - created_at 比较。
- node_execution 预测与已执行节点的有效 finished_at - started_at 之和比较，排除队列等待及节点间调度间隙。
- actual_node_execution_ms 在执行终止且所有执行过的节点计时完整时才返回；计时缺失／无效时为 null。
- actual_compared_ms 指明当前误差使用的实际值，comparison_metric 和 comparison_basis 指明口径及来源。
- error_ms = actual_compared_ms - prediction.expected_ms；百分比用实际值作分母，实际为零时返回 null。
- 没有点估计、执行未完成、失败或取消时不计算整体误差。完成的节点仍可返回自己的冻结预测及误差。

首次运行只要有基础模型，也能产生误差对比。没有保存过最终预测的旧执行不会在完成后补算“运行前预测”。没有新增自动参数学习，观测误差不会直接修改已发布节点的 duration_hint。

## PowerShell

在已有 $workspaceId、$workflowId、$headers 和包含节点／连线的 $canvasPayload 基础上：

```powershell
$canvasPayload.workflow_id = $workflowId
$canvasPayload.request_id = "estimate-$([Guid]::NewGuid().ToString('N'))"
$canvasPayload.canvas_revision = 2
$body = $canvasPayload | ConvertTo-Json -Depth 30 -Compress
$preview = Invoke-RestMethod "$base/api/workspaces/$workspaceId/canvas/estimate" -Method Post -Headers $headers -ContentType "application/json" -Body $body
$preview.data.total
$preview.data.nodes | Select-Object node_id, basis, prediction, participation

$analysis = Invoke-RestMethod "$base/api/executions/$executionId/analysis" -Headers $headers
$analysis.data | Select-Object comparison_basis, comparison_metric, actual_compared_ms, error_ms, absolute_error_percent
$analysis.data.nodes | Select-Object node_id, duration_ms, prediction, error_ms
```

本文命令仅供手动调用。数据库文档增长说明见 [database-growth.md](database-growth.md)。
