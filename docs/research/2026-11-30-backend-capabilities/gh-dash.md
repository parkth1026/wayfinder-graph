# gh-dash 的数据层、CLI 调用与可迁移机制

调研日期：2026-11-30。研究归属：[gh-dash、kaneo、wayfinder-maps 有哪些后端机制值得取长补短？](https://github.com/parkth1026/wayfinder-graph/issues/23)。本文为静态源码研究，所有“有”均指固定版本中存在实现，**没有运行应用、测试或真实账号请求**。

## 1. 结论与源码身份

gh-dash 值得借鉴的是“列表与详情分层获取、按需取数据、CLI 任务适配、请求代次过滤和小规模本地用户状态”。它不是可接管 Wayfinder 的现成后端：数据获取、任务和状态更新紧贴 Bubble Tea 的 TUI 生命周期，未发现供其他 UI 消费的业务 HTTP API，也未发现托盘常驻、多账号并存、Issue 关系同步或完整的持久实体缓存。其大部分读取直接使用 Go 的 `go-gh` API 客户端，不能称为“所有数据通过 gh 子进程获取”。[启动入口][S01]、[数据客户端与详情查询][S02]、[Issue 查询][S03]

本次读取的是本地 `G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash`，核验结果为：

| 身份项 | 结果 |
|---|---|
| origin | `https://github.com/dlvhdr/gh-dash.git` |
| 分支、固定提交 | `main`，`90bfd6865347efa5a23922c38289dddb2fcd11f3` |
| 提交日期、主题 | 2026-11-21，`chore: auto-update generated files` |
| 源码许可 | MIT，Copyright (c) 2025 Dolev Hadar；复制实质部分时保留版权与许可声明。[许可][S04] |
| 研究边界 | 只读参考仓，在用户自有仓写报告；不安装依赖、不运行 `go test`/程序、不读取 token、不连账号、不向上游发 Issue、评论或 PR |

参考仓的 `AI_POLICY.md` 明确将禁止 AI 内容的规则限定于 outside contributions。本研究没有向其贡献；该政策也没有被解释成向上游投稿的许可。[政策适用范围][S05] 本文没有使用 README 的能力陈述代替实现证据。下述 go-gh 细节额外核对了 `go.mod` 锁定的 v2.13.0 官方源码；依赖提供的能力与 gh-dash 实际启用的能力分别说明。[依赖版本][S06]

## 2. 启动、生命周期与服务边界

`gh-dash.go:main` 调用 `cmd.Execute()`；Cobra 根命令收集配置和当前 Git/GitHub 仓库，创建 `tui.NewModel()`，随后 `tea.NewProgram(&model).Run()`。初始化读取 YAML 配置、建立当前视图的 sections，再批量安排列表、用户信息和定时刷新。数据与刷新循环由该 TUI 程序持有，按退出键会返回 `tea.Quit`；没有“窗口关闭仍由单独后台服务同步”的实现链。[main][S07]、[命令运行][S01]、[初始化][S08]、[退出][S09]

需要避免一个相反的过度断言：仓库确实存在 `http.ListenAndServe`。它仅在设置 `DASH_PROFILE` 时启动 `localhost:6060` 的 pprof 诊断监听，不能当作 Issue 业务后端或外部 API。[诊断监听][S07] 因此采用 gh-dash 不会自然得到 Hub、启动器复用、服务发现、账号后端监督或多窗口订阅。若把它改成 Wayfinder 后端，这些职责仍要新增，而且会同时引入 Go 与 Node 两套应用状态，偏离当前渐进演进目标。

用户配置有全局刷新分钟数、各列表 limit 和自定义键绑定；默认 PR/Issue/通知每页各 20，全局刷新 30 分钟。`doRefreshAtInterval()` 在配置为 0 时不安排 tick，否则到点刷新**当前视图**的所有 sections，再安排下一次 tick。它不是按资源热度维护的后台项目策略，也没有从响应头推导下一轮时间。[配置字段][S10]、[默认值][S54]、[tick][S11]、[视图分流][S12]

## 3. 三条实际端到端调用链

### 3.1 Issue 列表 → 自有详情 → 用户翻下一页

1. 初始化或刷新进入 `fetchAllViewSections()`，Issues 视图调用 `issuessection.FetchAllSections()`；对每个 section 清空页游标，组合成 `tea.Batch`。
2. `FetchNextPageSectionRows()` 建立 `TaskId` 和加载状态，调用 `data.FetchIssues(filters, limit, PageInfo)`。
3. 数据层通过 `gh.DefaultGraphQLClient()` 初始化共享客户端，构造 `search(type: ISSUE, first, after, query)`；查询串附加 `is:issue archived:false` 和 `sort:updated`，通过 `client.Query("SearchIssues", ...)` 直接发 GraphQL 请求。
4. 返回 `IssuesResponse`，转换为 `TaskFinishedMsg → SectionIssuesFetchedMsg`；section 仅在返回任务 ID 等于 `LastFetch.TaskId` 时接收。首屏替换、后续页追加，保存 GraphQL `PageInfo`。
5. 选中 Issue 后，侧栏直接使用列表中已有的正文、评论、标签数据渲染；未再走独立的完整评论获取。用户继续翻页时才使用列表的 `endCursor` 获取更多 Issue。[视图路由][S12]、[section 获取][S13]、[结果应用][S24]、[GraphQL 查询][S03]、[侧栏][S14]

这里有两项有用机制：按列表配置抓取有限条目；用任务代次避免过期列表结果覆盖当前搜索。它们不等于跨窗口共享去重、可恢复同步或完整集合校准。外层 Issue 搜索具备 cursor 分页，内层评论连接却固定为 `comments(last: 15)`；同一个请求返回了正文和有限评论，不代表评论已全部加载。[Issue 形状][S15]

### 3.2 PR 列表 → 选中后富化 → 会话复用

PR 列表的 `PullRequestData` 保留状态、标签、统计、评论数量等摘要；富化模型才取正文、评论正文、review threads、reviews、commits、files。`onViewedRowChanged()` 先同步侧栏，再安排 `EnrichCurrRow()`；如果当前行已经 `IsEnriched` 则直接返回。否则按 PR URL 调用 `FetchPullRequest()` 的 GraphQL `resource(url)` 查询，成功后写回当前侧栏和 section 行。`SetEnrichedPR()` 还检查返回 URL 是否仍等于当前 PR URL，避免另一行的详情被直接装进侧栏。[模型差异][S16]、[选中时取详情][S17]、[富化请求][S18]、[消息应用][S25]、[侧栏 URL 检查][S55]

这是“先展示轻量列表、需要时再取详情”的两阶段读取。它没有过期时间、持久副本、条件验证或后台 SWR 语义。富化仍然只取 50 条普通评论、50 个 review threads、每个 thread 20 条评论、100 条 review、100 个 commit、20 个文件；这些连接大多没有 `PageInfo`，不能把 `IsEnriched` 解释为数据完整。[固定截取][S16]、[review comments 与文件形状][S19]

Issue/PR 通知详情也会复用当前已查看的 subject；切换通知会清除 subject，并提示用户按 Enter 后才取内容。该机制说明“减少无意预取”可以是明确的交互选择，而非总是预加载。它缓存的是当前会话视图，不是长期 Issue 数据库。[通知详情复用与延迟获取][S20]

### 3.3 自有输入框发评论 → gh 子进程 → 本地消息更新

Issue 输入控制器在 `ctrl+d` 时取文本并退出输入模式，调用 `tasks.CommentOnIssue()`。后者构造参数数组 `gh issue comment NUMBER -R OWNER/REPO -b BODY`，交给公用 `fireTask()`；公用执行器启动任务、调用 `exec.Command("gh", args...).Run()`，返回含退出错误和 UI 更新消息的 `TaskFinishedMsg`。评论消息里的 author、body、时间来自本地上下文和 `time.Now()`，没有读取远端新评论 ID、URL 或权威时间；section 随后将评论追加到内存。[输入提交][S21]、[评论任务][S22]、[公用执行器][S23]、[本地更新][S24]

这证明自有 UI 与 CLI 写入可以组合，但不能照搬其一致性语义：`fireTask` 无论 `Run()` 是否出错都会执行 `task.Msg(c, err)`；评论、关闭、重开等 callback 没有以 err 阻断本地成功消息。顶层虽然把任务标成错误，随后仍向 section 分发 `msg.Msg`。**静态调用链存在“远端失败，任务报错，同时本地显示仍被改变”的路径**；本次没有运行复现，也没有向上游报错。[执行与错误传递][S23]、[顶层分发][S25]、[关闭/重开 callback][S26] 这恰好说明 Wayfinder 的写入结果、待确认操作与缓存状态必须分别设计，不能只给进程返回值加一层 UI toast。

## 4. 网络、认证、主机与账号

### 4.1 “依赖 gh”包含三种不同情况

| 路径 | 实际执行方式 | 对 Wayfinder 的含义 |
|---|---|---|
| Issue/PR 搜索与详情、用户候选 | `go-gh/pkg/api` 的 GraphQL Go 客户端 | HTTP 数据请求不经过 `gh api`；无法直接借用为 Node CLI transport。[S02]、[S03]、[S27] |
| 通知列表、通知已读/Done/退订 | `go-gh` REST Go 客户端 | 同样直连 HTTP，与 Issue 写入有不同错误出口。[S28] |
| Issue/PR 评论、状态、人员；标签列表 | `exec.Command("gh", ...)` | 可借任务/参数映射思路；仍需重新接入本仓统一出口。[S22]、[S23]、[S29] |
| 安全凭据读取 | go-gh 缺少环境/配置 token 时可调用 `gh auth token --secure-storage --hostname HOST` | “读用 Go 库”不表示整个进程绝不启动 gh；这是凭据解析，不能与逐请求 `gh api` 混淆。[S30] |

go-gh v2.13.0 默认选 host，继而调用 `TokenForHost(host)` 取凭据；host 优先 `GH_HOST`，只配置一个 host 时取该 host，否则回落 github.com。token 先查平台对应环境变量/配置，再回退安全存储。gh-dash 没有传入逐身份 `AuthToken`、账号槽或 host-keyed 客户端注册表，生产数据层使用包级单例 `client` 与 `restClient`，上下文仅保存一个 `User`。[依赖选项解析][S31]、[认证解析][S30]、[GraphQL 单例][S02]、[REST 单例][S59]、[用户查询][S32]、[上下文][S58]

因此可说它复用了 gh 登录环境，并具有依赖提供的 GitHub Enterprise 连接路径；不能说它已经实现“同主机双账号同时读写、按远端 user ID 隔离缓存”。常见写入 `-R` 使用的是 `owner/repo`，未同时固定 hostname 或账号环境；没有显式清理继承 token、为每个子进程注入选定身份的调用层。若外部切换 active account，已经创建的 Go 客户端与随后新启动的 gh 子进程可能采用不同时间点解析的身份；这是由调用结构推导的风险，未实测。[写入参数][S22]、[S26]、[初始化客户端][S02]

git.51vr.local 是 GitLab，不能通过给该客户端填一个 enterprise host 就得到适配。go-gh 对 Enterprise host 构造的是 GitHub 的 `/api/graphql`；本次检索未发现 glab、GitLab provider、notes 或 issue-links 的适配层。[依赖 GraphQL endpoint][S33] 现有模型可用于理解 GitHub 返回形状，不能作为双平台中立领域模型。

## 5. 分页、批量、并发与刷新

Issue/PR 搜索是按 `first + after` 显式翻页；section 可用 `HasNextPage` 停止，当前页量来自配置，并不自动抽干全部搜索结果。刷新所有 sections 采用 `tea.Batch`，各 section 的请求可并行安排；这是 UI command 的批量组合，没有统一主机预算、账号公平性或按页调度协调器。[搜索分页][S03]、[section 调度][S13]、[视图分流][S12]

通知 REST 分页采用 `page` 数字，`HasNextPage` 根据原始返回条数 `>= limit` 推测，未解析 `Link`；多仓库筛选逐仓串行请求并合并结果，单仓失败会日志后跳过。通知 section 为补足过滤后的展示条数，在一次 command 中循环取下一页，直到凑够 limit 或没有下一页；未见该循环的最大页数或总时长预算。补取缺失书签/本会话通知时，对每个缺失 ID 启动一个 goroutine 并等待结果，没有看到并发信号量。[通知请求与分页][S34]、[补页循环开始][S35]、[补页终止条件][S56]、[缺失 ID 并发][S36]

这些局部实现能解释通知收件箱体验，却不支持“批量更省配额”这一普遍结论：同一个 UI task 可产生多页和多 ID 请求，不能按 task 或进程次数计上游成本。对 Wayfinder 应借“分页由应用显式持有”的边界，并把每页/每个补取请求放进已有预算；不照搬无上限补页或按缺失 ID 全量并发。

手动 `r` 会重置当前 section 行与筛选后重取，`R` 调度当前视图所有 sections。窗口回焦或子进程结束时调用当前 section 的 `FetchNextPageSectionRows()`；这不是无条件重取第一页，若页游标已经耗尽会直接返回，因此不能笼统称为“回焦保证数据最新”。[刷新入口][S37]、[回焦][S38]、[翻页终止条件][S13] 默认 30 分钟只是一项产品配置，不是 GitHub 或内网实例推荐轮询周期。

## 6. 缓存与持久化：哪些存在，哪些名称会误导

| 存储/缓存 | 实际内容与作用 | 边界 |
|---|---|---|
| PR 行 `IsEnriched`、通知当前 subject | 内存详情复用，避免重复获取 | 没有年龄、独立子资源新鲜度与重启恢复。[S18]、[S20] |
| `repoUserCache`、`repoLabelCache` | map + RWMutex；命中直接返回候选人或标签 | 以 `owner/repo` 为键，没有 host/user ID，没有 TTL；清除由补全控制器触发。[S27]、[S29]、[S39] |
| `cachedClient` | 全局指针，SetClient 赋值，Clear 置 nil | 生产查询没有读取它，不能证明它缓存远端详情。[S02] |
| `bookmarks.json` | 通知 ID 集合 | 用户偏好，不存 Issue 正文/评论。[S40] |
| `done.json` | 通知 ID → 当时的 updatedAt，更新后可重新出现 | 本地收件箱状态，不是 Issue 增量同步游标。[S41] |

`cachedClient` 尤其需要按调用关系判断。全仓生产代码检索只发现其声明、`SetClient()` 赋值、`ClearEnrichmentCache()` 清空和 `IsEnrichmentCacheCleared()` 判断；`FetchPullRequest()`、`FetchIssue()` 实际使用的是 `client`。因此代码注释声称清空该指针会保证新鲜富化，证据不足。相关 UI 测试甚至先 `SetClient(nil)`，再按刷新键，断言“仍为空”；它没有构造有旧数据的缓存，也没有验证第二次网络请求或返回内容变化。[实现][S02]、[测试原始断言][S42]

依赖 go-gh 确有可选 HTTP 文件缓存，但默认关闭；gh-dash 的正常构造没有启用 `EnableCache`、`CacheTTL` 或请求缓存头，不能因引入 go-gh 就声称已有磁盘 API 缓存。依赖缓存本身是 TTL 直返：有效则读文件，过期再发请求；也不是后台 SWR 或 ETag 验证协议。[默认选项][S31]、[正常构造][S02]、[依赖缓存入口][S43]

两个通知状态 store 在 `XDG_STATE_HOME/gh-dash`（缺省用户目录 `.local/state/gh-dash`）存 JSON，先写临时文件再 rename；Add/MarkDone 常异步调用 save，Flush 可同步保存。DoneStore 用更新时间比较决定是否重现，并在加载时清理过旧记录。该小数据持久化模式可以参考，但其 ID 和文件路径未按身份命名空间划分，且临时文件 rename 只覆盖一个状态文件，不是正文、验证器、分页游标的共同提交边界。[目录与书签写盘][S40]、[DoneStore 写盘与语义][S41]

## 7. Issue/PR 能力矩阵

状态含义：**有**＝静态找到专用实现；**局部**＝有实现但范围或完整度不足；**未发现**＝在已检索生产数据层、任务及动作入口没有发现；**未运行**＝本次对全部项目的运行证据状态，不能由“有”推导真实账号成功。

| 能力 | 静态状态 | 证据及限制 | 本次运行 |
|---|---|---|---|
| Issue 搜索、列表翻页、单 Issue URL 获取 | 有 | GraphQL search/resource；非仓库完整镜像。[S03]、[S15] | 未运行 |
| Issue 正文、评论在自有 UI 阅读 | 局部 | 正文有，评论只 last 15；评论模型没有 ID/URL、连接没有游标。[S15]、[S21] | 未运行 |
| Issue 创建、标题/正文编辑、删除 | 未发现 | 专用任务和 action 类型限于评论、标签、人员、状态、checkout；自定义 shell 不算内置覆盖。[S22]、[S26]、[S44] | 未运行 |
| Issue 关闭、重开 | 有 | gh issue close/reopen；本地结果语义有上述失败路径。[S26] | 未运行 |
| Issue 评论新建 | 有 | gh issue comment；本地构造评论，没有权威返回对象。[S22] | 未运行 |
| 评论编辑、删除、完整历史 | 未发现 | 没有评论稳定 ID 与对应任务，不能将新建评论等同评论 CRUD。[S15]、[S22] | 未运行 |
| 标签、指派/取消指派 | 局部 | gh issue edit，有候选补全；Issue 读取仅 20 标签、3 人。[S15]、[S22]、[S26] | 未运行 |
| Issue parent/sub-issues、blocked-by/blocking、跨 Issue 类型关系 | 未发现 | IssueData 与任务没有关系字段/端点；PR review threads 是评审讨论，不是 Issue 图关系。[S15]、[S19]、[S44] | 未运行 |
| PR 正文、评审、checks、commits、files | 局部 | 按需富化丰富，但连接固定窗口，无全量保证。[S16]、[S19] | 未运行 |
| PR 创建、合并、状态、评论、审批 | 有/局部 | 有 CLI 任务；create/merge 使用交互子进程，不是稳定无头业务 API。[S45]、[S46] | 未运行 |
| 通知读取、已读、Done、退订、书签 | 有/局部 | REST + 本地状态，分页/部分失败边界见第 5 节。[S28]、[S34]、[S40]、[S41] | 未运行 |
| GitLab/glab、双平台能力映射 | 未发现 | GitHub 专用结构、GraphQL 和 CLI。[S03]、[S22]、[S28] | 未运行 |
| 同主机多账号隔离、独立后台服务、业务 HTTP API | 未发现 | 包级客户端、单用户 TUI，pprof 仅诊断。[S01]、[S02]、[S07]、[S32] | 未运行 |

## 8. 错误、限流、取消与扩展执行

在生产数据层、TUI 调度和任务执行代码中，未发现按 `Retry-After`、`x-poll-interval`、primary 资源桶或 secondary 限流分类的统一恢复策略，也未发现指数退避、持久冷却、任务老化和跨账号公平调度。查询失败通常直接 return error，由任务展示；PR 富化失败主要记录日志。通知按仓获取失败却继续合并，缺失书签补取失败也跳过，结果没有携带逐仓完整度。不能把“部分数据成功返回”解释为“完整校验成功”。[查询错误][S03]、[S18]、[任务错误处理][S25]、[通知容错][S34]、[S36]

默认 go-gh 请求选项没有超时；gh-dash 没有显式设置 Timeout，查询用 `Query()` 而非 `QueryWithContext()`，后者包装实际使用 background context。CLI 任务用 `exec.Command`，没有 context timeout、输出上限或中断协调。这里描述的是这组默认调用的能力缺口，不断言底层 TCP 永远不会超时。[默认请求选项][S31]、[Query 包装][S33]、[CLI 执行][S23]

扩展机制是 YAML `Keybinding.Command` + Go template，渲染后交给 `shell.Command()`，经 `tea.ExecProcess` 接管终端；Windows 缺少 `SHELL` 时使用 `%COMSPEC% /C` 或 `cmd.exe /C`，存在相应参数构造测试。它适合可信本机用户编写的工作流快捷键，不是协议化插件宿主：没有业务 API schema、隔离权限、结果契约或按账号执行的限制。把 Issue/PR 模板字段拼进 shell 命令还需要调用方负责正确引用，不宜直接对 Web UI 暴露一个任意 command 字符串入口。[键绑定结构][S10]、[模板][S47]、[自定义命令执行][S57]、[Windows shell][S48]

另外，`fireTask` 记录拼接后的完整 gh 命令，评论正文也在参数中。Wayfinder 可以借参数数组避免普通正文经过 shell，但应使用 stdin/body-file 等合适入口、脱敏日志与明确输出解析，不能复制完整命令日志作为默认诊断。这是对本产品的迁移建议，不是向参考项目提出修改。[任务日志][S23]、[评论参数][S22]

## 9. 对 Wayfinder v2 的具体取舍

本报告以 [proposal-v2.md](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/docs/research/2026-11-30-sync-policy/proposal-v2.md) 的目标为比较基准；方案仍是提案。另做了窄范围当前源码核对：本仓项目发现已经有 `DiscoveryCache` SWR，旧列表先返且后台复验显式走 background 类；gateway 已有 interactive/background 双池与持久 `retryAfterUntil`。因此下面建议是在既有机制上扩展，不能把 SWR 或预算协调说成从零新增。[现有发现缓存](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/client.ts:351)、[现有冷却落盘](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/gateway.ts:218)

| 可借机制 | 落到 Node 的方式 | 必要条件或不照搬之处 |
|---|---|---|
| 列表摘要/详情富化 | 为正文、评论、关系定义独立请求与加载状态，已有快照先返，子资源到期后后台核验 | 不能用一个 IsEnriched 布尔值代表全量和新鲜；重用现有 DiscoveryCache 的思想并验证持久提交。[S16]、[S18] |
| 任务代次与 URL 校验 | 请求记录身份键、资源键、generation；返回时验证再提交 | section TaskId 只保护该列表；需拓展到身份与写后代次，并以统一出口合并在途任务。[S13]、[S18] |
| CLI 参数映射与 UI 动作解耦 | 保留 provider/action adapter，返回结构化 status/headers/body/exitCode | 使用 gh/glab api 可保留传输头；不能复制散落 CLI + Go HTTP 双出口。[S22]、[S23]、[S28] |
| 明确的按需获取 | 非当前阅读的重资源延迟，用户展开或任务需要时再排队 | 持续关注项目仍需有维护期限；不能用窗口是否打开代替后台义务。[S20] |
| 用户本地状态与上游状态分开 | 书签、阅读状态、草稿与远端实体采用明确命名空间 | 加入 provider/host/verified user ID；不能复制全局 done.json/bookmarks.json 作为账号隔离。[S40]、[S41] |

当前 Issue 详情路由会在返回前等待 notes 和 links，notes 映射仅保存 author/createdAt/body，丢弃远端稳定评论 ID 与更新时间。gh-dash 在评论模型上有相似限制，**不能用它来补齐评论编辑删除的领域契约**；真正需要的是本仓把评论稳定身份、分页完整度、检查时间以及写后核验一起纳入模型，再逐步改造读取流程。[现有详情路径](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:966)、[参考评论形状][S15]

对 Windows 单入口与多账号目标，不建议 fork 整个 gh-dash TUI 或抽一个 Go HTTP 外壳作为首步。它没有替本项目解决最昂贵的身份、持久化、同步政策和写入结果问题。继续现有 Node 演进，参考其有限页查询、详情延迟、消息化动作边界即可。github.com 与 git.51vr.local 的并发和刷新政策仍由各自核验与已有 gateway 决定；gh-dash 的 batch、goroutine 数量、30 分钟默认值都不是政策证据。

## 10. 测试证据与本次核验范围

阅读现有测试能识别“作者希望什么”和“断言实际证明什么”，本次没有执行这些测试：

| 已有测试 | 能支撑的有限结论 | 不能支撑 |
|---|---|---|
| `prapi_test.go` | 清空/判断 cachedClient 指针、SetClient 赋值 | 远端内容会重新获取、缓存失效正确。[S49] |
| `ui_test.go` 刷新缓存测试 | 构造的 UI 更新后缓存指针为空 | 旧缓存被刷新；测试从空状态开始。[S42] |
| `tasks/issue_test.go` | 部分测试仅检查 command 非 nil、任务文字；一些 callback/args 测试在测试内重新构造 GitHubTask | 生产 gh 参数实际执行、权限失败语义、评论写后权威状态、多账号正确性。[S50] |
| `donestore_test.go` | 有 Done 时间比较、显式 Flush 后 load 的 round-trip 测试 | 故障时可靠落盘、多进程竞争、账号隔离或完整 Issue 缓存。[S51] |
| `shell_test.go` | SHELL/COMSPEC 与命令字符串构造 | Windows 常驻托盘、CLI 取消、真实命令安全性。[S52] |

`ui_test.go` 中可见一段 GraphQL mock HTTP server，但整段是注释，不能算当前执行中的 API 集成测试。[注释测试][S53] 本次还检查了源码身份、生产调用路径、缓存符号引用和相关测试原始断言；没有新增 fixture、没有改冻结真值，也未运行本产品 fixture/golden gate。没有运行证据的项目均保留“未运行”，不汇报通过率、性能、真实认证或完整性验收。

## 固定版本来源索引

以下 gh-dash 链接全部固定到研究 SHA；本地对应根目录为 `G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/`。依赖链接固定 v2.13.0，与 go.mod 一致。

本地关键路径：

- 启动：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/cmd/root.go`。
- Issue 查询：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/internal/data/issueapi.go`。
- PR 查询与客户端：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/internal/data/prapi.go`。
- 通知 REST：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/internal/data/notificationapi.go`。
- Issue 写操作：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/internal/tui/components/tasks/issue.go`。
- CLI 执行器：`G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash/internal/tui/components/tasks/pr.go`。

报告未改变这些文件。

[S01]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/cmd/root.go#L188-L265
[S02]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi.go#L486-L601
[S03]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/issueapi.go#L98-L146
[S04]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/LICENSE.txt#L1-L21
[S05]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/AI_POLICY.md#L1-L16
[S06]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/go.mod#L1-L17
[S07]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/gh-dash.go#L14-L26
[S08]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L700-L735
[S09]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L388-L394
[S10]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/config/parser.go#L186-L207
[S11]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1767-L1779
[S12]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1529-L1552
[S13]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issuessection/issuessection.go#L291-L394
[S14]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1293-L1314
[S15]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/issueapi.go#L16-L60
[S16]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi.go#L29-L100
[S17]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1087-L1095
[S18]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prview/prview.go#L565-L586
[S19]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi.go#L248-L319
[S20]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1315-L1349
[S21]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issueview/issueview.go#L52-L151
[S22]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/issue.go#L156-L246
[S23]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/pr.go#L44-L75
[S24]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issuessection/issuessection.go#L124-L168
[S25]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L740-L774
[S26]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/issue.go#L24-L153
[S27]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/userapi.go#L29-L112
[S28]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/notificationapi.go#L243-L335
[S29]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/labelapi.go#L12-L89
[S30]: https://github.com/cli/go-gh/blob/v2.13.0/pkg/auth/auth.go#L28-L144
[S31]: https://github.com/cli/go-gh/blob/v2.13.0/pkg/api/client_options.go#L13-L98
[S32]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/user.go#L7-L19
[S33]: https://github.com/cli/go-gh/blob/v2.13.0/pkg/api/graphql_client.go#L129-L173
[S34]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/notificationapi.go#L103-L240
[S35]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/notificationssection/notificationssection.go#L623-L649
[S36]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/notificationssection/notificationssection.go#L681-L726
[S37]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L328-L342
[S38]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L854-L857
[S39]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/cmpcontroller/controller.go#L300-L321
[S40]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/bookmarks.go#L42-L164
[S41]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/donestore.go#L97-L201
[S42]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui_test.go#L1648-L1663
[S43]: https://github.com/cli/go-gh/blob/v2.13.0/pkg/api/cache.go#L80-L115
[S44]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issueview/action.go#L3-L20
[S45]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/pr.go#L167-L240
[S46]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/pr.go#L347-L411
[S47]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/modelUtils.go#L212-L231
[S48]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/shell/shell.go#L11-L31
[S49]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi_test.go#L10-L79
[S50]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/issue_test.go#L326-L430
[S51]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/donestore_test.go#L20-L113
[S52]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/shell/shell_test.go#L9-L69
[S53]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui_test.go#L117-L152
[S54]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/config/parser.go#L355-L360
[S55]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prview/prview.go#L772-L777
[S56]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/notificationssection/notificationssection.go#L776-L787
[S57]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/modelUtils.go#L324-L342
[S58]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/context/context.go#L30-L41
[S59]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/notificationapi.go#L36-L36
