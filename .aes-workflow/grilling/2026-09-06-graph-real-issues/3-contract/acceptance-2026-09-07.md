# 验收记录 · graph-real-issues goal contract（2026-09-07）

## 复审、修复与重验（2026-09-07 22:45–22:56 +08:00）

首次“完成”结论经 Standards/Spec 双轴复审后判定为 `REQUEST CHANGES`，本轮已修复并重验：

- 修复 issue 分页在 20 页静默截断：持续读取到短页；100 页安全上限触发时 fail-closed 返回 `gitlab` 错误，不再把部分列表冒充全量。
- 修复 `Blocked by` 环中同一节点同时进入 upstream/downstream 时重复输出；`uniqueClosureMemberIids` 对 IID 求并集。合成 A↔B 环探针 PASS（`84,83,87` 唯一）。
- 修复刷新后焦点或选中节点消失：回落列表、清理图/Inspector 状态并显示原因；不再进入通用错误面或静默改选。
- live 模式进入时强制 graph-only，debug 页面选择器仅保留「仅 Graph（LIVE 固定）」；普通 issue 类型改为统一 Badge。
- 收紧 wire error kind 为五值 union；无效 JSON 与未知服务端处理错误归类为 `gitlab`，不再谎报 `network`。

复验结论：

- `PASS`：prototype `pnpm run build`（tsgo + Vite production build）。
- `PASS`：`smoke-live.mjs all` 42/42；当次权威 GitLab 快照 147 票（open 51 / closed 96 / map 9）。
- `PASS`：真实 Playwright 页面（本轮捕获的 8176 实例）：列表、Map #82、Issue #85 深链、无效深链回落、Inspector、Delivery NOT_CONNECTED、open/closed/search、LIVE graph-only 均通过。
- `PASS`：移除 glab PATH 的独立 8177 实例返回 `502 {kind:"network"}`；浏览器显示错误原因/建议，无假数据，并可切回 sim-journey。
- `PASS`：`git diff --check`；前端 src/dist 无主机名或 token 字面量；两份 mock JSON 无 diff；lockfile 与宿主目录无本轮改动。
- `NOT_RUN`：刷新后远端真实删除当前焦点/选中节点。该场景需要写 GitLab，违反本 contract 的只读边界；已用代码路径审查覆盖，未冒充真实 PASS。

实现完成并全量验收。目标：graph-prototype 直读自建 GitLab issue（全量列表 + map 完整图 + issue 上下游闭包图），加载时拉取、手动刷新，两个 mock 数据集原样保留。

## 改动面（全部在 `docs/uiux/design/graph-prototype/**`）

- `server/liveGitlab.ts`（新增）：glab 子进程只读拉取（列表分页 + 145 票 native links 并发 8）、`Part of`/`Blocked by` 正文解析、闭包派生、lane 布局、错误分类（kind 闭集 5 值）、快照缓存 + in-flight 合并。
- `vite.config.ts`：挂 `/api/prototype/live/{index,map/:iid,issue/:iid,refresh}` middleware（dev + preview）。
- `src/prototypeModel.ts` / `src/graphDataSource.ts`：live 报文类型、live 客户端（`LiveRequestError` 携带 `{error,kind,hint}`）、`PrototypeGraph.width`；既有类型与 mock 通道未动。
- `src/GraphIntegrationPrototypePage.tsx`：live 模式状态机（列表 ↔ 图、深链 `?dataset=live&map=82|&issue=85`、失效回落、刷新保焦点、加载态、错误面）；`LiveWorkspace` / `LiveIssueListView` / `LiveErrorPanel` / `LiveLoadingStage`；catalog 前端追加第三条目「真实 · GitLab」（datasets 端点报文不动）；NodeInspector 增加可选「在 GitLab 打开」外链。
- `src/PrototypeGraphCanvas.tsx`：`relates` 弱边（emerald 点线，与 blocks 强边区分）、画布宽度自适应（≥640）、live 筛选映射（可启动=open 无 open blocker；阻塞停等=open 有 open blocker；一跳聚焦=中心直接邻域）；mock 路径筛选逻辑不变。
- `README.md`：新增 Live mode 节（端点、行为契约、glab 前置）、Run 节导航与 Verify 措辞更新。

## 逐条 AC 证据

