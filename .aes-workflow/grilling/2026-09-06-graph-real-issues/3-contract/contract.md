# Goal Contract: graph-prototype 直读真实 GitLab issue（列表 + map 图 + issue 闭包图）

- Status: Ready
- Target: `docs/uiux/design/graph-prototype`（宿主 `apps/*`、`extensions/` 零改动）
- Updated: 2026-09-06

## 原始请求

> 现在G:\GIT\AI_WorkFlow\aes-agent-manual\docs\uiux\design\graph-prototype 把这个 prototype 要变成 真实的能够读取 issue 不仅是在做 mock数据。之前有一部分参考信息G:\GIT\AI_WorkFlow\aes-agent-manual\.aes-workflow\grilling\2026-09-02-gitlab-graph-viewer\ 在这里，仅供参考不是继续这个 。 你可以先从 双向 steelman 来 问第一个问题开始。

后续补充（照录）：

> 有一个 list 可以查看所有的 issue。如果点开 map，就可以查看这个 map 完整的平台；点开每个 issue，也能打开该 issue 相关联的所有上下文和上下游

> 所属，就这个 issue 的上下游 。 所有都这样 ， 只是map是特殊对待 。 打开常规issue 也显示完整 上下游。

> 可以继续往下走 ， 但是 aes-prototype阶段， 因为我们已经有原版界面了。 你只要告知 原版界面 哪里需要改动即可，我会再找 设计工具去好好设计一下。 尽量做到真实的前端。

> 你要把change 做成 html给我看啊

## 目标

graph-prototype 从静态 mock 升级为真实读取自建 GitLab issue 的设计评审载体：全量 issue 列表 + map 完整图 + issue 上下游闭包图，加载时拉取、手动刷新，两个 mock 数据集原样保留。

## Why

- mock 数据验证不了信息架构在真实数据形态（约 140 票、跨 map 依赖、仅 native link 的证据票关联）下是否成立。
- 真实数据进入已锁定的三栏 shell 后，设计验证发生在真实数据上；issue→graph 的 schema 映射是后续任何产品化路线的必经资产。

## 范围

做什么：

- Vite middleware 新增 `/api/prototype/live/*`（index / map/:iid / issue/:iid / refresh），服务端经 glab CLI 只读拉取并派生图。
- 前端新增 issue 列表视图与图导航（map / issue 两种图入口），按 `../2-prototype/ui-change-map.html` 的 15 处改动点落位。

不做什么：

- 不改 `apps/*`、`packages/*`、`extensions/`、根 workspace 与 lockfile。
- 不写 GitLab（不建票、评论、关闭、打 label）。
- 不做轮询 / webhook / 推送；不做 GitHub；真实模式不启用 Agent 面板；不动两个 mock 数据集与其行为。
- 视觉细节（配色 / 间距 / 图标 / 动效）不在本次验收范围（Q6=A 状态级口径）。

## 强约束

- 宿主零改动：改动只落 `docs/uiux/design/graph-prototype/**` 与本 issue 目录（`.aes-workflow/**`）。
- 既有 `/api/prototype/datasets*` 端点、`server/data` 两份 mock JSON、sim-journey 与 map-73-snapshot 的全部行为逐字节不变。
- token 与 `git.51vr.local` 主机名不进前端 `src/` 与 `dist/`；GitLab 读取只发生在服务端 glab 子进程。
- 边语义：`Part of` 决定归属；`Blocked by` 是阻塞强边；native `relates` 是关联弱边且**不参与**闭包传递。
- 错误态讲真相：`/live/*` 失败返回非 200 的 `{error,kind,hint}`，UI 显示错误种类与处置建议，不静默回退、不以 mock 冒充真实。
- `2-prototype/` 下六件确认版对照物不可修改；执行 Agent 改产品，不改对照物。
- debug chrome 边界语义不变（round 19 裁决）；README debug 节按真实模式导航改写。
- 验收若复用已在跑的 8174 vite 实例，须先重启加载最新 server 代码（vite.config / middleware 改动不热更）。

## 自主边界

不用问，直接定：

- live fetcher 模块位置与拆分、glab 调用并发与缓存策略、自动布局算法与 lane 规则、深链 URL 格式、列表排序 / 筛选实现、错误分类与文案、api-mock 报文的字段名微调（报文形不变）、Inspector 摘要截断长度。

必须停下来问：

- 给 prototype `package.json` 新增任何 dependency；改 `PrototypeDataset/RawNode/RawEdge` schema 或既有端点报文；动两份 mock JSON 或其任何行为；改动越出 prototype 目录；触碰强约束中任何一条；修改确认版对照物或冒烟脚本的判定标准。

## 读什么

