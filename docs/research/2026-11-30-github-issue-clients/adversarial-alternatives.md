# 替代路线对抗审查：先比较增量改造，再决定阅读器边界

日期：2026-11-30。定位：对本目录主报告的独立挑战，不替换既有调查。只读研究；未安装、运行任何上游应用，未读取用户凭据，未实现原型，未改 fixtures。外部事实使用官方文档及固定 SHA 源码；成本排序是工程推断，没有工时或性能测量支持。

## 结论

**最强遗漏不是另一个“全能开源客户端”，而是两条基于现有产品的增量路线：A 保留 Node Hub、按身份 backend 和自有阅读器，补托盘及实际阅读缺口；B 保留同一后端与 Graph，用按账号隔离的 Electron 网页面承接完整在线阅读。** B 有资格与 A 竞争，因为“必须自渲染”“完整离线”“同一 OS 进程”均未确认。B 也没有资格凭内嵌网页直接宣称完成：网站认证、API 身份匹配、长线程、链接导航及延迟仍需实测。

目前更稳妥的默认是 **A**：最大程度复用现有身份与数据边界；**B 是值得先做窄原型的条件竞争者**，可能显著减少追赶 GitHub 详情功能的工作，但没有证据证明它一定更快或更便宜。Fork Gitdeck、Jasper 或跨技术栈客户端，以及为了“一个服务”重写成单 Node 进程，当前没有显示更低的总改造成本。

## 主报告遗漏会怎样改变结论

