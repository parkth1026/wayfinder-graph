# Context Snapshot: 2026-09-08-graph-ux-refinement

- 创建：2026-09-08T15:38:20Z
- 当前阶段：3-contract / done；用户已明确验收V3，Q-C1/C2/C3均选A，并追加GitHub缓存/增量/API消耗控制硬约束。三份契约各4AC，结构校验有效，全部12个自动化冒烟红、0不可执行；主入口finalize退出0，家族检查见3-contract/family-check.json。Ready代表契约可交接，产品实现与正式产品验收未开始。下文调查快照按历史时间保留。
- 分片来源：facts/launch-auth.md、facts/style-contract.md；宿主补充 audit.md。
- 工作区：G:/GIT/AI_WorkFlow/aes-agent-manual；HEAD 2ed041b160b578c4786205fe2106ba1e8a9b6d74。
- 基线：products/ 与原 productization issue 目录在本轮开始前已未跟踪；HEAD 不能代表这些产品文件。本轮只写新访谈目录和隔离检查产物，未修改产品、原契约、凭据、GitLab 数据，未提交。
- 上游：../2026-09-08-graph-productization/manifest.json 与三阶段资料。本次建立修订 issue 保留原决策历史；原 Ready 不代表本轮 UX 要求已满足。

## 任务陈述

[$parking-skills:workflow-interview](G:\GIT\AI_WorkFlow\parking-agents-manual\skills\workflow\workflow-interview\SKILL.md)  G:\GIT\AI\_WorkFlow\aes-agent-manual\products\graph
这个刚做的 新产品  我看了。但是有不少用户体验上的问题  下面我会指出来  你看怎么消化比较好 如果 你没理解 可以 向我提问。&#x20;
有关  graph cmd &#x20;
1\.  双击启动 Graph.cmd 后  他说使用的是 ：绑定一个 GitLab 实例  。这里有一个疑问，就是它依赖的是 GitLab 还是 Windows 里面的 Credential？
2.还有，我需要填写这个地址，但现在的用户体验不是很好。能否把我这里面已经有的地址列出来？这样对我来说会更有利。如果只有一条，就点回车直接选中，想要那种感觉
有关 web界面
1.这个界面我看你都是用 mjs 写的，为什么没用 TS？有什么特殊理由吗？
2.还有整个页面好像完全抛弃了我原来的 prototype，完全是按照 contract 里面的原型 mock 做的。
我的期望应该是：mock 是用来确定界面的逻辑和分布，但是整体的界面样式应该还是参考之前的 prototype (G:\GIT\AI\_WorkFlow\aes-agent-manual\docs\uiux\design\graph-prototype)
3.包括项目选择，为什么让我直接填项目路径？ 你不能帮我list出来说我直接用关键词搜索吗？这种小用户体验非常不产品化， 你可能需要帮我都炸出来 如何算 完整产品化。
&#x20;&#x20;

## 用户提出的方案

- Graph.cmd 自动列出已有实例地址；仅一个候选时回车选中。
- 澄清 GitLab、glab、Windows Credential 的依赖关系。
- 查清为什么 web 采用 mjs 而不是 TS。
- 原 prototype 决定整体视觉风格，mock 决定逻辑及分布。
- 项目通过列表和关键词搜索选择。
- 主动排查整条产品流程中的同类 UX 缺口，明确完整产品化标准。

## 意图假设

用户要让已有独立 Graph 达到可日常使用、无需记忆内部地址与配置的产品体验，并避免确认 mock 后丢失原设计语言。不能将此次任务缩成改提示文案或增加两个输入框；也不能因“产品化”自动扩展到团队部署、写 GitLab、集成 Agent 或账户平台重建。

## 已查事实

