# 队列负载修正

草稿预估、未保存画布预估和试运行冻结预测现在使用同一个队列模型。节点自身耗时仍来自匹配历史或 duration_hint；总耗时进一步考虑当前全局活动执行、节点间轮转、运行中节点的剩余时间、调度开销及空闲轮询。

正式执行和 Task 执行会作为共享 worker 的已有工作量参与模拟，也会在启动时冻结自己的预测。历史节点样本继续按当前 Workflow、输入和依赖指纹隔离，不跨 Workspace 学习节点类型耗时。

## 计算方式

1. 在 MongoDB 快照事务中按 updated_at、id 读取有限数量的 queued/running 执行。当前新执行尚未插入，不会重复计算自己。
2. 从各自固定快照、执行状态和节点预测构造剩余步骤。完成、跳过和已取消节点不再计费；可以确定的分支只保留对应路径。已有执行的节点证据来自其冻结预测；缺少证据的节点使用固定定义的基础提示。
3. 已在运行的节点优先占用 worker，成本扣除已运行时间。若已超过该节点估计上界，不再给出残余点估计，范围使用节点超时预算的剩余部分。
4. 每个执行按依赖顺序安排节点。一个节点完成后，该执行回到队尾；最后还有一次完成状态处理。模拟配置数量的 worker，直到目标执行完成，而不是把所有其他 Workflow 的全部剩余耗时直接加在目标前方。
5. 每个节点及完成状态处理附加调度基础开销；模拟开始时没有运行中节点，则加入 0 至一个轮询周期的初始等待，点估计取半个周期。

调度开销的点值来自配置，场景下界为 0、上界为配置值的 3 倍。三个场景分别模拟，并把返回范围扩展为包含点值。范围标记 composed_range，不是 P10/P90、置信区间或保证完成期限。

历史整图 turnaround 不会再加到队列模型上，否则会重复计算过去的排队时间。它仍保留作为证据；unadjusted_prediction 保存原先不读取当前队列时的选择，方便对比同一次执行的两种预测。

## 响应

| 字段 | 含义 |
| --- | --- |
| prediction / 画布 total | 最终选择；修正成功时 metric=turnaround |
| nodes[].prediction | 单个节点自身耗时，不含队列 |
| 画布 node_execution | 按当前分支组合的节点自身总耗时 |
| unadjusted_prediction | 队列调整前的选择，用于对照；仍需按其 metric 比较 |
| queue.status | adjusted、unavailable、not_applicable |
| queue.model_version | 当前为 1 |
| queue.worker_count | 配置的共享数据库 worker 总数 |
| queue.scanned_executions | 本次实际扫描的活动执行条数，可能只是有界子集 |
| queue.scan_limit_reached | 还有未扫描的活动执行 |
| queue.unknown_executions | 已扫描但无法构造剩余成本的执行条数 |
| queue.own_service_ms | 本执行节点成本及调度开销之和；不含其他执行的等待 |
| queue.estimated_delay_ms | 总点估计减自身服务点估计，含轮转等待和初始轮询 |
| queue.warnings | 模型假设与不确定性 |

节点有历史时，总预测通常为 mixed，因为仍包含配置的调度基础值。总预测 samples=0，节点各自保留真实证据数量。

队列超过扫描上限、存在无法估计的工作，或观察到的运行数超过配置 worker 数时，queue.status=unavailable。此时回退节点组合，metric=node_execution，不把未知等待当作零；estimated_delay_ms=null。分支或运行残余时间不确定时，可以保留 turnaround 范围但 expected_ms=null。无效图、缺少目标成本或空画布不模拟队列，status=not_applicable，保留原有诊断规则。

画布会返回 queue_estimate_is_approximate 或 queue_estimate_unavailable。前端需要结合 metric 显示“预计完成时间”或“节点执行时间”，不能仅显示一个没有口径的数字。

## AppConfig

| 环境变量 | 默认值 | 范围 |
| --- | ---: | --- |
| PREDICTION_WORKER_COUNT | 1 | 1–64 |
| PREDICTION_QUEUE_SCAN_LIMIT | 100 | 1–1000 |
| PREDICTION_SCHEDULING_OVERHEAD_MS | 50 | 0–60000 |
| EXECUTION_POLL_INTERVAL_MS | 1000 | 100–60000 |

前三项由 AppConfig.prediction 管理，轮询值来自 AppConfig.execution，避免维护两份不同的轮询配置。无需修改现有 .env 即可使用默认值，.env.example 已补齐配置。

PREDICTION_WORKER_COUNT 只是预测参数，不会启动额外 worker。当前每个 API 进程启动一个执行 worker；多个进程共享同一个数据库时，需要填写实际总数。本阶段没有自动发现 worker、处理下线容量或建模进程速度差异。

预测及活动队列查询仍受 10 秒预算约束。新增 status/updated_at/id 索引由启动初始化创建。没有新增 collection，也不在画布预估时创建执行或快照。全局队列返回聚合数量与时间假设，不返回其他 Workspace 的 ID、节点、设置、输入或输出。

## 冻结与限制

试运行入队事务同时冻结最终 prediction 和 queue；幂等重放不会按新队列重新预测。分析接口按冻结 metric 选择实际时间，未完成、失败、取消或没有点估计时不计算整体误差。没有回填以前运行的队列上下文。

这是当前时刻的近似预测：不包含随后到来的请求、CPU 负载、MongoDB 锁竞争、外部服务变化或失败概率。运行中分支如依赖尚未产生的输出，可能只能给宽范围。读取队列和提交之间仍可能有其他 Workspace 的新工作入队。节点定义的基础值不会被静默更新，调度开销也没有自动学习。

已有历史中的整图排队波动不再直接当作当前队列成本；但节点耗时仍可能受旧负载影响。实际验证与误差对比保存在 [queue-prediction-validation.json](queue-prediction-validation.json)。

## 本机验证

先积累 8 次成功试运行，再提交 20 个并发请求。用同一批执行的实际总耗时对比其冻结的 unadjusted_prediction 和 prediction，平均绝对误差分别为 1961.70 ms、1333.15 ms，降低约 32.04%。这批样本全部完成且都有点估计，但仍有超过一秒的平均误差，不能据此承诺完成期限或跨环境准确率。

另验证了新画布和已保存画布的队列修正、空图、环图、幂等重放、预测冻结、未知队列工作量。临时将扫描上限改为 1 后运行 12 次，10 次捕获到超限并正确回退为 node_execution；随后恢复默认配置。未知耗时的 HTTP 节点运行用于观察回退，该请求因当前执行环境网络限制失败，未将它作为网络耗时样本。

没有新增测试源码或 collection，保留运行数据和统计 JSON。构建及格式检查通过。

缩小队列查询字段后，再次验证 6 个并发成功执行及未知工作量回退。最终保留 48 条执行：46 次成功，2 次用于未知成本场景的环境网络失败；118 项断言通过，活动执行计数归零。最终服务使用默认扫描上限 100。
