# Goal Contract: 定版只读产品体验原型、修订 GLOSSARY.md/ADR-0001 并收口 Map #1 全部决策票

- Status: Ready
- Target: `docs/research/prototypes/2026-11-28-billboard-graph/`、`GLOSSARY.md`、`docs/adr/0001-graph-is-project-star-map.md` 及 GitHub 仓库 `parkth1026/wayfinder-graph` Map `#1`（含 `#4`、`#3`、`#11`、`#6`、`#12`、`#7` 与 `#1` 索引结案）
- Updated: 2026-12-12

## 原始请求

> 把不确定的赶紧收敛， 同时 快速确定 原型？

## 目标

补齐只读阅读原型的派生筛选自动展开、清除复位 `open` 与去单 Issue 局部 Graph 渲染收口，修订 `GLOSSARY.md` 全套术语并新增 `ADR-0001`，推送固定提交哈希后按精确决策映射表与拓扑依赖顺序回写关闭 Map `#1` 全部开放决策票及地图本身，解除对下游架构 `#9` 与 CLI `#5` 的产品侧前置阻塞。

## Why

- 修订前原型仍残留单 Issue 局部 Graph 渲染路径（`renderGraphDemo`/`enhanceGraph`），深层筛选命中需二次手动展开，清除条件后 `status` 口径不一，且 `GLOSSARY.md` 的 `Billboard`/`Graph` 条目仍指向旧单目标局部图，导致 Map `#1` 长期未结案并阻塞 `#9` 与 `#5`。
- 经 Codex `gpt-6.2-sol` 与 Antigravity `claude-opus-5-5` 独立交叉审查后，进一步理清了纯范围模型 `scopeFor`（供冻结 `golden v1` 校验）与局部图 UI 渲染退役的边界、清除条件复位 `status='open'` 的唯一口径，以及先解锁 `#4` 再定版原型与关票的顺序。

## 范围

做什么：
- **语义与 ADR 定稿**：修订 `GLOSSARY.md` 的 `Billboard`、`Graph` 条目，新增 `Issue 导航`、`关系来源`、`主状态`、`原生工作流`、`派生阻塞提示`、`未收录（状态未知）`；新增 `docs/adr/0001-graph-is-project-star-map.md` 记录取代 `#10` 单目标局部图定义的决议。
- **Q4 派生自动展开与清除复位**：在 `docs/research/prototypes/2026-11-28-billboard-graph/prototype.js` 采用纯派生展开模型 `effectiveExpanded`（筛选期间不修改手动集合 `expanded`）；搜索词、标签、无标签或工作流筛选生效时自动展开命中路径；筛选态 `#p-reveal` 仅在存在临时折叠的命中祖先时显示；清除条件统一复位 `status='open'` 与 `tagMatch='any'` 并还原手动折叠态。
- **C1 去单 Issue 局部图 UI（保留 `scopeFor` 与旧状态迁移）**：移除 `renderGraphDemo` 与 `enhanceGraph` 局部图渲染路径；保留纯函数 `scopeFor` 及 `golden v1` 源码接缝字面量；保留旧 `history.state.reading.view === 'graph'` 迁移至 `billboard`，并确保显式 `?view=graph` 深链优先打开项目星图 `atlas`（D5）；将 `regression.mjs` 授权退役的局部图用例 `checkDenseGraph` 等价迁移为 `checkDenseIssueNav`。
- **清理、推送与 Map `#1` 拓扑结案**：清理临时目录 `.playwright-cli/`，重建 bundle 并全量通过 `test:fixtures:full`、`test:golden:full`、`check-reading-state.mjs`、`regression.mjs` 与 3 连跑验收后推送固定 SHA；按精确决策映射表（`#4`←C1/C2/C3/D5，`#3`←D1，`#11`←Q3/Q4，`#6`←C1/D2/Q1，`#12`←Q2/D3/D5，`#7`←Q5+移交清单）与拓扑顺序回写 40 位固定 SHA 并关闭 6 张子票及 Map `#1` 根票。

不做什么：
- 不修改正式产品源码（`server/`、`web-src/`、`hub/`、`launcher/`）。
- 不修改并行架构工作区 `G:/GIT/AI_WorkFlow/wayfinder-graph-backend`。
- 不在本次原型中新增 Issue 写回（CRUD）表单（Q1=A，待 `#18` 定案后另出增量原型）。
- 不重做外层多账号/项目切换 Hub 壳与首次启动引导原型（Q2=A，外层壳按现有 Hub 演进）。
- 不新增自定义命名视图保存（Saved Views）功能（Q3=A）。
- 不修改冻结黄金基线（`docs/research/prototypes/2026-11-28-billboard-graph/fixtures/golden/v1/`）与历史归档文件。

