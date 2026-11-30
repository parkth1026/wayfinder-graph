# Fact: 公网政策与完整Issue增删改查

- 派遣问题：宿主核对用户要求的GitHub/GitLab.com调用限制、公司多人使用时的作用域、Self-Managed默认与完整Issue删除能力。
- 完成：2026-11-30（Asia/Hong_Kong）；方法为读取官方公开文档。未读取token、调用用户已认证业务API、查询内网管理员配置或执行任何写回。

## 查到的

| 事实 | 一手证据 |
| --- | --- |
| GitHub普通已认证用户REST常见primary为5000次/小时，按认证用户共享，不是公司所有人的5000次合成一桶。同一用户的PAT、OAuth和user access token等可能共享；GraphQL和Search另有资源桶。具体账户实际值以业务响应头修正。 | [GitHub REST限流](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)的primary、headers章节 |
| primary未耗尽也可能遇secondary；含并发、端点点数、CPU和内容创建等条件，部分规则不公开且可调整。没有查询secondary余额的接口。一个本机客户端不能控制公司其他客户端流量，故不能证明绝不触发。 | 同上secondary章节；未作额度实验 |
| 官方推荐串行请求、在大量写请求之间至少留1秒；有Webhook条件时优先事件，否则高效计划轮询，遵守x-poll-interval；正确授权且实际返回304的条件GET免primary，不能推导免secondary。限流遵守Retry-After/reset，必要时至少一分钟并指数退避。 | [GitHub最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) |
| GitLab.com当前文档明确：Free套餐与未认证流量的新限制已生效；Premium/Ultimate新套餐限制和顶层组限制仍是提议、未生效，文档称新付费限制计划2027年1月并受上线条件影响。不可把表里所有新数字当成当前已实施。 | [GitLab.com rate limits](https://docs.gitlab.com/user/gitlab_com/rate_limits/)的Rate limits by plan与Advanced Capacity章节 |
| 已生效Free按用户持续5000次/小时、API突发100次/分钟；现存通用表还列已认证API按用户2000次/分钟、全部流量按IP2000次/分钟、创建Issue 200次/分钟、创建note 60次/分钟、搜索100次/分钟等。多条限制同时适用取更严格者，不能以2000/min当可持续安全速率。 | 同页Sustained、Burst、Current rate limits。按功能还须查对应端点/版本规则 |
| GitLab.com文档说明某些Projects/Groups/Users限流无信息头，响应头也不体现所有限制；可能上一响应有remaining，下一次仍429。需遵守Retry-After、监测余额和退避，不得缺头即视无限。 | 同页When you exceed a limit |
| Self-Managed的通用认证API按用户限流默认关闭，但管理员可启用（示例默认7200/3600秒）；专门端点与代理/基础设施限制还需分别核验。该默认不是git.51vr.local当前配置证明，也不是整站无上限。 | [GitLab User and IP rate limits](https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/) |
| Issue“删除”是独立能力，不可用关闭冒充。GitHub官方Issues GraphQL有deleteIssue mutation；GitLab Issues API有DELETE /projects/:id/issues/:issue_iid。存在端点不证明所选账号有权限，GitLab版本/角色会影响权限。 | [GitHub Issues GraphQL deleteIssue](https://docs.github.com/en/graphql/reference/issues#deleteissue)、[GitLab删除Issue](https://docs.gitlab.com/api/issues/#delete-an-issue) |

## 对新建议的约束

- 按provider/host/已验证配额主体/功能资源桶，再叠加已知IP或主机保护选择政策；gh/glab是访问工具，不决定预算。
- 在已知余额中为用户正在做的读取/写入、其他工具和成本不确定性留余量；后台随可用余额、重置时间和服务端指令调整节奏。具体余量和周期由技术测量推荐，不伪称有一个官方通用安全百分比。
- 本轮用户要求“全量CRUD”，因此原候选对删除等操作的人为排除不再沿用；形成完整平台能力矩阵，逐项标支持、权限不足、版本不支持或无API。不能通过静默删减功能来满足限流目标。
- 同公司多人使用并不等于共享一个GitHub用户primary额度；不能反过来忽视出口IP、代理和secondary风险。协调器只能约束本软件已管理的请求。
- 这些是由官方规则推出的本项目建议，不是三仓已实现的全套能力，也不代表运行达标。

## 未知项

- 用户报告gh当前连github.com、glab连内网；本轮没有读取认证配置或响应头核验实际额度。
- git.51vr.local当前管理员限额、版本、代理配置和负载未知。本次没有访问它，也没有通过压测找阈值。
- 公司出口是否统一、其他工具流量、GitLab.com账户套餐和端点权限未知；不要求用户估计技术参数。
- 固定CLI版本隐藏请求、重试和成本边界仍须后续技术取证。

## 没查的

- 未运行gh/glab业务请求、删除Issue或改平台配置；未测试限流或性能。
- 未声称所有GitHub/GitLab UI功能均有公开API；完整功能矩阵尚待按实际版本/授权盘点。
