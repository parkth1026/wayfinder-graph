# Wayfinder Graph：仓库目标、竞品与最佳实践调研

- 调研日期：2026 年 11 月 28 日。
- 报告落盘日期：2026 年 11 月 28 日。
- 补充调研日期：2026 年 11 月 28 日；主题为 Jira Plans 依赖阅读体验、Beads CLI 实现与 Wayfinder 适配建议，详见第八节起。
- 代码基线：`main`，提交 `7622d80cdac1236b4fe7a1752f8dd5780c3de92b`，产品版本 `1.3.0`。
- 调研方法：按 `best-practice-research` 完成只读研究，覆盖当前产品、前端、构建、发行和全部验收代码，并核对关键需求与契约；在线部分主要采用官方文档、上游源码、标准和原始论文。
- 证据边界：实现事实、官方功能说明与研究建议分别表达。本轮未运行产品或验收套件，未取得新的性能数据或当前提交的验收通过结论。
- 阅读方式：代码引用使用相对路径与 `#L行号`，链接文字同时保留文件位置。行号对应上述代码基线，后续代码变化可能导致偏移。未注明发布日期的在线文档按调研日查阅口径记录。

补充研究导航：[目标与边界](#supplement-scope) · [Jira 体验对照](#jira-dependency-reading) · [Beads 源码路线](#beads-cli-implementation) · [Wayfinder 优化建议](#wayfinder-optimization) · [后续验证任务](#followup-verification)

**当前实现是围绕 GitLab/GitHub Issue 的本机工作阅读器。用户随后明确了两个目标：优先让人更轻松地阅读 GitHub Issue 关系网；再让 Agent 通过 CLI 理解同一张地图，并把明确的重复业务交给程序处理。** CLI 与业务规则是目标扩展，尚未在当前产品中实现。

后续最值得加强的是关系判断的可信度、连续阅读效率和交接材料质量。

## 一、这个仓库究竟要做什么

### 1. 它解决的是一条完整的工作理解过程

它希望用户在一个适合半屏使用的窗口里完成：

1. 找到项目和 Issue。
2. 理解这项工作属于哪个目标。
3. 看清前置条件、阻塞关系和相关工作。
4. 沿着关系连续阅读正文与讨论。
5. 复制一个目标明确、带来源的 prompt，交给自己选择的 AI 工具。
6. 之后回来查看变化。

这条旅程在历史产品契约中已经明确，当前代码也围绕它组织。原始需求强调半屏阅读、居中详情、保留上下文和复制交接材料。参见[产品化需求记录（context.md:3）](../../.aes-workflow/grilling/2026-09-08-graph-productization/1-interview/context.md#L3)。

### 2. 它背后的工作模型

代码支持五种 Wayfinder 类型：

| 类型 | 表达的工作含义 |
|---|---|
| `map` | 一条工作线或目标的组织入口 |
| `research` | 调研与证据收集 |
| `prototype` | 原型与方案验证 |
| `grilling` | 质疑、澄清与收敛 |
| `task` | 具体执行任务 |

归属主要通过正文中的 `Part of #N` 表达，阻塞通过 `Blocked by: #N` 或平台原生关系表达。实现见[语义模型（server/lib/model.ts:97）](../../server/lib/model.ts#L97)。

**判断：这些类型表达了“把目标、探索与执行连接起来”的产品意图。** 当前代码提供的是分类、关系展示和阅读能力，没有自动执行这些阶段的流程引擎，也没有根据标签强制验收或推进任务。

### 3. 当前适用的人群和场景

结合需求记录与实现，它最适合：

- 已经使用 GitLab/GitHub Issue 管理工作的研发人员。
- 使用自建 GitLab、需要保留现有数据与权限体系的团队。
- 同时查看多条工作线，需要频繁追踪前置任务的人。
- 在 Codex 等工具旁边保留一个阅读窗口的人。
- 希望先检查上下文，再交给 AI 执行的人。

历史契约提出过 **20 个常用仓库、5 个同时窗口、单仓 1 万条 Issue、单图 500 个节点**的目标规模。这些是验收目标，不能当作本次实测成绩。参见[规模要求（产品化 context.md:13）](../../.aes-workflow/grilling/2026-09-08-graph-productization/1-interview/context.md#L13)。

## 二、代码实际实现了什么

### 1. 当前架构

当前默认入口已经是：

**启动器打开 hub；hub 提供连接界面；每个身份运行独立后端；后端读取平台 API，维护本机快照，再向浏览器提供查询与更新通知。**

| 层次 | 主要职责 |
|---|---|
| `launcher/` | 双击启动、复用进程、参数与兼容入口 |
| `hub/` | 固定浏览器入口、连接管理、启动身份后端、反向代理 |
| 平台适配器 | GitLab/GitHub API、字段归一、身份与权限检查 |
| `model / relations / graph` | 解析工作类型、归属、阻塞与图范围 |
| `store / sync / scheduler` | 本地快照、增量同步、删除对账和后台调度 |
| `gateway / outlet` | 请求配额、并发、条件请求和限流等待 |
| `web-src/` | 搜索、列表、树、图、阅读器与 prompt |
| `acceptance / release` | 自动验收、证据记录与 Windows 发行包 |

默认启动 hub 的实际分支见[启动器（launcher/launcher.ts:1207）](../../launcher/launcher.ts#L1207)。仓库 README 仍保留部分旧启动流程，理解现状时应以代码为准。

上游变化目前由后端轮询获取；SSE 将本机后端的变化通知浏览器。

### 2. 能力与边界

| 领域 | 当前代码已有能力 | 当前范围 |
|---|---|---|
| 平台 | 自建 GitLab、github.com | GHES 未纳入支持 |
| 身份 | 复用 Windows 中已有的 glab/gh 凭据，验证身份 | 产品内没有登录或 token 输入流程 |
| 项目 | 发现可访问的参与项目、添加地址、切换项目 | 使用不要求 clone |
| 搜索 | 编号、标题、标签、负责人，以及状态等筛选 | **不搜索正文或讨论** |
| 关系 | 正文归属/阻塞、GitLab links、GitHub 原生父子与依赖 | 原生父子主要在详情中展示 |
| 图 | Map 范围、阻塞关系闭包、焦点普通关联 | **没有跨项目统一关系图** |
| 阅读 | 正文、讨论、关系来源、跟读返回、新版本提示 | 正文为转义纯文本，尚无完整 Markdown 渲染 |
| AI 交接 | 固定目标、预览、正文、直接关系、来源、时间、可选讨论 | 没有模型调用或自动执行 |
| 离线 | 本地持久快照、浏览器离线壳与部分首屏快照 | 首次未缓存的讨论等仍可能需要上游 |
| 平台操作 | 读取已有数据 | 不创建、编辑、评论、关闭或分派平台 Issue |

搜索范围可直接从[筛选实现（server/lib/search.ts:35）](../../server/lib/search.ts#L35)确认。阅读与交接见[阅读器（web-src/reader.ts:146）](../../web-src/reader.ts#L146)。

还需要明确区分：

- **跨项目发现与切换**：已经存在。
- **跨项目统一搜索**：当前没有。
- **跨项目统一依赖图**：当前没有，外部关系以引用和外链表达。

### 3. 图的语义很有针对性

当前图不是把所有关系都铺到一起：

- Map 焦点：展示其子项及子项的直接 blocker。
- 普通 Issue 焦点：展开阻塞关系的双向传递闭包。
- 普通关联：只展开焦点的一跳。
- Map 归属：通过标签表达，避免画成阻塞箭头。
- 已关闭前置任务：仍保留在上下文中。

实现见[图范围计算（server/lib/graph.ts:42）](../../server/lib/graph.ts#L42)。

**判断：这里体现了产品的主要取舍——优先解释工作关系。** 但 GitHub 原生父子层级尚未完整进入这套图范围逻辑，所以“普通平台 Issue 阅读”和“Wayfinder 工作图”目前仍有表达差异。

## 三、应该对标哪些产品

以下按用户任务选择对照对象，不做市场份额或商业规模分析。官方功能说明用于确认能力存在，不能证明实际体验或性能更好。

| 对照对象 | 官方已确认的能力 | 对 Wayfinder 的意义 |
|---|---|---|
| **GitHub Issues / Projects** | 原生父子 Issue、阻塞依赖；Projects 提供表格、看板和路线图。依赖关系于 **2025-08-21 正式发布**，有 API 与 webhook 支持。[父子项](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)、[依赖发布记录](https://github.blog/changelog/2025-08-21-dependencies-on-issues/)、[Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects) | 它是关系语义的基线。应优先正确读取原生关系，并解释正文约定带来的补充或冲突。 |
| **GitLab Work Items / Linked Items** | 区分相关、阻塞、被阻塞，可跨项目与组；阻塞依赖有 Premium/Ultimate 门槛，关联显示也受两端可见性影响。[官方文档](https://docs.gitlab.com/user/work_items/linked_items/) | 自建版本、订阅和权限差异，是本仓库必须处理的兼容问题。 |
| **Linear** | 关系、父子项、工作区搜索与当前视图搜索；可以把 Issue 数据与自定义 prompt 交给 Cursor、Claude Code、Codex 等工具。[关系属性](https://linear.app/docs/issue-property)、[搜索](https://linear.app/docs/search)、[编码工具交接](https://linear.app/docs/assigning-issues#open-issues-in-coding-tools) | 最值得对标搜索范围表达、连续操作和交接体验。“复制给 AI”已有成熟替代。 |
| **Jira Plans** | 依赖入口提供方向、状态、负责人等信息，并能聚焦依赖链；这里的高级规划功能属于 Cloud Premium/Enterprise。[官方文档](https://support.atlassian.com/jira-software-cloud/docs/view-all-of-an-issues-dependencies-on-your-timeline/) | 值得借鉴“围绕某项工作看依赖链”的阅读方式。排期与资源规划不必随之进入本仓库。 |
| **GitKraken Desktop / Launchpad** | 跨仓库查看 PR、Issue、进行中的工作，过滤和保存视图，并能从 Issue 启动编码代理。[Launchpad](https://help.gitkraken.com/gitkraken-desktop/gitkraken-launchpad/)、[自建 GitLab Issue 集成](https://help.gitkraken.com/gitkraken-desktop/gitlab-self-managed-issues/) | 它是桌面工作入口的实际替代。Git commit graph 与 Issue dependency graph 应分别比较。 |
| **GitHub 官方 MCP Server** | AI 可通过工具读取 Issue 等数据，支持强制只读模式和工具集裁剪。[官方配置](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md) | 它替代了部分手工搬运上下文的工作。Wayfinder 的价值应体现在人能先审阅、理解并选择交接范围。 |

GitKraken 的自建 GitLab 文档在订阅门槛上存在不同页面口径，本次不据此认定免费版能完整覆盖该场景。可对照 [Issue 集成页](https://help.gitkraken.com/gitkraken-desktop/gitlab-self-managed-issues/)与[连接要求页](https://help.gitkraken.com/gitkraken-desktop/gitlab-self-hosted/)。

### 对标后的定位建议

建议把核心定位写成：

> **面向 GitLab/GitHub 工作的本机只读阅读器：解释工作归属与依赖，保留讨论和来源，并生成可审阅的 AI 交接上下文。**

这有四个值得验证的特点：

- 对现有平台和自建环境的适配。
- 图、列表、正文与讨论之间连续阅读。
- 对关系来源、缺失和陈旧状态的解释。
- 用户审阅后再交接给自己选择的执行器。

这些是产品定位建议，尚不是用户验证过的优势。

## 四、行业最佳实践，以及它们对本仓库的具体含义

### 1. 关系必须分型，并保留出处

GitHub、GitLab、Linear 都分别表达层级、阻塞和普通关联。它们解决的问题不同，合并后会损失含义。参见 [GitHub 父子项](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)、[GitHub 依赖关系](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies)、[GitLab Linked Items](https://docs.gitlab.com/user/work_items/linked_items/)与 [Linear Issue Properties](https://linear.app/docs/issue-property)。

建议统一保留：

- 对象完整身份：平台、实例、项目/仓库、Issue。
- 关系类型和方向。
- 来源：平台原生关系或正文声明。
- 原始引用、验证时间和缺失情况。

本仓库已经保留部分来源说明，这是好的基础。但[阻塞边实现（server/lib/relations.ts:17）](../../server/lib/relations.ts#L17)对同方向关系按键覆盖，只保留一个 `source`；如果正文和原生关系同时证明一条边，全部依据未必都能保留下来。

**建议：合并展示同一关系时保留所有依据；遇到冲突时显式呈现。**

### 2. “未知”和“没有”要分别表达

GitHub 官方明确说明：私有资源访问失败可能返回 404，以免泄露资源是否存在。因此 404 不能直接解释为对象不存在。[GitHub 故障排查](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#404-not-found-for-an-existing-resource)

这对工作判断尤其重要：

| 数据情况 | 合适的含义 |
|---|---|
| 已完整读取，确实没有 blocker | 已知无阻塞 |
| 有尚未关闭的 blocker | 已阻塞 |
| blocker 不可读或关系未补齐 | 阻塞情况待确认 |
| 保留旧快照，上游不可达 | 基于旧数据，待复验 |

当前代码的“未阻塞”筛选依据，是本地能找到的未关闭 blocker 数量。缺失对象会被排除，见[阻塞计数（server/lib/search.ts:11）](../../server/lib/search.ts#L11)。

**建议：把“本地已知阻塞数为零”与“可以开始工作”分开。** 尤其应把未知关系带入列表和导出的 prompt。

### 3. 快照优先，同时清楚表达新鲜度

RFC 5861 描述了先返回旧内容、后台复验以隐藏延迟的模式。这里可借鉴其思想，不意味着产品必须实现对应 HTTP 缓存指令。[RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)

当前图端点已经采用本地即返、后台补齐关系的设计，见[图接口（server/lib/api.ts:1020）](../../server/lib/api.ts#L1020)。这与阅读工具的需求相符。

建议进一步分清三个状态：

- Issue 正文何时同步。
- 讨论何时读取。
- 关系何时复验。

一次列表同步成功，不足以证明三者同样新鲜。快照时间、完整性和关系复验状态也应随交接材料导出。

### 4. 多窗口共享请求治理，并尊重上游限制

GitHub 官方建议优先 webhook；必须轮询时应使用高效轮询、认证条件请求、限流响应头和请求队列，并建议避免并发请求以降低 secondary limit 风险。[REST API 最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)

本仓库已有：

- 同项目进行中同步合并。
- 后端共享缓存和调度。
- 无可见消费者时停止轮询。
- 交互/后台双池。
- 共享 `Retry-After` 等待下限。

这些机制值得保留。应用官方建议时还要考虑本机部署条件：webhook 需要接收入口与平台配置权限，不能作为所有本机部署的前提。

**建议：分别验证内部交互隔离和上游总配额。** 双池能减少内部排队干扰，但两个池仍受同一个上游身份的限制。现有并发数属于本产品取舍，需要用平台响应和真实负载检验。

另外，`updated_after/since` 参数值被归一后复用 ETag，是[本产品的专有策略（server/lib/outlet.ts:15）](../../server/lib/outlet.ts#L15)。它需要上游行为证据支持，不能直接称为通用 HTTP 最佳实践。

### 5. 搜索、图和阅读器应围绕任务配合

Linear 明确区分工作区搜索、当前视图搜索与按标题快速定位。[搜索文档](https://linear.app/docs/search)

本仓库适合采用类似的范围区分：

| 用户意图 | 建议表达 |
|---|---|
| 找另一个项目 | 项目发现 |
| 找当前项目中的 Issue | 当前项目搜索 |
| 看当前图中哪些节点符合条件 | 图内筛选 |
| 在正文、讨论中找依据 | 内容搜索 |

正文搜索与 Markdown 阅读目前尚未实现，应作为明确的能力建设项。此前 M2 契约包含相关要求，而最新 hub 契约明确将它们排除在该轮修复之外；这属于尚待交付的产品范围，不能因为有阅读测试就视为已完成。参见 [M2 查找与阅读契约](../../.aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/contract-m2.md)与[最新 hub 契约范围（contract.md:29）](../../.aes-workflow/grilling/2026-09-15-wayfinder-graph-ux-overhaul/3-contract/contract.md#L29)。

可视化方面，Shneiderman 原始论文强调概览、缩放筛选、按需详情，同时考虑关系追踪、历史与导出。[1996 年原论文](https://www.cs.umd.edu/users/ben/papers/Shneiderman1996eyes.pdf)

应用到这里，建议优先提供：

- 当前 Issue 的前置链和受影响下游。
- 按关系类型与工作类型筛选。
- 明确的已显示、隐藏和未解析范围。
- 展开、刷新、返回后稳定的选择与视口。

### 6. 图要有可用的文字与键盘路径

W3C 对复杂图像强调提供关键内容与关系的文字等价表达；WCAG 2.2 也要求键盘操作，并避免只靠颜色表达信息。[复杂图像指导](https://www.w3.org/WAI/tutorials/images/complex/)、[WCAG 2.2](https://www.w3.org/TR/WCAG22/)

当前节点使用原生按钮，画布也有键盘操作，这是良好基础。不过 SVG 边被隐藏于辅助技术，见[图渲染（web-src/graph.ts:225）](../../web-src/graph.ts#L225)。阅读器的关系页提供了一部分文字入口。

**建议：保证用户仅通过关系列表也能理解方向、来源和缺失信息，并核验图与文字表达一致。**

### 7. AI 交接应以材料质量为核心

Linear 已能将 Issue 数据和自定义 prompt 交给编码工具；GitHub MCP 也能让 AI 直接读取平台数据。交接按钮本身已有多种替代。参见 [Linear 编码工具交接](https://linear.app/docs/assigning-issues#open-issues-in-coding-tools)与 [GitHub MCP Server 配置](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)。

本仓库目前做得有价值的一点，是**跟读关联 Issue 时保留原交接目标**，需要用户显式改目标。实现见[固定目标交接（web-src/reader.ts:359）](../../web-src/reader.ts#L359)。

建议把交接材料整理成稳定结构：

- 完整目标身份和来源。
- 当前正文及必要讨论。
- 直接前置条件与受影响对象。
- 关系依据。
- 快照版本和时间。
- 尚未读取或待确认的内容。
- 用户本次希望执行器完成的工作。

其中“未知项”尤其重要。复制更多文本未必增加有效上下文。

## 五、当前最值得优先处理的差距

以下是源码审读所得，**没有冒充运行复现或当前验收结果**。

本节保留初轮审读的差距清单；结合用户随后明确的两项目标，优化顺序见第十一节。

| 优先级 | 问题 | 为什么影响核心目标 |
|---|---|---|
| **优先一** | 阻塞索引缓存的失效路径不完整 | 新增或修改关系后，列表筛选与实时重算的图可能出现不同判断。 |
| **优先一** | 未知关系与“无阻塞”没有充分区分 | 用户可能依据不完整数据判断可开工。 |
| **优先一** | 独立仓库的验收与证据绑定仍有残留 | 难以明确证明某一版本实际通过了哪些条件。 |
| **优先二** | 搜索不含正文讨论，正文缺少 Markdown 和内部跳转 | 理解依据仍可能需要频繁返回源平台。 |
| **优先二** | 普通平台原生层级与 Wayfinder 图的表达不完全一致 | 普通 GitHub 用户看到的层级信息在详情和图之间可能断开。 |
| **优先二** | 交接材料对缺失、新鲜度和跨仓身份表达仍可加强 | 影响执行器拿到的上下文准确性。 |
| **随后验证** | 多窗口 SSE、运行时版本和文档一致性 | 影响长期使用与发行可重复性。 |

三处具体依据：

**阻塞缓存。** [缓存建立（server/lib/store.ts:54）](../../server/lib/store.ts#L54)后，删除 Issue 会使其失效，但新增/更新 Issue 和[原生关系写入（server/lib/sync.ts:386）](../../server/lib/sync.ts#L386)没有对应失效调用。这是需要优先复现验证的正确性风险。

**拆仓验收。** [typing 套件（acceptance/suites/typing.mjs:26）](../../acceptance/suites/typing.mjs#L26)仍定位旧母仓并提取 `products/graph`，还依赖旧提交。历史转换等价测试需要与当前独立仓验收分别管理。

**源码指纹。** [验收入口的 sourceDigest（acceptance/run.mjs:100）](../../acceptance/run.mjs#L100)没有纳入新增的 `hub/`、`shared/`。发行包另有逐文件哈希，因此准确结论是源码指纹覆盖有缺口，而非完全没有产物审计。

### 对架构的判断

当前架构与目标基本匹配：

- 单身份后端形成明确的数据和凭据边界。
- hub 处理用户入口。
- 本地快照支撑阅读。
- 后台复验处理网络延迟。
- 只读模式控制产品范围。

**目前没有充分依据建议重写架构、引入图数据库，或仅因“最佳实践”而更换存储方案。** 应先解决关系正确性、阅读断点和验证证据，再根据实测判断结构性调整。

## 六、怎样验证它是否达到了目标

建议用完整任务比较产品效果，而不只比较功能数量或接口耗时。

| 验证任务 | 观察结果 |
|---|---|
| 从零启动并进入指定身份项目 | 是否能在界面完成，身份是否明确 |
| 找到一项工作并解释其阻塞原因 | 方向、来源、缺失信息是否准确 |
| 从 Map 追到调研、原型及任务依据 | 是否能连续阅读并保持位置 |
| 查询只出现在正文或讨论中的依据 | 搜索范围是否明确，是否需要返回平台补查 |
| 跟读多个 Issue 后复制交接材料 | 目标是否保持，来源、版本、未知项是否完整 |
| 在限流、离线和关系陈旧时继续阅读 | 页面是否可用，状态是否诚实 |
| 同时打开五个工作窗口 | 普通查询是否被长连接或后台请求拖慢 |

建议记录：

- 关系遗漏和错误归属次数。
- 将未知误判为无阻塞的次数。
- 完成任务的时间。
- 返回源平台补查的次数。
- 交接后执行器需要追问的次数。
- 上游请求量与交互等待时间。

多窗口需要专项核验：HTTP/1.x 下 SSE 通常受到浏览器较低的同源连接数限制，多标签页会共享该限制。[SSE 使用说明](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

现有契约中的 300ms 启动交接、2.5s 后端就绪、500 stale 节点下图接口 p95≤50ms，应按原测量条件重新核对；接口指标也需要和完整用户操作分别报告。参见[最新契约的配额与预算](../../.aes-workflow/grilling/2026-09-15-wayfinder-graph-ux-overhaul/3-contract/contract.md)。

## 七、证据范围、版本与交接边界

本轮已经完成现行产品与全部 23 个验收套件的代码审读；预构建前端做了源模块对应检查，静态资源做了字节核对。历史原型没有逐状态视觉验收。

以下结论仍需要运行证据：

- 当前 HEAD 的全部验收是否通过。
- 当前真实自建 GitLab 的版本、订阅与端点行为。
- 双平台真实关系和跨仓身份是否完整保真。
- 性能目标在目标机器与多窗口条件下是否达成。

仓库保留的 M1 回执绑定旧母仓代码；09-15 的 `unknown suite` 失败记录又早于当前套件实现。两者都不能直接用于判断当前版本。参见[历史回执（acceptance/receipts/m1-receipt.json:4）](../../acceptance/receipts/m1-receipt.json#L4)、[当时的验证记录（verify.txt:1）](../../.aes-workflow/grilling/2026-09-15-wayfinder-graph-ux-overhaul/3-contract/verify.txt#L1)。

两个版本信息也值得更新理解：

- Node.js 官方文档将原生 TypeScript 类型擦除标为自 **v24.12.0** 稳定；运行 `.ts` 仍不执行类型检查。发行脚本实际复制构建进程的 Node，并记录版本，不能据此认为固定了某个补丁版本。[Node.js 文档](https://nodejs.org/download/release/latest-v24.x/docs/api/typescript.html)；本地依据见[运行时复制（release/build.mjs:51）](../../release/build.mjs#L51)与[版本记录（release/build.mjs:186）](../../release/build.mjs#L186)。
- 代码使用 GitHub API `2022-11-28`；官方当前仍支持它，列出的结束支持日期为 **2028-03-10**。不需要只因版本日期较早就直接升级。[GitHub API 版本](https://docs.github.com/en/rest/about-the-rest-api/api-versions)；本地依据见[请求版本头（server/lib/github.ts:109）](../../server/lib/github.ts#L109)。

本报告停在调研与建议阶段，没有执行产品修改或生成新的验收回执。后续若进入规划，可把“关系可信、阅读连续、交接完整、当前版本可验证”作为输入交给 `$ralplan`；具体实施再进入执行工作流。

<a id="supplement-scope"></a>

## 八、补充研究：先确定借鉴的目标与证据边界

### 1. 用户明确的两项目标

2026-11-28，用户补充：

> 第一个要解决的是，在 GitHub 网页端人类看 Issue 时，关系网看起来很累。
>
> 面向 Agent 应提供 CLI，让 AI Agent 快捷理解地图；加入业务后，辅助 Wayfinder 程序化完成固定事情，避免全部交给 AI Agent 重复执行。

据此，建议将目标表达为：**同一份工作关系与来源，经浏览器帮助人阅读，经 CLI 帮助 Agent 查询与校验；确定的业务计算由程序承担。** 当前仍以 GitHub/GitLab 为 Issue 真源，不因研究 Beads 就建立另一套必须维护的任务账本。

本次借鉴分工：

| 对象 | 本次研究的具体部分 | 预期用于 Wayfinder 的位置 |
|---|---|---|
| Jira Cloud Plans | Dependencies 关系地图、方向与数量、单边/整项详情、范围筛选、聚合展开与边界关系 | 人类依赖阅读体验 |
| Beads | 命令到领域查询的调用链、ready/依赖/解释、机器输出、分页、错误、只读语义与模板 | Agent CLI 与确定性业务计算 |
| Wayfinder 当前实现 | 图范围、来源、缓存、复验、阅读轨迹、API 与共享类型 | 判断可复用能力和需要补齐的边界 |

**研究建议，不是已验证的最优产品排名，也不是实施契约。** Jira 部分以官方交互说明为依据，没有登录产品实机试用；Beads 部分检查固定提交的实现与相关测试，没有安装或运行 Beads。未执行 Wayfinder 产品或验收套件。本轮文件修改仅用于保存研究结果。

### 2. 什么值得保留，什么需要扩展

当前适合保留：平台适配、身份绑定、只读上游、共享本地快照、后台复验、阅读返回轨迹与固定交接目标。实现参见 [graphScope（server/lib/graph.ts:42）](../../server/lib/graph.ts#L42)、[快照优先接口（server/lib/api.ts:1020）](../../server/lib/api.ts#L1020)、[阅读轨迹（web-src/reader.ts:47）](../../web-src/reader.ts#L47)。

需要扩展的领域能力是：明确范围的关系查询、可解释的状态判断、结构校验和稳定机器输出。CLI 不应重新实现一套正文解析、关系方向和阻塞计算；UI 也应使用同一份计算结果。具体模块划分仍需后续规划，不在本轮改代码。

<a id="jira-dependency-reading"></a>

## 九、Jira 依赖阅读体验：值得迁移的设计与适配边界

### 1. 官方证据与适用版本

下表均为 Atlassian 官方 **Jira Cloud Plans 高级规划**文档，页面标注适用于 Premium / Enterprise。未取得各页明确发布日期，统一按 **2026-11-28 查阅**记录；不能外推到所有 Jira Data Center 版本或匿名访客。

| 编号与来源 | 本次核查的正文内容 |
|---|---|
| [J1：Dependencies 关系地图](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-dependencies-report-in-advanced-roadmaps/) | 独立 Dependencies tab，以卡片和箭头呈现依赖；范围是计划内有入向或出向依赖的事项。 |
| [J2：筛选、分组与 Roll-up](https://support.atlassian.com/jira-software-cloud/docs/refine-the-dependencies-report-in-advanced-roadmaps/) | 可按事项、空间、链接类型等筛选；高层聚合以虚线表达，可展开查看构成它的具体关系。 |
| [J3：Badges、Lines 与列表](https://support.atlassian.com/jira-software-cloud/docs/change-how-advanced-roadmaps-displays-dependencies/) | 依赖可显示为数量标记或连线；无法画线或另一端不在计划时，时间线退回标记；列表有 Incoming/Outgoing 列。 |
| [J4：一项工作的全部依赖](https://support.atlassian.com/jira-software-cloud/docs/view-all-of-an-issues-dependencies-on-your-timeline/) | 详情包括方向、关联事项、状态、负责人等；可隐藏其他事项并突出 dependent chain。正文未定义该链的精确遍历算法。 |
| [J5：一条具体依赖](https://support.atlassian.com/jira-software-cloud/docs/view-a-specific-dependency-on-your-timeline/) | 选中连接两项的线可查看这一对事项的依赖，区别于单项的全部依赖入口。 |
| [J6：类型与方向配置](https://support.atlassian.com/jira-software-cloud/docs/configure-dependencies-in-jira-for-advanced-roadmaps/) | 管理员维护 inward/outward 描述、配置参与依赖计算的链接类型，支持 Swap 反转方向；默认按 Blocks 处理链接。 |
| [J7：依赖与 Off-track](https://support.atlassian.com/jira-software-cloud/docs/what-are-dependencies-in-advanced-roadmaps/) | 依赖参与排期，风险含义与日期安排有关；不能据此把拓扑最长链当作本产品的排期关键路径。 |
| [J8：警告入口](https://support.atlassian.com/jira-software-cloud/docs/what-are-warnings-in-advanced-roadmaps/) | 按警告类型找到受影响事项，为结构问题提供独立列表入口的设计参考。 |
| [J9：Plans 权限](https://support.atlassian.com/jira-software-cloud/docs/set-permissions-in-advanced-roadmaps/) | 存在 Plans viewer 阅读角色，但仍需要底层空间浏览权限；它不等于匿名或免许可访客。 |

**补充结论：Jira 不只是时间线参考，它已有独立关系地图。** 值得迁移的是“先控制要看什么，再解释节点和边”的操作组织；当前证据不足以证明这些交互在全部无日期场景下都可直接使用。

### 2. 与 Wayfinder 的逐项对照

| 借鉴点 | 当前 Wayfinder 的代码事实 | 具体优化建议 | 适配边界与验证场景 |
|---|---|---|---|
| **节点给出前置/后续概况**（J3/J4） | [卡片（web-src/graph.ts:259）](../../web-src/graph.ts#L259)只有编号、状态、标题、Map；[阅读器（web-src/reader.ts:97）](../../web-src/reader.ts#L97)已有阻塞方向名称。 | 选中摘要或卡片显示“已知直接前置 2 / 后续 3”；点击进入按方向分组的关系清单，普通关联另列。 | 数量不等于全部上游；同时表达待复验/未知。核验一对多、多对一、已关闭前置与键盘阅读。 |
| **边可以被解释**（J5） | [SVG（web-src/graph.ts:225）](../../web-src/graph.ts#L225)中的边只是绘制；只有节点打开阅读器。后端 [GraphEdgeFull（server/lib/graph.ts:20）](../../server/lib/graph.ts#L20)已有来源字段，公共 [GraphEdge（shared/types.ts:285）](../../shared/types.ts#L285)尚未承载它。 | 从选边或等价关系列表打开“#A 阻塞 #B”的详情：两端身份/状态、规范化方向、原始谓词、来源与复验状态。 | 复用同一阅读体系；无日期时不加入 lead time。核验同一对节点有多种关系、双来源和跨 Map。 |
| **明确选择关系范围**（J4） | [普通 Issue 范围（server/lib/graph.ts:64）](../../server/lib/graph.ts#L64)会扩展整个 blocks 连通分量；[Map 范围（同文件:53）](../../server/lib/graph.ts#L53)只做所属子项加直接 blocker。 | 分别提供“直接关系 / 上游 / 下游 / 整个关系网”，展示范围名、深度和数量；把关键词命中与关系范围分开。 | Jira 文档不规定遍历算法；建议算法由 Wayfinder 自己定义。下节给出可判定例子。 |
| **聚合后仍能追到真实关系**（J1/J2） | [图范围（server/lib/graph.ts:87）](../../server/lib/graph.ts#L87)排除 Map 节点，以标签表达归属；[布局（web-src/graph.ts:72）](../../web-src/graph.ts#L72)按阻塞深度排层。 | 后续可按 Map 分组或折叠；“Map X → Map Y，3 条关系”应能展开成具体 Issue 对和证据。 | 聚合箭头是视图派生，不写成平台原生 Map 依赖；两个 Map 双向相连也不自动证明任务图有环。 |
| **范围外关系仍可发现**（J3） | [scope（server/lib/graph.ts:120）](../../server/lib/graph.ts#L120)保留 unresolved/externalRelations；[前端（web-src/graph.ts:157）](../../web-src/graph.ts#L157)主要用顶部提示；[跨项目阅读（web-src/reader.ts:124）](../../web-src/reader.ts#L124)给外链。 | 在具体节点上呈现边界关系入口，区分已知范围外、快照缺失/不可读、尚未复验；清单保留发起节点身份。 | 公共类型应补足服务端已有的 fromIid/来源信息。核验跨 Map 已加载、跨项目未加载、权限未知与 stale。 |
| **结构问题有专门解释入口**（J7/J8） | [layeredDepth（web-src/graph.ts:40）](../../web-src/graph.ts#L40)有 64 轮上限，但没有输出循环诊断；[blocks 绘制（同文件:240）](../../web-src/graph.ts#L240)使用统一红色调。 | 单独列出循环路径、悬空前置和未知外部前置；将普通关系样式与问题状态分开，所有状态有文字解释。 | 有界布局不等于循环诊断；没有工期/日期时不宣称逾期或排期关键路径。核验自环、三节点环和无环汇合。 |
| **读图操作不依赖编辑能力**（J9） | [跟读与返回（web-src/reader.ts:47）](../../web-src/reader.ts#L47)已有状态恢复；[阅读状态（web-src/types.ts:100）](../../web-src/types.ts#L100)保留页签、滚动、正文快照。 | 保留只读身份下的选节点、选边、切范围、展开分组与返回原位；浏览行为不要求先编辑关系。 | 不据 Plans viewer 推断匿名分享。核验只读上游身份、缺权限的外部关系及跟读后返回。 |

### 3. 优先解决“范围太大”，再优化画法

对 [graphScope 的迭代逻辑（server/lib/graph.ts:64）](../../server/lib/graph.ts#L64)作静态推导：已知 A 阻塞 B，A 阻塞 C，D 阻塞 C。从 B 出发，当前实现会得到 A/B/C/D。D 既不是 B 的上游，也不是 B 的下游，却通过旁支进入当前视图。

这符合当前“阻塞关系双向闭包”的实现方式，不应未经需求裁决就定性为回归 bug；但它说明了为什么仅美化卡片和减少线交叉，未必解决关系网阅读负担。

建议以后用同一组关系核验不同范围，以下是**待讨论的行为建议**：

| 模式，焦点为 B | 预期节点，均包含焦点 | 回答的问题 |
|---|---|---|
| 直接关系 | A、B | 谁直接阻塞它，它直接影响谁？ |
| 上游，深度不限 | A、B | 完成它之前需要哪些前置？ |
| 下游，深度不限 | B | 它会影响哪些后续？ |
| 上游与下游并集 | A、B | 围绕它的前置与后续是什么？ |
| 整个关系网 | A、B、C、D | 这组工作整体怎样连接？ |

默认模式应由半屏任务验证决定，旧行为可保留为显式的“整个关系网”。普通 relates 不进入上述 blocks 传递计算；父子层级和 Wayfinder 归属也不默认成为 blocker。关键词筛选继续保留必要上下文，并分别统计“命中”“补充上下文”“因范围隐藏”，避免把隐藏误解成不存在。

### 4. 不照搬 Jira 的三种默认行为

1. **不把任意关系都视为阻塞。** J6 的排期映射有自己的产品语境。Wayfinder 应保留原生父子、归属、普通关联和阻塞各自的语义。
2. **不把无依赖的事项静默藏掉。** J1 的地图只展示有依赖事项，而 Wayfinder 的 Map 中孤立任务仍可能是有效工作。若提供“只看有依赖”视图，应显示被隐藏的孤立项数量并保留列表入口。
3. **不借颜色推导日期风险。** J3/J7 的红色风险与排期有关；Wayfinder 当前没有相应数据。可以先做可验证的结构诊断，并明确未知范围。

### 5. 本次未取得的证据

未实测 Jira 的半屏响应、键盘全旅程和大量节点性能；未取得适用的官方证据来确认无日期 critical path、原生循环检测、匿名访客与全部无日期地图交互。相关定向查询未能确认这些点，不据此断言产品不支持。成功取得的官方文档足以支持本节的交互借鉴，不能代替 Wayfinder 的原型验证。

<a id="beads-cli-implementation"></a>

## 十、Beads CLI 实现：从命令追到业务计算和测试

### 1. 固定源码基线，避免混用旧实现

- 查阅日：**2026-11-28**。
- 原地址 `steveyegge/beads` 当前重定向到 [gastownhall/beads](https://github.com/gastownhall/beads)。Go 模块名仍保留旧路径，不以模块名推断仓库归属。
- 本次固定提交：[`0c9c8e697843f6f3e4f90b0e9f905ef532827b67`](https://github.com/gastownhall/beads/commit/0c9c8e697843f6f3e4f90b0e9f905ef532827b67)，GitHub API 返回 author/committer 时间均为 **2026-11-27T03:32:45Z**。
- [version.go:17](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/version.go#L17)中源码默认版本为 `1.3.4`，构建可以覆盖。由于本次固定的是 main 提交，不能仅凭这个默认值将其称为“1.3.4 发行版源码”。
- 当前是 Go 与 Dolt 等依赖构成的自有 Issue 存储系统，见 [go.mod:1](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/go.mod#L1)。不沿用早期 SQLite/JSONL 架构文章解释这个提交。

以下实现与测试仅作静态审读，没有运行上游测试；测试源码表达覆盖意图，不等于本次取得运行通过证据。下列源码链接全部绑定同一提交。

### 2. 十条值得继续阅读的实现路线

#### B1. 先区分命令分类与真正的只读语义

root 命令位于 [main.go:1373](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/main.go#L1373)；此提交没有先前泛指的 `root.go`。普通读取与严格 `--readonly` 的维护策略不同，[main.go:212](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/main.go#L212)集中定义策略。普通 `show` 还会更新 last-touched，严格只读跳过，见 [last_touched.go:62](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/last_touched.go#L62)；[readonly_policy_test.go:26](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/readonly_policy_test.go#L26)检查两种策略。

**借鉴：** 用集中能力分类说明命令是否刷新缓存、维护本地状态或改变工作对象。Wayfinder 当前 graph GET 会[入队关系复验（server/lib/api.ts:1028）](../../server/lib/api.ts#L1028)，之后[持久化缓存（server/lib/reconcile.ts:184）](../../server/lib/reconcile.ts#L184)。因此“不写 GitHub/GitLab”“本次只用快照”“完全不写本机”是三种不同保证，不能只靠 GET 或命令名字表达。

#### B2. ready 是共享领域查询，参数规范化也在共享层

调用链可从 [ready.go:125](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/ready.go#L125)追到 [workapi/ready.go:12](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/workapi/ready.go#L12)、[issueops/ready_work.go:44](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/ready_work.go#L44)和 [sqlbuild/ready.go:199](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/sqlbuild/ready.go#L199)。过滤器处理标签规范化、类型别名和排序校验；CLI 默认上限 100，显式 0 表示全部。最终候选还受状态、延期和层级等规则影响，不能简化为只数 open blocker。相关[规范化测试（ready_test.go:33）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/workapi/ready_test.go#L33)覆盖输入处理。

**借鉴：** Wayfinder 的 UI、HTTP 与 CLI 共用查询和策略；参数校验只定义一次。当前 [search.ts:78](../../server/lib/search.ts#L78) 的 `blocked=no` 不能直接充当 ready：缺失、陈旧、外部未确认关系仍需独立判断。

#### B3. 用于展示、判断阻塞、判断环的边集合要分别定义

[types.go:1557](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/types/types.go#L1557)将影响 ready 的关系与直接阻塞边分开；[blocked_consistency.go:1040](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/blocked_consistency.go#L1040)对层级传播与等待门禁还有专门规则。Beads 的 parent-child、conditional-blocks、waits-for 有各自业务语境，不能整组移植。

**借鉴：** 当前 Wayfinder 继续由 [blockingEdges（server/lib/relations.ts:17）](../../server/lib/relations.ts#L17)规范化 blocks；`Part of`、原生父子、relates 保持独立。若以后增加业务前置条件，应先定义策略、来源和版本，再明确哪些影响 ready，哪些只影响展示或校验。

#### B4. blocked、解释与列表也应该是领域能力

`blocked` 与 `ready` 位于同一命令文件，见 [ready.go:377](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/ready.go#L377)；它调用独立 [BlockedLister 角色（blocked_role.go:13）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/blocked_role.go#L13)。该路径有统一过滤和稳定排序，空集合按数组表达。

**借鉴：** 提供 `ready`、`blocked`、`why-blocked` 等有业务含义的查询，使 Agent 一次取得原因，而不重复拉票、解析正文和遍历图。返回“原因路径 + 原始依据 + 未知项”，UI 可复用为选中摘要；不要把全部业务判断堆进启动器。

#### B5. 领取下一项是事务写操作，查询结果不能替代并发协议

`ready --claim` 经 [ReadyClaimer 事务边界](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/dolt/ready_claimer.go#L38)执行筛选、比较并更新、返回详情；[claim.go:303](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/claim.go#L303)还强制仅选未指派候选。普通 ready 可列出已指派的 open 工作，因此两者不是完全相同的候选集合。重放“领取下一项”可能领取另一项，不能笼统称为幂等。

相关[角色契约测试入口](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/dolt/ready_claimer_contract_test.go#L10)覆盖多种条件，但[共享测试明确排除双领取竞态实验](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/backend/conformance/ready_claimer_contract.go#L35)，不能把读到测试等同于并发实测通过。

**适配边界：** Wayfinder 当前只读上游，第一阶段应止于查询可开展候选。未来若要领取、分派或写回，必须另定平台权威、冲突和重试协议；Beads 的本地 SQL 事务不能直接转换成 GitHub/GitLab REST 保证。

#### B6. 交互查找可以便利，机器查找必须返回确定身份

[show.go:290](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/show.go#L290)将 CLI 的 ID 解析与共享 IssueReader 详情读取分开，JSON 详情通过 Reader 输出。

**借鉴：** Wayfinder CLI 的确定查询应解析到平台、实例、项目和 Issue 的规范引用，并回显连接身份；短编号只在已明确项目时使用。模糊搜索是独立操作，不能在机器调用中悄悄选中另一个仓库的同号 Issue。当前[后端身份响应类型（shared/types.ts:28）](../../shared/types.ts#L28)已有可复用信息。

#### B7. 查到环和校验失败是不同命令语义

[依赖新增验证（dependencies.go:583）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/dependencies.go#L583)与[环诊断（cycles.go:77）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/storage/issueops/cycles.go#L77)使用的关系集合并不完全相同。CLI 的 [dep cycles（dep_cycles.go:39）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/dep_cycles.go#L39)找到环仍是成功查询；[graph check（graph.go:304）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/graph.go#L304)发现环则校验失败。

**借鉴：** Wayfinder 应区分“成功返回结构问题”和“要求结构满足某策略”。查询 `cycles` 返回具体路径即可；`check --strict` 才依据明确规则失败。不能把一个普通关联环当成调度死锁，也不能用布局迭代上限证明无环。

#### B8. graph 成功退出不天然证明关系完整

[graph.go:383](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/graph.go#L383)的单项探索会双向遍历多种依赖；部分邻接读取错误采取继续遍历。它适合探索，不应据命令成功就认定完整取数。

**借鉴边界：** Wayfinder 已有更明确的 [unresolved / externalRelations（server/lib/graph.ts:120）](../../server/lib/graph.ts#L120)与[关系复验状态（shared/types.ts:293）](../../shared/types.ts#L293)。保留这些信息，增加方向与深度查询；不要复制“任意关系全部双向展开”作为唯一模式，也不要用退出码替代完整性字段。

#### B9. 学习机器契约意识，同时避开输出兼容分裂

[output.go:12](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/output.go#L12)显示，`BD_JSON_ENVELOPE=1` 才统一包裹版本、数据与分页；默认兼容数组本身不带版本，分页元数据不能按相同形状读取。[ready_json_no_total_test.go:67](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/ready_json_no_total_test.go#L67)针对分页读取路径作测试。

[errors.go:197](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/errors.go#L197)与 output.go 存在不同 JSON 错误输出流；[errors_contract_test.go:119](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/protocol/errors_contract_test.go#L119)明确尚未锁定 stdout/stderr 分配。因此不能把“Beads 全部错误统一 stderr”写成已实现事实。

**借鉴：** Wayfinder 从第一版就定义统一机器 envelope、稳定错误分类、空结果语义和可判定截断；固定成功/失败的输出通道，并为它们写协议测试。具体建议见第十一节。上游的历史兼容约束不必继承。

#### B10. 固定业务可以编译与校验，预览不等于成功执行

[cook.go:158](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/cook.go#L158)有模板解析、继承、控制流和展开管线；[Formula.Validate（types.go:585）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/formula/types.go#L585)与[继承环检查（parser.go:217）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/internal/formula/parser.go#L217)负责结构问题。[cook_test.go:1599](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/cook_test.go#L1599)还检查条件裁剪不能静默留下失效依赖。

`pour` 真正创建新任务结构，见 [pour.go:184](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/pour.go#L184)，不保证重复调用不重复生成。[图预览限制（graph_apply.go:123）](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/graph_apply.go#L123)明确结构 dry-run 不保证实时写入可成功；[graph_apply_test.go:410](https://github.com/gastownhall/beads/blob/0c9c8e697843f6f3e4f90b0e9f905ef532827b67/cmd/bd/graph_apply_test.go#L410)包含阻塞环和普通关联等结构测试。

**借鉴：** Wayfinder 可先把业务模板做成纯结构的 `validate / preview`：检查字段、引用、变量与依赖，输出预期节点和关系。预览不创建平台 Issue，不把校验通过称作完成实施；任何未来 apply 都另定重复调用、并发、版本变化与审计语义。

### 3. 适配结论：主要学领域能力与测试，不直接引入整个 Beads

Beads 的 Go internal 包、SQL、行锁、租约和 Dolt 提交以自己的持久库为基础。Wayfinder 当前是 Node/TypeScript、平台真源与本机快照，不能将这些实现当作可直接嵌入的 npm 组件，也没有证据要求跟随它更换存储。

最值得迁移的模式是：**规范化输入 → 共享领域查询/校验 → 结构化输出 → 针对语义的测试**。应保留当前身份适配和增量同步，把业务计算补到可供浏览器与 CLI 共用的位置。CLI 入口只做参数、连接和输出，关系解析不在 CLI/UI 各维护一份。

<a id="wayfinder-optimization"></a>

## 十一、面向 Wayfinder 的具体优化建议

本节全部为**研究提案**。新增命令、字段和模块均未实现，也未锁定成验收契约；不改变当前只读上游边界。

### 1. 人与 Agent 共用的计算能力

| 能力 | 可复用的当前代码 | 建议补齐的语义 |
|---|---|---|
| 对象身份、正文和关系归一 | [model.ts:97](../../server/lib/model.ts#L97)、[relations.ts:17](../../server/lib/relations.ts#L17)、[详情构造 api.ts:1216](../../server/lib/api.ts#L1216) | 规范完整引用；保留全部来源、原始谓词、冲突与外部关系身份。 |
| 有界范围与解释路径 | [graph.ts:42](../../server/lib/graph.ts#L42) | 显式直接/上游/下游/连通网，深度与数量边界；返回路径理由，不把范围隐藏当数据缺失。 |
| 可开展候选 | [search.ts:11](../../server/lib/search.ts#L11)、[store.ts:54](../../server/lib/store.ts#L54) | 先处理索引失效，再定义 ready/blocked/unknown；策略与评估时间显式化。 |
| 结构与业务校验 | 当前没有独立的地图校验命令；现有[关系模型](../../server/lib/model.ts#L97)可作为输入 | 检查自环、循环、悬空引用、归属/类型冲突与业务必填项；结构诊断与自然语言判断分别表达。 |
| 快照和关系新鲜度 | [api.ts:1039](../../server/lib/api.ts#L1039)、[events.ts:26](../../web-src/events.ts#L26) | 查询绑定固定输入；关系变化要有独立版本或规范化图摘要，不能只沿用 Issue revision。 |
| 浏览与机器输出 | [shared/types.ts:277](../../shared/types.ts#L277)、[reader.ts:146](../../web-src/reader.ts#L146) | 同一个结果分别渲染为图、关系清单、JSON 和交接文本，避免不同入口给不同原因。 |

**现有版本信息的一处关键限制：** links 补齐不会递增 Issue revision，见 [events.ts:26](../../web-src/events.ts#L26)，后台持久化后仍发送原 revision，见 [reconcile.ts:184](../../server/lib/reconcile.ts#L184)。所以“相同 revision”目前不能证明两次关系查询输入完全相同。后续可选择 `relationsRevision` 或规范化 `graphDigest`，并绑定策略版本；本报告不预先裁决存储设计。

### 2. 建议的第一组 CLI 能力

`wf` 是暂定命令名；下面是**拟议接口示意，不能在当前仓库直接运行**。连接/项目寻址最终还需根据本机后端生命周期设计确认。

| 拟议能力 | Agent 一次得到的结果 | 建议的第一阶段边界 |
|---|---|---|
| `wf context --json` | 当前连接、平台、身份、项目、能力及协议版本 | 不输出凭据；不能静默切换身份。 |
| `wf map inspect … --json` | 工作地图组成、类型分布、归属、已知范围和未知项 | 普通 GitHub 父子层级与 Wayfinder Map 分别标来源。 |
| `wf graph … --direction upstream --depth 2 --json` | 明确范围的节点、边、边界节点及路径 | 不默认展开全部连通网；截断必须机器可见。 |
| `wf issue why-blocked … --json` | 直接/传递前置、当前状态、原因路径、证据 | 关系未知与无阻塞分别表达。 |
| `wf map ready … --explain --json` | 按策略分类的 ready、blocked、unknown 与原因 | 只查询候选，不领取、不自动分派；ready 不代表完成或验收。 |
| `wf map check … --json` | 结构/业务校验报告及明确的通过/失败/待确认项 | 查询诊断与要求通过的 strict check 分开定义退出语义。 |
| `wf plan validate …` / `wf plan preview … --json` | 固定业务模板的校验与待生成工作结构 | 先输出符号节点、关系、待确认项与摘要，不写 GitHub/GitLab。 |

CLI 应能在没有人工先打开浏览器的条件下明确选择连接并工作。可复用或显式启动本机后端，但要回显身份和数据状态；后端不可达、项目尚未建立基线、限流或复验未完成，都需有明确机器结果。它不应自己建立另一份平台凭据与同步逻辑。

### 3. 从第一版定义稳定机器结果

以下是**响应草案，所有值均为示意**：

```json
{
  "schemaVersion": 1,
  "command": "map.ready",
  "scope": {
    "platform": "github",
    "host": "github.com",
    "connectionId": "example-connection",
    "projectId": "example-project",
    "focusIid": 73
  },
  "snapshot": {
    "revision": 42,
    "graphDigest": "sha256:example-not-a-real-digest",
    "lastSuccessAt": "2026-11-28T00:00:00Z",
    "linksState": "stale"
  },
  "policy": { "id": "wayfinder-startability", "version": "draft-1" },
  "complete": false,
  "data": {
    "ready": [],
    "blocked": [],
    "unknown": [{ "iid": 85, "reasonCodes": ["RELATIONS_STALE"] }]
  },
  "pagination": { "returned": 1, "truncated": false },
  "warnings": ["部分关系尚未复验"]
}
```

协议建议：

- JSON 模式固定 envelope；成功和失败各自的结构、输出通道及退出规则明确，并以协议测试锁定。一个可选方案是 stdout 始终输出单一 JSON 结果（包括结构化 error），stderr 只输出非结构化诊断；这属于 Wayfinder 的设计选择，不是宣称 Beads 已如此统一。
- 查询成功但没有 ready 项是成功空结果；`unknown` 不是空结果。认证、连接、输入错误不能伪装成空数组。
- 未截断不等于上游完整。分页、范围隐藏、未知对象和关系陈旧分别表达；`--require-complete` 一类严格模式可在资料不足时明确失败。
- 同一快照、策略、参数和评估时刻产生稳定业务排序与规范化摘要；运行日志时间不进入业务摘要。若策略依赖延期等时钟条件，评估时刻必须显式记录。
- 只读上游、只使用当前缓存和不触发维护分别定义；查询期间持有固定输入，后台变化通过新的结果版本体现，不在一份输出里混用不同关系版本。

### 4. 将固定业务逐层程序化

| 层次 | 适合交给确定程序的工作 | Agent 仍承担什么 |
|---|---|---|
| 关系投影 | 解析已约定字段、规范化身份与方向、去重、保留来源 | 提出尚未结构化的关系，不能把建议直接当事实。 |
| 地图查询 | 上游/下游、已知阻塞路径、范围计数、按明示策略筛选 | 根据任务目标选择查询并解释结果。 |
| 校验 | 必填字段、重复 key、未知引用、自环/阻塞环、互相冲突的规则 | 处理开放文本中的需求歧义、提出取舍。 |
| 业务计划 | 按版本化模板展开 research/prototype/grilling/task 等符号工作与依赖，生成预览 | 制订内容、补充参数、审阅计划是否符合本次意图。 |
| 平台执行，后续另定 | 在明确定义权限、前置版本和重复调用语义后执行固定动作 | 决定哪些操作符合用户意图，处理程序无法裁决的例外。 |

例如，用户明确指定一种业务必须先有 research 与 prototype，程序可以检查相应引用、类型和所需字段；不能只因某 Issue 打了 `research` 标签就认定研究已完成。`closed` 仍是平台状态，验收通过需要相应证据与策略。没有结构化证据时输出“待确认”。

第一阶段建议只覆盖查询、校验和计划预览。生成平台 Issue、改依赖、关闭事项、领取任务均为后续写入范围，不因本次调研自动获得实施授权。未来 apply 应重新核验当前状态、明确幂等键与重复生成策略；本报告不把 Beads 的 pour 或领取下一项误当天然幂等。

### 5. 建议的优化顺序与当前代码落点

| 顺序 | 目标 | 当前代码落点与后续验证 |
|---|---|---|
| **第一步：范围与事实一致** | 定义直接/上游/下游/连通网，处理索引失效、缺失和陈旧语义，补足公共关系来源 | [graph.ts:42](../../server/lib/graph.ts#L42)、[store.ts:54](../../server/lib/store.ts#L54)、[relations.ts:17](../../server/lib/relations.ts#L17)、[shared/types.ts:285](../../shared/types.ts#L285)。先用分支、循环、跨仓同号等固定样本验证。 |
| **第二步：优先减轻人类读图负担** | 范围切换、前置/后续清单、选边证据、可发现的范围外关系和返回原位 | [web-src/graph.ts:111](../../web-src/graph.ts#L111)、[reader.ts:113](../../web-src/reader.ts#L113)、[阅读轨迹类型](../../web-src/types.ts#L100)。半屏完成同一张真实 GitHub 地图的理解任务。 |
| **第三步：开放同一计算给 CLI** | context、inspect、graph、why-blocked、ready/check，机器结果完整可判定 | 当前[HTTP 读接口](../../server/lib/api.ts#L952)和共享领域函数可作为基础；[package.json](../../package.json)尚无地图业务 CLI。新命令入口另设职责，启动器继续负责连接与进程。 |
| **第四步：固化重复业务** | 版本化规则、计划 validate/preview、结构化待确认项 | 与查询共用领域事实，避免 Agent 重复解析；不先做自主调度、自动领取或平台写回。 |
| **随后：大图聚合与规模验证** | Map 分组/折叠、聚合边回溯、范围预算、多窗口和性能 | 保持真实边与视图派生边分别表达，再按真实地图规模评估布局或渲染调整；本轮不选择替换库。 |

这组顺序先服务用户的首要问题，同时让 Agent CLI 复用相同的语义基础。它是研究建议，不替代既有冻结契约；若进入实施，须显式处理与现有图范围约定的差异。

<a id="followup-verification"></a>

## 十二、后续验证任务、来源使用与未决项

### 1. Jira 体验借鉴的验证任务

| 场景 | 后续应取得的证据 |
|---|---|
| A→B、A→C、D→C，焦点 B | 四种范围的节点集合符合定义；“上游”不混入 D，整个关系网保留 D。 |
| 一项有多个前置与后续，部分已关闭 | 数量与分组清单一致，区分直接和传递；关闭项可读，不被误当验收成功。 |
| 同一对节点有正文声明与原生证据 | 图边/文字入口能查看全部依据；存在方向冲突时显式列出。 |
| 跨 Map、跨仓不可读、快照缺失、关系过期 | 用户能定位到具体节点的边界关系，知道哪些内容未确认；无可见线不等于无依赖。 |
| 半屏跟读、选择边、切范围再返回 | 选择、阅读轨迹和必要视口可恢复；键盘能完成等价任务。 |
| 折叠两个 Map，多条任务关系形成双向聚合 | 可从计数还原具体 Issue 对；聚合双向不被误报为任务环。 |

当前 [graph](../../acceptance/suites/graph.mjs)、[reading](../../acceptance/suites/reading.mjs)、[ux-relations](../../acceptance/suites/ux-relations.mjs)、[graph-async](../../acceptance/suites/graph-async.mjs)可作为扩展位置；测试存在不等于上述新行为已有断言或已经通过。

### 2. Beads CLI 借鉴的验证任务

| 场景 | 后续应取得的证据 |
|---|---|
| 同一输入由 UI、HTTP、CLI 查询 | scope、blockers、reason codes 和完整性相同；输出样式不同不改变业务含义。 |
| blockers 为 open / closed / missing / 外部未知 / stale | 分类和解释分别符合策略；未知不进入已确认 ready。 |
| 只改变关系而 Issue revision 不变 | 关系版本或图摘要变化；相同旧摘要不得代表新的关系事实。 |
| 空结果、超过默认上限、部分关系未完成 | 空数组成功；截断与资料不完整均可机器识别，不能依赖人读 stderr。 |
| 无效参数、身份不匹配、后端不可用、限流 | 稳定错误分类、单一 JSON 输出、约定退出状态；不静默选择其他身份。 |
| 阻塞环、普通关联环、自环、未知引用 | 查询给结构报告；strict check 按规则失败；非阻塞关系不误算调度死锁。 |
| 模板重复 key、未知变量、条件删除依赖目标 | 预览前拒绝不确定/失效结构；相同输入生成稳定业务摘要。 |
| 计划预览或要求只用缓存的查询 | 平台请求与本地维护行为符合声明；预览不会创建/编辑/关闭 Issue。 |

### 3. 来源与结论的适用范围

- Jira 来源是官方 Cloud Plans 交互文档，代表文档描述的行为；没有实机可用性或性能测量。本节不认定其为全行业体验最优，也不承诺其无日期能力覆盖 Wayfinder。
- Beads 来源是上节固定提交的源码、测试与版本文件，足以说明所检查路径的实现；未运行上游测试，不把其 README 的性能与可靠性宣传作为本仓库收益证明。
- 本仓库判断绑定 `7622d80cdac1236b4fe7a1752f8dd5780c3de92b`。本次只修改研究文档，未修改产品、依赖、测试或确认版契约，也未访问用户凭据/真实项目数据。
- 对照时保留了上游不宜照搬的行为：Jira 的阻塞映射、排期风险与孤立项隐藏；Beads 的自动维护、输出兼容分支、图读取完整性和非天然幂等的写操作。

### 4. 后续规划仍需确定的事项

1. 用哪张真实 GitHub 地图、哪些阅读任务评价“看起来不累”；默认范围和聚合层级以该任务验证。
2. 第一版 CLI 的连接选择与无浏览器启动方式、快照完整性要求、未知项和严格检查退出语义。
3. 哪些业务有明确可程序化规则；它们的版本、输入字段、证据要求和模板边界。
4. 关系变更怎样参与版本/摘要，以及如何让 UI、CLI 和计划预览绑定同一份事实。

这些是下一阶段规划输入，不需要在本次调研中擅自锁定。可由 `$ralplan` 将优先项收敛成范围与验证方案；任何产品实施或平台写入均留待用户切换到相应执行工作流。
