# Fact: Issue完整管理的官方API能力矩阵

- 派遣问题：核对GitHub.com与GitLab公开API，覆盖Issue及关联功能；按Provider能力声明暴露差异，不替用户缩小完整管理目标。
- 完成：2026-11-30T12:26:12Z（香港20:26）。本次联网读取官方文档；未读凭据、调用业务API、运行测试或写回。
- 证据身份：官方滚动文档截至本次检索；GitHub最新REST例子使用2026-03-10，不能拿本仓2022-11-28请求头推定新能力已可用。GitLab文档含后续版本/flag历史，不代表git.51vr.local版本、套餐或配置。

## 查到的

表中“有”只指已找到官方API类别，仍须角色、token、仓库/项目与当前资源共同授权；不是本系统已实现。

| 能力 | GitHub.com | GitLab公开能力/条件 |
| --- | --- | --- |
| Issue创建/读取/修改/关闭重开 | REST issues；列表同时含PR须过滤；创建需Issues write，读取按可见性。[G1] | REST Issues有创建、详情、更新与state_event；私有项目未授权可能404。[L1] |
| **真实删除** | GraphQL deleteIssue；关闭不是删除。个人仓限账号所有者，组织仓受admin/owner及组织政策约束。[G2]、[G3] | REST DELETE issues真实删除；当前文档注明18.10起成员可删自己创建的Issue，删除任意Issue另受Planner/Owner规则限制；实例须重验。[L1] |
| 评论CRUD/讨论 | REST issue comments读增改删，稳定comment_id；另有pin/unpin，GraphQL最小化等管理能力。[G4]、[G2] | REST Notes CRUD；Discussions提供线程/回复CRUD，system note不可随意当普通评论写；作者与管理权限分别核验。[L2]、[L3] |
| 标签/人员/里程碑 | Issue关联字段与标签/assignee/milestone专门API；部分字段无push权限会被忽略，不能仅凭HTTP成功断言生效。[G1]、[G5] | Issue字段赋值，加项目labels/milestones等字典API；群组/项目范围和多assignee能力不完全相同，需按实例声明。[L1]、[L4]、[L5] |
| 父子/排序 | REST parent/sub_issues增删、列表、reprioritize。[G6] | WorkItem GraphQL hierarchyWidget支持parentId/childrenIds；层级允许的类型组合、套餐与实验字段不可照搬GitHub。[L6]、[L7] |
| 阻塞/相关 | REST dependencies支持增删/双向列表；**最新Issues REST另有relates_to读增删**，不是只能正文约定。[G7]、[G1] | REST issue links含relates_to、blocks、is_blocked_by；一般关联可Free，阻塞属Premium/Ultimate；双方资源可见性与成员角色有条件。[L8]、[L9] |
| 搜索/分页 | REST Search最多每次查询1000结果，可能incomplete_results；普通列表分页与GraphQL cursor另行处理，搜索不能证明全集。[G8] | Issues过滤、Search API；basic/advanced scopes不同，notes搜索依赖高级搜索与套餐；offset/keyset逐端点支持，不能统一承诺一种游标。[L10]、[L11] |
| 附件上传/显示/删除 | **官方gh issue create/edit/comment已支持--attach图片/视频，需push权限**；删除正文链接不等于删附件。任意文件公开上传API/完整附件删除协议本轮证据不足，保留待核验，不判目标外。[G9]、[G10] | Markdown uploads REST有上传、下载和删除；列表/按ID下载及删除需Maintainer/Owner，secret+filename下载权限不同；17.2/17.4有版本条件。[L12] |
| 表情反应 | REST reactions针对Issue/评论读增删。[G11] | award_emoji针对Issue及notes读增删；不等同普通评论。[L13] |
| 类型/字段/工作流状态 | 当前REST issue_field_values与GraphQL issue type/field/status；**setIssueStatus仍标public preview、逐步开放**。Issue开闭、规划status及Projects字段不能压成同一state。[G12]、[G2] | WorkItem widgets含自定义字段、状态/迭代等；自定义字段Premium/Ultimate，18.0 GA；具体widget仍有实验/版本差异。[L6]、[L14] |
| 订阅/通知 | Notifications REST读写thread subscription；文档明确该族不支持App或fine-grained token。GraphQL可读viewerSubscription，写入路径需另按token核验。[G13]、[G2] | Issue subscribe/unsubscribe REST存在；与本软件本地“关注/后台维护”应分别表达。[L1] |
| 锁定/置顶/历史/交叉引用 | REST lock/unlock、timeline/events，GraphQL pin/minimize/transfer及关联分支等；逐操作权限不同。[G1]、[G2]、[G14] | Issue discussion_locked、移动/克隆/重排、时间跟踪及资源事件等有API；系统事件、关联MR须保留类型，不能变成可编辑普通评论。[L1]、[L2] |

