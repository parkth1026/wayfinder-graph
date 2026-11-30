# Wayfinder Graph 后端与软件架构：完整方案 v2

**后续版本：[完整后端方案v3](../2026-11-30-backend-proposal-v3/README.md)**已整合三仓研究并完成新一轮对抗审查。下文保留v2当时的内容及证据边界；当前讨论优先看v3。

**当前阅读入口：[完整图解方案](./report.html) · [十五章完整文字方案](./proposal-v2.md) · [可编辑三页图](./sync-policy.drawio)。**

[五角色对抗审查归档](./adversarial-review.md)说明机制来源、适用边界与未运行项；[政策与机制的证据研究](https://github.com/parkth1026/wayfinder-graph/issues/17)为后续架构讨论提供资料，关闭研究不等于采纳整套提案。

后续补充：[gh-dash / Kaneo / wayfinder-maps 后端机制取长补短](../2026-11-30-backend-capabilities/README.md)。它细化远端实体身份、应用契约和一致提交的讨论输入，不自动修改v2的待确认默认或授权实现。

2026-11-30 对抗审查后整合：一个 Node 常驻服务入口，多账号身份隔离；自有界面管理 Issue；缓存优先、资源独立验证；按平台与实例政策调度。补齐账号/资源桶配额、轮询下限、后台维护范围、内容/游标/ETag 一致提交、写入未知结果、权限变化、恢复和最佳实践归因。

这是完整架构提案，不是已实施或已验收的架构。明确区分用户已确认方向、建议默认与待测参数；内网目标为 `git.51vr.local`，实际政策仍待核验。[验证记录](./verification.md)。

## 初轮研究记录（历史上下文，以本节归档时的 v2 为准）

2026-11-30 · 架构讨论稿 · [架构 Map #13](https://github.com/parkth1026/wayfinder-graph/issues/13) · [运行场景与质量目标 #14](https://github.com/parkth1026/wayfinder-graph/issues/14)

目标：自有界面完整呈现 Issue 正文、评论和关系；先显示缓存，再后台检查；统一常驻服务支持多账号；访问优先使用 `gh api` / `glab api`。本次只交付研究与方案，未实施同步逻辑。

当前交付：[可双击离线阅读的完整图解方案](./report.html)。默认浅色风格已由用户确认；三张静态 SVG 与全部样式内嵌，无远程资源依赖。外部链接仅用于按需查看参考来源。

附：[三页可编辑的 draw.io 文件](./sync-policy.drawio)、[验证记录](./verification.md)。HTML 是主阅读版本；draw.io 为可编辑结构稿，未进行桌面编辑器渲染验收。

用户已纠正：内网目标主机是 **`git.51vr.local`**。域名已确认；实例当前版本、管理员限额、反向代理限制及实际负载尚未核验。

## 结论

采用“共同同步内核 + 每个实例的政策档案”。按平台、主机、认证主体和实际政策选择策略。已核验预算宽裕的内网 GitLab 可采用更短的活跃资源检查周期与少量并发；`github.com` 采用串行请求、条件验证、预算感知和官方退避规则。未知配置先用保守档。

“批量但不高频”方向成立，前提是批量受控：合并重复刷新、适量增大分页、分散请求，按每个 HTTP 请求或 GraphQL 成本计账。一次 CLI 调用可能产生多次上游请求；不能用进程数代表请求数。

## 三个政策档

| 维度 | github.com：政策优先 | git.51vr.local：核验后体验优先 | 自建实例：政策未知 |
|---|---|---|---|
| 启用依据 | GitHub 当前公开规则 + 响应头 | 管理员配置、代理规则、版本能力、负载证据 | 尚无完整证据；也是 git.51vr.local 核验前的默认档 |
| 请求调度 | 本服务对该主机采用串行队列；不同账号公平调度 | 小幅有界并发，逐步验证承载能力；同账号与同 IP 限制都要考虑 | 有界串行，先收集响应与管理员证据，不靠压测撞限额 |
| 配额归属 | 同一用户不同 token 可能共享配额；REST、Search、GraphQL 分桶 | 以实例按用户、IP、端点等实际规则组合预算 | 本地保护预算；缺失头部不能解释为无限 |
| 活跃资源 | 到期才验证，优先正文和正在看的评论；预算紧张延后后台任务 | 核验后缩短活跃检查周期，适量预取当前视图附近数据 | 访问时到期验证；少量最近访问资源后台检查 |
| 冷数据 | 停止常规轮询；按需恢复，分批校准 | 同样降频；常驻不等于扫描所有项目 | 默认暂停 |
| 条件 GET | 正确认证的 304 不扣 primary quota；仍控制请求节奏 | 逐端点验证 ETag 支持；不预设 304 免配额 | 支持则用；仍按一次请求计本地账 |
| 受限恢复 | Retry-After；或额度清零等 reset；其他限流至少等一分钟并指数退避 | 遵从有效 Retry-After / reset；无明确时间时有上限指数退避与抖动 | 与内网档相同，降低并发并告知用户 |

依据：[GitHub 最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)、[GitHub 配额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)、[GitLab 用户/IP 限流](https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/)、[GitLab 限流总览](https://docs.gitlab.com/rate_limits/)。表中的客户端分档与任务优先级是本项目建议；官方没有规定本工具的统一刷新秒数。

## 更新策略与完整性

1. 打开条目先返回当前账号可见的缓存；显示正文、评论、关系各自的检查时间、完整度与刷新状态。缓存读取不会推进“上游已核验时间”。
2. 视图订阅使资源升温；仅当到期或收到变更信号时入队。同资源的多窗口请求合并，关窗取消未开始的低优先级任务。手动刷新也遵守冷却。
3. Issue 主列表用增量查询：GitHub `since`、GitLab `updated_after`。保留重叠窗口、按稳定 ID 幂等合并；分页全部成功且结果落盘后才推进检查点。GitLab 在端点支持时用 `updated_before` 限定扫描上界。重叠窗口大小是待测参数，不是平台保证。
4. 评论与关系有独立刷新计划。GitHub 可用仓库评论列表的增量接口；GitLab Issue notes 没有通用 `updated_after` 参数，需结合更新时间排序分页及定期完整校准。关系单独读对应 API。不能把 Issue 的 `updated_at` 当作所有子资源的完整变更日志。
5. 删除、转移、权限变化通过低频校准和访问时核验发现。第一页 304、评论数量相同均不能证明整个集合未变；404 可能代表权限不足，不能直接删除本地记录。先标不可访问并检查身份。
6. 无网络或失败保留缓存并显示失败/过期；分页未结束显示“部分加载”，不能标“同步完成”。长评论按页读取，可先显示已缓存或已取得的部分，但不得静默截断。

API 依据：[GitHub Issues](https://docs.github.com/en/rest/issues/issues#list-repository-issues)、[GitHub 仓库评论](https://docs.github.com/en/rest/issues/comments#list-issue-comments-for-a-repository)、[GitHub 子事项](https://docs.github.com/en/rest/issues/sub-issues)、[GitHub 依赖](https://docs.github.com/en/rest/issues/issue-dependencies)、[GitLab Issues](https://docs.gitlab.com/api/issues/#list-all-project-issues)、[GitLab Notes](https://docs.gitlab.com/api/notes/#list-all-issue-notes)、[GitLab Links](https://docs.gitlab.com/api/issue_links/#list-all-issue-links)。重叠、幂等、检查点提交与校准属于工程建议；这些列表接口不提供通用的事务快照或完整删除日志。

## 批量、缓存与预算的具体约束

- 一次列表请求返回多条是“批量”；同时发出很多请求是“并发”。优先前者。分页大小在端点支持且负载合适时可用 100；遵循返回的 next 链接，逐页准入。
- 频率根据资源热度、单轮页数、剩余预算和服务器指令决定。示例：10 个资源每轮各 3 个 HTTP 请求，每分钟一轮约为 1,800 请求/小时；每 5 分钟一轮约 360 请求/小时。这只是算术示例，未计人工操作、重试、其他客户端或 304 优惠，不能当配置建议。
- 给用户交互与写操作保留预算；限流时暂停预取和全量校准，不能通过换 token/换账号逃避限制。同一资源重复打开不重复入队。
- 每份缓存以平台、主机、已验证身份和资源为命名空间；换账号不复用另一身份的私有缓存。ETag 绑定请求表示与参数，不能跨页、跨账号复用。
- 优先由 Node 持有缓存与验证器；不再叠加不透明的 CLI TTL 缓存。TTL 命中不能被显示为刚刚验证过上游。
- GraphQL 批量查询仅在确实减少往返、能核算查询成本并有完整分页时采用；“一次请求”不代表低成本，不为批量而强制迁移。

GitHub 认证用户 REST 常见 primary quota 为 5,000/小时，但其他授权方式/端点有不同额度，其他应用也可能共享用户预算。该数字不是本软件可独占的保证。GitLab 自建实例的一些一般限流默认关闭；这不能证明当前实例无约束，且应用层限流可能未反映在一般限流响应头中。

## CLI 的边界

`gh api` / `glab api` 负责已绑定账号的 API 传输；Node 负责缓存、到期判断、队列、预算、重试和持久化。CLI 继续消耗原平台配额。

- 显式绑定主机和身份，子进程环境隔离凭据；不依赖全局 active account 切换。`--hostname` 本身不能区分同一主机的多个账号。
- 使用 include/headers 选项保留 HTTP 状态、ETag、分页和限流头；区分进程退出码与 HTTP 结果。调研的 `gh 2.97.0`、`glab 1.123.0` API 实现对 304 可返回非零退出码，适配器必须识别为成功验证，不能当失败重试。
- 需要逐请求预算时，一页一个可调度任务；`--paginate` 可能在单次进程内部连续请求多页。
- 写操作成功后用返回结果更新缓存，再使相关资源失效。网络超时但写入结果未知时先核验，避免无条件重试产生重复评论。GitHub 大量写操作还应遵守官方至少一秒的间隔建议。

CLI 依据：[gh api](https://cli.github.com/manual/gh_api)、[glab api](https://docs.gitlab.com/cli/api/)、[gh 固定版本实现](https://github.com/cli/cli/blob/v2.97.0/pkg/cmd/api/api.go#L433-L517)、[glab 固定版本实现](https://gitlab.com/gitlab-org/cli/-/blob/v1.123.0/internal/commands/api/api.go#L501-550)。这些固定版本行为需要在升级时复核；CLI 是否满足长期常驻的成本尚未实测。

## Webhook 的位置

具备项目管理权限且服务可达时，可用 webhook 提醒资源失效，减少等待下一轮检查的延迟。个人桌面托盘服务默认不要求公网入口；没有权限或不可达时继续按需增量轮询。Webhook 不是完整数据库镜像，仍需去重和补漏校准。

依据：[GitHub 创建 webhook](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)、[GitHub webhook 最佳实践](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)、[GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)。

## 现有 Node 如何承接

静态复核基线：`661fc125ae0d5e1d0209de99942b432589003997`。现有 Hub/多身份后端、gateway、scheduler、持久化缓存可作为演进起点；无需因本研究更换语言或立即换数据库。

| 当前事实 | 建议的演进 |
|---|---|
| `web/reader.js` 打开阅读器默认 `preferFresh: true`，请求刷新评论 | 拆开缓存读取与后台验证，缓存正文不等待网络 |
| `server/lib/scheduler.ts` 有 15/30/60/120/300 秒退避阶梯、每项目自动轮 60 请求/小时预算 | 改为实例政策 + 资源热度；当前预算不是全服务所有请求的硬配额 |
| `server/lib/sync.ts` 用 watermark 增量、默认每 10 个成功轮触发全量 | 增加重叠与独立资源检查点；校准改按时间和预算决策 |
| `server/lib/outlet.ts` 当前数据请求直接 fetch；CLI 主要关联凭据路径 | 给 transport 增加 CLI 适配，保留统一 gateway 调度；未证明 CLI 已用于所有数据访问 |
| 各身份有后端与 gateway，缺少跨账号主机级协调 | 增加主机预算协调，同时保留身份隔离；不把“统一服务”解释为必须单进程 |

这是源码静态分析，不是运行时性能结论。尚未测：CLI 常驻开销、多账号并行、长评论、离线恢复、限流恢复，以及 git.51vr.local 的实际配置。

## 定案前的最小验证

1. 只读确认 git.51vr.local 的当前版本、相关管理员限流与代理限制；普通账号的单次响应不能证明全部限制关闭。
2. 用隔离样例核验分页、ETag、评论编辑/删除、关系变化与权限撤销；不通过冲击服务探测阈值。
3. 在约定的账号数、项目数和评论规模下，测缓存首屏耗时、上游检查延迟、每小时请求量、CLI 开销和退避正确性；再确定刷新周期、并发数和后台预算。

暂不设统一固定刷新周期。下一项产品决策是“正在阅读的资源允许落后多久”；它将决定内网体验档与公网合规档的目标，具体秒数需要预算估算和实测共同约束。
