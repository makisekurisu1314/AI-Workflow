# Workflow 基础管理

当前实现基础管理、画布编辑、图结构校验、发布版本快照与第一批[执行引擎](executions.md)。

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| POST | /api/workspaces/{workspace_id}/workflows | workflows.create |
| GET | /api/workspaces/{workspace_id}/workflows | workflows.read |
| GET | /api/workflows/{workflow_id} | workflows.read |
| PUT | /api/workflows/{workflow_id} | workflows.update |
| DELETE | /api/workflows/{workflow_id} | workflows.delete |

全部要求有效 JWT 和已验证邮箱。Workspace 必须有效且调用者是当前成员；跨 Workspace、已删除或不存在的资源返回 404，成员权限不足返回 403。创建者不获得额外权限。owner/admin 有上述四项以及 workflows.publish，member 可查看/创建/编辑但默认不能发布，viewer 只读；自定义角色保持原权限，由 owner 授权。成员权限子集比较同时包含这些新权限。

创建 body 为 {"name":"Example","description":"Optional"}，返回 201，初始 status=draft、revision=1。名称 trim 后 1–100 个 Unicode 字符，描述 trim 后最多 500 字符。允许同名，每次成功创建都生成新的 ID；未实现创建幂等键。

列表支持 after（上一页最后一个 ID）和 limit（1–100，默认 100），按 ID 升序，data 是数组。分页不是一致性快照。详情与列表只返回基础信息，不暴露节点 config、variables、内部审计 outbox 或软删除字段。

PUT body 为 {"name":"Updated","description":"","revision":1}。name/revision 必填，description 缺省或 null 保留，空字符串清空。禁止修改归属、创建者、状态或画布。更新成功 revision 加一。旧 revision 返回 409 WORKFLOW_CONFLICT；重新读取后再决定是否重试，避免覆盖其他人的编辑。

DELETE body 为 {"confirmation":"DELETE","revision":2}。软删除并增加 revision，保留内容及审计记录。之后详情、修改及重复删除返回 404，列表不再展示。删除 Workspace 后其 Workflow 同样不可访问，不自动物理清理。有 queued/running 执行时删除返回 409，需先完成或取消执行。未验收或未取消的 Task 也会阻止删除。

## MongoDB 事务与并发

写操作需要支持事务的 MongoDB replica set 或 sharded cluster；本地可使用单节点 replica set。单独的 standalone MongoDB 返回 503 WORKFLOW_TRANSACTIONS_REQUIRED，不能完成创建、修改或删除。程序不自动修改 MongoDB 配置。

事务内重新读取并检查 Workspace 权限，通过写入 Workspace 的 workflow_write_version 与成员移除、角色变更、所有权转移、Workspace 删除建立写冲突，然后保存 Workflow 和审计 outbox。并发事务冲突返回 409，不自动重放整个业务操作。成功提交前不会返回成功。

提交结果不确定时仅重试同一事务的 commit，最多三次；仍无法确认返回 500，此时应先查询状态，不要直接重复创建。创建没有幂等键，盲目重试可能生成额外 Workflow。

唯一 id 索引和 workspace_id/deleted/id 列表索引在启动时建立；写入前也确认索引。所有记录必须包含 deleted 和 revision，不保留旧结构回退。revision 是编辑并发版本，不是未来的发布版本。

## 审计与验证范围

workflow.created、workflow.updated、workflow.deleted 和业务变更原子保存；失败/拒绝请求由现有 API 审计中间件记录。事件带 actor、workflow target、workspace_id 和请求上下文；修改仅记录字段名，不记录描述、节点配置或密钥。成功读取不逐条写审计，沿用现有读接口策略。

本批执行编译、格式和 OpenAPI 校验，不新增测试文件。尚未完成 replica set 环境下的新接口 HTTP、撤权竞态及事务故障恢复验证。

