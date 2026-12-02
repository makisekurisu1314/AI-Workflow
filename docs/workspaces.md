# Workspace 与成员角色

## 已实现接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST / GET | /api/workspaces | 创建、分页列表 |
| GET / PUT / DELETE | /api/workspaces/{workspace_id} | 详情、修改、软删除 |
| POST | /api/workspaces/{workspace_id}/invitations | 邀请或重新邀请 |
| POST | /api/invitations/accept | 接受邀请 |
| POST | /api/workspaces/join | 通过加入码加入 |
| GET | /api/workspaces/{workspace_id}/members | 分页成员列表 |
| DELETE | /api/workspaces/{workspace_id}/members/{user_id} | 移除成员 |
| PUT | /api/workspaces/{workspace_id}/members/{user_id}/role | 分配角色 |
| GET / POST | /api/workspaces/{workspace_id}/roles | 列出角色、创建自定义角色 |
| PUT / DELETE | /api/workspaces/{workspace_id}/roles/{role_id} | 修改、删除自定义角色 |
| GET | /api/workspaces/{workspace_id}/permissions | 当前可选权限 |

全部要求有效 access token 和已验证邮箱，返回 success/data 或标准 error，并设置 Cache-Control: no-store。非成员无法读取 Workspace，返回 404。

## Workspace activity API

`GET /api/workspaces/{workspace_id}/activity?limit=100` returns the latest activity summaries for active workspace members. The limit defaults to 100 and is capped at 100. Actor display names are resolved by the server; internal audit context such as IP addresses, session IDs, and user agents is omitted.

## 系统角色与自定义角色

owner 是受保护的当前所有者身份，初始为创建者。预设 owner、admin、member、viewer 四个不可编辑、不可删除的系统角色。拥有 `roles.manage` 的成员可创建最多 96 个自定义角色，Workspace 内角色总数最多 100。自定义角色 ID 是服务器生成的 ULID，名称 trim 后为 1–100 字符，大小写不敏感且不可重名。

每位成员只分配一个 role_id。Workspace 删除、所有权转移、内置角色管理及 admin 成员管理由 owner 控制；角色定义和自定义节点定义可通过 `roles.manage` 与 `node_types.manage` 委派。owner 不能被移除、降级，不能通过邀请或角色分配把别人设为 owner。当前支持非 owner 主动退出，owner 可通过专用接口转移所有权。

当前权限注册表包含十九项已实现能力，owner/admin 默认全部拥有，自定义角色可配置其中的权限：

| 权限 | 用途 | 默认角色 |
| --- | --- | --- |
| workspace.manage_join_code | 查看、重置、启用、停用加入码 | owner/admin |
| workspace.update | 修改 Workspace 名称、描述 | owner/admin |
| members.read | 读取成员姓名、当前邮箱及角色 | owner/admin/member/viewer |
| members.invite | 邀请其他用户 | owner/admin |
| members.remove | 移除普通成员 | owner/admin |
| members.assign_role | 给普通成员分配角色 | owner/admin |
| roles.manage | 创建、编辑、删除自定义角色 | owner/admin |
| node_types.manage | 管理 Workspace 自定义节点定义及导入安装 | owner/admin |
| workflows.read | 查看 Workflow 列表和详情 | owner/admin/member/viewer |
| workflows.create | 创建 Workflow | owner/admin/member |
| workflows.update | 修改 Workflow 基础资料 | owner/admin/member |
| workflows.delete | 软删除 Workflow | owner/admin |
| workflows.publish | 发布 Workflow 版本快照 | owner/admin |
| workflows.execute | 启动和取消 Workflow 执行 | owner/admin |
| tasks.manage | 创建、改派和取消独立任务 | owner/admin |
| tasks.work | 执行和提交分配给自己的任务 | owner/admin/member |
| tasks.review | 验收指定自己负责的任务，不可验收自己的工作 | owner/admin/member |
| credentials.manage | 管理 Workspace 凭据 | owner/admin |
| credentials.use | 在 Workflow 中引用凭据 | owner/admin |

权限名称由系统定义，未知值返回 422。自定义角色可以选择任意子集，包含空权限。非 owner 的角色管理员只能创建权限不超过自身的角色，只能编辑或删除权限集合属于自身子集的自定义角色；不能管理内置角色或 admin 成员，也不能授予自己没有的权限。所有成员仍可读 Workspace 基础资料、角色和权限列表；加入码只向具有 workspace.manage_join_code 的成员返回。member 默认有 Workflow 查看、创建和修改权限，viewer 默认只有 Workflow 查看权限；发布、自动执行、凭据和独立任务分配/提交/验收权限已实现，详见 [任务](tasks.md)。

