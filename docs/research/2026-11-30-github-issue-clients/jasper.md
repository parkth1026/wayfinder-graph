# Jasper 对 WayfinderGraph 的适配调查

调查日期：2026-11-30（Asia/Hong_Kong）。范围：官方产品站、文档、GitHub API 与官方仓库源码。未安装、启动 Jasper，未读取用户 token、配置或私有 Issue。

## 结论

**Jasper 值得借鉴的是“搜索条件驱动的增量采集→本地 SQLite→快速筛选与未读管理”，不能直接作为“本机单服务、多账户同时同步、完整 Issue/评论/关系 API 原生阅读”的已实现样板。** 它确实可以在应用内阅读 Issue，但其正文阅读面是内嵌 GitHub 网页；其多账户是切换当前配置并切换数据库；轮询依赖 Electron Renderer 生命周期。下面将这些事实与推论分开列出。

| 用户目标 | 核查结果 | 对 WayfinderGraph 的意义 |
|---|---|---|
| Issue 正文、完整评论、关系均在本系统阅读 | **部分符合表面体验，核心实现不同**：应用内 BrowserView 加载 GitHub `html_url`；API 采集支持本地列表与状态，不是完整原生详情阅读器。[S2][S3] | 不能把“没有弹外部浏览器”当作“已具备本系统完整阅读数据模型”。 |
| 同一托盘常驻服务支持多个账户 | **不符合已查实现**：多个配置、每账户独立 DB、只有一个 active index；切换前停止现有轮询，再连接新 DB 并重启。[S5][S6] | 可参考账户隔离，不能复用为所有账户持续并行服务的证明。 |
| 低请求开销、缓存、持续服务 | **部分符合**：SQLite、普通索引、更新时间增量窗口、单队列、REST+GraphQL 限流等待；未发现显式 ETag 协议缓存；无已验证性能数据。[S7–S12] | 同步与查询分离有价值；需另建账户级预算、完整性、后台生命周期与详情缓存。 |
| Windows 本机直接部署 | **当前发布证据不足**：FAQ 声称 Mac/Windows/Linux，但 2025-09-03 最新 GitHub Release 仅提供 mac_arm64 ZIP，官网当前主下载也是 Apple Silicon。[S13][S14] | 不能把历史跨平台声明等同当前 Windows 发行物可用。 |

## 证据固定点与维护状态

源码固定在 `a7cbefefaa79dd764099217a3946b8210423b0ed`，本次 shallow clone 的 HEAD 与 `GET /repos/jasperapp/jasper/commits/master` 一致。所有源码链接使用该 SHA，避免浮动 master。GitHub API 本次返回：默认分支 `master`；最新分支提交时间 `2025-09-02T00:39:38Z`，消息 `fix:`；仓库 `archived=false`、`disabled=false`，`pushed_at=2025-09-03T08:09:45Z`、`updated_at=2026-11-28T14:46:27Z`。[S1]

最新 Release API 返回 `v2.0.0`，`published_at=2025-09-03T08:09:45Z`，正文为空，实际下载资产为 `jasper_v2.0.0_mac_arm64.zip`（128,517,400 bytes）。源码 `package.json` 的 version 仍是 `1.1.3`，因此版本号不能仅看 package 字段；其 Electron 开发依赖已更新至 `^37.4.0`，同时 React 仍为 `16.13.1`、sqlite3 `5.0.5`。[S13][S15]

**判断（推论）**：不能称为“已归档死项目”；但截至本次查询，默认分支最近代码约 15 个月未更新，不能把仓库 `updated_at` 当作代码维护活跃的证据。更不能由最后一次发布推断当前 GitHub 页面 DOM、API、Windows 构建仍全部兼容。未进行运行兼容性验收。

许可证为 MIT；复用源码需保留其版权和许可声明，许可证没有提供适用性担保。[S16]

## 核查一：到底如何阅读正文与评论

### 已确认事实

1. 官方架构明确把两条链路分开：Stream 调 GitHub API、Repository 操作 SQLite；BrowserView 用于显示外部网页，主要是 Issue 网页。[S2]
2. 用户选择 Issue 时，`BrowserLoadFragment.loadIssue()` 直接调用 `loadUrl(issue.html_url)`。选择内置浏览器后，首次加载先走 `https://<webHost>/login?return_to=...`，然后通过 IPC 调 BrowserView；选择外部浏览器才调用 `ShellUtil.openExternal()`。[S3]
3. Main 进程创建的是 Electron `BrowserView`，随后对其 `webContents.loadURL(url)`。源码没有在这条阅读链路里把本地正文/评论 JSON 渲染为原生 React 详情页。[S4]
4. 未读评论高亮、正文差异显示等，通过 `dom-ready` 后 `executeJavaScript()` 注入 GitHub 页面实现。客户端读取本地上次已读正文与时间，以此修改已加载网页。[S17]

