# 同步策略对抗审查：来源、裁决与证据边界

2026-11-30 · [哪些政策与开源机制能支撑分层同步，证据与适用边界是什么？](https://github.com/parkth1026/wayfinder-graph/issues/17) · 输入：[完整提案 v2](proposal-v2.md)、[初轮记录](README.md)、[交付物验证](verification.md)及[上一轮客户端对抗审查](../2026-11-30-github-issue-clients/adversarial-review.md)。

**裁决：保留现有 Node 共同内核、缓存先读、身份隔离与实例政策分档，作为有充分理由的演进候选；撤回“全 host 串行、逐页 CLI 必然最优”的外推。完整方案仍是提案，没有实施或真实同步验收。** 本文整理已经完成的五角色审查，不另发起一次路线选型。

## 决策边界

用户已确认：自己的 UI 经 API 获取并缓存正文、评论和关系；不内嵌平台网页；缓存先显示；沿 Node 演进；统一启动、多账号、托盘；传输优先 `gh` / `glab`；按平台和实例政策处理。后续确认已覆盖上一轮对内嵌网页保留的候选资格，不能继续把旧未决项当当前问题。[确认记录](https://github.com/parkth1026/wayfinder-graph/issues/14#issuecomment-7271074808)、[v2 边界](proposal-v2.md#1-总体方案)。

尚未确认：具体写入能力范围、关窗后的后台覆盖、允许延迟与账号/项目/评论规模、离线及撤权后的磁盘留存，以及并发、刷新周期、预算和存储选择。v2 的关注项目、草稿与写后核验等是建议行为，不能由研究直接升级为用户决议。

## 五角色提出了什么，如何裁决

以下来自主会话对本轮五个独立角色结果的汇总；未保存逐角色原始报告，不伪造可链接的逐字审查记录，也不按票数证明正确。

| 角色 | 最强质疑或支持 | 整合裁决 |
|---|---|---|
| 政策审计 `sync_policy_auditor` | primary 按主体和资源桶；串行范围被外推；漏了轮询头；内网资格缺规模、延迟、负载依据 | 分开配额与主机保护；补轮询下限，内网先保守配置 |
| 正确性挑战 `sync_correctness_challenger` | offset 页间删除会跳条；ETag 先行、冷校准无期限、评论删除、撤权及写入未知结果均有缺口 | 内容/游标/验证器一致提交；定义校准覆盖和期限；未知写入先核验 |
| 适配支持 `sync_fit_defender` | Node 符合已定目标，但小配置足够；CLI spawn 成本未测；需清理环境别名并验证账号 | 保留共同内核；逐页只是基线候选；后台通知另作产品决策；可达且有权限时优先考虑 webhook |
| 来源审查 `sync_provenance_reviewer` | 开源局部机制不等于 daemon、普通列表变更日志或最优 transport | 逐项归因；Ship 自有协议不移植为平台保证 |
| 独立裁决 `sync_independent_judge` | 方向合理仍缺参数与真实验收 | 保留为研究支持的候选，方案继续待确认 |

## 证据层级与关键来源复核

公开链接于 **2026-11-30** 重新读取；官方网页为当日动态文档，源码按下列完整 SHA 或发行版本固定。复核是静态抽查，不声称穷尽所有链接。

**官方规则与官方建议分开。** [GitHub 最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)建议串行降低 secondary 风险、写操作间暂停；正确授权的条件 GET 实际返回 304 才免 primary。它没有规定本软件必须让整主机所有账号共用单队列，也没有证明该拓扑最优。[配额文档](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)说明用户授权共享额度、安装身份另计，并用 `x-ratelimit-resource` 区分桶。由此提出“主体 + 资源桶”冷却：primary 用尽暂停受影响桶；secondary/代理限制范围不明时扩大保护，再用证据收窄。后一调度策略属于本项目推论。

[GitHub最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#avoid-polling)明确规定：响应带 `x-poll-interval` 时，同端点至少等待该秒数。[通知 API](https://docs.github.com/en/rest/activity/notifications#about-github-notifications)是具体实例，高负载时其间隔可增加；不能推定所有 Issue API 都返回此头。下一请求资格取本地到期、服务端下限、冷却及预算可用时间的最晚值。`Retry-After`、余额清零的 reset、其他 secondary 至少一分钟及持续失败指数退避依官方说明处理；403 也可能是权限问题。

**开源实例只证明局部机制。** [JitHub 查询服务，`27a4e57cc4f879605a80449509b12f5138c7c0f9`](https://github.com/JitHubApp/JitHubV2/blob/27a4e57cc4f879605a80449509b12f5138c7c0f9/JitHub.Core/Services/GitHub/GitHubQueryService.cs#L135-L221)会返回已有缓存并在相应策略下后台刷新；去重包含 userId、方法、路径、Accept 与类型，并传递 ETag/Last-Modified。可以借鉴状态与所有权，不能照搬 TTL、容量或声称 Node 性能已通过。

[Gitify 身份键，`26781de84641e7ac741b9fd6bd0e254e83c3a68c`](https://github.com/gitify-app/gitify/blob/26781de84641e7ac741b9fd6bd0e254e83c3a68c/src/renderer/utils/auth/identity.ts#L40-L50)以 host、user ID 和认证方法构造 UUID；[同版本入口](https://github.com/gitify-app/gitify/blob/26781de84641e7ac741b9fd6bd0e254e83c3a68c/src/main/index.ts#L39-L47)预载窗口、关闭时隐藏。它支持身份与托盘行为参考，不能证明 UI 退出后独立服务容错，或 CLI 已是其全部数据传输。

[Octokit 队列，`eb4215edcd97f20ade800b18d964bf798e0d70b7`](https://github.com/octokit/plugin-throttling.js/blob/eb4215edcd97f20ade800b18d964bf798e0d70b7/src/index.ts#L25-L52)有 global/auth/search/write/notifications 分类；[实际路由](https://github.com/octokit/plugin-throttling.js/blob/eb4215edcd97f20ade800b18d964bf798e0d70b7/src/wrap-request.ts#L21-L84)按 `state.id` 协调，auth 仅匹配特定凭据端点。不能把 auth 的串行解释为全部已认证读取，也不能把 global 并发 10 当本项目推荐值或强制引入 Redis。

**CLI 负责传输是项目分工。** [gh api](https://cli.github.com/manual/gh_api)与[glab api](https://docs.gitlab.com/cli/api/)提供头部与分页能力；[gh v2.97.0](https://github.com/cli/cli/blob/v2.97.0/pkg/cmd/api/api.go#L505-L517)、[glab v1.123.0](https://gitlab.com/gitlab-org/cli/-/blob/v1.123.0/internal/commands/api/api.go#L545-550)的非 2xx 分支解释了 304 可非零退出。Node 必须保留 HTTP 状态并负责缓存、预算与恢复；一次 `--paginate` 不是一次请求。逐页 spawn 易准入但成本未测，应与有页数/时长上限的可取消小批分页比较，不能先称最优。

**GitLab 按实例核验。** [官方用户/IP 限流](https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/)可配置且若干一般限流默认关闭；这不能证明 `git.51vr.local` 当前无限额。版本、管理员与代理政策、端点能力和负载证据齐备后才讨论更短周期或有界并发。本轮未访问内网、凭据或管理员配置。

## 正确性裁决与仍需验证的条件

缓存的新鲜度、分页完整度和授权有效性必须分别表达。增量重叠与稳定 ID 合并能降低遗漏风险，却不能把 offset 列表变成快照；计数相同也不能排除一删一增。评论与关系独立更新，删除需可信完整 ID 校准。普通 GitHub/GitLab 列表没有因此获得 Ship 自有版本/删除日志的保证。[旧研究中的 Ship 协议边界](../2026-11-30-github-issue-clients/devhub-ship.md)。

“冷数据停轮询”须配套维护承诺：固定关注范围有最后完整校准时间、到期时间和逾期状态；纯访问型冷项目只在恢复访问时收敛。具体覆盖、期限与后台份额待确认；无限延期时不能承诺有界最终收敛。

[RFC 9111 §4.3.4（2022-06）](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.3.4)要求 304 对应适合更新的已存表示。本项目进一步要求内容或可重放响应、匹配验证器和完整度共同可恢复提交，集合游标在所需页落盘后推进；无匹配内容的 304 应重取。这是应用一致性设计，不是 HTTP 自动提供多文件事务。

静态复核基线 `661fc125ae0d5e1d0209de99942b432589003997`：[outlet.ts](../../../server/lib/outlet.ts)在成功响应处先保存 ETag，[sync.ts](../../../server/lib/sync.ts)后续失败恢复 `previousData`，没有同边界恢复验证器。**这是尚未运行复现的静态风险，不能写成已复现 bug。** 需后续故障注入检验 200 后失败、重启和 304 恢复，具体存储选型不在本轮批准。

权限未知、失效和明确撤权分别处理；404 不直接等于删除，离线副本不能标刚核验，撤权后的留存政策待定。[RFC 9110 §9.2.2（2022-06）](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)限制非幂等自动重试：超时但可能已成功的创建/评论应持久化“待确认”并查远端，不能盲目重发或承诺恰好一次。

本轮只归档研究与来源复核；未改产品、配置、fixtures，未运行同步、双账号、权限、写入、CLI 性能或长期常驻验收。后续验证输入须遵守 `fixtures/index.mjs`，现有[排版验证记录](verification.md)不构成这些产品能力的验收。

研究票的收敛标准是来源可追溯、过度声称已收窄、关键未决项可交接；关闭研究票不等于采纳完整架构。实施前仍须在同一规模与延迟目标下比较方案，覆盖跨页删除、旧评论编辑、一次失败后的恢复、限流冷却及写入丢响应。若目标未定，只能验证机制与失败行为，不能报告性能达标；若发现局部瓶颈，再讨论并发、分页批量或存储变更，不由参考项目的技术栈代替测量决策。