## 对Provider声明的含义（由事实推导，非框架选型）

完整目标不能压成单个supportsIssues布尔值。应能逐操作表达：官方API类别、实例/版本/套餐、token类别、资源权限、限制、证据时间，以及“已证支持/明确不支持/权限不足/尚未知”。平台有API而当前账号无权，不等于产品删掉该目标；未知也不应伪造可用按钮。

删除Issue、关闭Issue、删除本地副本、取消关注、删除正文附件链接、删除附件本体须保留不同语义。native父子/阻塞/相关与正文约定也分别保留来源。统一领域接口可提供共同结果与失败状态，同时保存Provider特有字段与限制，不把“全量”缩成最低公共字段。

## 未知项

- git.51vr.local当前版本/补丁、license、feature flags、work item类型层级、实际权限与端点schema：本轮未连内网，必须技术取证；官方最新能力不直接落到实例。
- gh/glab具体版本如何调用上述REST/GraphQL、分页/二进制附件、token兼容与取消成本：未运行CLI，不能据平台有API推定CLI全可达。
- GitHub任意格式附件上传/删除、GitLab新Work Items REST全套写入：本轮没有充分正文证据；已核实GraphQL hierarchy/widget类别，不宣布REST不存在。
- 逐操作的运行结果、并发冲突、幂等、读后确认及实例限流仍未验；文档存在不代表实现验收。新预览能力须可标记与降级，不承诺永久稳定。

## 没查的

未审计整个平台管理、代码仓库/CI/成员或计费后台；这些不是Issue相关能力的自动扩展。未替用户做阶段删减或安排实现，未修改context/rounds/manifest/产品/tracker。

[G1]: https://docs.github.com/en/rest/issues/issues?apiVersion=latest
[G2]: https://docs.github.com/en/graphql/reference/issues
[G3]: https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/deleting-an-issue
[G4]: https://docs.github.com/en/rest/issues/comments
[G5]: https://docs.github.com/en/rest/issues/labels
[G6]: https://docs.github.com/en/rest/issues/sub-issues
[G7]: https://docs.github.com/en/rest/issues/issue-dependencies
[G8]: https://docs.github.com/en/rest/search/search
[G9]: https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli
[G10]: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-anonymized-urls
[G11]: https://docs.github.com/en/rest/reactions/reactions
[G12]: https://docs.github.com/en/rest/issues/issue-field-values
[G13]: https://docs.github.com/en/rest/activity/notifications
[G14]: https://docs.github.com/en/rest/issues
[L1]: https://docs.gitlab.com/api/issues/
[L2]: https://docs.gitlab.com/api/notes/
[L3]: https://docs.gitlab.com/api/discussions/
[L4]: https://docs.gitlab.com/api/labels/
[L5]: https://docs.gitlab.com/api/milestones/
[L6]: https://docs.gitlab.com/api/graphql/reference/mutations/#workitemupdate
[L7]: https://docs.gitlab.com/api/graphql/reference/input_objects/#workitemwidgethierarchyupdateinput
[L8]: https://docs.gitlab.com/api/issue_links/
[L9]: https://docs.gitlab.com/user/work_items/linked_items/
[L10]: https://docs.gitlab.com/api/search/
[L11]: https://docs.gitlab.com/api/rest/#pagination
[L12]: https://docs.gitlab.com/api/project_markdown_uploads/
[L13]: https://docs.gitlab.com/api/emoji_reactions/
[L14]: https://docs.gitlab.com/user/work_items/custom_fields/
