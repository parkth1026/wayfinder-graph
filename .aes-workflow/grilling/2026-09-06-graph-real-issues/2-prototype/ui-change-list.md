<!-- draft v1 | published 2026-09-06T14:30:00Z
     用户意见：待确认（首轮产出）
     状态：confirmed · 用户确认 2026-09-06（「好的 请继续」） -->

# 原版界面改动清单: 真实模式（live GitLab）

**给谁用**：交给设计工具做视觉设计的结构输入。本清单锁定**改哪里、放什么数据、什么交互**；
视觉（配色、间距、图标、动效）由设计工具定，回来后按本清单逐处对照。
**裁决来源**：`1-interview/rounds.jsonl` Q1–Q5 与 round 2–4 默认区；界面基线 = 2026-09-06 源码。

区域引用：`Page` = `src/GraphIntegrationPrototypePage.tsx`，`Canvas` = `src/PrototypeGraphCanvas.tsx`。

---

## A. 全新 surface：issue 列表视图（最大新增，原版没有对应物）

**现状**：不存在任何列表界面；进入 prototype 直接是图工作台。

**新增**：真实数据集的落地视图，全部 issue（约 140：54 open + 86 closed）一屏可扫。

- 列表行字段（数据语义，视觉由设计定）：`iid`、标题、状态（opened/closed）、类型徽标（`wayfinder:map` / `wayfinder:research|prototype|grilling|task` / 普通票）、所属 map（`Part of` 派生，无则空）、更新时间。
- **map 行特殊对待**：9 个 map 行需与普通行可区分（用户裁决：点开 map = 完整 map 图）。
- 交互：点 map 行 → 该 map 完整图；点普通行 → 该 issue 上下游闭包图；行内直达 GitLab 链接。
- 控件：搜索（标题/iid）、open/closed 筛选（默认 open 优先按更新时间排序）。
- 状态面：加载中（全量拉取，秒级~十秒级，需进度/加载指示）、空结果、错误（见 F）。

**设计开口**：列表布局（表格 vs 卡片流）、map 行的视觉层级、信息密度。

## B. 导航与返回

**现状**：`Page:243-260` header 固定显示 `Graph 工作台 · {数据集 label}` + Agent/Graph 切换按钮；无返回概念。

**改动**：真实模式图视图的 header 增加**返回列表**入口；标题携带当前焦点（`Map #98 · …` / `Issue #85 · …`）。Agent/Graph 切换按钮在真实模式禁用（见 G）。

**深链**（round 4 默认 4）：URL 携带数据集与焦点（map/issue iid），格式执行 Agent 定，刷新/分享后定位不丢。

## C. 进入与状态层

1. **数据集入口**（`Page:484-489` debug 面板「数据集」选择器）：catalog 新增第三条目「真实 · GitLab」。debug 面板本身不动（round 19 边界），但 truthLine（`Page:519-526`）为真实数据集显示 LIVE 说明（如「实时读取 git.51vr.local · 手动刷新」）。
2. **加载态**（现状：仅 `Page:194-200` 一行「正在连接…」）：真实模式进入时覆盖列表与图区域，显示拉取进度与「非分钟级」等待指示。mock 数据集加载行为不变。
3. **手动刷新**（全新控件，Q3=A）：真实模式常驻刷新按钮 + 最近拉取时间戳（`fetchedAt`）。刷新保留当前焦点与选中节点（若仍存在）。
4. **错误态讲真相**（round 4 默认 2）：glab 未认证 / 网络失败 / GitLab 报错 → 显示错误种类与原因（如「glab 未认证：运行 glab auth login」），**不静默回退**；mock 数据集入口保持可用（提示可切换）。

## D. 图视图既有区域的真实模式映射

