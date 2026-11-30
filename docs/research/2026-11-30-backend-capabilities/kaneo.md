# Kaneo 后端能力深读：自有任务系统、平台集成与可靠性边界

研究日期：2026-11-30。只读参考仓 `G:/GIT/AI_WorkFlow_ref/1-wayfinder/kaneo`，`main`，固定提交 [`8f71e6468b6499f80f7aa07fce31df70b75a2e79`](https://github.com/usekaneo/kaneo/commit/8f71e6468b6499f80f7aa07fce31df70b75a2e79)，提交日期 2026-11-29。源码根包版本 **2.50.0**，Node 声明 `^24.15.0 || >=26.0.0`，pnpm 12.18.0；根许可证是 **MIT，Copyright 2024 Andrej Acevski**。版本和许可证均来自文件，不代表本机安装或运行版本。[包声明][package] [许可证][license]

本轮没有安装依赖、启动 API、运行测试、连接 PostgreSQL/Redis/平台服务，也没有读取真实 `.env`、账号或数据库。以下“源码事实”是固定提交的静态实现；“测试断言”表示仓内测试写了什么，**不表示本轮通过**；“推论”说明用于 Wayfinder 时的判断。参考仓保持只读。研究按 `research` skill 的一手源码要求开展，不把 AGENTS、README 或产品宣传作为实现证明。

## 1. 先回答：它能否直接成为 Wayfinder 的后端

**Kaneo 是拥有自己权威任务库的协作项目管理系统，GitHub/GitLab 是它的集成对象。它不是按多个远端账号隔离的 GitHub/GitLab 本地客户端，也不是 Windows 托盘缓存服务。** 最直接证据是 PostgreSQL 中独立的 `workspace → project → task`，任务有自己的 ID、项目内编号、状态列、排序、优先级、起止时间和重复规则；平台链接另外存入 `external_link`。没有远端链接也能拥有任务，而导入平台 Issue 会创建 Kaneo 任务并分配 Kaneo 编号。[任务实体][task-schema] [映射实体][external-link] [Issue 导入创建][issue-opened]

这使它适合回答“自己的 UI 怎样围绕 API 管理任务、校验权限并更新多个窗口”，却不能直接回答 Wayfinder 的“上游是权威、缓存先读、多账号同时在线、优先 gh/glab、有条件最终收敛”。v2 已有的 Node、身份核验、缓存与统一出口应继续演进；Kaneo 提供可拆取的机制和反例，不构成整体替换依据。

四个最重要的判断：

1. **API 边界很值得学。** Hono 路由、Zod、权限中间件、controller、typed client 和 MCP 最终走同一 API，避免每个入口各写一套业务。它仍需事务内二次检查，类型安全不代替授权。[PATCH 路由][patch-route] [PATCH controller][patch-controller] [typed client][typed-client]
2. **事件可靠性分层，不能从名字推断。** 常规事件是内存 EventEmitter；GitHub 导入才有“实体、分页检查点、待通知一起提交”的特殊协议；Redis 是 WebSocket 跨实例广播，不是可靠事件日志。[事件总线][event-bus] [导入提交][import-commit] [Redis publish][redis-publish]
3. **GitHub 和 GitLab 能力并不等价。** GitHub 标题/正文/状态同步有持久写入意图、回声关联和延迟修复；GitLab 标题主要用来源、值和时间窗判回声，失败只记日志。这不是同一可靠性等级。[GitHub 同步][latest-value] [GitLab 标题同步][gitlab-title] [GitLab 回声][gitlab-echo]
4. **“有 Issue 集成”不等于完整 Issue 管理。** 两边插件均只注册任务创建、状态、优先级、标题、正文、评论创建；导入以开放 Issue 为主，外部评论按 URL 去重而不更新既有内容，未形成删除和评论编辑的全量收敛。[GitHub 插件][github-plugin] [GitLab 插件][gitlab-plugin] [GitHub 导入查询][import-pages] [GitLab 导入][gitlab-import]

## 2. 账号、工作区与 provider 究竟是什么

| 名称 | 源码语义 | 与 Wayfinder 多账号的差别 |
|---|---|---|
| `user` | Kaneo 实例内用户，邮箱唯一，可有多个会话 | 不是远端平台的缓存身份命名空间 |
| `account` | Better Auth 登录账户：`accountId/providerId/userId`，可有 access/refresh/id token 或密码 | 是用户如何登录 Kaneo；不能把 GitHub SSO 账户视为全部业务 API 的授权槽 |
| `session` | Kaneo 会话，属于一个 user，有 activeOrganizationId/activeTeamId | 活跃组织切换不等于切换 GitHub/GitLab 的已验证远端身份 |
| `workspace` | Better Auth organization 映射的协作边界，成员行含角色 | 是共享权限域；不是“一台电脑上的一个远端账号” |
| `integration` | 一个 Kaneo 项目的一类集成；唯一约束是 `(projectId,type)`，config 存配置 | 同项目同 provider 只能一条，不能直接支持同项目多个授权身份并排缓存 |
| GitHub config | owner/name、installationId、repositoryId、verifiedGithubAccountId、verifiedByUserId | 最终通过实例 GitHub App 的 installation token 调 API |
| GitLab config | baseUrl、projectPath、accessToken、private/bearer tokenType、webhookSecret | 是项目集成凭据，缺少独立的远端 user ID 缓存主键模型 |

上述关系可直接从 user/session/account、workspace/member、integration 的外键与约束及两种配置 schema 核验。[登录实体][identity-schema] [工作区实体][workspace-schema] [集成实体][integration-schema] [GitHub 配置][github-config] [GitLab 配置][gitlab-config]

源码事实：浏览器 typed client 用 `credentials: include`，为每次 tab 加随机 `X-Kaneo-Window-Id`；后端把它拼成 `userId:windowId` 作为事件 initiator，用于避免向同一发起窗口重复广播。这是“同用户多窗口”的更新协调，不是“每个窗口保持不同远端账号”的认证隔离。浏览器同源 cookie 会话仍决定当前 Kaneo user。[typed client][typed-client] [请求上下文][auth-middleware] [WS 身份][ws-route]

GitHub 更有用的细节是**名称与稳定身份分开**：配置保留 repositoryId，`getVerifiedInstallationOctokit` 在写入前以 owner/name 读取仓库并检查返回 ID，防止仓库名复用或转移后写错对象。这可迁移为 Wayfinder 的 host、已验证 user ID、repository/project stable ID 与展示路径分离；不能只拿 URL 字符串当不变身份。[安装核验][github-app]

还有一个容易误读的粒度：externalId 虽名为“外部 ID”，Issue 路径实际填的是 GitHub number 或 GitLab iid，作用域依赖 integration 指定的仓库，而不是全局 Issue ID。外部链接表本身只有普通索引；创建幂等依靠业务事务锁与查询组合。若移植到跨项目聚合缓存，应显式保存 provider/host/远端稳定项目 ID/远端稳定 Issue ID，把展示编号单列，不能直接将这个 externalId 作为全局主键。移除 integration 时外键级联删除其 links，而 task 独立存在，也再次说明“断开同步”和“删除本地任务”是两种操作。[映射实体][external-link] [创建事务][issue-opened]

GitLab 的 token 被序列化进 integration.config 后存入 text 列；读取接口按权限决定是否返回 maskedAccessToken/webhookSecret。这里的遮罩是响应层控制，不代表数据库凭据已经进入 Windows 安全凭据设施。Wayfinder 的多账号凭据槽不能照搬成一般缓存里的 JSON config。[GitLab 保存][gitlab-save] [GitLab 读取][gitlab-get] [集成实体][integration-schema]

## 3. 真实调用链一：自己的 UI 修改任务到其他窗口更新

以 `PATCH /api/task/{id}` 改标题、描述或指派为例，沿源码而不是架构口号追踪：

1. **前端发起。** `useUpdateTask` 根据输入选择 patch/full update；fetcher 用 `InferRequestType` 得到 typed 请求类型，经 `client.task[":id"].$patch` 发 JSON，非 2xx 转为 `HttpError`。mutation 成功会使 task、board、notifications、projects、activities 失效。[mutation hook][update-hook] [PATCH fetcher][patch-fetcher]
2. **认证。** 公共路由与 auth/MCP 挂载后，普通 API 经过 `authenticatedApiMiddleware`。认证支持 x-api-key、Bearer API key、Bearer session 或 cookie；显式 Bearer session 检查会删除 cookie，避免无效 bearer 偷借浏览器登录态。userId、API key scope 和 initiator 放到本次请求上下文。[挂载顺序][api-order] [认证实现][authenticate] [请求上下文][auth-middleware]
3. **授权和运行时校验。** route 声明 `workspaceAccess.fromTask`、`task:update` 和 entitlement，再由 Zod 验证 params/body。patch schema 是可选字段集合，nullable 用于清空，至少一个字段；指派另外检查 `task:assign`。权限既检查 API key scope，又查询当前 workspace member/role，不能只依赖 UI 隐藏按钮。[PATCH 路由][patch-route] [PATCH schema][patch-schema] [handler][patch-handler] [角色授权][permissions]
4. **事务。** controller 锁 project，再锁 task；检查 workspace、当前 project access、是否发生移动；验证日期、目标状态列、指派用户，然后更新 task。标题 activity 和提醒清理经 `recordTaskMutation(tx,...)` 写在同一事务。[PATCH controller][patch-controller] [事务效果][mutation-effects]
5. **提交后的业务事件。** `db.transaction` 返回后才 `publishTaskMutation`，再 `publishEvent("task.updated")`。字段事件包含旧值/新值，并可附 sourceIntegrationId。**任务和 activity 已持久化，不代表通知、集成写回、实时消息也已经成功**；进程恰在两者之间退出会留已提交任务而无事件。[PATCH controller][patch-controller] [字段发布][mutation-publish]
6. **WS 到 cache。** WS 订阅字段/任务事件，映射成 TASK_UPDATED、TASK_CREATED、COMMENT_UPDATED 等轻量消息。普通消息按项目在 100 ms 内合并，再交给 adapter；发起窗口可排除。其他窗口收到 taskId 后重新读 task、labels、externalLinks，用版本检查避免旧异步结果覆写新 cache；批量或重复更新退回整板重读。[广播队列][broadcast] [事件映射][ws-events] [前端更新][message-handler]

此链的价值是**事件提示“哪些数据可能变了”，由 API 返回权威结果**，不是在 WS 上再维护一套任务对象复制协议。前端同时保留 requestSequence、taskVersions、boardVersion 和当前 socket/effect 检查；切换项目或 session 后，旧请求不能继续落进新视图。[前端更新][message-handler] [连接生命周期][ws-client]

断线恢复也很明确：onopen 标记 needsReconcile；最多按 1/2/4/8/16 秒重连，仍失败才每 30 秒 invalidation；重连后重新取 board 与 project relations。它用重读修复“断线时没收到消息”，不是使用带序号日志重放。[连接恢复][ws-reconnect]

推论：Wayfinder 可以保留现有 SSE，借用轻量失效消息、窗口 initiator 和防旧响应覆盖机制；没必要因为参考项目用 WebSocket 就更换传输。SSE/WS 只解决通知通道，持久状态、授权撤销、失效范围与重连核验仍需单独实现。

## 4. 真实调用链二：GitHub webhook、任务映射与反向写回

### 4.1 入站不是统一可靠 worker

`/github-integration/webhook` 从请求读取 signature、event name、delivery ID 后，直接调用 App 的 `webhooks.verifyAndReceive`；各事件 handler 在这个请求处理路径执行。失败最终 route 返回 400，成功返回 success；本段未写入一个持久 webhook inbox，也未以 delivery ID 建立数据库去重表。[入口][github-webhook-route] [校验与分发][github-webhook]

`issues.opened` handler 查匹配仓库的 integrations、按 incoming rules 接纳 Issue，然后在同一事务中锁 integration、复查 active/config、查询现有 external link、分配 Kaneo number、创建 task/link/labels。重复事件与并发导入利用相同锁和已有映射检查避免创建第二个本地任务。**这里幂等的对象是本地 task/link 创建，不是所有外部副作用。**[创建事务][issue-opened]

事务提交后发布 task.created，再视资格向 GitHub 添加链接评论或系统标签。模板默认还会生成 Kaneo task 页面链接，因此它是在连接两个任务世界，不是纯只读镜像。Github bot 检查能阻止自己创建的 Issue 再次生成任务，但按配置 App 名判断不等于处理任意平台 actor 的通用身份协议。[创建事务及提交后事件][issue-opened]

### 4.2 出站字段同步的较深机制

标题变化先检查 `canSyncTask`、verified binding、当前 task title 仍等于事件新值、现存 issue link 和 lastSync source/value，再用安装 Octokit 调 `issues.update`。[标题事件][github-title]

`syncLatestTaskValue` 的关键步骤是：先给 outbound 写入 UUID intent、字段和值、pending=true；调用前重新核验 task 仍在原 project、integration active/config 未改、filter 仍允许；发请求后记录 updated_at 和结果。若发生不确定错误，记录 uncertain 并挂 deferred job；若远端请求晚于新本地修改才返回，重新读取当前值，最多即时修复三次，之后延迟处理。[意图与晚完成修复][latest-value]

发请求与锁的关系尤其值得借鉴：`dispatchIssueWrite` 在排除 pause/rule/label 改动的事务内**启动请求**，但在提交后等待网络完成，避免长网络延迟一直占行锁。源码同时承认“数据库 commit 失败不能撤销已经发出的 provider request”，所以这不是跨数据库和 GitHub 的原子事务。[分发边界][dispatch-write]

延迟修复保存在 external_link.metadata 的 deferredIssueEdit；每分钟 scheduler 扫描，通过 DB job lease 防多个 API 实例同时处理。每次最多读 20 条、45 秒预算，对已有 pending writer 等待五分钟后再处理，拉远端当前值，核验 task revision/binding，再采用真实远端编辑或修复迟到本地写。404 分支完成当前 deferred job，并不删除本地 task，也不证明远端已删除而不是失权。[重放扫描][deferred-edits] [scheduler][scheduler] [行版本与 afterCommit][integration-scope]

### 4.3 明确的崩溃反例

新建远端 Issue 的顺序是 `octokit.rest.issues.create` 成功，然后 `createExternalLink` 保存返回编号。若二者之间进程退出，远端可能已有 Issue，而本地无 link；下一次 reconcile 再见不到 link，就可能再次创建。task 级 lease 可排除正常并发，且有 initializationPending 帮助接续**已有 link**后的初始化；这些都不自动覆盖“上游成功、本地收据未落盘”的未知结果。[远端创建窗口][github-create] [创建 lease][creation-lease]

因此不能从 intent、lease、reconcile 等命名得出“恰好一次”。Wayfinder 写入应保留 operation ID、unknown outcome、核验与人工恢复；非幂等创建或评论不能仅因为 timeout 自动重发。该结论是源码顺序推论，本轮未做故障注入。

## 5. 真实调用链三：分页导入与检查点的特殊可靠性

GitHub 导入是本仓最值得细读的一条一致提交样板。它不是一次无限 paginate：每个 API 请求最多处理四个 provider page，GraphQL 每次一个开放 Issue，附 25 labels/20 comments；附属页继续跟自己的 cursor，pull requests 每页十个。state 包含 phase、repositoryId、startedAt、各 cursor、currentIssue、附属剩余数量与计数。[分页查询][import-pages] [状态][import-state]

流程是 fetch → 校验 → `lease.transaction` 内 applyPage → 同事务更新 github_import.state。实体、映射、编号分配、已处理 cursor 与 pendingNotifications 一起 commit；不会先推进 cursor 再尝试写入任务。每页处理前检查租约，事务里再锁 project/integration 并核对配置/active 状态，避免 disable 或 rebind 后旧响应继续提交。[导入事务][import-commit]

之后 `publishImportNotifications` 以 requireDelivery=true 逐项发布，成功后用另一事务删掉待通知队列头；未 ack 的通知可重复。WS 的 required 路径直接等 adapter.publish，五秒超时。**这个 ACK 只到 adapter handoff**：in-memory 是调用本机 handler，Redis 是 PUBLISH 命令完成；没有浏览器确认、持久 stream、offset 或消费者重放。不能把它描述成端到端用户可见的可靠投递。[通知 ACK][import-ack] [required handoff][required-broadcast] [Redis publish][redis-publish]

这是一个**局部、用途明确的持久待通知协议**，并非全系统已经 outbox 化。`afterCommit` 在其他集成 helper 中只是进程内 effects 数组，transaction 返回后循环 await；崩溃会丢数组。常规 `publishEvent` 默认直接 emit 且 subscriber 捕获异常只记录日志；await 这个函数也不表示异步 listener 已处理完。[afterCommit][integration-scope] [事件总线][event-bus]

导入还用 startedAt 和初始 totalCount 控制边界，避免一直追新评论/Issue；这能给一次工作以有界结束条件，**不能把持续变化的开放集合变成一致快照**。GraphQL states: OPEN 也决定了它不是关闭事项的完整校准；状态变化、集合删除、转移和权限变化仍需独立协议。[查询状态][import-pages] [边界处理][import-boundary]

## 6. GitLab 实现揭示的能力差异和缺口

GitLab webhook 路径按 integrationId 取配置、核验 secret token、解析 object_kind，再直接 dispatch issue open/close/reopen/update、MR/push/note。confidential issue/note 和 internal note 会跳过。这是明确的产品范围，不能据此宣称已经覆盖用户自己的所有可见 GitLab 数据。[GitLab webhook][gitlab-webhook] [GitLab note][gitlab-note]

标题同步只在远端写成功后写 lastSync；回声判断是相同 source/value 且六十秒内。异常 catch 后日志结束，不像 GitHub 的标题路径预存 outbound intent，也未把这次标题错误放入 GitHub/Gitea deferred replay——后者明确只接 github/gitea。由于 webhook 可能在 HTTP 写返回前到达，或返回成功后本地回执保存失败，这种时间窗机制不能提供同等的版本关联和恢复保证。[GitLab 标题][gitlab-title] [时间窗][gitlab-echo] [重放 provider 范围][deferred-edits]

GitLab 导入用 numbered collection runner，Issue `state=opened`，每页 100，最多 50 页，再额外探测第 51 页并以 errors 告知有剩余。单条 apply 出错会继续其他条；page fetch 出错停止本集合，结果含 imported/updated/skipped/errors。这里没有 GitHub 那样的持久 run cursor；重试从页 1 开始，依赖映射与重复插入去重。[GitLab 导入][gitlab-import] [有界页处理][numbered-import] [GitLab 列表 API][gitlab-list]

评论更明显：notes 另循环最多 50 页并全部放进内存；达到整页上限时，这段没有额外探测或 notes completeness 状态。导入跳过 system/internal notes，按 `taskId + externalSource + externalUrl` 唯一键 `onConflictDoNothing`。GitLab note ID 放进 eventData；GitHub 导入只保留 URL、正文、author、createdAt，未保留原生 comment ID/updatedAt。稳定引用有可借之处，但两边都没有通过这条导入路径更新既有评论编辑，或按完整远端集合删除旧评论。[GitLab notes][gitlab-notes] [GitHub comments][github-comments] [activity 唯一键][activity]

另外，两边外部 comment-created webhook 都会持久化 activity，但这两个 handler 没有注册 afterCommit publishEvent；GitHub dispatcher 只是 await handler。因而不能仅凭全局 WS 支持 COMMENT_UPDATED 就说“外部新评论必然实时刷新 UI”。这是沿这两个特定路径得到的负面证据，尚未运行重现。[GitHub 评论入站][github-comment] [GitLab 评论入站][gitlab-note] [评论分发][comment-dispatch]

标签处理也展示好的保守策略：GitLab update 只删除 webhook previous→current 明确移除的标签，远端当前列表里缺失并不等于删除，因为本地标签可能尚未同步。相反，只有一次集合列表不能安全推断谁该删除；Wayfinder 要处理平台权威缓存，可借它的证据意识，但需要自己的完整遍历/失权区分政策。[标签删除条件][gitlab-labels]

删除方向同样需要逐个验明：本地 `deleteTask` 在事务里删除 task 并安排附件清理，提交后发布 task.deleted；但 GitHub、GitLab 插件没有注册 onTaskDeleted，不能把本地删除等同于上游 Issue 删除或关闭。外部 webhook 分发也没有 Issue deleted 的处理分支。产品若在自己的 UI 放一个“删除”按钮，必须先说清删除本地副本、取消关注、关闭上游事项、还是执行平台原生删除。Kaneo 的任务语义不能替用户作这个决定。[本地删除][delete-task] [GitHub 插件][github-plugin] [GitLab 插件][gitlab-plugin] [入站分发][gitlab-webhook]

## 7. 持久化、运行入口、API key 与 MCP

API 是 Node Hono 服务，PostgreSQL 由 `pg.Pool + drizzle` 管理；启动等待数据库、先执行迁移/兼容修正，再初始化插件、scheduler、WS adapter 后 listen。没有内嵌 SQLite 或 JSON 降级；这些源码入口不能证明已有 Windows 托盘、登录自启、单实例端口发现、升级回滚和服务生命周期管理。[数据库][database] [启动迁移][startup]

Redis 未配置时选 InMemoryBroadcastAdapter，配置时选 RedisBroadcastAdapter。它扩展广播范围；数据库仍是共享持久状态，job lease 同样在 PostgreSQL。只靠 Redis pub/sub 不会修复 task commit→event emit 的崩溃窗口。[adapter 选择][adapter-init] [Redis publish][redis-publish] [lease][creation-lease]

不能把 `startWebhookWorker` 当作 GitHub/GitLab 入站消息 worker：它一秒 tick 一次，调用的是 **instance outgoing webhook delivery**；投递从 DB claim，签名后发给配置目标，按网络/timeout/408/429/5xx 分类重试并更新状态。入站 GitHub/GitLab 仍是前述直接处理。一个项目中存在可靠 delivery 表不代表每种集成事件都经过它。[worker][outgoing-worker] [投递实现][outgoing-delivery]

API key 是 Kaneo 自己的认证：默认 100 请求/分钟，权限 scope 与 workspace 权限相交；Bearer 和 x-api-key 均可识别。它不是平台 PAT，不应和外部 GitLab token 混为一谈。Hono `createRoute` 的 schemas 与 `hc<AppType>` 给 API 与前端同源类型，MCP 工具输入还会再 safeParse。[API key 配置][api-key] [认证][authenticate] [权限][permissions] [typed client][typed-client] [工具校验][mcp-register]

OpenAPI 也有真实出口：`GET /api/openapi` 从已注册 route 生成 3.1 文档，导出脚本通过 `createApp().request` 把该结果写成提交的 `apps/docs/openapi.json`。文档的 API info.version 写成 1.0.0，和产品根包 2.50.0 是不同版本口径；集成时不能用前者猜部署产品版本。静态 typed client 帮助编译期发现请求形状变化，Zod 处理运行时输入，两者的职责不同。生成了 response schema 也不等于所有 controller 的每个返回值都自动得到运行时深度验证；本轮没有把“声明响应结构”扩大成这种保证。[OpenAPI 生成][openapi] [导出脚本][openapi-export]

同步范围配置同样不是请求预算配置。`syncRules` 将 outgoing 标签解释为 Kaneo workspace 的 label ID，incoming 标签解释为远端标签名，支持全部或 any/all 匹配。它解决的是“哪个任务参加双向同步”，不是“哪个账号今天还能请求多少次、哪个 host 正在冷却、哪类资源应先服务”。Wayfinder v2 的热度、完整校准义务和预算公平性应继续保持独立维度，不能用筛选标签是否命中替代后台维护状态。[同步规则][sync-rules]

MCP 有 HTTP 入口和独立 stdio 包：HTTP validateBearerToken、限制 POST/JSON/body，然后每请求建立无 session ID 的 transport，适合副本间任意路由；tools 的 ApiClient 把 token 再送回普通 `/api`，没有因工具调用绕开普通控制器。stdio 用 Kaneo API URL、API key 或 device auth，不是直接访问 GitHub/GitLab。可迁移的是“统一工具契约→同一应用 API”，不应把 MCP 作为另一套后端数据库入口。[HTTP MCP][mcp-http] [工具 API 转发][mcp-api] [stdio server][mcp-server]

平台读请求的错误处理比简单 fetch 更细：GitLab transport 有十秒超时、手动 redirect、错误 body/status/headers，空响应与无效 JSON 的分类；通用 readProviderPage 可解析 Retry-After 秒数/HTTP 日期及 reset，短等待最多一次，过长等待返回可恢复提示。仍不是按身份/资源桶统一的预算协调器，不能替换 Wayfinder 已有 gateway 双池和持久冷却。[GitLab fetch][gitlab-fetch] [provider page 重试][read-page]

## 8. 能力与证据矩阵

| 用户需要 | Kaneo 的证据等级 | 能借什么 | 仍需 Wayfinder 自己做 |
|---|---|---|---|
| Node 渐进式、自有 UI | 源码明确：Hono/typed fetcher/React Query | route→schema→permission→controller 分层、错误结构 | 对接现有 Hub/PlatformClient，而不是搬整个产品 |
| 多账号同时可用 | 多 Kaneo user/workspace 成立；逐窗口远端身份不成立 | request context、显式 Bearer 排除 cookie 回退、stable repo ID | provider+host+verified remote user ID、凭据槽、cache namespace |
| 缓存先读、后台核验 | 有浏览器 query cache；DB 是任务权威库 | 局部 invalidation、迟到响应检查、重连全量重读 | 原始响应/ETag/游标/完整度/新鲜度、离线与撤权语义 |
| 完整 Issue 与评论管理 | 部分字段双向、开放 Issue 导入；完整性不足 | external link、活动唯一键、来源标记 | 评论稳定 ID/updatedAt、编辑删除、关系/层级/转移和失权对账 |
| 安全写入与未知结果 | GitHub 字段 intent 较强；创建有崩溃窗口 | pending/uncertain、binding 校验、late completion 修复 | 操作日志、非幂等核验、写后缓存失效与用户可见状态 |
| 可靠提交与通知 | GitHub import 专用协议；普通 events 为尽力交付 | 内容+cursor+待通知同事务、可重复失效事件 | 覆盖所有需要恢复的路径、客户端重新核验契约 |
| GitHub / 自建 GitLab 策略不同 | GitHub App 与 GitLab baseUrl/PAT 两条实现 | provider 特有 schema/分页/认证/错误分类 | github.com / git.51vr.local 的预算、版本/端点能力配置 |
| 优先 gh/glab | 这里是 Octokit/fetch，没有对应 CLI 业务 transport | adapter 与 controller 解耦思路 | 逐请求 CLI 出口、显式身份环境、header/status/分页保留 |
| Windows 托盘单入口 | 仅发现 Node API listen 启动链 | 启动前迁移、readiness、优雅关闭的服务组织 | 托盘、单实例复用、自启/退出、更新与凭据集成 |

表中判断分别来自前文真实链；“未成立/未发现”限于本次读到的入口、配置和 plugins，不声称证明全部仓库不存在任何可能扩展。

## 9. 仓内测试能证明到哪里

**本轮只读测试，没有运行任何一项。** API integration suite 使用 Node 环境、单 worker 与 PostgreSQL 测试库，helper 会建 `_test` 库并执行真实 Drizzle migrations；但平台 API、部分认证和邮件通常 mock，不能据此声称 GitHub App、内网 GitLab 或真实账号已验收。[测试配置][test-config] [测试数据库][test-db] [平台 mock][test-mock]

| 已读测试 | 测试具体断言 | 不能扩大成什么 |
|---|---|---|
| `github-import-bounds` | 通知 adapter 失败时 pending 留存；分页读取完整；保存 state 失败时 task/link/comment/number/cursor 回滚；续传重新检查权限与绑定；import/webhook 并发只建一份 | 不证明真实网络分页快照、跨崩溃浏览器收消息、所有事件 outbox 化 |
| `task-mutation-parity` | 标题 history、assignment event、reminder reset 等共享更新语义；移动后拒绝旧授权更新 | events 在文件中 mock，不证明真实广播或外部同步成功 |
| `gitlab-sync-boundaries` | 缺 create/update 权限拒绝导入；自定义角色可刷新；标签差异处理 | mock GitLab client，不证明目标内网版本/权限/限流策略 |
| `websocket-security` | 真实本机 server/socket 升级中校验 Origin、API key quota、外项目访问；撤销读权限后停止投递 | 认证有 mock；不证明真实 Redis 故障或所有浏览器环境 |
| `publish-event` | waitForHandlers 按顺序 await；普通错误隔离、initiator 传递 | 事件仍是内存模型，不证明磁盘恢复 |

上述测试证据入口：[导入交付测试][test-import] [导入回滚与边界测试][test-import-boundaries] [mutation 测试][test-mutation] [GitLab mock 与权限测试][test-gitlab] [WS 测试][test-ws] [event 测试][test-event]。尤其应保持三句话分开：源码有保护、测试写了断言、本次运行通过；本轮只支持前两句。

## 10. 可迁移顺序与需要保留的反例

建议先移植**契约和提交边界**：在现有 Node 上为读写操作补运行时 schema；同一 controller 服务 UI/工具入口；为 Issue、评论、关系保存稳定远端 ID、版本与来源；把一页内容、分页检查点、验证器/完整度放入同一个可恢复单元。GitHub import 是可参考的顺序，而它的 PostgreSQL 选择不是 Wayfinder 必须换库的理由。

第二步移植**失效与回执**：多个窗口订阅小消息，自己写成功用响应更新，其他窗口按资源重读；旧响应提交前核对身份/请求代次；断线恢复重查，不宣称重放过从未保存的事件。需要可靠后台效果时，把待处理记录和本地变化一起持久化，再异步执行与 ack。普通 EventEmitter 的提交后调用只能叫解耦，不能叫可靠队列。

第三步在当前平台适配器中借鉴**差异显式化**：把 GitHub/GitLab 认证、stable identity、分页、字段、错误能力列清；把 GitLab 时间窗 echo 与 GitHub intent/updated_at 关联的差别暴露出来。gh/glab transport 仍服从现有统一 gateway，不能照搬 Octokit 隐含请求/重试后绕过预算。git.51vr.local 允许私网也不等于吞掉 host 校验；Kaneo 的 SSRF 防护选项只证明它考虑了服务器出站边界，不提供该实例的容量证据。

不建议移植完整 workspace/member/role/billing 体系、GitHub App 安装模型、云协作部署与 Redis 组件作为桌面前提。用户当前需要的是本机多身份数据与操作协调；把“平台 Issue”先转成第二套自有 task 再双向同步，会引入编号、状态映射、冲突、删除权威和来源归属的额外问题。尤其本项目 Billboard 是归属层级入口，不能因为 Kaneo 有状态列 board 就改变它的领域语义。

下一阶段验收应覆盖的反例是：提交后、emit 前崩溃；远端 create 成功、本地收据前崩溃；同字段 A/B 请求反序完成；账号或 integration 已切换时旧响应返回；评论被编辑/删除但父 Issue 时间戳不变；第 51 页或 notes 超上限；WS/Redis 断线后 cache 继续停旧值；404 实为失权。Kaneo 对其中一部分已有局部机制，对其余部分留下了明确边界；这些反例比“同为 TypeScript 全栈”更能帮助 Wayfinder 选实现。

[package]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/package.json#L1-L56
[license]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/LICENSE#L1-L21
[task-schema]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L687-L737
[external-link]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L1353-L1396
[identity-schema]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L34-L121
[workspace-schema]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L310-L351
[integration-schema]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L1232-L1259
[github-config]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/config.ts#L17-L37
[gitlab-config]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/config.ts#L8-L29
[typed-client]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/packages/libs/src/hono.ts#L3-L31
[auth-middleware]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/utils/authenticated-api-middleware.ts#L8-L37
[github-app]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/utils/github-app.ts#L35-L138
[gitlab-save]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/gitlab-integration/controllers/create-gitlab-integration.ts#L162-L225
[gitlab-get]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/gitlab-integration/controllers/get-gitlab-integration.ts#L30-L45
[patch-route]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/index.ts#L457-L486
[patch-handler]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/index.ts#L1103-L1122
[patch-schema]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/schema.ts#L109-L121
[patch-controller]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/controllers/patch-task.ts#L39-L104
[mutation-effects]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/controllers/task-mutation-effects.ts#L28-L51
[mutation-publish]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/controllers/task-mutation-effects.ts#L53-L118
[update-hook]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/mutations/task/use-update-task.ts#L8-L35
[patch-fetcher]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/fetchers/task/patch-task.ts#L1-L22
[api-order]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/index.ts#L364-L388
[authenticate]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/utils/authenticate-api-request.ts#L90-L138
[permissions]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/utils/require-workspace-permission.ts#L113-L181
[event-bus]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/events/index.ts#L1-L72
[ws-route]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/routes.ts#L53-L112
[broadcast]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L886-L943
[ws-events]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L1170-L1235
[required-broadcast]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L945-L968
[message-handler]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/project-message-handler.ts#L337-L421
[ws-client]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/use-project-websocket.ts#L24-L110
[ws-reconnect]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/use-project-websocket.ts#L181-L239
[github-plugin]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/index.ts#L11-L25
[gitlab-plugin]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/index.ts#L10-L20
[github-webhook-route]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/index.ts#L411-L429
[github-webhook]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/webhook-handler.ts#L13-L101
[issue-opened]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/webhooks/issue-opened.ts#L48-L210
[github-title]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/events/task-title-changed.ts#L17-L101
[latest-value]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/services/sync-latest-task-value.ts#L120-L246
[dispatch-write]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/sync/dispatch-issue-write.ts#L24-L88
[deferred-edits]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/services/deferred-issue-edits.ts#L106-L207
[scheduler]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/scheduler/index.ts#L48-L76
[integration-scope]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/services/integration-task-scope.ts#L26-L130
[github-create]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/events/task-created.ts#L45-L104
[creation-lease]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/sync/lease.ts#L7-L51
[import-pages]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/import-pages.ts#L6-L116
[import-state]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/import-state.ts#L8-L57
[import-commit]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L180-L296
[import-ack]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/publish-import-notifications.ts#L12-L45
[import-boundary]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L341-L410
[gitlab-webhook]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/webhook-handler.ts#L91-L223
[gitlab-title]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/events/task-title-changed.ts#L16-L82
[gitlab-echo]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/utils/link-sync.ts#L15-L34
[gitlab-import]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/gitlab-integration/controllers/import-gitlab-issues.ts#L48-L136
[numbered-import]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/import/numbered-provider-import.ts#L19-L71
[gitlab-list]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/utils/gitlab-api.ts#L307-L331
[gitlab-notes]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/gitlab-integration/controllers/import-gitlab-issues.ts#L340-L398
[github-comments]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L642-L673
[activity]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/schema.ts#L851-L892
[github-comment]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/webhooks/issue-comment-created.ts#L38-L83
[gitlab-note]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/webhooks/note-created.ts#L24-L102
[comment-dispatch]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/webhook-handler.ts#L216-L232
[gitlab-labels]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/webhooks/issue-updated.ts#L123-L140
[delete-task]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/controllers/delete-task.ts#L28-L66
[database]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/database/index.ts#L194-L217
[startup]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/index.ts#L413-L471
[adapter-init]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/index.ts#L287-L317
[redis-publish]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/ws/redis-broadcast-adapter.ts#L42-L53
[outgoing-worker]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/admin/webhooks/start-webhook-worker.ts#L1-L23
[outgoing-delivery]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/admin/webhooks/send-webhook-delivery.ts#L15-L90
[api-key]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/auth.ts#L755-L788
[mcp-register]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/packages/mcp/src/tools/register.ts#L56-L117
[mcp-http]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/mcp/index.ts#L300-L345
[mcp-api]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/mcp/tools.ts#L34-L85
[mcp-server]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/packages/mcp/src/server.ts#L13-L27
[openapi]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/index.ts#L248-L271
[openapi-export]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/scripts/export-openapi.ts#L1-L18
[sync-rules]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/sync/rules.ts#L16-L81
[gitlab-fetch]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/gitlab/utils/gitlab-api.ts#L114-L214
[read-page]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/import/read-provider-page.ts#L16-L58
[test-config]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/vitest.integration.config.ts#L4-L26
[test-db]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/helpers/database.ts#L27-L70
[test-mock]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/github-import-bounds.test.ts#L23-L46
[test-import]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/github-import-bounds.test.ts#L169-L205
[test-import-boundaries]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/github-import-bounds.test.ts#L901-L1205
[test-mutation]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/task-mutation-parity.test.ts#L15-L59
[test-gitlab]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/gitlab-sync-boundaries.test.ts#L13-L144
[test-ws]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api-integration/websocket-security.test.ts#L89-L380
[test-event]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/tests/api/events/publish-event.test.ts#L9-L51
