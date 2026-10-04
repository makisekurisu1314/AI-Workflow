# GitHub OAuth 外部连接

本功能为 Workspace 外部连接，与 Google 登录分开。采用 GitHub OAuth App，API 不提供 HTML 页面。已有 github_create_issue 节点可以使用连接返回的 credential ID。

## 配置

在 GitHub 创建 OAuth App，将 Authorization callback URL 设置为本服务 `/api/oauth/github/callback` 的完整地址。AppConfig 读取：

```dotenv
OAUTH_GITHUB_CLIENT_ID=your_client_id
OAUTH_GITHUB_CLIENT_SECRET=your_client_secret
OAUTH_GITHUB_REDIRECT_URI=http://127.0.0.1:8080/api/oauth/github/callback
OAUTH_GITHUB_SCOPES=read:user public_repo offline_access
```

前三项一起配置；全部为空时供应商停用，部分配置会阻止启动。生产使用 HTTPS，仅 loopback 允许 HTTP。回调地址不可包含 query、fragment 或用户信息。默认 scopes 为 read:user、public_repo、offline_access；访问私有仓库需将 public_repo 改为 repo 并重新授权。支持配置 read:org、gist。实际 scopes 以 GitHub 授权结果为准。

沿用现有凭据加密配置及 MongoDB 事务要求。节点执行的 `EXECUTION_HTTP_ALLOWED_HOSTS` 必须包含 api.github.com。OAuth 令牌额外限制只能用于 api.github.com。没有配置供应商时仍可查看已有凭据 metadata、在无活动刷新时本地断开连接。

## API 流程

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | /api/oauth/providers | 登录后查看供应商启用状态 |
| POST | /api/workspaces/{workspace_id}/oauth/github/authorizations | 创建授权会话 |
| GET | /api/oauth/github/callback | GitHub 浏览器回调，返回 JSON |
| GET | /api/workspaces/{workspace_id}/oauth/authorizations/{authorization_id} | 原发起人查询状态 |
| POST | /api/workspaces/{workspace_id}/oauth/authorizations/{authorization_id}/complete | 原发起人完成令牌交换与保存 |
| POST | /api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/refresh | 按 revision 主动刷新 |
| POST | /api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/disconnect | 按 revision 本地断开 |

Workspace 管理操作要求 credentials.manage；节点使用仍要求 credentials.use。状态与完成接口只允许原授权发起人访问，且每次重新检查成员身份和管理权限。授权使用随机 state、PKCE S256。公共 callback 不需要应用 JWT，只消费一次有效 state，不直接创建连接。

会话有效期 10 分钟，每个 Workspace/用户最多 10 个未过期会话，包括已完成会话。状态为 pending、ready、denied、exchanging、completed、failed。callback 成功后 ready，拒绝后 denied。completed 会话在有效期内重复 complete 返回当前凭据，不重新兑换授权码。其他失败或中断的 exchanging 会话需重新发起授权。

创建 body 为 `{"name":"GitHub connection"}`。重新授权使用 `{"name":"GitHub connection","credential_id":"...","revision":3}`，两项必须一起提供，且 GitHub account_id 必须与原连接相同。连接 ID 保持不变，换账号需创建另一条连接。

返回的 Credential 增加 oauth：provider、state、account_id、account_name、scopes、refreshable、expires_at、refresh_expires_at、reason。手动凭据 oauth 为 null。授权码、verifier、access token、refresh token 均不通过管理 API 返回；需要落库的敏感字段使用现有凭据加密器加密。

## PowerShell

先用已有登录接口取得应用 access token，设置下面三个变量。这里的 token 是本系统登录令牌。

```powershell
$base = "http://127.0.0.1:8080"
$workspaceId = "YOUR_WORKSPACE_ID"
$accessToken = "YOUR_APP_ACCESS_TOKEN"
$headers = @{ Authorization = "Bearer $accessToken" }
$workspace = "$base/api/workspaces/$workspaceId"

Invoke-RestMethod "$base/api/oauth/providers" -Headers $headers
$authorization = (Invoke-RestMethod "$workspace/oauth/github/authorizations" `
    -Method Post -Headers $headers -ContentType "application/json" `
    -Body (@{ name = "My GitHub" } | ConvertTo-Json)).data
Start-Process $authorization.authorization_url
```