**因此：** Jasper 能提供“还留在桌面应用窗口里”的阅读体验；但网页内容、网页认证、加载速度与页面结构仍来自 GitHub。官方 FAQ 也承认内置浏览器的 Issue 显示会受 GitHub TTFB 影响。[S14]

### API 数据不是零，但不能据此推导完整离线阅读

本地 `issues` 表确实包含 `body`、`read_body`、`prev_read_body` 和原始对象 `value`；正文用于筛选与已读差异管理，并非只缓存标题。[S7][S8] GraphQL 查询也确实取 `bodyHTML`，IssueComment 的 `bodyHTML` 等，不能简单说“Jasper 完全不取评论”。[S18]

但已查查询是 `timelineItems(last: 100)`，PR 的 `reviews(first: 100)`、`reviewThreads(last: 100)`、线程 `comments(last: 100)`；这些查询段没有 `pageInfo` 或游标翻页。V4 合入 V3 的函数提取参与人、提及、最后时间线、项目字段、review 等摘要，没有将完整时间线/评论集写入独立评论数据模型。DB 初始化中也没有评论表。[S18][S19][S7]

**推论：** 这套 API 链路服务于未读、筛选和元数据补全，不能作为“所有评论已完整采集并可离线重放”的证据。正文被缓存也不代表图片、附件、评论编辑历史等资源已一并持久化；本次未发现此类完整离线契约。

### Issue 关系

现有时间线包含 `CrossReferencedEvent`、`ConnectedEvent` 等类型，但查询只取类型、时间和 actor，并未取关联 source/target 的完整 Issue 节点；在当前 `src` 检索 `subIssues`、`blockedBy` 未发现实现。已查 DB 以 issues、streams、streams_issues、订阅和历史表为主，没有一张明确的 Issue→Issue 关系表。[S18][S7]

**结论边界：** Jasper 内嵌 GitHub 网页可以展示 GitHub 自身提供的关系信息；未找到 Jasper 自有父子 Issue、阻塞/被阻塞、跨引用关系图的已实现持久化与原生导航证据。WayfinderGraph 的关系模型仍需自行建立；“全文含 `#123`”和“typed relationship”不能混为一谈。

## 核查二：多账户是否在同一后台持续工作

`UserPrefRepo` 持有配置数组 `prefs` 和单值 `index`；`getPref()` 仅返回当前 index，新增账户时为它创建独立 `main-<timestamp>.db`。官方架构也明确写出一账户一 DB，并解释这是后补多账户的历史结果；作者表示若重做会考虑每表增加用户 ID。[S5][S2]

切换流程的直接证据更关键：`handleSwitchPref()` 先 `StreamPolling.stop()`、`ForceUpdateIssuePolling.stop()`、`GitHubNotificationPolling.stop()`，然后 `switchPref(prefIndex)`，调用新账户的 `getDBPath()`、`DBSetup.exec()`，最后重新启动轮询。SQLiteService 本身是单例、只有一个 `sqlite` 连接，`init()` 先关闭旧连接。[S6][S20]

**已确认事实：** 当前主窗口服务一个活动账户上下文；切换账户会切换采集与数据库。遍历所有配置的 `getUsers()` 只是取账户展示信息，并不能证明所有账户同步。[S5]

**推论：** 这不是用户需要的“一个后台服务维护 A/B/C 账户，每个账户都有独立任务、游标、限流，前端可随时切换读取”。未在当前实现找到账户维度调度器、所有账户同时活跃的 DB 连接池或本地 HTTP 服务接口。创建额外 Issue 窗口主要是显示网页，不是独立的账户 worker。[S4][S6][S20]

**未知/未运行：** 未实测两个同 GitHub host 账户切换时 BrowserView cookie 身份与 API token 的一致性。BrowserView 创建处未设账户专属 `partition`；这提示 API 身份与网页身份需单独验证，不能直接认定已实现串号隔离。[S4]

## 核查三：托盘、常驻与服务生命周期

源码启动流程创建主窗口、BrowserView、SQLite/其他 IPC，并加载 Renderer；轮询组件在 Renderer 中。MainWindow 调 `powerSaveBlocker.start('prevent-app-suspension')`，支持应用存续时避免被系统暂停；Linux/Windows suspend/resume 事件转发到 Renderer。[S21][S22]

但在当前 `src` 对 `Tray`、`setLoginItemSettings`、监听本地 HTTP 服务等检索未找到实现。`MainWindowEvent` 的 `window-all-closed` 回调是 `app.quit()`。[S23]

**结论：** 存在桌面应用轮询与系统电源处理，不能称为“托盘后台服务已满足”。最后窗口关闭时退出的显式代码与“关闭前端后后端仍常驻”的需求不同；即使隐藏的辅助窗口影响具体操作系统表现，也不能据此推导存在托盘或独立守护进程。未安装运行、未做最小化/关闭窗口/注销/重启后的持续同步实测。

