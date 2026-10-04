# 基础结构约定

项目采用业务模块优先、模块内部按职责分层的结构，仍是一个 Rust crate 和一个 API 服务。没有拆微服务或新增数据库集合。原来的顶层 core、infrastructure、app/services、app/repositories 和 app/security 已迁入对应模块，不保留旧路径兼容导出。

```text
src/
  main.rs
  app/
    bootstrap.rs
    config.rs
    startup.rs
    state.rs
  modules/
    identity/
    workspace/
    workflow/
    node_catalog/
    execution/
    task/
    credential/
    notification/
    analytics/
    audit/
  api/routes/
  platform/
  shared/
```

| 位置 | 职责 |
| --- | --- |
| app/bootstrap.rs | 数据库、索引、节点安装、依赖组装、worker 和服务启动 |
| app/config.rs | 统一配置入口 AppConfig |
| app/startup.rs | HTTP router 和全局中间件组装 |
| app/state.rs | HTTP 边界使用的组装容器 |
| app/dependencies.rs | 从组装容器构造各 Service 和 worker 的专用依赖 |
| modules/<业务>/domain | 实体、状态与规则、计算模型；较小领域直接使用 domain.rs |
| modules/<业务>/application | 用例服务、repository trait、worker 协调 |
| modules/<业务>/infrastructure | Mongo 实现及具体适配器、事务内辅助逻辑 |
| modules/<业务>/api | 本业务路由、DTO；统一提供 api::router() |
| api/routes | 业务路由汇总、健康检查、认证入口、响应包装及 no-store 中间件 |
| platform | 邮件适配器、限流、共享 Workspace 事务协调 |
| shared | 通用 ID 等少量基础类型 |

## 模块归属

| 模块 | 业务范围 |
| --- | --- |
| identity | 用户资料、注册登录、邮箱验证、密码、Google 登录、会话 |
| workspace | Workspace、成员、角色、加入码、邀请和所有权 |
| workflow | 画布、节点实例、边、绑定、校验、发布快照 |
| node_catalog | 节点类型定义、注册、系统 JSON 安装、HTTP 声明与映射 |
| execution | 执行调度、worker、草稿运行、耗时预测、队列估算、运行进度 |
| task | 分配、提交、验收、优先级、截止时间及附件 |
| credential | 凭据、加密及使用权限 |
| notification | 站内通知、偏好、投递、提醒和清理 |
| analytics | Workflow 统计、执行趋势、节点表现 |
| audit | 审计契约、请求上下文、outbox、持久化和状态监控 |

Workflow 中的节点实例属于 workflow，节点类型的定义属于 node_catalog。预测暂时属于 execution，不另建独立模块。Task、Workspace、Execution 的通知生产者随各自业务保留，统一通知写入器属于 notification。

## 依赖约定

新增业务功能先找到所属模块，不再把 service、repository 和 DTO 集中放到顶层目录。路由汇总只调用各模块 api::router()；模块内部再组装自己的路由。模块之间使用明确的类型、服务或仓储契约，避免以 shared 作为通用业务目录。

Mongo 事务、审计 outbox 和通知写入保持原子性；事务内部辅助实现不作为外部公共 API。workspace_transaction 放在 platform，是多个 Mongo 适配器共用的权限与事务协调机制。通用 no-store 中间件不再归属 Workspace 路由。

Service 和两个后台 worker 已不再接受完整 AppState。各自的 Dependencies 与服务放在同一源文件，只列出直接依赖及所调用服务的必要依赖。跨服务调用通过明确的小型依赖对象传递，不使用 Deref 或指向 AppState 的引用绕过边界。原有 NotificationService 已直接接受 NotificationRepository，继续沿用。

HTTP handler 保留 State<AppState>，在调用 Service 时通过 app/dependencies.rs 组装专用对象。Arc 和邮件 Sender 的 clone 共享原有实例，限流器、连接池、仓储和队列不会在每次请求时重建。worker 启动时仅持有自己的依赖，不持有其他业务仓储。AppState 中的配置仍在 bootstrap 完成后才注入 worker。

WorkflowSnapshotValidator 定义在 workflow/application/snapshot_validator.rs，返回经过校验的节点定义及类型化 CredentialId。它通过关联类型 Transaction 表达事务上下文，应用契约不直接引用 MongoDB。MongoWorkflowRepository 在基础设施层实现该接口。bootstrap 将同一个 Arc 实例分别作为 WorkflowRepository 和快照校验器注入，Execution 不再自行构造或直接引用 MongoWorkflowRepository。