- **AC-001**（[A] `smoke-live.mjs index`）：PASS 10/10——145 票（>120）、open 50 + closed 95 = 145、maps 9（≥9）、字段齐、isMap ⇔ label、open map #1/#18/#82/#89/#98/#110/#129 全在场、open 全前。
- **AC-002**（[A] `map`）：PASS 16/16——live-map-82 / LIVE / story 含 #82；节点 #82–#85 在、#98 不在、#82 kind=map；边 kind ∈ 闭集 5、无悬空、delivery 空；derived（子票→map）与 #84↔#83 blocks 边在场。
- **AC-003**（[A] `issue`）：PASS 13/13——#85/#82/#83/#84 在、#89/#98 不在、#82 kind=map、闭集、无悬空、delivery 空。
- **AC-004**（[C] 手动，PATH 隔离法模拟「glab 移出 PATH」，keyring 认证未触碰）：隔离 PATH 重启 vite 后 `/live/*` → `502 {error:"glab 不可用",kind:"network",hint:"…安装 glab CLI 后重启 vite 再试"}`；浏览器错误面显示错误种类 + 处置建议 + 重试，无假数据；debug 面板切回 sim-journey 正常渲染（11 节点）；恢复正常 vite 后 live/index 200。
- **AC-005**（[C] 真实浏览器对照 15 处，状态级口径；DOM/数值断言）：
  1. 列表行 7 列字段、145 行、open 50 全前且 updatedAt 降序、9 map 行（MAP 徽标 + violet 底）。
  2. 返回列表按钮 + header 携带焦点（`Graph 工作台 · Map #82 · …` / `Issue #85 · …`）。
  3. 深链 `?dataset=live&map=82` / `&issue=85` 直达；`&issue=9999` 回落列表 + 「深链失效：issue #9999 not found」提示，URL 清回 `?dataset=live`。
  4. 加载态覆盖（`data-testid=live-loading` + 10–30s 说明）；mock 加载行为不变。
  5. 手动刷新：fetchedAt 04:36 → 04:40 更新；列表与图两处刷新按钮；刷新后列表保持。
  6. 错误态见 AC-004。
  7. Story 徽标：map = MAP OPEN / 子票 6 · open 6 / LIVE；issue = OPEN / 类型 grilling / 所属 map #82 / LIVE。
  8. Pulse：map = 停等 5 · 进行中 0 · 已收口 0 + frontier #83；issue = 上游 2 · 下游 2。
  9. Delivery 相 NOT_CONNECTED 空态（0 节点 + 空态文案），tab 占位保留。
  10. 契约条 → 数据来源条（`实时 · git.51vr.local/neon/TWE/aes-agent 只读 · 拉取于 <ts>`）；mock 契约条原样。
  11. LIVE 标识：图标题栏 LIVE badge（mock 保留 Map badge）。
  12. 筛选映射：全部 7 / 可启动 2（#82,#83 = frontier 口径一致）/ 阻塞停等 5（#84–#88）/ 一跳聚焦 = 中心直接邻域（含 relates 邻居）。
  13. Inspector：why=正文摘要、next=兜底、meta=`#85 · opened · wayfinder:grilling · — · 08-31`、「在 GitLab 打开」→ `…/issues/85`。
  14. Agent 面板：切换按钮 disabled（title「Agent 协作面属产品阶段」）；mock 内该模式可用。
  15. 列表控件：搜索（标题/#iid/label）+ 全部/Open/Closed 筛选 + 行内外链 + 空结果态。
- **AC-006**（[A] `boundary`）：PASS 3/3——`src/` 与 `dist/` 零 `git.51vr.local`/`glpat-`（dist 另行 grep 复核）；git status 改动仅 prototype + `.aes-workflow/**`；`server/data` 两份 mock JSON 逐字节未改。

## mock 数据集回归（不变清单）

- sim-journey：默认加载、SIM-JOURNEY story、演练场景选择器、认可并续推按钮、Agent+Graph 切换可用、契约条与 Map badge 原样。
- map-73-snapshot：切换正常、9 节点、真相分级 truthLine 原样。
- `/api/prototype/datasets*` 端点代码零改动（报文 = 原文件原样返回）。

## 边语义实证

- #85 闭包 = {85, 82(map), 83, 84 上游, 87, 88 下游}；#86（无 Blocked by 关系的兄弟票）不出现——「无关兄弟不出现」成立。
- map #82 图边：blocks 10 / derived 6（6 子票 Part of）/ relates 16（native 全量进图、两端已入图才显示）。
- relates 不参与闭包传递：#87/#88 与 #85 的 relates 边未把二者外邻居拉入图。

## 验证环境备注

- glab 1.113.0 已认证（keyring）；GitLab 15.0.5-ee REST；`glab issue view --output json` 与 `glab api` 输出均为单行 JSON。
- 冒烟脚本多次运行（自起 vite + 只回收自起 PID）；验收用 8174 实例在改动后重启加载新 middleware。
- 最终状态：`smoke-live.mjs all` RESULT: PASS（42/42）；`pnpm run build` 通过；正常 vite dev 已重启在 8174。
