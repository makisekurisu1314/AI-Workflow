# 常用节点

这批节点通过 resources/node-types 的 JSON 文件预装，启动后写入节点注册表。节点设置、请求格式和结果映射均在 JSON 中；运行时复用通用 HTTP 执行器。后续可复制定义，使用 custom_ 前缀通过 Workspace 节点注册 API 创建自己的版本。

沿用当前应用的英文界面，但采用动作名称、用途说明和填写示例。前端应显示 name、label、description，而不是把 node_type、字段 key 或执行器 kind 直接作为界面文案。

| 显示名称 | 标识 / 版本 | 用户填写 | 可供后续步骤使用的结果 |
| --- | --- | --- | --- |
| Manual Trigger | manual_trigger / 1 | 无需填写；点击 Run 进行单次运行 | 开始执行后续节点 |
| Schedule Trigger | schedule_trigger / 1 | 运行时间、时区；例如每天上午 9 点 | 到时间后开始后续节点 |
| Webhook Trigger | webhook_trigger / 1 | 在触发设置中复制 webhook 地址；例如接收新订单 | 收到请求后开始后续节点 |
| AI: Generate Text | ai_generate_text / 1 | 文本和指令；例如生成客户回复 | AI answer |
| AI: Extract Information | ai_extract_data / 1 | 文本和要提取的字段；例如发票号、供应商、日期 | Details found |
| If / Else | condition / 1 | 字段、条件和比较内容；例如 order_status Equals Paid | Did it match?，并走 Yes 或 No 路径 |
| Filter Rows | filter_list / 1 | 行、列和条件；例如只保留已付款订单 | Matching rows、Number of matches |
| Text: Format | format_text / 1 | 文本和操作；例如把邮箱转成小写 | Updated text |
| Google Sheets: Read Rows | google_sheets_read / 1 | 连接、表格和范围；例如 Orders!A1:D200 | Rows and sheet details |
| Google Sheets: Append Row | google_sheets_append_row / 1 | 连接、表格、起始单元格和行内容；例如新增订单 | Cells updated、Rows added |
| Discord: Send Message | discord_send_message / 1 | Discord bot、频道、消息；例如发送每日销售额 | Message ID、Channel |
| Email: Send Email | email_send / 1 | 收件人、主题和内容；例如发送订单确认 | Email accepted |
| ntfy: Send Notification | ntfy_send_notification / 1 | 连接、主题和消息；例如提醒日报已生成 | Notification ID、Topic |
| GitHub: Create Issue | github_create_issue / 1 | 连接、账户、项目、标题和描述；例如记录故障 | Task number、Open task |
| HubSpot: Create Contact | hubspot_create_contact / 1 | 连接、邮箱及可选联系资料；例如保存新客户 | Contact ID、Contact email |
| HubSpot: Find Contact | hubspot_find_contact / 1 | 连接和邮箱；例如创建前检查客户是否已存在 | Matching contacts、Number of matches |
| HubSpot: Create Deal | hubspot_create_deal / 1 | 连接、交易名称、Pipeline ID、Stage ID；例如登记新报价机会 | Deal ID、Deal name |
| Zoho CRM: Create Contact | zoho_crm_create_contact / 1 | 连接、姓氏及可选姓名、邮箱和电话 | Contact ID、Result |
| Zoho CRM: Create Deal | zoho_crm_create_deal / 1 | 连接、交易名称、销售阶段和 Pipeline 名称 | Deal ID、Result |
| Zoho Inventory: Create Item | zoho_inventory_create_item / 2 | 连接、组织、名称和可选商品资料；例如添加新款 T 恤 | Item ID、Item name、Item code |
| Zoho Inventory: Find Items | zoho_inventory_find_items / 1 | 连接、组织和商品名称或代码；例如查询库存商品 | Matching items、More pages available |
| Zoho Inventory: Create Sales Order | zoho_inventory_create_sales_order / 1 | 连接、组织、客户和商品数量；例如登记客户订单 | Sales order ID、Sales order number |
| Microsoft 365: Send Email | microsoft_365_send_email / 1 | 连接、收件人、主题和内容；例如发送周报 | Accepted status code |
| Microsoft 365: Create Calendar Event | microsoft_365_create_event / 1 | 连接、标题、开始和结束时间、时区；例如安排周会 | Event ID、Open event |
| Microsoft 365: Find Calendar Events | microsoft_365_find_calendar_events / 1 | 连接和 UTC 时间范围；例如检查今天的日历安排 | Matching events |
| Trello: Create Card | trello_create_card / 1 | 连接、列表、标题和描述；例如创建每周盘点卡片 | Card ID、Open card |
| Trello: Add Comment | trello_add_comment / 1 | 连接、卡片 ID 和评论；例如记录订单已发货 | Comment ID、Comment |
| Trello: Move Card | trello_move_card / 1 | 连接、卡片 ID 和目标列表 ID；例如将已完成订单移到 Done | Card ID、Open card、Destination list ID |
| Trello: Set Due Date | trello_set_due_date / 1 | 连接、卡片 ID 和截止时间；例如设置供应商回复期限 | Card ID、Due date and time |
| Trello: Create Checklist | trello_create_checklist / 1 | 连接、卡片 ID 和清单名称；例如建立发货检查清单 | Checklist ID、Checklist name |
| Trello: Add Checklist Item | trello_add_checklist_item / 1 | 连接、清单 ID 和检查项目；例如确认收货地址 | Checklist item ID、Checklist step |
| HTTP: Get Data (Advanced) | http_get / 1 | 已获服务器管理员允许的 HTTPS 地址 | Information received |
| HTTP: Make Request (Advanced) | http_request / 1 | 已获允许的 HTTPS 地址、操作和 JSON 内容 | Response from the app |