邀请者需具有 members.invite。owner 可以邀请 admin/member/viewer 或自定义角色；其他邀请者不能邀请 admin，且目标角色权限必须是自身权限的子集。单凭角色名称不能绕过权限判断。

PUT 角色请求必须同时提供 name 和 permissions，更新会立即影响分配到该角色的成员后续请求，不依赖 JWT 内的旧角色。角色创建、修改和删除要求 roles.manage；修改角色会取消分配此角色的待接受邀请，以及该角色成员发出的邀请。删除角色前必须先重新分配所有成员，并处理有效邀请；仍在使用返回 409 ROLE_IN_USE。可重新邀请同一邮箱并指定别的角色，或由管理员撤销旧邀请。

`ROLE_IN_USE` 的 `error.details` 包含 `member_count` 与 `pending_invitation_count`。`members` 和 `pending_invitation_emails` 只包含调用者在成员和邀请列表中有权限查看的明细。

## 邀请与加入

邀请请求使用 email、role_id。邀请可发给尚未注册的邮箱；收件人需先注册并验证该邮箱。token 随机 256 bit，只在数据库保存 hash。邀请不设过期时间，无 expires_at 字段。每个 Workspace 最多 100 个待接受邀请、1000 个成员。

重新邀请同一个标准化邮箱会将原 pending 邀请标记 revoked，再创建新邀请记录和 token。服务先预留邮件队列容量，再原子保存邀请和审计，然后排队 SMTP 发送。202 表示已经排队，不保证送达；进程在保存邀请与排队之间退出、SMTP 失败或进程重启仍可能导致邮件未发送，需要重新邀请。现有邮件队列不是持久任务队列。

邮件提供 PUBLIC_APP_URL/accept-invitation#token=... 链接。API 不提供网页，外部客户端读取 fragment 后，用收件邮箱的已验证账号调用 POST /api/invitations/accept，body 为 {"invite_token":"..."}。原子写入时再次匹配 token、邮箱、pending 状态及 Workspace 版本；加入、分配角色、将邀请标记 accepted、清除 token hash 和审计一起提交。

新 workspace_code 是 8 位随机字母数字，字符表为 ABCDEFGHJKLMNPQRSTUVWXYZ23456789，约 40 bit 随机空间。输入忽略大小写和首尾空白，不接受中间空格。它方便手动输入，但比原有 256-bit 长码更容易猜测，所以仍要求已验证登录和限流，不应当成长期高强度秘密。当前加入默认分配 member，已加入返回 409，不改变原角色。

只有 workspace.manage_join_code 的成员能查看码；其他人的 Workspace 响应省略 workspace_code，并返回 join_code_enabled。管理员仍可主动分享码给任何人，这不等于永久封禁或域名限制。只接受当前 8 位短码，join_code_enabled 为必需字段。

移除成员时原子轮换 workspace_code，取消被移除者发出的邀请及发往其当前邮箱的邀请。旧码立即失效；现有成员需重新读取新码。它不等同于永久封禁，其他成员仍可分享新码。修改成员角色也会取消此成员发出的待接受邀请。

邀请、接受邀请、加入分别限制为每用户每 15 分钟 5 次，跨 Workspace 计数；加入另限 TCP 对端 IP 每 15 分钟 100 次。反向代理会共享 IP 桶，不信任转发头。当前限流为单进程内存实现，多实例或重启不保留全局计数。

## 并发、数据与审计

成员 ID、角色分配、角色定义和邀请嵌入 Workspace 文档。membership_version 在每次成员/角色/邀请变更时递增；写入要求读取时的版本仍匹配，并检查未删除。成员变更不能用旧权限快照覆盖并发撤权。竞争请求返回 409 WORKSPACE_CONFLICT，客户端应重新读取后决定是否重试。邀请已消费或无效、错误邮箱返回 400；不会因为第二次请求返回失败而重复加入。

加入、邀请和角色权限变更均与 outbox 审计原子保存。审计记录 workspace_id、目标成员 ID、role/previous_role、permissions/previous_permissions 和关联 ID，不记录 token、hash、加入码、邮件地址或正文。修改 Workspace 普通名称/描述仍是最后写入生效。

Workspace 的角色及版本字段必须存在，不再回退读取旧结构。业务文档软删除保留待投递审计；后续 Workflow 子资源必须检查所属 Workspace 的活跃成员权限。

## CRUD 与分页