- `../2-prototype/ui-change-map.html` — 界面对照物，状态级口径的 15 处基准
- `../2-prototype/ui-change-list.md` — 同源 markdown 版，含原版区域行号
- `../2-prototype/behavior.md` — 10 条变化行 + 不变清单
- `../2-prototype/api-mock.md` — `/live/*` 报文结构与已锁定约定
- `../2-prototype/example-run.md` — 4 个运行场景
- `../2-prototype/diagram.html` — 架构拓扑事实源

## 要落盘的东西

- D-01: `./smoke-live.mjs` — [A] 冒烟脚本（已落盘；AC-001/002/003/006 的 Verify 载体，实现完成后应全绿）

## 验收条件

- AC-001: 进入真实数据集返回全量列表且排序正确——`/api/prototype/live/index` 返回 JSON：counts（total>120、open+closed=total、maps≥9）；issues 逐行含 iid/title/state/labels/isMap/mapIid/updatedAt；isMap ⇔ `wayfinder:map` label；已知 open map（#1/#18/#82/#89/#98/#110/#129）全在场；open 全部排在 closed 之前。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-06-graph-real-issues/3-contract/smoke-live.mjs index` → 退出码 0（脚本自起或复用 8174；前置：本机 glab 已认证）
- AC-002: map 完整图——`/live/map/82` 返回 PrototypeDataset 形（id 前缀 live、truth=LIVE、story 含 #82）；discovery 节点含 #82（kind=map）/#83/#84/#85；存在子票→map 的 derived 边与 #84↔#83 的 blocks 边；边 kind ∈ 5 值闭集；无悬空边；delivery 相为空。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-06-graph-real-issues/3-contract/smoke-live.mjs map` → 退出码 0
- AC-003: issue 闭包图——`/live/issue/85` 的 discovery 节点必含 #85/#82（map）/#83/#84（真实正文关系：#85 = Part of #82 · Blocked by #83,#84），必不含 #89/#98（无关 map 的票）；边 kind 闭集；无悬空边；delivery 空。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-06-graph-real-issues/3-contract/smoke-live.mjs issue` → 退出码 0
- AC-004: 错误态讲真相——glab 不可用（登出或移出 PATH）时 `/live/*` 返回非 200 的 `{error,kind,hint}`，UI 显示错误种类与处置建议，不出现假数据，mock 数据集仍可正常切换。
  - Verify: [C] 手动：临时 `glab auth logout`（或把 glab 移出 PATH）并重启 vite，浏览器进入真实数据集，核对错误面文案与 mock 数据集可用性；验完恢复认证
- AC-005: 界面 15 处改动点按状态级口径逐处成立（结构存在 + 状态映射正确）：列表行字段 / 排序 / map 行标识、返回导航与焦点标题、深链直达与失效回落、加载态、刷新与 fetchedAt、错误态、Story 徽标、Pulse 统计（map：停等 / 进行中 / 已收口 / frontier；issue：闭包上下游计数）、Delivery NOT_CONNECTED 空态、契约条→数据来源条、LIVE 标识、筛选映射、Inspector why/next/meta/在 GitLab 打开、Agent 面板禁用。
  - Verify: [C] 对照 `../2-prototype/ui-change-map.html` 15 处逐点核对（视觉细节不判）
