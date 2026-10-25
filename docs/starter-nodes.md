# 常用节点

这批节点通过 resources/node-types 的 JSON 文件预装，启动后写入节点注册表。节点设置、请求格式和结果映射均在 JSON 中；运行时复用通用 HTTP 执行器。后续可复制定义，使用 custom_ 前缀通过 Workspace 节点注册 API 创建自己的版本。

沿用当前应用的英文界面，但采用动作名称、用途说明和填写示例。前端应显示 name、label、description，而不是把 node_type、字段 key 或执行器 kind 直接作为界面文案。

| 显示名称 | 标识 / 版本 | 用户填写 | 可供后续步骤使用的结果 |
| --- | --- | --- | --- |
| Send an email | email_send / 1 | 收件邮箱、主题、纯文本内容 | sent |
| Get data from an API | http_get / 1 | HTTPS URL | JSON response object |
| Send a request to an API | http_request / 1 | HTTPS URL、请求方法、JSON body | JSON response object |
| Google Sheets: Read rows | google_sheets_read / 1 | Google Bearer 连接、表格 ID、范围 | ValueRange 数据 |
| Google Sheets: Add a row | google_sheets_append_row / 1 | Google Bearer 连接、表格 ID、范围、行数据 | 更新范围、添加行数 |
| Find matching rows | filter_list / 1 | 行列表、从 0 开始的列号、匹配规则和值 | 匹配行、数量 |
| Format text | format_text / 1 | 文本、格式操作 | 格式化后的文本 |
| Discord: Send a message | discord_send_message / 2 | Discord 连接、频道 ID、消息 | message_id、channel_id |
| GitHub: Create a work item | github_create_issue / 2 | GitHub 连接、仓库所有者、仓库名、标题、可选详情 | issue_number、issue_url |
| ntfy: Send a phone notification | ntfy_send_notification / 2 | ntfy 连接、订阅主题、可选标题、消息 | notification_id、topic |
| Choose a path | condition / 3 | 要检查的输入或变量名称、比较方式、比较文本 | matched，并选择 Yes 或 No 出口 |

## 安装与连接

重启 API 后安装新增定义。使用 GET /api/workspaces/{workspace_id}/node-types 或 GET /api/workflows/{workflow_id}/node-types 查询。列表保留已发布版本；新节点选择器按 node_type 分组并优先展示最高 published version。已有画布仍按自己的 node_type_version 加载，condition v1 没有被覆盖或修改。

动态 API 节点只允许 HTTPS，并且目标主机必须精确列在 EXECUTION_HTTP_ALLOWED_HOSTS。当前示例配置包含 Google Sheets API 主机：

```dotenv
EXECUTION_HTTP_ALLOWED_HOSTS=discord.com,api.github.com,ntfy.sh,sheets.googleapis.com
```

通用 HTTP 节点不会接受任意外部主机。部署者需把可信 API 的主机名加入服务器配置后重启服务；请求期间还会检查 DNS 解析地址并禁止访问非公网 IP。

连接通过 POST /api/workspaces/{workspace_id}/credentials 创建，返回的 data.id 放到节点 setting.connection。前端可依据 execution.credential_field 展示已保存连接的选择器，并依据 credential_injection 筛选匹配的凭据 kind。当前 API 尚未提供 Discord 频道或 GitHub 仓库的可选列表，需要填写 ID／名称。

| 连接 | credential.kind | credential.secret |
| --- | --- | --- |
| Discord | api_key | 原始 Bot Token，无需添加 Bot 前缀 |
| GitHub | bearer_token | 可访问目标仓库且有 Issues 写入权限的令牌 |
| ntfy | bearer_token | 可向目标 ntfy.sh topic 发布的 access token |
| Google Sheets | bearer_token | 对目标表格有读取权限；追加行还需要编辑权限 |

凭据使用现有加密存储。画布只保存连接 ID，不保存 token。创建／使用凭据及节点的权限继续使用已有 Workspace 权限。

## Discord 发消息

