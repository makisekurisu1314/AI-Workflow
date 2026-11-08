# Workspace 凭据管理

手动凭据支持 bearer_token 和 api_key。GitHub、Google 和 Microsoft OAuth 连接复用 bearer_token 类型，由 oauth metadata 区分，令牌组合加密保存。HTTP 执行器已接入授权、解密、header 注入与域名白名单，见[执行接口](executions.md)和[OAuth 连接](oauth-connections.md)。OAuth 完成授权及刷新会访问对应供应商。

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| POST | /api/workspaces/{workspace_id}/credentials | credentials.manage |
| GET | /api/workspaces/{workspace_id}/credentials | credentials.manage 或 credentials.use |
| GET | /api/workspaces/{workspace_id}/credentials/{credential_id} | credentials.manage 或 credentials.use |
| PUT | /api/workspaces/{workspace_id}/credentials/{credential_id} | credentials.manage |
| DELETE | /api/workspaces/{workspace_id}/credentials/{credential_id} | credentials.manage |

owner/admin 默认拥有两项权限；member/viewer 默认没有。可通过已有自定义角色接口授权。管理权限不隐含使用权限；仅有 manage 的自定义角色可以维护凭据，但不能在 Workflow 中引用。使用权限覆盖该 Workspace 内的所有凭据，目前没有逐凭据 ACL。列表只返回 metadata，可用 limit（默认 50，最多 100）与 after（上页最后的 ID）分页，每 Workspace 最多 200 个未删除凭据，显示名称可重复。

创建 body：

```json
{"name":"Discord bot","kind":"bearer_token","secret":"REPLACE_WITH_SECRET"}
```

修改 body：

```json
{"revision":1,"name":"Discord bot","secret":"REPLACE_WITH_NEW_SECRET"}
```

PUT 必须包含 name；省略 secret 或填 null 保留原秘密，传入新值会用新 nonce 重新加密。kind 不可修改；需要另一类型时新建凭据。name 去除首尾空白后为 1–100 字符，secret 为 1–8192 UTF-8 字节，不得包含控制字符，整个请求最多 16 KiB。响应不返回 secret、nonce、ciphertext，包括创建和修改响应。所有响应设置 Cache-Control: no-store。

删除 body：

```json
{"revision":2,"confirmation":"DELETE"}
```

revision 用于乐观并发控制，过期 revision 或 Workspace 事务竞争返回 409 CREDENTIAL_CONFLICT。任何未删除 Workflow 的草稿或历史发布快照（包括 archived）引用它时返回 409 CREDENTIAL_IN_USE，草稿引用可先从画布移除；历史快照仍引用时，只能删除整个 Workflow 才能释放。本批不提供单独删除历史版本接口。删除保留 metadata 和审计 outbox，并移除密文；后续查询返回 404。删除不撤销外部供应商上的 Token，也不擦除既有数据库备份。

节点定义的 execution.credential_field 指向 fields 中一个必填、非 nullable、无默认值的 string 字段。画布 setting 对应字段只放返回的 credential ID；不接受秘密文本，也不允许 bindings。保存/完整校验要求 credentials.use，检查 ID 格式和同一 Workspace 下未删除的凭据。只读画布仍遵循 workflows.read，里面只有 ID。暂未配置凭据的草稿可以保存，完整校验仍要求填齐必填字段。

画布写入事务会复查权限、凭据归属和存在性，并维护内部 credential_ids 索引字段。凭据增改删也在事务中复查管理权限，双方写入同一个 Workspace 文档，因此删除和新增引用不能并发穿透检查。需要 MongoDB replica set 或 mongos；不支持事务时写入返回 503。名称更新和秘密轮换可以在有引用时进行，凭据 ID 保持不变。

AppConfig 必须提供 CREDENTIAL_ENCRYPTION_KEY：32 随机字节的 64 位十六进制字符串。密钥不存入 MongoDB；每次秘密写入使用随机 96-bit nonce 和 AES-256-GCM，认证附加数据绑定版本、Workspace、凭据 ID 和类型。密文移到其他凭据上下文、篡改或错误密钥会导致解密失败。秘密只经过加密后进入数据库，审计只记录操作、ID、Workspace 和变更字段名称。

本地 .env 已在缺少该配置时生成密钥，没有打印密钥值。部署实例必须使用同一把持久密钥；备份并保护它，不要每次启动重新生成。当前只支持单把主密钥，不提供密钥轮换/重加密接口，直接替换会使旧密文无法解密。需要为其他部署生成密钥时，可在 PowerShell 7 使用：

```powershell
$keyBytes = [byte[]]::new(32)
[System.Security.Cryptography.RandomNumberGenerator]::Fill($keyBytes)
[Convert]::ToHexString($keyBytes)
```

将结果写入该部署的 CREDENTIAL_ENCRYPTION_KEY，不提交到版本库。此命令仅在需要新部署密钥时运行。

审计动作：credential.created、credential.updated、credential.deleted，与业务变更同事务提交；失败读取/管理通过已有请求审计记录。执行器领取节点时复查 credentials.use，并在同一事务记录 credential.execution_authorized，包含执行 ID 和启动者。该事件表示已授权取得凭据，不表示远端调用成功；没有公开解密端点。

本批验证：cargo check --locked、格式检查和 OpenAPI 校验通过。临时程序验证 AES-GCM 往返、随机 nonce、篡改/错误密钥/不同 Workspace/凭据 ID/类型上下文拒绝、BSON 往返和 API DTO 不输出秘密。临时文件已清理，没有保留测试文件；未运行真实 MongoDB 权限/事务并发集成验证，也没有修改现有数据库。

OAuth 凭据的 PUT 只允许更新名称，不能通过 secret 替换令牌；刷新进行中返回冲突。删除前必须先通过 OAuth disconnect 接口断开，原有引用保护仍然生效。所有凭据响应新增 oauth 字段，手动凭据为 null。

## 连接列表筛选

`GET /api/workspaces/{workspace_id}/credentials` 支持可选 query：

| 参数 | 值/行为 |
| --- | --- |
| kind | bearer_token 或 api_key |
| provider | github、google、microsoft（对应 OAuth）或 manual（手动凭据） |
| state | connected、refreshing、reauth_required、disconnected，仅匹配 OAuth |
| search | 名称包含搜索，忽略大小写，按普通文本匹配，不执行用户正则 |

条件按 AND 组合，在数据库分页前应用。search 去除首尾空白后须为 1–100 字符，不允许控制字符。非法枚举、空搜索，以及 provider=manual 与 state 同时使用返回 400。省略筛选参数保留原列表行为。after 使用上一页最后一个 ID，翻页时保持相同筛选条件；响应仍为 metadata 数组，不返回令牌。

state 反映本地记录，connected 不代表已实时验证供应商端权限或令牌有效性。状态会随刷新、执行和重新授权变化；列表不是快照分页。

```powershell
Invoke-RestMethod "$base/api/workspaces/$workspaceId/credentials?provider=github&state=reauth_required&limit=50" -Headers $headers
$query = [Uri]::EscapeDataString("My GitHub")
Invoke-RestMethod "$base/api/workspaces/$workspaceId/credentials?search=$query&kind=bearer_token" -Headers $headers
```
