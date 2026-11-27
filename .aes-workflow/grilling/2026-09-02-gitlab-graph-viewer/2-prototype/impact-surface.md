# 影响面扫描: graph-workflow Phase 1 — GitLab Issue Graph Viewer

- 日期：2026-09-06
- 判据：Phase 1（新建 `graph-workflow` Extension + 第一期 Issue Graph Viewer，只读、一期仅 GitLab）落地后，程序在哪些地方跑起来不一样、谁会看见。
- 上游：`../1-interview/context.md`（四分类）；视觉权威 `docs/uiux/design/graph-prototype/`（三栏 shell，debug 控件禁止进产品）；父级对照物 `../../2026-08-30-aesagent-workflow-workbench/2-prototype/`。

## 事实基线（2026-09-06 探查）

- 现有 Web `/graph`（`apps/web/src/components/graph/GraphWorkbenchPage.tsx`）：carrier 表单 + Map number 手输（默认 "18"）+ 2.5s 快照轮询 + 27 种 action；无 Workspace 概念、无 Root Issue List。
- Server Graph API 全 HTTP（`apps/server/src/workflow/graph/httpRoutes.ts`）：carriers CRUD/health、graphs/open、snapshot、actions、credentials；snapshot 的边只由正文 `Blocked by` 派生（`engine.ts:1516-1518`）。
- GitLabCarrier 已解析正文 `Part of #n` / `Blocked by: #n`（`carriers/gitlabCarrier.ts:247-281`，读写两侧都有）；native `relates_to` link **只写不读**（`:185-194`）——组合证明的「关联存在」半边缺读取侧。
- `aes.workflow-platform@1.9.0`：UI contribution 仅 workflow viewer 声明式文档（`ui.ts:260-308` 固定节点联合，不能注册 web 路由/交互组件）；无 workspace 级 Issue Graph 查询/订阅能力。
- Web Graph 渲染自研（绝对定位 DOM + SVG 贝塞尔 + lane 布局，`GraphWorkbenchPage.tsx:386-528`），无图库依赖；通用 renderer 可升级复用。
- Web 的 workspace = 线程所在 repo/worktree（`BranchToolbar`）；Graph 面完全没有 workspace 概念，carrier 配置是全局的，不挂 workspace。
- Wayfinder 约定（`docs/agents/issue-tracker.md:41-47`）：Map = `wayfinder:map` label 的 issue；子票 = 正文 `Part of #<map>` + `wayfinder:<type>` label；Map 与子票间有 native related link；project 从 `git remote` 推断。
- 插件系统：manifest contributions 为开放 Record，kind 由 activator 注册表决定，当前宿主只注册 `workflow` 一种（`workflow/composition.ts:124-129`）；CLI 有 plugin scan/install/list/disable/remove/purge。

## 扫描结论

| 影响面       | 有/无 | 具体差异                                                                                                                                                                                                                                                                                      | 谁受影响                                      | 对照物                             |
| ------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------- |
| 用户可见界面 | 有    | 新增产品旅程 Workspace → Root Issue List → Graph View（三栏 shell 参照 graph-prototype：Agent+Graph 框架、Graph canvas、Inspector、状态徽标、搜索/筛选/zoom、Change Summary、loading/empty/permission/relation-mismatch/UNAVAILABLE 节点态）；现有 `/graph` 页的角色待裁决（并存/融合/替换）  | Graph 模式用户；普通 Session 用户零变化       | `mock.html`                        |
| 可观察行为   | 有    | Root 发现（无 `Part of` 出边，`wayfinder:map` 打根徽标）、关系组合证明（补 native `relates_to` 读取侧与 mismatch 语义）、增量刷新保 Graph 上下文、关系变化短暂高亮 + 常驻 Change Summary、不可读节点保留 identity/topology 并标 UNAVAILABLE/STALE、Workspace↔GitLab project 映射与权限/凭据态 | Graph 模式用户                                | `behavior.md`                      |
| 可运行输出   | 有    | 新 bundle 进入 plugin scan/install/list 输出（`aes.graph-workflow@<ver>` + digest）；server 侧刷新、关系解析与错误分类进入日志可观察面                                                                                                                                                        | 用户与验收者                                  | `example-run.md`                   |
| 对外接口报文 | 有    | `aes.workflow-platform` 新增通用 seam（形态待裁决）：workspace 级 Issue Graph 查询/订阅 + 业务语义 contribution；Host `/api/graph` 面向新旅程的扩展（root list、native links 读取、增量订阅）                                                                                                 | Extension 作者、Host 维护者、后续 GitHub 阶段 | `api-mock.md`                      |
| 用户配置     | 有    | 现状 carrier/凭据为全局表单；Phase 1 需要 Workspace↔project 映射（默认锚定 `git remote` 指向的单 project）与只读凭据边界                                                                                                                                                                      | Graph 模式用户                                | `behavior.md` 配置差异节           |
| 历史兼容性   | 有    | 不变清单押上：现有 `/graph` 27 种 action 面（父 Workbench 后续阶段的执行基础）、carrier CRUD、goal-contract/autopilot 插件、普通 Thread/Session 语义、single-origin、插件 identity/digest 规则                                                                                                | 现有全部用户与插件                            | `behavior.md` 不变清单             |
| 架构与依赖   | 有    | 新增 `extensions/graph-workflow`（业务与表达）+ SDK 通用能力扩张（seam 形态待裁决）+ Web 新旅程；contribution kind 注册表现仅 `workflow` 一种，新 UI/语义 seam 需扩注册表                                                                                                                     | 宿主/插件贡献者                               | `diagram.html` 架构视图 + 流程视图 |

七面均「有」，无 skipped。目标产物清单：`mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。

## 撞出的待裁决项（对照物成形前必须收口）

1. **SDK seam 形态**：访谈确认「Host/SDK 通用 + Extension 只持业务与表达」，但 SDK 现状没有「表达」到 Web 的通道——语义声明 seam、一期 Host 直做、还是 UI bundle seam，三者决定 `api-mock.md` 与 `diagram.html` 的主结构。
2. **现有 `/graph` 页角色**：Phase 1 旅程与现有执行面（27 action）并存、融合还是替换——决定 `mock.html` 的对照现状与 `behavior.md` 不变清单。
3. **增量反映时延门槛**：数字与测量条件——`behavior.md` 变化行的判定值。
4. **UI 参考精度**：结构/状态级、双轨或固定数据像素级——mock 的验收口径（契约阶段引用）。
5. **验证深度组合**：自动 fixture、真实 #82/#85 浏览器旅程及组合——AC 分层。

另有两项 Agent-owned 不进提问：native `relates_to` 读取侧按组合证明要求扩展进 GitLabCarrier；`relates_to` 与正文行的 mismatch 降级语义在 `behavior.md` 变化行逐处确认，不抽象预答。