创建使用 workspace_name、可选 description；更新要求 name，可选 description，省略时保留，空字符串清空。名称 trim 后 1–100 字符，描述最多 500 字符。重复创建不幂等，同名 Workspace 可以存在。

Workspace 列表按 id、成员列表按 user_id 升序，limit 默认和最大均为 100。after 使用上一页最后一个对应 ID；空数组表示结束，不提供跨页快照保证。

DELETE Workspace 使用 {"confirmation":"DELETE"}；只有 owner 能操作。删除后不可读取或继续成员变更，重复删除返回 404。

## 委派管理的边界

成员移除和角色分配分别需要 members.remove、members.assign_role。非 owner 不能操作自己、owner 或 admin，也不能把目标角色设成 admin。目标成员的当前权限必须是操作者权限的严格子集，准备分配的新角色权限必须是操作者权限的子集；相等权限的成员只能由 owner 管理。这些判断基于权限集合，而不是自定义角色名称。

Workspace 更新需要 workspace.update，并在原子写入条件中匹配读取权限时的 membership_version。授权检查之后如果成员被移除或角色权限被改变，旧版本写入不会成功，返回 409 或失去成员身份后的 404。正常并发资料修改仍是最后写入生效。

系统角色按代码中的定义读取，owner/admin 使用当前十项权限。自定义角色权限保持原样，不会自动新增权限；owner 可通过角色更新接口赋予新权限。部署时应重启全部实例以使用一致的权限注册表。

## 邀请管理、加入码与退出

GET /api/workspaces/{workspace_id}/invitations 要求 members.invite，owner/admin 查看全部保留记录，其他人只能查看自己发出的邀请。支持 after/limit 分页（默认/最大 100），按邀请 ID 升序。返回邀请者 ID/当前姓名、邮箱、角色、创建与响应时间、状态，不返回 token/hash。已不存在的邀请者姓名为 null。

DELETE /api/workspaces/{workspace_id}/invitations/{invitation_id} 使用同样权限范围。pending 变 revoked，保留记录并清除 hash；重复处理返回 409。撤销与接受/拒绝竞争同一版本，不能同时成功。排队邮件可能仍然发出，但旧 token 无效。

GET /api/workspaces/{workspace_id}/join-code 返回 workspace_code 和 enabled。PUT 同路径接收 {"action":"reset"}、{"action":"disable"} 或 {"action":"enable"}。reset 生成新码且保留开关状态；disable 阻止码加入；enable 总是生成新码并启用。它们不影响已加入成员和邮件邀请。所有操作要求 workspace.manage_join_code，并与审计原子保存。

数据库唯一索引防止码重复，生成码碰撞最多重试五次写入；不会把不确定的网络失败当成碰撞重试。停用/轮换与加入使用同一 membership_version 防止旧码加入请求覆盖新状态。