Execution 仍创建事务，并将当前 ClientSession 传给校验器。图、节点定义、凭据类型和权限在同一 session 校验；执行写入栅栏、计数和审计提交顺序保持不变。这里抽离的是草稿快照的依赖读取与校验契约，不会把正式版本读取或跨集合写入移出原事务。

BSON 日期适配集中在各业务模块 infrastructure/bson_models.rs，15 个独立的 *Document 存储 DTO 通过 From 转换连接领域模型。领域模型使用普通 Serde 与 chrono 日期，不依赖 MongoDB 日期序列化；存储 DTO 保留 BSON Date、可空日期、字段默认值及省略规则。节点运行、任务提交与附件使用嵌套存储 DTO，版本快照继续展开摘要字段。TaskAttachmentBlob 是基础设施二进制记录，领域附件下载使用 Vec<u8>。

MongoDB 类型化集合读取后显式转换为领域模型；原始 Document 写入、列表聚合、审计 outbox 与本地 spool 也通过存储 DTO 编解码。新增持久化字段需要同步领域与存储模型及转换。公开 API 继续使用响应 DTO，无存储差异的枚举与值对象可复用领域定义。

HTTP 执行通过 execution/application/http_executor.rs 的 HttpNodeExecutor 接口注入。worker 不再引用 reqwest，也不接收凭据解密器。execution/infrastructure/reqwest_executor.rs 负责解密、DNS、公网目标检查、发送和重试；http_mapping.rs 负责构造 reqwest 请求与映射响应。node_catalog/domain/http.rs 仅保留声明结构、字段绑定及头名称/值等纯规则校验，不包含 Request、HeaderMap 或明文 CredentialMaterial。

HTTP 适配器保留固定 HTTPS 白名单、公网 IPv4 校验、DNS 地址固定、禁用代理与跳转、响应大小限制、敏感头标记和仅 GET 传输失败重试。应用 worker 仍控制所有尝试共用的节点预算、租约检查与结果持久化。

仍未完全隔离的部分包括部分具体安全适配器和跨集合持久化逻辑。后续可按实际需求细化安全接口和事务写入契约；不能为了消除依赖拆散原子事务。

执行 route 已统一通过 ExecutionService。事务内权限检查保留在 repository，避免检查与写入之间被撤权绕过。启动、领取、完成、取消与活跃计数仍在相应事务中处理，不将这些写入拆成独立步骤。

Workspace、成员、Workflow、节点、凭据与执行接口共用 request_auth 认证入口，继续调用原 AuthService 校验 token、会话和账号状态，不再互相借用某个业务 route 的认证函数。

## 时间

Workflow、版本、凭据、Task 及 Execution 的业务时间在 Rust 使用 DateTime<Utc>，数据库使用 BSON Date，API DTO 输出 ISO 8601 UTC 字符串。Execution 的 created_at、updated_at、finished_at、lease_until，以及 Task 提交和验收时间已统一。lease_until 不暴露给 API。可空时间返回 null。

JWT 标准时间戳、审计监控的计数/时长，以及已有内部过期计算保留原协议和单位；不把持续时长当作日期转换。新增业务接口不直接输出内部 epoch 值。

## 查询模型和响应

完整 Execution 必须包含 input 和 nodes，缺少字段不能通过默认空集合伪装成完整实体。列表 projection 使用独立 ExecutionSummary，排除节点结果、输入、request_key、领取信息与审计 outbox。详情和列表分别通过明确的 DTO 返回。

NodeRunResponse 与 NodeTypeResponse 明确列出对外字段；新增存储字段不会自动进入响应。节点配置字段、端口、绑定等公开值对象仍可复用领域类型，不强制为每个值对象建立重复模型。

## 执行能力

节点定义不保存 executable。节点 API 中该字段由发布状态和 execution 定义计算，表示当前存在对应执行器；它不授予权限，也不保证凭据或 HTTP 目标可用。

版本响应与画布校验响应不返回固定 executable=true/false。画布校验只报告 graph_and_node_settings 范围的结果，版本快照只描述已发布内容，实际运行入口检查执行权限与资源限制。