## 画布与结构校验

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | /api/workflows/{workflow_id}/canvas | 完整画布 |
| POST | /api/workflows/{workflow_id}/validate | 校验已保存的图结构，无 body |
| POST | /api/workflows/{workflow_id}/nodes | 新增节点 |
| PUT / DELETE | /api/workflows/{workflow_id}/nodes/{node_id} | 替换/删除节点 |
| POST | /api/workflows/{workflow_id}/edges | 新增连线 |
| PUT / DELETE | /api/workflows/{workflow_id}/edges/{edge_id} | 替换/删除连线 |

读取和校验要求 workflows.read，修改要求 workflows.read 与 workflows.update，且仅限 draft。自定义角色的只写权限不能利用修改响应读取完整画布。每次修改都携带当前 revision，成功后加一并返回完整 Canvas，其中 workflow.revision 是下一次提交的版本。

节点请求字段：revision、node_type、node_type_version、name、position（x/y）、setting（JSON 对象）；POST/PUT 全部必填。服务器生成节点 ID。name trim 后 1–100 字符，node_type 为 1–64 位小写英文字母/数字/下划线；坐标必须有限且绝对值不超过 1000000；setting 紧凑 JSON 最大 8192 字节。PUT 替换节点全部可编辑字段，位置变化也通过此接口保存。

连线请求字段：revision、source_node_id、target_node_id、source_port、target_port；服务器生成连线 ID，两个节点必须存在于指定 Workflow。DELETE 节点/连线的 body 为 {"revision":当前版本}。删除节点同时清除关联连线，整个操作只增加一次 revision。

最多 200 节点、1000 连线；拒绝重复 ID、重复同节点及端口的连接、自连接、悬空引用及任何有向循环，包括独立循环子图。允许草稿为空、多个入口和未连接的节点。validate 对空图返回 valid=false；其他结构错误返回首个 errors 条目。该接口返回 scope=graph_and_node_settings，同时校验系统节点配置；不保证节点可执行或可发布。完整发布校验及运行规则见 workflow-versions.md、executions.md。

所有画布写入复用 MongoDB 事务，修改、revision 和 workflow.canvas_updated 审计原子提交。审计记录操作类型及字段名，不保存 setting 内容；setting 会向有读权限的成员返回，不应存放明文凭据。尚无撤销/重做、批量拖动或历史发布版本。

节点和连线字段已统一到 OpenAPI；旧 config/from/to 结构无兼容读取。数据库时间为 BSON Date，API 时间为 ISO 8601。此次执行编译、格式及 OpenAPI 校验，未新增测试文件，也未完成新接口的运行时事务验证。


## 节点注册表

GET /api/workspaces/{workspace_id}/node-types 或 GET /api/workflows/{workflow_id}/node-types 返回当前系统节点定义。要求 workflows.read、有效成员身份及已验证邮箱。拥有 `node_types.manage` 的成员可使用下述注册与管理接口；普通列表只返回已发布定义。

定义存入 node_types，以 workspace_id/node_type/version 为唯一键，系统类型 workspace_id=null。启动时从 NODE_TYPES_DIR 指定的 JSON 目录初始化系统节点（默认提供 task、condition 版本 1），已有同版本内容必须一致，否则启动失败。改变定义应发布新版本，不能修改已有版本；这是流程语义版本，不是旧结构兼容。程序不从数据库加载或执行用户代码。API 的 executable 表示已发布定义有执行器支持，HTTP 仍须通过运行时域名白名单。

前端使用 fields 渲染表单，setting_schema 是相同规则生成的 JSON Schema 2020-12，default_setting 是有默认值字段的准确集合。required 表示完整校验时必须存在，nullable 表示允许显式 null，两者独立。没有默认值的字段可以从 default_setting 中辨认。草稿可缺少必填项，但未知字段、错误类型、超限值或不允许的 null 一律拒绝。保存时只填充缺省默认值，绝不替换显式 null。错误响应为 422 INVALID_NODE_SETTINGS，error.details 提供 node_id、field、code、message，不包含提交的字段值。

| 类型 | 配置 | 输入 / 输出 |
| --- | --- | --- |
| condition | variable：完整校验必填，字符串 1–100 字符；operator：equals/not_equals，缺省填 equals；value：完整校验必填，字符串 0–1000 字符，空字符串有效 | in / true、false |