| 事实 | 出处 | 分类 |
| --- | --- | --- |
| Graph → glab 获取凭据 → 后端 GitLab REST；Graph 不直接调用 Windows Credential API。本机 git.51vr.local 本次状态显示 keyring 来源。 | facts/launch-auth.md 第1、2项；adapters.mjs:42-59 | Fact |
| 本机有 gitlab.com/https 与 git.51vr.local/http 两个配置项，仅后者本轮验证登录；候选存在不等于可用身份。 | facts/launch-auth.md 第4项 | Fact |
| Graph.cmd 没有已有实例选择。 | products/graph/release/build.mjs:32-48 | Fact |
| 产品仅列本地常用项目；真实 GitLab 项目关键词 API 已只读返回5条，尚无产品集成。 | facts/launch-auth.md 第6-8项 | Fact |
| 输入 team/alpha 被拒绝，错误文案却建议 team/project。 | audit.md 步骤3；server/lib/api.mjs:292-298 | Fact，真实浏览器复现 |
| 新 web 采用无构建 ES modules，README 以 mock 同为 vanilla 与复制发行解释选择；没有找到用户明确选择 JS 替代 TS 的记录。 | facts/style-contract.md；products/graph/README.md:54-57 | Fact |
| 原契约的视觉权威是 v5 mock，旧 prototype 被定位为来源/兼容载体；项目地址方案是此前推荐并被选定。 | 原contract.md:4,36,49,72,99；原rounds.jsonl:11,14 | Fact，本轮要求修订 |
| 原 React/TS prototype 使用主仓 token、Base UI 与 Lucide；新 CSS 明确继承 v5 mock，自建 token，节点类型色映射改变。 | facts/style-contract.md | Fact，源码证据，尚无同状态截图对比 |
| 项目按钮只显示 name，未显示 namespace/path；无同名项目运行复现。 | web/app.mjs:894-916 | Fact；同名误选为判断 |
| 项目添加检测仅查项目详情及 issues_enabled，没有在该步骤验证 Issue API。 | server/lib/api.mjs:308-327 | Fact；具体失权流程未复现 |
| 正文与讨论 escape 后仅换行，没有 Markdown 解析。 | web/reader.mjs:256-294 | Fact；真实复杂正文体验未验 |
| 首次添加样例后同步成功18条，立即显示22项变化待查看。 | audit.md 步骤4 | Fact；是否属于不应提示的初始基线需定行为 |

## 推荐需求草案（不是确认版对照物）

当前推荐已根据Q1改为直接读取受支持的Windows凭据。最初glab前置建议及用户推翻记录保留在rounds.jsonl，不再作为当前方案。

1. 首启发现受支持的Windows GitLab凭据候选，结合无密钥连接元数据核对协议/API地址，直接读取并验证身份，显示协议、主机、认证可用性。glab已存凭据已定向验证可用，其他来源需明确支持矩阵，不强制依赖glab.exe。单候选回车确认，多候选键盘选择；无候选或失效给明确下一步。保留手填补充入口。已有后端继续明确绑定身份，不静默换账号。
2. 项目选择以关键词检索为主，最近/常用为快捷入口，完整名称与命名空间消歧。分页、旧查询取消/忽略、加载/无结果/网络失败/权限失败分别表达；选中后验证 Issue 读取并进入明确初次加载状态。搜索范围锁定membership=true，最近/常用/手填入口一致遵守；Issue读取权限独立检查。
3. 原 prototype 作为视觉参考：tokens、字体层级、控件状态、图标、边框/间距与节点视觉语义；本轮交互 mock 负责旅程、信息层级与空间分配。沿用已确认的半屏适配、单一居中阅读器、界面与画布独立缩放，不恢复旧模拟 Agent/debug 行为。后续按相同视口、相同状态对照；冲突逐项呈现。
4. 工程建议：产品前端采用 TypeScript 并增加实际类型检查；优先复用旧 React 组件模式/视觉资源为独立可发行资源。开发构建在发行前完成，用户解压体验保持不变。不以 mock 使用语言约束产品语言；单纯改后缀不算类型治理。服务端全量迁移是否必要留给类型边界调查，不因 UX 任务顺带重写。
5. 产品化覆盖查找→看图→阅读→复制→回访全旅程；问题候选进入下面清单，后续逐项选定范围和验收，而不是把未测风险当已失败。

## 产品化检查候选清单

