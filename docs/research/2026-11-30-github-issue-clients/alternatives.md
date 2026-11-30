# GitHub Issue 客户端替代项目筛选与源码调查

调查日：2026-11-30。用途：为 Wayfinder Graph 的站内 Issue 阅读、桌面常驻、单个本机服务承载多个 GitHub 账号、缓存和访问效率寻找可核对的开源参考。此文件是分项调查，未重复调查 Gitify、Jasper、DevHub、Ship，也不声称穷尽市场。

## 结论

在新增候选里，**Orbit 最适合参考桌面壳、托盘与内置 Issue 阅读；Nested GitHub Issue Viewer 最适合参考树—正文—关系三栏和简单本地缓存；JitHub 最适合参考按账号分区的持久缓存、渐进分页与缓存状态表达**。三者都不能凭本次证据认定为完整覆盖 Wayfinder Graph 目标的现成替代品。

- Orbit 的限制是实质性的：仅一个当前会话；新账号替换旧凭据；只允许当前用户自己拥有的个人仓库；评论最多 1000 条；子 Issue 仅请求一页且失败时变成空数组。
- issue-viewer 是只读跨平台客户端，但评论最多 500 条；缓存主键没有账号维度；父关系只获取编号，没有跨仓库身份。
- JitHub 的缓存实现比前两者更值得拆开阅读，但 Windows 专用；本次没有验证它同时服务多个账号或托盘常驻。其“全部评论”方法同样有 5000 条上限，并有 ApiLimited 状态。

这里的“事实”指固定版本源码或一手项目文档可直接支持的内容；“推断”指据此形成的适用性判断；“未知”指未调查或未实测。没有安装、启动这些应用，没有验证真实账号、离线体验或性能数字。

## 筛选范围与结果

检索使用 GitHub repository search（例如 `github issue client`、`github issue manager`、BugHub、ZRepoManager）及网页搜索定位官方仓库；再通过 GitHub API 读取仓库元数据、默认分支最近 commit、README 和选定源码。更新时间不等于代码活跃度，下表使用实际 commit 时间（UTC）；API `pushed_at` 只作发现线索。

