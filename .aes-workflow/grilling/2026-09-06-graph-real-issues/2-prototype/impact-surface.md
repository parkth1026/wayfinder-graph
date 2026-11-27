# 影响面扫描: graph-real-issues — prototype 直读真实 GitLab

- 日期：2026-09-06
- 判据：prototype 升级为真实读取自建 GitLab issue 后，程序在哪些地方跑起来不一样、谁会看见。
- 上游：`../1-interview/context.md`（已 done，Q1–Q5 全裁决）。
- 用户指令覆盖（round 5 记录）：界面面对照物不出 `mock.html`，改为 `ui-change-list.md`（原版界面改动清单），视觉由用户的设计工具完成。

## 事实基线（本轮源码探查）

- 主页面 = `docs/uiux/design/graph-prototype/src/GraphIntegrationPrototypePage.tsx`：debug 控制面板（PrototypeContextBar）、三栏 shell（AgentPanel + main）、Story 区、Pulse 卡、Discovery/Delivery 双 tab、契约条、图标题栏（搜索 + Map 徽标）、筛选栏（全部/可启动/阻塞停等/一跳聚焦 + zoom）、画布、NodeInspector（Sheet）。
- 画布 = `src/PrototypeGraphCanvas.tsx`：绝对定位节点（192×82）+ SVG 正交边；4 种边类型 `derived/dependency/gate/blocks`（blocks 红色虚线，`PrototypeGraphCanvas.tsx:137-142`）；节点 kind 配色与状态徽标映射（`:144-158`）。
- 数据链 = `src/graphDataSource.ts` → `/api/prototype/datasets(/:id)` → Vite middleware 读 `server/data/*.json`（`vite.config.ts:10-67`）；UI 组件不 import JSON。
- 当前无任何列表视图、无运行时取数、无错误面（`loadError` 仅一条内联文本）。

## 扫描结论

| 影响面       | 有/无    | 具体差异                                                                                                                                                                                                                                                                        | 谁受影响                     | 对照物                                          |
| ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------- |
| 用户可见界面 | 有       | 新增真实模式三件套：全量 issue 列表视图（全新 surface）、map 完整图 / issue 上下游闭包图两种图视图、加载/刷新/错误状态面；既有区域的真实模式映射：图标题栏 LIVE 标识、边类型新增 native 弱边、Inspector 增 GitLab 链接与真实 meta、Pulse/Story/契约条/Phase tabs 的真实模式形态 | 评审者（用户本人及后续读者） | `ui-change-list.md`（按用户指令替代 mock.html） |
| 可观察行为   | 有       | 进入真实数据集 = 全量拉取（约 140 票 + 每票 links）+ 派生图；点 map 行 = 完整 map 图；点 issue 行 = 所属 map 节点 + `Blocked by` 上下游传递闭包（可跨 map，native 边只显示不传递）；手动刷新重拉；glab 失败显示错误真相不静默回退；深链直达                                     | 评审者                       | `behavior.md`                                   |
| 可运行输出   | 有（弱） | 启动方式不变（`pnpm run dev`）；vite dev 控制台新增 glab 子进程调用与其错误日志；真实模式首屏时延从即时变为秒级~十秒级                                                                                                                                                          | 评审者、后续维护者           | `example-run.md`                                |
| 对外接口报文 | 有       | middleware 新增 `/api/prototype/live/*` 端点：index（全量列表）、map/:iid、issue/:iid、refresh；真实图复用 `PrototypeDataset/RawNode/RawEdge` schema（UI 组件零改动复用）；既有 `/api/prototype/datasets*` 端点与报文不变                                                       | 执行 Agent（前端适配层）     | `api-mock.md`                                   |
| 用户配置     | 无       | 无新配置文件/环境变量/CLI 选项；新增的是运行前置而非配置：本机 glab 已认证（Q1 后默认区第 6 条）。写「无」以记录此面已扫                                                                                                                                                        | 评审者（换机器需配 glab）    | —                                               |
| 历史兼容性   | 有       | 不变清单押上：sim-journey 与 map-73-snapshot 两个数据集的全部行为（场景演练、认可并续推、Agent+Graph 模式）、既有端点报文、debug chrome 边界语义（README 该节需改写以容纳真实模式导航）、主题切换、zoom 与筛选交互、Inspector 结构                                              | 现有全部评审用法             | `behavior.md` 不变清单                          |
| 架构与依赖   | 有       | prototype 内新增 live fetcher 模块：glab 子进程调用、`Part of`/`Blocked by`/native links 解析、闭包计算、自动布局；middleware 扩展 /live 路由；新依赖边 vite→glab CLI→GitLab；宿主仓库 `apps/*`/`extensions/` 零改动                                                            | 执行 Agent、后续维护者       | `diagram.html`                                  |

七面六有一无（配置面显式判无）。目标产物清单：`ui-change-list.md`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。

## 撞出的待裁决项

1. **Pulse 卡在真实模式的内容来源**：map 视图可用子票状态统计（如「停等 0 · 待办 N」），issue 视图可用闭包内阻塞统计；具体信息设计留给用户的设计工具，`ui-change-list.md` 给数据候选。
2. **Agent 面板在真实模式的角色**：mock 会话内容与真实数据无关，建议真实模式固定 graph-only、Agent 面入口禁用（含占位说明），留 `ui-change-list.md` 确认。
3. **Phase tabs 与契约条在真实模式是否保留占位**：delivery 相为 NOT_CONNECTED 空态（先例已有），契约条为 mock 专属文案；保留占位 vs 隐藏，`ui-change-list.md` 给建议待确认。

以上三项均为界面信息设计取舍，随 `ui-change-list.md` 一并由用户确认，不回退访谈。
