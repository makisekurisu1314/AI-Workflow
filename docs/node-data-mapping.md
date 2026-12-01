# 节点数据输入、输出与引用

节点定义的 fields 描述输入配置；画布节点的 setting 保存固定值，bindings 保存动态引用。inputs/outputs 仍是控制流端口，data_outputs 才是节点产出的数据字段。不要把两种 outputs 混用。

系统安装 JSON 与注册 API 的 definition 都必须提供 data_outputs，没有输出时填写 []。输出字段格式为 {"key":"result","label":"Result","description":"Result text","kind":"string","nullable":false}。每定义最多 64 个输出，key 唯一，支持 string/integer/boolean/object/array。object/array 目前只约束顶层类型，不声明内部属性 Schema。所有声明的输出字段都必须存在，nullable 仅表示值允许为 null，不代表字段可以缺失。

节点列表新增 output_schema，和 setting_schema 一样使用 JSON Schema 2020-12。setting_schema 描述解析引用后的完整输入，不能直接用于校验只有固定值的 setting。配置默认值只补未填写且没有 binding 的字段。若之前保存时已写入默认值，改为引用时需要从 setting 移除该键。

例如节点 A 的 HTTP 定义声明 title:string，节点 B 将它作为 Discord 消息：

```json
{
  "revision": 3,
  "node_type": "discord_send_message",
  "node_type_version": 1,
  "name": "Follow up",
  "position": {"x": 300, "y": 100},
  "setting": {"connection": "REPLACE_WITH_CREDENTIAL_ID", "channel_id": "REPLACE_WITH_CHANNEL_ID"},
  "bindings": {
    "message": {
      "source": "node_output",
      "node_id": "REPLACE_WITH_NODE_A_ID",
      "field": "title"
    }
  }
}
```

对现有节点 PUT 或新节点 POST 都可使用 bindings，省略等于空映射。PUT 是替换节点配置，省略会清除已有 bindings。每节点最多 64 项，bindings 紧凑 JSON 最多 8192 字节，请求整体仍限制为 16 KiB。支持整字段引用、JSON Pointer 路径选择和分段字符串模板，不支持脚本或表达式。

保存时拒绝未知目标字段、固定值与引用重复、自引用、跨 Workflow/不存在的源节点、源版本没有声明的输出、类型不同，以及 nullable 输出绑定到非 nullable 输入。credential_field 不允许动态引用，仍需固定配置。必填输入可以由 binding 满足。

草稿允许引用尚未连线的已有节点；完整 validate 要求 A 沿控制流连线可以到达 B。可以引用间接上游，不自动生成连线。删除连线后仍能保存草稿，但可能无法通过完整校验；删除被引用节点或移除被引用输出会被拒绝，必须先清理下游 bindings。事务提交前使用同一份规则复查。

上游可达不表示每个分支都必然执行。执行器等待直接上游全部结束后，至少一条入边激活才运行目标；引用被跳过分支的输出会失败。核心 resolve_settings 接受当前运行的节点输出集合，解析引用、补默认值、检查最终值类型/nullable/长度/范围/choices/总大小；缺失节点结果或字段返回错误，即使目标字段可选或存在默认值也不回退。显式 null 则按 nullable 校验。执行器已接入这个解析函数，只读取当前执行已完成节点的输出，并校验产出契约与运行权限。

Condition 输出 matched:boolean，HTTP 输出通过响应映射产生。Workflow 内没有人工节点；员工分配与验收由独立 Task 管理。手动、试运行、Task、定时和 Webhook 执行共用绑定解析。

这次增加了必需的定义字段 data_outputs 和画布存储字段 bindings，不添加旧数据兼容。之前安装的 node_types 及旧测试画布需要在开发数据库中重建；没有自动修改或删除数据库。

## 执行输入绑定

bindings 支持 source=input，field 是执行 input 中的完整键名，不是 JSON Pointer，不读取 Workflow variables，也不读取其他执行的数据。执行 input 支持 JSON 值；解析结果必须满足目标字段类型，不隐式转换。字段名为 1–100 UTF-8 字节，不含空字符。输入无需预先声明为 Workflow variable。

```json
{
  "bindings": {
    "message": {"source": "input", "field": "title"}
  }
}
```

这是节点请求的绑定片段；创建或 PUT 时仍需提供节点接口要求的其他字段，并从 setting 移除 message。connection 等凭据字段必须保留固定值。绑定替换整个字段；需要拼接文字时使用 template。

