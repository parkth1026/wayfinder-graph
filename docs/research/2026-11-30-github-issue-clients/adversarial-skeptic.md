# 对抗审查：先证明现有 Node 架构的差距，再决定借鉴顺序

日期：2026-11-30。审查角色：反方，尝试推翻“JitHub → Ship → Gitify 是当前最优阅读组合”。只讨论架构，未实施、未运行产品、未读取用户凭据。项目静态源码基线为 `39e207751181d45aa70c2293c1460fac6bdfcd8d`；下面的本地链接指向本工作区当前文件。

**反方建议：保留现有 Node Hub、身份后端和 Graph；先用实际缺口决定借鉴内容。默认先看 Gitify 的托盘生命周期，再定向看 JitHub 的查询状态与渐进分页；Ship 降为复杂同步确有需求后的参考。** 这反对的是阅读投入的优先级和架构推导顺序。原综述已经明确没有选定 SQLite、桌面框架或重写方案，本审查不将“阅读这些项目”偷换为“已经决定重写”。

仍需并列保留一个强竞争路线：**薄 Electron 壳 + 每账号独立持久 session + WebContentsView 展示 GitHub 页面；Node 继续提供 Graph 和索引。** 如果用户主要追求在线完整查看、接受网页登录及网页加载成本，这可能比补齐自有 reader 更划算。反方不能仅凭“网站缓存不可控”将它排除；但也不能把 Electron 的 session 分区当成 API 身份一致性的证明。

## 按严重性排序的 findings

### P1 F1 先读外部缓存和同步系统，低估了本项目已经实现的统一入口

**证据。** 默认 launcher 已进入 Hub 路径；Hub detached 常驻，同版本健康实例被复用，launcher 随即退出：[launcher.ts:1207](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/launcher/launcher.ts:1207)、[launcher.ts:1217](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/launcher/launcher.ts:1217)、[launcher.ts:1233](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/launcher/launcher.ts:1233)。Hub 对连接独立 spawn 后端并返回 `/c/{connectionId}/`，后端 detached、无控制台：[manager.ts:372](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/lib/manager.ts:372)。代理将连接对应的内部令牌附到请求，并流式透传 SSE：[server.ts:399](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/lib/server.ts:399)、[server.ts:474](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/lib/server.ts:474)。身份目录已以 platform、host、验证过的 identityId 形成：[registry.ts:188](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/registry.ts:188)。这些是静态实现证据，不是本次双账号运行验收。

**攻击。** 用户明确的是启动一次、多个账号可持续使用；没有要求一个 OS 进程。现有“一个 Hub + 多个身份后端”就是必须比较的基线。把它在选型时退回成“每个账号手工启动一个应用”，会人为提高重构的收益。多进程可能增加资源，但也保留身份、故障和同步状态的隔离，不能只按进程数判断好坏。

**对方最强反驳。** Hub 只是统一入口，仍可能有较高常驻成本、启动竞态和多进程升级成本；已有实现不自动值得保留。

**翻转条件与验证。** 在相同账号数和仓库集下，若常驻资源或升级恢复达不到双方约定的上限，且定位到每身份进程重复成本，则支持合并后端；若身份隔离用模块边界即可可靠保留，也会降低合并风险。最少先测 1、2、5 个身份在无窗口时的进程树、RSS、CPU、重复启动、关窗和重启恢复，而不是先讨论 Electron/Tauri 的进程数。

### P1 F2 “完整查看”尚未等价于自有渲染，更不等价于全量离线镜像

**证据。** 现有 reader 将正文 escape 后按段落和换行显示，讨论同样 escape 后加换行：[reader.ts:313](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:313)、[reader.ts:336](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:336)。自有详情类型包含正文、notes、基础关系，但没有显式 timeline、反应、各内容分区完整性等字段：[types.ts:212](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/shared/types.ts:212)。这证明当前 reader 与 GitHub 富内容阅读仍有具体差距；不证明每个 GitHub 功能都必须纳入本期。

**攻击。** API 自有阅读路线需要逐项补 Markdown、链接/图片、长评论、事件和关系导航。单说“Ship 本地读模型完整”不能省掉这些工程。薄壳直接展示 GitHub 页能避开相当一部分呈现和兼容工作；Electron 官方也明确 WebContentsView 可加载远程 URL，session 的 `persist:` partition 可持久保存并隔离页面会话：[WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)、[session.fromPartition](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)。因此，“完整查看，无需离开系统窗口”若可由远程网页满足，不能在架构讨论中提前将其排除。

