# 核查记录

日期：2026-11-30。研究作者分工：gitify_research、jasper_research、issue_clients_research、alternatives_research；综述与 API 约束由主 agent 编写。独立核查者：research_verify，未参与上述报告撰写。

## 独立核查范围与结果

对分报告和最终综述进行第一手来源抽查，未发现剩余实质事实错误。通过范围为固定提交源码和官方文档的静态证据：

- Gitify：多个同 host 账号、正常点击外跳浏览器、renderer 拥有轮询和内存缓存、MIT 声明。
- Jasper：SQLite 确实缓存正文，GraphQL 确实获取部分评论 bodyHTML；正文阅读走 BrowserView；切换账号会停止旧轮询并更换活动 DB。核查避免了“只存元数据”“完全不支持应用内阅读”的过度概括。
- DevHub：卡片/短评论预览、外跳路径、非 macOS 关窗退出。
- Ship：本地 Issue/评论/事件数据及时间线、账号切换行为；官方服务端路径和遗留 GHSyncConnection 直连分支均保留，未声称直连可运行。
- Orbit：详情必经 personal_repo，仅当前用户个人自有仓库；单 Option<Session>，换账号替换旧凭据；综述已明确两项限制。
- JitHub：SQLite 按 cache_key 与 user_id 查询，稳定账号分区；评论保护上限 5000，满额 ApiLimited。未将此当成多账号同时运行或性能验收。
- issue-viewer：评论最多 100×5 页并标 truncated；缓存主键缺少 account/host。
- Gitdeck：所查 IssueList 为外链路径。
- GitHub API：认证条件 GET 返回 304 仅免 primary quota；GitHub Desktop 账号缓存取自固定 development 提交的文档，不代表正式发行版运行验收。

这些是抽查通过，不是穷尽所有代码/链接或安全审计。主要作者核对了仓库元数据、默认分支 SHA 与部分 Release；独立核查者重查动态 API 时遇到匿名共享出口限额 403，因此**动态仓库状态和最新 Release 不列为独立复验通过**。未读取凭据或绕过限额。

## 结构检查

主 agent 检查新报告与研究索引的相对文件链接存在性，以及 GitHub blob 源码引用是否绑定 40 位 SHA；没有缺失文件或浮动 blob 引用。该检查不证明网络链接可达、行号正确或事实真实；关键行号和事实由上述人工/agent 静态核查覆盖。

## 未运行

未安装/启动任何候选，未运行上游构建或测试，未进行真实登录、双账号并发、完整评论/关系兼容验收、离线恢复、长期常驻、CPU/内存/API 消耗或性能测量。项目源码、fixtures、运行数据均未修改。

## 后续对抗审查

本记录核查初轮的静态事实，不证明参考顺序或实施路线对用户最优。后续支持方、反方、替代路线与独立裁决收窄了设计建议，并修正 Jasper 分报告提前排除内嵌网页的判断；详见[对抗审查](adversarial-review.md)。原固定提交保留初轮材料，后续修正可由 Git 追溯。
