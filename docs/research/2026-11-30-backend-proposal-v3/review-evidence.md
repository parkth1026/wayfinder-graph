# v3 独立支持与证据归因审查

2026-11-30。审查输入固定为 `fbac45676b9f4f97ea3ddec6c0be99a89f05c403` 的 [proposal.md](./proposal.md)。结论：**支持沿 Node 提炼契约的方向；三仓为局部机制提供较强源码证据，未证明完整架构的运行效果。发现一处明确归因错误，其余主要是需要继续保持的适用边界。**

## 先钢人：这些机制为何适配

本产品的困难是同时读取远端事实、派生关系、保存历史、处理授权和异步结果。v3 没有用参考项目的技术栈替代问题，而是分别提取查询任务、恢复边界、领域函数，恰好对应不同失败面。gh-dash 说明视图任务可以显式持有分页并拒收旧列表结果；Kaneo 的 GitHub 导入说明外部取数与事务提交应分离，内容和检查点不能各自抢先；wayfinder-maps 说明采集、文件读取、领域派生和展示可以分层。它们共同支持职责划分，不能共同组成一份已经验证的产品保证。[G1]、[G2]、[K1]、[W1]、[W2]

这也适合渐进改进：本仓已有 Hub 按连接启动后端、身份核验、DiscoveryCache 的 SWR、双池出口、项目快照和 SSE；应沿这些基础补合同。真正差距包括详情读取仍等待评论与关系、评论模型丢失 ID/更新时间，以及验证器与实体回滚分属不同边界。v3 明确保留已有能力，比从零建设通用任务平台更有依据。[N1]、[N2]、[N3]、[N4]、[N5]、[N6]、[N7]、[N8]、[N9]、[N10]、[N11]

更具体地，Hub 的“统一入口”已有按连接派生后台进程的实现，不能因统一二字推导合并进程；发现缓存过期会立即返回旧列表并异步复验，证明本仓已具备可复用的缓存读取模式。双池网关则在实际出口计费，避免一次分页工作只扣一个令牌。这三项本地基础分别解决入口、读取和请求计量，彼此不能替代，v3 将它们保留在各自边界是合理的。[N3]、[N5]、[N11]

## 证据映射与层级

| 断言 | 归属与实际支持 |
|---|---|
| 自有 UI、Node、CLI 优先、缓存先返回 | **用户确认记录**：本审查承接 v3 §1 状态表，未重新核对访谈全文，也没有新增确认。后台范围、写回能力、留存和质量数值仍开放。 |
| 实体、游标、待通知同事务 | **实例机制**：Kaneo 特定 GitHub 导入链成立；将匹配 ETag、授权代次和本地版本一起纳入恢复单元，是**本项目新推论**。[K1]、[K2] |
| 读写通道和任务代次 | **实例机制**：gh-dash 读取使用 go-gh GraphQL client，写任务可启动 gh；列表核对 TaskId，PR 阅读区核对 URL。AccessContext 与资源版本检查是本项目扩展。[G1]、[G2]、[G3]、[G4] |
| 采集与读取分离、共享领域规则 | **实例机制**：脚本调用 gh；HTTP 从目录 Load 后生成图。Parse/Derive/Frontier 与可注入时钟的 Lint 可借鉴；Load 本身含文件 I/O。[W1]、[W2]、[W3]、[W4]、[W5]、[W6] |
| 串行、条件请求、限流等待 | **官方规则/建议**：GitHub 推荐串行；正确授权且实际返回 304 才免 primary。GitLab Self-Managed 可配置用户/IP 限流，但不能推出内网实例当前值。[P1]、[P2]、[P3] |
| 统一准入、授权分区、SSE 补读 | **本项目新推论**：由本仓多后端和失败语义推出；三仓未证明该组合已可靠或足够快。 |

## 六项过度归因风险与最小修订

### 1. 确定需要修：HTTP 并未共用 Lint

v3 §3 的“CLI/HTTP 共用 Parse/Derive/Lint”扩大了事实。HTTP 是 `Load → buildGraph`，没有调用 Lint；CLI `lint()` 才调用它。建议改成“CLI/HTTP 共用加载、解析与派生；Lint 为独立诊断，拟接入本项目 API”。同时把“纯内核”限定为无外部 I/O 的规则计算；Load 属来源读取层。保留诊断设计，但不得描述为参考项目已有 HTTP 诊断合同。[W1]、[W2]、[W3]

### 2. Kaneo 的事务与 ACK 只支持局部恢复

源码确实在事务外取页，锁项目/集成后复核配置，在同事务内 applyPage 和保存 pendingNotifications；随后发布并另开事务移除队首。ACK 前崩溃可以重复，保证终点也只是广播适配器 handoff。普通 EventEmitter 没有持久化，Redis 是可选广播适配器，均不能推出浏览器已应用或整个系统已 outbox 化。v3 §9、§13 已正确限制，建议保留，并将“学习可恢复导入”始终限定到这条链。JSON 封套如何满足自身崩溃合同仍需故障验证。[K1]、[K2]、[K3]、[K4]、[K5]

