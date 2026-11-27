<!-- draft v2 | published 2026-09-15T03:30:00+08:00
     用户意见：v1 质疑轮 + 4 个 subagent 对抗审查（架构/安全/配额语义/一致性）→ 15 矛盾全数折入；
     轮 3 新裁决：A-1 维持 /c/{id}/+工程修隔离、A-2 Stop 带参保留原语义、A-3 异步先进入、A-4 D 组事实更正为加固项
     状态：draft（supersedes v1） -->

# 行为对照表: 2026-09-15-wayfinder-graph-ux-overhaul

**草稿 v2。** 执行 Agent 改的是产品，不是这份对照表。

「现在」一栏为 v1.2.0 实测/代码事实。v2 修订处用 **[v2]** 标注。

## 变化行

### A. 启动与连接（hub）

| #   | 输入 / 前置 | 现在的行为 | 改后的行为 |
| --- | --- | --- | --- |
| A1  | 双击 `WayfinderGraph.cmd`（首启，无 last-used） | 控制台 TTY 选择器等键盘输入，选完才起后端、开浏览器 | 起 hub（默认端口 17600）并立即开浏览器到 hub 首屏；选择全程在界面内，控制台零交互 |
| A2  | 双击（非首启，上次连接后端仍在跑） | 复用上次身份后端，浏览器开该后端端口 | hub 首屏自动直入上次连接（经 `/c/{id}/` 反代） |
| A3  | 双击（首启无 last-used，唯一已验证候选）[v2 更正现状栏] | 控制台选择器列出该候选，按回车才进 | hub 自动启动该连接并直入（访谈 C3），首屏只闪现转场。**[v2]** 注：last-used 存在但后端没跑时，v1.2.0 本来就零键盘直启（launcher G3 路径直接 spawn），该情形无行为变化，不属本行 |
| A4  | 界面「切换连接…」→ 未运行的已登记连接 | 只显示提示「运行 WayfinderGraph.cmd --pick」 | 卡片带「本窗口切换」「新窗口打开」；点击由 hub 启动对应后端，**立即进入** `/c/{id}/`（就绪状态页面内回填，见 A-3 裁决） |
| A5  | 界面「切换连接…」→ hub 自启且在跑的其它连接 | 本窗口切换 = 跳转到 `127.0.0.1:<后端端口>`（地址栏变化） | 经 `/c/{id}/` 反代切换，地址栏保持 hub 地址 |
| A5a | 界面「切换连接…」→ **非 hub 自启**的在跑连接（`--pick`、`node server/index.ts`、旧 hub 启动）**[v2 新增]** | （同上，跳端口） | 连接卡片标记「直连模式」，动作为跳转其自身端口；hub 不代理、不重启它们（P0-2 裁决：hub 只代理自己 spawn 的后端） |
| A6  | 添加新实例（本机已有 glab 凭据） | 无界面入口 | hub 首屏「添加连接」粘贴实例地址 → 本地凭据检测（零上游）→ 命中即列出可启动 |
| A7  | 添加新实例（本机无该实例凭据） | 无入口 | 粘贴地址 → 检测显示「未找到凭据」→ 给出精确命令与「我已登录，重新检测」按钮 |
| A8  | 多窗口看不同身份 | 各窗口地址为各自后端端口 | 同一 hub origin，`/c/{id}/` 路径前缀区分；「新窗口打开」开 `/c/{other}/` |
| A9  | 新版本 hub 启动时旧版本 hub 还在跑 | 不适用（无 hub） | **[v2 定序]** 读 `runtime/hub.json` → 探测 17600 占用者 → 是旧版本 hub 则请求让位（`POST /api/hub/shutdown`，等 ≤3s 不强杀）并**回收 17600**；是外部进程才顺延 17601–17609。同版本 hub 已在跑 → 直接开浏览器退出，不二启 |
| A10 | hub 端口被占（外部进程） | 不适用 | 顺延 17601–17609，实际端口写 `runtime/hub.json` 并在控制台输出；**[v2]** hub 重启时优先回收 17600；全占报错退出。「固定」承诺口径 = 双击入口恒可达，不承诺端口永不漂移 |
| A11 | 关闭全部浏览器窗口 | 后端 no-consumer idle 不轮询 | 不变，且 hub 零上游请求（C4）；**[v2]** 反代层义务：浏览器断开 SSE 时 hub 立即中止到后端的连接，保证后端 consumer 归零语义不被中继架空 |
| A12 | 后端进程崩溃 | 浏览器白屏/断连，需重跑 cmd | hub 反代返回结构化错误（含死因摘要与日志路径），连接卡片提供「重启此连接」 |
| A12a | **hub 自身崩溃/被杀** [v2 新增] | 不适用 | 浏览器侧离线壳 fail 态给出「双击 WayfinderGraph.cmd 重启 hub」指引；hub 重启优先回收 17600（A9/A10），旧窗口刷新即恢复。hub 是单点：崩溃影响全部连接全部窗口（记为已知代价） |
| A13 | `--pick` | 控制台选择器（唯一入口） | 保留为控制台兜底，行为不变；其启动的后端呈「直连模式」（A5a）。`--pick` 写 registry 走与 hub 相同的原子写与互斥锁 |
| A14 | `Stop-WayfinderGraph.cmd` [v2 新增，A-2 裁决] | 不带参默认打 8176 单后端；带端口参数停指定后端 | **带端口参数：语义逐字节不变**（冻结 case `stop-only-owned` 保绿）；**无参：停 hub + 请求全部已登记后端让位**（等 ≤3s 不强杀，同接管协议），控制台报每连接结果 |
| A15 | **同 origin 存储隔离** [v2 新增，A-1 裁决] | 每身份独立端口 = origin 隔离（sessionStorage/localStorage/SW 天然隔离） | 维持 `/c/{id}/` 路由；隔离改由实现义务成立：① SW 的「API 不缓存」闸门按注册 scope 相对计算（不再匹配裸 `/api/`）；② 窗口状态键与离线快照键按 connectionId 分键（sessionStorage/localStorage 分别隔离）；③ 单 origin XSS 跨身份读面记 **accepted risk**（Q-see 风险清单） |

