# 本地运行验证：并发、发布与任务

继续使用当前 MongoDB，通过独立验证账号执行 API。保留全部数据，没有新增自动化测试文件，没有调用 Discord、GitHub 或 ntfy。原始数据见 [runtime-calibration-local-followup.json](runtime-calibration-local-followup.json)。

## 发现并修复的问题

原先 `ExecutionRepository::claim()` 返回 `None` 同时表示队列为空和刚处理完一条执行。Worker 收到两种情况都会等待 `EXECUTION_POLL_INTERVAL_MS`，当前配置为 1000 ms。因此已有积压时，每结束一条执行仍会额外等待，放大排队耗时。

现在用 `ExecutionClaim` 区分 `Idle`、`Advanced` 和 `Job`。状态推进后立即继续检查队列；空队列和事务冲突仍按配置等待，存储错误保留原有退避。没有修改轮询配置、节点定义或预测公式。

## 修复前后实测

两轮各使用一个新 Workflow、一个 condition 节点及相同输入。先运行 6 次建立历史，再验证 20 个相同 request_key 请求的并发幂等，最后并发提交 20 个不同 request_key。收到明确的 409 后保留原请求重试。统计使用每个执行自身的创建至完成时间，不包含调用方在被拒绝后重试前的等待。

| 指标 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 20 个不同请求最终完成 | 20 | 20 |
| 完整耗时中位数 | 11,103 ms | 2,202 ms |
| 完整耗时最大值 | 17,731 ms | 4,186 ms |
| 预测平均绝对误差 | 9,737.825 ms | 1,657.425 ms |
| 预测平均绝对百分比误差 | 86.488% | 90.512% |
| 相同 key 首轮 202 / 409 | 15 / 5 | 13 / 7 |
| 不同 key 首轮 202 / 409 | 12 / 8 | 10 / 10 |

同 key 请求在两轮中均只创建一条执行。不同 key 请求全部完成，未把事务冲突当作额外的新请求。两轮是本机各一次实验，负载和事务竞争存在波动，不是性能 SLA。

耗时中位数降低约 80%，但百分比误差没有改善。更短的实际耗时会放大百分比误差，且当前模型仍只使用历史样本，未按实时队列负载调整。此修复解决额外等待，不代表并发预测已准确。下一项预测设计工作应是队列／worker 负载修正及相应样本隔离。旧历史样本仍按现有策略保留，部署调度改动后不会自动清空或按引擎版本分组。

## 本地验证结果

- 独立草稿执行并发幂等及不同请求并发完成。
- 正式发布执行成功；修改草稿后，原已发布版本保持原节点行为。
- 正式执行和 Task 执行的 estimate 为 null，没有伪造预测，也不进入草稿预测历史。
- 员工加入 Workspace，任务执行、提交、指定负责人验收完成；两条任务均保留为 completed。
- 10 个同 key 任务启动请求只生成一个执行；10 个并发验收仅一个 200，其余 409。
- 负责人不能代员工提交；员工不能代指定负责人验收。
- 24 节点链成功执行，节点时间戳没有重叠。
- 两次排队取消成功；取消后不生成成功预测误差，终态保持稳定。
- 缺少输入产生预期失败，后续队列继续正常执行。
- 完成、失败和取消后，Workspace 的 active_execution_count、active_task_count 均为 0。
- 修复后再次运行正式执行、任务提交与验收、失败及后续成功执行，结果正常。
- `cargo build --offline` 与 `cargo fmt --check` 通过。

共保留 **70 条执行：67 completed、1 failed、2 cancelled**。JSON 记录 204 项通过的断言，其中包括重复的逐请求检查；这不表示覆盖全部业务场景。

## 尚未验证或尚未实现

快速运行中的取消尝试未抢先成功：第一次顺序重试，以及后来两次并发取消实验，均遇到 revision 更新竞争，最终执行先完成。这些尝试没有错误地把 completed 改成 cancelled，但不能据此宣称运行中取消已充分验证。较慢的实际节点仍需验证取消与结果回写竞态。当前严格 revision 规则保留不变。

没有外部目标，因此第三方实际耗时、HTTP 网络超时、长时间外部调用及其取消行为暂未验证。24 节点链不等同于长时间 HTTP 调用。本报告记录的是当时验证范围；后续已加入正式执行与 Task 预测、匹配节点历史和队列预估，当前能力见 [统一预测](unified-prediction.md) 与 [队列预测](queue-prediction.md)，不代表这些后续功能已在本报告中实测；跨 Workflow 的类型统计仍未实现。

## 数据位置与复算

Workspace：`01M36F666JWSHZJE142GJFBK92`。Workflow、Task、验证用户和所有 Execution ID 位于 JSON；没有保存密码、token 或外部凭据。

在项目根目录用 PowerShell 复算：

```powershell
$report = Get-Content ./docs/runtime-calibration-local-followup.json -Raw | ConvertFrom-Json
foreach ($stage in 'before_fix', 'after_fix') {
    $samples = @($report.$stage.burst_analysis)
    $times = @($samples.actual_turnaround_ms | Sort-Object)
    [pscustomobject]@{
        Stage = $stage
        Samples = $samples.Count
        Median_ms = ($times[9] + $times[10]) / 2
        Max_ms = $times[-1]
        MAE_ms = ($samples | ForEach-Object { [Math]::Abs($_.error_ms) } | Measure-Object -Average).Average
        MAPE_percent = ($samples | Measure-Object absolute_error_percent -Average).Average
    }
}
$report.execution_status_counts
$report.active_counters
```