**对方最强反驳。** 用户同时关心访问效率与缓存；远程页面仍依赖 GitHub，Graph 选择、阅读位置、账号和内容新鲜度也更难统一。自有 reader 能控制首屏、分页和本地内容。

**翻转条件与验证。** 如果用户要求“正文/讨论从本地读、弱网重复打开仍快、内容状态可解释”，自有 reader 优先；如果只是在线窗口内看全内容，网页路线优先进入小样验证。最少选三种真实阅读：复杂 Markdown/图片、超过一页评论、带跨仓关系；分别记录从 Graph 选中到目标内容可读、能否继续站内导航及需要补写的功能。不能把完整离线、全仓预采集、CRUD 当成这组比较的前提。

### P1 F3 网页 session 分区不能单独解决 API 与网页的身份一致性

**证据。** Node 的身份验证会比较实际 `/user` 身份与预期 identityId：[adapters.ts:78](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/adapters.ts:78)。GitHub 官方区分浏览器登录与 API token 认证方式：[GitHub authentication](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github)。Electron 的 partition 是浏览器 session 选择，不承诺对应某个 GitHub API 用户：[session.fromPartition](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)。

**攻击。** `persist:github-A` 这个名字是应用指定的字符串。它可以隔离 A/B 的 cookies，却不能证明该分区登录者就是 Hub 中的 A；API token 失效、网页退出、换号、SSO 授权变化均可能分别发生。Graph 由 A 查询、正文以 B 显示是需要设计的状态，不应被一个“按账号 partition”框覆盖。

**对方最强反驳。** 可清楚展示两种登录状态，首次手动登录并绑定分区；不必打通两个认证体系。在线阅读省掉富文本与 timeline 的开发，足以补偿这点成本。

**判断。** 这个反驳成立的可能性很高。身份双轨是比较成本，不是网页路线的否决理由。若用户接受每账号一次额外网页登录，并且应用能在身份不确定时明确停止自动配对，它可能仍是最省实现的路线。相反，若要求“一次登录即统一所有能力”，网页路线需要额外方案，不能假定 token 可兑换网页会话。

**最少验证。** 两个同 host 账号各有对方不可见的私有 Issue；在切换 Graph 身份、网页退出、token 失效和重启后，验证实际正文身份、提示和恢复路径。记录需要用户额外操作几次。这个结果比选哪套缓存库更能区分两条路线。

### P1 F4 当前长评论路径的约束是工作分解，不只是存储引擎

**证据。** GitHub 评论函数按每页 100 跟随分页并汇总后返回：[github.ts:311](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:311)、[github.ts:161](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:161)。详情端点等待 notes 和 links 后才返回，并在同一个 interactive scope 中执行：[api.ts:974](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:974)。interactive 单工作负载硬上限为 16 个出口请求，超限抛错：[gateway.ts:34](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/gateway.ts:34)、[outlet.ts:178](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/outlet.ts:178)。分页自身达到保护上限会报错，不把截断数据当成功：[github.ts:174](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:174)。

更直接的是，`openReader` 无条件以 `preferFresh:true` 调 `fetchDetail`，绕过其缓存短路；API 包装把这个参数转成 `?refresh=notes`，后端因而重新拉评论、persist，并 await 关系补齐后才返回正文：[reader.ts:13](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:13)、[reader.ts:26](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:26)、[api.ts:142](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/api.ts:142)、[server api.ts:979](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:979)。因此当前打开阅读器的已存正文也会等待这条网络链路；本轮没有测量等待时长。

**攻击。** 即使评论分页没有写 500/5000 的固定业务上限，它仍受整个详情请求预算限制。需要超过 16 次请求的读取无法沿现路径一次成功；实际评论阈值还取决于 links 等额外请求，不能简单承诺“支持 1600 条”。强制刷新也意味着问题不只发生在首次冷读取。更换 SQLite 不会消除这个路径的等待和预算冲突。针对自有 reader，优先应研究“先返回已缓存正文/首段讨论、分页任务继续推进、状态明确”的契约，而非复制完整同步体系。

**对方最强反驳。** 极长讨论可能不是用户主场景；页级 API、任务进度和重试也会增加前端复杂度。

**翻转条件与验证。** 若用户明确所有目标 Issue 远小于一页且可接受冷读等待，先保留当前路径；若长讨论是完整查看的必要场景，则 JitHub 的渐进/完整性接口优先于 Ship 的同步日志阅读。最少使用项目已登记 fixture 或补入 `fixtures/` 的 >16 请求冷详情用例，验证当前错误与缓存后重开；本轮没有执行这个实验。