### B. 图视图搜索（快照优先）

| #   | 输入 / 前置 | 现在的行为 | 改后的行为 |
| --- | --- | --- | --- |
| B1  | 图视图输入搜索词，范围内有 links 过期节点 | `api.graph` 内联等上游补齐（实测 500 节点×150ms = 14.1s） | 立即返回本地快照图（热路径实测 21ms 量级），过期 links 转后台补齐 |
| B2  | 后台补齐进行中 | 不适用 | 聚合角标「关系复验中 · 剩 N 条」+ **节点级标注**（stale 节点视觉区分——用户能区分「这条边不存在」与「还没验」）；补齐完成 SSE 推事件，前端**幂等 refetch** 整图（事件=通知，不含增量数据） |
| B3  | 同步轮后部分节点 updatedAt 变化 | 下一键搜索再次白等上游 | 快照即时可搜；过期节点自动进后台补齐队列 |
| B4  | 首次打开项目图（从未拉过 links） | 同 B1 冷等待 | 先看图（无边或旧边），角标+节点级标注兜底；「先看到东西」优先 |
| B5  | 补齐期间切换 focus/项目 [v2 修订] | 内联等待可能叠加 | 后台队列按 **per-iid 去重集合**管理（非按 scope 生命周期）；多窗口同项目不同 focus 时按订阅引用计数决定哪些 iid 仍在补齐范围；已完成的结果保留（中断时对已完成部分落盘） |
| B6  | 边界：上游不可达/限流中的补齐 | 请求阻塞至超时 | 后台补齐按退避重试；SSE 推 `links-reconcile-blocked`（含原因与是否可重试），角标转「复验受阻 · 稍后重试」 |
| B7  | 补齐的跟进对账 [v2 新增] | `ensureLinksForScope` 丢弃 followUps（父/子侧可单向不一致，窗口窄） | 后台补齐队列消费 followUps（与同步轮同语义）；`staleRemaining` 的定义**含跟进项**——角标归零才代表关系验证完整 |
| B8  | issue detail 的 notes / 单点 links 拉取 [v2 新增·记录保留现状] | 读端点内联等上游（单请求，延迟有界） | **保留现状**（单请求、有界、走 interactive 配额类）；明确记录而非遗漏 |

