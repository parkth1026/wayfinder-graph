# graph-workflow Phase 1

本上下文定义 Graph Workbench 第一阶段 Issue Graph Viewer 使用的产品语言；完整委托、会话、契约与 Delivery 语言仍由父 Workbench 承载。

## Language

**graph-workflow Extension**：承载 Issue Graph 业务语义与页面表达的可安装 Extension；通用 Workspace、凭据、IssueCarrier、Graph projection 与 renderer 由 Host/公开 SDK 提供。
_Avoid_: 把 Extension 当成第二套 Runtime、GitLab client 或 Web shell。

**Workspace**：一个 Git repository 的产品级工作范围；同一 repository 的主工作树和 worktree 归入同一个 Workspace。
_Avoid_: 每个 worktree 一个 Workspace；与基础设施路径词 `Workspace root` 混用。

**Root Issue List（根 Issue 列表）**：Workspace 级入口视图，只展示 Graph 根 Issue 与没有归入任何 Graph 的独立 Issue，供用户选择一条工作线。
_Avoid_: Total Issue List；该视图不平铺所有子 Issue。

**Root Issue（根 Issue）**：一条 Graph 工作线的入口 Issue；Wayfinder Map 是一种根 Issue，未连接到其他 Graph 的独立 Issue也可作为根 Issue。
_Avoid_: 将 Graph 中所有 Issue 放入根列表。

**Graph View**：从所选 Root Issue 展开的 Issue 关系、状态与变化视图。
_Avoid_: 会话拓扑；无类型连线集合。

**Carrier-proven Relation（载体证明关系）**：由 carrier 原生关系与约定语义共同证明的 Issue 关系；GitLab Free 使用 native `relates_to` 加结构化 `Part of` / `Blocked by` 正文行。
_Avoid_: Agent 推断、标题相似或缺少 native link 的孤立文本声明。

**Change Summary（变化摘要）**：Graph 增量更新后常驻的变化清单，与图中短暂高亮共同说明新增、更新、移除或失联的节点和关系。
_Avoid_: 只用瞬时动画表达变化。

**Unavailable Node（不可用节点）**：曾属于 Graph、当前因删除、权限或载体失联而无法读取的 Issue projection；保留最后已知 identity 与拓扑，不继续展示可能过期的正文结论。
_Avoid_: 静默删除节点；把最后已知内容当作当前事实。
