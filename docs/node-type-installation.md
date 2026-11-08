# 系统节点 JSON 初始安装

默认目录为 `resources/node-types`。通过 AppConfig 的 `NODE_TYPES_DIR` 可改为其他目录；相对路径以进程工作目录为基准，部署时应携带该目录或指定绝对路径。文件在启动时读取，不嵌入二进制，不支持热加载。

每个 `.json` 文件包含一个版本，格式与自定义节点注册请求一致：`node_type`、`version`、`definition`。参考 `condition.v3.json` 或 `discord_send_message.v2.json`。文件名便于管理，实际标识以 JSON 内容为准；仅扫描目录第一层。

新增系统节点：

1. 在目录中新增一个 JSON 文件，填写字段、端口、placement 和 execution。
2. 系统标识不能使用 `custom_` 前缀，该前缀保留给 Workspace 节点。
3. 重启应用。程序先读取和校验全部文件，再连接数据库安装。
4. 通过现有节点列表 API 查询已安装的 published 定义。

安装器自动设置 workspace_id=null、builtin=true、status=published、revision=1；executable 不持久化，API 根据发布状态和执行定义计算当前执行能力。JSON 不允许自行指定这些管理字段。系统节点可以使用已有的 http、condition 执行类型；增加新执行能力仍需实现后端代码。任务人员在独立 Task API 分配。

重复启动不会覆盖已有版本。同一标识和版本的内容不同会阻止启动，并提示冲突标识；修改已安装定义应增加 version，保留旧版本供现有画布使用。删除 JSON 文件不会删除或停用数据库记录。安装写入逐条幂等执行，数据库故障可能留下部分已安装记录，恢复后重启继续安装。

目录不存在、没有 JSON、JSON 格式错误、未知属性、重复标识/版本或定义校验失败时拒绝启动。每文件最多 64 KiB，定义内容仍受 49152 字节等现有约束。

运行时只查询数据库，不再按 Rust 白名单筛选系统节点。当前定义必须包含 data_outputs，画布节点存储必须包含 bindings；未提供旧数据兼容。缺少这些字段的开发数据需要重建，本次没有自动操作数据库。

本次同时把 NodeTypeDraft 移到领域层，让安装器与 API 共用定义字段、应用规则和校验。凭据管理已实现；HTTP 请求组装和响应映射已实现；通用 HTTP 网络执行器已实现，使用 AppConfig 域名白名单；平台级节点管理 API 尚未实现。

JSON 中必须提供 data_outputs，无数据输出时填 []。字段格式及引用规则详见 [节点数据映射](node-data-mapping.md)。

人工节点已移除，不保留旧 human_task 定义、等待中的执行或旧权限的兼容读取。未发布开发环境中，若保存过这些旧结构，需要重建相关开发数据及计数；本次不会自动清理数据库。

## 预装的易用节点

当前新增的节点目录、连接配置、设置示例见 [starter-nodes.md](starter-nodes.md)。所有第三方节点均通过 JSON 声明 HTTP 请求和输出映射，没有按平台硬编码执行器。

系统节点安装时允许同步展示文案：名称、说明、分类、字段标签、选择项标签、连接点标签和结果说明。设置字段、输出结构、连接点标识及执行定义仍不可变；行为变化必须创建新版本。当前条件节点在界面显示为 If / Else，出口仍显示 Yes / No；底层标识 condition、true、false 不变。节点选择器按 node_type 分组并优先展示最高 published version；既有画布仍按保存的版本加载。

设置字段支持可选 choice_labels，将机器选项映射到易懂名称。setting_schema 会同时提供 enum 和 oneOf 中的 const/title，前端显示 title、保存 const。HTTP api_key 凭据注入支持可选 prefix，例如 Discord 使用 "Bot "；前缀最多 64 个可打印 ASCII 字节，用户保存原始 token 即可。

节点 definition 支持 duration_hint（min_ms、default_ms、max_ms），用于首次拖入节点的基础耗时提示。注册、更新、安装共用约束校验；节点列表 API 返回该模型。未完成画布接口及前端防抖协议见 [canvas-estimates.md](canvas-estimates.md)。