先将 Bot 加入目标服务器并授予目标文字频道的查看及发送消息权限。频道 ID 可在 Discord 开启 Developer Mode 后，从频道右键菜单复制。使用 Bot 认证和 Create Message 接口，详见 [Discord 认证文档](https://docs.discord.com/developers/reference#authentication) 与 [消息接口](https://docs.discord.com/developers/resources/message#create-message)。

节点设置示例：

```json
{
  "connection": "替换为已保存凭据的ID",
  "channel_id": "123456789012345678",
  "message": "The report is ready for review."
}
```

消息最多 2000 个字符。该节点固定禁用 mention 通知，文字中的 @everyone、用户或角色 mention 不会通知对方。当前只发送文字，不包含附件、嵌入卡片或直接私聊。

## GitHub 创建待办

在 GitHub 仓库中创建 Issue，不会创建应用内部的 Task。令牌需有目标仓库 Issues 写入权限，参见 [GitHub Create an issue](https://docs.github.com/en/rest/issues/issues#create-an-issue)。

```json
{
  "connection": "替换为已保存凭据的ID",
  "owner": "my-team",
  "repository": "my-project",
  "title": "Review this week's report",
  "details": "Check the summary and follow up on missing items."
}
```

details 可省略，默认空字符串；issue_url 可绑定到后续 Discord 消息的 message 字段。当前数据绑定替换整个字段，不执行任意文本插值。

## ntfy 手机通知

先在 ntfy App 或网页订阅目标 topic。节点固定连接 ntfy.sh；私人消息应使用已保留并配置访问限制的主题，提供 token 本身不会使公开主题变成私有主题。消息采用 [ntfy JSON 发布接口](https://docs.ntfy.sh/publish/#publish-as-json)。

```json
{
  "connection": "替换为已保存凭据的ID",
  "topic": "my-team-updates",
  "title": "Report ready",
  "message": "Your weekly report is ready to open."
}
```

title 可省略，默认空字符串；本节点消息上限为 1024 个字符。手机能否及时收到还取决于订阅、系统通知权限及 ntfy 服务。

## 易懂的分支设置

Choose a path 保留原有比较能力。例如设置：

```json
{
  "variable": "approval",
  "operator": "equals",
  "value": "approved"
}
```

输入或工作流变量 approval 为 approved 时走 Yes，否则走 No。输入同名值会覆盖工作流变量；缺失或不是字符串时节点失败，不会自动当作 No。比较区分大小写及空格。

- 界面显示 Value to check、Check whether it、Compare with。
- equals 显示 is the same as；not_equals 显示 is different from。
- true 出口显示 Yes；false 出口显示 No。
- 用户选择显示标签，API 仍保存稳定的 equals / not_equals 和 true / false 标识。

选项标签来自 fields[].choice_labels，setting_schema 同时提供 oneOf 的 const/title。支持 JSON Schema 的表单可直接读取；自定义表单使用 choice_labels[value]，没有标签时显示原选项值。

## 执行边界

三种第三方动作均使用 30 秒 HTTP 超时，POST 不自动重试；整个执行仍受节点租约及超时控制。请求超时后外部动作可能已经成功，重新启动可能重复发送或创建，需先检查外部结果。成功只接受各接口定义的响应状态并映射少量结果，不返回 token。

普通用户可以先配置连接，再填写面向任务的字段；无需自行填写 HTTP 方法、API 地址、请求头或 JSON 请求模板。新平台的连接授权向导及资源下拉查询仍需前端和后续 API 支持。本批只提供后端注册定义与执行能力，没有创建前端页面，没有发送真实消息或创建真实 GitHub Issue。

当前最新版已包含基础耗时提示；具体初始值、未完成画布 API 和实时更新协议见 [canvas-estimates.md](canvas-estimates.md)。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。

github_create_issue 的 connection 可引用手动 Bearer 凭据或 GitHub OAuth 连接；节点设置仍只保存 credential ID。Discord 仍使用其 Bot 凭据，本批 OAuth 仅支持 GitHub。详见 [OAuth 连接](oauth-connections.md)。

The JSON-installed ai_generate_text v1 node provides Generate text with instruction/input bindings and text/model/usage outputs. Configure an AI provider before execution. See [AI](ai.md).

`ai_extract_data` v1 (Extract information) adds strict, independently validated object output. Its schema is a literal setting; downstream nodes use the existing data output JSON pointers. See [AI](ai.md#extract-information-node).

## Email and generic API

Send an email uses the server's existing SMTP configuration to send plain-text email. Subject is limited to 200 characters and Message to 8192 characters. SMTP acceptance means the message was handed to the mail server; it does not guarantee inbox delivery.

Get data from an API sends GET requests. Send a request to an API supports POST, PUT, PATCH and DELETE with a JSON object body. Both nodes expose the complete JSON object response and limit response size to 256 KiB. The node fails if the status is not accepted, the response is not a JSON object, or the destination is not allowed by the server.

## Google Sheets append row

Google Sheets: Add a row calls the Sheets API append endpoint. `values` should be an array of cell values in column order, such as `["Order 1042", "Ready", 18]`. The saved `connection` must be a `bearer_token` credential with edit access to the spreadsheet. Google access tokens can expire; the current connection management does not refresh Google tokens, so an expired token must be replaced.

## Read and find spreadsheet rows

Google Sheets: Read rows reads a selected range such as `Orders!A1:D200`. It returns the Google ValueRange object. Bind `value_range` with JSON pointer `/values` to the Rows setting of Find matching rows. Column numbering starts at 0, so the first spreadsheet column is 0. The matching rule is case-sensitive and currently supports exact match or contains.

Execution outputs and resolved settings are currently limited to 8 KiB each. Use bounded sheet ranges; large result sets need pagination or a larger output storage design before they can be processed.

## Format text

Format text supports trim, uppercase, lowercase and case-sensitive replace. Replace requires a non-empty search value. The output is available as `result` for later nodes.