| 候选 | 一手证据与授权 | 实际最近默认分支 commit | 本轮处理 |
| --- | --- | --- | --- |
| [Orbit](https://github.com/chetjones003/orbit) | [README](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/README.md)、[GPL-3.0](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/LICENSE)；Tauri 2/Rust，Windows/macOS/Linux | [2a2a084，2026-11-22](https://github.com/chetjones003/orbit/commit/2a2a08444f82ed261249347baf8d121de3cc20d8)（发布准备，不能单凭此认定核心代码质量） | 深查：内置阅读、托盘、账号和 ETag |
| [Nested GitHub Issue Viewer](https://github.com/sin5ddd/issue-viewer) | [README](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/README.md)、[MIT](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/LICENSE)；Rust；Windows/macOS/Linux | [3d61bc8，2026-10-17](https://github.com/sin5ddd/issue-viewer/commit/3d61bc85f221971def75215673adff4c1b256d9d)（版本升级） | 深查：原生子 Issue、评论与 SQLite |
| [JitHub](https://github.com/JitHubApp/JitHubV2) | [README](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/README.md)、[MIT](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/LICENSE)；WinUI/.NET，Windows | [27a4e57，2026-11-27](https://github.com/JitHubApp/JitHubV2/commit/27a4e57cc4f879605a80449509b12f5138c7c0f9)（长 Markdown 滚动修复，是真实代码变更） | 定向源码调查：账号分区缓存与分页 |
| [FluentHub](https://github.com/0x5bfa/FluentHub) | [README](https://github.com/0x5bfa/FluentHub/blob/eb08f0dbcbb43880ab34038b0cb6742f0c0deca5/README.md)、[MIT](https://github.com/0x5bfa/FluentHub/blob/eb08f0dbcbb43880ab34038b0cb6742f0c0deca5/LICENSE)；WinUI，Windows | [eb08f0d，2026-09-19](https://github.com/0x5bfa/FluentHub/commit/eb08f0dbcbb43880ab34038b0cb6742f0c0deca5)（StateLabel 实现） | 保留：真正 GitHub 客户端；有 IssueView、Timeline、FileCacheService、AccountService，但未逐项审阅其运行路径，不据文件名认定功能完成 |
| [Gitdeck](https://github.com/debba/gitdeck) | [README](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/README.md)、[MIT](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/LICENSE)；本地 Node 服务与 React SPA，声明多账号 | [f77bde3，2026-11-14](https://github.com/debba/gitdeck/commit/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552)（发布 merge） | 排除为完整 reader 的正例：本轮查到的 IssueList 是外链列表；保留本机服务/账号架构参考 |
| [Verdandi](https://github.com/chris-metz/verdandi) | [README](https://github.com/chris-metz/verdandi/blob/2804312c80ca69f6469af338d36aff3e4735bfba/README.md) 明确跨仓子 Issue 与 blocking 关系、Electron、通过 gh 读取 | [2804312，2026-11-08](https://github.com/chris-metz/verdandi/commit/2804312c80ca69f6469af338d36aff3e4735bfba)（启动工具修复） | 功能很贴近；但 [API license=null](https://api.github.com/repos/chris-metz/verdandi)，根目录无 LICENSE，本轮不将其算作已核验许可的开源复用候选。公开源码不自动赋予复用许可 |
| [ForgeDesk](https://github.com/mindwork64/forgedesk) | [README](https://github.com/mindwork64/forgedesk/blob/e380c58098878080b7d746f3cad7889effdc2fb6/README.md) 混合产品规格与阶段实现声明；[API license=null](https://api.github.com/repos/mindwork64/forgedesk) | [e380c58，2026-11-18](https://github.com/mindwork64/forgedesk/commit/e380c58098878080b7d746f3cad7889effdc2fb6)（共享 REST dispatcher） | 不继续深查：许可未核验；规格不能当已完成能力证据 |
| [BugHub](https://github.com/dhennessy/BugHub) | [README](https://github.com/dhennessy/BugHub/blob/b35b993cb1d2954e53dc69d41b0fdf93896c4c70/README.md) 是 Mac GitHub Issue 客户端；[MIT](https://github.com/dhennessy/BugHub/blob/b35b993cb1d2954e53dc69d41b0fdf93896c4c70/LICENSE) | [b35b993，2015-12-14](https://github.com/dhennessy/BugHub/commit/b35b993cb1d2954e53dc69d41b0fdf93896c4c70)（网站拼写修正；API pushed_at 为 2017，不能称 2017 代码更新） | 历史参考；Mac 专用且最近默认分支提交久远，不作为当前 Windows/跨平台主候选 |
| [CodeHub](https://github.com/CodeHubApp/CodeHub) | [官方仓库](https://github.com/CodeHubApp/CodeHub)为 Xamarin iOS，仓库已 archived；[API license=null](https://api.github.com/repos/CodeHubApp/CodeHub) | 本轮未核对实际 commit 日期 | 不继续：移动端、已归档、许可未核验；星数不能补足这些差距 |
| [SamyPesse/issues](https://github.com/SamyPesse/issues) | 仓库自称 Desktop & Browser GitHub Issues manager；[API](https://api.github.com/repos/SamyPesse/issues) license=null、pushed_at=2014-09-12 | 本轮未核对实际 commit 日期 | 不继续：老技术栈与许可缺证；不把 pushed_at 写成代码提交日 |
| [ZRepoManager](https://github.com/TheHolyOneZ/RepositoryManager) | [README](https://github.com/TheHolyOneZ/RepositoryManager/blob/7368abdeae0dbb313506e5f32bb8b6f2f6baee20/README.md) 声明 GPL-3.0、多账号、正文评论线程，也明确已由 ZIT-Suite 取代，不再积极开发 | [7368abd，2026-11-07](https://github.com/TheHolyOneZ/RepositoryManager/commit/7368abdeae0dbb313506e5f32bb8b6f2f6baee20) 只改 FUNDING | 本轮收敛，不追查其后继；不能把 11 月赞助配置改动说成核心持续活跃 |

## Orbit：最接近桌面常驻阅读，但账号与仓库边界较窄

固定调查版本：`2a2a08444f82ed261249347baf8d121de3cc20d8`。

### 已证实的实现

1. **真正内置正文、评论和基础关系，不是只弹通知。** Rust `get_issue_detail` 请求 Issue 的 HTML 表示、评论、子 Issue 和父 Issue，返回 body/body_html/comments 等；React 页面直接渲染 Description、CommentThread、Parent、Sub-issues、关联 PR/commit 区块。来源：[issues.rs L147–178](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/issues.rs#L147-L178)、[IssueDetail.tsx L410–519](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src/renderer/src/issues/IssueDetail.tsx#L410-L519)。
2. **托盘与关闭后常驻有真实代码路径。** TrayIconBuilder 创建菜单与点击唤醒；窗口 CloseRequested 时，在托盘可用且用户启用此设置的条件下 prevent_close、hide。不是仅引用托盘依赖。来源：[tray.rs L32–83](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/tray.rs#L32-L83)、[window.rs L58–85](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/window.rs#L58-L85)。
3. **有账号会话隔离的 ETag 内存缓存。** key 是 scope + Accept + URL；命中后发送 If-None-Match，304 复用已存 body。来源：[client.rs L87–147](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/client.rs#L87-L147)。这里证明条件请求与避免重复 body 传输，不证明本机启动后的持久缓存，也没有测出速度或 API 配额收益。
4. **有后台刷新与限流调度。** 刷新器声明分钟级自动刷新；遇到 RateLimited 时从 reset/retry 信息计算下次时间，并防止零间隔重试。来源：[refresh.rs L1–8](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/refresh.rs#L1-L8)、[L260–267](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/refresh.rs#L260-L267)。

### 不能被“看起来具备”掩盖的差距

- **没有同时保留多个可用账号的证据，当前源码反而是一个会话。** `Inner.session` 为 `Option<Session>`；登录其他账号会设置这个单一 session，并清除原持久凭据。scope 的账号隔离解决缓存串用，不能当成“一服务多个账号”。来源：[auth.rs L57–89](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/auth.rs#L57-L89)、[L331–363](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/auth.rs#L331-L363)。
- **Issue 阅读受限于个人自有仓库。** `get_issue_detail` 先调用 `personal_repo`；后者比较 owner 和当前登录名，其他 owner 明确报错。因此组织仓库、其他作者仓库不能凭 token 有权限就打开。来源：[issues.rs L147–150](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/issues.rs#L147-L150)、[mod.rs L62–71](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/mod.rs#L62-L71)。
- **评论不是无限完整。** 每页 100、最多 10 页，达到上限返回 partial。来源：[util.rs L6–9](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/util.rs#L6-L9)、[issues.rs L25–53](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/issues.rs#L25-L53)。
- **子 Issue 不完整风险。** 只请求 `/sub_issues?per_page=100`，没有翻页；任何读取失败返回空数组。页面打开父/子 Issue 时把当前 repoFullName 与目标编号拼在一起，未见跨仓库目标身份的处理。来源：[issues.rs L11–22](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/issues.rs#L11-L22)、[IssueDetail.tsx L410–456](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src/renderer/src/issues/IssueDetail.tsx#L410-L456)。推断：不能照搬为跨仓关系模型。
- **关联 PR/commit 是 timeline 的选取视图。** 这不等于完整活动时间线，也没有证明 blocked-by/blocking 关系覆盖。来源：[links.rs L1–23](https://github.com/chetjones003/orbit/blob/2a2a08444f82ed261249347baf8d121de3cc20d8/src-tauri/src/github/links.rs#L1-L23)。

**适用推断：** 可参考 Tauri 生命周期、close-to-tray、内嵌正文评论、条件请求；不宜将整个账号与仓库访问模型直接作为 Wayfinder 后端蓝本。桌面 Rust backend 不等于独立、可供多个账号并发访问的本机 HTTP 服务。GPL-3.0 项目适合作为行为与架构研究对象；若计划搬用源码，应单独判断发行方式及许可义务，本报告未做该法律判断。

## Nested GitHub Issue Viewer：关系阅读与本地 SQLite 的小而完整示例

固定调查版本：`3d61bc85f221971def75215673adff4c1b256d9d`。

### 已证实的实现

- **界面目标明确且较贴近 Wayfinder。** 官方 README 是 Issue tree、GFM body、related parent/child 三栏；评论在正文下面用卡片展示；只读，不创建、修改、关闭 Issue。Windows/macOS/Linux 均有发布目标。来源：[README](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/README.md)。这些是项目方说明，未经本轮 UI 实测。
- **正文与关系直接从 GitHub GraphQL 获取。** Issue nodes 含 body、state、updatedAt、parent.number；查询为每页 100，带 cursor、OPEN/CLOSED 和 since。来源：[github.rs L418–426](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/github.rs#L418-L426)、[L455–470](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/github.rs#L455-L470)。
- **持久缓存和增量同步有实现。** SQLite 保存 Issue、评论、comment_sync 等；同步从缓存 max_updated_at 形成 since，并按 cursor 翻页；rate_remaining <100 时提前停止，停止时 upsert，避免用不完整快照替换全部缓存。来源：[db.rs L54–114](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/db.rs#L54-L114)、[sync.rs L8–59](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/sync.rs#L8-L59)。
- **评论先读本地再按 Issue 更新时间决定重取。** ensure_comments 先把缓存呈现到内存；缓存 issue_updated_at 与当前 Issue 相同就结束；没有 token 时保留已缓存内容。来源：[app.rs L352–400](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/app.rs#L352-L400)。

### 差距与未知

- **最多 500 条评论。** 100 条/页，最多 5 页，到达仍有后续时 truncated=true；UI 有 comments_truncated 文本。来源：[github.rs L500–501](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/github.rs#L500-L501)、[L609–660](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/github.rs#L609-L660)、[app.rs L1048–1053](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/app.rs#L1048-L1053)。这不是 Wayfinder 完整阅读的充分实现。
- **账号隔离不足以套用多账号后端。** issues/comments/sync 主键仅 owner/repo/number，无 host 或 authenticated account 维度；sign out 清 token 与当前选择，所读路径只 clear_last_repo，未删除 Issue 缓存。来源：[db.rs L57–104](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/db.rs#L57-L104)、[app.rs L1206–1220](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/app.rs#L1206-L1220)。推断：如果改成多账号，必须重新设计数据分区和退出后的可见性，不能复用现有 key 后直接加账号切换。
- **父关系只有编号。** `parent { number }` 不带父仓库，表中也只有 parent_number。能处理原生父子关系的部分场景，但不足以证明跨仓子 Issue 或 blocking 图正确。来源：[github.rs L418–426](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/github.rs#L418-L426)、[db.rs L57–65](https://github.com/sin5ddd/issue-viewer/blob/3d61bc85f221971def75215673adff4c1b256d9d/src/db.rs#L57-L65)。
- 本轮没有找到并验证托盘常驻、独立本机服务、多账号同时登录、关系事件完整时间线；均记为未知，不以“源码里没看见”作完整否定。

**适用推断：** 值得用作站内关系阅读的交互参考和小型缓存实现样本；比起迁移整套系统，更适合借鉴先缓存后刷新、完整性标记，以及将 GraphQL cursor 状态与本地视图分离。

## JitHub：更值得参考的缓存与分页工程

固定调查版本：`27a4e57cc4f879605a80449509b12f5138c7c0f9`。MIT、Windows WinUI 原生客户端；官方 README 说明内置 Issue/PR 队列、Markdown、回复、缓存离线数据。来源：[README](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/README.md)。

本节只审阅与 Wayfinder 后端直接相关的部分，不把 README 的全产品能力当作实测。

| 已核对机制 | 源码证据 | 对 Wayfinder 的意义（推断） |
| --- | --- | --- |
| 稳定账号分区是查询缓存前置条件；拒绝空、current、anonymous 等不稳定标识 | [GitHubAccountPartition.cs L6–26](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubAccountPartition.cs#L6-L26) | 多账号缓存要先有稳定身份，不能用“当前账号”作为持久 key |
| SQLite 查询同时按 cache_key 与 user_id 取值，保存 ETag、last_modified、fetched/stale 时间 | [SqliteGitHubCacheStore.cs L65–72](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/Caching/SqliteGitHubCacheStore.cs#L65-L72) | 账号分区是存储查询条件，不只是 UI 切换后清数组 |
| Fresh 直接返回；CacheFirst 可读旧值；其他旧值返回同时后台刷新，并显式 IsRefreshInProgress | [GitHubQueryService.cs L147–179](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubQueryService.cs#L147-L179) | 区分本地可读性、数据新鲜度和刷新活动 |
| 请求去重 key 包括 userId、method、path、Accept、类型；刷新把 ETag/LastModified 带到请求层 | [GitHubQueryService.cs L182–221](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubQueryService.cs#L182-L221) | 表示格式与账号身份都参与缓存/去重，避免 HTML/JSON 或账号结果互混 |
| 不同资源 TTL 与软容量上限：mutable 默认5分钟、search15分钟、immutable SHA30天等 | [GitHubCachePolicy.cs L17–50](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/Caching/GitHubCachePolicy.cs#L17-L50) | 可变内容与不可变版本内容分策略；具体数值应由 Wayfinder 工作负载验证 |
| 评论首页优先 Visible，其余 BackgroundRefresh；同时提供渐进读取 API | [GitHubIssueQueryService.cs L255–304](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/Issues/GitHubIssueQueryService.cs#L255-L304) | 先把可阅读首屏交给用户，后续分页继续加载 |
| 分页有 Loading/Partial/Complete/ApiLimited 状态；100/页、最多5000条，满额不会称Complete | [常量 L21–24](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/Issues/GitHubIssueQueryService.cs#L21-L24)、[分页 L672–803](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/Issues/GitHubIssueQueryService.cs#L672-L803) | 即使设置保护上限，也应在产品中呈现未完整状态；不能把方法名 GetAll 当完整性证据 |

**未知：** 多个账号是否可在同一进程同时保持活动；独立本机服务接口；托盘；原生 sub-issue 与 blocked-by/blocking 覆盖；实测缓存启动速度与 API 预算。账号分区与多账号同时承载是两个命题，本次仅证明前者。

## Gitdeck 的反例价值

Gitdeck 官方架构确实很接近“本机服务 + 浏览器 UI”：Node 服务代理 GitHub REST/GraphQL、磁盘缓存、令牌留在本机；生产模式一个 Node 进程同时服务 SPA 和 API，并声明多个账号。来源：[README Architecture](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/README.md#architecture)。

但固定版本的 IssueList 每行就是 `<a href={issue.url} target="_blank">`。因此，**跨仓聚合看板、多账号、本机缓存，不能自动满足站内完整阅读**。来源：[IssueList.tsx L8–29](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/components/views/IssueList.tsx#L8-L29)。本次不把它作为完整 Issue reader 的正例，也不声称已审计它所有可能的 UI 入口。

## 可直接带回 Wayfinder 的设计约束

以下均为本调查的工程推断，不是已确认的用户需求或已实施方案。

1. **完整阅读应有可核对的状态。** 正文、评论、关系分别记录已加载范围、后续 cursor、错误和 fresh/stale；达到保护上限应显示 Partial/ApiLimited 与继续读取入口。只显示截断告警仍不等于已满足“完整”。
2. **账号模型先于缓存。** 至少区分 host、稳定 account、repository、issue id；token 更新不应改变实体身份；不同账号对同仓库的权限与返回表示不可随意混用。Orbit 的 session scope 与 JitHub 的 user_id 是两种机制，前者不能替代多账号 credential registry。
3. **读取失败不等于关系为空。** Orbit 子 Issue 的错误转空会混淆“没有关系”和“没读到关系”；Wayfinder 需要独立的关系加载状态。
4. **托盘壳与本机服务生命周期分开设计。** Orbit 证明 close-to-tray 的桌面代码可实现；Gitdeck 证明本机 HTTP 服务与 SPA 可同端口运行；本次没有新增候选同时证明这两者加多账号完整阅读全部成立。
5. **关系必须保留目标仓库身份。** 只存 parent_number 或以当前 repo 拼目标编号，无法安全推广到跨仓库关系。Wayfinder 的关系 key 应是可定位的远端实体身份。

## 验证边界

- 已完成：官方 GitHub 仓库筛选；当前元数据和实际默认分支 commit 日期区分；三个主要新增客户端的固定 SHA 源码定向核对；Gitdeck 站外跳转路径核对。
- 未完成：安装运行、真实 GitHub 登录、私有/组织仓库读取、离线重启、多账号并发、完整关系矩阵、长评论线程实测、API 请求统计和性能压测。
- 未修改 fixtures 或引入 Issue 样本；仅创建此调研文档。未将公开源码中出现的规格、测试存在或项目方截图当作真实产品验收。