系统 JSON 仍定义节点展示、字段和端口。Condition 要求 variable/operator/value 字符串、matched 布尔输出及 true/false 端口。安装和发布阶段检查这些契约，避免配置与执行器各说一套。自定义节点继续使用 HTTP 声明式执行定义，不执行数据库中的任意代码。

## 并发与审计

保留 workflow/definition revision、执行 revision、启动 request_key 唯一索引、节点租约和 Workspace 写入冲突保护，它们处理不同层面的并发。active_execution_count 是事务维护的内部计数，前端不能修改，元数据更新不会覆盖它。

执行审计动作集中在 modules/audit/domain.rs，与其他业务模块共用命名来源。输入/输出容量、活跃执行限制、单节点预算及领取有效期集中定义，避免 worker 与 repository 的数字分散后发生偏差。

## 本次变更边界

当前结构整理包括代码组织、模块声明、引用路径、内部可见性、专用依赖注入、快照校验契约、BSON 序列化适配、HTTP 执行接口和启动组装位置。HTTP 路径、请求与响应结构、数据库集合与字段、配置键和业务事务逻辑保持原有设计，不执行数据库迁移或清理。

完成 cargo check --offline 与 cargo fmt --check。没有新增测试源码、临时测试文件或执行 API/MongoDB 验证；集中实际验证仍待后续进行。编译通过不代表已经完成运行时回归验证。

## 独立任务

Task 属于 Workspace，固定引用发布版本。任务成员权限与一般 Workflow 执行权限分开；任务执行记录保留 task_id。提交和验收是单独的事务状态转换，execution.completed 不修改 Task 为 completed。任务写入、执行计数、Workspace 权限栅栏和审计 outbox 原子提交；Task/Workflow/Workspace revision 各自独立。列表使用摘要 DTO，历史提交只在详情返回。详见 [任务](tasks.md)。

Task 截止时间以 BSON Date 持久化，overdue 由截止时间、终态及当前时间计算；优先级只标记任务，不改变执行引擎调度。附件字节保存在独立 task_attachments 文档，元数据在 Task 中，提交通过 attachment_ids 引用。新增文件与 Task revision/审计同事务提交。批量分配以 task_batches 唯一请求键防止重复创建，所有任务和计数原子提交；每条任务使用独立审计事件 ID。附件大小配置集中在 AppConfig.task。


## 通知

站内通知通过 notification_writer 统一在业务事务内写入，Task、Workspace membership、Execution 各有生产者。notification_worker 调用通知仓储进行截止时间扫描；配置来自 AppConfig.notification。收件人由业务生产者按当前权限决定，写入器负责去重及跳过用户自身操作；系统事件 actor_id=null。详细投递、权限和配置规则见 [notifications.md](notifications.md)。

通知投递由 notification_worker 独立循环处理持久化邮件租约；清理保留最小去重记录。SSE 接口定期读取收件箱并复查 session，通过 Bearer header 鉴权，支持多实例。通知偏好保存在 notification_preferences，默认仅启用站内通知。


## Trigger 模块

trigger 模块提供激活配置、调度与 Webhook 接入。定义来自节点，启用时绑定已发布版本；注册配置和定时推进与 Execution 入队共享事务写入栅栏。每个 execution 保存所选入口子图的独立快照，领域模型不依赖 BSON。旧顶层 Workflow.trigger 已移除。详见 [触发节点](triggers.md)。

Webhook 验签与接收处理位于 trigger/infrastructure/webhook_receive.rs；投递元数据、权限查询和 TTL 索引位于 webhook_deliveries.rs，HTTP 管理接口独立于公开接收接口。accepted 状态由执行入队事务同时写入，避免跨集合分步提交；公开领域记录使用 UTC 时间，存储 DTO 负责 BSON Date。

OAuth 使用 credential 模块中的 OAuthProvider 与 OAuthStore 接口；GitHub HTTP 和 MongoDB 实现位于 infrastructure，应用服务负责授权、刷新和断开。AppConfig 管理供应商配置，执行器通过 OAuthService 获取当前令牌，API 只返回 metadata。详见 [OAuth 连接](oauth-connections.md)。

历史数据的 preview/archive 策略、持久目录、监控接口和归档后 API 行为见 [数据保留与归档](data-retention.md)。默认关闭，任务执行不自动清理。

AI uses an independent module with AiProvider, AiStore and AiSecrets ports. The execution worker depends on AiNodeExecutor; adapters supply compatible HTTP, encrypted credential access and MongoDB reservations. See [AI](ai.md).