| 用户流程 | 要锁定的行为 | 当前证据状态 |
| --- | --- | --- |
| 解压、启动、再次双击 | 自动发现、回车默认、可取消、健康进程复用、冲突诊断、停止自身服务 | 启动源码已查；本轮实体双击 NOT_RUN |
| 首次连接与认证失效 | 当前实例/身份可见；未安装、未登录、过期、失权、网络故障分别给可执行恢复步骤 | 认证链已查；异常 UI NOT_RUN |
| 项目发现 | 列表与关键词、分页、同名命名空间、最近/常用、手填补充 | 产品缺搜索已证实；真实API小样已验证 |
| 项目接入 | 检测和添加动作明确，Issue权限检测、重复项目、空项目、首次加载/取消 | 正常添加运行通过；相对路径失败已复现 |
| 项目切换与多窗口 | 标明当前项目、互不串状态、移除常用后可重新发现、重开恢复 | 源码/原测试可查；本轮未完整验收 |
| Issue 查找 | 关键词、筛选、清空、计数、分页、无结果可恢复、快速输入不显示旧结果 | 原 discovery suite 可复用，未重跑 |
| 图阅读 | 类型/状态语义色、图例、箭头、焦点与上下文、缩放拖动、键盘、长标题 | 样式差异源码已查；交互本轮 NOT_RUN |
| 正文与讨论 | Markdown标题/列表/表格/代码/链接等可读；图片与受保护资源有明确支持边界；正文与复制原文一致 | 纯文本实现已查；复杂格式与资源 NOT_RUN |
| 连续阅读 | 居中阅读器、返回恢复位置、Esc关闭、焦点返回、关系来源可追溯 | 原 reading suite 可复用，未重跑 |
| 复制交接 | 目标明确、预览与剪贴板一致、失败反馈、讨论是否包含可控 | 原 reading suite 可复用，未重跑 |
| 更新与回访 | 初次基线与后续变化分开、同步进度、时间本地化/新鲜度、失败保留可读状态 | 初次显示变化提醒已观察；完整回访 NOT_RUN |
| 视觉与键盘 | 原型视觉继承、半屏密度、100%可读、Tab/Enter/Esc、焦点与标签、缩放重排 | 本轮1280×720入口采样；半屏/辅助技术 NOT_RUN |
| 升级与修复 | 版本和数据兼容、配置可定位、故障诊断不泄露凭据 | 原 release suite 候选，本轮 NOT_RUN |

## 架构与用户影响

- 推荐Windows原生credential adapter，保留一后端一身份与本机只读边界：取消glab.exe运行依赖，新增来源格式兼容与精确读取责任；用户可复用现成凭据。无可用凭据时的配置流程必须明确，不能把直接读取等同于完成首次登录。
- 推荐将视觉参考与交互 mock 分责：架构上避免将演示代码当产品组件契约；用户恢复熟悉视觉且保留已确认的新旅程。代价是维护可审计的视觉基线。若不做，契约通过仍可能掩盖外观偏离。
- 推荐前端 TS 和明确类型检查：维护成本从运行时发现结构错误前移到构建检查，代价是构建链及迁移回归；用户仍收到预构建发行包。若不做，现有独立手写 DOM/数据约定继续依赖运行回归发现错误。语言本身不能保证 UX。
- 推荐项目远端关键词检索：增加分页和异步请求状态，用户免记地址；若不做，首次使用和新项目接入持续依赖外部查路径。

## 验证基建候选池

- `products/graph/acceptance/run.mjs` 八套：access/windows/discovery/graph/reading/sync/performance/release；包含确定性 GitLab 兼容数据源与真实 Playwright 浏览器。代价：新需求需补用例与固定数据；通过不能替代真实凭据与用户环境验收。
- `products/graph/acceptance/regressions.mjs`：关系身份、links对账、树分页、未知深链、失权缓存。代价：只覆盖特定回归，不代表完整 UX。
- `products/graph/acceptance/launcher-check.mjs`：启动器入口。代价：需补实例发现矩阵与键盘序列、认证状态和现有配置兼容。
- `products/graph/acceptance/real-checks/run-real.mjs`：真实 GitLab 只读验证。代价：受网络、身份、数据影响；不得修改真实项目制造样例。
- 原契约 verify.mjs 为旧锁定口径。新要求另出修订验收，不改旧尺子来制造通过。
- 现有受控数据包含20项目、10000 Issue、500节点；需补同名命名空间、远端搜索分页、Markdown和实例候选。不能把测试“discovery”名称误读为已有远端项目发现覆盖。
- 原 prototype package 有 TS 类型检查+Vite构建；新产品暂无类型检查。采用TS后需增加该门禁。
- 本轮 Browser 真实操作当前产品入口，后端来自现有 harness 和隔离 fixture；见 audit.md。代价：该载体不验证真实 glab、实体 Windows 启动器或真实半屏。后续需同状态视觉比对与人工触控板/Windows独立发行验收。
- CI：产品独立目录且未跟踪，未建立其已纳入主仓CI的证据。覆盖率：package 未提供 coverage 脚本，本轮未查到独立阈值。新增门禁不能假定主仓自动包含 products/graph。

