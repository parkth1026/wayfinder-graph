# 双平台范围来源

以下保留V2调查与建议原文作为来源；已决范围以behavior.md为准，其中“待确认/建议”不因本文件复制而新增用户批准。

<!-- draft v2 | published 2026-09-09T00:30:00+08:00
     用户意见：好  还有这一期  把 github 也支持了吧。
     状态：GitHub.com范围已确认；具体对照物待确认 -->
# GitLab + GitHub：本期平台范围修订

用户已明确将GitHub纳入本期，推翻v1的GitLab-only边界；无需再问是否支持GitHub。用户的“好”承接aes-agent同源设计体系说明，不据此推定v1全部行为已确认。

## 同一产品，不同平台适配

| 用户能力 | GitLab | GitHub |
| --- | --- | --- |
| Windows现有凭据 | 原生读取已知glab Windows keyring格式，重验身份 | 原生读取已知gh Windows keyring格式，按明确账号槽读取并重验身份；不只读会随外部切换的active槽 |
| 项目/仓库发现 | membership=true | 自己拥有、协作者、通过组织成员关系可访问的仓库；GET /user/repos affiliation=owner,collaborator,organization_member |
| 关键词检索 | 当前成员范围内按名称/命名空间搜索 | 当前参与仓库集合内名称/owner/repo检索；完整枚举分页及本地缓存/增量策略由adapter实现，不改成全站公开Search |
| 当前范围可见性 | 当前凭据权限限制 | 当前token的授权仓库、组织策略/SSO等限制；没有列到不能说仓库不存在 |
| Issue列表/详情 | 原生Issue | 原生Issue；Issues API混入的pull_request对象必须排除，避免PR进入Issue图和计数 |
| 正文/评论 | description、notes、username | body、comments、login；label对象归一化为完整标签属性，保留来源及时间 |
| 归属层级 | Wayfinder Part of与平台可用层级 | 原生parent/sub-issues保留原义；不能把任意GitHub父Issue强称为Wayfinder Map |
| 阻塞关系 | 原生links及正文Blocked by | 原生blocked_by/blocking及正文约定，保留方向、来源、跨仓库身份 |
| 普通引用 | relates与显式来源 | 文本提及/跨引用不自动变成阻塞或归属；平台没有对应能力时明确说明 |
| 复制与原文 | 原始正文/关系摘要，跳GitLab | 同样的只读交接流程，跳GitHub；不加入PR review、Discussions或代码托管管理 |
| 更新 | 保留既定检查与状态保留语义 | 增量读取、合并请求、按配额/Retry-After调度；延后检查或不完整关系必须可见 |

## 必须保留的身份边界

- 一后端仍固定一平台、一实例、一身份与一数据目录。GitLab与GitHub分别启动后端/窗口；本期不把平台切换做成同一后端偷偷更换凭据。
- 所有对象具备platform + instance + account + repositoryId + issueNumber上下文；不能用数字iid、项目名或owner/repo单独跨平台寻址。
- GitHub数值repositoryId可做稳定身份，owner/name作为当前路径与REST寻址信息；转移/改名须保持明确重定位和缓存身份一致。
- 旧GitLab配置、项目缓存与深链保持原平台语义，不重解释为GitHub；无法定位/失去参与关系时提示，不猜同号对象。
- gh/glab名称是已写入Windows凭据的来源格式，不意味着运行必须安装对应CLI。非keyring凭据、无凭据和过期时的恢复支持矩阵另需明确，不通过读取无关凭据“碰运气”。

## 关系语义与可观察缺口

- 普通GitHub仓库即使没有wayfinder标签或正文约定，也应能看Issue、评论和平台可用的原生层级/阻塞关系。
- 原生父子关系、Wayfinder归属和普通引用是独立来源；同一边去重但保留来源。冲突不能静默以一方覆盖另一方，要标记冲突/不确定供用户核对。
- 404可能代表不存在、不可见、能力不支持等；不可直接当“没有关系”。认证失败、访问拒绝、限流、端点不支持分开表达。
- GitHub parent/sub-issues不是拉取一次上百个结果就代表完整；所有关系分页与跨仓库身份仍需闭合。
- 首次建立基线不显示全部旧Issue为新变化；窗口回访后才显示相对基线变化。

## 同步与配额

现有GitLab巡检默认25条detail+links、30秒一次。静态估算在每轮至少51个请求时达到每小时6120次，尚未计初始列表/详情/评论；不能直接照搬给普通GitHub认证额度。这个估算是设计风险，不是真实负载测量。

建议将可见窗口检查触发、Issue增量和关系巡检分开，按实际响应配额共享预算、优先当前视图、合并同仓库请求；收到限流后遵守服务端时间并显示“更新已延后/上次成功时间”，不反复重试。30秒表示通常检查意图，不据此承诺全部关系每30秒全量一致；具体数字、覆盖时限与测量条件需进入修订契约。

## 新增验收场景候选

1. GitLab与GitHub各一个真实身份/仓库，UI的平台、账号、仓库与后端取数一致；后端/窗口缓存不串。
2. GitHub本人仓库、直接协作仓库、组织成员可访问仓库、非参与公开仓库、token未授权仓库；分页超过一页，同名owner/repo区分。
3. GitHub Issues接口混合Issue与PR，过滤PR后计数/排序/分页仍完整。
4. 原生父子Issue、阻塞方向、跨仓库同号Issue、分页、无权限关系与正文约定冲突。
5. 401/403/404/429、SSO/受限token、配额耗尽、Retry-After与恢复；不能都变成“无结果”。
6. Windows原生gh凭据读取、同host不同账号与外部active账号切换，已绑定后端身份保持或明确拒绝。
7. Markdown/评论/复制/原文跳转在两平台表现一致，同时保留平台来源名。
8. 旧GitLab数据/深链/启动用法的回归；发行包无需gh/glab.exe的独立运行验证与不支持来源诊断。

## 待定

- 用户已回答本期支持github.com即可；GHES明确不在本期。
- 两平台数值性能/同步门槛需重新核实；不能把旧GitLab验收报告直接作为GitHub证据。
- v2-mock.html现有双平台固定示例。顶部“演示后端”只用于审阅两个独立后端的界面，不是运行中后端切换身份的产品功能。此mock不证明GitHub产品实现或性能通过。
