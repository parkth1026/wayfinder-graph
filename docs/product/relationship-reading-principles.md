# Issue 关系理解工具：已确认的产品原则

确认日期：2026-11-28（Asia/Shanghai）。适用仓库：`wayfinder-graph`。当前规划：[第一张 Wayfinder 地图](https://github.com/parkth1026/wayfinder-graph/issues/1)。权威决议：[Graph 与 Billboard 应遵循什么产品原则？](https://github.com/parkth1026/wayfinder-graph/issues/10)。平台来源与默认范围的确认另见[关系语义决策进展](https://github.com/parkth1026/wayfinder-graph/issues/4#issuecomment-7241140874)。

## 已确认

1. **保留现有关系图表达，产品视图统一称为 Graph。** 用户认为现有图表达更好，并明确将此前产品语境中的 Map 改称 Graph。此前原型的 B 局部清单、C 三列概览不作为替换 Graph 的已采纳方案；后续设计在保留 Graph 价值的前提下改进。
2. **补充 Billboard，帮助快速找单子。** 用户可以自行用各种状态与 tag/标签快速筛选 Issue 列表。参考用户提供的 [GitHub repository Views 页面](https://github.com/parkth1026/wayfinder-graph/issues/views/new?visibility=private)，作为 Graph 的补充。
3. **兼容 GitHub 与 GitLab。** GitLab 明确包括 `git.51vr.local`；设计与验证需要覆盖两个平台，不以 GitHub 专属能力作为通用基础。
4. **第一张地图聚焦产品与代码方向。** CLI 能力强化仍属于[第二张地图](https://github.com/parkth1026/wayfinder-graph/issues/8)。
5. **默认浏览旅程从 Billboard 开始。** Billboard 按 Issue 已有的父子/归属层级组织，类似可折叠的思维导图目录；初始优先列出所有根事项，子层级按需展开，不把整个层级一次铺开。
6. **从 Billboard 选定目标，再进入 Graph 阅读关系。** Billboard 承担项目中的层级导航和找单，Graph 承担所选范围内的关系全貌阅读。Graph 为主要关系表达，与 Billboard 为默认导航入口并不冲突。
7. **沿用两平台现有关系表达。** GitHub 使用原生父子与依赖能力；GitLab 针对用户通常无付费会员的场景，沿用现有 relation 加正文 `Part of`、`Blocked by` 等已支持约定。按可用能力解释，不把 GitHub 的原生层级要求强加给 GitLab；具体可解析语法以代码核对为准。
8. **Graph 默认范围为目标全貌加直接外部关系。** 展示所选目标范围内全部后代的关系，并带上直接相连的范围外事项；更远的依赖按需展开。全貌仍受数据与权限完整性约束。
9. **筛选覆盖所有层级，保留命中子项的祖先路径。** 父事项不匹配条件也不应遮住命中的子事项；祖先路径作为导航上下文，与命中事项分开表达。

第 5–6 条来自同日后续用户澄清，取代“首轮优先从已有 Issue 进入”的先前建议。具体筛选、根事项判定及返回行为仍需设计；“所有关系”受可读权限、当前数据与跨范围信息完整性约束。

命名边界：Graph 是产品视图名称；被查看的对象称目标、父事项或根事项。Wayfinder 规划方法的 map、上游 `wayfinder:map` 标签及现有 `mapIid` 等代码字段属于既有技术约定，本轮不迁移。原始研究、HTML 归档及旧原型保留历史命名，其引用以本节解释。

## 尚未决定

- Billboard 层级目录的最终布局、字段、筛选语法与组合方式；额外分组看板并非当前默认方向。
- 视图是否命名保存、保存到哪里、私人/共享权限，以及是否同步平台原生 Saved Views。
- 切换 Graph 与 Billboard 时具体保留哪些筛选、焦点、范围和位置。
- 默认 Billboard 入口已确定；明确的 Issue 深链、恢复上次位置与默认入口之间的优先序尚未决定。
- 根事项的具体判定、来源冲突/读取失败、范围外/不可读父项、无归属普通 Issue，以及筛选后自动展开或手动展开路径的具体交互。两平台基本关系来源、Graph 默认范围及深层命中保留祖先路径已确认。
- 平台工作流状态、open/closed、标签及派生阻塞状态的具体映射。
- 任何拖拽修改状态、Issue 写回或其他业务执行能力。

用户给出的 GitHub 页面在本轮实际检查中同时提供 List 与 Board 布局。参考其筛选与视图组织不等于已经承诺全部编辑行为。具体产品取舍继续在地图中讨论。
