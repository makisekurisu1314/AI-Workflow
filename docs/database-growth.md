# 数据库 document 数量

一个 collection 中有多条 document 是正常的。当前代码把业务实体、版本、执行记录及审计分别存储；不能用“collection 很多”或“document 很多”直接判断重复数据。

以下结论来自写入代码检查，没有读取你当前数据库的实际计数，也没有删除或修改数据。

| Collection | 增长原因 |
| --- | --- |
| node_types | 每个节点标识、Workspace 和版本对应一条定义；当前资源目录为四种系统节点，各一个 v1 JSON |
| workflows | 每个工作流一条，编辑一般更新原 document |
| workflow_versions | 每次发布保存独立不可变版本 |
| executions | 每次新的执行一条；每次节点状态变化更新该执行，不为同一次执行重建 document |
| execution_snapshots | 每次新的草稿试运行一条不可变快照，固定当次画布；正式执行使用已发布版本 |
| audit_events | 按事件保存，登录、修改、执行、访问分析等都会产生记录；一次运行可能有多条事件 |
| audit_outbox | 可靠审计投递的临时积压；成功投递后空 outbox document 会清理，持续积压需检查投递状态 |
| notifications | 发给收件人的通知及投递状态；消息清理使用现有通知保留配置 |
| audit_worker_status | 审计 worker 状态，按 expires_at 使用 TTL 清理 |

系统节点安装使用 `(workspace_id, node_type, version)` 唯一索引和 `$setOnInsert` upsert。正常重复启动不会重复创建同一版本。此前已安装的其他版本不会因删除本地 JSON 自动从数据库消失。

执行使用 `(workflow_id, started_by, request_key)` 唯一键。相同参数和 request_key 重放会返回同一次执行；每次换成新的 request_key 就表示创建新执行，自然会增加执行及草稿快照。不能把新的运行误当作重复 document。

统一预测没有新增 collection。试运行预测嵌入 executions.estimate；预览本身不创建执行、执行快照或预测历史 document，但会产生访问审计。编辑器 300ms 防抖可减少请求，持续编辑仍可能产生较多 analytics.access 事件。

已提供默认关闭的文件归档与压缩清理：执行摘要及幂等键保留，任务执行保留，执行快照与大字段只在归档校验成功后事务清理；审计保留去重标记。不是直接 TTL 删除，详见 [数据保留](data-retention.md)。

## 只读查看数量

在 mongosh 中切换到应用实际数据库，再运行：

```javascript
db.getCollectionNames().map(name => ({
  collection: name,
  documents: db.getCollection(name).estimatedDocumentCount()
})).sort((a, b) => b.documents - a.documents)
```

estimatedDocumentCount 用于快速了解规模，不是精确一致性统计。需要检查系统节点时可单独查看：

```javascript
db.node_types.find(
  {workspace_id: null, builtin: true},
  {_id: 0, node_type: 1, version: 1, name: 1, status: 1}
).sort({node_type: 1, version: 1})
```

检查真正重复的节点身份，而不是把不同版本视为重复：

```javascript
db.node_types.aggregate([
  {$group: {_id: {workspace_id: "$workspace_id", node_type: "$node_type", version: "$version"}, count: {$sum: 1}}},
  {$match: {count: {$gt: 1}}}
])
```

检查时也应看数据大小、索引大小、查询延迟以及 outbox 是否持续积压；单纯 document 数量多不等于数据库设计有问题。以上均为只读命令。


新增 workflow_triggers：每个配置过触发器的 Workflow 一条，包含各入口运行配置、独立开关/revision、Webhook 字段映射与认证材料（hash；GitHub 另存加密密钥），Webhook 投递元数据现存入独立 webhook_deliveries，默认保留 30 天，使用 expires_at TTL；每次投递一条，不保存原始体。Webhook 原始体不保存；执行记录只额外保存 body hash 用于幂等内容校验。所有新 execution（含正式执行）都会保存所选入口的 execution_snapshots，需纳入后续归档策略。

oauth_authorizations 保存短期授权状态，expires_at TTL 索引自动清理，业务查询也检查有效期。有效期 10 分钟，每个 Workspace/用户最多保留 10 个未过期会话（含已完成会话）。验证码和 PKCE verifier 加密保存，完成或失败时清除。长期 OAuth metadata 和加密令牌复用 credentials 集合。

AI adds ai_connections and ai_usage. The latter retains execution/node duplicate-call guards and conservative UTC-day allowance reservations; it is not currently TTL-expired or archived. See [AI](ai.md).