## 四分类

- **Fact**：认证来源链、实际 keyring 状态、已有实例、缺项目发现、旧 mock 视觉依据、mjs 理由、运行复现与现有测试入口。
- **User decision**：Q1已改为Windows凭据直接读取优先并已证实可行；来源支持矩阵/无凭据处置需由具体对照物确认；Q2已选仅成员项目。原 prototype 管整体样式、mock管逻辑分布、实例候选和项目检索已由本轮原话提出。
- **Agent-owned**：模块组织、请求防抖与过期响应处理、类型推导、可逆的实现组织、隔离测试数据和证据生成；不擅自改变公共状态/数据兼容。
- **Blocked**：本轮需求问题已收口，Windows Credential可行性调查已完成；当前没有环境阻塞。实现与正式契约尚未进入，并非产品已经验收。

## 未知项

- 后续原型需暴露没有受支持凭据/失效的恢复路径；项目范围已选仅成员，不重新询问。Windows Credential直接读取已证实可行，不重问glab/gh。
- 下一阶段通过具体对照物确认：视觉继承细目、是否将旧debug中的主题能力正式纳入产品、复杂Markdown/图片/受保护资源边界。
- 可能推翻推荐的三个关键问题：用户是否不能安装/使用glab？搜索是否必须排除非成员可见项目？用户是否要求继承旧prototype的具体功能而不仅整体样式？第三项先按本轮明确的“整体样式”理解，若对照物出现功能冲突再问，避免重复提问。
- 跨wire contracts仓库规则与原独立产品不依赖apps/packages约束在选技术方案时需明确适用边界，禁止自行扩展主仓能力或以本轮建议作为偏离规则的授权。

## 五维自评与下一步

- 意图：已定；结果：已定；边界：已定；约束：已定；现状：已定（需求调查，不是完整产品验收）。
- 需求收口审计：Windows凭据读取优先、成员项目检索、旧prototype整体视觉已明确；维持Windows本机独立只读产品、单一居中阅读器及既有旅程。进入2-prototype，以草稿明确支持矩阵和错误恢复具体行为；新材料歧义再回访，不替用户确认原型或启动实现。

## Q1 用户追加（原话）

> 直接读取 windows credentials 里的验证可行吗？  不行就再问  glab 与gh

处理：优先核查原生Windows读取现有GitLab凭据的来源协议与生命周期。用户没有选择原Q1的A或B，记录custom与overturned_recommendation=true；不得先锁glab为必需安装项，也不因提到gh自动扩展到GitHub产品支持。

## Q1 可行性调查结果

- 原生Windows API按精确TargetName读取当前登录用户的GenericCredential可行；glab已存凭据的命名需按受支持版本适配。来源与兼容边界见facts/launch-auth.md追加部分。
- 本机定向实测：没有调用glab、没有枚举无关凭据，直接读取本实例现有凭据并GET /user返回200，项目关键词查询返回200与1条结果。凭据仅在探测进程内存使用，没有输出或保存token。这个结果支持去掉glab.exe运行时依赖；不证明任意来源的Windows凭据都能用、不证明用户首次创建凭据/刷新已实现。
- 推荐：credential adapter负责受支持来源的元数据发现、精确读取、GitLab身份/权限校验、错误归类；实例选择保留来源和状态、唯一可用项回车确认。API权限、实例协议/地址、令牌过期/刷新与来源格式不能靠“读到密码”替代。
- 架构代价：原生Windows边界与凭据生产者命名兼容成为产品责任；用户收益：已有受支持凭据时无需glab程序运行、无需重新输入已有地址。若维持旧方案，外部CLI仍是运行前置，直接凭据读取目标不能满足。
- 此前Q1仅谈凭据来源；用户2026-09-09已明确新增GitHub，因此该平台正式进入本期范围。
- Q2现已选择成员项目。下一步用对照物明确无凭据/失效/非支持来源时可观察处理路径；不重新询问直接读取可行性。

## 验证基建补充