1. **阅读完整性与渲染所有权混合了。** 主报告正确保留“内嵌 GitHub 能否满足完整查看”为待定，但 Jasper 建议又写“不要把 Issue 详情交回远程网页作为完整阅读方案”。这是未经确认的路线排除。应改成条件判断：若用户接受在线网站阅读，网页可以是正式详情面；若要求受控本地详情、离线或数据接口完整性，网页不够。Jasper 已证明存在 BrowserView→`html_url` 的实现路径；它没有证明多账号隔离或本地完整库。[Jasper 固定源码](https://github.com/jasperapp/jasper/blob/a7cbefefaa79dd764099217a3946b8210423b0ed/src/Renderer/Fragment/Browser/BrowserLoadFragment.tsx#L162-L190)
2. **研究对象的先进机制不等于本项目的缺口。** 当前 `launcher/launcher.ts` 已复用或 detached 启动 Hub；`hub/hub.ts` 明确承担连接管理、反代与 backend spawn；`server/lib/registry.ts` 已按已验证 identityId 分目录。因此先盘点实际差距，再读 Gitify 生命周期、JitHub 缓存状态、必要时 Ship 同步，比把三个项目作为架构重建清单更准确。本项来自本次工作区源码静态检查，不是运行验收。
3. **后台存活与后台刷新不同。** 当前 `server/lib/scheduler.ts` 的 `unsubscribe()` 会在最后一个 SSE 订阅断开时清除 timer，进入 no-consumer idle。A/B 加托盘都不能自动改变这一点。若“持续提供服务”仅指随时打开可用，可以保留该策略；若指关窗持续同步，则需要单独修改调度契约、预算及恢复行为。不能用保留隐藏 renderer 假装已得到独立同步宿主。

支持方将阅读顺序收敛为“现有 gap → Gitify → JitHub 定向精读 → Ship 条件参考”，与本审查不冲突。争议仍是 B 是否保留为正式候选，而非是否允许继续借鉴缓存机制。

## 四条路线放到同一基线上

下表“低/中/高”为相对现有仓库的改动面判断，不是交付估算。所有路线都仍需决定写回范围及关窗刷新承诺。

| 路线 | 对已知目标的覆盖 | 改造成本与关键未知 | 长期依赖 | 可逆性 |
|---|---|---|---|---|
| **A：现有 Node Hub + 每身份 backend + 托盘入口 + 增量完善自有 reader** | 复用统一入口、身份隔离、Graph、API 数据和已有缓存；托盘与阅读缺口需补 | 当前最小的后端迁移面；详情评论/事件/关系还缺多少，须对现有 reader 逐项盘点；关窗同步需另定 | 继续跟随 GitHub API 与自有渲染；托盘框架选择仍开放 | 高：桌面入口可独立撤换，浏览器入口与后端可保留 |
| **B：同一后端/Graph + 薄 Electron 壳 + 每账号 WebContentsView** | 在线正文、评论、网站现有功能可交给 GitHub；托盘与会话机制有官方 API；多账号正确路由未验收 | 减少自行重做详情功能；新增网站登录、身份绑定、导航及安全边界；不消除后端关系采集和缓存工作 | GitHub 网站可用性/登录策略、Electron 更新；若做 DOM 注入则额外依赖页面结构 | 较高：保留 URL 导航契约，日后逐项替换为自有 reader；不要让 Graph 依赖网页 DOM |
| C：fork 现成客户端（重点检验 Gitdeck/Jasper） | 两者分别接近 Node 架构、网页阅读，但均未现成覆盖整组目标 | 仍需迁移 Wayfinder 关系视图、身份边界；Gitdeck 仍缺完整详情，Jasper 仍缺多账号并行服务与托盘；未显示比 A/B 更省 | 新增上游分叉、UI/数据迁移与维护负担 | 较低：迁移越深越难退出 |
| D：统一一个 Node 进程，承载所有账号上下文 | 可以统一宿主；不会自动得到托盘、详情完整性、正确缓存或账号权限隔离 | 要拆解现有一身份一 backend 的上下文与生命周期；能否减少实际资源消耗未知；账号故障隔离变化需验证 | 自建账号级调度、状态与错误隔离；仍依赖 API | 中低：需迁移服务所有权；只有实测多进程开销构成瓶颈才有明确收益 |

“一个用户可启动的产品”与“一个 OS 进程”不同。Electron 本身是 main/renderer 多进程架构，不能把 B 宣传为单进程解法。[Electron Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model)

## 最强挑战者 B：为什么值得比较，为什么可能失败

### 官方能力支持到哪里

- Electron `WebContentsView` 能把独立网页放进应用窗口；它由 main 进程布局，并非 DOM iframe。普通 iframe 能否嵌入还取决于目标站 CSP，不能从“浏览器能打开 GitHub”推导本地网页 iframe 可用。本次没有测 GitHub 响应头，也不以 iframe 为路线成立前提。[Web Embeds](https://www.electronjs.org/docs/latest/tutorial/web-embeds)、[WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)
- `session.fromPartition()` 支持独立 Session；`persist:` 前缀表示持久化，相同 partition 共享 Session，空值使用默认 Session。`WebPreferences` 可指定 session/partition。因此按稳定 host+identity 绑定不同 partition 有明确机制依据，但仍须由产品确认页面登录的是预期用户；字符串隔离不会自动校验用户。[session](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)、[WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences)
- 官方有 main 进程 `Tray`；订阅 `window-all-closed` 后可自行控制是否退出。这支持一启动、关闭窗口后留托盘的产品形态，不证明休眠恢复、崩溃重启或数据刷新已实现。[Tray](https://www.electronjs.org/docs/latest/api/tray)、[app 生命周期](https://www.electronjs.org/docs/latest/api/app#event-window-all-closed)
- 新方案应评估 WebContentsView，而非直接复制 Jasper 的旧 BrowserView 或使用 `<webview>` 标签。官方当前不推荐 `<webview>`，并要求隔离远程内容：关闭 Node integration、开启 context isolation，控制权限、导航与新窗口；不能向 GitHub 页面开放本地 backend 的任意控制能力。[Web Embeds](https://www.electronjs.org/docs/latest/tutorial/web-embeds)、[Security](https://www.electronjs.org/docs/latest/tutorial/security)

这些是平台能力，不是 GitHub 官方对 Electron 内嵌登录、企业 SSO 或所有正文行为的兼容保证。未查到该保证，必须实际验证；也没有依据把所有嵌入式页面一概判定不可用。

### 自我反驳：两个认证链和两个数据世界

**API token 与网站 cookie 是两条认证链。** Graph 从账号 A 的 backend 得到 Issue，并不保证详情 View 已登录 A。GitHub 官方账号切换文档说明网站登录状态保留在相应电脑或浏览器，SSO 也有会话及过期行为；不能把现有 gh/Windows 凭据直接视为 Electron 网站登录。[GitHub 账号切换](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/switching-between-accounts)

B 至少需要 `connection(host, identityId) → 网站 partition` 的明确绑定、可见的当前身份，以及错配/失效时停止展示或请求重新确认登录的行为。Graph 点击、跨仓引用、`target=_blank`、返回导航都必须留在正确 partition；不能因新窗落到默认 Session 而串号。若需要用户每次二次登录或重选账号，所谓一体化的成本优势会迅速消失。这里是方案义务，未实施。

**HTTP cache 不是可控的完整 Issue 库。** Electron Session 的确管理 cookie/cache，提供 HTTP cache 清理接口；这只支持浏览器缓存存在，不保证所有评论、折叠事件、图片、关系都已取得或离线可用。[session cache API](https://www.electronjs.org/docs/latest/api/session#sesclearcache) B 的远程详情仍受 GitHub 页面首字节时间、后续加载和网络影响，不能据此声称达到本地持久 reader 的访问效率。

**网页看得到的数据也不会自动流入 Graph/CLI。** Graph 的归属、阻塞、跨引用和权限状态仍由后端显式采集。若需求是从完整讨论生成 prompt、全文搜索或经本地 API 读取全部评论，B 不能用用户已经打开网页来代替数据获取；仍要构建本地详情链，届时维护两套阅读路径的总成本可能超过 A。应避免通过 DOM 抓取把网页变成隐式数据 API。

B 还可能把网站写操作直接带入应用。用户尚未确认写回范围；必须在产品决策中明确这种行为是否接受。不能因“复用网站免费获得编辑”就把它计为用户已经要求的收益，也不能在需要严格只读时假定隐藏按钮便可可靠约束全部操作。

## Gitdeck：同架构证据确实被低估，但 fork 仍未胜出

固定点：`debba/gitdeck@f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552`，沿用主报告已经固定的版本，不据浮动分支判断。README 说明 Node HTTP backend 代理 REST/GraphQL、磁盘缓存，React SPA 消费本地 API；生产时同一个 Node 进程服务 API 和 SPA。它证明 Node+浏览器形态值得认真考虑，但 Wayfinder 已有此形态，无需 fork 才获得。[固定 README Architecture](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/README.md#architecture)

本次追加读源码而非只看 IssueList：

- `accountStore.ts` 的账户集合与单一 `activeId`、`getActive()`、`setActive()` 表明已登记多个账号；不能单凭账号集合推定所有账号同时采集。[accountStore.ts L241–266](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/server/accountStore.ts#L241-L266)
- `dashboardData.ts` 从 `getActiveAccount()` 解析当前上下文；activate route 设置活动账号后使数据、通知、CI 缓存失效。已查路径偏活动账号切换，不是证明后台持续服务每个账号。[dashboardData.ts](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/server/dashboardData.ts#L61-L84)、[accounts.ts L39–85](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/server/routes/accounts.ts#L39-L85)
- IssueList 仍是 `target="_blank"` 链接；GitHub provider 的已查列表仅映射评论数量。不能当作现成完整阅读基础。未据此断言整个仓库没有其他详情入口。[IssueList.tsx L20–49](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/components/views/IssueList.tsx#L20-L49)、[github.ts](https://github.com/debba/gitdeck/blob/f77bde35427f7de4ae9ecd3e6ae1b0ca0ca7e552/src/server/providers/github.ts#L368-L398)

因此应把 Gitdeck 从“仅反例”提升为**同语言、同服务形态的局部参考**，尤其可比较本地 API、账号 registry、诊断与请求去重；不能提升为更省成本的 fork 首选。Jasper 的网页阅读路径更直接支持 B，但它的单活动账号与生命周期仍需改造，独立薄壳可能比 fork 整个 Jasper 更可控；该成本判断未通过原型测量。

## 什么证据能够翻转选择

以下是下一阶段试验提案，本次没有执行。先由用户给出可接受的阅读延迟、常驻资源预算及离线范围，再按同一阈值比较；不在本研究中编造数字。

| 试验 | 同一输入与观测 | B 获胜或继续的条件 | B 败给 A 的条件 |
|---|---|---|---|
| 边界确认 | 演示 Graph 旁边的真实 GitHub 详情与自有 reader 对照，明确“应用内”、写回、搜索/导出/CLI 所需内容 | 接受网站作为在线详情，离线只要求既有缓存范围 | 要求全部讨论/关系在自有数据模型可查询、可导出或离线；此时 A 是主体，B 最多为补充面 |
| 双账号端到端 | A/B 同 host、各自私有仓库、相同 URL 的不同权限；Graph→详情→跨引用→新窗→关闭重开；核对显示身份 | 所有跳转留在指定 partition；会话恢复可接受；不需把 token 注入网站 | 错账号、默认 partition 泄漏、无法可靠解释网页身份、企业认证阻断或登录负担不可接受 |
| 阅读覆盖 | 用经授权的长评论/折叠事件、图片附件、父子/阻塞/跨仓链接案例，与网站正常浏览对照 | 无需外跳即可完成用户指定的阅读旅程 | 关键内容/导航无法在壳内完成，或必须靠持续 DOM 修补才能勉强工作 |
| 延迟和资源 | 同一机器/网络/账号；冷启、重复打开、账号切换、超长线程；测可读时间、请求数、常驻 CPU/内存，A/B 同阈值 | 网站延迟和壳资源在预算内，省去的自渲染工作构成明确收益 | 网页 TTFB/交互加载频繁超预算；A 的本地详情达到目标，而 B 无法靠少量改动改善 |
| 数据复用 | 从读过的 Issue 生成包含完整讨论的 prompt，并经本地 API/CLI 查询；不借网页 DOM | 所需数据限于现有后端范围，网页仅供人阅读 | 核心任务需要网页独有内容进入本地链，因而仍须实现完整同步/分页与 reader；双链维护收益不足 |
| 后台与故障 | 关窗 30 分钟、断网恢复、休眠恢复、详情 renderer 崩溃、重启；检查 backend 与调度 | 托盘恢复可用；若确认要求关窗刷新则明确实现并验证，与网页存活无关 | 必须依赖隐藏网页持续活跃才能保服务；恢复或账号错误不能被宿主独立处理 |
| 单进程必要性 | 目标账号数下测现有 Hub+N backend 的启动、内存及空闲 CPU | 若现结构在预算内，保留 A/B 的现有隔离 | 只有已证明进程重复成本超预算、且账号上下文重构可解决时，D 才升为优先候选 |

本次没有补入试验数据。将来需要样本时须按仓库统一 fixture 规范登记于 `fixtures/`，运行产物放 `data/`。

## 审查后的建议

先建立现有能力差距表，保留 A 作为低迁移成本基线，保留 B 为最强条件替代。用上述双账号及真实阅读旅程的窄原型决定 B 是否成立，再决定是否投资完整自有详情库。Gitify/JitHub/Ship 继续提供局部机制参考；其排序不能替代 A/B 的产品边界与成本比较。现有证据不足以支持 fork 迁移或单进程重构。

验证记录：读取本仓 AGENTS.md、GLOSSARY.md、主报告、alternatives.md、jasper.md；核对 launcher/Hub/registry/scheduler 当前源码；官方网页搜索后读取 Electron/GitHub 文档；读取固定 Gitdeck 原始源码。仅新增本文件。未运行测试、应用或性能实验；本次文档不改变运行行为。
