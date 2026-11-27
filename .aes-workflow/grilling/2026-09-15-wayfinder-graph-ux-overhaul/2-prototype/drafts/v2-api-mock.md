<!-- draft v2 | published 2026-09-15T03:36:00+08:00
     用户意见：v1 质疑轮 + 4 个 subagent 审查折入（P0-1 slotTarget 服务端绑定、P0-2 trustProxy 闭合、
     SSE 透传契约、hub/shutdown 报文、异步 start、共享 floor、旧字段落位等）；轮 3 裁决 A-1/A-2/A-3/A-4
     状态：draft（supersedes v1） -->

# 接口报文对: 2026-09-15-wayfinder-graph-ux-overhaul

**草稿 v2。** 错误报文沿用 P1 闭集形状 `{error:{code,message,retryable,action}, backendId}`。v2 修订处标 **[v2]**。

## 0. 通道与路由总则

- hub 固定 origin `http://127.0.0.1:<hubPort>`（默认 17600；占用者识别与回收顺序见 behavior A9/A10）。
- hub 自身端点 `/api/hub/*`；业务端点经 `/c/{connectionId}/api/*` 反代（`connectionId` = registry `backendId`）。
- 前端在 `/`（连接首屏）只调 hub 端点；在 `/c/{id}/` 下相对路径调业务端点。
- **[v2]** 同 origin 隔离的实现义务（behavior A15/K9）：SW「API 不缓存」闸门按注册 scope 相对计算；窗口状态/离线快照键按 connectionId 分键。**「脚本不感知端口」仅指业务 API 调用面；SW 与存储层必须感知连接维度。**

## 1. `GET /api/hub/connections` —— hub：连接列表

### 1a. 成功（节选两条）

```json
// 200
{ "hubVersion": "1.3.0",
  "connections": [
    { "connectionId": "wayfinder-graph-gitlab-git.51vr.local-143",
      "platform": "gitlab", "host": "git.51vr.local",
      "identityId": "143", "identityUsername": "piaotonghu",
      "running": true, "lastUsed": true, "autoEnter": true,
      "credentialState": "cached-verified",
      "credentialVerifiedAt": "2026-09-15T01:12:03Z",       // [v2] 可空；mock②「上次验证」的支撑字段
      "productVersion": "1.3.0" },
    { "connectionId": "wayfinder-graph-gitlab-git.51vr.local-9182",
      "platform": "gitlab", "host": "git.51vr.local",
      "identityId": "9182", "identityUsername": "svc-reader",
      "running": true, "lastUsed": false, "autoEnter": false,
      "credentialState": "cached-stale",
      "credentialVerifiedAt": "2026-09-04T09:20:11Z",
      "directOnly": true,                                     // [v2] 非 hub 自启（--pick/独立 server）：直连模式
      "entry": "http://127.0.0.1:51886/",                     // [v2] 直连模式的跳转地址
      "productVersion": "1.3.0" }
  ] }
```

`credentialState` ∈ `cached-verified` / `cached-stale` / `unknown`（只读验证缓存，零上游）；`directOnly` 为 true 时卡片动作 = 跳转 `entry`（behavior A5a），无「启动并进入」。

## 2. `POST /api/hub/connections/start` —— hub：启动一个连接（异步先进入 [v2，A-3 裁决]）

请求体 `{ "connectionId": "…" }`。

### 2a. 成功：已在跑且可代理

```json
// 200
{ "connectionId": "…", "status": "ready",
  "entry": "/c/wayfinder-graph-gitlab-git.51vr.local-143/" }
```

### 2b. 成功：hub 现场 spawn（**立即返回**，不等就绪）

```json
// 200 （毫秒级返回；就绪/认证状态经 §2c 终态查询或 SSE 回填，页面内呈现骨架→就绪）
{ "connectionId": "…", "status": "starting", "spawned": true,
  "entry": "/c/wayfinder-graph-gitlab-git.51vr.local-143/" }
```

### 2c. 终态查询 `GET /api/hub/connections/:connectionId/status` [v2 新增]

```json
// 200 · 就绪
{ "connectionId": "…", "status": "ready", "identityVerified": true }
// 200 · 认证未通过（凭据失效/换账号；hub 已停掉刚起的后端，G4 语义保留）
{ "connectionId": "…", "status": "auth-failed",
  "error": { "code": "CREDENTIAL_REJECTED", "message": "piaotonghu@git.51vr.local 凭据已失效或不在本机",
             "retryable": true,
             "action": { "label": "glab auth login --hostname git.51vr.local" } } }
// 200 · 同身份旧后端僵死不让位
{ "connectionId": "…", "status": "takeover-refused",
  "error": { "code": "STALE_BACKEND", "message": "同身份旧后端未响应让位（pid 24188 端口 51733）",
             "retryable": true, "action": { "label": "taskkill /PID 24188" } } }
```