- 已检查pnpm-workspace.yaml和package.json/.github/workflows：workspace成员不包含products/*，搜索未找到products/graph专用CI入口。独立验收不能假定被主仓CI覆盖。
- 本轮context必需章节、原话占位替换、rounds JSON和4张截图摘要检查通过；这只是访谈产物结构检查，不是产品验收PASS。

## Q2 用户决定（2026-09-09）

> 那就只显示有 membership 的项目吧，不然的话，我没办法看issue和更新issue

锁定：项目发现与关键词搜索只显示当前账号为成员的项目，常用/最近/手填入口遵守同一范围；并独立检测Issue读取能力。成员身份并不保证写入权限。按既有只读合同，用户的更新Issue暂理解为跳到GitLab操作，未把它当作新增Graph写入功能授权；原型明确保留GitLab原文入口，用户若要求站内编辑再回访。

不做：团队远程部署、Graph内编辑Issue、自建账号系统或无边界读取Windows凭据。Agent可自主决定可逆内部模块、原生helper实现与打包方式、请求竞态处理；凭据来源与无凭据恢复在可见草稿中明确列出，不能静默删能力。

## 第3轮范围修订：支持GitHub（2026-09-09）

> 好  还有这一期  把 github 也支持了吧。

本期纳入GitHub，明确推翻v1的GitLab-only边界；好承接同源设计体系方向，不擅自视为v1全部原型已确认。单一后端继续固定平台/实例/身份，Graph仍只读。成员筛选在GitHub对应拥有/协作/组织成员可访问仓库，不扩大为全网项目搜索。

新事实文件：facts/github-auth.md、facts/github-platform.md（已完成）；修订对照物：2-prototype/drafts/v2-platform-scope.md。GitHub.com与GHES范围问题已发送；当前不推进contract。先前的五维收口记录是GitLab-only版本历史，本轮现状与范围需随新增证据更新。

## GitHub新增事实与当前自评

- 本机github.com仅一个已配置账号，Windows原生精确读取对应gh账号凭据成功；HTTPS /user=200且身份一致，/user/repos参与仓库最小请求=200、返回1条。凭据未输出或落盘；仅证明本机直读可行性，不证明Issue/关系/多账号/发行包全通过。详见facts/github-auth.md。
- GitHub官方GET /user/repos affiliation=owner,collaborator,organization_member对应参与仓库；列表受当前token权限限制。普通Issue读取须排除pull_request；原生父子/阻塞关系需保留来源、多层与分页；404/403/429不得沿用GitLab简单语义。详见facts/github-platform.md。
- 当前GitLab同步实现按30秒25条detail+links巡检的静态估算至少6120请求/小时；GitHub需预算感知调度，具体数字与最坏新鲜度在契约阶段提问确认，不能将估算作为实际性能结果。
- 两种关系来源建议并存、保留来源及冲突，不自动把GitHub父Issue命名为Map；这项行为将在下一版对照物直接供用户质疑。
- 五维：意图已定、结果已定、边界部分（Q3已选仅github.com）、约束已定、现状已定。GitHub加入已获明确授权，不再询问是否需要支持；当前不启动产品实现。

## Q3决定与第3轮收口

用户回答：本期支持 github.com 即可（推荐）。

本期平台锁定GitLab既有实例 + GitHub.com，不包含GHES、GitHub Discussions、PR管理、代码托管管理或原平台写入操作。一后端一平台一实例一身份继续有效。github.com直读Windows凭据与API身份/参与仓库探测已通过；具体Issue/原生层级/阻塞/分页/配额为待实现验收范围。原生层级与Wayfinder归属保留独立来源、冲突显式呈现的方案进入v2供质疑，不擅自改变用户规则。

五维：意图/结果/边界/约束/现状均已定（需求调查结论）。进入2-prototype制作双平台v2，v1不再用于最终确认；仍不实施产品代码，不锁契约。

## 第5轮：完整产品化覆盖与成熟实践审计

用户要求认真使用subagent复核完整方案是否进入prototype，并参考成熟issue map实践。三路独立调查已完成，主agent实操复现搜索/图状态不一致与GitHub交接写GitLab。报告：productization-gap-report.md；分片：facts/prototype-coverage-audit.md、facts/productization-critique.md、facts/browser-gap-audit.md。外部对照含Jira Plans依赖图、Linear、GitHub/GitLab关系语义及WAI-ARIA，来源与适用边界在报告中。

当前v2暂停作为完整对照物确认候选，P2旧提问不等于有效签收。已有GitLab+GitHub.com/成员范围/只读/同源视觉决定继续有效。下一版优先补统一场景身份与状态、真实局部图导航、完整读取与复制、部分数据/错误恢复、窗口观察基线与连接管理；不再用静态图与文字覆盖冒充已体现。没有修改当前v2或产品代码，原型不足与产品未测风险分别记录。
