# 关系阅读对照原型：参考产品究竟改善什么？

后续命名更新：当前产品关系图视图已由用户改称 **Graph**；本原型保留实验时的名称与源文件，最新旅程为 Billboard 根事项层级入口 → 选定目标 → Graph。以下资产不代表当前方案已经采纳。

日期：2026-11-28（Asia/Shanghai）。对应[关系阅读原型决策票](https://github.com/parkth1026/wayfinder-graph/issues/6)，属于[第一张地图](https://github.com/parkth1026/wayfinder-graph/issues/1)。

后续用户反馈：保留现有 Map 为主要表达，补充 Billboard 快速筛选；B/C 不作为替换 Map 的已采纳方向。本页保留当时的对照、假设与证据，当前原则以[产品原则文档](../../../product/relationship-reading-principles.md)及[决议](https://github.com/parkth1026/wayfinder-graph/issues/10)为准。

## 直接体验

在仓库根目录运行：

```powershell
node docs/research/prototypes/2026-11-28-relationship-reading/serve.mjs
```

打开 [B：局部聚焦](http://127.0.0.1:4317/?variant=B)。底部可以切换 [A：现有实现](http://127.0.0.1:4317/?variant=A) 与 [C：决策概览](http://127.0.0.1:4317/?variant=C)，也支持左右方向键。原型只监听本机回环地址；Node 24 即可运行，无须安装依赖，不读取平台凭据。

这是同一路由上的三个对照方案，保留本产品的暗色 token、字体和关系图/阅读器作为上下文。独立实验目录避免修改产品路由或代码。样例与状态在内存中，刷新重置，除了 variant 参数不保存浏览状态。

## 判断：不能证明它们整体比当前产品强

原先 Top 3 是参考适配度排序，不是经过同任务实测的优胜排名。本次核对现有源码并实际打开现有模块后，应保留的优势很明确：已有依赖分层、筛选保留上下文、缩放平移、关闭前置保留、关系与来源页、连续跟读和返回位置。不能把这些能力重新包装成竞品带来的新增价值。

| 参考 | 对当前产品的判断 | 取其设计后可以得到什么 | 适用边界 |
|---|---|---|---|
| Jira Plans | 在范围控制、按方向阅读依赖、从概览进入具体依赖的组织上，值得借鉴；没有证据证明整体胜出。 | B：先读局部关系，再主动扩展上游/下游/全网；原因与关系证据并排，不必先辨认整个画布。 | 未登录进行 Jira 同任务测试；不能移植其排期、工期与日期风险。 |
| RAbdelrhman/wayfinder-map | 最接近场景，但我们的产品已有分层图与状态等基础能力。潜在差异是状态与多视图的组织。 | C：一眼找到当前可讨论的问题，并保留受阻事项和跨 Map 前置；图与文字视图互补。 | 其派发、自动化、T3 Code 不进入第一张地图。 |
| Scratchboard | 在已有结论、当前问题和后续影响的阅读顺序上有参考价值；不能证明其 GitHub 阅读体验优于本产品。 | C：直接读到已关闭项留下的结论摘要，选票时看它直接影响的后续。 | 它读取本地 Markdown，其 Wayfinder 视图为 experimental；本产品继续以平台为真源。 |

上游来源：[Jira 依赖方向与聚焦](https://support.atlassian.com/jira-software-cloud/docs/view-all-of-an-issues-dependencies-on-your-timeline/)、[Jira 依赖视图范围](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-dependencies-report-in-advanced-roadmaps/)、[wayfinder-map 固定版本 README](https://github.com/RAbdelrhman/wayfinder-map/blob/2820cbf0c6dd06bf1eb4ea770125b035ce3b21c4/README.md)、[Scratchboard 固定版本 README](https://github.com/darecstowell/scratchboard/blob/b9deb9c9b7873aca3a7d782f697509f14f6e09d1/README.md)。

## 同数据对照与可观察收益

样例包含 12 个已知事项，其中一项属于另一张地图；另有不可读前置 #998。全部为虚构材料，不是当前仓库的真实 Issue 或实时状态。样例正文中的“已确认”“已决定”只描述虚构场景，不代表本产品地图已经决议。

1. **谁阻塞了证据面板设计？** A 的真实 `graphScope` 从 #103 展开后包含 12 个已知节点，并因旁支的 #998 提示范围不完整。B 的直接关系只显示 #102、#103、#105，明确另有 9 项暂不显示；侧栏直接指出 #102 尚未关闭。
2. **关系凭什么成立？** A 已能从“阅读焦点 → 关系与来源”找到依据。B 将相同信息前置：点前置关系即可在旁边看到“#102 是 #103 的前置”和正文依据，焦点仍保持 #103；有意改变焦点时再点专门按钮。
3. **跨 Map 前置在哪里？** 选择上方“跨 Map 的前置”，#106 显示来自 Map #900，不能因为不属于当前 Map 就被隐藏。
4. **不可读是否表示无阻塞？** 选择“未知的外部前置”，#110 显示待核实，#998 单独保留为不可读，不进入已确认可讨论集合。
5. **整张图当前该讨论什么？** C 中当前地图有 3 项已关闭、2 项按样例规则可讨论、6 项等待/待核实；外部 #106 不混入本地图计数。已关闭前置不写入“等待”清单。

“12 项变为 3 项”是这个样例可观察的范围变化，不是效率提升比例；没有做阅读计时或真实用户对照，不能宣称速度提升。B 的侧栏也会压缩画布，因此默认提供可读文字清单，图形模式仍可切换。C 适合 Wayfinder 决策地图概览，不能未经定义就将其 frontier 规则套用到所有普通 Issue。

## 基线与截图证据

`baseline-source/` 是本次仓库现有源码的逐字节快照，基线提交与每个文件的 SHA-256 在 [manifest.json](./baseline-source/manifest.json)。A 运行这些真实 `graphScope`、`renderGraph`、`reader` 模块；桥接器只提供模拟 API、窗口状态和必要回调，不是重新画一个削弱版基线。完整产品的认证、同步、列表/归属树、全局设置与平台写入不在此原型中重建，入口会禁用或明确说明。

- [A：相同实验工具壳中的现有关系图](./evidence/a-comparison.jpg)。
- [A：现有阅读器已有关系与来源页](./evidence/a-current-relations.jpg)。
- [B：局部关系与并排原因](./evidence/b-focus.jpg)。
- [B：选择关系后保留出处](./evidence/b-evidence.jpg)。
- [B：未知前置](./evidence/b-unknown.jpg)。
- [B：760 × 900 的窄窗口](./evidence/b-narrow-760.jpg)。
- [C：已关闭、当前可讨论与等待前置](./evidence/c-overview.jpg)。

本轮在 Codex 内置浏览器中实际检查范围切换、节点/关系列表选择、跨 Map、未知前置、图模式与缩放、A/B/C 切换、现有阅读器和窄窗口。查看了保存截图；临时 viewport 已恢复。检查记录：[browser-checks.json](./evidence/browser-checks.json)。修正原型桥接遗漏后，最终图模式与方案切换检查未记录新的控制台错误。未执行产品完整验收或竞品完整 UI 测试。

可访问性观察：核心操作使用原生按钮与文字状态，颜色不承担唯一含义；范围、阅读方式与方案可通过键盘聚焦。A 的图连线本身不提供可访问的关系控件，B 提供文字关系入口。但这不是完整无障碍验收，尚未进行屏幕阅读器与全流程键盘测试。

## 仍待用户判断

当前倾向是：B 作为单个 Issue 的阅读方向，C 作为整张 Wayfinder 地图的概览方向。需要用户体验后判断是否减少了阅读负担，以及哪些部分值得保留。该建议不等于采用，不关闭原型票，也不解决仍开放的阅读任务与领域语义票。

资产保留为可丢弃原型。未合并到产品，不实现 CLI、派发或业务写入。原型快照可在本地独立原型分支恢复，具体分支与提交指针记录在决策票中；本轮不推送该分支。
