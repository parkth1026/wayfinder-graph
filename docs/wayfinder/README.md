# Wayfinder 规划与归档入口

归档日期：2026-11-28（Asia/Shanghai）。归档分支：`dev-home`。本页用于继续讨论产品与代码方向；产品实现尚未启动。

## 从这里继续

1. 阅读[已确认产品原则](../product/relationship-reading-principles.md)与[术语表](../../GLOSSARY.md)。
2. 打开 [Billboard → Graph → 返回交互原型](../research/prototypes/2026-11-28-billboard-graph/index.html)，运行与检查边界见[原型说明](../research/prototypes/2026-11-28-billboard-graph/README.md)。
3. 对照[首阶段设计草案](../product/2026-11-28-phase1-design-draft.md)，反馈筛选、展开、进入、阅读和返回是否顺手。
4. 在[产品与代码设计地图](https://github.com/parkth1026/wayfinder-graph/issues/1)继续收敛决策。CLI 独立保留在[CLI 能力强化地图](https://github.com/parkth1026/wayfinder-graph/issues/8)。

## 已确认的方向

- 产品关系视图统一叫 **Graph**；Wayfinder 规划方法与上游标签仍沿用原有命名。
- Billboard 是默认层级浏览入口，优先列出所有根事项，子层级按需展开。
- 筛选覆盖所有层级，保留命中子项的祖先路径，导航上下文与命中分别表达。
- 选定目标后进入 Graph，保留用户认可的现有关系图表达；默认目标范围全貌加直接外部关系，更远依赖按需展开。
- GitHub 使用原生父子与依赖；GitLab 适配通常无付费会员的场景，复用 relation 与正文 `Part of` / `Blocked by` 约定，包含 `git.51vr.local`。
- 第一张规划聚焦关系理解工具的产品与代码方向；CLI 与固定业务规则属于第二张规划。
- 当前原型和研究属于讨论材料；未修改产品源码，未将 GitLab 模拟来源当作实例兼容验收。

权威决议入口：[Graph 与 Billboard 产品原则](https://github.com/parkth1026/wayfinder-graph/issues/10)、[平台来源及 Graph 范围确认](https://github.com/parkth1026/wayfinder-graph/issues/4#issuecomment-7241140874)、[所有层级筛选与祖先路径确认](https://github.com/parkth1026/wayfinder-graph/issues/11#issuecomment-7241552153)。详细原则不在多处独立修改，以产品原则文档及对应 Issue 决议为准。

## 本次归档包括什么

| 材料 | 位置与证据身份 |
|---|---|
| 完整研究与来源 | [研究索引](../research/README.md)，包含仓库分析、Jira/Beads、参考 Top 3、完整旅程差距、真实阅读任务及代码位置。 |
| 用户 HTML 原件 | [原件与来源说明](../research/sources/2026-11-28-wayfinder-skills-ecosystem/README.md)，保留原始字节与 SHA-256；原下载文件不动。 |
| 当前交互原型 | [Billboard → Graph → 返回](../research/prototypes/2026-11-28-billboard-graph/README.md)，含单文件版、构建源、源码快照/哈希、截图与人工检查记录。 |
| 历史对照原型 | [原有图与 B/C 对照](../research/prototypes/2026-11-28-relationship-reading/README.md)，保留用户后续反馈；B/C 未被采纳为 Graph 替代方案。 |
| 产品原则与草案 | [产品原则](../product/relationship-reading-principles.md)、[设计草案](../product/2026-11-28-phase1-design-draft.md)、[术语](../../GLOSSARY.md)。 |
| 两张规划地图及决策票快照 | [issues.json](./snapshots/2026-11-28/issues.json)，包含 12 张 Issue、11 条评论，以及原生父子/阻塞关系、状态、认领信息和来源链接。 |
| Wayfinder 技能快照 | [wayfinder-skill.md](./snapshots/2026-11-28/wayfinder-skill.md)；原技能已在技能仓提交，来源与字节校验见[manifest](./snapshots/2026-11-28/manifest.json)。 |

归档同时保留历史原型与当前原型，是用户本轮“内容都归档”的要求；它们位于研究目录，不能当作可直接合入产品的实现。原始来源、源快照和 tracker 快照通过局部 `.gitattributes` 保留字节，避免换行转换破坏校验。

不可改写的 CRLF 快照允许行末 CR；生成 HTML 内 TypeScript 转译保留的空白不作为手写代码空白问题。例外只作用于对应归档文件，产品源码与普通文档继续使用原有规则。

## 快照与在线资料的关系

GitHub Issues 是动态规划的权威记录，本地 JSON 是只读历史快照；继续决策时刷新在线状态，不能按旧认领状态派工。快照核对了 Issue 总量、评论数量及原生关系的 `totalCount`，避免悄悄截断。

该快照采于本次发布回执之前，所以旧评论中的“本地未推送”描述保留当时状态。归档提交与发布回执另见在线规划地图和 Git 历史；不为更新发布状态而改写原评论。

技能源为 [parking-agents 固定提交](https://github.com/parkth1026/parking-agents/blob/4101b063245398ce64cba8ea09cc861f53a9c20f/skills/matt-skills/engineering/wayfinder/SKILL.md)。技能中的通用规划流程没有更改，只增加本产品的上下文入口。

原型独立捕获记录：

- 历史关系阅读原型：`codex/prototype-6-relationship-reading-20261128`，提交 [`a4977614c26609809aac331f0fe51ae2372f32e8`](https://github.com/parkth1026/wayfinder-graph/commit/a4977614c26609809aac331f0fe51ae2372f32e8)。
- Billboard/Graph 交互原型：`codex/prototype-6-billboard-graph-20261128`，提交 [`44c8392db137fc1dfbd628bacec622d2cf3c4595`](https://github.com/parkth1026/wayfinder-graph/commit/44c8392db137fc1dfbd628bacec622d2cf3c4595)。

独立捕获提交保留当时原型状态；当前归档目录还含后续命名说明与字节保护规则，不应误称与早期捕获提交逐文件一致。

## 未完成与下一次讨论

当前开放票继续开放，不因归档或推送而关闭：

- [Graph 与 Billboard 应怎样协同阅读？](https://github.com/parkth1026/wayfinder-graph/issues/6)：先收集新原型的实际体验反馈，手动/自动展开、导航布局等尚未全部确认。
- [Billboard 的层级筛选、视图保存与 Graph 联动应如何设计？](https://github.com/parkth1026/wayfinder-graph/issues/11)：命名视图、保存范围、未保存修改和完整返回行为。
- [Issue 的归属、依赖、范围与状态应如何一致表达？](https://github.com/parkth1026/wayfinder-graph/issues/4)：来源冲突、未知/不可读、原生工作流与派生状态等细节。
- [用哪些真实地图和阅读任务证明关系网更好读？](https://github.com/parkth1026/wayfinder-graph/issues/3)：补充真实 GitLab 业务样本与规模覆盖。
- [从首次启动到持续读图，应优先补齐哪些使用体验？](https://github.com/parkth1026/wayfinder-graph/issues/12)：连接、首次同步、深链与恢复。
- [既有代码应如何承接选定的关系阅读体验？](https://github.com/parkth1026/wayfinder-graph/issues/9)及[验证与移交路线](https://github.com/parkth1026/wayfinder-graph/issues/7)：待上游体验与语义收敛后确定。

本轮没有真实 GitLab 登录态/API 验收、复杂地图效率实验或全流程无障碍结论。原型浏览器手检、静态源码发现和产品正式验收保持各自证据边界。
