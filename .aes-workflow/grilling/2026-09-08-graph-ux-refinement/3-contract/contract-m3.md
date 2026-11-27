# Goal Contract: M3 窗口回访与规模稳定性

- Status: Ready（AC-003 / AC-004 已被替换，见下）
- Target: G:/GIT/AI_WorkFlow/aes-agent-manual/products/graph
- Updated: 2026-09-09（2026-09-11 加注替换标记）

> **Superseded-by（部分）**：本契约的 **AC-003**（缓存增量与 API 预算）与 **AC-004**
> （固定规模时延）已被 `.aes-workflow/grilling/2026-09-11-graph-backend-productization`
> **吸收并替换**，门槛以那份为准，不要再照本文的口径验收。
> **AC-001（五窗口独立）与 AC-002（首次基线与变化分离）不受影响，继续独立待做。**
>
> 同时该契约把 `verification-spec.json` 的 `performance.budgets` 从
> `1000 / 500 / 2000` 收紧替换为 `120 / 50 / 180`（毫秒）——**收紧不是降低**，且替换
> 发生在契约阶段，属合规替换。`verify.mjs` 与 `verification-spec.json` 的其余部分、
> 以及本文件其余内容均未改动。

## 原始请求

> 通过验收 请你继续 [$parking-skills:workflow-interview](G:\GIT\AI_WorkFlow\parking-agents-manual\skills\workflow\workflow-interview\SKILL.md) 流程

> 好  还有这一期  把 github 也支持了吧。

> 直接读取 windows credentials 里的验证可行吗？  不行就再问  glab 与gh

> 那就只显示有 membership 的项目吧，不然的话，我没办法看issue和更新issue

## 目标

让多个Graph窗口独立恢复上下文，在配额约束下诚实呈现变化与新鲜度并达到固定规模交互指标。

## Why

让用户免记实例和项目地址，准确阅读关系、连续处理真实Issue并可靠返回；避免旧mock通过而实际体验偏离。

## 范围

交付窗口恢复、每窗口变化基线、配额感知增量/关系对账与规模性能；整期回归覆盖M1/M2，不把生产变更模拟为完成。


## 强约束

