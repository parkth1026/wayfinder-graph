<!-- draft v1 | published 2026-09-11T17:35:00Z
     用户意见：待收集
     状态：待确认 -->

# 接口报文对: 2026-09-11-graph-backend-productization

**草稿 v1，待确认。** 这里定的是**报文结构**：字段名、类型、有没有、错误形态。
「怎么用、看到什么」在 `example-run.md`，不在这里重复。

## 扫描时撞出的三处修正（impact-surface 第 4 面已按此更正）

| 我原先写的                                                | 实际                                                                                          | 影响                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `POST /api/backend/shutdown` 是**新增**                   | **已经存在**（`server/lib/api.mjs:321`），会置 `shuttingDown` 并在 150ms 后 `process.exit(0)` | 版本接管协议不是从零建，是**复用已有接口 + 新增 registry**。工作量比估的小 |
| `POST /sync`                                              | 实际路径是 `POST /api/projects/:projectId/sync`（`web-src/api.ts:104`）                       | 报文对里写准确路径                                                         |
| `/api/diagnostics` 要**新增** `dataDir`、`productVersion` | 两个**都已经有了**（`api.mjs:306-319`）                                                       | 真正新增的是别的字段，见下                                                 |

错误报文形状本轮**不改**，沿用 `ApiError.payload()`（`server/lib/errors.mjs:11`）：

```json
{
  "error": { "code": "<闭集>", "message": "<中文>", "retryable": false, "action": null },
  "backendId": "gitlab-git-51vr-local-default"
}
```

---

## 1. `GET /api/events` —— 新增（SSE）

调度权从前端移到后端之后，前端需要知道「什么时候该重取」。这个通道就是答案。

### 1a. 成功：订阅建立并推送一次 revision 变化

**请求**

```http
GET /api/events HTTP/1.1
Accept: text/event-stream
```

**响应**

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache
Connection: keep-alive

event: hello
data: {"backendId":"gitlab-git-51vr-local-143","productVersion":"1.2.0","consumers":1}

event: revision
data: {"projectId":"2130","revision":847,"changed":{"issues":3,"links":1},"at":"2026-09-11T09:14:22Z"}

event: schedule
data: {"projectId":"2130","phase":"active","nextSyncInMs":15000,"backoffStep":0}

event: heartbeat
data: {"at":"2026-09-11T09:19:22Z","lastRoundRequests":1,"conditionalHit":true}

event: schedule
data: {"projectId":"2130","phase":"backoff","nextSyncInMs":300000,"backoffStep":4}
```

**已裁决**：`changed` 全为 0 时**不发 `revision`**，改发轻量 `heartbeat`。

理由是语义：`revision` 没变却发一个叫 `revision` 的事件是错的，前端收到它必须判断
`changed` 才知道要不要重取——那就等于把判断推给了每一个消费者。但前端确实需要知道
「后端还活着、刚检查过」，所以拆成两种事件：**`revision` 只在真有变化时发，
`heartbeat` 负责活着这件事**。

`schedule` 事件把退避档位暴露给前端——这是「让用户看得见为什么现在不刷新」的唯一
途径。它确实把后端内部状态漏给了前端，但这个泄漏是有意的：没有它，用户看到的就是
一个说不清什么时候会更新的界面。

### 1b. 业务失败：认证已失效

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream

event: error
data: {"error":{"code":"AUTH_EXPIRED","message":"git.51vr.local 的凭据已失效","retryable":true,"action":{"kind":"external-auth","label":"在外部工具运行 glab auth login --hostname git.51vr.local 后重新检测"}},"backendId":"gitlab-git-51vr-local-143"}
```

**约定**：SSE 已建立后不再改 HTTP 状态码，业务错误走 `event: error`，形状与普通接口的
错误报文**逐字段一致**。

### 1c. 用法错：不接受 `text/event-stream`

```http
HTTP/1.1 406 Not Acceptable
Content-Type: application/json

{"error":{"code":"NOT_ACCEPTABLE","message":"该端点仅提供 text/event-stream","retryable":false,"action":null},"backendId":"gitlab-git-51vr-local-143"}
```

### 1d. 意外错误：调度器自身抛异常

```http
event: error
data: {"error":{"code":"UPSTREAM_UNAVAILABLE","message":"内部错误","retryable":true,"action":null},"backendId":"gitlab-git-51vr-local-143"}
```

随后**关闭流**，让前端按普通断线重连。不静默挂着。

---

## 2. 只读 `GET` 接口的 `ETag` / `304` —— 新增响应头与新结局

适用于全部只读读取接口：`/api/projects`、`/api/projects/:id/issues`、
`/api/projects/:id/graph`、`/api/projects/:id/maps`、`/api/projects/:id/issues/:iid`。