POST /api/workspaces/{workspace_id}/leave 不需要管理权限。owner 返回 409，其他成员原子移除自己、角色及相关邀请并轮换加入码；保留加入码开关状态。退出后无法读取 Workspace；重复退出返回 404。未完成任务不阻止退出，也不自动转给 owner。管理员通过任务列表 needs_handoff=true 筛选并用 assignment 接口交接，历史归属保留。详见 [任务交接](tasks.md#成员离开后的交接)。

参考 Google Classroom 的短码、重置/停用/重新启用方式：[Google 官方说明](https://support.google.com/edu/classroom/answer/6020282?hl=en)。本系统不提供网页或二维码页面。

## 我的邀请与永久有效

GET /api/users/me/invitations 按登录账号当前已验证邮箱查询，不要求已经加入 Workspace。返回 workspace_id、workspace_name，以及邀请 ID、邀请者姓名/ID、role_id、状态和时间。支持 after/limit 分页，按 ID 升序；不返回加入码、token 或 hash。

POST /api/invitations/{invitation_id}/accept 加入；POST /api/invitations/{invitation_id}/decline 拒绝。两者无需 body，也无需复制邮件 token。错误收件人返回 404，已经处理的邀请返回 409 INVITATION_NOT_PENDING；并发状态变化返回 409 WORKSPACE_CONFLICT。原邮件 token 接受接口继续可用。

新邀请状态从 pending 只能转为 accepted、declined 或 revoked；不设置 expires_at，不会因时间经过失效。拒绝后要重新加入，可以由管理员重新邀请，或使用管理员分享的有效加入码。

邀请者被移除/退出/改角色，相关角色定义改变，以及管理员重新邀请或撤销，会使相应 pending 邀请变 revoked。已删除 Workspace 不再出现在收件箱中，不能继续接受邀请。通过加入码加入时，同邮箱 pending 邀请会标记 accepted，但实际角色仍按加入码规则为 member。

每个 Workspace 最多 100 个 pending 邀请，最多保留 1000 条邀请记录。超过记录上限时只清理最早的非 pending 记录，不清理尚待回应的永久邀请；审计仍保留状态变更历史。收件箱不是无限历史归档。SMTP 队列仍为进程内队列，通知失败时，已保存的邀请可从站内收件箱接受。

2026-09-11 已使用临时数据库、真实 MongoDB 和本地 HTTP 完成权限及并发验证，共通过 583 项断言（含响应格式、状态码和数据库状态检查）。邮件使用内存替身；测试数据库及临时验证程序已清理。

- 权限：匿名访问、跨 Workspace 访问、owner/admin/member/自定义角色边界、自我提权、越权分配角色、同权限成员保护、内置角色保护，以及撤权后的访问限制。
- 邀请：永久有效字段、邀请者信息、收件人隔离、接受/拒绝、重复处理、分页，以及结束后清除 token hash。
- 确定性竞态：在权限检查后、数据库提交前暂停请求，再撤销权限、撤销/拒绝邀请或停用/重置加入码；旧请求均返回 409，未覆盖新状态或新增成员。
- 20 个并发邀请接受/拒绝/撤销请求：1 个 200、17 个 409、2 个 429；最终成员状态与获胜的邀请状态一致。
- 20 个同账号并发加入请求：1 个 200、4 个 409、15 个 429；数据库只有一条对应成员记录及一条成功加入的原子审计 outbox 事件。上述状态码分布是本次运行结果，具体并发顺序可能改变分布。
- 普通移除与主动退出：立即失去访问权限，旧加入码失效，取得新加入码后可重新加入；不实施封禁。

本次还检查了 43 条 Workspace 原子审计 outbox 事件未包含 token_hash/password_hash。验证范围不包括真实 SMTP、审计后台投递、数据库断连恢复或多实例限流；这些仍需单独验证。


## 所有权转移与我的权限

POST /api/workspaces/{workspace_id}/transfer-ownership 接收 {"user_id":"目标成员 ID"}，返回更新后的 Workspace。仅当前 owner 可操作，目标必须是另一位已有成员且账号存在。转给自己返回 400，目标非成员返回 404，非 owner 成员返回 403。

转移后目标成为唯一 owner，原 owner 保留为 admin，可随后主动退出。双方发出的 pending 邀请按照角色变更规则撤销。owner_id、双方角色、邀请状态和 workspace.ownership_transferred 审计事件原子保存；审计 actor 为原 owner，target 为新 owner。并发转移或成员/角色变化通过 membership_version 检查，旧写入返回 409。后续请求立即使用新权限，无需重新登录。

GET /api/workspaces/{workspace_id}/members/me 返回 workspace_id、user_id、role_id、role（当前名称）、permissions（有效权限），以及 is_owner、can_transfer_ownership、can_delete_workspace、can_manage_roles。任何当前成员都可查询自己，包括空权限自定义角色；非成员返回 404。can_manage_roles 对 owner 或拥有 roles.manage 的成员为 true。权限从当前 Workspace 读取，owner 专属能力独立返回；成员操作仍须满足目标角色层级等限制。

`roles.manage` 允许管理自定义角色。非 owner 只能修改当前权限属于自己权限子集的角色，且新角色权限不能超出自己已有权限；内置角色、admin 角色成员管理和 owner 操作仍受保护。`node_types.manage` 允许管理 Workspace 自定义节点定义，也可在导入 Workflow 时安装包内缺少的节点定义。owner/admin 默认拥有这两项权限；其他角色可由有权管理角色的成员配置，且不得超出操作者自身权限。

GET /api/workspaces/{workspace_id}/permissions 仍为可选权限注册表，不代表调用者拥有全部权限。2026-09-11 的运行时验证早于这两个新增接口，不包含本节功能。

Workflow 基础管理加入后，内置角色按最新定义读取，自定义角色不会自动获得新增权限。此前 583 项断言的验证记录不覆盖新增权限及它们对成员权限子集比较的影响。

2026-09-14 已移除旧结构兼容；上述历史运行时验证不覆盖本次结构清理。使用重新创建的数据，不提供迁移。


## 站内通知与事务要求

成员、角色、邀请和加入码更新现在使用 MongoDB 跨集合事务，要求 replica set 或 mongos；standalone 返回 503 TRANSACTIONS_REQUIRED。成员变更与站内通知同时提交。事件收件人、邀请撤销通知和历史通知权限边界见 [notifications.md](notifications.md)。
