import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url)),dir=resolve(here,'..'),root=resolve(here,'../../../..'),now=new Date().toISOString();
const session='G:/GIT/AI_WorkFlow/parking-agents-manual/skills/workflow/workflow-interview/scripts/session.mjs';
const oldRows=readFileSync(join(dir,'1-interview/rounds.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
const apiUser='对 加了 github 后 必须要做缓存与增量 ，不能消耗过多 api。有可能会封号。  这个点一定要考虑。';
if(!oldRows.some(r=>r.item==='GitHub缓存、增量与API消耗控制升级为硬约束')){
 const row={round:8,stage:'3-contract',tier:'confirm',item:'GitHub缓存、增量与API消耗控制升级为硬约束',user:apiUser,why:'用户明确强调请求消耗与账号风险；纳入原候选AC-011，即M3/AC-003，不新增范围或用例外放宽30秒调度',cost:'缓存/条件读取、身份级合并与预算、primary/secondary限流退避、有界重试/熔断须以请求计数和时间线证明，真实验收不主动触发限流'};
 const result=spawnSync(process.execPath,[session,'round',dir,JSON.stringify(row)],{encoding:'utf8'});process.stdout.write(result.stdout||'');if(result.status!==0)throw new Error(result.stderr);
}
for(const [id,answer]of [['Q-C1','A. 12项后果与验证方式均认可（推荐，75%）'],['Q-C2','A. 固定样例＋真实数据双轨（推荐，75%）'],['Q-C3','A. 接受配额调度并明确数据新鲜度（推荐，75%）']]){
 if(oldRows.some(r=>r.q_id===id&&r.user_choice==='A'))continue;
 const row={...oldRows.find(r=>r.q_id===id),user_choice:'A',user_verbatim:answer,ts:now};
 const result=spawnSync(process.execPath,[session,'round',dir,JSON.stringify(row)],{encoding:'utf8'});process.stdout.write(result.stdout||'');if(result.status!==0)throw new Error(result.stderr);
}
const cases={
 credentials:['native-glab-windows','native-gh-windows','single-enter','multiple-and-cancel','missing-expired-retry','identity-change-no-fallback','secret-not-exposed'],
 projects:['gitlab-membership-all-entries','github-affiliation-pagination','same-name-qualified','immediate-enter-latest-query','late-response-ignored','issue-access-independent','nonmember-url-deeplink','empty-error-distinct'],
 relations:['platform-host-repo-iid-isolation','github-pr-excluded-all-pages','native-parent-map-conflict','blocks-direction-relates-undirected','cross-repo-unknown','relation-pagination-deletion','ordinary-issue-without-map'],
 release:['native-runtime-without-gh-glab','prebuilt-typescript-web','independent-windows-package','healthy-identity-reuse','two-platform-backends','unknown-port-not-killed','stop-only-owned','legacy-config-link-snapshot'],
 discovery:['full-ten-thousand-search-600','tags-and-or','filters-draft-cancel-apply','sort-count-empty','tree-ancestor-not-hit','tree-cycle-safe','list-tree-graph-same-query'],
 graph:['focus-neighbors-upstream-downstream','visible-omitted-unknown-count','edge-source-conflict','wheel-pointer-anchor','blank-space-middle-pan','fit-and-100-reset','ui-scale-independent','keyboard-focus-open-return','v3-viewport-state-layout'],
 reading:['real-markdown-safe-render','full-comment-pagination','body-link-internal-known-external-unknown','a-b-a-scroll-restore','reader-close-origin','attachment-unavailable-explicit','long-content-reachable'],
 handoff:['read-focus-target-independent','explicit-retarget','original-body-preserved','comments-opt-in','identity-source-freshness','actual-clipboard-equals-preview','clipboard-error-feedback','no-automatic-send'],
 windows:['five-real-pages-isolated','late-response-project-safe','reload-restores-per-window','deep-link-qualified','history-restores-context','shared-data-not-navigation'],
 baseline:['first-load-not-change','per-window-last-seen','view-and-ack-changes','changed-body-keeps-reading','update-keeps-viewport','new-window-baseline'],
 sync:['normal-visible-30s','foreground-start-within-5s','hidden-no-consumer-idle','one-inflight-per-project','identity-budget-shared','conditional-incremental-not-full-scan','relations-deletion-reconcile','rate-limit-retry-after','refresh-does-not-bypass-limit','persistent-cache-reused','unchanged-poll-no-detail-fanout','five-window-request-coalescing','on-demand-relations-comments','primary-secondary-limit-backoff','bounded-retries-circuit-breaker','no-requests-before-retry-time','api-count-timeline-evidence','offline-freshness','confirmed-denied-cache-hidden','404-unknown-not-empty','partial-not-no-dependency','retry-recovery'],
 performance:['twenty-projects','five-windows','ten-thousand-issues','five-hundred-rendered-nodes','twenty-real-input-samples','hot-switch-p95','filter-result-p95','graph-interactive-p95'],
};
const frozen={};for(const name of ['mock.html','behavior.md','api-mock.md','example-run.md','diagram.html']){const path=join(dir,'2-prototype',name);frozen[relative(root,path).replaceAll('\\','/')]=createHash('sha256').update(readFileSync(path)).digest('hex');}
const spec={version:3,frozenInputs:frozen,suites:Object.fromEntries(Object.entries(cases).map(([key,value])=>[key,{cases:value,evidence:['runtime-metadata','assertions',...(['credentials','release'].includes(key)?['process-log']:['browser-trace']),...(['projects','relations','sync'].includes(key)?['request-log']:[])]}])),performance:{fixture:{projects:20,windows:5,issues:10000,graphNodes:500},budgets:{'hot-switch':1000,'filter-result':500,'graph-interactive':2000}}};
writeFileSync(join(here,'verification-spec.json'),JSON.stringify(spec,null,2));
const input=readFileSync(join(here,'acceptance-candidates.md'),'utf8');
const table=input.split('\n').filter(line=>/^\| M[123]/.test(line));
const acs=table.map((line,index)=>{const cells=line.split('|').slice(1,-1).map(x=>x.trim());return {id:'AC-'+String(index+1).padStart(3,'0'),result:cells[1],harm:cells[2],suite:Object.keys(cases)[index]};});
if(acs.length!==12)throw new Error('expected 12 confirmed AC');
const manual={
 'AC-001':'在Windows通过Graph.cmd，以已有glab/gh格式凭据完成候选选择、回车、取消、过期重检与身份核对；不显示secret，不以模拟启动代替实体操作。',
 'AC-002':'只读核对neon/AntAgent2、neon/TWE/AesDataCenter、neon/TWE/aes-agent三个实际GitLab池；另使用当前凭据能读取Issue的github.com仓库核对参与发现与Issue权限。缺真实GitHub样例时该项BLOCKED，不新建票凑数。',
 'AC-003':'在实际GitLab及GitHub仓库对照来源API/原页的Issue编号、正文、评论与可用关系；原生能力不可用必须注明，受控fixture覆盖稀有冲突不冒充真实来源。',
 'AC-004':'将交付包放入脱离主仓、无Node/前端构建工具/glab.exe/gh.exe运行依赖的Windows验证目录，双击Graph.cmd进入真实项目；记录包hash、PID和端口，关闭自身不影响另一后端。',
 'AC-006':'按冻结mock.html的相同固定数据逐状态对照，并使用真实三项目及GitHub长内容检查同一排版规则；480×900、640×900、930×1066在100%全验，85%/125%检查重排，1440×1000补宽屏截图；实际鼠标/触控板与键盘完成缩放平移、选择阅读和退出。',
 'AC-007':'在真实项目完成查找→阅读正文/讨论→正文链接A到B→返回A→关闭回原图；核对原文结构、分页完整性和返回位置，不以HTML存在/HTTP200代替UI。',
 'AC-008':'人工核对真实Issue的交接目标、原始正文、来源/时间、不完整提示与系统剪贴板，阅读B不暗改A目标；粘贴核对后不发送给Agent。',
 'AC-011':'记录两平台真实冷加载/同步耗时、请求量、最后成功时间及实际限流响应（若发生）；真实网络指标独立报告，不声称满足本地交互时延。缺少限流实况不制造流量，用受控fixture验证该分支。',
};
const verifyPrefix=relative(root,join(here,'verify.mjs')).replaceAll('\\','/');
const body=rows=>rows.map((a,index)=>`- AC-${String(index+1).padStart(3,'0')}: ${a.result}。错了会怎样：${a.harm}。对应已确认候选${a.id}。\n  - Verify: [A] \`node ${verifyPrefix} ${a.suite}\` → 退出码0，实际产品断言和当前运行原始证据满足冻结用例，不接受旧receipt。${manual[a.id]?` ; [C] ${manual[a.id]}`:''}\n`).join('\n');
const constraints=`- 确认版 \`../2-prototype/mock.html\`、behavior.md、api-mock.md、example-run.md、diagram.html不可修改。执行Agent改产品，不改尺子；mock SHA256 ${frozen[relative(root,join(dir,'2-prototype/mock.html')).replaceAll('\\','/')] }。verify.mjs和verification-spec.json为冻结验收资产，基准替换必须回契约阶段，不降低条件。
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
- 源码变更后受影响验收重跑，绑定当前HEAD+源码digest、buildHash、测试/输入hash、Windows/Node/浏览器/CPU/RAM与起止时间。固定样例通过不能代替真实平台与实体Windows验证。`;
const autonomy=`不用问，直接定：\n- products/graph内可逆模块、请求调度、图布局和错误文案组织；TS前端预构建与实际typecheck、必要独立打包及回归用例，复用现有测试框架。内部路由名可变，但确认语义不变。\n- 只读核查已有权限的三个GitLab池与GitHub仓库，使用隔离快照补高保真fixture，不要求创建真实数据。\n必须停下来问：\n- 改已锁阈值/规模/视觉基准、删能力、公共wire破坏变更、新外部依赖或迁移真实配置/凭据、超出独立产品改宿主；本契约不授权提交/推送/合并、远端写入。\n- 发现同一不变量应覆盖更多实例可修复并在回执单列；不得借此扩大独立产品范围。`;
const reads=`- ../2-prototype/mock.html — 用户确认V3界面。\n- ../2-prototype/behavior.md — 18组行为及不变量。\n- ../2-prototype/api-mock.md — 身份、范围、来源、完整性与错误语义；最终内部命名可调整。\n- ../2-prototype/example-run.md — 启动与恢复的示例。\n- ../2-prototype/diagram.html — 独立产品、凭据与平台适配边界。\n- 仓库AGENTS.md及products/graph适用规则；涉及边界时读取docs/internals/glossary.md等指定权威材料。`;
const outputs=`- D-01: products/graph中的产品实现、独立Windows包、必要依赖锁定与前端类型检查；用户可见行为/诊断/升级说明，内部架构说明按仓库规则落位。\n- D-02: products/graph/acceptance/run.mjs支持相应ux-套件及实际产品断言，固定数据包含三真实池高保真快照、GitHub协议边界和规模场景。\n- D-03: 每次.aes-agents/graph-ux-acceptance/<runId>下保存全新报告/原始断言/trace/请求/进程记录与运行元数据。报告包含runId、suite（ux-前缀）、head、status、cases[{id,status}]、artifacts[{kind,path,sha256}]；kind包括runtime-metadata、assertions和适用的browser-trace/request-log/process-log。runtime-metadata含sourceDigest/testDigest/buildHash、platform、nodeVersion、startedAt/completedAt及机器/浏览器版本。详细固定case见不可修改的verification-spec.json。\n- D-04: 当前候选源码与包hash绑定的逐AC PASS/FAIL/BLOCKED/NOT_RUN回执，列明真实平台/人工项目和契约外行为；不能以修改报告制造PASS。performance报告fixture精确{projects:20,windows:5,issues:10000,graphNodes:500}，measurements的hot-switch/filter-result/graph-interactive各20个正数毫秒原始样本。`;
const decisions=`## 访谈记录\n\n| 问题 | 候选与推荐 | 用户裁决 |\n|---|---|---|\n| 凭据入口 | 原建议glab前置70% / 站内认证30% | 推翻，优先直读Windows Credential，不能默认glab.exe前置 |\n| 项目发现 | 所有可见75% / 仅成员25% | 仅membership，Issue权限独立核验 |\n| 平台 | github.com85% / 加GHES15% | 本期github.com |\n| 原型 | V1/V2存在静态图/通用正文和旅程缺口 | 使用subagent重做V3，复用真实快照和规模夹具；随后明确通过验收 |\n| Q-C1 | 全12项拒收条件75%推荐 / 定点改写25% | A. 12项后果与验证方式均认可（推荐，75%） |\n| Q-C2 | 双轨75%推荐 / 固定场景逐像素25% | A. 固定样例＋真实数据双轨（推荐，75%） |\n| Q-C3 | 配额调度75%推荐 / 固定最坏新鲜度25% | A. 接受配额调度并明确数据新鲜度（推荐，75%） |\n\n## 设计取舍\n\n- 原生Windows凭据读取替代强制CLI运行：增加来源格式适配责任，用户免装运行依赖；未扩展站内账号管理。保留CLI强制前置不满足本轮决定。\n- 双平台适配保持独立身份/范围，统一Issue阅读模型，保留关系来源冲突；只改标签或用GitLab协议假扮GitHub会造成数据错误。\n- V3作为冻结视觉与交互尺子，TS产品实现可独立组织；复制mock语言/调试控件不构成产品化。\n- 双轨兼顾固定外观和真实长内容，未选逐像素是避免用静态截图替代真实排版；不因此允许整体换风格。\n- 配额优先、完整性明示，未选固定最坏新鲜度，因为当前上游预算不能由产品保证；关系延迟必须可见且可恢复。\n- 三里程碑各四项独立验证，全部完成才满足本期目标，非工作量理由削减验收。\n`;
const raw=`> 通过验收 请你继续 [$parking-skills:workflow-interview](G:\\GIT\\AI_WorkFlow\\parking-agents-manual\\skills\\workflow\\workflow-interview\\SKILL.md) 流程\n\n> 好  还有这一期  把 github 也支持了吧。\n\n> 直接读取 windows credentials 里的验证可行吗？  不行就再问  glab 与gh\n\n> 那就只显示有 membership 的项目吧，不然的话，我没办法看issue和更新issue`;
const render=(title,goal,scope,rows,family='')=>`# Goal Contract: ${title}\n\n- Status: Ready\n- Target: G:/GIT/AI_WorkFlow/aes-agent-manual/products/graph\n- Updated: 2026-09-09\n\n## 原始请求\n\n${raw}\n\n## 目标\n\n${goal}\n\n## Why\n\n让用户免记实例和项目地址，准确阅读关系、连续处理真实Issue并可靠返回；避免旧mock通过而实际体验偏离。\n\n## 范围\n\n${scope}\n${family}\n\n## 强约束\n\n${constraints}\n\n## 自主边界\n\n${autonomy}\n\n## 读什么\n\n${reads}\n\n## 要落盘的东西\n\n${outputs}\n\n## 验收条件\n\n${body(rows)}\n## 挡着的事\n\n当前没有已确认的客观阻塞。真实Windows或GitHub Issue权限若在执行时不可用，对应AC必须BLOCKED并记录精确解除条件，不宣称全部完成。\n\n${decisions}`;
const groups=[['contract-m1.md','M1 双平台接入与独立发行','让Windows用户复用已有凭据，在独立Graph中可靠发现并读取GitLab与GitHub参与项目。','交付凭据发现、项目访问、双平台身份/关系载体、Windows发行；保留已有阅读能力，M2/M3新增UX由其各自验收。',acs.slice(0,4)],['contract-m2.md','M2 V3查找与连续阅读','让用户在V3界面中准确查找Issue、理解关系、连续阅读并复制明确交接目标。','交付全量查询/树/焦点图、同源视觉、Markdown/讨论与返回、精确交接；依赖M1提供可靠身份和读取，禁止退回静态mock。',acs.slice(4,8)],['contract-m3.md','M3 窗口回访与规模稳定性','让多个Graph窗口独立恢复上下文，在配额约束下诚实呈现变化与新鲜度并达到固定规模交互指标。','交付窗口恢复、每窗口变化基线、配额感知增量/关系对账与规模性能；整期回归覆盖M1/M2，不把生产变更模拟为完成。',acs.slice(8)]];
for(const [file,title,goal,scope,rows]of groups){const output=render(title,goal,scope,rows).replaceAll('<runId>','RUN_ID');writeFileSync(join(here,file==='contract-m1.md'?'contract.md':file),output);}
writeFileSync(join(here,'delivery-map.md'),`# Graph V3 交付契约家族\n\n三份独立契约，每份4项AC，全部完成才是本期完成。避免一份12项规格书，未删减、合并或放宽任何已确认结果。\n\n| 里程碑 | 契约 | 局部AC | 原候选稳定映射 |\n|---|---|---|---|\n| M1 接入与发行 | contract.md | AC-001至004 | 原AC-001至004 |\n| M2 查找与阅读 | contract-m2.md | AC-001至004 | 原AC-005至008 |\n| M3 回访与规模 | contract-m3.md | AC-001至004 | 原AC-009至012 |\n\n原候选编号保留在每条正文，尚无下游执行引用；正式引用必须带M1/M2/M3前缀以消歧。M3/AC-003即用户强调的缓存、增量与API预算硬约束。\n\n按M1→M2→M3验收并集成。主manifest的finalize结构检查针对固定入口contract.md（M1）；family-check.json独立校验三份正文并实际运行全部12个自动化冒烟，不能把M1的通过称为三里程碑产品完成。\n\nV3确认基线、验收脚本和规格不可改；输入hash见verification-spec.json。当前Ready仅代表契约可交接，产品完成要求实际Verify全部通过和人工段有证据。\n`);
console.log('Wrote confirmed contract family: 12 AC in 3 milestones, frozen V3 inputs and verifier specification.');
for(const file of ['contract.md','contract-m2.md','contract-m3.md'])writeFileSync(join(here,file),readFileSync(join(here,file),'utf8')+`\n## 用户补充\n\n> ${apiUser}\n\n该补充已落实为缓存/增量/预算硬约束及M3的同步验证，不把“有缓存代码”当作验收通过，也不对上游账号处置作无依据保证。\n`);