**注意这是本机接口的 ETag，与 GitHub 上游请求那套 ETag（`api.mjs:104-128`）是两回事，
不共用存储、不共用键。**

### 2a. 成功：首次请求，带回验证器

```http
GET /api/projects/2130/graph?focus=142 HTTP/1.1
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
ETag: W/"2130-847"

{"backendId":"gitlab-git-51vr-local-143","revision":847,"nodes":[…],"edges":[…]}
```

### 2b. 成功：再次请求，数据未变

```http
GET /api/projects/2130/graph?focus=142 HTTP/1.1
If-None-Match: W/"2130-847"
```

```http
HTTP/1.1 304 Not Modified
ETag: W/"2130-847"
```

**空体。** 后端省一次序列化，前端省一次解析。

### 2c. 边界：验证器过期

```http
If-None-Match: W/"2130-800"
```

→ 正常 `200` + 新的 `ETag: W/"2130-847"` + 完整报文。**不返回增量**，本轮不做增量协议。

### 2d. 边界：同一 revision 但查询参数不同

```http
GET /api/projects/2130/graph?focus=999
If-None-Match: W/"2130-847"
```

→ **必须回 200**，不能因为 revision 相同就回 304。

**这一处是最容易写错的地方**：`ETag` 只以 `<projectId>-<revision>` 构成的话，
换了 `focus` 也会命中 304，用户会看到上一个焦点的图。

**已裁决**：验证器**必须把影响响应内容的查询参数一起纳入**，定为
`W/"<projectId>-<revision>-<queryHash>"`。`queryHash` 的算法要在实现时定死并写进
注释——把哪些参数纳入、按什么顺序序列化，都会影响命中率，而错了不会报错、只会
悄悄回错数据。

---

## 3. `GET /api/diagnostics` —— 新增字段

### 3a. 成功（改后完整报文）

```json
{
  "backendId": "gitlab-git-51vr-local-143",
  "source": {
    "platform": "gitlab",
    "baseUrl": "https://git.51vr.local",
    "apiBase": "https://git.51vr.local/api/v4",
    "host": "git.51vr.local"
  },
  "scope": "membership",
  "identity": { "id": 143, "username": "piaotonghu", "name": "漂桐" },
  "auth": { "status": "ready", "provider": "glab", "account": null },

  "product": "wayfinder-graph",
  "productVersion": "1.2.0",
  "dataDir": "C:\\Users\\parking\\AppData\\Local\\AES\\wayfinder-graph\\identities\\gitlab-git.51vr.local-143",
  "logFile": "C:\\Users\\parking\\AppData\\Local\\AES\\wayfinder-graph\\logs\\backend-2026-09-11.log",

  "pid": 24188,
  "port": 51733,
  "nodeVersion": "v24.19.0",
  "platform": "win32",
  "arch": "x64",
  "uptimeSec": 3742,
  "projects": 3,
  "config": { "backendId": "gitlab-git-51vr-local-143", "source": {…}, "authAdapter": "glab" },

  "schedule": {
    "phase": "backoff",
    "backoffStep": 4,
    "currentIntervalMs": 300000,
    "nextSyncAt": "2026-09-11T09:24:22Z",
    "consumers": 2
  },
  "rateLimit": {
    "bucket": "gitlab:git.51vr.local",
    "capacity": 10,
    "available": 9.4,
    "concurrencyLimit": 6,
    "inflight": 0,
    "upstreamRemaining": null,
    "retryAfterUntil": null
  },
  "io": {
    "lastRoundWriteBytes": 0,
    "lastRoundWriteCount": 0,
    "peakRoundWriteBytes": 404310,
    "snapshotBytesByProject": { "2130": 404310, "1877": 96422, "2044": 12908 }
  },
  "upstream": {
    "lastRoundRequests": 1,
    "lastRoundConditionalHits": 1,
    "lastHourRequests": 18
  }
}
```

**新增字段一览**（其余为现有字段，逐字不动）：

| 字段                                              | 为什么要它                                                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `product`                                         | 现在没有产品名字段；改名后这是「我装的到底是哪个东西」的唯一答案                                            |
| `logFile`                                         | 报障时第一句话是「把这个文件发我」                                                                          |
| `schedule.*`                                      | 「为什么现在不刷新」可回答；`consumers` 让 no-consumer idle 可验证                                          |
| `rateLimit.*`                                     | R8 引入并发后，「有没有打疼上游」必须可查                                                                   |
| `io.lastRoundWriteBytes` / `lastRoundWriteCount`  | **待确认项 1 的验收落点**：`writeCount ≤ 1` 这条尺子量的就是它；`writeBytes` 是将来换不换存储引擎的判断数据 |
| `io.snapshotBytesByProject`                       | 让「每项目分片」这个事实可观察                                                                              |
| `upstream.lastRoundRequests` / `lastHourRequests` | **四条预算里「空闲一小时 ≤ 60 次」的验收落点**                                                              |

