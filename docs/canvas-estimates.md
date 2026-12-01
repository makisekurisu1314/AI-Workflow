# 节点基础耗时与实时画布预估

用户刚拖入节点时，可以从节点注册表立即显示基础耗时。随后把当前画布提交到 API，更新总耗时及配置缺项；不需要先创建或保存 Workflow。现已统一历史优先与基础回退，完整选择及误差口径见 [unified-prediction.md](unified-prediction.md)。

## 节点基础模型

系统 JSON 和 Workspace 自定义节点 definition 均支持：

```json
"duration_hint": {
  "min_ms": 200,
  "default_ms": 1000,
  "max_ms": 5000
}
```

单位为毫秒，必须满足 `0 <= min_ms <= default_ms <= max_ms <= 130000`。这是节点作者给出的初始规划值，不是压测结果、历史分位数、超时配置或完成保证。字段可省略／为 null，此时不编造数值。更新自定义草稿节点时，省略该字段会清除原提示；修改已发布定义必须创建新版本。

GET node-types 会返回 duration_hint。基础模型只描述节点本身的执行时间，不包括排队、调度间隙、连接授权或人工填写设置的时间。本批采用固定值模型，尚不按文件大小、消息长度或 AI 模型参数调整。

预装新版包含以下初始提示；这些数字是用于编辑器体验的初始假设，尚未经实际调用校准：

| 节点 / 版本 | 最小 / 默认 / 最大毫秒 |
| --- | --- |
| Choose a path，condition v3 | 0 / 1 / 10 |
| Discord: Send a message v2 | 200 / 1000 / 5000 |
| GitHub: Create a work item v2 | 300 / 1500 / 8000 |
| ntfy: Send a phone notification v2 | 100 / 700 / 4000 |

重启服务后安装新版本。节点选择器优先提供最新版；已有节点仍按固定版本查询，不自动改成新版。旧版本没有 duration_hint 时，需显式升级节点版本或继续显示“暂无基础估计”。

## 未完成画布接口

`POST /api/workspaces/{workspace_id}/canvas/estimate`

需要 Bearer token、当前 Workspace 成员身份及 workflows.read + workflows.update。不要求 workflows.execute 或 credentials.use，因为不会执行节点、读取令牌或检查连接有效性。这里只读取当前 Workspace 和系统中已发布的节点定义；其他 Workspace、未发布及停用定义不可用于预估。

```json
{
  "request_id": "editor-42",
  "canvas_revision": 42,
  "nodes": [
    {
      "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      "node_type": "discord_send_message",
      "node_type_version": 2,
      "setting": {}
    }
  ],
  "edges": [],
  "variables": {},
  "inputs": {},
  "input": {}
}
```

这是完整画布快照。客户端为未保存节点生成稳定的 ULID，在编辑期间保留 ID。节点不需要名称或坐标。setting、bindings、edges、variables、input 可省略。`inputs` 必须携带与当前画布一致的输入契约，无输入时传 `{}`。`input` 是可选的预估样本，覆盖同名 variables，并补上契约中声明的默认值。variables 仅接受字符串。

上述节点尚未配置连接、频道及消息，但仍可返回基础耗时。节点部分 data 内容如下；最终 total 还会根据当前队列调整，完整字段见 OpenAPI：

```json
{
  "request_id": "editor-42",
  "canvas_revision": 42,
  "basis": "baseline",
  "execution_model": "serial",
  "node_execution": {"basis":"baseline", "metric":"node_execution", "range_kind":"composed_range", "samples":0, "min_ms":200, "expected_ms":1000, "max_ms":5000},
  "nodes": [{
    "node_id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "basis": "baseline",
    "duration": {"min_ms": 200, "default_ms": 1000, "max_ms": 5000},
    "participation": "included"
  }]
}
```