### C. 上游配额（交互硬隔离）

| #   | 输入 / 前置 | 现在的行为 | 改后的行为 |
| --- | --- | --- | --- |
| C1  | 配额分类 [v2 重写，消解 v1 的 C1 vs B1 自相矛盾] | 全部共享一个桶（1000/4s 补 1/并发 6），后台与交互互饿 | **独立双池**（非优先级通道）：interactive 与 background 各自令牌与并发位，互不占用——防饥饿是**结构不变量**，不靠调参。分类表（按延迟敏感性）：**interactive** = 身份核验、issue notes、单点 links 补齐、发现冷扫描（个位数请求、用户正阻塞等待的读）；**background** = 整项目同步、图 links **批量**补齐、SWR 复验、对账轮。不变量：批量（>N 请求）工作负载永不进 interactive。数值三元组（capacity/refill/concurrency）契约阶段定 |
| C2  | 上游 429 + Retry-After | 全桶停摆 | **共享 floor 单例**（两类同停，P8 不可绕保持）；floor 存于两池共同状态、落盘一份；恢复期防再触发：到期后 interactive 首 burst 限个位数再线性放开（AIMD 精神） |
| C3  | 查看配额状态 | diagnostics 一个桶 | diagnostics 暴露 `rateLimit.interactive` / `rateLimit.background`（各自 capacity/available/refillPerSecond/concurrencyLimit）+ 共享 `retryAfterUntil` + **per-class acquire 等待直方图**（可验收性依据）；旧字段（bucket/inflight/wasLoadClamped 等）归入 background 段，不静默删 |
| C4  | 交互排队上限的可验收定义 [v2 新增] | 不适用 | 「后台不得使交互排队超固定上限」定义为：**无 Retry-After floor 生效期间**，interactive `acquire()` 等待 p99 ≤ X（数值契约阶段定；Retry-After 期间 interactive 正确地无限等待，P8 优先于延迟）。验收用合成上游（固定延迟）饱和 background 同时打 interactive 断言上界 |

### D. 发现缓存（加固项）[v2 全组更正——A-4 裁决]

| #   | 输入 / 前置 | 现在的行为 | 改后的行为 |
| --- | --- | --- | --- |
| D0  | 事实基线 [v2 更正] | ~~仅内存，重启全量重枚举~~ **已落盘**（`discovery-cache.json` 按身份目录，SWR 语义，v1.2.0 既有） | 无行为变化 |
| D1  | 缓存文件健壮性 [v2 改为加固] | 无版本字段与形状校验（旧形状可致 filter 抛错 500）；`writeFileSync` 非原子 | 文件加 `version` + item 形状校验（不符按无缓存重建，不报错不清其它数据）；写路径统一 tmp+rename 原子写 |
| D2  | 缓存命中闸门 [v2 新增] | 身份核验与缓存命中未显式绑定 | 缓存命中前提显式化：当前已验证身份与目录身份一致（防同槽换账号读到旧账号列表）；60s/10min 两个 stale 判定口径统一 |

## 不变清单