## 强约束

- **对照物与验收尺子不可修改**：`../2-prototype/mock.html`、`../2-prototype/behavior.md`、`../2-prototype/diagram.html` 与 `./verify-prototype.mjs` 均已锁定，执行 Agent 不得篡改对照物或验收脚本消红。
- **界面复刻精度口径（C-Q1=A）**：采用状态与行为级对照（结构对照）；视觉沿用既有原型（GitHub 风格 + `shadcn/ui` 基础组件 + 固定色卡），本次变动点按 `../2-prototype/mock.html` 的结构、状态与交互验收。
- **真实浏览器 E2E 三件套防护（C-Q2=A）**：
  1. **尺子锁定**：`./verify-prototype.mjs` 内置 `build.mjs` 重建与连续 3 次独立 `BrowserContext` 校验；`regression.mjs` 除 C1 授权迁移的 `checkDenseGraph → checkDenseIssueNav` 与 `Clear → status='open'` 对齐外，不得删减既有双平台 7 档宽度回归覆盖。
  2. **判定协议**：`AC-001` 与 `AC-002` 脚本内置连续 3 次通过才返回退出码 0；出现偶发失败按 flaky 隔离上报，禁止静默重试。
  3. **禁改清单**：禁止以 `sleep`、`skip`、放宽断言或弱化哈希校验的方式让测试变绿。
- **黄金基线接缝保留不变式（B1 修复）**：`prototype.js` 必须保留纯函数 `scopeFor`、`let demo=initialDemo()` 分割标记及 `check-golden.mjs` 负控变异依赖的字面量，`npm run test:golden:full`（81 用例 / 1080 筛选向量 / 2934 断言 / 7 负控）与 `npm run test:fixtures:full` 必须全绿。
- **架构与语义不变式（C1/C2/C3/D5）**：一级视图仅含 `Billboard` 与项目级星图 `Graph`；保留旧 `history.state.reading.view === 'graph'` 向后兼容迁移，同时显式深链 `?view=graph` 优先于保存状态（D5）；双平台关系来源、未收录未知提示与主状态/原生工作流/标签/`blocked by` 分离严格写入 `GLOSSARY.md` 与 `#4` 决议。
- **正式产品零改动不变式**：`git diff --name-only 4a79b10..HEAD -- server/ web-src/ hub/ launcher/` 必须为空，且提交哈希必须已推送至远端分支。

## 自主边界

不用问，直接定：
- `prototype.js` 在 `let demo=initialDemo()` 之前的纯函数补充命名（如 `hasDeepFilter`、`effectiveExpanded`），前提是不触碰 `check-golden.mjs` 依赖的既有函数签名与负控字面量。
- `ADR-0001`、`GLOSSARY.md` 与各票 resolution 评论在完整覆盖映射裁决与 40 位固定 SHA 前提下的行文结构。

必须停下来问：
- 修改冻结 `golden v1` 基线文件或删减除 `checkDenseGraph` 以外的回归场景。
- 修改 `server/`、`web-src/`、`hub/`、`launcher/` 或 `wayfinder-graph-backend` 工作区。
- 引入新的 npm 依赖，或遇到 GitHub 权限异常无法完成真实评论/关票。

## 读什么

- `../2-prototype/behavior.md`（确认版行为对照表）
- `../2-prototype/mock.html`（确认版交互对照 Mock）
- `../2-prototype/diagram.html`（确认版架构与流程视图）
- `GLOSSARY.md`（领域术语表）
- `docs/agents/domain.md`（领域文档与 ADR 冲突标注规范）
- `docs/agents/fixtures.md`（统一 fixture 与 golden 门禁规范）
- `docs/agents/triage-labels.md`（5 个 Matt 分诊标签映射）

## 验收条件

- AC-001: 重建原型 bundle 后，Billboard 搜索/标签筛选在连续 3 次独立浏览器上下文中自动展开精确命中与祖先路径集合、筛选态 `#p-reveal` 按折叠覆盖动态显隐、清空输入或点「清除条件」复位 `status='open'` 与 `tagMatch='any'` 并仅保留手动展开项、空结果展示隐藏提示、仅切状态保持根项折叠，且 `test:fixtures:full` 与 `test:golden:full` 全绿。
  - Verify: [A] `node .aes-workflow/grilling/2026-12-11-product-experience-and-prototype/3-contract/verify-prototype.mjs --check=q4 && npm run test:fixtures:full && npm run test:golden:full` → 退出码 0