条件节点定义的是字符串变量比较，不接受可执行表达式；执行器已支持自动比较。每个输出端口最多一条边，输入端口无单独上限但仍受图容量限制。同一对节点可以使用不同条件输出端口分别连接。所有端口归属和连接数量在保存时检查，事务提交前再次验证。

创建节点示例 body：

```json
{"revision":1,"node_type":"condition","node_type_version":1,"name":"Condition","position":{"x":100,"y":100},"setting":{"variable":"approved","operator":"equals","value":"yes"},"bindings":{}}
```

创建连线示例 body（将占位 ID 替换为真实节点 ID）：

```json
{"revision":3,"source_node_id":"SOURCE_NODE_ID","target_node_id":"TARGET_NODE_ID","source_port":"next","target_port":"in"}
```

validate 保持只读，errors 返回图结构问题，node_errors 返回未填必填项等配置问题。草稿允许缺字段并不意味着 validate 会通过。旧节点缺少 node_type_version、旧连线缺少端口时不再接受；开发阶段重建对应测试画布。

节点注册验证：编译、格式及 OpenAPI 校验通过；临时程序验证了四种定义的 BSON 往返序列化、默认值、缺省/null、配置类型与范围、负责人归属及分支端口限制。实际生成的四份 JSON Schema 均通过标准校验，并验证了 12 个接受/拒绝案例。临时源码和输出已清理；未进行 HTTP/MongoDB 事务集成验证。

已按当前设计移除 start/end 系统节点；无入边节点为入口，无出边节点为路径终点。运行时注册表与事务校验统一读取数据库中的 published 定义，不再使用 Rust 系统类型白名单。移除安装文件不会删除已安装版本。已实现下述声明式 execution 配置及 Workspace 内自定义节点注册；实际执行规则见 executions.md。


## Workspace 自定义定义与生命周期

注册和管理要求 `node_types.manage`。可选列表要求 workflows.read，只返回 published 版本；GET /api/workspaces/{workspace_id}/node-types?include_unpublished=true 要求 `node_types.manage`，包含 draft/published/disabled，最多 200 个自定义版本加系统定义。所有定义在 node_types 保存。

| 方法 | 路径（前缀 /api/workspaces/{workspace_id}） | 行为 |
| --- | --- | --- |
| POST | /node-types | 注册指定名称/版本的草稿，revision=1 |
| GET | /node-types/{node_type}/versions/{version} | 查询本 Workspace 的自定义版本，要求 node_types.manage |
| PUT | /node-types/{node_type}/versions/{version} | 替换草稿定义，携带 revision |
| POST | /node-types/{node_type}/versions/{version}/publish | draft → published，body 为 revision |
| POST | /node-types/{node_type}/versions/{version}/disable | draft/published → disabled，body 为 revision |

系统类型不可通过这些接口修改。自定义标识必须为 custom_ 前缀加至少一个字符，总长 8–64，仅小写字母/数字/下划线；不同 Workspace 可以使用相同标识和版本。version 为客户端明确指定的正整数，不自动覆盖或重试创建。发布后定义不可编辑，要修改请注册新版本；停用为终态，不支持恢复或删除。revision 用于管理并发，version 用于画布固定语义，不能混用。

定义的 placement 为 start_only/end_only/middle_only/anywhere。start_only 不得定义输入端口且至少有一个输出；end_only 相反；middle_only 必须同时有输入输出。草稿保存允许暂时没有连线，但仍禁止 start_only 入边与 end_only 出边。完整校验要求 start_only 有出边、end_only 有入边、middle_only 两者都有；anywhere 不限制位置。入口位置与触发器无关。

注册 body 为 {"node_type":"custom_notify","version":1,"definition":{...}}，修改 body 为 {"revision":1,"definition":{...}}。definition 包括 name、description、category、placement、fields、inputs、outputs 和 execution。执行定义可以在草稿时省略/null，发布前必须填写。字段规则与默认值、唯一字段名、唯一端口 ID、类型匹配及引用关系都会验证，不能提交被忽略的未知字段。支持 string/integer/boolean/object/array 顶层配置字段；object/array 不提供内部属性 Schema，仍不支持自定义脚本。

