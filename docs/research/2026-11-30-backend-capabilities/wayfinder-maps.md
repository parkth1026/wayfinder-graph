# wayfinder-maps：后端边界、GitHub 镜像与本机交付机制深读

调研日：2026-11-30。对象：[rengwu/wayfinder-maps](https://github.com/rengwu/wayfinder-maps)，本地参考仓 `G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps`，分支 `main`，固定提交 `c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0`。提交日期为 **2026-10-06 16:49:22 +08:00**，提交主题为合并 GitHub issue pull 功能。阅读前后 HEAD 一致、参考仓工作区干净；没有拉取更新。本报告只描述这个版本，不推断后续版本。

许可证：根目录为 MIT，Copyright 2026 John Goh；`skills/` 另有 MIT 归属声明，说明改编自 Matt Pocock。若移植代码或技能，应保留对应版权与许可声明；许可并不构成功能或运行质量保证。[S01][s01] [S02][s02]

范围：静态源码、配置、测试清单与官方 `gh api` 分页文档核对；未安装依赖、编译、启动服务、调用 GitHub 账号、读取凭据或访问内网。下文“存在”指代码存在，“风险”指条件成立时的静态推断，均不冒充实测。目标对照为本仓[架构方案 v2](../2026-11-30-sync-policy/proposal-v2.md)：Windows 托盘常驻统一入口、多账号、自有 UI 经 API 与缓存管理 Issue 正文/评论/关系、Node 渐进、优先 `gh`/`glab`、github.com 与自建 GitLab 分档。

## 1. 核心判断

**它适合借鉴“传输适配与领域读取分开、同一领域模型服务 CLI 与 HTTP、静态资源随发行物交付”，不适合作为本产品多账号常驻同步后端的现成底座。** 真实系统有两个分离入口：Go CLI/HTTP/原生窗口读取本地 `.plan/`；Bash 脚本使用 `gh api` 把一张 GitHub 主 Issue 的直接子事项转换为该文件格式。HTTP 服务不调用脚本，也没有远端 Provider 账户、同步作业或 Issue 写入接口。[S03][s03] [S04][s04] [S05][s05]

因此，“已用 gh 接入 GitHub”只对独立镜像脚本成立；“可实时展示变化”只对本地文件的界面轮询成立；“支持多项目”是本地目录发现与最近目录列表；这些都不能扩大成远端增量同步、账号隔离或后台常驻。把这几个边界说清，比重用其 Go 技术栈更有价值。

## 2. 三条端到端调用链

### 2.1 原生窗口或浏览器 → 本地文件 → Graph JSON

`main()` 将 `serve` 分发给 `serve(dir)`，将 `app` 分发给平台实现；`status`、`lint` 则直接 `wayfinder.Load()`，无需 HTTP。`serve` 检查目录对话框能力，监听 `localhost:7777`，可用 `PORT` 覆盖；`app` 通过 `startAppServer` 监听 `localhost:0`，在同一进程启动 HTTP goroutine，再令 WebView2 导航到返回地址。两种壳共享 `newServer(dir)`。[S03][s03] [S04][s04] [S06][s06] [Windows 实现][s06w]

网页先取 `/api/initial` 判断直接打开 effort、项目列表还是欢迎页；选择项目后调用 `/api/maps?project=...`，打开一张图调用 `/api/graph?effort=...`。后者执行 `Load`：读取 `map.md`，枚举 `tickets/*.md`，逐张解析并按票号排序；`buildGraph` 计算 Frontier、依赖深度和边满足状态，输出完整 `name/destination/counts/nodes/edges/fog`。每个 node 自带正文；正文在构图时再次读文件，剥掉 frontmatter 与首个标题。[S04][s04] [S07][s07] [S08][s08] [S09][s09]

这里的 API 是**文件领域模型的传输投影**，不是 GitHub REST 的代理。一次图读取重新加载整张图，也重新传输全部节点正文；没有节点正文按需获取、评论资源或按 revision 的增量响应。小型本地图因此简单、离线可读；迁入大量 Issue 和长评论时，解析、磁盘读取与 JSON 体积会一起扩大。`Load` 与 `ticketBody` 两次读取之间也没有快照锁：外部进程中途改文件时，节点状态与正文可能来自不同瞬间。这是静态一致性边界，不是已观察到的错误。

### 2.2 用户手动 pull → gh REST → 丢失部分语义的 Markdown 镜像

用户单独执行 `scripts/wayfinder-pull owner/repo map-issue-number [out-dir]`。脚本要求已登录的 `gh` 和 `jq`，首先 `gh api repos/$repo/issues/$map` 获取主 Issue，再 `gh api --paginate .../sub_issues` 获取直接子 Issue。它不枚举全仓、不递归孙事项、不运行 GraphQL，也没有 Go 内部 HTTP 客户端访问 GitHub的调用链。[S05][s05]

对每个子 Issue：从 `wayfinder:` 标签推导四种类型，缺失或未知时回退 `grilling`；只取第一个 assignee，open 时转换为 `claimed_by`，以 Issue `updated_at` 充当 `claimed_at`；依赖摘要非零才 GET `dependencies/blocked_by`；写入正文和 frontmatter。只有 closed Issue 才获取评论，把所有评论 body 合并、将其中一至五级标题降一级后，追加为 `## Answer` 或 `## Ruled out`。没有评论也会用说明性占位正文闭合票。最后把主 Issue body 中同仓 URL 改为 ticket 文件链接，必要时补决策和范围外目录，生成 `map.md`。[S05][s05]

请求量随规模线性增加：主 Issue 与子列表页之外，每个需要依赖信息的子事项再请求依赖；每个 closed 子事项再分页取评论。open 事项的讨论完全不取。这条链证明 CLI 可作为数据入口，也证明 CLI 不会自动提供合适的数据模型：输出不保留评论 ID、作者、编辑时间、独立资源状态或远端权限；评论被降级成结论文本。`updated_at` 也只是事项最近变更时间，不能证明认领发生时间或认领者是哪个 agent session。

### 2.3 本地文件修改 → 版本轮询 → 整图替换

前端 `startPolling()` 每 1500ms 检查当前 effort，有 `S.polling` 避免同一页面重叠请求。先 GET `/api/version`，变化才再 GET `/api/graph`；取回后按票号复用旧节点对象，更新状态、正文与关系，保留当前浏览位置。版本为 `map.md` 和 ticket 的最大纳秒 mtime，加 Markdown ticket 数量，不是远端更新时间或内容 hash。[S10][s10] [S11][s11]

轮询比较当前 effort，可避免多数切图后的旧轮询结果写入新图；离开图会清空 effort，后端没有后台文件监视作业。关闭所有页面后也不会再有轮询流量。它没有 SSE、WebSocket、webhook 或 GitHub 定时 pull，文件更新与远端更新之间必须另有人再次运行脚本。

失败语义有一处值得直接借为反例：前端先把 `lastVersion` 改成新 token，再请求图；若图读取失败，catch 只复位 `polling`，后续版本未变化时不再请求图，旧图会持续到下一次文件变动或重新打开。初次取图后第一次 version 只建立基线，两个请求之间发生的修改也可能被这次基线吸收。两点均可由顺序推断，未做故障注入。v2 应在有效内容提交后推进已应用 revision，并让失败状态可重试，而不能只修短周期。[S11][s11]

## 3. 实际后端能力矩阵

“缺失”针对固定版本完整应用入口、HTTP 路由、pull 脚本及测试文件，不等于判断依赖库本身没有能力。

| 能力 | 固定版本实际实现 | 对目标的判断与证据 |
|---|---|---|
| CLI 启动与离线诊断 | `status/lint/serve/app`；状态与 lint 直接读文件 | 有独立诊断入口，值得保留；无服务管理命令。[S03][s03] |
| 自有 UI + HTTP | 标准库 HTTP、静态壳、小型 JSON API | 有 API 边界；业务对象是本地图，不是完整 Issue。[S04][s04] |
| GitHub transport | 独立 Bash 的 `gh api` REST | 与“优先 CLI”方向一致，但未集成服务队列。[S05][s05] |
| GitLab / 多 host 政策 | 无 glab、GitLab 适配或主机政策 | 对 git.51vr.local 无实现证据，不能移植 GitHub 路径。 |
| 认证与多账号 | 使用脚本进程当时的 gh 环境；未验证 user ID | 无账号选择、身份目录或每请求凭据绑定。[S05][s05] |
| 多 repo / 多窗口 | 任意本地项目目录；最多八条 recents；浏览器可访问同服务 | 目录不是远端连接；窗口状态在各页面 S 对象内。[S12][s12] |
| Issue 正文读取 | 主 Issue body → map、子 Issue body → ticket → node.body | 有快照阅读；没有独立 Issue detail API 或资源新鲜度。[S05][s05] [S09][s09] |
| 评论读取 | 仅 closed 子事项；多评论合并为结论 | 无 open 讨论、主 Issue 讨论、逐评论身份/编辑信息。[S05][s05] |
| Issue 与评论写入 | 无创建、编辑、关闭/重开、评论增删改 HTTP 路由 | 只读目标清晰；本产品管理能力须另行建设。[S04][s04] |
| 关系读取 | 根事项直属子列表与各子项 blocked_by | 无递归、parent、blocking、完整外部实体；依赖未分页。[S05][s05] |
| 关系写入 | 无 | 不能把文件中的派生边当可编辑远端关系。 |
| 持久缓存 | pull 生成的 Markdown 目录；recents.json | 没有请求表示、验证器、集合检查点或事务提交。[S05][s05] [S12][s12] |
| 后台同步与事件 | 页面 1.5 秒轮询本地文件 token | 无远端增量、SSE、限流恢复、持久作业或关窗维护。[S10][s10] [S11][s11] |
| 托盘、单入口常驻 | Windows WebView2 壳，或 serve 前台进程 | 原生关窗后 main 退出；无托盘、单实例复用和退出协调。[S03][s03] [S06][s06] |
| 打包 | Go embed 前端，GoReleaser 多平台归档 | 交付边界值得学；Windows zip 不含 pull 脚本与 jq。[S13][s13] [S14][s14] |
| 诊断与测试 | 文件 lint、领域单测、Markdown 单测、CI 声明 | 没有已发现的同步/多页/身份/HTTP 故障验证。[S15][s15] [S16][s16] |

## 4. 请求范围、分页与身份：最需要补足的部分

### 4.1 使用 gh 不等于拥有身份适配器

脚本参数只有 repo、map number 和 out；没有 `--hostname`、账号 ID、凭据槽、显式子进程 env 或 `/user` 核验；源码也不调用 `gh auth switch`。结论是它把身份委托给**调用时的 gh 认证状态与继承环境**，而非已经实现“多账号同时可用”。不能据此断言一定使用哪个具体账号，更不能读取本机凭据来补证一个未设计的语义。[S05][s05]

默认输出路径只按主 Issue 标题转 slug，并截到 50 个 ASCII 字符，不加入 owner/repo、host、远端 user ID 或 map issue ID。同标题、非 ASCII 标题或截断碰撞时可能落到同一目录；传不同 out 可以由使用者规避，但目录本身不承担身份隔离。多进程对同 out 也没有锁。v2 的“平台 + host + 已验证 user ID + 资源”不能缩减为这种用户友好 slug。

### 4.2 `--paginate` 被当成单数组，存在实质静态风险

`subs=$(gh api --paginate ...)` 后直接 `jq 'length'`，再将 count 放进 `$((count - 1))` 与 `seq`，循环时用 `jq ".[$i]"`。官方说明 `--paginate` 每页仍是一个独立 JSON 数组/对象，`--slurp` 才包装多页；此脚本没有 slurp 或合并。因此当子列表确实多页时，count 会形成多项输出而非总长度，后续索引同样按每个页对象分别计算，不能证明能正确处理多页，存在算术/字段解析失败或错配风险。这里没有执行脚本；不是宣称线上遇到此故障。[S05][s05] [gh api 官方分页说明](https://cli.github.com/manual/gh_api)

依赖端点根本没有 `--paginate`，故即使子事项分页改好，blocked_by 仍只有单次响应范围。closed 评论虽有 `--paginate`，`jq` 的合并在每页分别发生，页间不构成结构化评论集合。没有 `per_page`、页级预算、响应头记录、最大页数、取消或显式超时；其行为取决于 gh 与外部网络，不存在本服务自己的完整度和恢复合同。可控逐页 CLI transport 应保留页边界，让 Node 决定准入、提交与后续请求。

### 4.3 范围裁剪与实体身份丢失

它只遍历根的直属子项，依赖变成数字列表，URL 改写只针对传入的同仓路径。若某个关系指向集合外事项，Graph 仍可能生成端点不存在的边；lint 能报告 dangling dependency，但图 API 不先执行 lint。若跨仓实体共享相同 issue number，丢掉 repo 身份还可能误认成集合内另一事项。这是**在跨仓输入成立时的推断**，不是说当前示例一定跨仓。[S05][s05] [S09][s09] [S15][s15]

对本产品，资源归属与阻塞必须分开保留：sub-issue 用来选入读取范围，blocked_by 用来生成有向依赖；不应因为都叫“关系”就压进一个数字数组。范围外实体应有明确身份与占位，权限未知、未加载、确定不存在也应分别表示。该参考项目的简化只在“单仓、一层 map、范围内关系、兼容其文件协议”的前提下成立。

## 5. 领域计算与诊断：最值得学的内核

`internal/wayfinder` 没有 GitHub transport 或 HTTP 依赖。`ParseTicket` 负责提取结构事实，`Derive` 负责状态优先级，`Effort.Frontier` 要求票 open、未认领且每个 blocker 都 resolved；out_of_scope 虽然关闭，却不能满足依赖。`Layers` 从依赖深度产生 rank，有 visited 防环，避免对编辑中的坏图无限递归。CLI 和 HTTP 都调用这套内核，而 UI 不重新发明 Frontier 规则。[S07][s07] [S08][s08] [S17][s17]

解析并非“看见 Answer 字符串就闭合”：结构扫描先将 fenced code 区域置空，原文仍保留；关闭标题下必须存在非空内容，整个回答是代码块也算有内容。它有意把机器可判断的标题、类型、边、状态与不可判定的文字语义分开。这种同源派生能减少 CLI、API、UI 之间漂移；适合迁成 Node 的纯函数，但应作用于本仓归一化实体，不要求先把 API JSON 降成 Markdown 再解析回来。[S08][s08] [S16][s16]

`Lint` 是独立的一致性诊断：重复票号、未知类型、旧 status 与派生结果冲突、同时带两类关闭标题、空结论、过期认领、悬空与自阻塞、环、地图目录与票状态不一致、fog 与活票重名等。Diagnostic 有级别、文件和行号；Options 注入当前时间与 stale threshold，默认 72 小时，便于确定性验证；CLI 按错误/警告排序，错误退出 1，读取失败退出 2。[S03][s03] [S15][s15]

但 lint 只判断**文件合同**，不证明 GitHub 镜像完整：脚本把所有 closed 的非 not_planned 事项都写成 Answer，即使实际没有回答评论也用占位闭合；把所有评论当回答，也无法区分讨论、撤回与最终结论。若原始 open Issue 的正文自己含有效 Answer 段，解析器会按本地协议将其视为 resolved。领域合同正确并不等于跨源转换语义正确。迁移时应保留 tracker state 与 wayfinder 语义状态各自的来源和证据。

它同样没有把诊断接进 HTTP：图能渲染含环、悬空或缺少 Destination 的文件，调用者看不到一组结构化 lint 结果。值得迁移的是“派生读模型 + 独立诊断”，并在本产品 API 中连同范围、完整度与权限状态返回；不宜把所有 lint 错误都变成阻断图展示，也不宜让容错渲染成为“数据正确”的证明。

### 5.1 可迁移的是三个接口，而非整套运行时

第一层是来源适配：pull 认识 GitHub labels、assignees、state_reason 与 endpoints，文件读取器不认识这些平台字段。第二层是领域结构：Ticket、Map、Effort 把类型、阻塞、认领与结论收进明确字段，解析器对不合法票号返回错误，而不让 UI 猜测。第三层是展示投影：`graphDoc/nodeDoc/edgeDoc` 使用 JSON tag 稳定字段名，将 open 再分为 frontier/blocked，将源结构转换为 `rank` 与 `satisfied`，正文则作为独立的文本字段输出。静态文件处理器只交付壳和模块，JSON 路由只交付图数据；页面无需知道文件名规则或远端认证。[S04][s04] [S08][s08] [S09][s09] [S13][s13]

这种接口划分对本仓最实用的收益是允许局部替换：fetch 改成受控 gh 不应改写 Frontier；JSON 存储将来调整不应改变窗口选择状态；图展示调整不应改变上游分页。适用前提是先把平台事实完整保留下来，不能像镜像脚本一样在适配时删掉评论身份和跨仓归属，再指望领域层补回。另一个值得保留的细节是源路径不进入 node DTO，只在文件读取与诊断中使用；迁移时同样要把 credential、缓存目录和子进程细节留在后端，把用户可理解的来源、检查时间与权限状态放入 API。这里是由现有模块边界推导的本仓建议，不声称参考项目已经具有通用 Provider 接口或正式版本化 API 合同。

## 6. 缓存、失败与生命周期的真实合同

### 6.1 镜像是可丢弃输出，不是可恢复同步存储

脚本先取主 Issue 与子列表、确认非空，再 `rm -rf out`，随后逐票写文件，最后写 map.md。`set -euo pipefail` 会在许多命令失败时停止，但没有 staging 目录、原子发布、上一代回滚、集合游标或任务日志。某张票的依赖/评论失败时，旧镜像已被移除、新镜像可能半成品；并行查看可能看到缺 map、缺票或新旧阶段不一致。若根不再有子事项，它在删除前退出 2，旧目录反而保留，且无“旧数据”元信息。[S05][s05]

因此它能满足“人工再拉一次的开发工具”，不能满足“缓存先返回且失败可解释的账号工作台”。v2 可借一次 pull 与读取分离的思想，提交则至少要有内容、完整度、身份、检查时间的同一恢复边界。目录整体发布也只有在所有资源可一并小规模生成时合适，不能拖住一条已有正文等待所有长评论。

### 6.2 当前错误处理会掩盖缺失，不能照搬到远端资源

`/api/graph` 在 Load 失败时返回 500 文本；项目列表跳过加载失败的图；`ticketBody` 文件读取失败返回空字符串；`effortVersion` 忽略 stat/read errors，可能返回 `0-0`。recents 的 JSON 解析、目录创建和写入多处忽略错误。小工具保持可用的策略很明确，但对管理界面会混淆“无数据”“读取失败”“缓存损坏”。[S04][s04] [S09][s09] [S10][s10] [S12][s12]

mtime 最大值 + 数量是提示，不是可靠版本：若更改非最新文件并保留旧 mtime，或一删一增且最大 mtime/数量都不变，token 不保证变化。recents 是用户配置目录下的 JSON，最多八条，按路径清理去重并剔除不存在目录；没有账号、repo ID、同步状态，也不是 Issue 数据库。其 `WriteFile` 非临时文件 rename，不能据此宣称崩溃安全或并发写安全。

### 6.3 窗口壳与常驻服务需重新划分

Windows `app` 在 OS thread 上创建 WebView2、运行消息循环，`w.Run()` 返回后函数 return，main `os.Exit`；HTTP goroutine随进程结束。WebView2 创建失败则回退默认浏览器，并 `select {}` 持续服务到中断。`serve` 的 HTTP 也阻塞到外部中断；浏览器关窗本身不停止它。没有托盘图标、单实例发现、显式服务退出、休眠恢复、进程崩溃恢复或启动重连协议。[S03][s03] [S06][s06] [Windows 实现][s06w]

值得借鉴的是“窗口只是同一 HTTP 应用的壳，失败可打开浏览器”，这与 Node 服务加轻壳兼容。不能照搬 app 的进程所有权：目标要求关窗后仍维护已关注项目，生命周期必须由托盘/Hub 拥有，窗口只是消费者，不能让 WebView 消息循环决定服务退出。

## 7. 部署边界与本机接口

`//go:embed web` 把 HTML、CSS 与原生 ES modules 烘进二进制，不需要前端构建；`WAYFINDER_DEV` 可改为磁盘目录，并让静态响应 no-store。路径配错只告警而继续运行，方便开发但不会自动回退内嵌版本。GoReleaser 配置把 Windows amd64/arm64 编译为无 cgo exe 并发 zip；Linux 另带 webkit helper，macOS 用 cgo。源码配置证明交付意图，不证明所有目标系统已验收。[S13][s13] [S14][s14] [S18][s18]

“独立二进制”仅覆盖文件阅读器：Windows archive 配置没有打包 `wayfinder-pull`、Bash 或 jq，远端镜像仍是另一条工具链。若学交付方式，应检查完整运行依赖闭包，包括 Node runtime、gh/glab 版本、静态资源与启动器，而非只看 exe 大小或前端零依赖。

服务绑定 localhost，但路由未实现 Host/Origin 校验、会话令牌或选择目录的授权根；`effort/project` 参数直接交给本地文件 API，`/api/maps` 的读取还顺带写 recents，`/api/pick` 可触发原生对话框。这里不做可利用性判定，也未运行安全测试；结论仅为：它的信任边界按个人本地文件工具设计，不能在增添远端写权限后直接沿用。目标后端需保留本仓已有的本机来源检查，并为写入明确会话与资源绑定。[S04][s04] [S12][s12]

## 8. 测试证据与未覆盖处

固定版本有 15 个 Go 顶层测试函数：解析、旧格式、围栏、地图章节范围、状态派生、Frontier、out-of-scope blocker、lint、stale claim、重复号及层级防环；表驱动子例另计。前端有 25 个 Markdown 测试，覆盖转义、格式、链接等。CI 声明运行 Go build/vet/test、JS 模块语法检查和 Markdown 单测。[S16][s16] [S17][s17] [S18][s18]

没有发现针对 `newServer`、recents、effortVersion、Windows 退出、pull 的伪 gh、多页子事项、依赖分页、跨仓标识、账号切换、半途断网与目录原子发布的测试文件；现有 CI 也没有 shell 脚本测试步骤。前端 Markdown 单测不覆盖刷新状态机。上述负面证据来自全仓文件清单与调用点搜索，不能代替对未来版本的判断。

本轮没有运行这些已有测试，也没有新增 fixtures 或产品测试。确认的是“源码含哪些断言与 CI 步骤”，不是“测试已通过”。后续若在本仓验证可迁移机制，应使用 `fixtures/index.mjs` 的注册输入，补分页中断、旧代结果、身份混用等真正区分正确与错误的场景，不另建第二套 Issue 数据。

## 9. 与本仓现状和 v2 的差异

对照本仓 `3b6e834ab56657293986c0685606b9a7092ac4a1` 的当前静态实现，本仓已比参考项目多出 Hub/launcher、按平台-host-identity ID 组织目录、身份后端、项目 JSON 快照、增量同步、统一 fetch 出口、预算与 SSE。相关实现是当次阅读事实，**没有因此完成它们的运行验收**；v2 仍是架构提案，不能写成已交付。

| 方面 | 本仓当前拥有的机制 | 参考项目能补什么 / 不能替代什么 |
|---|---|---|
| 身份与入口 | [launcher](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/launcher/launcher.ts:519)、[身份目录键](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/registry.ts:190)、[Hub](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/hub.ts:1) | 学轻壳与浏览器回退；不能退回 gh active-account + title slug。 |
| transport | [GitHub fetch](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:92) 经统一出口，尚非 CLI transport | 证明 gh 可以作为独立适配入口；需保留逐请求状态头、身份 env 与统一预算。 |
| 分页与关系 | [paginate](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:163) 与 [parent/sub/blocked_by/blocking](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:382) | 本仓覆盖更广；不能为贴近参考而缩成一层 map 和单页 blocked_by。 |
| 缓存与恢复 | [ProjectStore](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/store.ts:87) 临时文件 rename；验证器在独立出口存储 | 参考无恢复方案，不能解决 v2 指出的内容与 ETag 提交边界。 |
| 读取与通知 | [Issue detail](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:966) 仍有按需 notes/links 内联等待；[SSE](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:524) 已有 | 借读取与采集分开；无需把 SSE 换成 1.5 秒整图轮询。 |
| 后台维护 | [scheduler](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/scheduler.ts:122) 与订阅关联 | 两者都不能凭现有机制证明关窗后关注项目校准；需按 v2 建独立维护范围。 |
| 本机信任 | [Host/Origin 与代理检查](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:470) 已有 | 参考的 localhost 绑定不能替换本仓来源检查。 |

## 10. 取长补短的建议与适用前提

1. **保留 Node，提炼 transport 无关的领域入口。** 让归一化实体进入 Frontier、依赖派生、Graph 与诊断纯函数，CLI 和 API 共用规则。适用前提是先保留本仓的实体身份、归属/阻塞区分与远端状态来源；不要迁移 Go 服务或强制中转 Markdown。
2. **把 gh/glab 集成为受控适配器。** 可学脚本“上游入口窄、文件读取器不懂 token”，但 Node 必须拥有身份 env、超时/取消、输出上限、每页准入、状态头和错误分类。不能照搬无限 `--paginate` 后把整次命令算一次请求，也不能让适配器自建不透明缓存。
3. **把已应用版本推进放到成功提交之后。** 本地 UI 用 revision，内容、完整度、检查时间与验证器用可恢复提交；失败保留旧内容并保留重试资格。适用于本地文件和上游同步，不取决于最终选择 JSON 还是 SQLite。该参考只能提供问题样本，未提供实现答案。
4. **学壳的替换能力，重建服务生命周期。** 静态资源固定随版本发布；WebView2 失败可转浏览器；托盘/Hub 持有服务，窗口不拥有同步循环。前提是增加服务发现、单实例复用、显式退出与恢复，不直接复制 app 关窗退出语义。
5. **迁移诊断思路，补充源和范围的诊断。** 文件 lint 的结构化错误与可注入时钟值得保留；额外回答关系是否完整、为何没有刷新、哪页失败、哪个身份/预算受限、最后完整校准何时完成。72 小时认领阈值和 1500ms 文件轮询都是该工具参数，不能当成 GitHub 或 git.51vr.local 官方政策。

这些建议不新增实施授权，也不指定最终周期、容量或并发值。对 github.com，按 v2 保留配额、条件请求与冷却约束；对 git.51vr.local，先核验实例能力与实际等待指令后再选政策。本参考没有 GitLab 路线证据，无法替代该项调查。

## 11. 固定源码索引

正文 S 编号链接均固定到上述 commit；本地链接便于逐项复核。GitHub 页面行范围对应固定源码，未引用可变 main。

| 编号 | 所有者源码与本地位置 |
|---|---|
| S01 | [根许可证][s01] · [本地 LICENSE](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/LICENSE:1) |
| S02 | [技能归属许可证][s02] · [本地 skills/LICENSE](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/skills/LICENSE:1) |
| S03 | [CLI、状态与诊断入口][s03] · [本地 main.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/main.go:31) |
| S04 | [HTTP 全部路由][s04] · [本地 server.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/server.go:17) |
| S05 | [GitHub mirror 全链路][s05] · [本地 wayfinder-pull](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/scripts/wayfinder-pull:19) |
| S06 | [app 服务与回退][s06] · [本地 app.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/app.go:12)；[Windows 窗口][s06w] · [本地 app_windows.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/app_windows.go:17) |
| S07 | [文件加载器][s07] · [本地 load.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/load.go:10) |
| S08 | [状态与 Frontier][s08] · [本地 parse.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/parse.go:10)；[围栏与 Ticket 解析][s08p] · [本地解析](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/parse.go:176) |
| S09 | [Graph DTO、派生及正文][s09] · [本地 server.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/server.go:143) |
| S10 | [本地版本 token][s10] · [本地 server.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/server.go:107) |
| S11 | [界面轮询][s11] · [本地 screens.js](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/web/js/screens.js:21) |
| S12 | [本地项目与 recents][s12] · [本地 project.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/project.go:41) |
| S13 | [内嵌静态资源][s13] · [本地 assets.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/assets.go:11) |
| S14 | [发行归档配置][s14] · [本地 .goreleaser.yaml](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/.goreleaser.yaml:5) |
| S15 | [Lint 规则][s15] · [本地 lint.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/lint.go:24) |
| S16 | [领域测试][s16] · [本地 wayfinder_test.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/wayfinder_test.go:9)；[Markdown 测试][s16m] · [本地 markdown.test.mjs](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/cmd/wayfinder-maps/webtests/markdown.test.mjs:8) |
| S17 | [依赖深度与防环][s17] · [本地 layout.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/layout.go:3)；[测试][s17t] · [本地 layout_test.go](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/internal/wayfinder/layout_test.go:5) |
| S18 | [CI 检查][s18] · [本地 ci.yml](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/.github/workflows/ci.yml:16)；[发行工作流][s18r] · [本地 release.yml](G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps/.github/workflows/release.yml:18) |

[s01]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/LICENSE#L1-L21
[s02]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/skills/LICENSE#L1-L29
[s03]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/main.go#L31-L173
[s04]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L17-L115
[s05]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/scripts/wayfinder-pull#L19-L130
[s06]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/app.go#L12-L47
[s06w]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/app_windows.go#L17-L42
[s07]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/load.go#L10-L42
[s08]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/parse.go#L10-L148
[s08p]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/parse.go#L176-L365
[s09]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L143-L283
[s10]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L107-L139
[s11]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/web/js/screens.js#L21-L68
[s12]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/project.go#L41-L190
[s13]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/assets.go#L11-L40
[s14]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/.goreleaser.yaml#L5-L78
[s15]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/lint.go#L24-L201
[s16]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/wayfinder_test.go#L9-L463
[s16m]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/webtests/markdown.test.mjs#L8-L155
[s17]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/layout.go#L3-L54
[s17t]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/layout_test.go#L5-L50
[s18]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/.github/workflows/ci.yml#L16-L56
[s18r]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/.github/workflows/release.yml#L18-L62