## 核查四：缓存、索引、增量与限流细节

### 可直接借鉴的事实

- **本地存储边界清楚。** Main 用 sqlite3 原生模块；Renderer 通过 IPC 调访问，Repository 封装 SQL。Issue 表保存正文和结构化摘要，Stream 保存查询及采集状态；UI 读取本地数据。[S2][S7][S20]
- **增量窗口。** Stream 将 `updated:>=<searchedAt>` 附加到查询；搜索每页 100、常量最大 1000；先比对已有 Issue 和 `updated_at`，只对新关联或较新的 Issue 补取 GraphQL 信息。REST 搜索再按 node_id 取 GraphQL 补充。[S9]
- **全局单队列。** 一个 `StreamPolling` 单例串行轮转队列，新增/首次搜索有优先级；默认 interval 为 10 秒。Stream 越多，每个 Stream 越慢，不能误解为每个 Stream 都以 10 秒轮询。[S10][S11]
- **普通 SQLite 索引。** 为 title、状态、更新时间、repo、html_url、参与人、项目字段等建单列与复合索引。关键词搜索使用多个 `LIKE "%keyword%"` 条件，已查实现不是 FTS 倒排索引。[S12][S24]
- **容量限制。** 默认 `database.max=10000`，每次批量写入会尝试删除按更新时间排列的超额 Issue（每次删除子查询 limit 1000）。它是有限缓存，不是全部仓库永久历史归档承诺。[S11][S25]

### ETag 与限流：不能照抄文档承诺

REST Client 读取 `x-ratelimit-limit/remaining/reset`，当 remaining 为 0 时等待到 reset；GraphQL 每次附加 `rateLimit {limit cost remaining resetAt}`，remaining 耗尽也等待。[S26][S27]

**重要源码差异：** 文档称达到限流会自动延长轮询间隔；`StreamPolling` 的确有 `fulfillRateLimit` 为真则 interval++ 的分支。但当前 REST Client 将 `let fulfillRateLimit = false` 初始化后未赋 true，最终仍把它返回。因此在本次固定 SHA 中，已查这条信号链不能触发自动增长分支；应将它视为静态发现的实现缺口，未运行复现。[S26][S10]

已查 REST request 只设置 Authorization，直接 `fetch()` 并只接受 HTTP 200；没有显式保存/发送 `ETag`、`If-None-Match`、`If-Modified-Since` 或处理 304。`rg` 检索这些名称未找到。**这意味着没有证明应用层 conditional-request 缓存；不等于 Electron/Chromium 网络栈没有任何隐式 HTTP cache。** 后者未运行观察。[S26]

单 Stream 的 `exec()` 可以进一步发 GraphQL 请求，另有通知和强制更新轮询。因此“单队列 10 秒”只限制 Stream 调度节奏，不能据此声称所有 GitHub 请求总数严格恒定或永不触发 secondary rate limit；当前已查 Client 也没有通用 Retry-After/指数退避实现。[S9][S26][S27]

### 性能证据限度

本次没有启动程序、构造大库或测量查询计划、冷启动、内存、CPU、网络请求数与 API 预算。因此“有索引”“有 SQLite”“有增量”均为机制事实，不是 WayfinderGraph 所需规模下的性能验收。`LIKE "%...%"` 和多个普通索引是否满足目标搜索延迟，应在目标数据规模实测。[S12][S24]

## 对 WayfinderGraph 的取用建议（设计推论）

以下建议于 2026-11-30 对抗审查后收窄；初轮把自有详情、关窗持续同步和重新设计已有能力推得过远。取舍见[对抗审查综述](adversarial-review.md)，不改变上述 Jasper 源码事实。

1. **复用同步思想：** 搜索集合、增量游标与本地列表查询可参考。若要求详情从受控本地内容读取，应完善现有 reader；若接受在线 GitHub 页面作为正式详情，则保留内嵌网页路线。用户尚未决定渲染所有权，不能提前排除远程网页。
2. **核对已有账号所有权：** Wayfinder 已有 Hub registry 与按身份 backend；先检验切换查看不影响其他账号、权限和数据作用域是否满足目标，再决定哪些边界需要改动，不照搬 Jasper 单 active index，也不默认重建账号系统。
3. **明确完整阅读契约：** 正文、评论、事件、关系与图片等哪些必须可读，以及分页/失败如何表达，需结合用户指定内容范围决定；写回、离线镜像和全量预取另行决定。不能把有限采集结果冒充完整。
4. **区分可用与刷新：** 现有服务可独立于浏览器存活。托盘主要补入口/状态/退出；关窗后是否继续同步、哪些项目继续及预算是多少，仍需确认，不能直接要求全部持续轮询。
5. **先定位缓存缺口：** 本仓已有 ETag、持久快照、双配额池与退避；优先检查首开正文等待评论/关系等真实读取路径。数据库、分页断点和新调度机制由具体缺口和测量触发，不宣称必须从零新建。