手动、草稿试运行与 Task 执行传 input={"title":"Issue opened"}。Webhook 则先配置 input_mapping.title.pointer=/issue/title，将原始事件转换为同样的 input。定时执行当前传空 input，因此依赖输入的路径应选择有输入的入口，否则执行到该节点会失败。

保存/发布只校验字段名、目标类型及配置冲突，不要求运行值已存在。运行时从当前执行保存的 input 解析，并校验目标字段的长度、choices 等约束。缺失输入即 SETTING_RESOLUTION_FAILED，即使 setting 可选或有默认值也不回退。未被执行的分支不解析其绑定。

输入绑定不产生上游节点依赖，不影响多入口子图筛选。预测指纹包含绑定定义和执行 input，避免复用输入不同的历史样本。发布快照和草稿快照均保存绑定；没有新增集合或修改节点注册定义。

## 嵌套字段、数组与字符串模板

执行详情以 `{ "status": "...", "output": { ... } }` 显示节点结果。节点自己声明 `output` 中的字段名与类型。执行 API 使用 `output` 字段。

在 Workflow inputs 声明运行输入的标签、类型、必填、默认值和文字选项。发布版本固定这份契约，正式运行和试运行入队前校验缺失、未知和不符合类型或选项的字段。契约在整个 Workflow 共享。引用的输入必须有默认值或为必填，条件也可以读取已定义的 Workflow 文字变量。发布会拒绝引用可能在到达目标节点的路径上被跳过的上游输出。

在文字字段输入 `${` 会打开并筛选 Available data 树。直接上游排在前面，点击对象或数组可逐层选择字段，同一棵树也显示近期执行样本。编辑器优先使用声明的结构，如 AI 提取节点的 JSON Schema。如果没有可用样本，还可以手动输入路径。`${result}` 可直接引用输出，也可以显式写成 `${output.result}`。例如 `${output.response#/customer/name}` 读取 `response` 中的客户名称。

字段 `field` 仍表示完整顶层键名。可选 `pointer` 相对于该字段值，省略或空字符串表示整个值。例如 `field=payload,pointer=/issues/0/title` 取第一条 issue 的标题；`~1` 表示键名中的 `/`，`~0` 表示 `~`。路径最多 512 UTF-8 字节、32 段；不支持通配符、负数下标、JSONPath 或表达式。

HTTP 节点可以声明 object/array 类型的 data_outputs，用已有 response JSON pointer 映射整个对象或数组。setting fields 也支持这两种顶层类型，可用于 HTTP JSON body；不支持内部字段级 Schema 校验，字符串和数字专用约束不能用于 object/array。既有输入、输出、setting 和 bindings 容量限制继续生效。

```json
{
  "bindings": {
    "message": {
      "source": "template",
      "parts": [
        {"source": "literal", "value": "New issue: "},
        {"source": "node_output", "node_id": "REPLACE_WITH_NODE_ID", "field": "payload", "pointer": "/issues/0/title"},
        {"source": "literal", "value": " (requested by "},
        {"source": "input", "field": "request", "pointer": "/user/name"},
        {"source": "literal", "value": ")"}
      ]
    }
  }
}
```

template 仅用于 string 目标，parts 为 1–64 项，只允许 literal/input/node_output，不允许嵌套模板。引用的 string 原样拼接，number/boolean 使用 JSON 文本表示；null、对象和数组不能直接插入文本。生成文本最大 8192 字节，仍须满足目标长度、choices 和最终 setting 大小约束。普通引用不做上述文本转换。

缺失字段、缺失数组元素、跳过分支或错误类型都返回 SETTING_RESOLUTION_FAILED，不回退默认值。嵌套属性没有静态 Schema，保存时检查路径格式和源字段顶层类型，最终值运行时校验。模板中的所有节点引用都受自引用、同 Workflow、上游可达和所选 Trigger 路径限制；credential 字段仍不能绑定。预测指纹包含路径、模板和每一个上游引用。

PowerShell 执行输入示例（沿用现有启动命令）：

```powershell
$inputData = @{ request = @{ user = @{ name = "Alice" }; items = @("first", "second") } }
$body = @{ request_key = [guid]::NewGuid().ToString("N"); input = $inputData } | ConvertTo-Json -Depth 20
```

手动、试运行、任务执行和预估接口接受结构化 input；Workflow variables 仍为原来的字符串配置。Webhook input_mapping 保持原规则，未在本批扩大第三方事件映射契约。没有新增集合。仅执行编译和格式检查，未运行 API、MongoDB 或外部请求验证。
