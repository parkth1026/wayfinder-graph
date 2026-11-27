<!-- draft v1 | published 2026-09-15T01:50:00+08:00
     用户意见：待质疑
     状态：superseded by v2 -->

# 接口报文对: 2026-09-15-wayfinder-graph-ux-overhaul

**草稿 v1。** 只定报文结构：字段名、类型、有无、错误形态。错误报文沿用 P1 闭集形状 `{error:{code,message,retryable,action}, backendId}`。

## 0. 通道与路由总则（新）

- hub 固定 origin `http://127.0.0.1:<hubPort>`（默认 17600，占用顺延，实际值写 `runtime/hub.json`）。
- hub 自身端点前缀 `/api/hub/*`；既有业务端点经反代路径 `/c/{connectionId}/api/*` 到对应身份后端（`connectionId` = registry 的 `backendId`）。
- 前端在 `/`（连接首屏）只调 hub 端点；在 `/c/{id}/` 下相对路径调业务端点，脚本不感知端口。

## 1. `GET /api/hub/connections` —— hub：连接列表

### 1a. 成功

```json
// 200
{
  "hubVersion": "1.3.0",
  "connections": [
    {
      "connectionId": "wayfinder-graph-gitlab-git.51vr.local-143",
      "platform": "gitlab",
      "host": "git.51vr.local",
      "identityId": "143",
      "identityUsername": "piaotonghu",
      "running": true,
      "lastUsed": true,
      "autoEnter": true,
      "credentialState": "cached-verified",
      "productVersion": "1.3.0"
    },
    {
      "connectionId": "wayfinder-graph-gitlab-git.51vr.local-9182",
      "platform": "gitlab",
      "host": "git.51vr.local",
      "identityId": "9182",
      "identityUsername": "svc-reader",
      "running": false,
      "lastUsed": false,
      "autoEnter": false,
      "credentialState": "cached-stale",
      "productVersion": null
    }
  ]
}
```

### 1b. 边界：全新数据根（无任何登记）

```json
// 200
{ "hubVersion": "1.3.0", "connections": [] }
```

## 2. `POST /api/hub/connections/start` —— hub：启动一个连接

请求体 `{ "connectionId": "wayfinder-graph-gitlab-git.51vr.local-143" }`。

### 2a. 成功（后端已在跑 → 直接复用）

```json
// 200
{ "connectionId": "wayfinder-graph-gitlab-git.51vr.local-143", "status": "ready",
  "entry": "/c/wayfinder-graph-gitlab-git.51vr.local-143/" }
```

### 2b. 成功（hub 现场启动，同步等就绪；含身份验证由后端完成后回填）

```json
// 200  （启动+health+认证共耗时见 durationMs，预算归契约）
{ "connectionId": "wayfinder-graph-gitlab-git.51vr.local-143", "status": "ready",
  "entry": "/c/wayfinder-graph-gitlab-git.51vr.local-143/", "spawned": true, "durationMs": 2310 }
```

### 2c. 业务失败：后端认证未通过（凭据失效/换账号）

```json
// 200 （HTTP 200：启动动作本身完成，状态在字段里）
{ "connectionId": "…", "status": "auth-failed",
  "error": { "code": "CREDENTIAL_REJECTED", "message": "piaotonghu@git.51vr.local 凭据已失效或不在本机",
             "retryable": true,
             "action": { "label": "glab auth login --hostname git.51vr.local" } } }
```

失败时 hub 已停掉刚起的后端（不静默换身份，G4 语义保留）。

### 2d. 边界：同身份旧版本后端僵死不让位

```json
// 200
{ "status": "takeover-refused",
  "error": { "code": "STALE_BACKEND", "message": "同身份旧后端未响应让位（pid 24188 端口 51733）",
             "retryable": true, "action": { "label": "taskkill /PID 24188" } } }
```

### 2e. 用法错：未知 connectionId

```json
// 404
{ "error": { "code": "UNKNOWN_CONNECTION", "message": "连接不在本机登记表", "retryable": false, "action": null } }
```

## 3. `POST /api/hub/connections/detect` —— hub：添加连接·本地凭据检测（零上游请求）

请求体 `{ "origin": "https://gitlab.example.test" }`。

### 3a. 成功：找到该实例的 glab 凭据槽

```json
// 200
{ "origin": "https://gitlab.example.test", "credentialsFound": true,
  "slots": [ { "sourceKind": "windows-glab", "account": "", "verifiedFromCache": "stale" } ],
  "next": "start" }
```

`verifiedFromCache` ∈ `fresh` / `stale` / `none`（只读启动器留下的验证缓存，**不触发网络**；真实验证由启动后的后端做，C4）。

### 3b. 成功：无凭据（引导外链）

