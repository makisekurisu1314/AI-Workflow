# 历史数据保留与文件归档

默认 RETENTION_MODE=off，不扫描、归档或清理历史业务数据。归档使用独立 retention 模块，通过 RetentionStore 和 ArchiveSink 接口隔离 MongoDB 与文件存储，配置统一在 AppConfig。

## 配置

| 配置 | 默认 | 范围/用途 |
| --- | --- | --- |
| RETENTION_MODE | off | off、preview、archive |
| RETENTION_ARCHIVE_DIR | .data-archive | 持久目录，生产建议绝对路径 |
| RETENTION_EXECUTION_DAYS | 180 | 1–3650，必须大于等于 PREDICTION_LOOKBACK_DAYS |
| RETENTION_AUDIT_DAYS | 365 | 1–3650 |
| RETENTION_BATCH_SIZE | 5 | 1–25，每轮每种来源的最大候选数 |
| RETENTION_INTERVAL_SECONDS | 3600 | 60–86400，上一轮完成后等待 |

天数是产品默认值，不代表法定保留期限。执行按 finished_at，审计按 occurred_at，使用 UTC 且严格早于截止时间。preview/archive 启动时建立扫描索引；preview 不写归档文件、不修改历史记录。每轮最多各扫描一个批次，状态中的 candidates 是本轮数量，不是全部积压数量。

## 保护范围

- 只处理 completed、failed、cancelled 的过期执行；queued/running 不处理。
- 任何 task_id 非空的执行连同快照保留，包含已完成任务，保障提交和验收依据。
- 含待投递 _audit_outbox 的业务记录不处理，下一轮再判断。
- 不清理 workflow_versions、任务、附件、Workflow、Workspace、凭据或节点定义。
- 执行摘要和 request_key 保留，旧请求无法因记录消失再次创建执行。
- 节点状态、开始/结束时间、错误码和端口结果保留；现有 Workflow 趋势与节点耗时统计继续使用这些字段。预测采样明确排除 archived 执行，保留期限不能短于预测回看窗口。

执行快照只随其执行在同一 MongoDB 事务内删除，不单独给快照建立 TTL。缺失快照、导出失败或数据变化时不清理该执行。Webhook delivery 和 retry_of 引用仍可指向保留的摘要；并不意味着过期执行仍可重跑。

## 文件格式与清理

每条候选写入一个 BSON 包：schema_version=1、source、record、snapshot；审计包 snapshot=null。文件位于 executions/ 或 audit_events/，名称为 SHA256(ID)-SHA256(文件内容).bson，不使用用户名称构造路径。

先写唯一 .pending 文件并 sync_all，再以不覆盖已有文件的硬链接发布到目标路径，读回核对完整内容后才允许数据库事务清理。目录所在文件系统必须支持硬链接。文件已存在时仍核对内容；内容不符会停止本轮，不能覆盖损坏文件后继续删除数据。Linux/Unix 还同步父目录。

事务重新读取原记录和快照，与已归档字节比较；并发变化则保留源数据。执行清理 input、节点 outputs、estimate，并删除对应 execution_snapshots；保留其余摘要、时间统计、revision、幂等键，设置 archived=true、archived_at 和 archive={path,sha256,bytes}。审计压缩为 _id、id、occurred_at 和同样的归档定位字段，原事件全文在归档文件中。审计 dispatcher 仍使用 id + setOnInsert，保留的 ID 阻止迟到重投递再次生成已归档事件。

MongoDB 文档数不一定明显减少：执行与审计保留小记录，快照文档被删除。目标是减少大字段及快照占用，且不破坏幂等和统计。MongoDB 释放的空间通常先供自身重用，不承诺磁盘文件立即缩小。

文件归档不是备份。归档包可能含用户输入、节点输出和审计内容，当前未额外加密；目录须限制应用/运维访问并纳入备份，不能放在公开静态目录或临时磁盘。多实例必须共享同一持久目录和一致配置；并发通过不可覆盖文件发布与数据库事务保证不会重复清理。

中断可能留下 .pending 或已经落盘但未引用的完整包；不自动删除这些文件。归档文件、执行幂等标记和审计去重标记暂时无限期保留，后续磁盘生命周期须另行制定。当前不提供在线恢复/下载接口，也不自动回读归档执行。恢复由运维核对 archive.sha256 和 BSON schema_version 后进行，不能把整个包装 BSON 直接当作 mongodump 输出导入。

## API 行为

执行列表与 Task 执行摘要新增 archived:boolean。归档执行详情、progress、analysis、retry、cancel，以及重放该 request_key，返回 410 EXECUTION_ARCHIVED（先执行对应接口的认证/权限检查）。有效性或并发检查更早失败时仍可能返回原错误码。列表保留摘要，不伪造空详情。任务执行不参与归档。

GET /api/internal/retention/status 使用现有 AUDIT_MONITOR_TOKEN，不接受普通用户 JWT。返回策略及本进程上一轮开始/结束时间、候选数、已归档数、冲突数、归档文件字节数、固定错误码。错误轮次返回 HTTP 503，正常/关闭为 200，未授权为 401。状态重启后清空，候选数和字节数不是累计值或节省空间量；归档路径及内容不通过状态接口暴露。

```powershell
$base = 'http://127.0.0.1:8080'
$monitorToken = Read-Host 'Monitoring token'
Invoke-RestMethod "$base/api/internal/retention/status" -Headers @{ Authorization = "Bearer $monitorToken" }
```

先在配置中使用 preview 并重启，观察候选数，再按实际保留要求切换 archive。此次实现未修改实际 .env，自动归档仍关闭。

## 本次验证

17 项检查通过：独立 MongoDB 上 14 项归档/清理验证，以及独立服务数据库上 3 项状态 API 验证。覆盖 off、preview、任务/活跃执行/未投递审计保护、BSON 包内容、重复归档、并发只提交一次、清理大字段并保留统计、重复清理、损坏文件、源数据变化、文件 I/O 失败、审计压缩与迟到重投递。状态 API 验证匿名 401、监控令牌读取 off 状态及 no-store。

验证数据库和归档样本保留，定位见 [验证记录](retention-validation-2026-10-03.json)。没有新增测试源码；一次性验证程序产物已清理。当前应用数据库没有执行归档或清理。cargo build --offline、cargo check --offline 和格式检查通过；OpenAPI 做了引用和唯一性静态检查，未做完整 Schema 验证。归档恢复与所有执行接口 410 分支尚未完成端到端回归。