自定义 execution 支持 HTTP 请求/响应模板，包含静态 HTTPS base URL、path、query、headers、嵌套 JSON body、凭据 header 注入和响应映射。完整契约见 [HTTP 映射](http-mapping.md)。发布定义后可通过 Workflow 发布快照执行；HTTP 请求需要配置域名白名单并通过凭据使用权限检查。

注册/修改/发布/停用使用 MongoDB 事务，在事务中复查调用者当前的 `node_types.manage` 权限并写入 Workspace，定义和审计 outbox 同时提交。权限变化和画布提交竞争 Workspace 写入，旧事务不会绕过撤权或停用。停用会导致既有引用验证失败，修复/删除对应节点后再保存图；不会自动迁移到另一个版本。审计记录 node_type.created/updated/published/disabled，不记录执行内容或设置值。

限制：每 Workspace 最多 200 个自定义定义（包含所有版本和状态），每定义最多 64 字段、每方向 16 端口、64 个 body 映射，定义序列化最多 49152 字节，请求最多 64 KiB。字段键和端口 ID 以小写字母开头，总长最多 64，仅字母/数字/下划线；字段描述最多 1000 字符，字符串长度约束最多 8192，整数边界不超过 JSON 安全整数范围。默认值合集还须满足节点 setting 的 8192 字节限制。

这是开发期的新结构，不提供旧 node_types 记录或旧唯一索引迁移。之前已初始化过该集合的开发数据库需要重建 node_types 后重启应用；本次未操作现有数据库。Workflow 中自定义节点只有在所属 Workspace 存在对应 published 定义时才能使用。

注册 HTTP 节点完整示例（POST /api/workspaces/{workspace_id}/node-types）：

```json
{
  "node_type": "custom_notify",
  "version": 1,
  "definition": {
    "name": "Notification",
    "description": "Send a message to an HTTPS endpoint",
    "category": "integration",
    "placement": "end_only",
    "fields": [
      {
        "key": "message",
        "label": "Message",
        "description": "Message to send",
        "kind": "string",
        "required": true,
        "nullable": false,
        "min_length": 1,
        "max_length": 2000,
        "choices": []
      }
    ],
    "data_outputs": [],
    "inputs": [{"id": "in", "label": "Input"}],
    "outputs": [],
    "execution": {
      "kind": "http",
      "method": "POST",
      "url": "https://example.com/events",
      "path": [],
      "query": {},
      "headers": {},
      "body": {"source":"object","fields":{"content":{"source":"setting","field":"message"}}},
      "response": {},
      "success_statuses": [200, 201, 204],
      "max_response_bytes": 65536,
      "timeout_seconds": 30,
      "max_retries": 0
    }
  }
}
```

注册返回 draft、revision=1；随后 POST /api/workspaces/{workspace_id}/node-types/custom_notify/versions/1/publish，body 为 {"revision":1}，得到 published、revision=2。画布节点使用 node_type=custom_notify、node_type_version=1、setting={"message":"Hello"}。作为 end_only 节点，完整校验前需要连入边。示例仅保存声明式定义，不发送请求。

本批验证：cargo check --locked 与 OpenAPI 校验通过；临时程序通过系统和自定义定义的 BSON 往返、草稿/发布执行定义要求、重复字段、错误默认值、未知字段映射及 placement 与端口约束检查。未进行 HTTP/MongoDB 事务并发集成验证。临时验证源码已删除。

节点数据映射已加入：定义必须声明 data_outputs（无输出填 []），画布可用 bindings 引用上游结果。详见 [节点数据映射](node-data-mapping.md)。setting_schema 描述解析后的输入，output_schema 描述输出。控制流端口 inputs/outputs 保持原语义。


Workflow 发布与只读版本历史已实现，原画布继续保持 draft。接口、权限、revision 规则及历史凭据保护见 [发布与版本快照](workflow-versions.md)。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。