完整响应中的 issues 会说明 REQUIRED_SETTING 等缺项。存在耗时结果不表示允许执行，也不能代替正式 validate/test-runs 校验。API 不保存画布、执行记录或统计样本，不返回用户提交的设置值；审计记录 analytics.access / canvas_estimate，不记录输入内容。

限制：最多 200 节点、1000 连线、2 MiB 请求；每节点 setting 和 bindings 各最多 8192 序列化字节，bindings 最多 64 项。variables/input 各最多 64 个键、8192 字节；键 1–100 字节，不含 NUL。request_id 为 1–100 个字母、数字、下划线或短横线，canvas_revision 为 0–9007199254740991。

无效 JSON、超限参数或重复节点 ID 返回 400；请求体超过 2 MiB 返回 413。未知节点版本、必填设置缺失、端口错误、环或悬空连线等返回 200 和诊断，保留能够给出的单节点基础估计。图结构不可靠时 total=null。存储故障按现有 Workflow 错误响应返回，不伪装成空模型。

## 总耗时口径

以下节点组合规则对应 node_execution。total 在队列可估时加入轮转等待与调度，metric=turnaround；queue.status=unavailable 时回退 node_execution。详细规则见 [queue-prediction.md](queue-prediction.md)。

- 当前执行器逐个执行节点，所以确定执行的节点按串行相加，多入口／未连接的独立节点也各自执行，不能按并行最长路径计算。
- 条件分支可从当前 variables/input 和文字设置确定时，只计入所选分支。通过上游输出绑定得到的比较值在编辑阶段未知。
- 分支不确定时，min_ms 只累计必经节点，max_ms 累计所有可能执行节点。汇合按现有“任一有效入口即可激活”的规则估算，每个节点只计算一次。范围可能较宽；max_ms 可能包括互斥路径，是保守上界，expected_ms=null。
- participation 为 included、conditional、skipped、unknown。skipped 的节点仍显示自身基础耗时，但不增加总耗时。
- 可能执行的节点缺少模型时 total=null，并返回 missing_duration_hint；不会把已知部分误称为总耗时。空画布总耗时为零。
- 缺少字段或数据绑定未完成时，数字表示“完成配置且正常执行”的初始规划值，不预测提前失败所需时间。

warnings 解释 baseline_not_measured、queue_and_scheduling_time_excluded、credentials_not_checked、branch_range_is_conservative 、missing_duration_hint、queue_estimate_is_approximate 和 queue_estimate_unavailable。这些标识由前端转换成简短提示。

## 前端实时更新协议

1. 加载节点注册表，按精确 node_type + version 缓存定义。拖入时立即显示该节点 duration_hint.default_ms 及 min/max，标记“基础估计”。缺少模型显示“暂无估计”，不能显示 0 秒。
2. 节点增删、版本切换、设置、绑定、连线、variables 或 input 变化时，递增当前编辑器的 canvas_revision。画布平移、缩放或只改节点位置不影响耗时，不必请求。
3. 旧总耗时立刻标为“正在更新”，避免在等待防抖时误认为仍然有效。300ms 防抖后提交最新完整快照，每次分配新的 request_id；取消旧 fetch 只是节省资源，不能代替响应版本检查。
4. 只有响应 workspace_id、request_id、canvas_revision 全部匹配当前请求，才应用结果。旧成功响应和旧错误均丢弃。canvas_revision 是客户端序号，与持久化 Workflow revision 无关；服务端不会拒绝较小序号。
5. 确定路径显示“约 1 秒，基础范围 0.2–5 秒”；expected_ms=null 时只显示范围；total=null 时显示“暂无法估计总时间”，仍展示各节点结果。诊断放在对应字段或连接旁。
6. 关闭编辑器、切换 Workspace 或切换到另一画布时，取消计时器和请求，创建新的编辑器实例。失败时显示预估暂不可用；不把旧结果当作新结果，不无限自动重试。认证错误交由现有登录／刷新流程处理。