| #   | 区域       | 现状（行号）                                                      | 真实模式改动                                                                                                                                                                                           | 留给设计工具                           |
| --- | ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 1   | Story 区   | `Page:262-279`（eyebrow + h1 + badges）                           | map 图：h1 = map 标题，badges = map 状态/子票进度（open/closed 计数）；issue 图：h1 = issue 标题，badges = 状态/类型/所属 map                                                                          | 徽标词表与色调                         |
| 2   | Pulse 卡   | `Page:281-306`（amber 卡：pulseLabel/title/copy + 演练按钮）      | map 图：子票统计（如「停等 0 · 进行中 N · 已收口 M」+ 当前 frontier 票）；issue 图：闭包内阻塞统计（上游 N · 下游 M）。「认可并续推」按钮仅 sim-journey 出现的先例（`Page:298`）延续：真实模式无此按钮 | 统计口径的呈现形式（影响面待裁决项 1） |
| 3   | Phase tabs | `Page:308-321`（Discovery/Delivery）                              | 真实模式只承载 Discovery 相；Delivery 相为 NOT_CONNECTED 空态（先例：map-73-snapshot `deliverySub`）。建议保留 tab 占位以维持布局稳定，空态文案待设计                                                  | 保留占位 vs 隐藏（影响面待裁决项 3）   |
| 4   | 契约条     | `Page:322-331`（「契约锁定后进入执行图 · wave 推进…」+ 跨图追溯） | mock 专属文案；真实模式建议隐藏或替换为数据来源条（「实时 · git.51vr.local · fetchedAt」）                                                                                                             | 替换文案 vs 隐藏（影响面待裁决项 3）   |
| 5   | 图标题栏   | `Page:332-348`（graph.title/subtitle + 搜索 + `Map` 徽标）        | subtitle 携带拉取时间；`Map` 徽标 → 真相分级标识（LIVE），mock 数据集维持原样                                                                                                                          | LIVE 标识形态                          |
| 6   | 筛选栏     | `Page:349-378`（全部/可启动/阻塞停等/一跳聚焦 + zoom）            | 筛选条件映射到真实状态词汇：可启动 = open 且无未完成 blocker；阻塞停等 = 有 open blocker；一跳聚焦 = 中心节点直接邻域。zoom 不变                                                                       | 筛选词表微调                           |

## E. 画布（`Canvas`）

1. **边类型**：既有 4 类（`Canvas:66`、`137-142`）。真实模式映射：`Blocked by` → `blocks`（红虚线，既有）；`Part of` 归属边 → 建议 `derived`（muted）；**native relates → 新增弱边类型**（Q5=B 全量进图；round 4 默认 1：只对已入图节点显示、不参与闭包传递）。弱边视觉需与 blocks 强边明确区分（设计开口：线型/颜色/端点样式）。
2. **节点 kind 配色**（`Canvas:144-150`）：`wayfinder:<type>` label → kind（map/research/prototype/grilling/task）；普通票/evidence 票的 kind 归类待设计。
3. **节点状态徽标**（`Canvas:152-158`）：GitLab state（opened/closed）映射进现有 tone 表；`Canvas` 现有 OPEN→warning、CLOSED→success 可直用，是否增加 assignee 展示留给设计。
4. **跨 map 外部节点**：issue 闭包传到其他 map 的票时，这些节点需有「外部」标识（不属于当前 map），视觉待设计。
5. **自动布局**（round 2 默认 4）：真实数据无手工 x/y，服务端按 lane 分层生成；画布尺寸（现固定宽 640，`Canvas:53`）随节点数自适应。布局观感与 mock 手工布局不同，需在真实数据下重新目检。

## F. Inspector（`Page:777-813` Sheet）

- `为什么在这里`（why）：真实模式取正文摘要/决议 gist（截断 + 全文看 GitLab）；`下一动作`（next）：无结构化来源，兜底文案（round 2 默认 5）。
- meta 区（`Page:806-808`，mono 块）：真实字段 = `iid · state · labels · assignee · updated`。
- **新增「在 GitLab 打开」**：外链按钮（issueBaseUrl 已在 catalog，节点点击直达 GitLab 的落点）。

## G. Agent 面板（`Page:585-775`，仅 Agent+Graph 模式）

mock 会话内容与真实数据无关。建议：**真实模式固定 graph-only，Agent/Graph 切换按钮禁用**（含占位说明「Agent 协作面属产品阶段」）；mock 数据集内该模式行为不变。→ 影响面待裁决项 2，待你确认。

## H. 不动清单（设计工具不要动这些）

- sim-journey / map-73-snapshot 两个数据集的全部行为：场景演练、认可并续推、Agent+Graph 模式、双 tab 语义。
- debug 控制面板（数据集/主题/场景/页面选择器）的存在与边界语义；仅 README 的 debug chrome 节文字需改写（round 3 默认 2）。
- 主题切换（dark/light）、zoom 交互、Inspector 结构、画布节点卡片信息结构（label/status/title/meta）。
- 宿主仓库 `apps/*`、`extensions/` 零改动（Q1=A）。

---

## 汇总：新增 3 个界面块 + 既有 6 区域映射 + 3 个待你拍板的呈现取舍

新增：issue 列表视图（A）、加载/刷新/错误状态面（C）、Inspector GitLab 链接（F）。
映射：header/Story/Pulse/Phase tabs/契约条/图标题栏/筛选栏/画布/Inspector（B/D/E/F）。
待拍板：① Pulse 统计口径呈现；② Agent 面板真实模式禁用与否；③ Phase tabs/契约条保留占位 vs 隐藏。
