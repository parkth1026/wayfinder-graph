# 第一张地图：产品设计与代码设计参考 Top 3

- 整理与在线复查日期：2026-11-28（Asia/Shanghai）。
- 当前范围：[Issue 关系理解工具：产品体验与代码设计](https://github.com/parkth1026/wayfinder-graph/issues/1)。
- 独立的后续范围：[CLI 能力强化：地图查询与固定业务能力](https://github.com/parkth1026/wayfinder-graph/issues/8)。
- 拆分依据：[用户确认的范围决议](https://github.com/parkth1026/wayfinder-graph/issues/2)。
- 研究输入：[Jira / Beads 与现有代码对照](./2026-11-28-wayfinder-graph-research.md)、[用户提供的 Skills 生态 HTML](./sources/2026-11-28-wayfinder-skills-ecosystem/Wayfinder_Skills_Ecosystem_Research_ZH.html)。

本清单按第一张地图的适配程度排序，供用户深入阅读后继续讨论。排名不是行业综合评分，也不是采用承诺。产品排序看是否能减少关系阅读负担；代码排序看是否能为当前 TypeScript、本地服务、GitHub 真源的实现提供具体借鉴。

## 产品设计 Top 3

| 顺序 | 对象与入口 | 为什么值得先看 | 重点观察与边界 |
|---|---|---|---|
| 1 | **Jira Cloud Plans 的依赖阅读**：[关系视图](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-dependencies-report-in-advanced-roadmaps/)、[单事项依赖详情](https://support.atlassian.com/jira-software-cloud/docs/view-all-of-an-issues-dependencies-on-your-timeline/) | 为“谁阻塞谁、该看哪些关系、怎样从概览进入具体事项”提供成熟产品对照。 | 看范围筛选、分组、入向/出向依赖、相关链聚焦。参考其信息组织，不预设采用时间线、工期或排期风险。文档适用于 Cloud Premium / Enterprise；其依赖视图会省略没有依赖的事项，本产品不能直接照搬这一默认行为。 |
| 2 | **RAbdelrhman/wayfinder-map**：[固定版本 README](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/README.md)、[格式契约](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/docs/map-format.md) | HTML 中与本仓库场景最接近的 GitHub Wayfinder 阅读产品：原生子事项、原生依赖、地图正文与票的阅读共同组织。 | 看按依赖深度从左到右的地图、next/claimed/blocked/done 的图标与文字、Map/Table 切换、侧栏目标与迷雾。其派发、自动化、原型批注写回与 T3 Code 不属于本次采纳范围。 |
| 3 | **Scratchboard 的 Wayfinder 视图**：[固定版本说明](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/README.md#the-wayfinder-view)、[演示入口](https://darecstowell.github.io/scratchboard/) | 与“阅读已有材料”的定位贴近，适合观察如何突出已经决定、当前可接手和仍受阻的内容。 | 看结论摘要怎样与当前事项共存、聚焦一个票如何显示它释放的后续、正文抽屉与轻量浏览。该 Wayfinder 视图被作者标为 experimental；输入是本地 Markdown，不直接读取 GitHub API。演示入口来自上游 README，本轮浏览工具未能打开，不将其记作本轮实测。 |

建议先看 Jira 的两个说明页建立阅读任务，再看 RAbdelrhman 的地图/表格组织，最后看 Scratchboard 如何压缩信息。不要先陷入桌面安装、派发配置或完整技能工作流。

## 代码设计 Top 3

### 1. RAbdelrhman/wayfinder-map：最接近当前平台与语言的主参考

固定提交：`2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4`。

- [docs/map-format.md](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/docs/map-format.md)：从平台结构到地图模型的输入契约，尤其原生关系与正文兼容的边界。
- [src/ticketState.ts](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/src/ticketState.ts)：将 done、blocked、claimed、frontier 的优先级集中在纯函数中；它是决策票策略，不能直接推广为所有 Issue 的业务 ready。
- [src/layout.ts](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/src/layout.ts)、[layout.test.ts](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/src/layout.test.ts)：布局只需要有限的图输入，返回节点位置与边；关注其计算边界和测试，不把“有界处理环”当成“完成结构诊断”。
- 进一步读 [src/github.ts](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/src/github.ts) 与 [githubDependencies.test.ts](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/src/githubDependencies.test.ts)。本轮对这两份仅核对路径，不声称完整审计。

对应本仓库：[graphScope](../../server/lib/graph.ts#L42)、[正文 Map 归属解析](../../server/lib/model.ts#L107)、[关系规范化](../../server/lib/relations.ts#L17)、[前端图](../../web-src/graph.ts)。优先讨论原生父子归属进入图、状态推导与布局分工，避免将其执行工作台整套搬入。

### 2. Scratchboard：协议适配、可测试的渲染计算与浏览器职责

固定提交：`b9deb9c9b7873aca3a7d782f697509f14f6e09d1`。

- [src/dialect.mjs](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/src/dialect.mjs)：集中识别上游文件布局、语义与派生状态，减少上游协议知识散落到渲染层。
- [src/ui/board-render.mjs](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/src/ui/board-render.mjs)、[test/ui-board-render.test.mjs](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/test/ui-board-render.test.mjs)：看 `answerOf`、`downstreamOf` 等计算与渲染组织，特别是后续关系和卡片内容怎样成为可测试输入输出。
- [src/ui/board.js](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/src/ui/board.js)：看浏览器如何测量实际卡片、定位连线和响应交互；该文件仍较集中，不将其作为全部模块组织的范本。

对应本仓库：[graph.ts](../../web-src/graph.ts)、[reader.ts](../../web-src/reader.ts)、[共享类型](../../shared/types.ts)。借鉴“适配与派生、可测试计算、DOM 交互”的分工，不迁移成本地 Markdown 真源或以单文件导出替代现有同步。

### 3. rengwu/wayfinder-maps：结构诊断、事实与文字分离、更新时保持阅读位置

固定提交：`c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0`。

- [TRACKER-MARKDOWN.md](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/skills/wayfinder-maps/TRACKER-MARKDOWN.md)：理解“结构字段给机器，问题与答案保留为文字”的契约边界。
- [internal/wayfinder/lint.go](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/lint.go)：看自环、未知前置、阻塞环和地图索引矛盾如何形成结构化诊断，而不是让布局算法吞掉问题。
- [load.go](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/load.go)、[wayfinder_test.go](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/wayfinder_test.go)：顺着输入装配与契约测试继续读。
- [web/js/layout.js](https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/web/js/layout.js)：关注 `relayoutWarm` 的增量更新思路；星图/力导向画法是否改善阅读，仍需用本产品任务验证，不因好看就采用。

对应本仓库：[graphScope 的完整性与外部关系](../../server/lib/graph.ts)、[布局](../../web-src/graph.ts)、[事件处理](../../web-src/events.ts)。只借鉴诊断与职责划分；不切换到 Go，也不把其“正文存在 Answer 就解决”的本地文件规则套到 GitHub 关闭状态。

## 本轮证据与边界

- 对三个开源项目分别核查上游 HEAD、README 和文件树；当日 HEAD 均与用户 HTML 中的固定提交一致，以上代码链接全部固定版本。
- 本轮直接阅读 RAbdelrhman 的 `ticketState.ts`、`layout.ts`、`map-format.md`；Scratchboard 的 `dialect.mjs`、`board-render.mjs`、`board.js`；rengwu 的 `lint.go`、`load.go`、前端 `layout.js`。其他入口标为后续选读，不冒充完整源码审计。
- Jira 使用官方 Cloud Plans 文档。本轮未登录操作 Jira，未重新运行三个项目的 UI、安装器、完整测试或 HTML 原报告中的实验。
- 现有代码对照沿用同日仓库研究并复核关键范围逻辑。源码入口与研究推断不等于已验证性能或用户阅读效果。
- Beads 保留为第二张 CLI 地图的重要实现参考；Archon、azalio 等批准/执行机制不列入本轮第一张地图 Top 3。
- 当前等待用户深入阅读后的反馈；不预先关闭阅读任务、交互或代码方向的决策票，不修改产品代码。