浏览器中完成 GitHub 授权，回调显示 ready JSON 后运行：

```powershell
Invoke-RestMethod "$workspace/oauth/authorizations/$($authorization.id)" -Headers $headers
$credential = (Invoke-RestMethod "$workspace/oauth/authorizations/$($authorization.id)/complete" `
    -Method Post -Headers $headers).data
$credential | ConvertTo-Json -Depth 8
$credentialId = $credential.id
```

把 `$credentialId` 填入 GitHub 节点 `setting.connection`；OAuth 不改变节点、画布和执行接口。

刷新仅适用于 oauth.refreshable 为 true 的连接。操作前获取最新 revision：

```powershell
$credential = (Invoke-RestMethod "$workspace/credentials/$credentialId" -Headers $headers).data
$credential = (Invoke-RestMethod "$workspace/credentials/$credentialId/oauth/refresh" `
    -Method Post -Headers $headers -ContentType "application/json" `
    -Body (@{ revision = $credential.revision } | ConvertTo-Json)).data
```

需要重新授权时：

```powershell
$credential = (Invoke-RestMethod "$workspace/credentials/$credentialId" -Headers $headers).data
$authorization = (Invoke-RestMethod "$workspace/oauth/github/authorizations" `
    -Method Post -Headers $headers -ContentType "application/json" `
    -Body (@{ name = $credential.name; credential_id = $credential.id; revision = $credential.revision } | ConvertTo-Json)).data
Start-Process $authorization.authorization_url
```

授权回调 ready 后再次运行前面的 complete 命令。断开命令：

```powershell
$credential = (Invoke-RestMethod "$workspace/credentials/$credentialId" -Headers $headers).data
Invoke-RestMethod "$workspace/credentials/$credentialId/oauth/disconnect" `
    -Method Post -Headers $headers -ContentType "application/json" `
    -Body (@{ revision = $credential.revision } | ConvertTo-Json)
```

## 刷新与断开边界

连接状态为 connected、refreshing、reauth_required、disconnected。执行前发现令牌剩余有效期不超过 60 秒时按需刷新，没有后台定时刷新。也支持 GitHub 返回的无到期时间、无 refresh token 的令牌，此类连接不能手动刷新。

刷新通过 revision 和 120 秒租约串行化；自动执行最多等待约 60 秒，主动刷新遇到占用直接返回冲突。活动刷新期间不能修改、重新授权或断开连接；租约超时后可以重新授权或断开。刷新结果不确定、刷新令牌过期或执行收到 401 时需要重新授权，不重用可能已被消费的 refresh token，也不自动重放外部写操作。权限不足等 403 按原 HTTP 错误处理。

本地 disconnect 清除保存的令牌并保留连接 ID、metadata 和 Workflow 引用，不取消已发出的外部请求，也不撤销 GitHub 侧授权。完整撤销需到 [GitHub Authorized OAuth Apps](https://github.com/settings/applications) 操作。普通凭据 PUT 不允许修改 OAuth secret，删除需先断开且通过原有引用检查。

外部授权兑换与本地 MongoDB 事务无法形成单一跨系统事务；兑换后持久化失败需要重新发起授权，必要时在 GitHub 设置撤销旧授权。创建、完成和主动刷新共享每用户每 15 分钟 30 次进程内限制，callback 每 IP 每 15 分钟 60 次。

本批完成代码、编译和静态契约检查；未配置真实 GitHub App，未执行浏览器授权、API/MongoDB 并发或真实外部请求验证。

供应商协议参考 [GitHub OAuth App authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)。

连接列表现支持 provider、state、kind 和名称 search 筛选，参数与 PowerShell 示例见 [连接列表筛选](credentials.md#连接列表筛选)。
