# DevHub 与 Ship：GitHub Issue 完整客户端及本地同步参考

核查日期：2026-11-30。方法：官方站点、GitHub REST 元数据、默认分支浅克隆后静态阅读；未安装、构建或运行应用，未读取用户凭据，未做性能或真实 GitHub 写入测试。这里只讨论产品与架构参照，没有修改 Wayfinder 实现或 fixtures。

## 结论

**Ship 的数据和阅读架构更接近“在自己界面完整管理 Issue”；DevHub 更适合参考托盘外壳、通知筛选和访问节流。两者都不能直接证明“一个 Windows 托盘服务同时服务多个账号”的成品方案。**

- DevHub 的 Issue 卡片生成 GitHub `html_url`，通知评论预览会去 Markdown 并截到 120 字符；卡片是新标签链接。它有 Issues 搜索列，但不是本次源码所能证明的完整正文、全部评论及关系编辑器。[卡片数据](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/components/cards/BaseCard.shared.ts#L874-L945)、[卡片链接](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/components/cards/CardWithLink.tsx#L177-L214)
- Ship 会从本地库加载完整 Issue、events 和 comments；自己的阅读视图把正文、事件、评论合成时间线，也有 Issue PATCH 和评论增删改接口。它是已经停服的历史实现，而不是可推荐立即采用的现成服务。[完整加载](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L1743-L1780)、[阅读时间线](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/IssueWeb/app/issue.js#L853-L918)、[停服公告](https://www.realartists.com/blog/ship-is-closed.html)

## 项目身份与维护状态（事实）

| 项目 | Canonical 仓库、固定 SHA | 核查时状态 |
|---|---|---|
| DevHub | [`devhubapp/devhub`](https://github.com/devhubapp/devhub)，`1d0d66a388245b43582b3f478846b1c470dd88a3` | API：`archived=false`，`disabled=false`；`pushed_at=2024-09-07T23:06:30Z`，默认分支该提交为更新 CONTRIBUTING。最新 release：`v0.102.0`，2020-12-08。不能把近期 `updated_at` 当作代码更新或积极维护证据。[仓库 API](https://api.github.com/repos/devhubapp/devhub)、[提交](https://github.com/devhubapp/devhub/commit/1d0d66a388245b43582b3f478846b1c470dd88a3)、[release API](https://api.github.com/repos/devhubapp/devhub/releases/latest) |
| Ship macOS 客户端 | [`realartists/shiphub-cocoa`](https://github.com/realartists/shiphub-cocoa)，`33e62ab5ff2f180183be95a649f8cdd01ffa6138` | API：`archived=true`，`pushed_at=2018-07-28T23:12:14Z`。README 明确 discontinued，作者不再开发，也不接收 PR。[API](https://api.github.com/repos/realartists/shiphub-cocoa)、[README](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/README.md) |
| Ship 服务端 | [`realartists/shiphub-server`](https://github.com/realartists/shiphub-server)，`9f1de719bac6f4910c068643cf9f4dd7f5d8e472` | API：`archived=true`，`pushed_at=2018-07-24T08:28:21Z`。[API](https://api.github.com/repos/realartists/shiphub-server) |

`realartists/ship` 在本次 REST 请求中为 404；不能据此断言历史上从未存在。官方开源公告实际指向以上 client/server，附件 Lambdas 为 [`realartists/ShipHubLambda`](https://github.com/realartists/ShipHubLambda)。2018-06-30 是官方最后运营日；2018-07-28 开源时声明无继续开发计划。[官方开源公告](https://www.realartists.com/blog/ship-is-open-source.html)、[官方停服公告](https://www.realartists.com/blog/ship-is-closed.html)

许可证：DevHub 为 **AGPL-3.0**；Ship client/server 为 **MIT**。这意味着拷贝代码应分别核对各自许可条件；“参考架构”与“直接并入代码”应分开决策。本报告不作法律合规结论。[DevHub LICENSE](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/LICENSE.md)、[Ship client LICENSE](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/LICENSE)、[Ship server LICENSE](https://github.com/realartists/shiphub-server/blob/9f1de719bac6f4910c068643cf9f4dd7f5d8e472/LICENSE)

## DevHub：可借鉴之处与能力上限

### 已核实的事实

1. **平台与界面**：官方 README 列出 Web、Android、iOS，以及 macOS/Windows/Linux Electron 桌面；提供多列筛选、通知、保存稍后处理等。README 的未来功能段仍列 Issue/PR management，而当前代码已有搜索列，因此不能仅按 README 的旧勾选状态判断全部功能。[固定 README](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/README.md)
2. **完整阅读边界**：Issue 卡片只组装标题、仓库、标签等摘要并跳 `html_url`，`subitems=undefined`；通知可能附一条 120 字符的评论预览。未发现可作为完整正文+全评论+关系编辑器证据的详情页。此结论来自被核查的阅读主路径，不是“枚举过所有代码，所以绝无隐藏能力”的断言。[Issue/notification 卡片](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/components/cards/BaseCard.shared.ts#L874-L948)、[Link 行为](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/components/common/Link.tsx#L181-L227)
3. **本地持久化**：Redux Persist 持久化 store（排除 navigation，写入 throttle=500ms）；Web storage adapter 是 localforage，native 为 AsyncStorage。这证明状态恢复与已获取数据持久化，不证明完整仓库镜像、关系数据库或离线全文检索。[store](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/store.ts#L34-L67)、[adapter](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/storage.ts)
4. **HTTP 缓存与刷新**：API 包装层以查询参数、subscriptionId、token 组成内存缓存键，Issue 搜索默认启用条件请求，保存 ETag/Last-Modified 并在 304 时返回旧数据；**notifications 缓存默认关闭**，源码注明其曾出现已读状态变化却返回 304 的情况。不能把“支持 ETag”说成所有端点统一开启缓存。[API 层](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/libs/github/index.ts#L29-L103)、[Issue 搜索缓存](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/libs/github/index.ts#L195-L269)
5. **访问节流**：调度循环每约 10 秒检查，Issue 搜索列最小刷新间隔前台 2 分钟/后台 5 分钟，其余列 1 分钟；还参考 GitHub `x-poll-interval`，上限 60 分钟，fetch 请求启动间隔 300ms。循环检查频率与实际 API 刷新频率不同。[调度](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/sagas/subscriptions.ts#L72-L176)、[请求启动节流](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/sagas/subscriptions.ts#L298-L306)、[刷新间隔](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/sagas/subscriptions.ts#L879-L906)
6. **托盘与单实例**：Electron main 调 `requestSingleInstanceLock()`，启动时建 Tray；但普通 window 的关闭拦截只对 macOS 生效，非 macOS `window-all-closed` 会 quit。因此“有 Windows 版托盘”不等于“Windows 关窗后独立服务常驻”，更不是 UI 无关的系统服务。[main](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/desktop/src/index.ts#L24-L105)、[关闭处理](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/desktop/src/window.ts#L75-L83)

### 未知与推论

auth reducer 保存一个 `user` 及其 app/oauth/personal credential 组合；Octokit 按 token 分实例不等于多账号产品模型。未核实同时登录、同时同步多个独立 GitHub 账号的能力，应记为**未证实**。可借鉴按凭据隔离缓存的思路，但新设计不宜将明文 token 作为可落盘/可记录的业务缓存键。[auth reducer](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/redux/reducers/github/auth.ts#L6-L45)、[Octokit map](https://github.com/devhubapp/devhub/blob/1d0d66a388245b43582b3f478846b1c470dd88a3/packages/components/src/libs/github/index.ts#L11-L32)

## Ship：更接近完整 Issue 客户端的历史实现

### 已核实的事实

1. **阅读、编辑和关系**：本地 `loadFullIssue` 预取 events/comments/labels；WebView 内的 React 视图渲染正文及按时间排序的评论/事件。DataStore 有 Issue PATCH、创建 Issue、发表评论、删除/编辑评论，均有本地结果写回路径。还识别 `cross-referenced` 事件。官方文档列标题、里程碑、assignees、labels 的自动保存及批量修改。[本地读取](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L1743-L1776)、[时间线](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/IssueWeb/app/issue.js#L853-L918)、[Issue PATCH](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L1808-L1848)、[评论增删改](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L2003-L2145)、[cross-reference](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/IssueWeb/app/issue.js#L510-L520)、[官方编辑文档](https://www.realartists.com/docs/2.0/composing-editing.html)
2. **真正本地库**：Core Data 使用 SQLite；路径为 `basePath/shipHost/shipIdentifier/ship.db`。写 context 是私有队列，另建按 CPU 数量的 read contexts，禁用 undo manager，并给查询预取关系。它把“读完整 Issue”变成本地数据库操作，而不是每次展开都访问 GitHub。[库路径](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L305-L314)、[数据库和读写 contexts](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L399-L446)
3. **后台增量同步**：客户端向 Ship Server `/api/sync` 建 WebSocket，hello 带本地 versions；同步消息携带 logs 和新 versions。服务端按 repository/org 等游标同步，SQL `SyncLog` 有单调 RowVersion、Delete 标志及 owner/version 索引，具备增量与删除传播的显式表示。GitHub GET 条件缓存也校验 cache.UserId 等于当前 client.UserId。[客户端协议](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/WSSyncConnection.m#L263-L373)、[服务端](https://github.com/realartists/shiphub-server/blob/9f1de719bac6f4910c068643cf9f4dd7f5d8e472/RealArtists.ShipHub.Api/Sync/SyncConnection.cs#L88-L134)、[同步日志](https://github.com/realartists/shiphub-server/blob/9f1de719bac6f4910c068643cf9f4dd7f5d8e472/RealArtists.ShipHub.Database/Tables/SyncLog.sql)、[条件请求的用户边界](https://github.com/realartists/shiphub-server/blob/9f1de719bac6f4910c068643cf9f4dd7f5d8e472/RealArtists.ShipHub.Actors/GitHub/Pipeline/GitHubHandler.cs#L86-L98)
4. **多账号是切换活动账号**：官方文档支持添加账号与切换。源码凭据按 login+shipHost 查 Keychain；切换会关闭 overview 和所有 Issue document，并提示关闭所有 Issue。不能据此声称一个客户端同时同步全部账号，或跨账号统一搜索。[账号文档](https://www.realartists.com/docs/2.0/start.html#multiple-accounts)、[Keychain](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/Auth.m#L95-L129)、[切换行为](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/AppDelegate.m#L457-L527)
5. **依赖和平台限制**：客户端是 macOS/Xcode 项目；README 的正式运行说明要求自建 Ship Server。server README 列 SQL Server 2017、VS2017、Azure Service Bus、IIS TLS endpoint、Orleans silo/API，明显不是现成的轻量 Windows 托盘服务。[client README](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/README.md)、[server README](https://github.com/realartists/shiphub-server/blob/9f1de719bac6f4910c068643cf9f4dd7f5d8e472/README.md)

### 必须保留的边界

- **不是绝对只能经 Ship Server**：源码在 `shipHost==ghHost` 时选 `GHSyncConnection`，含 120 秒轮询和按需 timeline 抓取；其中全仓拉取路径有“不流式、无进度”的作者注释。本次没有验证登录入口可达性、直连运行完整性或其与服务端方案的行为差异，不能把此遗留路径当成可用的 serverless 成品。[分支](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L257-L262)、[直连轮询](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/GHSyncConnection.m#L18-L77)、[批量抓取](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/GHSyncConnection.m#L355-L380)、[timeline](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/GHSyncConnection.m#L437-L486)
- **关系覆盖不能跨时代外推**：cross-reference/timeline 和旧 Projects 支持，不证明当前 GitHub 原生 sub-issues、issue types、blocked-by/blocking 或 Projects v2 完整管理。未做逐 API 对照，也未实测 Markdown、图片附件与超长评论的现代表现。
- **性能机制不是性能结果**：确认了本地查询、增量游标、索引和条件请求；没有冷启动时间、万级 Issue 查询延迟、内存、CPU、API 消耗或断网/重连数据，因此不能宣称“比 GitHub 快多少”或“多账号规模已验证”。

## 对 Wayfinder 的设计启示（推论，尚未决策）

1. 将完整 Issue 正文、评论、timeline、关系做成可查询的本地读模型，UI 从本地读；同步独立更新它。Ship 给出的关键参照是这条数据链，而非其 Azure/Orleans 部署体量。
2. 将账号/host 权限域纳入实体访问、同步游标、HTTP 缓存和写入任务归属。多 token SDK 实例和账号菜单不能代替这个模型；尤其要区分“切换查看账号”与“多个账号在后台同时同步”。
3. 托盘进程的生命周期应明确覆盖 Windows 关窗后常驻、单实例、网络状态及进度。DevHub 的 Tray 和单实例代码可供阅读，但其非 macOS 关窗退出行为不符合用户这项常驻目标。
4. 完整关系编辑、评论分页完成度、删除传播、写后回读、权限变化和冲突处理需要单独验收；ETag、后台轮询或缓存命中本身都不能证明数据完整。

本轮验收仅限上述第一手资料与固定 SHA 的静态核验。应用安装/运行、API 兼容性、实际多账号、离线编辑/冲突恢复、吞吐和延迟均未实测。