- AC-002: 原型源码已移除 `renderGraphDemo` 与 `enhanceGraph` 局部图渲染且保留 `scopeFor`；在连续 3 次独立浏览器上下文中验证一级视图仅含 `billboard` 与 `atlas`、旧 `history.state` 兼容迁移至 Billboard、显式 `?view=graph` 深链优先进入星图、GitHub `#141` 显示 `blocked by #126`、GitLab 切换仓库后隐藏并禁用原生工作流下拉。
  - Verify: [A] `node .aes-workflow/grilling/2026-12-11-product-experience-and-prototype/3-contract/verify-prototype.mjs --check=c1c2c3` → 退出码 0
- AC-003: `GLOSSARY.md` 已按条目修订 `Billboard`（去除旧局部 Graph 表述）与 `Graph`（项目级关系星图），并完整包含 `Issue 导航`、`关系来源`、`主状态`、`原生工作流`、`派生阻塞提示`、`未收录（状态未知）` 六项定义；`docs/adr/0001-graph-is-project-star-map.md` 已落盘并显式标注取代 `#10` 单目标局部图定义。
  - Verify: [A] `node .aes-workflow/grilling/2026-12-11-product-experience-and-prototype/3-contract/verify-prototype.mjs --check=glossary` → 退出码 0
- AC-004: `.playwright-cli/` 不存在，`4a79b10..HEAD` 范围内 `server/`、`web-src/`、`hub/`、`launcher/` 零改动，语义提交与定版原型提交均已推送远端；Map `#1` 下 `#4`、`#3`、`#11`、`#6`、`#12`、`#7` 均含精确 40 位固定 SHA 的 resolution 评论且关闭时间满足拓扑依赖顺序，根票 `#1` 索引已更新并处于 `CLOSED` 状态。
  - Verify: [A] `node .aes-workflow/grilling/2026-12-11-product-experience-and-prototype/3-contract/verify-prototype.mjs --check=closeout` → 退出码 0

## 交付后人工复核

- 在 760×850 桌面半屏窗口打开 `docs/research/prototypes/2026-11-28-billboard-graph/index.html`，抽检「输入 `lease` 自动展开 `#100 → #119` → 清除条件恢复折叠态 → 切项目星图点星预览并多层回退」确认观感满意 — 证据：远端固定提交 `7a684ab495bcab8950db29a96b022b3a32d3941c`。

## 访谈记录

### 第 1–3 轮（用户裁决汇总）

- **范围与交互裁决**：Q1=A（先锁只读阅读原型，写回待 `#18` 后另出增量）、Q2=A（只锁单项目内阅读，外层壳沿用 Hub）、Q3=A（首期不做自定义命名视图）、Q4=A（筛选自动展开命中路径，清除后恢复原折叠态）、Q5=A（定版原型 + 修订术语 + 收口 Map `#1`，暂不改产品源码）；确认 C1（去单单局部图 + 改 GLOSSARY）、C2（双平台来源与冲突/未知兜底）、C3（状态/工作流/标签/`blocked by` 分离）及默认项 D1–D5。
- **对照物与验收口径**：确认 `mock.html`、`behavior.md`、`diagram.html`；C-Q1=A（状态与行为级结构对照）、C-Q2=A（Playwright 真实浏览器 + golden + 交付后 760px 抽检）、C-Q3=A（命令核验文件、零产品 diff 与 `gh` 关票回执）。

### 第 4 轮（双模型对抗审查修订）

经 Codex `gpt-6.2-sol` 与 Antigravity `claude-opus-5-5` 独立只读审查，修订收口 B1–B5 与 Major 缺口：明确保留 `scopeFor` 供冻结 `golden v1` 使用、授权 `checkDenseGraph → checkDenseIssueNav` 迁移、统一 `Clear` 复位 `status='open'`、补齐 `GLOSSARY.md` 的 `Billboard` 修订与 `ADR-0001`、补齐决策到 6 票映射表，并将 `verify-prototype.mjs` 升级为内置 `build.mjs`、3 连跑精确 ID 集合断言、40 位远端 SHA 与拓扑 `closedAt` 校验。

## 设计取舍

### D-1 纯派生展开模型 vs 状态快照复制

采用纯派生函数 `effectiveExpanded = hasDeepFilter ? (expanded ∪ expandedDuringFilter ∪ ancestors(hits)) \ collapsedDuringFilter : expanded`，筛选期间永不改写手动集合 `expanded`，清除条件仅清空临时覆盖并复位 `status='open'`，消除复制快照再回写的同步与刷新持久化风险。

### D-2 局部图 UI 退役与冻结 `golden v1` 解耦

冻结 `golden v1` 锁定的是 `scopeFor` 的后代加直接外部关系范围语义，而非局部图 DOM 画布。保留 `scopeFor` 纯函数并仅移除 `renderGraphDemo`/`enhanceGraph` 渲染入口，既彻底消除双 Graph 心智冲突，又无需破坏或重写 2934 条冻结黄金基线断言。