```json
// 200
{ "origin": "https://gitlab.example.test", "credentialsFound": false, "slots": [],
  "next": "login",
  "loginHint": { "tool": "glab", "command": "glab auth login --hostname gitlab.example.test" } }
```

### 3c. 用法错：origin 不是合法 http(s) 地址

```json
// 400
{ "error": { "code": "INVALID_ORIGIN", "message": "需要 http(s) 实例地址，如 https://git.51vr.local", "retryable": false, "action": null } }
```

### 3d. 边界：github.com 之外的 gh 格式凭据（GHES）

```json
 // 200
{ "origin": "https://ghe.corp.test", "credentialsFound": false, "slots": [],
  "next": "unsupported", "loginHint": null,
  "note": "gh 格式凭据仅支持 github.com（GHES 不在本期范围）" }
```

## 4. `POST /api/hub/connections` —— hub：登记添加的连接

请求体 `{ "origin": "https://gitlab.example.test", "slotTarget": "gitlab.example.test:" }`（slotTarget 取自 detect 返回槽位）。
结局与 §2 相同（登记后即走启动）；重复登记幂等返回 `status: "ready"`。不另立报文。

## 5. `/c/{id}/api/*` 反代通道 —— 代理信任（安全面核心）

- hub 转发时改写 Host 为后端自身端口，并附加头 `X-Wayfinder-Proxy: <proxyToken>`（hub 启动该后端时写入其 backend.json `trustProxy` 段的一次性随机值）。
- 后端规则：带该头且 token 匹配 → 按代理请求处理（跳过直连 Host/Origin 精确匹配）；**token 不匹配或缺失却声称代理 → 拒绝 403**；不带该头的请求走既有直连校验（K7 直连语义不变）。
- hub 对浏览器侧请求执行与后端相同的 Host/Origin 校验（hub origin 精确匹配），校验不过的请求不转发——**来源校验不得因反代出现「两头都松」**。

### 5a. 边界：后端在转发中死亡

```json
// 502 （hub 合成，形状同 P1）
{ "error": { "code": "BACKEND_UNREACHABLE", "message": "连接的后端已停止（死因见日志 backend-….log）",
             "retryable": true, "action": { "label": "重启此连接" } } }
```

## 6. `GET /c/{id}/api/projects/:projectId/graph` —— 快照优先语义变化

### 6a. 成功（范围内有过期 links —— 旧版会内联阻塞的那条）

```json
// 200  （本地毫秒级返回；不再等上游）
{ "…既有字段全部不变…": "nodes/edges/scope/focus/snapshot",
  "links": { "staleCount": 37, "reconciling": true } }
```

`reconciling` 由后端在返回前入队后台补齐时置 true；快照里 links 全新且无人订阅补齐时 `{ "staleCount": 0, "reconciling": false }`。

### 6b. SSE：`event: links-reconciled`（新事件，既有 SSE 通道）

```text
event: links-reconciled
data: {"projectId":"2390","revision":42,"reconciledIids":[158,159,164],"staleRemaining":0}
```

`staleRemaining > 0` 时后端继续补并再推；前端据此增量刷新图。heartbeat/revision 事件语义不变。

## 7. `GET /c/{id}/api/diagnostics` —— 双配额类

```json
// 200 （节选，其余字段不变）
{ "rateLimit": {
    "interactive": { "capacity": 40, "available": 31, "concurrencyLimit": 4 },
    "background":  { "capacity": 1000, "available": 612, "concurrencyLimit": 6,
                     "retryAfterUntil": null } } }
```

数值是示例，真值契约阶段定；**结构**在此锁定：两类各自独立暴露。

## 已锁定的约定（本份草稿拟锁，待质疑）

| # | 约定 | 出处 |
| --- | --- | --- |
| H1 | hub 端点全部在本机 origin 校验之后，与后端同一标准；无任何端点绕过 | D3 默认区 |
| H2 | `connectionId` 恒等于 registry `backendId`，URL 安全字符，路径里不转义 | §0 |
| H3 | hub 端点永远不返回 token/凭据内容，detect 只返回槽位元数据与缓存验证状态 | K3 |
| H4 | 代理 token 只写 `backend.json` 与进程内存，不进日志/诊断包/SSE | K3 |
| H5 | `start` 的 auth-failed/takeover-refused 用 HTTP 200 + status 字段（动作完成、状态在字段），与后端业务错误 P1 形状并存不混用 | §2c/2d |
| H6 | graph 响应既有字段零变化，只新增 `links` 段——旧前端读新后端不炸 | §6a |
| H7 | `links-reconciled` 只在真有补齐完成时发；无变化轮次发 heartbeat（同 P10 精神） | §6b |
| H8 | P11（本机 ETag projectId-revision-queryHash）**撤销**：本机端点不实现条件请求，该约定从锁定清单移除并记录撤销 | C1 裁决 |