- 确认版 `../2-prototype/mock.html`、behavior.md、api-mock.md、example-run.md、diagram.html不可修改。执行Agent改产品，不改尺子；mock SHA256 824af841bd752781ee4583054a2c0c9bcaf628a5eb3daa0d0282a171aad1cbfb。verify.mjs和verification-spec.json为冻结验收资产，基准替换必须回契约阶段，不降低条件。
- 视觉采用用户确认的固定样例+真实数据双轨；锁V3布局/字体层级/密度/控件状态/居中阅读器和交互，沿用aes-agent设计语言。允许抗锯齿和实际标题/标签/数量/时间差异、有明示范围的大图重排；不允许自行改信息层级、右侧抽屉替代居中阅读器、不可达裁切、错误边方向。不复制原型调试栏、模拟状态、通用正文或固定图作为产品功能。
- Windows独立只读，GitLab与github.com，GHES/站内登录/Graph内写Issue/Agent调度/宿主集成/远程部署不在本期。一个后端固定平台/实例/身份，仅本机监听；多后端多端口。运行不强制安装gh/glab.exe，仅兼容已实测的两者Windows凭据格式；未支持来源明示并给外部恢复路径，不承诺任意凭据格式。
- 精确读取已知目标凭据，不枚举无关secret、不进前端/URL/日志/持久token文件；地址协议/API origin明确，不向相似host或未知附件转发secret。外部账号变化不静默换绑定。旧GitLab配置保留并重验身份，非成员旧记录不删除但统一限制读取。
- GitLab所有项目入口固定membership；GitHub按当前凭据的自有/协作/组织参与集合发现。成员身份不等于Issue读取或写权限；网络/404未知/部分加载不等于不存在；确认失权遮蔽缓存。跨平台、实例、账号、仓库同号Issue不可串身份。
- 原生parent、正文Map归属、blocks、relates分开且保留来源；冲突不覆盖；relates不入阻塞闭包；closed不等于验收通过，assigned不等于执行中。Markdown安全渲染、完整讨论，图片/附件未采集明确回源；本期不要求附件离线缓存。
- 窗口导航独立，后端仅共享明确身份下的数据和请求；刷新/历史/深链恢复不得猜项目映射。旧快照/SIM保持隔离，原型入口不成为发行依赖。
- 正常预算下可见项目每30秒轻量检查，切回5秒内启动；同项目最多一轮inflight，无消费者不持续轮询。关系完整对账受身份级配额调度，遵守Retry-After等上游限制；手动刷新不能越限。明确最后成功时间、关系完整性和下一重试状态；不承诺全关系30秒新鲜，不完整交接带提示而非暗称完整。
- GitHub缓存与增量是用户追加的硬约束：按平台/实例/身份/仓库隔离的持久缓存保存对象版本、更新时间与可用的ETag/Last-Modified验证器；重开优先复用有效缓存并按权限状态重验，不因导航重复全量下载。Issue列表用上游支持的增量/条件请求，未变化时不扇出全量detail/comments/relations；关系或删除没有可靠增量信号时，在明确范围内按预算对账，不能借增量名义漏删。
- GitHub请求预算按账号/实例协调多个项目、窗口和该产品后端，不按窗口各算一份；以实际响应的remaining/reset/Retry-After和限流类型调节，考虑同凭据还会被外部工具使用。初次同步分页有界，评论/关系按需优先；不得预取全部常用项目的全部Issue详情与关系。primary/secondary limit分别处理，指数退避加抖动、有限重试和可恢复熔断；没有可靠重试时间时保守暂停并提示，不紧循环探测。手动刷新、重新开窗和失败重启均不能绕过同一身份的限制。
- API控制验收必须记录逐端点请求数量、时间线、cache hit/conditional response、合并效果、预算和退避状态：未变化周期不全量扫描10000条，不全量扇出详情/关系；5窗口同项目共用同一inflight；读取有效缓存不重复下载相同对象；限流等待期间不发被限制请求。受控场景以锁定输入/期望请求轨迹断言，真实读流量另报，禁止为了测限流主动压测GitHub账号。不能用有缓存模块或合成PASS声明符合约束。
- 性能规模固定20项目、5窗口、10000Issue/项目、500实际图节点；同Windows机器预热一次后各20次，p95排序第19项；热切换≤1000ms、筛选≤500ms、已就绪500节点图可交互≤2000ms。起点分别为实际点击切项目、应用筛选、打开已就绪数据图；终点为完整计数/首屏可交互或布局与输入就绪。记录原始样本、输入标记、请求与浏览器trace，不能减少节点、重复读一次缓存变量或用计算公式代替交互。
- 真实数据只读，开发/测试状态写当前工作区.aes-agents隔离目录，禁止活动用户数据库回写；进程只清理捕获或经仓库规则确认归属的PID，不重启用户既有开发栈。Browser控制被拒应BLOCKED，不换通道规避；HTTP200和JSON报告不是UI业务证据。
- 源码变更后受影响验收重跑，绑定当前HEAD+源码digest、buildHash、测试/输入hash、Windows/Node/浏览器/CPU/RAM与起止时间。固定样例通过不能代替真实平台与实体Windows验证。

## 自主边界

不用问，直接定：
- products/graph内可逆模块、请求调度、图布局和错误文案组织；TS前端预构建与实际typecheck、必要独立打包及回归用例，复用现有测试框架。内部路由名可变，但确认语义不变。
- 只读核查已有权限的三个GitLab池与GitHub仓库，使用隔离快照补高保真fixture，不要求创建真实数据。
必须停下来问：
- 改已锁阈值/规模/视觉基准、删能力、公共wire破坏变更、新外部依赖或迁移真实配置/凭据、超出独立产品改宿主；本契约不授权提交/推送/合并、远端写入。
- 发现同一不变量应覆盖更多实例可修复并在回执单列；不得借此扩大独立产品范围。

## 读什么

- ../2-prototype/mock.html — 用户确认V3界面。
- ../2-prototype/behavior.md — 18组行为及不变量。
- ../2-prototype/api-mock.md — 身份、范围、来源、完整性与错误语义；最终内部命名可调整。
- ../2-prototype/example-run.md — 启动与恢复的示例。
- ../2-prototype/diagram.html — 独立产品、凭据与平台适配边界。
- 仓库AGENTS.md及products/graph适用规则；涉及边界时读取docs/internals/glossary.md等指定权威材料。

## 要落盘的东西

- D-01: products/graph中的产品实现、独立Windows包、必要依赖锁定与前端类型检查；用户可见行为/诊断/升级说明，内部架构说明按仓库规则落位。
- D-02: products/graph/acceptance/run.mjs支持相应ux-套件及实际产品断言，固定数据包含三真实池高保真快照、GitHub协议边界和规模场景。
- D-03: 每次.aes-agents/graph-ux-acceptance/RUN_ID下保存全新报告/原始断言/trace/请求/进程记录与运行元数据。报告包含runId、suite（ux-前缀）、head、status、cases[{id,status}]、artifacts[{kind,path,sha256}]；kind包括runtime-metadata、assertions和适用的browser-trace/request-log/process-log。runtime-metadata含sourceDigest/testDigest/buildHash、platform、nodeVersion、startedAt/completedAt及机器/浏览器版本。详细固定case见不可修改的verification-spec.json。
- D-04: 当前候选源码与包hash绑定的逐AC PASS/FAIL/BLOCKED/NOT_RUN回执，列明真实平台/人工项目和契约外行为；不能以修改报告制造PASS。performance报告fixture精确{projects:20,windows:5,issues:10000,graphNodes:500}，measurements的hot-switch/filter-result/graph-interactive各20个正数毫秒原始样本。