同样要保留权威方向：Kaneo 的任务表拥有自己的编号、状态和项目归属，外部链接另行映射；这支持研究映射与写入意图，却不支持让 Wayfinder 获得第二套任务事实。本项目的缓存正文与评论仍应追溯上游，领域派生结果要标来源，用户草稿与操作回执则有不同保存义务。这个区分比是否选择数据库更早，也更直接影响未知结果能否解释。[K6]、[K7]

### 3. gh-dash 不证明逐页 CLI 最优，也不提供授权代次

读取调用 `DefaultGraphQLClient/Query`，写任务才有 `exec.Command("gh", ...)`；它不是全请求经 CLI 的性能先例。TaskId 与 URL 检查支持防止部分视图错位，却不能识别同目标旧响应、同用户换 scope 或晚到写回。v3 已把这些限制写出，应保留；最小补充是将“任务代次借鉴”与“授权/资源提交协议自行设计”分列，CLI 启动成本、隐式请求和取消语义由本仓实测决定。[G1]、[G2]、[G3]、[G4]

### 4. 官方串行建议不指定全 host、全账号单队列

GitHub 的串行建议用于降低 secondary 风险，primary 又依认证主体、资源桶而异；同用户多个 token 不会获得独立额度。它不要求所有平台共用一个队列，也不证明 Hub 就应成为唯一物理进程。v3 对逻辑权威、主体桶与主机保护的区分合理，但属于本项目协调方案。建议补“共享保护的精确范围未知时暂保守扩大，记录降档原因，复核后收窄”；不能把本地预算当平台余额，或承诺协调本应用之外的调用者。[P1]、[P2]

### 5. 授权分区是隔离策略，不是撤权检测证明

Principal 与 AccessContext 分离、同用户不同凭据不自动复用私有缓存，值得保留。三个参考仓均未证明这种分区，当前 DiscoveryCache 也主要比较身份 ID。换 token 更新代次不能自动发现同 token 的角色、项目权限或 SSO 状态收缩。建议在 §4 增一句“授权代次是本地观察版本；上游未通知的权限变化仍依赖核验和失权信号发现”。这不替用户决定撤权后历史展示或清除政策，也不把缓存 scope 当官方规定。[N1]

### 6. 保留已有能力，不能升级成验收结论

当前网关确有双池和持久冷却，但还不能证明跨身份后端共享准入；快照 rename 也不是跨文件事务。详情路由仍 inline 等待 notes/links，NoteEntry 只有作者、时间、正文。ETag 在出口先更新而同步失败仅恢复实体，是静态风险，尚无本轮故障复现。v3 已如实披露，建议继续以“存在机制/待补差距/未来判据”三列报告；不要以三仓研究或测试文件存在替代缓存延迟、崩溃、容量和真实 CLI 验收。[N1]、[N2]、[N3]、[N4]、[N7]、[N8]、[N10]

## 实际支持程度

**强支持**：保留 Node 与现有基础、共享应用合同、稳定远端身份、采集/领域分层、提交后通知。**条件支持**：恢复封套、授权代次、逻辑准入权威、SSE 补读，需要本项目实现与失败场景证明。**不支持扩大为**：自有 task 权威库、Redis 必需、单 OS 进程、所有账号永久串行、精确一次、已达新鲜度或容量目标。v3 总体已避开这些误搬，修正 Lint 归因后可继续讨论；它仍不是实施或关闭未决问题的依据。

## 核验范围与一手来源

已结合[综合研究与三仓报告](../2026-11-30-backend-capabilities/README.md)复核本地源码；参考 HEAD 分别为 gh-dash `90bfd686`、Kaneo `8f71e646`、wayfinder-maps `c252110e`，与报告固定提交一致。本仓下列源码与输入提交无差异。只读参考仓，未安装、启动、运行测试、访问内网、凭据或 tracker；官方页面于本轮读取。源码事实不等于运行验收。

[G1]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/issueapi.go#L98-L146
[G2]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/tasks/pr.go#L44-L75
[G3]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issuessection/issuessection.go#L155-L162
[G4]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prview/prview.go#L772-L777
[K1]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L180-L293
[K2]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/publish-import-notifications.ts#L7-L46
[K3]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/events/index.ts#L1-L67
[K4]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L945-L968
[K5]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L286-L292
[K6]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L687-L736
[K7]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L1353-L1375
[W1]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L98-L105
[W2]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/load.go#L10-L42
[W3]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/main.go#L143-L173
[W4]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/scripts/wayfinder-pull#L26-L42
[W5]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/lint.go#L24-L44
[W6]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/internal/wayfinder/parse.go#L65-L148
[N1]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/client.ts#L128-L264
[N2]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/api.ts#L975-L1008
[N3]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/gateway.ts#L1-L79
[N4]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/outlet.ts#L229-L234
[N5]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/hub/lib/manager.ts#L375-L403
[N6]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/api.ts#L387-L425
[N7]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/model.ts#L30-L34
[N8]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/store.ts#L87-L96
[N9]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/api.ts#L373-L380
[N10]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/sync.ts#L315-L322
[N11]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/client.ts#L392-L423
[P1]: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
[P2]: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
[P3]: https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/
