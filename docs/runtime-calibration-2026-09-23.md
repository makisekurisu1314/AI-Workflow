# 实际运行验证与校准：2026-09-23

后续已补做并发、正式发布和任务执行验证，并修复 worker 在队列有积压时的额外等待，详见 [本地后续报告](runtime-calibration-local-followup.md)。本页保留第一批运行的原始结果。

在当前本机 API 和 `ai_workflow` MongoDB 上运行，时间为马来西亚时间 2026-09-23 04:33–04:36。使用当前源码完成 `cargo build --offline` 后启动服务。`EXECUTION_POLL_INTERVAL_MS=1000`，`PREDICTION_MINIMUM_SAMPLES=5`。

本次创建独立验证账号：只为该新账号写入已验证状态和 Argon2id 密码哈希，然后通过正常登录接口获取会话。没有验证注册邮件流程。Workspace、Workflow、节点、边及执行均通过 API 创建。没有发送外部消息。

## 保留的数据

| 项目 | 值 |
| --- | --- |
| Workspace | `01M35D6749QZX6Q36Y35RM5FMK` |
| Workflow | `01M35D675MNDBKJZRKN7WVXBY1` |
| 验证用户 | `01M35D59QMND0PG1MN9XNKVZZC` |
| 执行 | 33 条：32 成功，1 条预期失败 |
| 执行快照 | 33 条 |

Workflow 最终保留三个 Choose a path 节点，根节点连接 Yes、No 两条分支。输入 `{"approval":"approved"}` 走 Yes，`{"approval":"rejected"}` 走 No。故意缺少输入的一次运行失败，未计入整图成功样本。

详细执行 ID、冻结预测、实际耗时及 125 项断言结果保存在 [原始统计 JSON](runtime-calibration-2026-09-23.json)。文件不包含密码、access token 或连接凭据。

## 单节点样本

同一草稿、相同输入，顺序运行 25 次。前 5 次采用基础预测，第 6 次起采用已有成功运行历史；每次误差均使用启动时冻结的预测，不使用后续样本重新拟合该次结果。

| 指标 | P10 | 中位数 | P90 |
| --- | ---: | ---: | ---: |
| 节点实际耗时 | 6 ms | 8 ms | 11 ms |
| 完整运行耗时 | 811.4 ms | 862 ms | 944.2 ms |
| 完整运行减节点耗时 | 804.2 ms | 855 ms | 937.6 ms |

第 6–25 次的完整运行预测平均绝对误差为 **41.575 ms**，平均绝对百分比误差为 **4.744%**。该阶段 85% 的实际耗时落在启动时的历史 P10–P90 范围内。20 个在线预测样本较少，这不是跨环境准确率保证。

节点预测前 5 次平均绝对误差为 8.2 ms，后 20 次为 1.725 ms。这两个阶段是不同样本，仅用于描述本次运行结果。

完整运行与节点耗时相差较大，符合当前 1000 ms worker 轮询及数据库调度方式。这里统计的是节点之外的总耗时，没有分别测量排队、数据库操作及 worker 唤醒耗时。不能把 8 ms 节点预测显示成用户点击后 8 ms 完成。

## 验证覆盖

- 冷启动使用基础提示；达到 5 个成功样本后使用历史数据。
- 启动响应、执行详情和分析接口保留相同的冻结预测。
- 对照实际时间戳核算节点时间、完整运行时间、误差及百分比。
- 幂等重放返回原执行和原预测，没有增加执行条数。
- 未保存但配置相同的画布复用历史；修改设置后回退到基础预测。
- 新画布没有跨 Workflow 复用历史；旧节点加新节点产生混合预测。
- 环图没有总预测；缺少设置的画布返回诊断。
- 已知分支只计算会执行的节点；未知分支返回范围而不提供点估计。
- Yes、No 分支分别实际运行，另一条分支跳过，节点按顺序执行。
- 缺少输入的失败运行不提供整次成功误差，也不计入匹配成功样本；不同输入分别匹配。
- MongoDB 中 33 条执行均保留冻结预测，另有 33 条执行快照。

## 校准结论与范围

该 Workflow 的单节点历史预测已从基础 1 ms 更新为实测中位数 8 ms；整图历史预测为 862 ms。后续真实运行继续通过已有历史选择机制更新，不需要额外模型集合。

本次没有修改全局节点 JSON、worker 配置或业务代码。新 Workflow 的 Choose a path 仍使用原始 `0 / 1 / 10 ms` 提示。当前历史仅在相同 Workflow、匹配输入和依赖配置中生效，尚不具备跨 Workflow 的节点类型校准能力。本机样本提示 1 ms 基础值偏乐观，但不能据此静默改写已发布节点定义，或把本机数据库开销当作所有部署的固定耗时。

Discord、GitHub、ntfy 未进行真实外部调用，其提示仍是未实测基础值。本次也未验证并发负载、长时间运行、网络超时、正式发布执行和任务执行的预测精度。

## Shell 重新计算

在项目根目录运行以下 PowerShell，可从保留的实测结果重新计算，无需账号或再次创建数据库数据：

```powershell
$report = Get-Content ./docs/runtime-calibration-2026-09-23.json -Raw | ConvertFrom-Json
$single = @($report.execution_observations | Where-Object source_revision -eq 2)
$historical = @($single | Where-Object { $_.prediction.basis -eq 'history' })
$mae = ($historical | ForEach-Object { [Math]::Abs($_.error_ms) } | Measure-Object -Average).Average
$mape = ($historical | Measure-Object absolute_error_percent -Average).Average
$covered = @($historical | Where-Object {
    $_.actual_turnaround_ms -ge $_.prediction.min_ms -and
    $_.actual_turnaround_ms -le $_.prediction.max_ms
}).Count
[pscustomobject]@{
    Runs = $report.runs
    Checks = $report.checks.Count
    HistoricalSamples = $historical.Count
    MAE_ms = [Math]::Round($mae, 3)
    MAPE_percent = [Math]::Round($mape, 3)
    RangeCoverage_percent = 100 * $covered / $historical.Count
}
```