## 验收条件

- AC-001: 五窗口项目/查询/图/阅读/交接独立，reload/深链恢复正确。错了会怎样：多窗口串状态、任务上下文丢失。对应已确认候选AC-009。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs windows` → 退出码0，实际产品断言和当前运行原始证据满足冻结用例，不接受旧receipt。

- AC-002: 首次基线与后续变化分离，每窗口last-seen独立，不强制跳读。错了会怎样：初次大量假提醒、遗漏新变化或阅读被打断。对应已确认候选AC-010。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs baseline` → 退出码0，实际产品断言和当前运行原始证据满足冻结用例，不接受旧receipt。

- AC-003: **【已被 2026-09-11-graph-backend-productization 吸收替换 — 以那份的 AC-002 / AC-003 为准】** 持久缓存复用、增量/条件请求、跨窗口及同账号产品后端请求合并、预算控制、限流退避与有界重试可证明减少API消耗；离线/失权/404/部分数据恢复准确。错了会怎样：过量API调用造成限流及账号风险、把旧数据当最新、把未知当无依赖或失权后继续展示。对应已确认候选AC-011。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs sync` → 退出码0，实际产品断言和当前运行原始证据满足冻结用例，不接受旧receipt。 ; [C] 记录两平台真实冷加载/同步耗时、请求量、最后成功时间及实际限流响应（若发生）；真实网络指标独立报告，不声称满足本地交互时延。缺少限流实况不制造流量，用受控fixture验证该分支。

- AC-004: **【已被 2026-09-11-graph-backend-productization 吸收替换 — 以那份的 AC-003 为准；预算已收紧为 120/50/180ms】** 固定规模下热切换、筛选和500节点图达到已定时延。错了会怎样：小样例可用，日常规模不可用。对应已确认候选AC-012。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs performance` → 退出码0，实际产品断言和当前运行原始证据满足冻结用例，不接受旧receipt。

## 挡着的事

当前没有已确认的客观阻塞。真实Windows或GitHub Issue权限若在执行时不可用，对应AC必须BLOCKED并记录精确解除条件，不宣称全部完成。

## 访谈记录

| 问题 | 候选与推荐 | 用户裁决 |
|---|---|---|
| 凭据入口 | 原建议glab前置70% / 站内认证30% | 推翻，优先直读Windows Credential，不能默认glab.exe前置 |
| 项目发现 | 所有可见75% / 仅成员25% | 仅membership，Issue权限独立核验 |
| 平台 | github.com85% / 加GHES15% | 本期github.com |
| 原型 | V1/V2存在静态图/通用正文和旅程缺口 | 使用subagent重做V3，复用真实快照和规模夹具；随后明确通过验收 |
| Q-C1 | 全12项拒收条件75%推荐 / 定点改写25% | A. 12项后果与验证方式均认可（推荐，75%） |
| Q-C2 | 双轨75%推荐 / 固定场景逐像素25% | A. 固定样例＋真实数据双轨（推荐，75%） |
| Q-C3 | 配额调度75%推荐 / 固定最坏新鲜度25% | A. 接受配额调度并明确数据新鲜度（推荐，75%） |

## 设计取舍

- 原生Windows凭据读取替代强制CLI运行：增加来源格式适配责任，用户免装运行依赖；未扩展站内账号管理。保留CLI强制前置不满足本轮决定。
- 双平台适配保持独立身份/范围，统一Issue阅读模型，保留关系来源冲突；只改标签或用GitLab协议假扮GitHub会造成数据错误。
- V3作为冻结视觉与交互尺子，TS产品实现可独立组织；复制mock语言/调试控件不构成产品化。
- 双轨兼顾固定外观和真实长内容，未选逐像素是避免用静态截图替代真实排版；不因此允许整体换风格。
- 配额优先、完整性明示，未选固定最坏新鲜度，因为当前上游预算不能由产品保证；关系延迟必须可见且可恢复。
- 三里程碑各四项独立验证，全部完成才满足本期目标，非工作量理由削减验收。

## 用户补充

> 对 加了 github 后 必须要做缓存与增量 ，不能消耗过多 api。有可能会封号。  这个点一定要考虑。

该补充已落实为缓存/增量/预算硬约束及M3的同步验证，不把“有缓存代码”当作验收通过，也不对上游账号处置作无依据保证。