**`productVersion` 从 `api.mjs:18` 的硬编码 `"1.1.0"` 改为读 `package.json`**，
消除现在 MANIFEST（1.0.0）与本接口（1.1.0）两个源打架的问题。

### 3b. 业务失败：认证失效时

诊断接口**照常返回 200**，`auth.status` 为 `"error"`。理由：报障时最需要诊断的恰恰是
认证坏掉的时候，此时让诊断接口一起失败等于把唯一的证据源也关掉。

---

## 4. `POST /api/projects/:projectId/sync` —— 保留，语义变化

**报文结构一个字不改。** 变化只在**谁来调用**：

|          | 现在                                                          | 改后                          |
| -------- | ------------------------------------------------------------- | ----------------------------- |
| 调用者   | 前端 `setInterval(30s)`（`web-src/app.ts:604`）+ 用户手动刷新 | **仅**用户手动刷新            |
| 定时调用 | 前端                                                          | 后端自有调度器（不经过 HTTP） |

**必须保持可用**：手动刷新是用户「我现在就要最新的」的唯一出口，也是验收脚本触发
单轮同步的唯一手段。**这一条进不变清单。**

---

## 5. `POST /api/backend/shutdown` —— 已存在，本轮赋予新用途

现有实现（`api.mjs:321`）：置 `shuttingDown = true` → 回 `{ok, backendId, pid}` →
150ms 后 `process.exit(0)`。

本轮**不改它的报文**，只是让新版本启动器在版本接管协议里调用它。

### 5a. 成功

```json
{ "ok": true, "backendId": "gitlab-git-51vr-local-143", "pid": 24188 }
```

### 5b. 边界：旧后端不响应（进程僵死）

**这是现有实现没有覆盖的结局。已裁决**：启动器等待 3 秒，超时后**不强杀**，报错并
给出 PID 与端口，由用户手动处理。

```
[wayfinder-graph] 同身份的旧后端 (pid 24188, port 51733) 未响应让位请求。
                  它可能已僵死。请手动结束该进程后重试，或改用另一个身份启动。
```

依据是仓库 `AGENTS.md` 的安全边界：只能用启动时捕获的 PID、或确认端口所属进程且其
工作目录属于当前 worktree 后再终止；按名称或 path 匹配得到的 PID 不属于可终止目标。
被否掉的方案是「确认端口归属 + 工作目录后自动终止」——更顺手，但它引入了一条会杀
进程的代码路径，判断错一次就是杀错别人的进程。

## 5c. 首次升级：配置迁移与版本接管是两件事，必须拆开

**这一节改写过一次。** 先前的方案是「新版本启动时额外查一次旧包内 registry」——
架构图阶段发现它**技术上不成立**：新包根本不知道旧包在哪。原方案把两件独立的事混成了
一件，拆开之后两件都有可行解，且都不需要知道旧包在哪。

### 配置迁移

1. **首次启动检查自己包目录下有没有 `data/`**。覆盖解压是最常见的升级方式，新包目录
   就是旧包目录，`data/` 就在脚下——这一步覆盖绝大多数情况。
2. **`WayfinderGraph.cmd --import-from <旧包路径>`** 兜底「解压到全新目录」的场景。
3. 都没有的话，用户重新选一次身份与项目。配置只有 1.3KB，缓存本来就要重拉。

### 版本接管

**首次升级不做接管。** 旧版本的 registry 在包内、新版本的在 `%LOCALAPPDATA%`，
互不相见——这是一次性的、无法绕过的事实。旧后端继续跑到用户关掉，两者数据目录不同
（旧在包内、新在 `%LOCALAPPDATA%`），互不干扰。

**此后每次升级都能接管**，因为 registry 已经在 `%LOCALAPPDATA%` 了。

接管生效时仍需**显式打破 `launcher.mjs:150` 的 `entry.packageDir === PACKAGE_ROOT`
门槛**（它本来就禁止跨包复用后端），打破之后靠 `identityId` 与 `schemaVersion`
双重把关。该门槛与身份键换代是同一处改动，一起改。

---

## 6. 上游请求形状（GitLab）—— 变化

这是**我们发出去**的报文，上游 GitLab 实例看得到的变化。

### 6a. 项目发现：分页参数

```diff
- GET /api/v4/projects?membership=true&per_page=20&page=1
+ GET /api/v4/projects?membership=true&per_page=100&simple=true&page=1
+ User-Agent: wayfinder-graph/1.2.0
```