## 安装与连接

重启 API 后安装新增定义并同步系统节点的显示文案。此同步只允许更新名称、说明、分类、字段标签、连接点标签和输出说明；字段结构与执行方式保持原样。使用 GET /api/workspaces/{workspace_id}/node-types 或 GET /api/workflows/{workflow_id}/node-types 查询。

动态 API 节点只允许 HTTPS，并且目标主机必须精确列在 EXECUTION_HTTP_ALLOWED_HOSTS。当前示例配置包含 Google Sheets API 主机：

```dotenv
EXECUTION_HTTP_ALLOWED_HOSTS=api.hubapi.com,api.trello.com,discord.com,graph.microsoft.com,api.github.com,ntfy.sh,sheets.googleapis.com,www.zohoapis.com
```

通用 HTTP 节点不会接受任意外部主机。部署者需把可信 API 的主机名加入服务器配置后重启服务；请求期间还会检查 DNS 解析地址并禁止访问非公网 IP。

连接通过 POST /api/workspaces/{workspace_id}/credentials 创建，返回的 data.id 放到节点 setting.connection。前端可依据 execution.credential_field 展示已保存连接的选择器，并依据 credential_injection 筛选匹配的凭据 kind。当前 API 尚未提供 Discord 频道或 GitHub 仓库的可选列表，需要填写 ID／名称。

| 连接 | credential.kind | credential.secret |
| --- | --- | --- |
| Discord | api_key | 原始 Bot Token，无需添加 Bot 前缀 |
| GitHub | bearer_token | 可访问目标仓库且有 Issues 写入权限的令牌 |
| ntfy | bearer_token | 可向目标 ntfy.sh topic 发布的 access token |
| Google Sheets | bearer_token | 通过 Google OAuth 连接，需 Sheets 读写权限 |
| HubSpot | bearer_token | HubSpot private app token，需有 CRM contacts read/write 和 deals write 权限 |
| Zoho CRM | api_key | OAuth access token；节点会加上 Zoho-oauthtoken 前缀，依节点需要 ZohoCRM.modules.contacts.CREATE 或 ZohoCRM.modules.deals.CREATE scope |
| Zoho Inventory | api_key | OAuth access token；节点会加上 Zoho-oauthtoken 前缀，依节点需要 items.READ、items.CREATE 或 salesorders.CREATE scope |
| Microsoft 365 | bearer_token | 通过 Microsoft OAuth 连接，包含 Mail.Send、Calendars.ReadWrite 和 User.Read |
| Trello | bearer_token | 有目标 board 写权限的 Trello OAuth access token |

凭据使用现有加密存储。画布只保存连接 ID，不保存 token。创建／使用凭据及节点的权限继续使用已有 Workspace 权限。

HubSpot、Zoho、Microsoft 365 与 Trello 节点通过固定 HTTPS 主机调用官方 REST API。当前覆盖 HubSpot 联系人创建、邮箱查找和交易创建；Zoho CRM 联系人和交易创建；Zoho Inventory 商品创建、搜索和销售订单；Microsoft 365 邮件、日历创建和查询；Trello 卡片创建、评论、移动、截止时间和清单。Google Sheets 与 Microsoft 365 可通过本系统 OAuth 配置授权和续期；HubSpot、Zoho、Trello 当前由管理员通过 Credential API 保存 access token，续期由管理员负责。Zoho 节点当前使用 `www.zohoapis.com` 数据中心。HubSpot 搜索按完整邮箱精确匹配并返回至多一条；Zoho Inventory 搜索返回一条商品及是否还有下一页；Microsoft 日历查询每次最多返回一个事件。限制结果数量是因为当前单节点输出容量为 8 KiB；循环分页和批量记录处理仍需执行引擎的集合处理能力。

SQL Account API 使用 AWS SigV4 签名；SQL Payroll 当前资料显示为本地命令行/文件集成，没有适用于本执行器的公开 REST API。StoreHub API 需要商户专属 API access。三者尚未注册节点，避免提供无法执行的配置。加入这些集成还需要对应 API 的认证与数据映射支持。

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

