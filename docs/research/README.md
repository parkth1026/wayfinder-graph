# Wayfinder Graph 调研资料

归档日期：2026-11-28（Asia/Shanghai）。[完整归档与下次讨论入口](../wayfinder/README.md)包含当前决议、两张规划地图、本地 Issue/评论/依赖快照、技能来源与原型捕获记录。历史材料中“未推送”等状态保留当时语境；当前资料随 `dev-home` 分支归档。

## 后端与软件架构调研

当前推进流程（2026-11-30用户明确纠正）：**Matt主线**。此前aes-interview只用于收集答案，保留其档案作为输入，不继续推进aes-prototype/aes-goal-contract。当前按Wayfinder收敛技术决策，按需research/prototype；地图清晰后再to-spec、to-tickets及后续实施。后续阶段以GitHub架构Map为准，历史AES manifest不驱动当前流程；现在仍只讨论、不实现。

- [后端需求访谈：当前用户确认入口](../../.aes-workflow/grilling/2026-11-30-backend-architecture/dossier.html)（[快照](../../.aes-workflow/grilling/2026-11-30-backend-architecture/1-interview/context.md)、[原始问答](../../.aes-workflow/grilling/2026-11-30-backend-architecture/1-interview/rounds.jsonl)）：2026-11-30；四轮aes-interview收敛全量Issue管理、后台/通知、离线写回与缓存生命周期，并补平台能力和CLI合同事实。v3中的未决建议以本次用户回答更新；技术方案/验收尚未冻结，未实施。

- [最新完整后端方案 v3：图解报告](./2026-11-30-backend-proposal-v3/report.html)（[十八章文字](./2026-11-30-backend-proposal-v3/proposal.md)、[对抗审查及修订](./2026-11-30-backend-proposal-v3/review-summary.md)）：2026-11-30；整合三仓机制，补应用契约、授权分区、可恢复提交、CLI边界与未知写入；独立复审后作为讨论基线，未实施或运行验收。

- [gh-dash / Kaneo / wayfinder-maps 后端能力取长补短](./2026-11-30-backend-capabilities/README.md)：2026-11-30；用户指定的三个本地固定版本深读，逐条追踪查询、身份、写入、导入、通知和恢复，附三篇单仓报告及本仓对照；研究建议，未运行或采纳整套架构。

- [后端与软件架构完整方案 v2：图解报告](./2026-11-30-sync-policy/report.html)（[十五章文字与来源](./2026-11-30-sync-policy/proposal-v2.md)）：2026-11-30 对抗审查后整合；统一常驻入口、多账号、自有 Issue 管理、缓存与同步、平台政策、一致提交、写入恢复及质量验证；内网主机为 `git.51vr.local`，实际限额尚未核验，未实施产品代码。

- [开源参考与架构路线的对抗审查](./2026-11-30-github-issue-clients/adversarial-review.md)：2026-11-30；支持方、反方、替代方案与独立裁决；修正参考顺序；用户随后确认自有界面 + API/缓存、沿现有 Node 演进，排除内嵌网页，暂不实施。

- [GitHub Issue 完整客户端：多账号、托盘常驻与缓存架构](./2026-11-30-github-issue-clients/README.md)：2026-11-30；七个重点项目的固定提交源码调查、候选筛选及官方 API 约束，服务于完整应用内阅读、多账号统一服务和持续缓存；未安装运行，尚未采纳技术方案。

## 代码与产品对照研究

- [仓库目标、竞品与最佳实践调研](./2026-11-28-wayfinder-graph-research.md)：2026-11-28；包括现有实现、Jira 依赖阅读体验、固定提交的 Beads CLI 源码分析、CLI 草案及优化验证建议。

## 用户提供的原始材料

- [Wayfinder 方法与二次开发生态：HTML 原件](./sources/2026-11-28-wayfinder-skills-ecosystem/Wayfinder_Skills_Ecosystem_Research_ZH.html)。
- [归档说明与 SHA-256](./sources/2026-11-28-wayfinder-skills-ecosystem/README.md)：保留原始来源、证据身份及使用边界；原下载文件未移动或修改。

## 产品与代码设计选读

- [Billboard → Graph → 返回：交互原型](./prototypes/2026-11-28-billboard-graph/README.md)：2026-11-28；可双击离线 HTML，演示根事项、深层筛选祖先路径、关系全貌、依据阅读和往返恢复；GitHub/GitLab 均为模拟来源。
- [首阶段产品与代码方向草案](../product/2026-11-28-phase1-design-draft.md)：2026-11-28；将研究转成具体旅程、候选范围、代码落点与后置项，仍待讨论。
- [阅读任务与真实样本对照草案](./2026-11-28-reading-task-baseline.md)：2026-11-28；当前推进的 Wayfinder 决策，含本仓库真实关系、GitLab 待补样本与验证方法。
- [Graph 与 Billboard：完整使用旅程的体验差距](./2026-11-28-map-first-journey-gaps.md)：2026-11-28；包含后续命名与层级入口决策，早期章节保留研究时的名称；从首次使用到读图、更新恢复和无障碍。
- [已确认产品原则](../product/relationship-reading-principles.md)：Billboard 为层级浏览入口，Graph 为主要关系表达，兼容 GitHub 与 `git.51vr.local` GitLab；其余方案继续讨论。
- [第一张地图：产品设计与代码设计参考 Top 3](./2026-11-28-map1-reference-shortlist.md)：2026-11-28；按当前地图范围重新筛选，包含推荐理由、固定提交源码入口和适配边界，供深入阅读后继续讨论。
- [关系阅读对照原型与分析](./prototypes/2026-11-28-relationship-reading/README.md)：2026-11-28；用相同样例比较现有真实模块、局部聚焦与决策概览，检验参考产品究竟能改善什么，包含启动方式与截图证据。

## 独立的讨论地图

- [Issue 关系理解工具：产品体验](https://github.com/parkth1026/wayfinder-graph/issues/1)：2026-11-30 已收窄为用户旅程、关系的产品语义、交互与体验验证。
- [Wayfinder Graph：后端与软件架构](https://github.com/parkth1026/wayfinder-graph/issues/13)：2026-11-30 独立建立，讨论后端职责、数据与同步、账号、接口、质量与演进。
- [CLI 能力强化：地图查询与固定业务能力](https://github.com/parkth1026/wayfinder-graph/issues/8)：独立规划 Agent 命令与程序化业务；本轮仅整理入口，暂不深入。
- [拆图决议](https://github.com/parkth1026/wayfinder-graph/issues/2)：依据 2026-11-28 用户明确纠正拆分，未借此确认具体功能或技术方案。

归档材料是讨论依据；报告中的建议不自动成为产品决策。开放问题通过地图的原生子事项查询，具体决议保存在对应决策票中。本地路径用于仓库阅读，在线入口为 [dev-home 研究目录](https://github.com/parkth1026/wayfinder-graph/tree/dev-home/docs/research)；本机原型地址仅在本机预览服务运行时有效。