### P1 F5 已有常驻不等于已有无窗口同步；托盘缺口不要求搬迁同步所有权

**证据。** Hub 和身份后端已经 detached；调度器的消费者是 SSE，最后一个消费者退出会清除定时器：[scheduler.ts:1](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/scheduler.ts:1)、[scheduler.ts:151](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/scheduler.ts:151)。因此“进程仍活着、随时可查询”和“后台持续同步所有账号”是不同服务承诺。对 hub/launcher/release/server 的 `tray|NotifyIcon|托盘` 定向检索没有结果；这只支持本次检索范围内尚无托盘证据。

**攻击。** 最小路径是托盘壳负责打开 Hub、显示服务状态和退出；同步继续归 Node，按用户需要增加显式后台订阅策略。没有必要为保持轮询而永久保留隐藏 renderer。也不能为了满足“常驻”就把所有仓库从无消费者暂停改为永久轮询：那会扩大 API 和资源成本。

**对方最强反驳。** 如果桌面壳始终保留一个窗口，现有 SSE 已能保持同步，改调度策略未必是最小实现。

**翻转条件与验证。** 若只需关闭后再开能服务，现有 idle 策略可保持；若关 UI 后还要及时得知变化，必须定义哪些账号/项目继续同步及新鲜度。最少验证“关最后窗口→上游变化→再开”的数据年龄，并让用户判断是否可接受，再确定后台订阅范围。Gitify 值得借鉴单实例/唤起和电源事件，但不能把它 renderer 轮询的所有权当成 Node 必须学习的架构。

### P2 F6 性能未知不足以否定 Node，也不足以保证 JSON 快照继续够用

**证据。** 项目已有按身份持久快照，正文与 comments 随项目落盘；`persist()` 对整份项目 JSON 同步 stringify/write/rename：[store.ts:87](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/store.ts:87)。出口已有持久配额和 ETag：[api.ts:225](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:225)。Hub 每个被代理请求前还会探测后端 health：[server.ts:380](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/lib/server.ts:380)。性能套件定义了 20 项目、5 窗口、单项目 10000 Issue 与 p95 门槛，但没有覆盖本次方案对比，也没有在本轮运行：[performance.mjs:1](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/acceptance/suites/performance.mjs:1)。

