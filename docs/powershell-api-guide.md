# PowerShell API 手动验证

按当前 Rust 路由和请求结构整理。使用 **PowerShell 7.4+（pwsh）**，在同一个终端按章节复制运行。不要一次执行整篇；标为“可选”的章节按需选择。这里只提供手动命令，不增加项目测试源码。

主流程：两个账号注册和验证邮箱 → 登录 → Workspace 创建/加入/退出/邀请 → 角色 → Workflow → 节点与连线 → 发布 → 自动执行与独立任务验收 → 清理。

目录：

1. [准备与公共函数](#1-准备与公共函数)
2. [注册、验证邮箱、登录](#2-注册验证邮箱登录)
3. [资料、刷新、会话](#3-资料刷新会话)
4. [Workspace 创建、加入、退出](#4-workspace-创建加入退出)
5. [永久邀请、拒绝、撤销、接受](#5-永久邀请拒绝撤销接受)
6. [成员与自定义角色](#6-成员与自定义角色)
7. [Workflow 与节点注册表](#7-workflow-与节点注册表)
8. [创建节点、连线与绑定](#8-创建节点连线与绑定)
9. [发布与版本快照](#9-发布与版本快照)
10. [执行、任务提交与验收](#10-执行任务提交与验收)
11. [可选：自定义 HTTP 节点与凭据](#11-可选自定义-http-节点与凭据)
12. [可选：并发启动](#12-可选并发启动)
13. [可选：密码、邮箱、Google](#13-可选密码邮箱google)
14. [所有权转移与清理](#14-所有权转移与清理)
15. [审计状态与常见错误](#15-审计状态与常见错误)

## 1. 准备与公共函数

先在另一个终端从项目根目录运行 `cargo run --locked`。确保 SMTP 可用、MongoDB 是 replica set 或 mongos。Workflow、凭据、执行写入需要事务，standalone 会返回 503。

本地使用 `http://127.0.0.1:8080` 时，`.env` 中设置 `COOKIE_SECURE=false`；生产 HTTPS 保持 true。整个验证过程中不要混用 localhost 和 127.0.0.1，否则 cookie 不共享。修改 `.env` 后重启 API。

若已有旧整数时间结构的 executions，先按 [architecture.md](architecture.md) 处理开发数据及活跃计数。本篇不包含删除数据库命令。

从项目根目录打开 pwsh。`$base` 是普通 URL，不要复制成 Markdown 的 `[http://...](http://...)`，邮箱也不要写成 `name\@example.com`。

```powershell
$base = 'http://127.0.0.1:8080'
$ErrorActionPreference = 'Stop'
$runTag = Get-Date -Format 'yyyyMMdd_HHmmss'

function New-ApiAccount {
    param([string]$Name, [string]$Email, [string]$Password)
    @{
        Name = $Name
        Email = $Email
        Password = $Password
        Token = $null
        Id = $null
        Session = [Microsoft.PowerShell.Commands.WebRequestSession]::new()
    }
}

function Invoke-Api {
    param(
        [ValidateSet('GET','POST','PUT','DELETE')][string]$Method = 'GET',
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][hashtable]$As,
        [object]$Body,
        [int[]]$Expected = @(200)
    )
    $request = @{
        Uri = "$base$Path"
        Method = $Method
        WebSession = $As.Session
        SkipHttpErrorCheck = $true
        TimeoutSec = 30
        Headers = @{}
    }
    if ($As.Token) { $request.Headers.Authorization = "Bearer $($As.Token)" }
    if ($PSBoundParameters.ContainsKey('Body')) {
        $json = ConvertTo-Json -InputObject $Body -Depth 100 -Compress
        $request.ContentType = 'application/json; charset=utf-8'
        $request.Body = [Text.Encoding]::UTF8.GetBytes($json)
    }
    $response = Invoke-WebRequest @request
    Write-Host "HTTP $([int]$response.StatusCode) $Method $Path"
    if ([int]$response.StatusCode -notin $Expected) {
        throw "Unexpected response: $($response.Content)"
    }
    if ($response.Content) { return ($response.Content | ConvertFrom-Json -Depth 100) }
}

function Read-MailToken {
    param([string]$Prompt = '粘贴邮件完整链接或 token')
    $text = (Read-Host $Prompt).Trim()
    if ($text -match '(?:[?#&])token=([^&#]+)') {
        return [Uri]::UnescapeDataString($Matches[1])
    }
    return $text
}

function Connect-Account {
    param([hashtable]$Account)
    $reply = Invoke-Api -Method POST -Path '/api/auth/login' -As $Account -Body @{
        email = $Account.Email
        password = $Account.Password
    }
    $Account.Token = $reply.data.access_token
    $Account.Id = $reply.data.user.id
    Write-Host "Signed in: $($Account.Email), user_id=$($Account.Id)"
}

function Refresh-Account {
    param([hashtable]$Account)
    $reply = Invoke-Api -Method POST -Path '/api/auth/refresh' -As $Account
    $Account.Token = $reply.data.access_token
}

function Wait-Execution {
    param([string]$Id, [hashtable]$Account, [int]$TimeoutSeconds = 180)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $value = (Invoke-Api -Path "/api/executions/$Id" -As $Account).data
        if ($value.status -in @('completed','failed','cancelled')) { return $value }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Execution $Id has not settled; inspect it before repeating any write"
}

$owner = New-ApiAccount -Name 'Shell Owner' -Email (Read-Host 'Owner 邮箱，必须能收信') -Password (Read-Host 'Owner 密码' -MaskInput)
$member = New-ApiAccount -Name 'Shell Member' -Email (Read-Host 'Member 邮箱，必须与 Owner 不同') -Password (Read-Host 'Member 密码' -MaskInput)
if ($owner.Email -eq $member.Email) { throw 'Use two different email addresses' }

Invoke-RestMethod -Uri "$base/api/v1/health"
```

`Invoke-Api` 打印状态码并返回完整 JSON envelope，业务值在 `.data`。没有使用自动重试，以便看到真实冲突。两个账号分别保存 access token 和 cookie jar；HttpOnly refresh cookie 自动由 WebSession 接收和发送，不要从 JSON 找 refresh_token。

## 2. 注册、验证邮箱、登录

全新邮箱运行下面的注册流程。若账号已存在且已验证，跳过注册和验证，直接运行本节最后的 Connect-Account。注册成功是 201；同邮箱重复注册是 409。

```powershell
foreach ($account in @($owner, $member)) {
    Invoke-Api -Method POST -Path '/api/auth/register' -As $account -Expected 201 -Body @{
        name = $account.Name
        email = $account.Email
        password = $account.Password
    }
}

Invoke-Api -Method POST -Path '/api/auth/register' -As $owner -Expected 409 -Body @{
    name = $owner.Name
    email = $owner.Email
    password = $owner.Password
}

Invoke-Api -Method POST -Path '/api/auth/login' -As $owner -Expected 403 -Body @{
    email = $owner.Email
    password = $owner.Password
}
```

最后一项仅在邮箱尚未验证时应为 `EMAIL_NOT_VERIFIED`。从两个邮箱分别取得验证链接。API 不提供页面，不必打开链接中的前端页面，把完整链接粘贴进下方提示即可。

```powershell
$ownerVerifyToken = Read-MailToken 'Owner 验证邮件链接或 token'
Invoke-Api -Method POST -Path '/api/auth/verify-email' -As $owner -Body @{ token = $ownerVerifyToken }

$memberVerifyToken = Read-MailToken 'Member 验证邮件链接或 token'
Invoke-Api -Method POST -Path '/api/auth/verify-email' -As $member -Body @{ token = $memberVerifyToken }

Connect-Account $owner
Connect-Account $member
```

没收到验证邮件时，选择对应账号重发，然后使用最新邮件：

```powershell
Invoke-Api -Method POST -Path '/api/auth/resend-verification' -As $owner -Expected 202 -Body @{ email = $owner.Email }
```

202 仅代表接受发送请求。SMTP 失败或队列问题需要查看服务日志；不要连续大量重发，以免触发 rate limit。

## 3. 资料、刷新、会话

```powershell
Invoke-Api -Path '/api/users/me' -As $owner
Invoke-Api -Method PUT -Path '/api/users/me' -As $owner -Body @{ name = "Shell Owner $runTag" }

Refresh-Account $owner
Refresh-Account $member

$sessions = (Invoke-Api -Path '/api/users/me/sessions?limit=20' -As $owner).data
$sessions.sessions | Format-Table session_id, is_current, user_agent
```

Access token 约 15 分钟过期。操作过程中遇到过期 401，运行 `Refresh-Account` 后再重试原请求；若 session 已撤销则必须重新登录。

可选：创建另一个 owner 会话并撤销它，不影响主会话：

```powershell
$otherLogin = New-ApiAccount -Name $owner.Name -Email $owner.Email -Password $owner.Password
Connect-Account $otherLogin
$otherSessions = (Invoke-Api -Path '/api/users/me/sessions' -As $otherLogin).data.sessions
$otherSessionId = ($otherSessions | Where-Object is_current | Select-Object -First 1).session_id
Invoke-Api -Method DELETE -Path "/api/users/me/sessions/$otherSessionId" -As $owner
Invoke-Api -Path '/api/users/me' -As $otherLogin -Expected 401
```

## 4. Workspace 创建、加入、退出

注意创建字段是 `workspace_name`，修改字段是 `name`。

```powershell
$workspace = (Invoke-Api -Method POST -Path '/api/workspaces' -As $owner -Expected 201 -Body @{
    workspace_name = "Shell Workspace $runTag"
    description = 'Manual API verification'
}).data
$workspaceId = $workspace.id

Invoke-Api -Path '/api/workspaces?limit=20' -As $owner
Invoke-Api -Path "/api/workspaces/$workspaceId" -As $owner
Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId" -As $owner -Body @{
    name = "Shell Workspace Updated $runTag"
    description = 'Updated through PowerShell'
}

$joinCode = (Invoke-Api -Path "/api/workspaces/$workspaceId/join-code" -As $owner).data.workspace_code
Invoke-Api -Method POST -Path '/api/workspaces/join' -As $member -Body @{ workspace_code = $joinCode }
Invoke-Api -Path "/api/workspaces/$workspaceId/members/me" -As $member
Invoke-Api -Path "/api/workspaces/$workspaceId/members?limit=100" -As $owner

Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/leave" -As $member
Invoke-Api -Path "/api/workspaces/$workspaceId" -As $member -Expected 404
```

后续第 5 节通过邀请让 member 重新加入。不要让 owner 直接退出，owner 必须先转移所有权。

可选：管理加入码，enable 会生成新码，旧变量需要重新读取：

```powershell
Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/join-code" -As $owner -Body @{ action = 'disable' }
Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/join-code" -As $owner -Body @{ action = 'enable' }
$joinCode = (Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/join-code" -As $owner -Body @{ action = 'reset' }).data.workspace_code
```

## 5. 永久邀请、拒绝、撤销、接受

当前 member 必须处于“已退出”状态。邀请不自动过期。下面使用站内邀请 ID 接受，无需依赖邮件投递成功。

```powershell
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/invitations" -As $owner -Expected 202 -Body @{
    email = $member.Email
    role_id = 'member'
}

Invoke-Api -Path "/api/workspaces/$workspaceId/invitations?limit=100" -As $owner
$received = (Invoke-Api -Path '/api/users/me/invitations?limit=100' -As $member).data
$invite = $received | Where-Object { $_.workspace_id -eq $workspaceId -and $_.status -eq 'pending' } | Select-Object -First 1
if (-not $invite) { throw 'Pending invitation not found; inspect the invitation list' }
$invite | Format-List id, workspace_name, invited_by, invited_by_name, status

Invoke-Api -Method POST -Path "/api/invitations/$($invite.id)/decline" -As $member
```

验证撤销：

```powershell
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/invitations" -As $owner -Expected 202 -Body @{ email = $member.Email; role_id = 'member' }
$sent = (Invoke-Api -Path "/api/workspaces/$workspaceId/invitations?limit=100" -As $owner).data
$invite = $sent | Where-Object { $_.email -eq $member.Email -and $_.status -eq 'pending' } | Select-Object -First 1
if (-not $invite) { throw 'Pending invitation not found' }
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId/invitations/$($invite.id)" -As $owner
```

重新邀请并接受，后续主流程要求 member 已加入：

```powershell
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/invitations" -As $owner -Expected 202 -Body @{ email = $member.Email; role_id = 'member' }
$received = (Invoke-Api -Path '/api/users/me/invitations?limit=100' -As $member).data
$invite = $received | Where-Object { $_.workspace_id -eq $workspaceId -and $_.status -eq 'pending' } | Select-Object -First 1
if (-not $invite) { throw 'Pending invitation not found' }
Invoke-Api -Method POST -Path "/api/invitations/$($invite.id)/accept" -As $member
```

邮件 token 接受方式是另一种选择，仅对尚未接受的邀请使用：

```powershell
$inviteToken = Read-MailToken '尚未接受的邀请邮件链接或 token'
Invoke-Api -Method POST -Path '/api/invitations/accept' -As $member -Body @{ invite_token = $inviteToken }
```

重复接受、接受已撤销邀请会失败，不要在上一种接受成功后再运行另一种接受方式。

## 6. 成员与自定义角色

```powershell
Invoke-Api -Path "/api/workspaces/$workspaceId/permissions" -As $owner
Invoke-Api -Path "/api/workspaces/$workspaceId/roles" -As $owner
Invoke-Api -Path "/api/workspaces/$workspaceId/members/me" -As $member

$role = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/roles" -As $owner -Expected 201 -Body @{
    name = 'Reviewer'
    permissions = @('members.read', 'workflows.read', 'tasks.work', 'tasks.review')
}).data
$roleId = $role.id
Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/members/$($member.Id)/role" -As $owner -Body @{ role_id = $roleId }
Invoke-Api -Path "/api/workspaces/$workspaceId/members/me" -As $member

Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/roles/$roleId" -As $owner -Body @{
    name = 'Reviewer Updated'
    permissions = @('members.read', 'workflows.read', 'tasks.work', 'tasks.review')
}

Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/members/$($member.Id)/role" -As $owner -Body @{ role_id = 'member' }
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId/roles/$roleId" -As $owner
```

删除角色前先移走其成员。后续默认 member 拥有 `tasks.work` 和 `tasks.review`，没有 `workflows.publish`、`workflows.execute` 或凭据权限。

## 7. Workflow 与节点注册表

```powershell
$workflow = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/workflows" -As $owner -Expected 201 -Body @{
    name = "Approval Workflow $runTag"
    description = 'Automatic condition branches'
}).data
$workflowId = $workflow.id

Invoke-Api -Path "/api/workspaces/$workspaceId/workflows?limit=20" -As $owner
$workflow = (Invoke-Api -Path "/api/workflows/$workflowId" -As $owner).data
$workflow = (Invoke-Api -Method PUT -Path "/api/workflows/$workflowId" -As $owner -Body @{
    revision = $workflow.revision
    name = "Approval Workflow Updated $runTag"
    description = 'Automatic workflow with independent task review'
}).data

$types = (Invoke-Api -Path "/api/workflows/$workflowId/node-types" -As $owner).data
$types | Select-Object node_type, version, executable
$types | Where-Object node_type -eq 'condition' | ConvertTo-Json -Depth 30
Invoke-Api -Path "/api/workspaces/$workspaceId/node-types?include_unpublished=true" -As $owner
```

主流程使用初始安装的 `condition` v1。查看 `fields`、`setting_schema`、`default_setting`、`data_outputs` 和端口决定传什么值。`executable` 是节点定义计算字段，不表示当前账号已有执行权限。自定义节点注册见第 11 节。

## 8. 创建节点、连线与绑定

本例使用三个自动条件节点，按 approved 变量选择 true/false 分支。人员分配与验收在第 10 节的独立 Task 中进行。

先定义两个便于反复使用的手动请求函数，每次写入前读取最新 Workflow revision：

```powershell
function Add-CanvasNode {
    param([string]$WorkflowId, [hashtable]$Account, [string]$Type, [string]$Name, [hashtable]$Setting, [hashtable]$Bindings = @{}, [int]$X = 0, [int]$Y = 0, [int]$TypeVersion = 1)
    $current = (Invoke-Api -Path "/api/workflows/$WorkflowId/canvas" -As $Account).data
    return (Invoke-Api -Method POST -Path "/api/workflows/$WorkflowId/nodes" -As $Account -Expected 201 -Body @{
        revision = $current.workflow.revision
        node_type = $Type
        node_type_version = $TypeVersion
        name = $Name
        position = @{ x = $X; y = $Y }
        setting = $Setting
        bindings = $Bindings
    }).data
}

function Add-CanvasEdge {
    param([string]$WorkflowId, [hashtable]$Account, [string]$Source, [string]$Target, [string]$Port = 'next')
    $current = (Invoke-Api -Path "/api/workflows/$WorkflowId/canvas" -As $Account).data
    return (Invoke-Api -Method POST -Path "/api/workflows/$WorkflowId/edges" -As $Account -Expected 201 -Body @{
        revision = $current.workflow.revision
        source_node_id = $Source
        target_node_id = $Target
        source_port = $Port
        target_port = 'in'
    }).data
}

$canvas = Add-CanvasNode -WorkflowId $workflowId -Account $owner -Type 'condition' -Name '01-condition' -Setting @{ variable = 'approved'; operator = 'equals'; value = 'yes' }
$conditionId = ($canvas.nodes | Where-Object name -eq '01-condition').id

$canvas = Add-CanvasNode -WorkflowId $workflowId -Account $owner -Type 'condition' -Name '02-true-path' -X 200 -Setting @{ variable = 'approved'; operator = 'equals'; value = 'yes' }
$trueId = ($canvas.nodes | Where-Object name -eq '02-true-path').id
$canvas = Add-CanvasNode -WorkflowId $workflowId -Account $owner -Type 'condition' -Name '03-false-path' -X 200 -Y 200 -Setting @{ variable = 'approved'; operator = 'equals'; value = 'no' }
$falseId = ($canvas.nodes | Where-Object name -eq '03-false-path').id
$canvas = Add-CanvasEdge -WorkflowId $workflowId -Account $owner -Source $conditionId -Target $trueId -Port 'true'
$trueEdgeId = ($canvas.edges | Where-Object target_node_id -eq $trueId).id
$canvas = Add-CanvasEdge -WorkflowId $workflowId -Account $owner -Source $conditionId -Target $falseId -Port 'false'
Invoke-Api -Method POST -Path "/api/workflows/$workflowId/validate" -As $owner
```

预期 data.valid=true。节点 ID 由服务端生成。修改节点时提交完整 body；bindings 引用上游输出时，类型必须匹配，且同字段不能同时出现在 setting。条件输出 matched 是 boolean，不能绑定到条件节点的 string 字段。

```powershell
$canvas = (Invoke-Api -Path "/api/workflows/$workflowId/canvas" -As $owner).data
$canvas = (Invoke-Api -Method PUT -Path "/api/workflows/$workflowId/nodes/$trueId" -As $owner -Body @{
    revision = $canvas.workflow.revision; node_type = 'condition'; node_type_version = 1
    name = '02-true-path'; position = @{ x = 240; y = 20 }
    setting = @{ variable = 'approved'; operator = 'equals'; value = 'yes' }; bindings = @{}
}).data
$canvas = (Invoke-Api -Method PUT -Path "/api/workflows/$workflowId/edges/$trueEdgeId" -As $owner -Body @{
    revision = $canvas.workflow.revision; source_node_id = $conditionId; target_node_id = $trueId
    source_port = 'true'; target_port = 'in'
}).data
$canvas = Add-CanvasNode -WorkflowId $workflowId -Account $owner -Type 'condition' -Name 'temporary-node' -Setting @{ variable = 'approved'; operator = 'equals'; value = 'no' }
$temporaryNodeId = ($canvas.nodes | Where-Object name -eq 'temporary-node').id
$canvas = Add-CanvasEdge -WorkflowId $workflowId -Account $owner -Source $falseId -Target $temporaryNodeId -Port 'true'
$temporaryEdgeId = ($canvas.edges | Where-Object target_node_id -eq $temporaryNodeId).id
$canvas = (Invoke-Api -Method DELETE -Path "/api/workflows/$workflowId/edges/$temporaryEdgeId" -As $owner -Body @{ revision = $canvas.workflow.revision }).data
$canvas = (Invoke-Api -Method DELETE -Path "/api/workflows/$workflowId/nodes/$temporaryNodeId" -As $owner -Body @{ revision = $canvas.workflow.revision }).data
Invoke-Api -Method POST -Path "/api/workflows/$workflowId/validate" -As $owner
```

## 9. 发布与版本快照

```powershell
$workflow = (Invoke-Api -Path "/api/workflows/$workflowId" -As $owner).data
Invoke-Api -Method POST -Path "/api/workflows/$workflowId/publish" -As $member -Expected 403 -Body @{ revision = $workflow.revision }

$version = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/publish" -As $owner -Expected 201 -Body @{
    revision = $workflow.revision
    version_note = 'First shell verification version'
}).data
$publishedVersion = $version.version

Invoke-Api -Path "/api/workflows/$workflowId/versions?limit=20" -As $owner
Invoke-Api -Path "/api/workflows/$workflowId/versions/$publishedVersion" -As $owner | ConvertTo-Json -Depth 40

$workflow = (Invoke-Api -Path "/api/workflows/$workflowId" -As $owner).data
Invoke-Api -Method POST -Path "/api/workflows/$workflowId/publish" -As $owner -Expected 409 -Body @{ revision = $workflow.revision }
```

最后一项应为 `WORKFLOW_ALREADY_PUBLISHED`：发布后没有再编辑。发布成功增加 Workflow revision，但 status 仍是 draft；执行读取已发布快照。版本号、节点类型版本、Workflow revision、Execution revision 是四种不同概念。

## 10. 执行、任务提交与验收

### 10.1 独立自动执行

```powershell
$startBody = @{ version = $publishedVersion; request_key = [guid]::NewGuid().ToString('N'); input = @{ approved = 'yes' } }
Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $member -Expected 403 -Body $startBody
$execution = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $owner -Expected 202 -Body $startBody).data
$instanceId = $execution.id
$sameExecution = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $owner -Expected 202 -Body $startBody).data
if ($sameExecution.id -ne $instanceId) { throw 'Idempotency check failed' }
$execution = Wait-Execution -Id $instanceId -Account $owner
if ($execution.status -ne 'completed') { throw 'Expected completed execution' }
$execution.nodes | Format-Table node_id, status, outputs
Invoke-Api -Path "/api/workflows/$workflowId/executions?limit=20" -As $owner
$falseRun = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $owner -Expected 202 -Body @{
    version = $publishedVersion; request_key = [guid]::NewGuid().ToString('N'); input = @{ approved = 'no' }
}).data
$falseRun = Wait-Execution -Id $falseRun.id -Account $owner
$falseRun.nodes | Format-Table node_id, status
$failedRun = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $owner -Expected 202 -Body @{
    version = $publishedVersion; request_key = [guid]::NewGuid().ToString('N'); input = @{}
}).data
$failedRun = Wait-Execution -Id $failedRun.id -Account $owner
$failedRun | Select-Object id, status, error_code
```

true 分支跳过 false-path，false 分支跳过 true-path。缺少 approved 变量时 failed / CONDITION_VARIABLE_MISSING。202 只表示已入队。启动发生 409 或网络中断时保留同一 request_key 重试。

### 10.2 分配任务、员工执行和提交

```powershell
$taskBody = @{
    workflow_id = $workflowId; workflow_version = $publishedVersion
    title = "Employee task $runTag"; description = 'Run the workflow and submit the result'
    assigned_to = $member.Id; reviewer_id = $owner.Id
}
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks" -As $member -Expected 403 -Body $taskBody
$task = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks" -As $owner -Expected 201 -Body $taskBody).data
$taskId = $task.id
Invoke-Api -Path "/api/workspaces/$workspaceId/tasks?limit=20" -As $member
$taskRunBody = @{ revision = $task.revision; request_key = [guid]::NewGuid().ToString('N'); input = @{ approved = 'yes' } }
Invoke-Api -Method POST -Path "/api/tasks/$taskId/executions" -As $owner -Expected 403 -Body $taskRunBody
$taskRun = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/executions" -As $member -Expected 202 -Body $taskRunBody).data
$taskRun = Wait-Execution -Id $taskRun.id -Account $member
if ($taskRun.status -ne 'completed') { throw 'Task execution failed' }
$task = (Invoke-Api -Path "/api/tasks/$taskId" -As $member).data
if ($task.status -ne 'in_progress') { throw 'Execution must not approve the task' }
Invoke-Api -Method POST -Path "/api/tasks/$taskId/submit" -As $member -Expected 409 -Body @{
    revision = $task.revision; execution_id = $instanceId; result = 'Wrong execution'
}
```

```powershell
$task = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/submit" -As $member -Body @{
    revision = $task.revision; execution_id = $taskRun.id; result = 'First result'
}).data
Invoke-Api -Method POST -Path "/api/tasks/$taskId/review" -As $member -Expected 403 -Body @{
    revision = $task.revision; approved = $true; feedback = ''
}
```

### 10.3 退回、重新执行、重新提交、验收

```powershell
$task = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/review" -As $owner -Body @{
    revision = $task.revision; approved = $false; feedback = 'Please revise the result'
}).data
Invoke-Api -Method POST -Path "/api/tasks/$taskId/submit" -As $member -Expected 409 -Body @{
    revision = $task.revision; execution_id = $taskRun.id; result = 'Reusing old execution'
}
$taskRun = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/executions" -As $member -Expected 202 -Body @{
    revision = $task.revision; request_key = [guid]::NewGuid().ToString('N'); input = @{ approved = 'yes' }
}).data
$taskRun = Wait-Execution -Id $taskRun.id -Account $member
$task = (Invoke-Api -Path "/api/tasks/$taskId" -As $member).data
$task = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/submit" -As $member -Body @{
    revision = $task.revision; execution_id = $taskRun.id; result = 'Revised result'
}).data
$reviewBody = @{ revision = $task.revision; approved = $true; feedback = 'Accepted' }
$task = (Invoke-Api -Method POST -Path "/api/tasks/$taskId/review" -As $owner -Body $reviewBody).data
if ($task.status -ne 'completed') { throw 'Expected completed task' }
Invoke-Api -Method POST -Path "/api/tasks/$taskId/review" -As $owner -Expected 409 -Body $reviewBody
Invoke-Api -Path "/api/tasks/$taskId/executions?limit=20" -As $member
$task.submissions | Format-Table execution_id, submitted_by, approved, feedback
```

员工可运行自己任务固定的 Workflow 版本，无需一般 workflows.execute 权限；不可代替别人运行。任务执行记录通过 Task executions 列表查看。每次修改使用 Task revision，取消 execution 使用 Execution revision。

### 我的任务、筛选与搜索

```powershell
Invoke-Api -Path '/api/tasks/my?limit=20' -As $member
Invoke-Api -Path '/api/tasks/my?role=assigned&status=in_progress' -As $member
Invoke-Api -Path '/api/tasks/my?role=reviewer&status=pending_review' -As $owner
Invoke-Api -Path "/api/tasks/my?workspace_id=$workspaceId&workflow_id=$workflowId" -As $member
$keyword = [uri]::EscapeDataString('Employee task')
Invoke-Api -Path "/api/workspaces/$workspaceId/tasks?assigned_to=$($member.Id)&reviewer_id=$($owner.Id)&q=$keyword" -As $owner
$page = (Invoke-Api -Path "/api/tasks/my?q=$keyword&limit=20" -As $member).data
if ($page.Count -gt 0) {
    $before = $page[-1].id
    Invoke-Api -Path "/api/tasks/my?q=$keyword&limit=20&before=$before" -As $member
}
```

可以在流程不同阶段查看对应状态；没有匹配任务时返回空数组。筛选条件组合为 AND，不能扩大可见范围。切换条件后不要沿用旧 before。

### 10.4 改派、取消和删除保护

```powershell
$cancelTask = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks" -As $owner -Expected 201 -Body $taskBody).data
$cancelTaskId = $cancelTask.id
$cancelTask = (Invoke-Api -Method PUT -Path "/api/tasks/$cancelTaskId/assignment" -As $owner -Body @{
    revision = $cancelTask.revision; assigned_to = $owner.Id; reviewer_id = $member.Id
}).data
$workflow = (Invoke-Api -Path "/api/workflows/$workflowId" -As $owner).data
Invoke-Api -Method DELETE -Path "/api/workflows/$workflowId" -As $owner -Expected 409 -Body @{ confirmation = 'DELETE'; revision = $workflow.revision }
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId" -As $owner -Expected 409 -Body @{ confirmation = 'DELETE' }
$cancelTask = (Invoke-Api -Method POST -Path "/api/tasks/$cancelTaskId/cancel" -As $owner -Body @{ revision = $cancelTask.revision }).data
```

有活跃执行时不能改派或取消 Task。先 GET execution，再 POST `/api/executions/{id}/cancel`，body 为最新 `{revision:...}`。自动节点可能很快结束，已终态取消返回 409；刷新后判断即可。取消无法撤回已发出的外部 HTTP 请求。

### 10.5 截止时间、优先级、附件与批量分配

本节新建独立任务，使用前面已登录且仍为成员的 $owner/$member、$workspaceId、$workflowId、$publishedVersion。上传选择你已有的文件；这些命令仅供手动使用，不会自动执行。

```powershell
$dueAt = [DateTime]::UtcNow.AddDays(3).ToString('o')
$fileTask = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks" -As $owner -Expected 201 -Body @{
    workflow_id = $workflowId; workflow_version = $publishedVersion
    title = 'Task with files'; description = 'Submit a result attachment'
    assigned_to = $member.Id; reviewer_id = $owner.Id
    priority = 'high'; due_at = $dueAt
}).data
$fileTaskId = $fileTask.id
$fileTask = (Invoke-Api -Method PUT -Path "/api/tasks/$fileTaskId" -As $owner -Body @{
    revision = $fileTask.revision; title = $fileTask.title; description = $fileTask.description
    priority = 'urgent'; due_at = [DateTime]::UtcNow.AddDays(5).ToString('o')
}).data
Invoke-Api -Path '/api/tasks/my?role=assigned&priority=urgent' -As $member
Invoke-Api -Path '/api/tasks/my?overdue=true' -As $member
$dueBefore = [uri]::EscapeDataString([DateTime]::UtcNow.AddDays(7).ToString('o'))
Invoke-Api -Path "/api/workspaces/$workspaceId/tasks?due_before=$dueBefore" -As $owner
```

清空截止时间时，PUT 完整资料并传 due_at=$null。逾期只影响标记和筛选，不阻止运行或提交。

```powershell
$filePath = (Resolve-Path -LiteralPath (Read-Host '要上传的现有文件路径')).Path
$fileName = [uri]::EscapeDataString([IO.Path]::GetFileName($filePath))
$fileTask = (Invoke-Api -Path "/api/tasks/$fileTaskId" -As $member).data
$uploadResponse = Invoke-WebRequest -Uri "$base/api/tasks/$fileTaskId/attachments?revision=$($fileTask.revision)&filename=$fileName" -Method POST -Headers @{ Authorization = "Bearer $($member.Token)" } -ContentType 'application/octet-stream' -InFile $filePath
$fileTask = ($uploadResponse.Content | ConvertFrom-Json).data
$attachment = $fileTask.attachments | Select-Object -Last 1
$attachmentId = $attachment.id
$attachment | Format-List

$downloadPath = Read-Host '下载保存路径，请选择新文件名'
if (Test-Path -LiteralPath $downloadPath) { throw '请选择一个尚不存在的下载文件名' }
Invoke-WebRequest -Uri "$base/api/tasks/$fileTaskId/attachments/$attachmentId" -Headers @{ Authorization = "Bearer $($owner.Token)" } -OutFile $downloadPath

$fileRun = (Invoke-Api -Method POST -Path "/api/tasks/$fileTaskId/executions" -As $member -Expected 202 -Body @{
    revision = $fileTask.revision; request_key = [guid]::NewGuid().ToString('N'); input = @{ approved = 'yes' }
}).data
$fileRun = Wait-Execution -Id $fileRun.id -Account $member
if ($fileRun.status -ne 'completed') { throw 'Workflow execution did not succeed' }
$fileTask = (Invoke-Api -Path "/api/tasks/$fileTaskId" -As $member).data
$fileTask = (Invoke-Api -Method POST -Path "/api/tasks/$fileTaskId/submit" -As $member -Body @{
    revision = $fileTask.revision; execution_id = $fileRun.id; result = 'Result attached'; attachment_ids = @($attachmentId)
}).data
$fileTask = (Invoke-Api -Method POST -Path "/api/tasks/$fileTaskId/review" -As $owner -Body @{
    revision = $fileTask.revision; approved = $true; feedback = 'Accepted with attachment'
}).data
```

删除未提交附件用 DELETE `/api/tasks/{task_id}/attachments/{attachment_id}`，JSON body 为最新 revision；任务必须仍可编辑且无活跃执行。上述已提交文件会保留，不能删除。

批量分配示例默认沿用两个账号，所以先分给 member 一人；若要多名员工，将其他已加入 Workspace 的员工 ID 加入 $assigneeIds，验收人不可在列表内。

```powershell
$assigneeIds = @($member.Id)
$batchBody = @{
    request_key = [guid]::NewGuid().ToString('N')
    workflow_id = $workflowId; workflow_version = $publishedVersion
    title = 'Batch assignment'; description = 'One independent task per employee'
    priority = 'medium'; due_at = [DateTime]::UtcNow.AddDays(7).ToString('o')
    assignee_ids = $assigneeIds; reviewer_id = $owner.Id
}
$batchTasks = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks/batch" -As $owner -Expected 201 -Body $batchBody).data
$batchTasks | Format-Table id, assigned_to, priority, due_at
$batchRetry = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/tasks/batch" -As $owner -Expected 201 -Body $batchBody).data
$batchRetry | Format-Table id, assigned_to

foreach ($batchTask in $batchTasks) {
    $current = (Invoke-Api -Path "/api/tasks/$($batchTask.id)" -As $owner).data
    Invoke-Api -Method POST -Path "/api/tasks/$($batchTask.id)/cancel" -As $owner -Body @{ revision = $current.revision }
}
```

重试保持整个 $batchBody 不变。批量示例最后取消新任务，避免阻止后续删除 Workspace；不要直接删除数据库文档。

## 11. 可选：自定义 HTTP 节点与凭据

注册节点定义、在画布创建节点实例、发布 Workflow 是不同操作。下面只验证 HTTP 定义注册和凭据引用，不会发出外部请求。

项目根目录运行；提供的 `api.example.com` 只是结构示例，不是真实服务。需要实际发送时，先将 URL、path、response 映射改为你控制的 API，配置 `EXECUTION_HTTP_ALLOWED_HOSTS` 后重启，并使用有效凭据。不要直接把示例当成可调用的 Discord 接口。

```powershell
$httpDefinition = Get-Content -LiteralPath './docs/examples/http-node.json' -Raw | ConvertFrom-Json -AsHashtable
$customType = "custom_http_$runTag"
$httpDefinition.node_type = $customType
$nodeType = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/node-types" -As $owner -Expected 201 -Body $httpDefinition).data

$httpDefinition.definition.description = 'Updated draft definition'
$nodeType = (Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/node-types/$customType/versions/1" -As $owner -Body @{
    revision = $nodeType.revision
    definition = $httpDefinition.definition
}).data
$nodeType = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/node-types/$customType/versions/1/publish" -As $owner -Body @{ revision = $nodeType.revision }).data
Invoke-Api -Path "/api/workspaces/$workspaceId/node-types/$customType/versions/1" -As $owner

$credential = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/credentials" -As $owner -Expected 201 -Body @{
    name = 'Shell dummy credential'
    kind = 'bearer_token'
    secret = 'dummy-secret-not-a-real-provider-token'
}).data
$credentialId = $credential.id
Invoke-Api -Path "/api/workspaces/$workspaceId/credentials?limit=20" -As $owner
Invoke-Api -Path "/api/workspaces/$workspaceId/credentials/$credentialId" -As $owner
$credential = (Invoke-Api -Method PUT -Path "/api/workspaces/$workspaceId/credentials/$credentialId" -As $owner -Body @{
    revision = $credential.revision
    name = 'Shell rotated dummy credential'
    secret = 'another-dummy-secret'
}).data

$httpWorkflow = (Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/workflows" -As $owner -Expected 201 -Body @{ name = "HTTP draft $runTag" }).data
$httpWorkflowId = $httpWorkflow.id
$httpCanvas = Add-CanvasNode -WorkflowId $httpWorkflowId -Account $owner -Type $customType -Name 'HTTP message' -Setting @{
    channel_id = 'example-channel'
    message = 'Hello'
    credential_id = $credentialId
}
Invoke-Api -Method POST -Path "/api/workflows/$httpWorkflowId/validate" -As $owner
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId/credentials/$credentialId" -As $owner -Expected 409 -Body @{ revision = $credential.revision; confirmation = 'DELETE' }
```

最后一项预期 CREDENTIAL_IN_USE。凭据 API 不返回 secret；没有公开解密接口。完成这一节后马上清理独立 HTTP 草稿，再验证删除凭据和停用定义：

```powershell
$httpWorkflow = (Invoke-Api -Path "/api/workflows/$httpWorkflowId" -As $owner).data
Invoke-Api -Method DELETE -Path "/api/workflows/$httpWorkflowId" -As $owner -Body @{ revision = $httpWorkflow.revision; confirmation = 'DELETE' }
$credential = (Invoke-Api -Path "/api/workspaces/$workspaceId/credentials/$credentialId" -As $owner).data
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId/credentials/$credentialId" -As $owner -Body @{ revision = $credential.revision; confirmation = 'DELETE' }
$nodeType = (Invoke-Api -Path "/api/workspaces/$workspaceId/node-types/$customType/versions/1" -As $owner).data
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/node-types/$customType/versions/1/disable" -As $owner -Body @{ revision = $nodeType.revision }
```

已发布的节点定义不能继续编辑，修改应创建新的 `version`。停用不会改写已有 Workflow 版本快照。

## 12. 可选：并发启动

在主 Workflow 仍存在、owner token 有效时运行。所有请求必须共用相同 request_key；各生成一个 key 表示主动创建多个执行，不能用来验证幂等。

```powershell
Refresh-Account $owner
$parallelToken = $owner.Token
$parallelPath = "$base/api/workflows/$workflowId/instances"
$parallelBody = @{
    version = $publishedVersion
    request_key = [guid]::NewGuid().ToString('N')
    input = @{ approved = 'yes' }
}
$parallelJson = $parallelBody | ConvertTo-Json -Depth 20 -Compress

$parallelResults = 1..20 | ForEach-Object -Parallel {
    $request = @{
        Uri = $using:parallelPath
        Method = 'POST'
        Headers = @{ Authorization = "Bearer $using:parallelToken" }
        ContentType = 'application/json'
        Body = $using:parallelJson
        SkipHttpErrorCheck = $true
        TimeoutSec = 30
    }
    $response = Invoke-WebRequest @request
    [pscustomobject]@{ Status = [int]$response.StatusCode; Content = $response.Content }
} -ThrottleLimit 20
$parallelResults | Format-Table -Wrap

$parallelRun = (Invoke-Api -Method POST -Path "/api/workflows/$workflowId/instances" -As $owner -Expected 202 -Body $parallelBody).data
$acceptedIds = @($parallelResults | Where-Object Status -eq 202 | ForEach-Object { ($_.Content | ConvertFrom-Json).data.id } | Sort-Object -Unique)
if ($acceptedIds.Count -ne 1 -or $acceptedIds[0] -ne $parallelRun.id) { throw 'Inspect concurrency results: expected one shared execution ID' }
$parallelRun = Wait-Execution -Id $parallelRun.id -Account $owner
if ($parallelRun.status -ne 'completed') { throw 'Expected completed concurrent execution' }
```

允许 202 和事务竞争产生的 409；多个 202 必须指向同一执行 ID。401/403/429/500/503 应先排查，不当成幂等检查成功。遇到提交结果不确定，保留原 body 和 key，不能换 key 重发。

## 13. 可选：密码、邮箱、Google

这些操作会使现有登录失效，建议主流程完成后再测。更新 `$owner.Password` / `$owner.Email` 后重新登录，避免后续使用旧凭据。

### 修改密码

```powershell
$newPassword = Read-Host 'Owner 新密码' -MaskInput
Invoke-Api -Method PUT -Path '/api/users/me/password' -As $owner -Body @{ current_password = $owner.Password; new_password = $newPassword }
$owner.Password = $newPassword
Connect-Account $owner
```

### 忘记密码与重置

```powershell
Invoke-Api -Method POST -Path '/api/auth/forgot-password' -As $owner -Expected 202 -Body @{ email = $owner.Email }
$resetToken = Read-MailToken 'Owner 重置密码链接或 token'
$newPassword = Read-Host '重置后的密码' -MaskInput
Invoke-Api -Method POST -Path '/api/auth/reset-password' -As $owner -Body @{ token = $resetToken; password = $newPassword }
$owner.Password = $newPassword
Connect-Account $owner
```

### 修改邮箱

```powershell
$newEmail = Read-Host 'Owner 新邮箱，必须能收信且未被其他账号使用'
Invoke-Api -Method PUT -Path '/api/users/me/email' -As $owner -Expected 202 -Body @{ email = $newEmail; current_password = $owner.Password }
$changeEmailToken = Read-MailToken '新邮箱收到的确认链接或 token'
Invoke-Api -Method POST -Path '/api/auth/confirm-email-change' -As $owner -Body @{ token = $changeEmailToken }
$owner.Email = $newEmail
Connect-Account $owner
```

### Google 登录与绑定

需要配置 GOOGLE_CLIENT_ID，并通过对应 Google OAuth 客户端取得真实 **Google ID token**。不能用本 API 的 access token、Google access token 或随便生成的 JWT 代替。

同邮箱已有本地账号时，先登录本地账号并显式绑定；下面两段根据账号状态选择，不是必须连续执行的主流程。

```powershell
$googleToken = Read-Host '与 Owner 邮箱匹配的 Google ID token' -MaskInput
Invoke-Api -Method POST -Path '/api/users/me/google' -As $owner -Body @{ current_password = $owner.Password; google_token = $googleToken }
Connect-Account $owner
```

Google 登录使用独立 cookie jar：

```powershell
$googleAccount = New-ApiAccount -Name 'Google session' -Email '' -Password ''
$googleToken = Read-Host 'Google ID token' -MaskInput
$googleReply = Invoke-Api -Method POST -Path '/api/auth/google' -As $googleAccount -Body @{ google_token = $googleToken }
$googleAccount.Token = $googleReply.data.access_token
$googleAccount.Id = $googleReply.data.user.id
Invoke-Api -Path '/api/users/me' -As $googleAccount
Invoke-Api -Method POST -Path '/api/auth/logout' -As $googleAccount
```

## 14. 所有权转移与清理

先确保前面创建的执行都 completed/failed/cancelled；未完成或未取消的 Task 也会阻止删除。不要直接删除数据库中的 execution 来绕过计数保护。

可选：移除成员后重新通过加入码加入。要测试所有权转移，member 必须仍在 Workspace 中：

```powershell
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId/members/$($member.Id)" -As $owner
Invoke-Api -Path "/api/workspaces/$workspaceId" -As $member -Expected 404
$joinCode = (Invoke-Api -Path "/api/workspaces/$workspaceId/join-code" -As $owner).data.workspace_code
Invoke-Api -Method POST -Path '/api/workspaces/join' -As $member -Body @{ workspace_code = $joinCode }

Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/transfer-ownership" -As $owner -Body @{ user_id = $member.Id }
Invoke-Api -Path "/api/workspaces/$workspaceId/members/me" -As $member
Invoke-Api -Path "/api/workspaces/$workspaceId/members/me" -As $owner
Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/transfer-ownership" -As $member -Body @{ user_id = $owner.Id }
```

转移后原 owner 变为 admin。转回后 member 也会变为 admin，不再是最初的 member；以下清理不依赖原角色。

下面删除本篇创建的 Workflow 和 Workspace，确认已看完结果再运行：

```powershell
$workflow = (Invoke-Api -Path "/api/workflows/$workflowId" -As $owner).data
Invoke-Api -Method DELETE -Path "/api/workflows/$workflowId" -As $owner -Body @{ revision = $workflow.revision; confirmation = 'DELETE' }
Invoke-Api -Path "/api/workflows/$workflowId" -As $owner -Expected 404

Invoke-Api -Method POST -Path "/api/workspaces/$workspaceId/leave" -As $member
Invoke-Api -Method DELETE -Path "/api/workspaces/$workspaceId" -As $owner -Body @{ confirmation = 'DELETE' }
Invoke-Api -Path "/api/workspaces/$workspaceId" -As $owner -Expected 404

Invoke-Api -Method POST -Path '/api/auth/logout' -As $member
Invoke-Api -Path '/api/users/me' -As $member -Expected 401
Invoke-Api -Method POST -Path '/api/auth/logout-all' -As $owner
Invoke-Api -Path '/api/users/me' -As $owner -Expected 401
```

这里不删除账号。logout-all 会撤销该 owner 账号的所有设备会话，建议使用专门的开发测试账号。

## 15. 审计状态与常见错误

审计状态使用独立 AUDIT_MONITOR_TOKEN，不是用户 access token；未配置时不能访问：

```powershell
$monitorToken = Read-Host 'AUDIT_MONITOR_TOKEN' -MaskInput
$auditResponse = Invoke-WebRequest -Uri "$base/api/internal/audit/status" -Headers @{ Authorization = "Bearer $monitorToken" } -SkipHttpErrorCheck
Write-Host "HTTP $([int]$auditResponse.StatusCode)"
$auditResponse.Content | ConvertFrom-Json | ConvertTo-Json -Depth 20
```

200 表示健康，503 表示审计状态异常，401 表示监控凭据不正确。查看具体积压和错误状态，不要只看 success 字段。

| 现象 | 处理方式 |
| --- | --- |
| refresh 返回 401 | 确认登录与 refresh 使用同一 WebSession、同一 host；本地 HTTP 的 COOKIE_SECURE 应为 false；已撤销会话需重新登录 |
| 登录 403 EMAIL_NOT_VERIFIED | 使用当前邮箱最新验证 token 完成验证 |
| 写请求 409 | 先检查 error.code；revision 冲突重新 GET，重复注册/角色占用/活跃执行保护不能当成普通重试 |
| 启动结果不确定 | 用同一 request_key、version、input 重试；不要创建新 key |
| 503 TRANSACTIONS_REQUIRED 或同类事务错误 | 配置 replica set/mongos，不能靠反复请求解决 |
| 429 | 等待限流窗口；不要连续重发邮件或反复提交错误密码 |
| validate 为 false | 查看 errors/node_errors；草稿保存成功不等于能够发布 |
| execution 一直 queued | 检查 API 启动的后台 worker、数据库连通及服务日志 |
| task pending_review | 由 reviewer_id 指定的人验收，执行成功不会自动完成 Task |
| HTTP_DESTINATION_DENIED | 配置精确域名白名单；仅 HTTPS 443、公网 IPv4，不支持 localhost/IP 地址直连 |
| SETTING_RESOLUTION_FAILED | 检查 binding 引用是否来自当前运行已完成节点，是否落在被跳过的分支 |
| EXECUTION_INTERRUPTED | 已领取节点过期，外部副作用可能发生；先核对外部服务，不能盲目重跑 |
| 时间格式解析错误 | 当前执行接口返回 ISO 8601；旧整数时间执行数据不兼容，见 architecture.md |

分页：sessions 的结果为 `data.sessions` 和 `data.next_cursor`；其他本文列表通常直接是 `data` 数组。Workspace/Workflow/成员/凭据使用 after + limit；版本使用 before + limit（上一页末项 version）；执行使用 before + limit（上一页末项 id）。

Task、通知与 analytics 已实现，分别见 [任务](tasks.md)、[通知](notifications.md) 和 OpenAPI。Workflow 没有人工节点完成接口；任务采用提交与验收流程。输入绑定示例见 [节点数据映射](node-data-mapping.md)。


## 站内通知

通知列表、未读数、已读和删除命令见 [notifications.md](notifications.md#powershell)。使用任务收件人的 access token。

通知偏好 GET/PUT /api/notifications/preferences 与 SSE GET /api/notifications/stream 的 Shell 命令见 [通知文档](notifications.md)。


## Workflow 统计与执行趋势

接口、统计口径、版本／日期筛选及 Shell 命令见 [analytics.md](analytics.md)。趋势必须传 workspace_id。

节点表现：GET /api/analytics/workflows/{workflow_id}/nodes，支持 from、to、version；具体 Shell 命令见 [analytics.md](analytics.md#节点表现)。


## 草稿试运行

不用 publish 即可 POST /api/workflows/{workflow_id}/test-runs。创建、查看结果、列表及单独统计的完整命令见 [draft-test-runs.md](draft-test-runs.md)。

## 草稿预测与执行对比

预览预测、启动试运行并读取实际耗时与误差的完整 Shell 命令见 [prediction.md](prediction.md#powershell)。首次没有历史样本时 turnaround=null 属于正常结果。

## 常用第三方节点

Discord 发消息、GitHub 创建待办、ntfy 手机通知的连接类型和 setting 示例见 [starter-nodes.md](starter-nodes.md)。节点通过现有创建节点、binding 和 test-runs 接口使用。

## 未保存画布耗时

无需创建 Workflow 或填写节点连接，就可 POST /api/workspaces/{workspace_id}/canvas/estimate。请求与 PowerShell 示例见 [canvas-estimates.md](canvas-estimates.md#powershell)。

## 统一预测和数据库数量

历史优先／基础回退与误差字段用法见 [unified-prediction.md](unified-prediction.md)。数据库 document 数量的增长来源及只读统计命令见 [database-growth.md](database-growth.md)。

## 正式执行预览、Task 预览和运行进度

正式版本与 Task 现在支持不运行节点的独立预览；执行进度支持节点计数和冻结预测倒计时。接口、权限及 PowerShell 命令见 [prediction.md](prediction.md)。实际 API 验证留到功能集中测试阶段。


成员离开后的任务筛选和改派命令见 [任务交接](tasks.md#成员离开后的交接)。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。

失败/取消后的整条路径重跑命令见 [执行重跑](executions.md#失败或取消后重跑)，Task 重跑需要最新 task_revision。

Webhook 投递分页、状态与关联执行重跑见 [Webhook 投递记录](triggers.md#webhook-投递记录)。

历史版本恢复为当前草稿见 [版本恢复](workflow-versions.md#恢复历史版本为草稿)。恢复会覆盖未发布修改，revision 使用当前草稿值。

GitHub 外部连接的配置、浏览器授权、完成授权、刷新与断开命令见 [OAuth PowerShell 操作](oauth-connections.md)。

结构化执行 input 和节点模板的 JSON/PowerShell 示例见 [节点数据映射](node-data-mapping.md#嵌套字段数组与字符串模板)；ConvertTo-Json 使用 -Depth 20 以保留嵌套数据。

历史数据的 preview/archive 策略、持久目录、监控接口和归档后 API 行为见 [数据保留与归档](data-retention.md)。默认关闭，任务执行不自动清理。

AI connection, default selection and usage commands are in [AI text generation](ai.md#powershell). Run the JSON-installed `ai_generate_text` node through the same draft/published execution APIs above.

For a live text/structured AI connection probe, use `POST /api/workspaces/{workspace_id}/ai/validate` with a fresh request key. See [connection validation](ai.md#connection-validation) for the PowerShell body and quota behavior.