这些是从已确认差距推导的设计建议，不代表已经在 WayfinderGraph 实施，也不是 Jasper 提供的功能保证。

## 一手来源索引

以下链接均为官方来源。源码链接固定 SHA；API 与官网是本次日期的快照，后续可能变化。

- [S1 仓库 API](https://api.github.com/repos/jasperapp/jasper)；[master 提交 API](https://api.github.com/repos/jasperapp/jasper/commits/master)。本次通过 `gh api` 查询。
- [S2 ARCHITECTURE.md L11–26、L48–70、L94–125](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/ARCHITECTURE.md#L11-L125)。
- [S3 BrowserLoadFragment.tsx L162–190](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Fragment/Browser/BrowserLoadFragment.tsx#L162-L190)。
- [S4 BrowserViewService.ts L68–105、L196–211](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Main/Service/BrowserViewService.ts#L68-L211)。
- [S5 UserPrefRepo.ts L20–146](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/UserPrefRepo.ts#L20-L146)。
- [S6 MainWindowFragment.tsx L206–239](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Fragment/MainWindowFragment.tsx#L206-L239)。
- [S7 DBSetup.ts L12–76](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/Setup/DBSetup.ts#L12-L76)。
- [S8 IssueRepo.ts L200–208](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/IssueRepo.ts#L200-L208)。
- [S9 StreamClient.ts L13–14、L63–113、L140–238](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/Polling/StreamClient/StreamClient.ts#L13-L238)。
- [S10 StreamPolling.ts L105–164](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/Polling/StreamPolling.ts#L105-L164)。
- [S11 UserPrefRepo.ts L247–278](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/UserPrefRepo.ts#L247-L278)。
- [S12 DBSetup.ts L237–269](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/Setup/DBSetup.ts#L237-L269)。
- [S13 latest Release API](https://api.github.com/repos/jasperapp/jasper/releases/latest)；[v2.0.0 Release](https://github.com/jasperapp/jasper/releases/tag/v2.0.0)。
- [S14 官方 FAQ：平台、内置浏览器速度、Polling](https://docs.jasperapp.io/faq)；[官方首页当前下载与能力介绍](https://jasperapp.io/)。
- [S15 package.json](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/package.json#L1-L64)。
- [S16 LICENSE L1–21](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/LICENSE#L1-L21)。
- [S17 BrowserCodeExecFragment.tsx L48–69、L106–120](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Fragment/Browser/BrowserCodeExecFragment.tsx#L48-L120)。
- [S18 GitHubV4IssueClient.ts L448–681：query 与事件字段](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Library/GitHub/V4/GitHubV4IssueClient.ts#L448-L681)。
- [S19 GitHubV4IssueClient.ts L14–44：V4→V3 映射](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Library/GitHub/V4/GitHubV4IssueClient.ts#L14-L44)。
- [S20 SQLiteService.ts L4–20、L49–65](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Main/Service/SQLiteService.ts#L4-L65)。
- [S21 index.ts L16–44](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/index.ts#L16-L44)；[MainWindow.ts L8–16](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Main/Window/MainWindow/MainWindow.ts#L8-L16)。
- [S22 MainWindowService.ts L12–23](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Main/Service/MainWindowService.ts#L12-L23)。
- [S23 MainWindowEvent.ts L5–15](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Main/Window/MainWindow/MainWindowEvent.ts#L5-L15)。
- [S24 FilterSQLRepo.ts L70–88](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/FilterSQLRepo.ts#L70-L88)。
- [S25 IssueRepo.ts L299–307](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Repository/IssueRepo.ts#L299-L307)。
- [S26 GitHubClient.ts L18–71](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Library/GitHub/GitHubClient.ts#L18-L71)。
- [S27 GitHubV4Client.ts L25–96](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Library/GitHub/V4/GitHubV4Client.ts#L25-L96)。

## 验证记录

已做：读取本仓 AGENTS.md；读取 research、gh 技能；只读获取官方站/文档；`gh api` 核对仓库、默认分支提交和最新 Release；临时 shallow clone 固定 HEAD；对 BrowserView、账户切换、SQLite、查询 schema、轮询与限流做源码追踪；只新增本报告。

未做：npm install/build、运行 Jasper、登录 GitHub、真实多账户切换、评论/关系完整性功能验收、性能测试、Windows 发行物构建、托盘或断网/休眠恢复实测。源码负面检索仅约束本次固定 SHA 和检索范围，不是对未来版本的断言。