### 2d. 用法错：未知 connectionId / directOnly 连接

```json
// 404 / 409
{ "error": { "code": "UNKNOWN_CONNECTION", "message": "连接不在本机登记表", "retryable": false, "action": null } }
{ "error": { "code": "DIRECT_ONLY", "message": "该连接非 hub 启动，请从卡片直连打开", "retryable": false,
             "action": { "label": "打开直连地址" } } }
```

## 3. `POST /api/hub/connections/detect` —— 添加连接·本地凭据检测（零上游）

请求体 `{ "origin": "https://gitlab.example.test" }`。

### 3a. 成功：找到凭据槽

```json
// 200
{ "origin": "https://gitlab.example.test", "credentialsFound": true,
  "slots": [ { "sourceKind": "windows-glab", "account": "",
               "slotTarget": "gitlab.example.test:",            // [v2 补] 登记步骤的输入来源
               "verifiedFromCache": "stale" } ],
  "next": "start" }
```

`verifiedFromCache` ∈ `fresh` / `stale` / `none`。3b/3c/3d（无凭据引导 / 非法 origin / GHES）同 v1。

## 4. `POST /api/hub/connections` —— 登记添加的连接（[v2] 服务端绑定，P0-1 闭合）

请求体 `{ "origin": "https://gitlab.example.test", "slotTarget": "gitlab.example.test:" }`。

**hub 服务端规则（锁定）**：`slotTarget` 必须命中**本次 detect 结果集**且其 host 与 `origin` 的 host 精确相等；`baseUrl`/`apiBase` 一律由 hub 从 `origin` 派生，**拒绝任何客户端自报的上游地址字段**。违反 → 400：

```json
// 400
{ "error": { "code": "SLOT_ORIGIN_MISMATCH", "message": "凭据槽与实例地址不匹配", "retryable": false, "action": null } }
```

（防「origin=攻击者实例 + slotTarget=公司实例槽」把公司 token 发往攻击者实例。）登记后即走 §2b，重复登记幂等返回 ready。

## 5. `/c/{id}/api/*` 反代通道 —— 代理信任

- **[v2 闭合 P0-2]** hub 只代理**自己 spawn** 的后端；复用在跑连接时读其 backend.json 盘上 `trustProxy` 段（同用户可读，界内成立）。非自启后端为 directOnly（§2d），不代理不重启。
- hub 转发附 `X-Wayfinder-Proxy: <proxyToken>`（hub spawn 时生成并写入该后端 backend.json；**[v2]** 每次启动生成新值、覆盖旧值、旧值即刻失效；token 为 CSPRNG ≥128bit；hub 剥离浏览器侧带入的同名头）。
- 后端规则：带该头且 token 匹配 → 按代理处理；声称代理 token 不符 → 403；无该头 → 既有直连校验（K7）。**后端任何回写 backend.json 的路径不得触碰 `trustProxy` 段**（防 checkAuth 用内存配置原子回写时静默抹掉，behavior K14）。
- hub 对浏览器侧执行与后端同标准的 Host/Origin 校验（校验不过不转发）。

### 5a. 边界：后端在转发中死亡

```json
// 502 （hub 合成，P1 形状）
{ "error": { "code": "BACKEND_UNREACHABLE",
             "message": "连接的后端已停止",
             "retryable": true, "action": { "label": "重启此连接" } },
  "cause": { "exitReason": "uncaught exception",                // [v2 补] 死因摘要，来源=后端 runtime.json 的退出记录
             "logFile": "logs\\backend-2026-09-15.log" } }
```

`cause` 来源边界：后端数据目录 `runtime.json` 的 `exitReason` 与日志文件名；hub 不解析日志内容。

## 6. `GET /c/{id}/api/projects/:projectId/graph` —— 快照优先

### 6a. 成功（有过期 links）

```json
// 200 （本地毫秒级返回）
{ "…既有字段全部不变…": "…",
  "links": { "staleCount": 37,
             "staleIids": [158, 159, 164, 175],                // [v2 补] 有界数组（如 ≤64），超界截断并置 truncated:true
             "truncated": true,
             "reconciling": true } }
```

### 6b. SSE 新事件（[v2] 语义收紧）

```text
event: links-reconciled
data: {"projectId":"2390","revision":42,"reconciledIids":[158,159,164],"staleRemaining":0}

event: links-reconcile-blocked                    // [v2 新增] B6 的通知通道
data: {"projectId":"2390","reason":"RATE_LIMITED","retryable":true}
```

锁定语义：**事件=通知，不含增量边数据**；前端以幂等 refetch `GET /graph` 应用（epoch 守卫沿用）。`revision` 仅作 monotonic guard（补齐不递增 revision；前端忽略 `revision < 已应用最大值` 的事件，同 revision 多事件按到达序全收）。`staleRemaining` 含 followUps 跟进项（behavior B7）。links 队列无变化时**静默**（不复用 heartbeat——heartbeat 语义属同步轮，前端据此清 offline 态）。