可直接参考以下浏览器代码。传入的 snapshot 包含 nodes、edges、variables、input；onPending 用于标记旧总耗时已过期，节点自己的基础提示可以立即显示。收到响应后以 nodes[].prediction 替换即时提示，不要继续把 duration 的基础值当作最终预测。snapshot 可包含 workflow_id 以启用历史匹配。

```javascript
export function createCanvasEstimator({ base, workspaceId, getToken, onPending, onResult, onError }) {
  let revision = 0;
  let timer;
  let controller;
  let disposed = false;

  return {
    update(snapshot) {
      if (disposed) return;
      const current = ++revision;
      const requestId = crypto.randomUUID();
      const body = JSON.stringify({
        ...snapshot,
        request_id: requestId,
        canvas_revision: current
      });
      clearTimeout(timer);
      controller?.abort();
      onPending(current);

      timer = setTimeout(async () => {
        const requestController = new AbortController();
        controller = requestController;
        try {
          const response = await fetch(`${base}/api/workspaces/${workspaceId}/canvas/estimate`, {
            method: "POST",
            signal: requestController.signal,
            headers: {
              Authorization: `Bearer ${getToken()}`,
              "Content-Type": "application/json"
            },
            body
          });
          if (disposed || current !== revision) return;
          const payload = await response.json();
          if (disposed || current !== revision) return;
          if (!response.ok || !payload.success) {
            throw new Error(payload.error?.message ?? `HTTP ${response.status}`);
          }
          const value = payload.data;
          if (value.workspace_id !== workspaceId || value.request_id !== requestId || value.canvas_revision !== current) return;
          onResult(value);
        } catch (error) {
          if (!disposed && current === revision && error.name !== "AbortError") onError(error);
        }
      }, 300);
    },
    dispose() {
      disposed = true;
      ++revision;
      clearTimeout(timer);
      controller?.abort();
    }
  };
}
```

响应带 Cache-Control: no-store。不要把输入、token 或画布请求存入共享缓存／日志。没有新增 SSE 或 WebSocket；编辑动作驱动的防抖请求已能完成这阶段的实时预估。

## PowerShell

重启 API，准备已有 Workspace 和 access token 后手动调用：

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer $accessToken" }
$body = @{
    request_id = "canvas-$([Guid]::NewGuid().ToString('N'))"
    canvas_revision = 1
    nodes = @(@{
        id = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
        node_type = "discord_send_message"
        node_type_version = 2
        setting = @{}
    })
    edges = @()
    inputs = @{}
} | ConvertTo-Json -Depth 20 -Compress
$result = Invoke-RestMethod "$base/api/workspaces/$workspaceId/canvas/estimate" -Method Post -Headers $headers -ContentType "application/json" -Body $body
$result.data | ConvertTo-Json -Depth 20
```

该调用不发送 Discord 消息，不需要创建 Discord 凭据。

## 与历史预测的关系

画布请求可带 workflow_id，启用同 Workspace、同 Workflow 的匹配历史；未提供时使用基础模型。POST /api/workflows/{workflow_id}/estimate 和画布接口复用相同选择逻辑，试运行保存最终的历史／基础／混合预测。前端应读取 data.total 或 data.prediction，以及 nodes[].prediction；range_kind 区分原始历史分位数与组合范围，metric 区分包含排队的总耗时与节点执行时间。详见 [统一预测](unified-prediction.md)。

这次交付后端模型、API 和可接入的前端协议示例；项目仍为 API 应用，没有新增前端页面。跨 Workflow 的类型统计、基于输入规模的耗时模型、自动校准基础提示及运行中倒计时不在本批范围内。


多入口运行、自动触发和入口筛选见 [触发节点](triggers.md)。

节点映射现支持结构化 JSON input、object/array 输出、JSON Pointer 与字符串模板；Workflow variables 仍为字符串。输入总大小仍为 8192 字节，详细规则见 [节点数据映射](node-data-mapping.md#嵌套字段数组与字符串模板)。
