# Graph 与 Billboard：完整使用旅程的体验差距

最新术语（2026-11-28）：用户将产品关系图视图由 Map 改称 **Graph**。本文早期章节保留当时命名；最新原则以[产品原则](../product/relationship-reading-principles.md)为准。Wayfinder 规划地图、上游标签与源码原名不随本次视图命名迁移。新增交互设计见[首阶段草案第 8 节](../product/2026-11-28-phase1-design-draft.md#8-继续细化billboard-到-graph-的规则)。

- 调研日期：2026-11-28（Asia/Shanghai）。
- 仓库代码基线：`50f0f4e06ea8ead0cc29d1e552dc08a19b36c8e3`；产品版本 `1.3.0`。
- 已确认输入：[产品原则](../product/relationship-reading-principles.md)、[原则决议](https://github.com/parkth1026/wayfinder-graph/issues/10)。
- 当前地图：[Issue 关系理解工具：产品体验与代码设计](https://github.com/parkth1026/wayfinder-graph/issues/1)。CLI 强化保留在另一张地图。
- 本文是源码、真实参考页面与官方实践的对照研究。差距建议、分期与验证任务均非已采纳验收条件。本轮不改产品代码。

## 结论与原则

接受用户对当前 Map 表达的判断：Map 保持主要关系表达，Billboard 补充快速按状态与标签找单子。前一轮 B/C 原型不作为替换地图的产品方向。

当前最重要的差距集中在四条连续路径：**第一次获得并成功使用工具；反复快速找到同一组单子；在列表、地图与正文之间保持同一上下文；准确解释两个平台不同的状态和关系。** 改进不需要以换掉地图为前提。

应先保留已有优势：浏览器连接首屏、多连接身份隔离、项目发现、快照优先、后台复验、全量结果筛选、标签 AND/OR、筛选结果预览与 chip、依赖上下文保留、图缩放平移、关系与来源阅读、跟读返回、外部更新由用户显式加载、诊断与错误恢复。这些不是待新增能力。

## 1. 用户所指 GitHub 功能，本轮实际看到了什么

在用户提供的 [repository Views 新建页面](https://github.com/parkth1026/wayfinder-graph/issues/views/new?visibility=private) 中，以现有登录态只读检查：标题、图标、Private 可见性、描述、Query、作者/标签/项目/里程碑/负责人/类型筛选与排序；View options 提供 **List 与 Board**。Board 还提供字段、按状态分列、泳道及排序配置。只切换未保存草稿的显示方式，没有填写标题、保存视图、拖拽卡片或修改 Issue。

证据：[List/Board 选项截图](./evidence/2026-11-28-journey-review/github-view-options.jpg)、[未保存的 Board 预览](./evidence/2026-11-28-journey-review/github-board-draft.jpg)。截图拍摄时本项目尚未新增本轮的原则和后续决策票，因此其中计数不是调研结束时的 Issue 总数。

这不是只能按 open/closed 分组的旧 Projects 参考。GitHub 在 **2026-11-23** 发布 Issue statuses 与 repository boards 的 public preview，状态可在仓库视图筛选，视图可配置字段、分列与泳道；仍处于预览期。[GitHub 官方发布记录](https://github.blog/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview/)

本轮另以只读 REST 查询当前原型票，返回 `state: open`，同时存在 `status: { category: planned, name: Todo }`。这是本仓库当前能取得更细状态的直接证据，而不是推测所有 GitHub 仓库已开启预览。GitHub 官方说明还区分状态与关闭原因，并存在由分派、关联 PR 触发的状态变化。[GitHub 状态定义](https://docs.github.com/en/enterprise-cloud%40latest/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)

对本产品的启发是：借鉴“稳定的筛选视图 + 可切换表达 + 显式配置”的组织方式。用户明确要求的是 Map 为主、Billboard 补充和状态/tag 快速筛选；完整复制 Board 编辑功能、同步平台私人视图或拖拽写回，均未决定。

## 2. 从开始使用到持续阅读：逐段差距

下表的 P0 表示可能误解事实或核心关系，P1 表示直接影响主要使用旅程，P2 表示在核心旅程成立后增强。优先级是本次研究建议，不用工作量大小替代产品价值判断。

| 旅程 | 已有能力与代码证据 | 仍有的差距 / 待验证问题 | 建议的产品方向与判断依据 |
|---|---|---|---|
| **获得、解压、第一次启动** | [README](../../README.md)说明 ZIP 与双击入口；[launcher](../../launcher/launcher.ts#L1205)默认进入浏览器 hub。本轮 `gh release list` 返回空列表。 | **P1**：这个新仓库缺少可核对的发行入口；README 大量内容面向开发/运维，且部分启动描述落后于 hub 默认路径。不能因此推断已有本地安装不可用。 | 提供一条短路径：拿哪个包、解压后点什么、如何判断成功、怎么回来。首次启动与老用户恢复分开说明，用最新实现校正文档。 |
| **连接平台与身份** | [hub 页面](../../hub/web/index.html#L24)已有浏览器空态；[检测逻辑](../../hub/web/hub.js#L138)支持本机凭据检测、缺凭据引导和重新检测。 | **P1**：`sourceKind`、账号槽、`verifiedFromCache` 等内部术语直接进入引导；没有凭据时给命令，但未形成“工具不存在 / 未登录 / 过期 / 网络失败”的清晰步骤。 | 显示平台、实例、账号、可理解的状态与下一步；高级诊断折叠。保留外部登录与本机凭据边界，给可复制、与实例协议匹配的处置。遵循状态可见、错误恢复与渐进披露。 |
| **粘贴地址并找到目标** | [hub manager](../../hub/lib/manager.ts#L646)解析实例 URL；[项目地址解析](../../server/lib/api.ts#L1082)接受项目路径/URL；已有项目发现与访问核验。 | **P1**：当前项目解析会保留 URL 整段路径，没有将网页 Issue URL 拆成项目 + Issue 焦点；裸主机名也不是合法实例 URL。用户从 GitHub/GitLab 看单子时仍需自己转换输入。 | 可探索粘贴项目或 Issue 链接后解释“将使用哪个平台、身份、项目和焦点”；不静默换身份。无需预先承诺浏览器插件或协议注册。 |
| **首次同步到第一张有用地图** | [首次同步占位](../../web-src/app.ts#L649)已说明分批拉取，完成自动显示；错误与重试已有入口。 | **P1**：当前等待文案主要是“一到两分钟”；“连接成功”和“地图关系可完整理解”仍是不同阶段。是否已拿到部分可读数据、还缺什么，不应只靠等待文字猜。 | 显示真实可取得的阶段与进度，不编造 ETA；已有数据先可读，缺失关系有说明。以“用户找到并理解目标 Map”为旅程终点，不只测交出 URL。 |
| **进入主表达与返回上次工作** | [默认状态](../../web-src/app.ts#L60)当前为 list；有窗口恢复、项目切换和 Map 图入口。 | **P1，待用户取舍**：Map 为主的定位与首次/恢复导航如何协调尚未决定。不能把用户认可地图表达直接等同于“每次启动强制打开全图”。 | 为首次使用、已保存视图、明确深链和返回用户分别设入口优先序；清楚显示“我正在哪张 Map、哪个焦点、哪个视图”。 |
| **快速按状态/tag 找单子** | [筛选模型](../../server/lib/search.ts#L36)已有状态、负责人、类型、Map、blocked、tag 的组合；[筛选对话框](../../web-src/index.html#L56)与[预览](../../web-src/app.ts#L1149)支持 AND/OR、应用前命中数；标签点击可直接筛选。 | **P1**：常用组合仍需反复构造；筛选主要集中在对话框；标签多时缺少检索/选择效率的专门设计。不是“缺筛选功能”。 | Billboard 将高频状态/tag 条件和当前条件显式化，保留 chip、清除和预览；较复杂条件渐进展开。用真实标签规模验证是否需要检索与分组。 |
| **保存、复用和辨认视图** | [sessionStorage](../../web-src/app.ts#L123)保存当前窗口；[本机深链](../../web-src/app.ts#L166)写入项目、view、Issue。 | **P1**：没有命名的 saved view 模型；URL 未编码完整 query/tag/filter/sort；窗口恢复不是可管理、可切换的持久视图。 | 研究“我的待处理、某标签组合、某 Map”是否值得命名/固定；显示条件、作用范围和未保存修改。保存位置、私人与共享范围仍待决定。GitHub Views、GitLab Saved views 是功能对照，不要求先接原生 API。 |
| **同一组工作在 Billboard 与 Map 之间切换** | 现有列表、归属树与图使用同一筛选字段；[图刷新](../../web-src/app.ts#L294)保留依赖解释上下文；选择、滚动、相机和历史已能保存。 | **P1**：没有命名视图的统一上下文；“命中、补充上下文、范围外”虽已有部分提示，仍需要让用户立即区分。切视图是否保留焦点和 Map 范围须有明确规则。 | 保留 Map 主要表达；Billboard 负责找到目标，再定位回图。分别显示命中数量与关系上下文，隐藏不是不存在。返回后保留阅读位置。 |
| **Map 的归属与真实平台关系一致** | GitHub 原生 parent/children 已读取并用于详情；[parseMapIid](../../server/lib/model.ts#L106)和[Map graphScope](../../server/lib/graph.ts#L42)仍按正文 `Part of` 组装归属。 | **P0**：按本仓库 tracker 规范创建的原生子事项，没有相应正文时，可能不进入 Map 子项范围。GitHub 网页与本机图可表达出不同归属。 | 先决定原生关系与约定的兼容/冲突策略，再让树、Map、详情与 Billboard 一致；保留出处。用真实创建方式验证，不要求所有作者为阅读工具重写正文。 |
| **读懂大图与一条具体关系** | [graph](../../web-src/graph.ts#L111)已有确定性分层、全图适配、平移缩放、选节点和来源阅读；用户明确偏好 Map。 | **P1**：自动适配大图会缩小文字；卡片标题两行截断；边本身只有绘制，没有关系详情入口。来源需要进入阅读器，不在图的当前注意点旁。 | 在 Map 内改进焦点强调、局部路径、按需展开与可读标题，保留全图总览；关系详情可通过选边或等价清单触达。具体布局仍做对照，不复用已被拒绝的“用清单替换图”前提。 |
| **阅读正文、讨论与来源** | [reader](../../web-src/reader.ts#L21)已有正文、关系与来源、讨论、跟读、返回和固定交接目标。 | **P1/P2**：[正文渲染](../../web-src/reader.ts#L312)主要按段落转义，Markdown 标题/列表/代码/内部引用缺少平台式结构阅读；[全文查找](../../server/lib/search.ts#L52)不含正文与讨论。 | 优先让常见正文结构可读、Issue 引用可跟读并返回；再按实际需求决定全文/讨论搜索。完整 Markdown 需要安全渲染边界，不把图交互与阅读器割裂重建。 |
| **理解状态、未知与可开展性** | [GitHub 归一](../../server/lib/github.ts#L14)与[通用模型](../../server/lib/model.ts#L122)主要保留 open/closed；[openBlockersOf](../../server/lib/search.ts#L11)只计算可读且 opened 的前置；图已有完整性与复验提示。 | **P0**：新平台工作流状态未进入通用模型；缺失前置不会算入“已知开放 blocker”。`blocked=no` 不能当成业务 ready；图/列表不能由此产生相反暗示。阻塞索引缓存失效也需复现验证。 | 先区分平台开闭状态、平台工作流状态、标签、派生关系判断；保留 unknown、来源与时间。`Todo`、已分派、无已知开放 blocker、可讨论分别有自己的含义。 |
| **外部更新、断网与错误后恢复** | [更新与离线状态](../../web-src/app.ts#L918)已有缓存、自动重连、限流、显式加载更新、保留位置；[hub](../../hub/web/hub.js#L56)已有运行状态；诊断包也已实现。 | **P1/P2**：能力较完整，剩下是让普通用户看懂“数据多久以前、哪些关系仍待复验、现在能做什么”。不能将后台技术状态直接当成用户需要理解的术语。 | 主界面给短结论与一个适当动作，详情再展示技术原因；核验查看/隐藏更新、后台变化及视图计数如何相互影响，保持用户控制。 |
| **窄窗口、键盘与非拖拽路径** | [画布键盘](../../web-src/graph.ts#L417)已有缩放/平移；控件有[焦点样式](../../web-src/styles.css#L51)，关系文字入口已有基础。 | **P1 核心功能 / P2 完整验收**：不能凭这些判定全流程可访问。缩放后的图中文字与目标可能很小；SVG 连线 `aria-hidden`，新增 Board 不能只有拖拽操作。 | 测键盘完整旅程、焦点是否可见、等价关系文字入口、缩放与点击目标、非拖拽替代。保持两种表达互补，不把“有 list”当成 Map 已通过无障碍验证。 |

## 3. GitHub / GitLab 兼容性：用户体验必须一致到哪一层

兼容性应按用户能完成的事情定义，而非控件长得一样。

| 信息 | GitHub 当前证据 | GitLab 官方证据与本地边界 | 建议呈现方式，待确认 |
|---|---|---|---|
| 开闭状态 | open/closed 与关闭原因；当前模型已有基础。 | 基础 open/closed 可作为共同能力。 | 基础筛选始终明确，不冒充完整工作流。 |
| 工作流状态 | 本仓库 REST 已返回 Todo；新状态处于 public preview。 | 自定义工作项 Status 在官方文档中属于 Premium/Ultimate，不能根据 EE 安装或版本号假定可用。 | 有能力时保留原名/来源；没有时显示不支持或未提供，不从负责人猜 In progress。 |
| 标签 | GitHub labels。 | GitLab labels；普通标签与 scoped labels 的能力/语义不能混用。 | tag/标签通用筛选保持可用。项目若用标签表示流程，先明确映射，不把所有标签都当状态。 |
| 保存视图 | 现场可见 Private 与 List/Board；命名、Query、排序等可配置。 | GitLab Saved views 文档涵盖 Free/Premium/Ultimate，18.9 引入；最新文档含 19.6 等后续角色规则。 | 可以先讨论应用自己的视图定义与保存；不依赖两端都开启同一平台 API，不宣称旧版本支持全部新行为。 |
| 看板分列 | GitHub 新 Board 可按状态分列，拖动会写状态。 | GitLab Issue boards 可按标签等组织；具体列表类型受套餐与配置影响。 | 展示分组与业务写入分开设计。状态列来源清晰，无状态项有归处；不自动实现写回。 |
| 归属与阻塞 | 原生 sub-issues 与 dependencies；当前正文兼容存在表达差距。 | 自建实例的层级、原生阻塞权限和数据可读性需实测。 | 保留共同关系语义与原始出处；不支持、未知、不可读和没有关系分别表达。 |

来源：[GitHub Issue statuses](https://docs.github.com/en/enterprise-cloud%40latest/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)、[GitLab Status](https://docs.gitlab.com/user/work_items/status/)、[GitLab Saved views](https://docs.gitlab.com/user/work_items/saved_views/)、[GitLab Issue boards](https://docs.gitlab.com/user/project/issue_board/)。

本轮按自建 GitLab 场景进行本机只读检查，当前执行环境没有找到 `git.51vr.local` 的可用原生 glab 凭据，因此未取到实时 `/version`，没有进行该实例的登录态 UI/API 兼容验收。之前技能材料记载的版本、HTTP 协议及套餐只能作为历史线索；本报告不把它们当成当日实测。当前公开文档也不是所有历史版本的保证。

对于确实使用 HTTP 的实例，[hub 登录提示](../../hub/lib/manager.ts#L707)目前只拼 `glab auth login --hostname`，没有体现协议选择，存在引导适配风险；应核实目标实例协议后再设计准确提示。没有凭据不影响本轮记录兼容目标，也不等于用户电脑从未安装或登录过 glab。

## 4. 与设计原则对照：我们应保持和补齐什么

以下是把原则应用到本仓库的分析，不是设计原则作者对本产品的评审。

- **系统状态可见、错误后可恢复**：保留当前快照/更新/诊断机制；将首次同步、关系复验、无法访问和缺凭据转成用户能行动的说明。[Nielsen 可用性原则](https://www.nngroup.com/articles/ten-usability-heuristics/)
- **识别优于回忆、熟练用户操作更快**：Billboard 减少反复重建条件；常用视图显式命名，当前条件和作用范围可见。两平台保存筛选视图的官方实现提供产品对照，存储方式仍需另定。[GitLab Saved views](https://docs.gitlab.com/user/work_items/saved_views/)
- **一致性与用户控制**：Map、Billboard、详情用相同身份和关系事实；切换表达保留上下文，加载更新仍由用户控制。GitLab 官方也强调在视图间保持筛选范围。[GitLab 18.10 官方产品说明](https://about.gitlab.com/blog/agile-planning-gets-a-boost-from-new-features-in-gitlab-18-10/)
- **渐进披露**：Map 保留全貌与空间关系，按需解释某条边、某个范围和某次筛选；诊断、原始来源和高级条件放在需要时可到达的位置。不是把一切藏进模态框。
- **键盘可操作**：检查“连接 → 选项目 → 筛选 → 进入地图 → 读关系 → 返回”全旅程，不只画布方向键。[WCAG 2.1.1](https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html)
- **目标与焦点可用**：检查画布缩小后的点击目标与焦点。WCAG 2.5.8 的 24×24 CSS px 有间距等例外，不能简化成所有控件一刀切尺寸。[目标尺寸](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)、[焦点不被完全遮挡](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)
- **拖拽有替代操作**：如未来支持 Board 交互，等价操作不应只依赖拖动；本轮尚未确定产品写回能力。[WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html)

## 5. 推荐的讨论与改进顺序

1. **先统一可信事实**：平台开闭/工作流状态、标签、归属、阻塞和 unknown；优先处理原生父子进入 Map 的差距，并复现索引缓存风险。否则 Billboard 再快也可能筛出误导结果。
2. **让第一次成功使用顺畅**：准确的获取/启动说明、浏览器连接引导、目标链接识别、首次同步阶段和第一张有用地图。保留已实现 hub，不重新发明另一套登录流程。
3. **设计 Billboard 与 Map 的连续旅程**：高频条件、视图命名/复用、列表/分组选择、命中与上下文解释、进入图和返回位置。先用真实单子与标签规模比较，再决定是否需要完整 Board 配置。
4. **在原 Map 内提高可读性**：标题可读、焦点和路径、具体关系证据、正文结构与键盘路径。用户反馈优先于上一轮原型偏好。

这四步不是互相隔绝的技术施工阶段；规划中应持续用同一条真实用户旅程检查每个取舍。尚未锁定实现切分或数字验收阈值。

## 6. 建议用来验证的真实任务

| 场景 | 应看到的用户结果 | 主要观察 |
|---|---|---|
| 没用过工具，拿到发行包 | 能识别启动入口、选对平台/身份并找到目标项目。 | 哪一步需要口头解释，错误时是否知道下一步；记录首次得到有用地图的时间，不把后端 health 当成终点。 |
| 从 GitHub 或 GitLab 的 Issue 网页过来 | 能确定项目与焦点，并在 Map 中定位。 | 不要求自己拆 URL；无对应连接、无权限时说明清楚。 |
| 重复查看某状态 + 两个标签的单子 | 组合条件、看命中、返回同一组结果。 | AND/OR、清除、未保存修改及视图作用范围是否易懂；大标签集是否要逐项翻找。 |
| Billboard 找到单子后看 Map，再回来 | 同一身份/项目/筛选下继续，保留选择和位置。 | 命中与补充上下文不混淆，筛掉不等于关系消失。 |
| GitHub Todo / In review 与 GitLab 仅 open/closed + 标签 | 两边都能完成找单子任务，同时看懂不同状态来源。 | 不把缺少工作流字段当作 Backlog 或业务未开始，不将标签静默转换成原生状态。 |
| 原生子事项、跨 Map、未知前置、关闭前置 | Map、列表和详情解释一致。 | 已关闭前置不再表示正在阻塞；未知不进入已确认 ready；同号跨仓不串单。 |
| 读正文与讨论后返回；期间有外部更新 | 保留阅读进度，能够选择何时加载变化。 | 标题/结构可读、链接可跟读、更新不会无提示改变当前决定依据。 |
| 窄窗口与纯键盘完成上述主要操作 | 能找到焦点与操作入口，图之外有等价关系入口。 | 目标尺寸、遮挡、模态返回、画布缩放后可读性；本报告不声称已通过 WCAG。 |

## 7. 地图与证据边界

原则已经记录到本仓库产品文档、Wayfinder 地图决议，以及用户指定技能的本仓库上下文入口。后续开放问题分别在[Billboard 交互设计](https://github.com/parkth1026/wayfinder-graph/issues/11)与[完整使用旅程](https://github.com/parkth1026/wayfinder-graph/issues/12)，并与既有关系语义、原型和路线票连接。本轮仅关闭原则决议，不关闭这些仍需用户取舍的票。

本轮直接检查 GitHub 用户指定页面的 List/Board 选项与草稿预览、只读 REST status 字段，以及当前源码和官方资料；未在 GitHub 保存视图，未更改业务事项状态。没有新做全产品首启实测、竞品用户效率实验、GitLab 实例登录验收或完整无障碍测试。仓库历史测试和 README 里的性能目标不作为本轮运行结果。

相较于前两份研究，本报告新增的是用户认可的 Map 优先前提、GitHub 2026-11-23 新预览能力、Billboard 的产品参照，以及覆盖首次使用到持续阅读的差距地图。原报告与原型继续保留历史证据身份。

## 8. 后续用户决策：层级 Billboard 入口，再进入 Map

补充日期：2026-11-28（Asia/Shanghai）。用户选择从 Billboard 开始：Issue 按已有层级组织，类似可折叠的思维导图；默认优先列出所有根事项，进入一张 Map 后再读其中关系图。这是已确认方向，取代本轮草案里“优先从已有 Issue 进入”的建议。上文未决项中默认入口这一点现已收敛，其余细节继续讨论。

### 是否符合最佳实践

**判断：这是有充分依据的候选设计，值得作为本产品默认旅程；不能仅凭设计原则宣称它已是最优体验。**

GitHub 原生子事项支持嵌套层级，并支持在 Projects 中按父事项组织视图，说明父子归属适合承担工作导航。[GitHub sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)

GitLab 也用 child items 表达层级，但可用的父子类型、嵌套及跨范围能力受版本与套餐约束，不能假设与 GitHub 完全一致，也不能据最新文档声称自建实例已经通过验证。[GitLab child items](https://docs.gitlab.com/user/work_items/child_items/)

默认减少展开内容，给出清楚的下一层入口，符合渐进披露的方向；但用户频繁需要的内容若藏得太深，会增加操作负担。NN/g 对多层披露也强调迷路风险及任务验证。这里是原则应用，不是该机构推荐本产品这一具体方案。[Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)

本产品由此可以形成两种互补表达：Billboard 回答“有哪些目标/事项，属于哪里”；Map 回答“这些事项怎样依赖、阻塞或关联”。父子树不用承担交叉依赖表达，进入 Map 后也保留来处。

### 需要补齐的具体规则（以下为建议，尚未逐项确认）

| 边界 | 建议规则 | 要避免的误解 |
|---|---|---|
| 根项判定 | 按归属层级判定根；已知父项在范围外、不可读或未同步时保留提示/入口，普通无归属事项也可到达。 | “没有 blocker”不等于根项；“没有 wayfinder:map 标签”不等于不显示。 |
| 筛选命中深层子项 | 保留通向命中项的祖先路径，显式区分祖先上下文与命中；给出“展开命中”，恢复原折叠状态的方式。 | 父项没命中就让子项消失；把为导航补入的父项计入命中数。 |
| 展开与进入 | 箭头负责展开/收起；Map 名称或明确入口进入关系图。普通 Issue 有阅读入口。 | 一次点击同时改变折叠与跳转，或必须逐层展开到底才能进入 Map。 |
| 关系全貌 | 进入 Map 后提供该范围的已知可读关系全貌；保留跨 Map 前置、缺失信息与聚焦能力。 | “全部关系”被承诺成跨权限的绝对完整；全图自动缩小导致标题不可读。 |
| 返回 | 返回 Billboard 保留过滤、展开、选中和滚动；Map 自己的相机也保留。 | 每次看完关系又重新找根项。 |
| 数据量与计数 | 根项分页、子项展开分别处理；子项数注明直接/后代、全部/命中及数据完整性。 | 对平铺 Issue 分页后才临时分组，导致根项遗漏或子项数量误导。 |
| 异常结构 | 循环归属、冲突父项、不支持/不可读关系有独立提示与可达入口。 | 所有无法挂树的事项被静默隐藏。 |

### 当前代码已有基础，但尚未实现这个完整方向

[renderTree](../../web-src/app.ts#L514) 已有 Map 分组、收折和“归属上下文不计入命中”，值得复用。它当前按 `mapIid` 分组，并非递归父子层级；[默认 collapsed](../../web-src/app.ts#L69) 为空，初始展开。分组子项取当前 `issues.items`，而[searchResponse](../../server/lib/search.ts#L147) 对平铺命中分页，所以当前组内子项计数不是完整后代数。不能把这次方向简化为切换默认 tab 或改一个折叠开关。

设计方向是先形成一致的归属解释，再给 Billboard 根项集合、祖先路径和展开内容；Map 与阅读器复用同一关系事实。具体接口、按需加载与缓存策略留待代码设计票，不在本轮实现。

更新后的首阶段草案见[产品与代码方向](../product/2026-11-28-phase1-design-draft.md)及[阅读任务对照](./2026-11-28-reading-task-baseline.md)。

## 9. Graph 命名、平台表达与既有代码复核

补充日期：2026-11-28（Asia/Shanghai）；代码基线仍为 `50f0f4e06ea8ead0cc29d1e552dc08a19b36c8e3`。用户已确认产品关系视图名为 Graph；GitHub 用原生关系，GitLab 面向通常无付费会员的使用场景，保留 relation 加正文约定；Graph 默认目标范围全貌加直接外部关系，更远依赖按需展开。Wayfinder 规划地图、原始文档和现有技术字段保留其命名语境。

### 用户指出的 GitLab 兼容已经有实现

这不是从零新增一套解析器。只读核对结果：

| 内容 | 现有实现与代码位置 | 适用边界 |
|---|---|---|
| GitHub 原生父子/依赖 | [读取关系](../../server/lib/github.ts#L382)，[同步](../../server/lib/sync.ts#L360)，[存父子](../../server/lib/sync.ts#L388)，[详情展示](../../server/lib/api.ts#L1223)。 | 原生父子已经读到，但尚未驱动 Graph 的目标成员范围。 |
| GitLab relation | [读取 links](../../server/lib/gitlab.ts#L222)，[客户端归一](../../server/lib/client.ts#L336)，[分离无向与 typed 关系](../../server/lib/model.ts#L159)。 | `relates_to` 或缺省类型为普通无向关系；跨项目关系单独保存。 |
| 正文归属 | [parseMapIid](../../server/lib/model.ts#L106) 支持独占行 `Part of #12` / `Part of 12`。 | 大小写敏感，取首个匹配；不是任意自然语言的归属推断。 |
| 正文阻塞 | [parseBlockers](../../server/lib/model.ts#L111) 支持 `Blocked by: #3, #4` 或 `Blocked by #3`。 | 从首个匹配行提取 `#数字`；不等于支持 `Blocks #n`、任意 `block` 或大小写变体。 |
| 阻塞方向与出处 | [blockingEdges](../../server/lib/relations.ts#L18) 统一正文与 `blocks` / `is_blocked_by` / `blocked_by`。 | 普通无向 relation 不自动成为阻塞或父子；当前按同一有向边键去重，不能直接宣称多来源全部保留。 |

官方交叉核验：GitHub Issue dependencies 在 Free 等套餐可用；GitLab 官方区分一般 linked items 与 Premium/Ultimate 的阻塞关系能力。因此本产品对 GitLab 的基本兼容不能依赖付费原生阻塞字段，复用正文约定符合用户的实际场景。[GitHub dependencies](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies)、[GitLab linked items](https://docs.gitlab.com/user/work_items/linked_items/)

以上是当前代码及公开文档核对，不是 `git.51vr.local` 的登录态兼容验收；实例当前版本、套餐与权限仍未实测。

### 本轮要衔接的是共用解释与范围，不是重写已有能力

1. **归属共用**：[列表行](../../server/lib/search.ts#L115)、[归属树](../../web-src/app.ts#L525)及 [Graph 成员](../../server/lib/graph.ts#L53)仍使用正文派生的 `mapIid`。需按用户确认的平台策略解释归属，再共同消费；GitHub 原生关系不应只停在详情。
2. **范围共用**：当前旧 Map 容器只取直接正文子项及其 blocker；普通 Issue 取整片阻塞连通分量。两者均不等于新确认的“目标全部后代＋直接外部关系”，应在保留现有图呈现的前提下明确范围。
3. **来源文字需核对**：[Graph](../../server/lib/graph.ts#L50) 调 `blockingEdges(store)` 没传平台，而[关系函数](../../server/lib/relations.ts#L18)默认 GitLab；因此 GitHub 原生依赖进入图边时可能被标为 GitLab 原生关系。详情调用已传平台。这是静态源码定位，未在本轮 UI 复现，不声称已修复。
4. **候选交互**：深层筛选保留祖先路径；Graph 保留目标全貌并区分命中与上下文；返回保留位置。详细规则和反例已写入[首阶段草案第 8 节](../product/2026-11-28-phase1-design-draft.md#8-继续细化billboard-到-graph-的规则)，除明确确认部分外仍待用户反馈。