首页响应读 `X-Total-Pages`，剩余页 4–6 路有界并行。

**注意**：`simple=true` 不含 `permissions`，成员判定仍走 detail——现有代码本来就是
分开的，这条不构成回归。

### 6b. 增量列表：条件请求

```diff
  GET /api/v4/projects/2130/issues?updated_after=2026-09-11T08:44:00Z&per_page=100
+ If-None-Match: W/"a1b2c3d4"
+ User-Agent: wayfinder-graph/1.2.0
```

命中 → `304 Not Modified`，**本轮到此结束**，不再发 detail 与 links。

**ETag 键的硬约束**：`updated_after=` 每轮都变。若照抄 GitHub 侧「键 = 完整 URL」的
方案（`api.mjs:104-128`），这个 map 只增不减且命中率为零。**键必须把变动的查询参数
排除在外**——这是本轮 ETag 实现的第一条约束，不是实现细节。

### 6c. 删除审计：计数对账

```diff
+ GET /api/v4/projects/2130/issues?per_page=1
```

只读 `X-Total` 头。总数一致且列表 304 → **整个审计跳过**（现在是固定探测 25 条 detail）。

### 6d. 边界：上游限流

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 60
```

令牌桶把 `Retry-After` 当作本轮下限，**不得取更短值**（前三轮已锁「Retry-After 不可绕」）。
`retryAfterUntil` 暴露到 `/api/diagnostics`。

---

## 已锁定的约定

| #   | 约定                                                                                                                                                     | 定于                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| P1  | 错误报文形状 `{error:{code,message,retryable,action}, backendId}` 本轮**不改**；`code` 是闭集                                                            | 现有 `errors.mjs:11`，本轮沿用                                                                             |
| P2  | SSE 建立后不再改 HTTP 状态码，业务错误走 `event: error`，形状与普通接口逐字段一致                                                                        | 本份草稿 §1b                                                                                               |
| P3  | 本机接口的 `ETag` 与 GitHub 上游请求的 ETag store **是两套**，不共用存储、不共用键                                                                       | 本份草稿 §2                                                                                                |
| P4  | GitLab 上游 ETag 的键**必须排除每轮变动的查询参数**（`updated_after` / `since`）                                                                         | 1-interview 默认区第 3 条                                                                                  |
| P5  | `POST /api/projects/:projectId/sync` 报文与可用性**不变**，只是不再被定时调用                                                                            | 本份草稿 §4                                                                                                |
| P6  | `productVersion` 单一来源 `package.json`                                                                                                                 | 1-interview 标识符表                                                                                       |
| P7  | 诊断接口在认证失效时**照常 200**，不跟着一起失败                                                                                                         | 本份草稿 §3b                                                                                               |
| P8  | 上游限流的 `Retry-After` 不可绕，令牌桶只能取更长不能取更短                                                                                              | 前三轮契约已锁                                                                                             |
| P9  | 全部上游请求带 `User-Agent: wayfinder-graph/<version>`，四条路径无一例外                                                                                 | 1-interview 默认区第 6 条                                                                                  |
| P10 | `revision` 事件**只在真有变化时发**；「后端还活着」由独立的 `heartbeat` 事件负责                                                                         | 2-prototype 裁决，§1a                                                                                      |
| P11 | 本机 `ETag` 键为 `W/"<projectId>-<revision>-<queryHash>"`，**必须纳入影响响应内容的查询参数**                                                            | 2-prototype 裁决，§2d                                                                                      |
| P12 | 旧后端僵死时**报错给 PID，不自动强杀**                                                                                                                   | 2-prototype 裁决，§5b；依据仓库 `AGENTS.md` 安全边界                                                       |
| P13 | 版本接管带一条**一次性向后兼容路径**（查旧包内 registry），并显式打破 `packageDir === PACKAGE_ROOT` 门槛，靠 `identityId` + `schemaVersion` 双重把关     | 2-prototype 裁决，§5c                                                                                      |
| P14 | 上游请求分两条独立预算：**启动期**（launcher/credentials → 上游）≤ 2 次 `/user` 每次启动；**稳态**（后端同步引擎 → 令牌桶 → 上游）≤ 60 次/小时/项目/身份 | 2-prototype 裁决；`launcher.mjs:45/59` 与 `credentials.mjs:105` 在后端存在前就发请求，「全局限流器」不成立 |

## 全部裁决完毕

v1 草稿里标的三处待裁项（SSE 心跳语义、ETag 键、僵死处置）已在上表 P10 / P11 / P12
定稿。扫描过程中另撞出的两处（版本接管落空、限流器不可能全局）在 P13 / P14 定稿。