| #  | 必须保持原样 | 谁在依赖它 |
| --- | --- | --- |
| K1 | 冻结验收资产 `2026-09-08…/verify.mjs` 五条逐字节可跑；ux-release 同步义务的对象清单见配置差异表 hub 落位行（性能类断言受 hub 形态影响的合规调整通道：访谈 D4） | 尺子连续性 |
| K2 | 只读边界：不向上游发任何写请求 | 产品定位 |
| K3 | 不在浏览器输入 token；token 不进 URL/日志/诊断包 | 安全立场 |
| K4 | 一后端 = 一平台一实例一身份一数据目录；hub 不是数据后端 | 契约家族；预算与缓存隔离 |
| K5 | 数据根与 `identities\{platform}-{host}-{identityId}\` 布局 | v1.2.0 升级零迁移 |
| K6 | 身份后端直连端口仍可用；**直连形态的「切换连接」对话框保持 v1.2.0 原样**（不降级为提示语）[v2 修正] | 老书签；不删既有能力 |
| K7 | 后端 Host/Origin 来源校验对直连请求语义不变；代理请求走 trustProxy+密钥头独立通道（api-mock §5） | 防 DNS rebinding/CSRF 不变量 |
| K8 | 单轮同步写盘 ≤1、Retry-After 不可绕、全量兜底轮、structuredClone 回滚、snapshots 分片 JSON；**ratelimit.json 双池迁移不得破坏「重启不得重新领桶」** [v2 补] | 已锁契约 |
| K9 | SSE heartbeat/revision 语义不变、窗口私有状态在前端；**[v2 补] 同 origin 下其成立前提 = A15 的三条实现义务**（SW 闸门/分键/accepted risk） | AC-004 |
| K10 | `wayfinder:map` 等标签解析、列表/树视图行为 | 既有用户习惯 |
| K11 | launcher 全部既有参数（`--pick` / `--candidate` / `--slot-prefix` / `--data-root` / `--import-from` / `--diagnose` / `--list` / `--open` / `--no-open`）语义不变 [v2 补全枚举]；`--diagnose` 输出可增 hub 段但参数语义不变 | 自动化与兜底 |
| K12 | P11 本机 ETag 撤销是纯契约动作：产品零行为变化；**3-contract 阶段须回写 2026-09-11 契约的撤销标注（双向可见）** [v2 补交付物] | 防执行 Agent 借机改动；防单边取代 |
| K13 | **hub 不代理、不重启非自己 spawn 的后端**（A5a）[v2 新增] | P0-2 裁决；token 通道闭合 |
| K14 | **后端回写 backend.json 时不得触碰 trustProxy 段**（api-mock §5）[v2 新增] | 防 checkAuth 静默抹 token |

## 配置差异

| 字段 | 现在 | 改后 | 迁移 |
| --- | --- | --- | --- |
| `runtime/hub.json` | 不存在 | 新增：实际端口、占用探测结果、接管状态 | 首启生成 |
| 身份目录 `discovery-cache.json` | **已存在**（v1.2.0）[v2 更正] | 加 `version` 字段 + 原子写；旧文件无版本字段按无缓存重建 | 自动，无需手工 |
| `backend.json` `trustProxy` 段 | 不存在 | **仅 hub spawn 时写入** `{proxyToken}`；hub 读盘上该段用于复用反代；后端回写不触碰该段 [v2 更正] | 旧 backend.json 无该段 = 直连模式（A5a），不补写 |
| `backends.json` registry | launcher 非原子写 | **原子写（tmp+rename）+ 进程级互斥**；hub 为常规写者，`--pick` 经同一互斥 [v2 补] | 兼容读旧；首次撕裂文件按空表重建 |
| `ratelimit.json` | 单桶 `{available, savedAt, retryAfterUntil}` | **双池 + 共享 floor** 新 schema：`{interactive:{available}, background:{available}, retryAfterUntil, savedAt}` [v2 补] | 旧 schema 读入时折算为 background 满桶、interactive 满桶；不得借此重新领桶（K8） |
| hub 在发行包的落位 | 不存在 | **不新增 cmd**：`WayfinderGraph.cmd` 默认即起 hub；包内新增 `hub/` 目录（hub.ts 及其 lib）；ux-release `independent-windows-package` required 清单同步加 `hub/` [v2 定] | — |
| 命令行 | 见 K11 | 无新增参数 | — |

**旧配置文件还能不能原样用**：能。所有新文件首启生成，旧文件兼容读。

## 风险清单（accepted risk，[v2 新增]）

- **单 origin XSS 跨身份读面**（A-1 裁决接受）：任一连接页 XSS 可经 `/c/{other}/api/*` 读全部在跑身份数据并调 hub 写端点。缓解：issue 正文渲染维持现有转义、slotTarget 服务端绑定已闭凭据洗出通道、只读产品无写扩散面。v1.2.0 的端口隔离是拓扑副作用而非安全设计，放弃它换取单地址。
- **hub 单点**：hub 崩溃影响全部连接（v1.2.0 单后端崩溃只影响一个身份）；以 A12a 的恢复路径兜底。
- **每 origin 6 连接上限**：同 hub origin 多 tab 各持一条 SSE，5-6 tab 后普通 fetch 排队（浏览器 HTTP/1.1 限制），记为已知限制。
