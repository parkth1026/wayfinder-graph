# Fact: GitHub 支持范围、官方 API 与现有模型边界

- 派遣问题：本期增加 GitHub，调查成员/参与仓库发现、Issues/PR 区分、正文评论、原生层级/依赖、GHES、分页搜索、增量及限流；不探测账号，不读取真实凭据，不写远端。
- 完成：2026-09-09（Asia/Hong_Kong）；文档当前在线查询，源码当前工作区只读检查。
- 证据等级：官方文档与源码事实；未执行 GitHub/GHES 真实 API 验收。下面推算均显式标为判断。

## 官方事实与产品含义

| 项目 | 已查事实 | 官方出处 |
| --- | --- | --- |
| 我的/参与仓库 | `GET /user/repos` 枚举当前用户具有显式 read/write/admin 访问权的仓库。`affiliation=owner,collaborator,organization_member` 覆盖自有、协作和通过组织/团队成员身份可访问的仓库；这也是默认 affiliation。`type` 不能与 affiliation/visibility 同传，否则 422。 | [List repositories for the authenticated user](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) |
| 发现不是全网搜索 | 上述接口提供 per_page（最多 100）、page、排序和更新时间条件，没有关键字 q；关键词搜索可在已发现的权限范围索引上执行。`GET /users/{username}/repos` 是该用户公开仓库清单，不能替代当前身份的私有/参与仓库发现。 | [Repositories](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) |
| token 限定范围 | Fine-grained PAT（细粒度个人访问令牌）绑定一个资源所有者，可进一步限制仓库和权限，组织可要求批准。于是“用户在网页能看到”不等于“当前凭据能通过 API 列出/读取”。Metadata read 与 Issues read 也应分开核验。 | [Managing personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens); [Repositories permissions](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) |
| 仓库与 Issue 标识 | 仓库响应有 `id`、`full_name`、`html_url`、`has_issues`；Issue 的仓库内编号为 `number`，另有平台对象 `id`。仓库改名、跨仓同号和跨平台同数值 ID 不能混为一个对象。 | [Repositories](https://docs.github.com/en/rest/repos/repos); [Issues](https://docs.github.com/en/rest/issues/issues#list-repository-issues) |
| 排除 PR | `GET /repos/{owner}/{repo}/issues` 会同时返回 Issues 和 Pull Requests（拉取请求）；必须按 `pull_request` 字段剔除 PR。分页的继续/结束判断应依据原始页及 Link，不能看剔除 PR 后的条数。后一项是由官方混合返回语义推导的实现判断。 | [List repository issues](https://docs.github.com/en/rest/issues/issues#list-repository-issues) |
| 完整读取与增量 | 仓库 Issues 列表默认 open，应显式 `state=all` 覆盖 closed；支持 `sort=updated`、`direction`、`since`、分页。Issue 正文为 `body`，标签一般是带 name/color 的对象、负责人为 `assignees[].login`、原文为 `html_url`。 | [Issues](https://docs.github.com/en/rest/issues/issues#list-repository-issues) |
| 讨论 | `GET /repos/{owner}/{repo}/issues/{issue_number}/comments` 为 Issue 评论，支持 since、per_page、page；正文可取原始 Markdown `body`，作者是 `user`。它不是 GitHub Discussions 产品，也不是 PR review comments。 | [List issue comments](https://docs.github.com/en/rest/issues/comments#list-issue-comments) |
| 原生父子关系 | 官方提供 `GET /repos/{owner}/{repo}/issues/{issue_number}/parent` 与 `/sub_issues`。只读端点需要 Issues read；列表有分页。父子层级与正文 `Part of` 是不同来源，不应伪造同一证据。 | [Sub-issues REST API](https://docs.github.com/en/rest/issues/sub-issues) |
| 原生阻塞关系 | 官方提供 `/dependencies/blocked_by`（哪些 Issue 阻塞当前 Issue）与 `/dependencies/blocking`（当前 Issue 阻塞哪些），都是 GET、Issues read、分页。两者方向相反。返回对象携带 repository_url/html_url/number，必须保留来源仓库身份。 | [Issue dependencies REST API](https://docs.github.com/en/rest/issues/issue-dependencies) |
| GHES 已知证据 | GHES 3.18.0 release notes 明确引入子 Issue 层级及 REST 支持；当前 GHES 3.19 文档存在 issue-dependencies GET 端点。不能因此承诺所有历史 GHES 都有这些能力，也不能从某一端点 404 判断该实例一定不支持。 | [GHES 3.18 release notes — Issues](https://docs.github.com/en/enterprise-server%403.18/admin/release-notes#3.18.0); [GHES 3.19 dependencies API](https://docs.github.com/en/enterprise-server%403.19/rest/issues/issue-dependencies) |
| 分页 | 多页响应通过 Link 告知 next/last 等链接；不同端点支持的分页参数应按文档使用。当前候选清单和 Issue 全量快照不能以一页结果冒充完整集。 | [Using pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api) |
| 搜索限制 | Search API 每个查询最多返回 1000 结果，可能出现 `incomplete_results=true`；认证搜索通常 30 次/分钟。它适合查找候选，不能替代一万条 Issue 全量枚举，也不能无条件代表成员仓库全集。 | [Search REST API](https://docs.github.com/en/rest/search/search) |
| 主限流与次限流 | 普通用户认证通常 5000 请求/小时；另有次限流（REST 通常 900 points/分钟，REST/GraphQL 共用最多 100 并发）。以响应 `x-ratelimit-*` 为实际预算依据；403/429 可能是限流，需遵守 retry-after/reset 和退避，不能一律提示重新登录。 | [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) |
| 条件读取 | 正确 Authorization 下，Conditional GET（条件读取）返回 304 时不消耗主限额。ETag/Last-Modified 可用于轮询；只有实际返回 304 才有该收益，不能预先当作零成本。 | [Best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate) |
| 404 不等于删除 | GitHub 为避免暴露私有资源存在性，会用 404 隐藏无权访问的资源。未知仓库/失权/凭据选仓不足/端点不支持必须保留不确定性，不能直接删除对象或标记“没有关系”。 | [Troubleshooting REST API](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#404-not-found-for-an-existing-resource) |

## 当前代码边界

| 当前事实 | 代码证据 | GitHub 接入影响（判断） |
| --- | --- | --- |
| 初始化硬编码 GitLab 平台；Backend 直接构造 GitLabClient、默认 `/api/v4/`，认证 adapter 只有 glab/static-token。 | `products/graph/server/index.mjs:41-49`; `server/lib/api.mjs:8-9,87-89,107`; `server/lib/adapters.mjs:41-62` | 需要平台及 API origin 的显式选择；凭据来源与上游数据适配分离，不能仅把 baseUrl 换为 github.com。 |
| transport 使用 PRIVATE-TOKEN，路径 projects/...，参数 updated_after；没有 GitHub Authorization/version/header 分支。 | `products/graph/server/lib/gitlab.mjs:7-15,40-75` | GitHub 需要自己的 transport、分页、限流及错误归一化。 |
| 项目 API 以 GitLab path_with_namespace/name_with_namespace/web_url/issues_enabled 归一化。 | `products/graph/server/lib/api.mjs:289-320` | GitHub full_name/html_url/has_issues 需明确映射；仓库发现须独立于本地常用项目列表。 |
| deriveIssue 直接读取 iid、description、labels 字符串、assignees[0].username、user_notes_count。 | `products/graph/server/lib/model.mjs:27-46` | GitHub number/body/labels[].name/login/comments 不能原样传入；建议 adapter 输出平台无关条目，不让 orchestration 伪装收到 GitLab 原始报文。保留多负责人避免只剩第一人的既有损失扩大。 |
| 归属只来自正文单个 mapIid；graph/search 及 web tree 都按单层 Map 分组。 | `products/graph/server/lib/model.mjs:15-17,40`; `server/lib/graph.mjs:26,68-70`; `server/lib/search.mjs:55-56,91`; `products/graph/web/app.mjs:439-445` | GitHub 多层 native sub-issues 不是给 mapIid 赋 number 就完整支持。必须明确层级展示、跨仓父子和与 Wayfinder Part of 冲突的语义，不能把任意父 Issue 伪造为 Map。 |
| nativeLinks 形状含 linkType，关系来源文案写死“GitLab 原生阻塞关系”；relates 为无向对。 | `products/graph/server/lib/model.mjs:48-63`; `server/lib/relations.mjs:2-10`; `server/lib/store.mjs:11,76-91` | 原生 GitHub parent/sub-issue/blocked_by 需分别保留类型和 provenance（来源），不能把任意提及/交叉引用自动变 relates 或 blocks。 |
| 评论归一化读取 author.username 并过滤 system notes。 | `products/graph/server/lib/api.mjs:405-414` | GitHub user.login 需 adapter 处理；comments 增改删完整性需专门场景，不应仅换 URL。 |
| 同步每 30 秒，默认每轮审计 25 个 detail+links，每 10 轮全量。审计 detail 404 直接移除；异常只分权限/离线。 | `products/graph/web/app.mjs:10`; `server/lib/sync.mjs:12,42,90-109,143-147`; `server/lib/errors.mjs:114-127` | 一般 GitHub token 预算不能照搬；失权伪 404 与关系端点不支持不能被当删除或空关系。限流须单独状态和恢复时间。 |
| 快照按 dataDir/snapshots/projectId.json，inflight 按 projectId；backend 原本一实例一身份。 | `products/graph/server/lib/store.mjs:1,21-24`; `server/lib/sync.mjs:20-24` | 保留一 backend 一平台实例一身份时能继续隔离；跨平台/实例合并时必须把平台/实例/身份纳入上层命名空间并规定旧缓存迁移。 |

## 同步预算推算（静态判断，非性能实测）

若直接沿用当前调度，至少 25 个可审计 Issue 的活跃仓库，在上游每次 detail/关系各一请求、无 304 抵扣、每 30 秒开始一轮的假设下：`(1 次枚举 + 25 次 detail + 25 次关系) × 120 轮/小时 = 6120 请求/小时`。这已超过普通 5000/h，还未计全量多页、GitHub 多种关系端点、详情评论和其他工具共享该身份的流量。因此应把“30 秒内发起轻量变化检查”与“所有关系 30 秒完整对账”分开；采用后端身份级预算、条件读取、按需关系加载及有界重核。实际限额/耗时需验收，不能用此推算宣称实测失败。

## 验证基建候选池

- 已有 `products/graph/acceptance/run.mjs:10,76,108` 装配 fixture 和 suite；`acceptance/lib/product.mjs:20-29` 写死测试平台 gitlab，`acceptance/lib/mockSource.mjs:105` 模拟 `/api/v4/projects/...`。现有 access/discovery/reading/graph/sync/windows/performance/release suite 可复用框架，但不能宣称覆盖 GitHub。
- 需要新增真实报文形状的 GitHub fixture：成员仓库多页、token 不可见仓库、同名/同号隔离、全 PR 页、混合页最后一页、closed、正文评论页、原生多层/跨仓子 Issue、双方向阻塞、404 失权、能力不支持、403/429/Retry-After/304、关系删除及分页期间更新。代价是新增协议载体和断言；无需制造真实 GitHub Issue。
- 最终仍需有权限的真实 GitHub 仓库只读核对；当前未探测账号和权限。若本期要求 GHES，必须另有约定版本/实例载体，GitHub.com 的 PASS 不能替代。

## 未知与待裁决

- 本期“GitHub”是仅 github.com，还是包含 GHES/其他企业域名？文档可证明存在版本差异，不能替用户扩大支持矩阵。
- 原生子 Issue 层级/阻塞是否要求本期完整显示；与现有 Wayfinder 归属冲突时如何展示。推荐保留独立来源并显式冲突，不覆盖一方；这是影响用户的数据解释决定。
- “参与仓库”是否采用官方 affiliation 的显式权限含义；纯粹曾经评论/贡献但没有显式成员关系的公开仓库不会自然等同这个集合，需要自定义范围时再扩展。
- 未查明所有 GHES 历史版本的 dependencies 首次引入版本；3.18 子 Issue release notes 与 3.19 dependencies 文档是已验证边界，不能拿网页未能打开当作接口不支持证据。
- 官方 since 参数文档并未在本轮读到“所有原生关系删除/评论删除必然更新父 Issue updated_at”的完整保证。因此关系/讨论删除须独立对账验收，不能宣称只轮询 issues since 就完整。
- 无真实 token、权限、组织审批/SSO 状态、实例版本或实际 rate-limit 读数；未作任何身份探测。

## 没查的

- 未安装/配置 gh，未操作 Windows Credential Manager，未读凭据；认证 CLI 调查由其他分片负责。
- 未修改产品、旧合同或 manifest；只新增本事实分片。不以本文替代新需求确认、实现或真实验收。
