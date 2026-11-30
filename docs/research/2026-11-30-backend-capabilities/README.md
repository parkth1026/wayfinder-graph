# 三个参考仓库的后端能力：怎样取长补短

2026-11-30 · [后端与软件架构地图](https://github.com/parkth1026/wayfinder-graph/issues/13) · [本次研究问题](https://github.com/parkth1026/wayfinder-graph/issues/23)

**结论：保留现有 Node 基础，优先学习 Kaneo 的应用契约与可恢复导入，gh-dash 的查询/任务组织，wayfinder-maps 的纯领域内核与采集/读取分离。三个项目都只能提供局部机制，不能证明已经覆盖本产品全部目标。**

这次不是按依赖清单选框架，而是逐条读调用链：启动、身份、请求、分页、提交、通知、错误与测试断言。三个独立研究角色分别深读各仓，主审复核关键链路并对照本仓。未安装、运行或修改参考项目，未连接账号、数据库或内网；源码存在实现不等于真实运行验收。

## 阅读入口与固定版本

| 仓库 | 固定本地 HEAD | 提交时间（香港时间） | 深读报告 |
|---|---|---|---|
| `dlvhdr/gh-dash` | `90bfd6865347efa5a23922c38289dddb2fcd11f3` | 2026-11-21 16:08 | [数据层、CLI与任务](./gh-dash.md) |
| `usekaneo/kaneo` | `8f71e6468b6499f80f7aa07fce31df70b75a2e79` | 2026-11-30 01:22 | [API、集成、事务与事件](./kaneo.md) |
| `rengwu/wayfinder-maps` | `c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0` | 2026-10-06 16:49 | [本地服务、采集与领域规则](./wayfinder-maps.md) |

[本仓现状对照](./current-backend.md)固定到 `3b6e834ab56657293986c0685606b9a7092ac4a1`；[完整方案 v2](../2026-11-30-sync-policy/proposal-v2.md)仍是提案。三个参考仓的本地工作区开始时干净，固定提交也已通过 `gh api repos/.../commits/{sha}` 核验存在；不声称检查的是其未来最新版本。关键证据都附文件与行号，见各篇来源索引。[验证范围](./verification.md)

## 1. 先分清三者的真实角色

| 维度 | gh-dash | Kaneo | wayfinder-maps |
|---|---|---|---|
| 本质 | Go TUI 内的数据层与操作任务；不是供浏览器使用的业务后端 | 自有任务/项目系统的 Hono API、PostgreSQL及平台集成 | Go 本地文件阅读服务 + 独立 GitHub 采集脚本 |
| 事实来源 | GitHub查询结果与当前TUI会话 | 本地任务数据库为产品事实；外部平台通过映射集成 | `.plan` 文件；脚本将GitHub内容转换为文件 |
| 读取上游 | 多数读取用go-gh Go库直连HTTP | GitHub/GitLab SDK与平台API | Bash通过 `gh api` 拉取；HTTP服务本身不拉GitHub |
| CLI写入 | 多种操作调用gh子进程 | 服务端集成代码写平台API | 未发现Issue/评论/关系写入 |
| 完整评论 | Issue固定last15，无评论ID/分页 | 本地activity与外部评论映射；既有外部评论编辑/删除不是完整收敛链 | open票不导入评论；closed评论拼入Answer而非结构化评论模型 |
| 多账号含义 | 当前gh环境和单例客户端，没有逐窗口远端身份隔离 | 应用登录/工作区授权 + 项目平台集成；不等于个人桌面的多个远端账号槽 | 调用时gh身份；本地目录不按远端身份隔离 |
| 同步可靠性 | 按视图取页、会话富化与定时刷新 | GitHub导入有持久检查点与待通知队列；普通事件和GitLab路径保证不同 | 人工重建文件目录，缺持续同步与原子发布 |
| 对外/共享契约 | TUI消息与内部数据类型 | 请求/响应schema、typed client、OpenAPI及多个调用入口 | CLI和HTTP共用领域函数，Graph DTO与静态资源分离 |
| 生命周期 | TUI退出结束工作；pprof监听不是业务服务 | API服务，持久数据库；Redis为可选跨实例投递 | WebView壳或本地浏览器服务；不具备托盘监督/多账号后台承诺 |

上表是静态能力摘要；“未发现”范围与例外见单仓报告，不能解释为项目在任何未来版本都不支持。三者用途不同，没有用功能数或star数判高下。

## 2. gh-dash：借查询组织和结果代次，不照搬缓存与写入结果语义

### 值得提取

- **列表和详情按需分层。** PR先取摘要，选中后富化；避免打开列表就加载全部长正文与评论。我们的正文、评论、关系同样可分层交付，但需要明确各层完整度。
- **显式持有分页。** 应用保留cursor/PageInfo，用户继续读取时再取下一页；可映射到Node每页准入与优先级，不把一次任务当一个上游请求。
- **结果代次与目标检查。** section用TaskId丢弃旧列表结果，富化结果检查当前URL；适合补强跨窗口、换项目、换身份时的过期结果保护。
- **操作适配层。** 自有输入和gh命令通过统一任务对象连接，说明UI、操作意图与进程执行可以分层；可借结构，重新定义权威结果。

证据：[Issue查询与分页](https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/issueapi.go#L108-L151)、[客户端与PR富化](https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi.go#L486-L602)，具体任务与消息链见[深读报告](./gh-dash.md#3-三条实际端到端调用链)。

### 必须补足

它没有证明本产品所需的长驻持久实体缓存、多账号、GitLab与完整关系覆盖。Issue评论固定last15，模型不含稳定评论ID；PR富化也有多种连接截取上限。`cachedClient`虽有清理函数，但没有参与实际生产查询，不能据名字证明缓存刷新。

更重要的是，任务错误与本地更新消息没有在所有写路径上严格分开；静态链存在远端失败但仍修改本地显示的可能。迁移时必须让结果区分成功、失败、结果未知；成功读取权威远端ID和内容，不能直接用本地时间伪造已同步评论。[评论模型](https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/issueapi.go#L17-L46)、[完整证据与静态反例](./gh-dash.md)

**对CLI偏好的启发：** 它的读取主要是go-gh库，写入多用gh进程，凭据回退又可能派生gh；这三种路径要分清。它不是“所有请求经CLI”的性能先例。我们继续优先gh/glab，逐页进程与受控批量仍需自己的测量。

## 3. Kaneo：最值得参考应用后端工程，但要逐条辨认可靠性

### API与领域契约

Hono路由使用schema并调用controller；授权在后端，Web通过typed client和query层消费同一服务。适合学习的是**请求有运行时校验、响应有明确schema/类型契约、行为在应用服务、多个入口共享契约**。声明响应schema不等于每个controller返回值都经过深度运行时校验。不需要因此将现有Node原生HTTP整体换成Hono，或为个人多账号引入完整组织/workspace模型。详见[路由与权限链](./kaneo.md)。

### GitHub导入是一条具体可学习的恢复链

它先在事务外取页，再验证项目/集成仍有效，在同一事务中应用数据、保存分页状态和pendingNotifications；之后交付通知，再记录ack，队列没排空不推进下一页。交付成功但ack失败允许重复，不能称恰好一次。

这对我们最直接的价值是：**外部请求先取得候选结果，提交时再校验身份/配置代次；内容、检查点与后续工作应属于同一恢复边界。** 我们还要将ETag与对应表示纳入这个边界，不能只搬分页状态。

证据：[取页后事务提交](https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L180-L293)、[交付后ack](https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/publish-import-notifications.ts#L7-L46)。

### 不可泛化的部分

- 普通 `publishEvent()` 默认走内存EventEmitter，不是持久事件总线。`afterCommit`的内存effects数组也不是outbox。[事件实现](https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/events/index.ts#L1-L67)
- `requireDelivery`等到的是广播适配器handoff，不能推导浏览器已收到或每个客户端已处理。[广播边界](https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L945-L968)
- GitLab导入仍有只取opened、页数上限、评论冲突时不更新等边界；GitHub导入/created事件也没有提供外部评论编辑删除的完整收敛。
- 本地事务不能包住远端创建：外部Issue成功而本地关联尚未保存时仍有崩溃窗口。锁/lease防并行，不等于远端幂等。

因此，不建议把所有前端刷新都升级为持久消息系统。我们可以继续用SSE做失效提示，重连按已提交revision补读；只有确实不可丢的后台副作用才需要持久待处理队列。这里是针对本产品的取舍建议，仍需在恢复契约中确认。

## 4. wayfinder-maps：借纯领域内核和读模型边界，保留本仓更强的运行基础

### 值得提取

`internal/wayfinder`将Load、Parse、Derive、Frontier、Layers与Lint分开；CLI与HTTP共用领域入口。诊断有级别与来源位置，时钟可注入，坏图与悬空关系不靠UI临时猜测。[领域读取](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/load.go#L10-L42)、[独立诊断](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/lint.go#L24-L72)

HTTP只交付本地读模型，采集入口另行负责远端；Graph DTO与静态壳分离，窗口壳失败可回退浏览器。这些是适合Node保留/提炼的职责边界。[HTTP与图版本](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L40-L152)

迁移时直接让归一化平台实体进入纯领域函数，不需要先把API JSON转成Markdown再读回来。原生tracker状态、产品Wayfinder语义与关系证据也不能混成一个字段；具体Frontier规则仍受本产品领域决策约束。

### 需要避开的简化

脚本只处理根的直属子事项与有限关系，子事项的多页JSON处理和依赖分页有静态风险；输出目录只按标题slug命名，不能承担身份隔离。它先删旧目录再逐票请求，失败会留下半成品，不是原子快照发布。[采集脚本](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/scripts/wayfinder-pull#L27-L95)

UI还存在先推进版本token、再读取图数据的失败窗口；本地mtime/数量不是强版本。窗口关闭退出与1.5秒整图轮询，也不能替代托盘维护和本仓已有SSE。应借模块边界，保留Hub、身份目录、网关与持久revision。[完整链路和反例](./wayfinder-maps.md)

## 5. 对当前方案最有价值的补强

以下是研究建议，尚未代替grilling或授权实现。

| 优先讨论的契约 | 取长来源 | 在本仓怎样体现 | 需要验证的区别 |
|---|---|---|---|
| 保留远端实体身份与来源 | Kaneo external_link/activity映射，同时吸取gh-dash截取模型的限制 | Issue、评论、关系保留provider/host/project/远端ID或稳定URL、更新时间与完整度；不再只存评论作者/正文/创建时间 | 编辑旧评论、删后重建、跨仓相同编号、账号切换都不串用 |
| 一致提交与恢复 | Kaneo GitHub导入检查点；避开wayfinder-pull重建和版本提前确认 | 内容、集合检查点、验证器与恢复元数据一起提交；不强制数据库迁移 | 200后关系失败/崩溃，再304，不得跳过尚未提交内容 |
| 查询/命令/同步各有契约 | gh-dash任务适配 + Kaneo controller/schema | UI与CLI调用同一应用服务；传输、领域判断和本地状态更新分开 | 失败不会伪装成功；结果未知可恢复确认 |
| 提炼共享的纯领域读模型与诊断 | wayfinder-maps领域内核 | 平台事实进入共用计算，Graph/搜索/CLI复用；保持来源与缺失原因 | 规则改变只改一处；环/悬空/权限未知都有可解释状态 |
| API边界运行时校验 | Kaneo schema/typed client/OpenAPI | 在现有HTTP边界补数据契约；具体库、生成方式后选 | 请求、响应、事件与调用者一致，不只在TS编译时成立 |
| 请求代次与提交后通知 | gh-dash TaskId/URL检查、Kaneo配置复核 | 身份/项目/请求代次贯穿任务，提交后才广播；重连补读revision | 旧请求不会覆盖新写入或其他身份；漏通知仍能恢复 |

## 6. 哪些已有基础应该保留

本仓已有项目发现SWR、精确凭据槽与远端身份核验、Hub/身份后端、双预算池、持久冷却、快照与SSE，不应因看了参考项目就重新做一套。尤其DiscoveryCache已存在，“缓存优先”应统一到Issue详情路径；当前reader仍等待刷新，这才是具体差距。[现状证据](./current-backend.md)

本次新发现的直接前置是**评论模型缺少稳定ID/更新时间**。在这个模型上加评论编辑删除、增量合并或幂等确认，会先天缺少定位依据。Kaneo的映射模型提供思路，但它本身对外部评论更新也不完整，所以最终合同仍要由我们定义、验证。

## 7. 对 v2 的影响与后续讨论

v2的Node渐进、缓存优先、实例政策与CLI优先方向不变。需要把其已有原则变成更具体的合同：

1. 数据模型先明确远端ID、来源、完整度与权限状态；避免在适配时丢掉后续管理所需的信息。
2. 提交单位不仅有数据和水位，还包括对应验证器、恢复所需状态，以及确实不可丢的后续工作；通知保证要说明终点。
3. 任务成功、失败、未知结果分开；重试、取消和晚到结果都要保持身份与目标一致。
4. 共享领域接口与schema先服务真实UI/CLI，不因参考项目换框架、复制workspace体系或引入Redis。

这些材料补充[写回承诺](https://github.com/parkth1026/wayfinder-graph/issues/18)、[同步恢复](https://github.com/parkth1026/wayfinder-graph/issues/20)、[CLI调度](https://github.com/parkth1026/wayfinder-graph/issues/21)和[服务边界](https://github.com/parkth1026/wayfinder-graph/issues/22)的讨论输入，**不关闭这些决策**。[后台范围与质量目标](https://github.com/parkth1026/wayfinder-graph/issues/14)和[缓存权限](https://github.com/parkth1026/wayfinder-graph/issues/19)仍需用户回答，本轮没有替用户选择。

## 8. 证据边界

单仓报告保留实际入口、2—3条调用链、正面机制、反例、能力矩阵、测试定义与固定源码索引。负面结论仅覆盖所查固定版本与路径；静态可构造风险没有冒充运行复现。三个项目都没有通过本轮调查证明可同时满足Windows托盘、多账号、双平台完整Issue管理、缓存与政策恢复全目标。

本轮不复制参考测试输入，不修改fixtures或产品代码，不启动任何参考服务。后续真实验证仍使用本仓 `fixtures/index.mjs` 标准。公开页面获取有工具侧503/限制，主证据是本地干净的固定Git对象；三个提交的远端存在性已另用gh API核验，文件与行锚按Git对象检查。
