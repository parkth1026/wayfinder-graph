# graph-workflow Phase 1 — Workflow Interview Context

## 任务陈述

本任务是 `.aes-workflow/grilling/2026-08-30-aesagent-workflow-workbench` 的第一阶段实现收敛，不是另一个竞争产品。交付目标是形成一份新的、自包含的 Goal Contract：新建可安装的 `graph-workflow` Extension，并交付第一期 Issue Graph Viewer；第一期只读取自建 GitLab Free 的真实 Issue，后续阶段再扩展 GitHub、派单、原生会话接管、停等、认可、Delivery wave 与 Story 收敛。

父级决策地图是 [AesAgent Graph 驱动与 Story Work Graph：产品旅程、宿主边界及交付契约](http://git.51vr.local/neon/TWE/aes-agent/-/issues/73)。该 Map 已关闭并明确“路线已清、实现未开始”；本任务继承它的产品旅程、Issue 真源和 Host/Extension 边界，不重开总路线讨论。

## 用户提出的方案

- 新建 Extension，产品身份为 `graph-workflow`。
- Extension 只关心业务与表达，优先复用 Host 与 `aes.workflow-platform`，不复制 Workspace、凭据、IssueCarrier、增量投影或通用 Graph renderer。
- 界面完整参考 `docs/uiux/design/graph-prototype/` 的产品结构与设计语言；执行 Agent 修改产品，不修改该参考来降低验收标准。
- 长期能力是把 GitLab/GitHub Issue 以图谱方式展示并承载后续完整 Graph Workflow；第一期只支持 GitLab。
- 第一阶段只闭合 Issue Graph 展示：Workspace 下的 Root Issue List、所选根 Issue 的 Graph View、Graph 切换、Inspector、Change Summary、真实数据刷新与故障真相。
- Root Issue List 只展示 Wayfinder Map/Graph 根 Issue 与独立 Issue，不平铺所有子 Issue；Graph View 展开所选根 Issue 的关系网络。
- GitLab Free 关系采用组合证明：native `relates_to` 证明关联存在，正文结构化 `Part of #<n>` / `Blocked by: #<n>, ...` 决定归属或阻塞方向。

## 意图假设

- 第一阶段是最小 vertical slice，不是静态 demo：必须真实读取当前 GitLab 项目，用户新增或更新 Issue/关系后，Viewer 能在可确认的时延内增量反映变化。
- 第一阶段保持 read-only：不创建、编辑、关闭或评论 GitLab Issue，不执行派单、认可或 Agent 控制命令。
- `graph-workflow` 是业务 Extension；Host/SDK/Web 的通用能力改动可以进入同一合同，但只能以无业务名、可供后续 GitHub 或其他 Graph Workflow 复用的公共 seam 交付。
- 同一 Git repository 的主工作树和 worktree 归为同一个产品 Workspace；独立 clone 的映射仍待合同阶段确认是否影响第一期。
- 第一阶段 UI 需要验证 Workspace → Root Issue List → Graph View 的连续旅程；原 prototype 中 debug dataset/scenario/theme 控件不属于正式产品界面。
- 如果这些理解有误，必须在起草契约前纠正；不能靠实现 Agent 的局部选择改写目标。

## 已查事实

- 当前 Host 已有通用 Graph aggregation 与 GitLab/local-file IssueCarrier；现有 Web `/graph` 支持选择 carrier、手工输入 Map number、查看 Graph snapshot 与执行动作，但没有 Workspace 级 Root Issue List，也不符合最新 Agent + Graph 集成布局。
- 当前 `packages/workflow-platform/src/ui.ts` 的 Workflow Viewer Context 面向一个 Workflow Run，只提供 binding、run、interaction、decision 与授权 workspace files；尚未公开 Workspace 级 Issue Graph 查询/订阅或完整 Graph UI contribution。
- 插件只能依赖精确版本的 `aes.workflow-platform`；不得 import `apps/*`、`packages/contracts` 或 `packages/shared`。新 Host 能力必须先进入公开 SDK 并发布，再由 Extension 消费。
- `docs/uiux/design/graph-prototype/` 是独立 React prototype，使用 AES 设计 token/组件并包含 Agent + Graph、Discovery/Delivery、Graph-only、Inspector 与模拟场景；其当前数据后端是 prototype JSON，不是真实 GitLab。
- 当前 GitLab 是 `git.51vr.local` 15.0.5-EE Free。native Issue Links API 返回 `relates_to`；付费 `blocks/is_blocked_by` 不可用。
- 真实样本 [请求或版本变化后，旧 fixture 何时仍允许回放？](http://git.51vr.local/neon/TWE/aes-agent/-/issues/85) 的正文为 `Part of #82`、`Blocked by: #83, #84`，native links 对 #82/#83/#84/#87/#88 均为 `relates_to`。因此关系类型必须由 native link 与结构化正文共同判定。
- 父级 Map 已确认分层归属：通用 Graph/Carrier/会话桥等进入 Host 通用词汇，业务 Workflow 语义进入 Extension；普通 Session 不变，Issue carrier 是唯一权威。
- 父级 Map 已关闭，且明确实施地图在执行契约后派生。当前第一阶段目的地与 frontier 已足以由一个 workflow-interview 收敛；本阶段不创建新的 Wayfinder Map。

## 验证基建候选池

- `[A]` Host Graph/Carrier 单元与集成测试：覆盖 GitLab response、`Part of`/`Blocked by` 解析、mismatch、循环、不可读节点、增量 snapshot。
- `[A]` Web 组件/路由测试：覆盖 Root Issue List、Graph 切换、筛选、Inspector、Change Summary、loading/empty/error/unavailable。
- `[B]` 版本化 fixture：保存 GitLab Free native link 响应、Issue 正文和期望 Root/edge projection；输入与期望分离落盘。
- `[C]` 真实 GitLab 浏览器旅程：以 #82/#85 及其关联票核对 Root、Part Of、Blocked By、下游依赖、刷新与 native Issue 入口。
- `[C]` 视觉/交互对照：在真实浏览器按固定视口核对 Workspace、Root Issue List、Graph View、Inspector、Change Summary 与故障状态；像素级、状态级或结构级口径待用户裁决。
- 数字门槛候选：页面可见且连接健康时 3 秒或 10 秒内反映 GitLab 变化；具体数字和测量尺必须由用户确认。
- Plugin 验证：独立 `graph-workflow` bundle build/install/enable/disable、精确 `pluginId@version`/digest、公开 SDK 消费与 Host 无业务特判。

## 四分类

### 已确认

- 本任务是父 Workbench 的 Phase 1，不是独立产品或完整 Workbench 的替代品。
- 新建 `graph-workflow` Extension；一期 GitLab，GitHub 后续。
- Extension 只持业务与表达；Host/SDK/Web 提供通用 Workspace、凭据、Carrier、projection 和 renderer。
- Root Issue List 与 Graph View 是两个任务视图。
- GitLab Free 使用 native `relates_to` 加结构化 `Part of`/`Blocked by` 组合证明。
- 关系变化需短暂高亮与常驻 Change Summary；不可读节点保留 identity/topology 并标 `UNAVAILABLE/STALE`。
- 第一阶段只读，不包含完整 Graph Workflow 的动作闭环。

### 需要用户裁决

- 真实 GitLab 数据通过现有 Host Graph API 扩展、还是需要新的通用 SDK 查询/订阅 contribution；选择必须保持 Extension 不复制 Carrier/凭据边界。
- “快速更新”的具体时延门槛与测量条件。
- 验证深度：自动 fixture、真实 #82/#85 浏览器旅程及两者组合。
- UI 参考精度：结构/状态级、双轨或固定数据像素级。
- Workspace 下 Root Issue 发现规则、独立 clone 身份，以及一期是否仅限当前 GitLab project。

### Agent-owned

- 通用代码的文件拆分、内部缓存结构、事件/轮询实现、测试文件组织和局部组件命名。
- 在不改变用户可见门槛和 truth semantics 的前提下，选择 push 或 polling、增量 diff 算法、布局计算与性能优化方式。
- GitLab response 的内部 decode 类型、日志字段和错误分类实现。

### 不需要继续讨论

- GitHub adapter 的具体 API、映射和验收；它属于后续阶段，但一期公共 seam 不得主动封死。
- 派单、Agent/Skill 建议、会话接管/交还、落单驳回、认可/否决、冲突裁决、诚实停等、契约门禁、Delivery wave、回流与 Story 收敛；这些继承父 Workbench，明确不进入第一期。
- 从一句话创建初始 Wayfinder Map；第一期从现有 GitLab Issue/Map 开始。
- 新建另一套 Runtime、浏览器直持 GitLab token、Extension 直接 import Host/Web 内部模块。