- AC-006: 安全与回归边界——前端 `src/` 零 `git.51vr.local` / `glpat-` 字面量；改动不越出 `docs/uiux/design/graph-prototype/**` 与 `.aes-workflow/**`；`server/data` 两份 mock JSON 逐字节未改。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-06-graph-real-issues/3-contract/smoke-live.mjs boundary` → 退出码 0

## 挡着的事

- None.（glab 已认证实测可用；换机器验收 AC-001/002/003 前需 `glab auth login`。）

## 残留风险

- 首屏时延不设数值门槛，以「非分钟级 + 有加载态指示」为界 — 错了会怎样：慢到不可用要等人工验收才发现。
- Q6 复刻精度用户同时贴出 A/B 未点名，按推荐记 A（状态级）— 错了会怎样：若本意是更松的结构对照，AC-005 属超严验收（多验不损执行，可翻）。
- 视觉细节不判（Q6=A）— 错了会怎样：视觉回归无自动拦截，依赖设计稿人工对照。
- 冒烟复用已在跑的 8174 实例可能载有旧 server 代码 — 已用强约束「验收前重启」缓解；违反时冒烟绿但测的是旧代码。

## 访谈记录

（rounds 1–7 的聚合定稿，百分比照原样保留。）

### 第 1 轮（1-interview）

| 问题     | 候选（带当时百分比）                                  | 推荐 | 用户选了 |
| -------- | ----------------------------------------------------- | ---- | -------- |
| 落点路线 | A prototype 直读 55 / B 产品切片重启 30 / C 两步走 15 | A    | A        |

### 第 2 轮

| 问题         | 候选                                               | 推荐 | 用户选了                                                      |
| ------------ | -------------------------------------------------- | ---- | ------------------------------------------------------------- |
| 真实模式范围 | A 单 Map 55 / B Map 列表+单图 35 / C 全局图 10     | A    | 自定义：全量 list + map 完整图 + issue 上下文上下游（翻推荐） |
| 实时性口径   | A 加载拉取+手动刷新 60 / B 轮询 25 / C 快照脚本 15 | A    | 本轮未答，第 3 轮补答 A                                       |

### 第 3 轮

| 问题              | 候选                                                     | 推荐 | 用户选了                                                |
| ----------------- | -------------------------------------------------------- | ---- | ------------------------------------------------------- |
| issue 视图构成    | A 所属 map 全图+高亮 60 / B 1-hop 25 / C 递归连通分量 15 | A    | 自定义：所属 map 节点 + Blocked by 上下游闭包（翻推荐） |
| native links 进图 | A map 视图读 50 / B 全量 25 / C 不读 25                  | A    | B 全量（翻推荐）                                        |
| 实时性（结转）    | 同第 2 轮                                                | A    | A                                                       |

### 第 4 轮（1-interview 确认 + 默认区）

| 问题 / 条目                                                                                  | 档   | 用户                       |
| -------------------------------------------------------------------------------------------- | ---- | -------------------------- |
| Q4 语义 = 中心闭包（map 节点 + Blocked by 传递闭包，无关兄弟不出现；map 点击 = 完整 map 图） | 确认 | 确认（「可以继续往下走」） |
| native 边不参与闭包传递 / 错误态讲真相 / 时延无门槛 / 深链支持                               | 默认 | 未反对                     |

### 第 5 轮（2-prototype）

| 问题           | 候选                                                     | 用户选了                                        |
| -------------- | -------------------------------------------------------- | ----------------------------------------------- |
| 界面对照物形态 | mock.html（默认） vs ui-change-list 改动清单（用户指令） | 改动清单；后补「做成 html」→ ui-change-map.html |

### 第 6 轮（2-prototype 确认）

| 条目                                                                              | 档   | 用户                    |
| --------------------------------------------------------------------------------- | ---- | ----------------------- |
| Pulse 统计口径 / Agent 面板禁用 / tabs 占位+契约条换数据来源条 / 六件对照物确认版 | 确认 | 确认（「好的 请继续」） |

### 第 7 轮（3-contract）

| 问题           | 候选                                                  | 推荐 | 用户选了                                       |
| -------------- | ----------------------------------------------------- | ---- | ---------------------------------------------- |
| 复刻精度口径   | A 状态级 55 / B 结构对照 20 / C 双轨 15 / D 像素级 10 | A    | A（同时贴 A/B 未点名，按推荐记，残留风险已记） |
| 验证深度组合   | A 冒烟+手动+边界 60 / B +黄金用例 25 / C 全手动 15    | A    | A                                              |
| 六条 AC 后果句 | —                                                     | —    | 随 Q7-A 隐含确认                               |

默认区定下且未被翻的条目（摘要）：仅 GitLab 不含 GitHub；不继承 2026-09-02 待裁决项；mock 数据集保留；真实模式 delivery 空态；边派生认正文约定；坐标服务端自动生成；why/next 降级映射；凭据走本机 glab；列表全量含 closed；列表与图导航属正式界面。

被翻的三个推荐（Q2/Q4/Q5）同指「更大更完整的真实数据视图」，当时的推荐判断系统性偏保守。

## 设计取舍

### D-1 图派生放服务端并复用 PrototypeDataset schema

| 方案                | 怎么做                                                          | 代价                                                                       | 为什么没选                     |
| ------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------ |
| A 客户端派生        | 前端拿原始 issue 数据，在浏览器里解析正文、算闭包、做布局       | 解析 / 闭包 / 布局逻辑进组件层，与 mock 数据集耦合加深，出现两套图语义真相 | 图语义分裂，后续产品化不可迁移 |
| B（选定）服务端派生 | vite 服务端拉取 + 派生 + 自动布局，直接返回 PrototypeDataset 形 | 服务端多一层派生代码                                                       | 无                             |
| 什么都不做          | 保持 mock                                                       | 目标即真实数据                                                             | 目标不允许                     |

选定 B。理由：UI 图组件零改动复用；mock 与真实共用一套 schema，对照成本最低；闭包与全量布局在服务端用 node 计算不受浏览器约束。落进契约的形态：强约束「mock 端点与 schema 不变」+ api-mock 已锁定约定「真实图复用 PrototypeDataset/RawNode/RawEdge」。