## Zoho CRM 保存联系人

Zoho CRM: Create Contact uses the v8 Contacts insert endpoint. Last name is required by Zoho CRM; first name, email and phone are optional. The Zoho access token needs `ZohoCRM.modules.contacts.CREATE`. The current node uses the `www.zohoapis.com` data center.

Zoho CRM: Create Deal requires a deal name, a stage configured in the selected pipeline, and the pipeline name. The token needs `ZohoCRM.modules.deals.CREATE`.

## Zoho Inventory 创建销售订单

Zoho Inventory: Create Sales Order sends `customer_id` and a `line_items` array. Each item needs an existing Zoho Inventory `item_id` and a `quantity`, for example `[{"item_id":"4815000000044100","quantity":2}]`. This list can be mapped from a previous node; the current form also accepts JSON. The token needs `ZohoInventory.salesorders.CREATE` and the organization must be in the configured Zoho data center.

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

If / Else 根据比较结果选择 Yes 或 No 路径。例如，如果订单状态是 Paid，就继续处理该订单：

```json
{
  "variable": "approval",
  "operator": "equals",
  "value": "approved"
}
```

输入或工作流变量 approval 为 approved 时走 Yes，否则走 No。输入同名值会覆盖工作流变量；缺失或不是字符串时节点失败，不会自动当作 No。比较区分大小写及空格。

- 界面显示 Value to check、Condition、Compare to。
- equals 显示 Equals；not_equals 显示 Does not equal。
- true 出口显示 Yes；false 出口显示 No。
- 用户选择显示标签，API 仍保存稳定的 equals / not_equals 和 true / false 标识。

选项标签来自 fields[].choice_labels，setting_schema 同时提供 oneOf 的 const/title。支持 JSON Schema 的表单可直接读取；自定义表单使用 choice_labels[value]，没有标签时显示原选项值。

## 执行边界

三种第三方动作均使用 30 秒 HTTP 超时，POST 不自动重试；整个执行仍受节点租约及超时控制。请求超时后外部动作可能已经成功，重新启动可能重复发送或创建，需先检查外部结果。成功只接受各接口定义的响应状态并映射少量结果，不返回 token。

普通用户可以先配置连接，再填写面向任务的字段；无需自行填写 HTTP 方法、API 地址、请求头或 JSON 请求模板。新平台的连接授权向导及资源下拉查询仍需前端和后续 API 支持。本批只提供后端注册定义与执行能力，没有创建前端页面，没有发送真实消息或创建真实 GitHub Issue。

当前最新版已包含基础耗时提示；具体初始值、未完成画布 API 和实时更新协议见 [canvas-estimates.md](canvas-estimates.md)。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。

github_create_issue 的 connection 可引用手动 Bearer 凭据或 GitHub OAuth 连接；Google Sheets 与 Microsoft 365 节点可使用对应 OAuth 连接。节点设置只保存 credential ID。Discord 仍使用其 Bot 凭据。详见 [OAuth 连接](oauth-connections.md)。

The JSON-installed ai_generate_text v1 node provides Generate text with instruction/input bindings and text/model/usage outputs. Configure an AI provider before execution. See [AI](ai.md).

`ai_extract_data` v1 (Extract information) adds strict, independently validated object output. Its schema is a literal setting; downstream nodes use the existing data output JSON pointers. See [AI](ai.md#extract-information-node).

## Email and generic API

Send an email uses the server's existing SMTP configuration to send plain-text email. Subject is limited to 200 characters and Message to 8192 characters. SMTP acceptance means the message was handed to the mail server; it does not guarantee inbox delivery.

HTTP: Get Data (Advanced) sends GET requests. HTTP: Make Request (Advanced) supports POST, PUT, PATCH and DELETE with a JSON object body. Both nodes expose the complete JSON object response and limit response size to 256 KiB. The node fails if the status is not accepted, the response is not a JSON object, or the destination is not allowed by the server.

## Google Sheets append row

Google Sheets: Append Row calls the Sheets API append endpoint. `values` is an array of cell values in column order, such as `["ORD-1042", "Paid", 89.9]`. The saved `connection` must be a `bearer_token` credential with edit access to the spreadsheet. Google OAuth connections refresh access tokens automatically; manually saved tokens must be replaced after they expire.

## Read and find spreadsheet rows

Google Sheets: Read Rows reads a selected range such as `Orders!A1:D200`. It returns the Google ValueRange object. Bind `value_range` with JSON pointer `/values` to the Rows setting of Filter Rows. Column numbering starts at 0, so the first spreadsheet column is 0. The matching rule is case-sensitive and supports Equals or Contains.

Execution outputs and resolved settings are currently limited to 8 KiB each. Use bounded sheet ranges; large result sets need pagination or a larger output storage design before they can be processed.

## Text: Format

Text: Format supports trim, uppercase, lowercase and case-sensitive replace. Replace requires a non-empty search value. The output is available as `result` for later nodes.