## 7. `GET /c/{id}/api/diagnostics` —— 双配额类（[v2] 结构补全）

```json
// 200 （节选）
{ "rateLimit": {
    "retryAfterUntil": null,                                    // [v2] 共享 floor：提为两池之上的单例字段
    "interactive": { "capacity": 40, "refillPerSecond": 1,      // [v2 补] refill 暴露
                     "available": 31, "concurrencyLimit": 4,
                     "acquireWaitMs": { "p50": 0, "p99": 12 } },// [v2 补] per-class 等待直方图（ring buffer 摘要）
    "background":  { "capacity": 1000, "refillPerSecond": 0.25,
                     "available": 612, "concurrencyLimit": 6,
                     "bucket": "gitlab:git.51vr.local",          // [v2] 旧字段落位：bucket/inflight/wasLoadClamped
                     "inflight": 0, "wasLoadClamped": false,     //      归入 background 段，不静默删
                     "acquireWaitMs": { "p50": 3, "p99": 480 } } } }
```

数值是示例，真值契约阶段定；结构在此锁定。

## 8. `POST /api/hub/shutdown` —— hub 让位/停止 [v2 新增，F4 闭合]

```json
// 200 · 让位成功
{ "ok": true, "stopping": ["wayfinder-graph-gitlab-git.51vr.local-143"], "graceMs": 900 }
// 200 · 收到但等待让位（A9：等 ≤3s 不强杀，报 PID）
{ "ok": false, "refused": [{ "backendId": "…", "pid": 24188, "port": 51733 }] }
// 404 · 无运行中 hub（接管探测时）
{ "error": { "code": "HUB_NOT_RUNNING", "message": "…", "retryable": false, "action": null } }
```

本端点与全部 hub 端点同受 Host/Origin 校验管辖（H1）。

## 9. SSE 反代透传契约 [v2 新增]

- hub 对 `/c/{id}/api/events` **无缓冲直通**（不拼接/不压缩 chunked，即时 flush）。
- **生命周期镜像**：浏览器断开 SSE 时 hub 立即 abort 对后端的连接——后端 consumer 归零语义（A11 idle）不被中继架空。
- hub 侧不设小于 15s 的空闲超时（后端心跳 `: ping` 15s 兼作死连接检测）。
- 已知限制：浏览器每 origin HTTP/1.1 6 连接上限，多 tab 各持一条 SSE（记入 behavior 风险清单）。

## 已锁定的约定

| # | 约定 | 出处 |
| --- | --- | --- |
| H1 | hub 的 Host/Origin 校验覆盖**全部入口**——`/api/hub/*`、`/` 静态首屏、`/c/{id}/*` 反代路由、hub health、SSE，无任何端点绕过（与后端既有基线同款措辞） | D3 + 安全审查 C4 |
| H2 | `connectionId` 恒等于 registry `backendId`（URL 安全字符）；hub 路由匹配前 decode 后精确字符串比对，未知 404；**只作注册表查找键，不承载授权语义** | v1 + 安全审查判定 5 |
| H3 | hub 端点永远不返回 token/凭据内容；detect 只返回槽位元数据与缓存验证状态 | K3 |
| H4 | 代理 token 不进 URL/日志/诊断包；**[v2]** 后端把内存中的 token 值注册进 redactor 作运行时规则；诊断收集断言不含 `trustProxy` 段；「一次性」表述修正为「per 后端启动」 | C5 裁决 + 安全审查 |
| H5 | start 的立即返回与终态分离（§2b/§2c）；auth-failed/takeover-refused 在终态报文，与 P1 错误形状并存不混用 | A-3 裁决 |
| H6 | graph 响应既有字段零变化，只新增 `links` 段 | v1 |
| H7 | ~~无变化轮次发 heartbeat~~ **[v2 撤回]**：links 队列无变化静默；`links-reconciled` 仅在真有补齐完成时发；`links-reconcile-blocked` 仅在受阻时发 | 配额审查矛盾 5 |
| H8 | P11（本机 ETag）撤销：本机端点不实现条件请求，锁定约定移除并记录撤销 | C1 裁决 |
| H9 | **[v2 新增]** 代理 token：CSPRNG ≥128bit；后端对重复头拼接（`a, b`）按精确字符串比较判不匹配；hub 转发前剥离浏览器侧同名头；常数时间比较不需要（浏览器无 oracle） | 安全审查判定 1 |
| H10 | **[v2 新增]** 配额不变量：批量（>N 请求）工作负载永不进 interactive；interactive 令牌/并发位不被 background 占用（结构不变量） | 配额审查 + behavior C1 |
| H11 | **[v2 新增]** 单 origin XSS 跨身份读面为 accepted risk（behavior 风险清单）；slotTarget 服务端绑定（§4）已闭凭据洗出通道 | A-1 裁决 + P0-1 |
