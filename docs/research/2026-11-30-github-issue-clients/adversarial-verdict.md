# GitHub Issue 客户端架构推荐的独立裁决

2026-11-30。裁决对象是“JitHub → Ship → Gitify 是否为 Wayfinder Graph 当前最优参考组合”，以及它对架构路线的影响。基于当前工作区源码，HEAD 为 `39e207751181d45aa70c2293c1460fac6bdfcd8d`；先独立建立判据，再对照[反方](adversarial-skeptic.md)、[替代路线](adversarial-alternatives.md)和[支持方](adversarial-defense.md)。没有按人数投票。

**裁决：保留三个项目的局部参考价值，不支持把该组合认定为“对本项目已证实最优”；撤回默认固定的阅读顺序；明确撤回 Jasper 分报告对内嵌网页路线的提前排除。当前优先比较“现有 Node 渐进完善并加托盘”和“同一 Node/Graph 加账号隔离网页阅读”两条路线。直接 fork、统一单进程或整体重写均未取得优先依据。** 这不是选择实施方案，原综述也从未决定重写；“最优”是本轮检验命题，不是原综述已经宣告的结果。

## 裁决采用的目标与判据

已经明确的是：完整在本系统查看 GitHub Issue、无需再跳 GitHub；考虑性能、访问效率与缓存；统一启动后支持多个账号登录；托盘后台持续可用。尚未确认的完整 CRUD、全量离线、必须 API 自渲染、单 OS 进程，不能作为淘汰路线的先验条件。[原目标与边界](README.md#用户已经明确的目标与尚未决定的边界)

| 判据 | 如何判断，而不是按技术名词判断 |
| --- | --- |
| 完整阅读 | 用户指定的正文、讨论、关系等内容能否在系统内到达；失败、未加载和已读完能否区分。范围尚未收敛，不能擅自要求复制 GitHub 全部功能，也不能把显示纯文本称作已满足全部阅读需求。 |
| 多账号服务 | 同 host、权限不同的账号能否分别使用，切换或失效后身份与内容是否一致；统一启动体验与物理进程数分开。 |
| 访问效率 | 冷读、暖读、重启后暖读的首次可读与目标内容可达时间、请求量及资源占用；已有缓存机制与实际快慢分开。 |
| 常驻体验 | 关窗后服务是否可用、再次启动是否复用；关窗是否继续同步及允许的数据年龄需另定。 |
| 总维护负担 | 同时计入自有富内容呈现、认证、关系模型、桌面发布、故障恢复及未来迁移；当前代码改得少只是一个因素。 |

GLOSSARY 将理解归属与依赖、Billboard 和 Graph 定义为本产品能力，因此候选还应保留这些已有价值；GitLab 是否必须同时保留在本轮目标内需要明确，不能凭一个 GitHub 客户端功能多就把迁移它们的成本记成零。[产品定义](../../../GLOSSARY.md)

## 现有源码改变了哪些判断

现有产品已有统一 Hub、身份后端与浏览器入口。launcher 会复用或 detached 启动 Hub；Hub 为连接启动独立、无控制台的 backend。身份目录、内存实体和 JSON 持久快照已经存在。因此，不能把基线描述成“每个账号手动启动一个应用”，也不能把“统一一个服务”直接推导成重做所有身份上下文。[launcher.ts:1217](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/launcher/launcher.ts:1217)、[manager.ts:372](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/hub/lib/manager.ts:372)、[store.ts:1](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/store.ts:1)

但保留 Node 也不是只加一个托盘图标就完成。当前正文和评论是转义文本加换行；这与现代 GitHub 页面的内容呈现有实质差距，具体应补多少取决于用户的“完整”清单。[reader.ts:313](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:313)

性能问题已有比“换数据库”更具体的调查入口：正常 `openReader()` 强制 `preferFresh:true`，桥接为 `?refresh=notes`，服务端读取全部评论并持久化，再等待关系补齐才返回正文。即使正文在本地，正常打开路径仍可能等待上游；这证明请求依赖关系，**没有证明实际慢了多少**。对自有 reader，应先验证是否需要把缓存正文呈现与评论/关系刷新分开，再判断存储是否构成瓶颈。[reader.ts:21](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/reader.ts:21)、[api.ts:140](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/web-src/api.ts:140)、[后端 api.ts:974](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/api.ts:974)

长讨论还存在正确性边界：评论分页汇总与关系读取处在同一 interactive scope，而该 scope 最多允许 16 次出口请求；超过时拒绝。因此，需要更多请求的冷详情不能沿当前单次请求路径成功。不能把它简化成“支持 1600 条评论”，因为关系等也共享预算。另一方面，分页本身在超过 400 页时抛错，不能指责当前代码把该上限静默伪装为完整。换 SQLite 不会改变这两个请求契约。[github.ts:311](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:311)、[gateway.ts:34](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/gateway.ts:34)、[outlet.ts:178](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/outlet.ts:178)、[github.ts:174](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/github.ts:174)

后台进程存活已经有基础，后台同步仍按 SSE 消费者控制，最后窗口断开后停止定时轮询。加托盘或换 Electron/Tauri 都不会自动改变这个语义。若用户只要随时可打开服务，这未必失败；若需要关窗仍同步，就须确定后台账号/项目集、刷新目标及请求预算。[scheduler.ts:1](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/scheduler.ts:1)、[scheduler.ts:151](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/scheduler.ts:151)

## 对原推荐逐项裁决

| 原推荐内容 | 裁决及理由 |
| --- | --- |
| JitHub 的账号键、缓存与完整性状态 | **保留，改为针对缺口精读。** 对当前阻塞详情与长讨论工作分解有具体参考价值；账号分区和缓存并非本仓从零缺失。借鉴接口语义不要求采用 WinUI、SQLite 或全部枚举。[固定查询服务](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubQueryService.cs#L147-L221) |
| Ship 的本地 Issue/评论/事件读模型与同步 | **保留，降为条件参考。** 当决定自有 timeline、可靠编辑/删除传播或复杂本地读模型时再读；当前不需要因为历史客户端的完整数据链就先学习整套服务协议。[固定本地读路径](https://github.com/realartists/shiphub-cocoa/blob/33e62ab5ff2f180183be95a649f8cdd01ffa6138/ShipHub/DataStore.m#L1743-L1776) |
| Gitify 的托盘、单实例、唤起与账号行为 | **保留，当前较直接。** 看用户行为和生命周期边界，不把 renderer 轮询所有权搬回已经后端调度的 Node 系统。[固定窗口行为](https://github.com/gitify-app/gitify/blob/26781de84641e7ac741b9fd6bd0e254e83c3a68c/src/main/config.ts#L60-L74) |
| JitHub → Ship → Gitify 为固定优先顺序 | **撤回“最优”及固定次序。** 改为现有差距盘点在先；托盘问题读 Gitify，详情工作分解读 JitHub，复杂本地同步问题才读 Ship。两项前后取决于最先要解决的体验缺口。 |
| Jasper 式网页阅读只可作反例 | **撤回路线排除。** 它是正式竞争路线；现有 Jasper 的单活动账号、无独立多账号常驻证据仍应保留。 |
| 原调查已经决定重写 | **驳回此项指控。** README 明确只是参考阅读顺序，并未选定数据库、框架或重写。研究排序有偏差，不等于已作实现决策。 |

[Jasper 分报告](jasper.md#对-wayfindergraph-的取用建议设计推论)初轮原文“不要把 Issue 详情交回远程网页作为完整阅读方案”属于**P1 决策建议问题**：它用未确认的渲染所有权淘汰候选，与主综述保留该边界未决直接冲突。它不是 Jasper 使用网页这一源码事实错了，也不是已发布代码缺陷。本轮主代理已将它改为条件判断：需要自有可查询、可导出或明确离线的完整详情模型时，网页不能替代该模型；接受在线应用内网页阅读时，保留为正式方案，验证认证、导航及访问效率。该修正消除提前排除，不证明 B 已获用户接受或性能通过。本裁决代理没有修改共用分报告或索引。

## 路线优先级及翻转条件

**当前架构候选排序为 A、B、直接 fork、整体重写；A 是比较基线，B 必须进入第一轮区分验证。A 的第一位表示当前证据下先从已有产品建立差距与成本，并不表示已证实 A 的总工时或性能优于 B。** 这不是 Node 与 Electron 二选一；B 同样保留 Node 后端。

| 路线 | 当前位置 | 什么条件会改变位置 |
| --- | --- | --- |
| **A 现有 Node/Hub + 自有 reader 渐进完善 + 托盘** | 第一比较基线。已有身份隔离、后台宿主与 Graph，不需先迁移产品；可单独处理详情、存储与托盘。但富内容和完整讨论的实现负担仍未知。 | 用户需要详情与 Graph/prompt/本地 API 一致，或明确的弱网与缓存控制时更强。若补齐实际阅读范围工作远超预期，而在线网页获认可，则让位 B。 |
| **B 现有 Node/Graph + 按账号隔离的内嵌 GitHub 网页** | 最强挑战者，先验证边界和身份，不因“缓存不完全可控”提前淘汰。 | 若在线网站详情被接受，双轨登录与导航可用，访问效率在目标内，而自行补渲染的成本较高，可升第一。若详情必须进入本地数据链、网页认证难以解释或延迟超标，则降为补充入口。 |
| **直接 fork 现有客户端** | 第三。候选的局部强项尚未抵消迁移 Graph、账号和服务能力的成本。 | 只有固定版本的真实旅程证明其覆盖关键需求，且完成缺口与维护分叉的总负担低于 A/B，才升位。不能仅按截图、功能清单或语言相同推定。 |
| **整体重写或为单进程重构所有账号上下文** | 最后；没有已确认要求或测量支撑。 | 目标规模证明当前宿主/存储边界无法满足指标，局部替换也无法合理解决，且新方案已有区分性证据时再考虑。替换 Store 或合并进程仍是不同决定，不应捆绑为重写。 |

Electron 官方已提供加载远程页面的 WebContentsView，以及可持久化的 session partition；这支持 B 的机制可行性，**不保证登录者与 API 账号相同，也不保证 GitHub SSO、页面行为或内容离线兼容**。远程页还须与本地特权隔离；这是 B 的实现成本。[WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)、[session.fromPartition](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)、[远程内容隔离](https://www.electronjs.org/docs/latest/tutorial/security#isolation-for-untrusted-content)

性能比较不能只看数据库。当前 Store 同步 stringify/write 整份项目；它可能在目标规模下成为问题，但网络等待、分页预算、代理与渲染也可能先成为瓶颈。只有分段测量定位后才有更换它的根据。[store.ts:87](G:/GIT/AI_WorkFlow/wayfinder-graph-backend/server/lib/store.ts:87) 同理，GitHub 条件请求的 304 可在正确认证下免主配额，不等于免网络成本或等于整套客户端性能已通过。[GitHub 条件请求](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests)

## 多数意见也可能共同出错的假设

**共同风险一：大家都认为“现有 Node 的改动面小”，进而低估自有阅读器补齐“完整查看”的总工作。** 三份报告都给 A 优先位置，但当前 reader 仅显示转义文本。若实际必读内容集中在图片、复杂 Markdown、折叠事件和现代网站功能，A 的后端迁移小并不代表交付和维护成本小，B 可能更合适。这个结论不靠三人一致解决。

最小区分验证是用户指定一张代表性 Issue，逐项标出“现在必须在系统内看见”的内容，画出 A/B 两条从 Graph 进入、读完并返回的旅程，记录 A 尚需自行提供的内容和 B 的登录/导航动作。若用户明确认可真实 GitHub 页面，且 B 省去大量必要呈现，B 就应先验证；若必须从本地读取完整讨论、生成 prompt 或弱网可读，则 A 的投入有明确价值。不能把这些本地数据要求偷偷作为用户已同意的前提。

**共同风险二：partition 名称等于身份已经绑定。** 它只能选择浏览器会话。最小反例是 Graph 用 A，名为 A 的 partition 实际登录 B；两者都可以各自正常工作而产品整体错配。区分验证必须检查实际身份、权限不同的私有 Issue、跨链接与重启，不只数 Session 对象。

## 最少下一步验证及停止条件

本轮只讨论，以下未执行，也不授权安装、登录或实施：

1. **最关键的下一问是：“从 Graph 打开 Issue 后，在应用窗口内显示 GitHub 原网页，你是否接受它作为正式的完整阅读方式？”** 这是 A/B 优先级的首要分歧。其次才确定关窗后只需服务可用，还是指定账号/项目要继续刷新；用具体阅读旅程与数据年龄说明，而不是先问数据库和框架。
2. **A/B 用同一内容与账号做一个窄对照。** 普通详情加一条跨分页长讨论、复杂正文/图片与跨仓目标；两个同 host、权限不同的账号，覆盖 Graph→详情→链接→返回、关闭重开、token/cookie 分别失效。未来输入必须复用或登记 `fixtures/index.mjs`，所有输入在 `fixtures/`，产物在 `data/`。
3. **先测可读路径，再决定底层调整。** 同机器/网络/内容比较冷读、暖读、重启暖读，记录首段可读、指定内容可达、请求量与常驻资源；A 另分解评论/关系等待和写盘。不能用 A 的暖缓存对 B 的冷网页，或把仅告警的部分内容当成完整可达。
4. **有达标路线就停止扩建。** A 达到目标而存储没有瓶颈，不换库；B 达到阅读、身份及效率目标，就允许选它，不因不拥有全部详情数据否决；两者都失败，再按具体失败评估局部替换或 fork，仍不自动推出整体重写。

以上裁决验证到静态源码与官方机制。没有应用运行、双账号登录、长讨论故障复现、性能、长期托盘或离线验收；没有改程序、fixture、共享 README 或索引。已核实的源码缺口、尚未决定的产品边界和待测性能，在结论中分别处理。
