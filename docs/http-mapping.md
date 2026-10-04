# HTTP 请求与响应映射

通过现有节点注册 API 或系统 JSON 安装使用 execution 结构。完整可注册请求见 [http-node.json](examples/http-node.json)。已发布定义可通过[Workflow 执行接口](executions.md)运行；没有试发请求或显示秘密的预览 API。executable 表示已发布定义有执行器支持。

声明结构与纯规则校验位于 `modules/node_catalog/domain/http.rs`。请求构造与响应解析位于 `modules/execution/infrastructure/http_mapping.rs`；prepare 接收已解析的 setting 和可选 CredentialMaterial，返回仅在基础设施内部使用的 reqwest Request、响应大小限制与重试元数据。

`execution/application/http_executor.rs` 定义 HttpNodeExecutor 接口。`execution/infrastructure/reqwest_executor.rs` 实现授权后的凭据解密、目标检查、发送和响应映射。`execution/application/execution_worker.rs` 通过注入的接口执行 HTTP 节点，继续负责整个节点预算与结果持久化，不引用 reqwest 类型。

请求规则：

- url 是固定 HTTPS base URL，不接受 userinfo、query、fragment 或动态 host。path 为追加的路径段，每段分别编码；不使用 URL 文本替换。空字符串、`.`、`..` 动态路径段拒绝。
- path、query、headers 使用 source=setting/field 或 source=literal/value。文本位置只接受非 null 字符串、数字、布尔值；不自动忽略缺失或 null。query 会进行 URL 编码。
- body 可省略/null 表示无 body；GET 不允许 body。body 使用 source=setting/literal/object/array，其中 object.fields 和 array.items 可递归组合，literal 内的 JSON 原样保留。JSON null body 要写 {"source":"literal","value":null}。JSON body 自动设置 Content-Type: application/json。
- header 名称不区分大小写，重复项拒绝。Host、Content-Length、连接管理、代理认证、Cookie 等保留头不能配置；Authorization 只能由凭据注入。header 值拒绝 CR/LF 等非法内容。
- credential_field 与 credential_injection 必须同时提供或同时省略。bearer 注入 Authorization: Bearer <secret>，api_key 注入指定 header 的原始 secret。凭据 ID、类型都必须匹配。凭据字段不能出现在普通请求映射中，注入的 header 标记 sensitive；无公开响应会返回请求头或秘密。
- 设置 credentials.use 权限及凭据归属检查沿用凭据管理；凭据类型匹配在画布校验及保存事务中复查。当前输出/字段引用仍采用既有 primitive 类型规则。

响应规则：

- success_statuses 是明确接受的状态码列表。它不意味着自动跟随重定向。
- response 每个键对应一个 data_outputs，必须完整覆盖且不能有额外键。
- source=json 使用 JSON Pointer，如 /data/id、/items/0/name，`~0` 和 `~1` 分别表示 `~` 与 `/`，空 pointer 表示整份 JSON。只有存在 JSON 映射时才解析 body。
- source=header/name 取第一个对应 header 文本，输出必须是 string；敏感响应头不允许映射。source=status_code 输出必须是 integer。
- 缺失 JSON 字段/header 一律报错；显式 null 依据 nullable 决定，不把缺失当作 null。最终输出检查类型，紧凑 JSON 总大小最多 8192 字节。

限制：最多 32 个追加路径段、64 个 query 项、32 个普通 header；query 键最多 256 字节，不允许控制字符。模板深度最多 16、节点数最多 512，JSON body 最多 64 KiB。最终 URL 最多 8192 字节，全部请求 header 名称和值合计最多 16 KiB。响应 body 上限由 max_response_bytes 指定，范围 1–1048576。success_statuses 最多 64 个不重复状态码，200–599；timeout_seconds 为 1–120，max_retries 为 0–5。重试只是配置，非幂等请求是否可重试要由未来执行策略决定。

网络执行器使用精确 HTTPS 域名白名单、公网 IPv4 校验与 DNS 地址固定，禁用代理和跳转，并在读取响应流期间限制大小。凭据授权纳入事务审计。GET 仅在传输失败时使用 max_retries；其他方法和 HTTP 状态失败不自动重试。所有尝试共用 130 秒预算。不要记录已组装的请求 body、完整 URL 或原始响应；响应服务可能回显用户输入或秘密。

本次替换了旧 HTTP execution 结构，不保留旧 body 字段映射兼容。已有开发期 HTTP 节点定义需要按新 JSON 重新注册；task/condition 的安装定义保持不变。本次未修改数据库。

验证：cargo check --locked、格式检查、OpenAPI 和完整注册 JSON 示例校验通过。临时程序通过路径编码、query、嵌套 body、敏感凭据 header、凭据类型、响应状态/缺失/null/类型/大小限制、保留 header 拒绝和 BSON 往返检查。临时源码已删除；没有发送网络请求，也没有运行数据库事务并发集成验证。

本轮模块解耦仅做 cargo check --offline 和格式检查，没有重新执行上文历史验证场景，也没有发送外部请求或写入测试数据；集中 API 回归仍待后续进行。

节点映射现支持结构化 JSON input、object/array 输出、JSON Pointer 与字符串模板；Workflow variables 仍为字符串。输入总大小仍为 8192 字节，详细规则见 [节点数据映射](node-data-mapping.md#嵌套字段数组与字符串模板)。