**攻击。** 当前值得测的候选瓶颈已经很具体：冷详情串行等待、整项目同步写、代理前 health 往返、长讨论 DOM。说“本地 SQLite 更快”无法区分这些因素；说“零依赖 Node 所以更轻”同样缺证。网站缓存由 Electron session 管理且可清理，但不能仅凭开启浏览器缓存推导正文/评论在断网重启后可读；它与应用本地实体缓存的验收不同。[Electron session](https://www.electronjs.org/docs/latest/api/session)

**对方最强反驳。** 既然要补完整读模型，趁早选有索引/事务的数据库能减少将来迁移成本。

**翻转条件与验证。** 如果目标规模下同步写盘明显阻塞前台、跨项目搜索需要持久索引，或崩溃恢复确实需要多实体事务，则支持改 SQLite；仍可只替换 Store 边界，不改 Hub/账号拓扑。最少用同一数据规模分解测冷/热详情 p50/p95、event-loop delay、每轮写字节与 API 请求数，再决定。网页路线同步测冷页、暖页、重启暖页；不要拿纯本地缓存命中与远程首次加载作不对称对比。

### P2 F7 JitHub 和 Ship 有价值，但“最优参考”要扣除语言和历史边界的阅读成本

**证据。** JitHub 的 C# 查询服务显式区分 Fresh、CacheFirst、后台刷新，并按账号、方法、路径、表示类型等去重；这是可以提取的接口语义：[固定 GitHubQueryService.cs](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubQueryService.cs#L147-L221)。Ship 固定 README 明确已停止产品开发，正式运行说明要求 Ship Server；客户端的同步协议带 versions/logs：[固定 README](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/README.md)、[WSSyncConnection.m](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/WSSyncConnection.m#L263-L373)。历史直连分支的存在不能被抹去，也未在本轮验证它可运行。

**攻击。** JitHub 跨语言迁移的净价值主要是状态机、键和失败语义，不是照搬服务层。Ship 的 Objective-C/Core Data + 历史服务协议需要理解两个数据边界；当前明确目标还不要求离线写回、冲突协调或多设备同步，它不该默认占据第二阅读位。这里的“成本更高”是技术语境差异的推断，没有测量阅读工时；不是“旧项目所以架构无价值”。

**对方最强反驳。** 好架构的阅读收益可以远高于实现差异；Ship 对删除传播、完整时间线、同步版本的处理能提前避坑。

**翻转条件与验证。** 当具体需求出现“删除/编辑可靠增量传播、全量离线读、写回队列、多设备同步”，Ship 上升优先级。当前先给阅读设边界：JitHub 只读查询结果状态、账号键与分页接口；Ship 只读一个问题的端到端路径。每段阅读都要回答本项目哪个缺口、改哪个边界；答不出则停止扩读。

## 最强具体替代路线与代价

| 路线 | 变更范围 | 运维/同步与账号代价 | 可逆性与适用条件 |
| --- | --- | --- | --- |
| A 保留 Node，补自有 reader，薄托盘壳 | 详情协议、富文本/讨论呈现、页级任务、后台订阅策略；按测量决定是否改 Store | 延续现有 API 身份与缓存；新增内容完整性/刷新维护。无需先引入云服务 | 高：壳、Reader、Store 可分别替换。用户要求缓存可控、Graph 与正文统一、弱网可用时优先 |
| B 保留 Node/Graph，薄 Electron 壳内展示 GitHub 网页 | 远程页面容器、账号 session 绑定、导航/窗口/下载及生命周期边界 | 两套认证需分别可见；页面请求/缓存不属于 Node 调度；Electron 发布与更新成本新增。富内容兼容实现减少 | 高到中：远程 reader 可换自有 reader；网页 cookies 与 Node 缓存分开处置。在线看全内容优先、接受额外登录时优先 |
| C 进一步合并身份后端或替换存储 | 身份上下文、出口、缓存/游标、迁移与恢复；存储和进程拓扑应分开决策 | 减少重复资源的可能收益，与隔离、迁移、恢复风险交换 | 中到低：全迁移回退成本高。只有实测资源/查询瓶颈或新增事务需求触发，不由“一个服务”字面触发 |

路线 B 的远程内容应保持与本地特权能力分离；Electron 官方明确建议远程内容禁用 Node integration 并使用上下文隔离、沙箱、导航等边界。这是选择该实现时已有的工程成本，不是要求用户额外走审批流程。[Electron security](https://www.electronjs.org/docs/latest/tutorial/security)

**条件式排序：** 目前默认 A；若“完整”允许在线 GitHub 页且不要求本地内容延迟/缓存承诺，则 B 与 A 并列，先用一个小样判胜；C 暂不启动。不能声称 A 已被证明最快或总工时最低。A 与 B 都能继续复用 Node Hub，真正分歧是正文阅读的数据与认证所有权，不是 Node 对 Electron。

## 最少可区分证据与下一步

1. **完整阅读边界。** 对一张复杂 Issue 标出必须站内呈现的内容：正文、全部评论、事件、关系、图片；把写回、离线及全仓预取独立标为是否需要。由这个结果决定网页可否作为正式 reader。
2. **双账号身份实验。** 使用两个同 host、权限不同账号，验证 A 的 Graph 与 B 的网页不会静默混用；分别使 token/cookie 失效并重启，记录恢复操作数。它决定路线 B 的省实现收益是否被双轨认证抵消。
3. **一个性能对比。** 同 Issue、同网络、同机器，分别测冷读、暖读、重启暖读和切换身份；报告内容首屏、全部评论可达耗时、API/网页请求、RSS。另采现有 Node 的代理/写盘/渲染分段时间，只有定位到持久化瓶颈才比较 SQLite。
4. **一个无窗口实验。** 关最后窗口后发生上游变化，再开观察数据年龄；决定“常驻”究竟需要仅服务可用，还是持续刷新。再选择后台项目集与预算。

这些动作是后续建议，本轮均未执行。若新增或改用测试输入，遵守 [fixtures 规范](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/docs/agents/fixtures.md:1)，从 `fixtures/index.mjs` 取独立副本；不在研究目录复制第二份 Issue 数据。

## 本轮证据与限制

已读 AGENTS、GLOSSARY、综述及各分报告，定向追踪 Hub/launcher、身份目录、Store、出口/配额、调度、GitHub 评论和 reader。外部关键约束只使用官方文档或固定 SHA 官方源码；现有报告的动态维护时间不作为本次反方结论的必要前提。没有候选运行、登录、多账号、性能或安全验收；没有改动程序、fixture、共享研究索引或 README。本报告的 findings 是架构推荐可被推翻的条件，不是运行故障已复现的宣告。
