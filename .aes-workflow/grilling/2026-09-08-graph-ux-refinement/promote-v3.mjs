import {readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const dir=dirname(fileURLToPath(import.meta.url)),p=join(dir,'2-prototype'),d=join(p,'drafts');
const session='G:/GIT/AI_WorkFlow/parking-agents-manual/skills/workflow/workflow-interview/scripts/session.mjs';
const run=args=>{const r=spawnSync(process.execPath,[session,...args],{encoding:'utf8'});process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||'');if(r.status!==0)process.exit(r.status||1);};
const now=new Date().toISOString();
// Preserve the exact user-reviewed artifact, including its historical draft label.
copyFileSync(join(d,'v3-mock.html'),join(p,'mock.html'));
const hash=createHash('sha256').update(readFileSync(join(p,'mock.html'))).digest('hex');
writeFileSync(join(p,'confirmation.json'),JSON.stringify({confirmedAt:now,userVerbatim:'通过验收 请你继续 workflow-interview 流程',artifact:'mock.html',source:'drafts/v3-mock.html',sha256:hash,status:'CONFIRMED_PROTOTYPE',scope:'V3界面与交互对照物确认；不等于生产认证、同步、发行或正式产品验收通过。mock内草稿标签保留以确保审阅字节不变。行为/API/运行/架构文档为已定范围和V3的投影，验收精度及数值修订另在3-contract确认。'},null,2));
for(const name of ['api-mock','example-run']){
 let text=readFileSync(join(d,`v2-${name}.md`),'utf8').replace(/^<!--[\s\S]*?-->\s*/,'');
 text=text.replaceAll('v2-api-mock.md','api-mock.md').replaceAll('v2-platform-scope.md','platform-scope.md').replaceAll('草稿','对照').replaceAll('未确认','已收拢').replaceAll('待确认的约定','语义约定');
 text=text.replace('支持矩阵与具体命令未锁','支持已实测的glab与gh Windows格式；外部工具具体恢复命令由实现核对其实际版本，不增加运行时CLI前置');
 text=text.replace('本文是未锁定结构对照','本文固定语义，对最终内部路由名不作额外限制');
 writeFileSync(join(p,`${name}.md`),`<!-- V3确认投影 | ${now} -->\n**确认版·锁定。执行 Agent 改产品，不改对照物。** 以下为已定边界的语义/场景投影；不将模拟输出当实测，不新增精确路由名约束。\n\n${text}`);
}
let platform=readFileSync(join(d,'v2-platform-scope.md'),'utf8');
writeFileSync(join(p,'platform-scope.md'),`# 双平台范围来源\n\n以下保留V2调查与建议原文作为来源；已决范围以behavior.md为准，其中“待确认/建议”不因本文件复制而新增用户批准。\n\n${platform}`);
let diagram=readFileSync(join(d,'v2-diagram.html'),'utf8').replace(/^<!--[\s\S]*?-->\s*/,'').replaceAll('未确认草稿 · 只展示改后态','V3确认范围投影 · 执行Agent不得修改此对照物').replaceAll('Graph 架构修订草稿','Graph V3 架构对照').replace('新增支持矩阵和无凭据恢复路径尚待草稿确认。','支持已实测的glab/gh Windows格式；无凭据时外部配置后重新检测。');
writeFileSync(join(p,'diagram.html'),diagram);
writeFileSync(join(p,'impact-surface.md'),`# 影响面扫描：Graph UX V3\n\n用户确认：${now}；原话：通过验收，请继续workflow-interview流程。确认对象为V3；原型通过不等于正式产品通过。\n\n| 影响面 | 有/无 | 差异与受影响者 | 对照物 |\n|---|---|---|---|\n| 用户可见界面 | 有 | Windows Graph用户的候选连接、项目搜索、三视图、居中阅读器和恢复反馈 | mock.html |\n| 可观察行为 | 有 | 同一身份下发现项目、全量查询、图导航、连续阅读与复制 | behavior.md |\n| 可运行输出 | 有 | Graph.cmd候选/回车/取消/重试和健康后端复用 | example-run.md |\n| 对外接口报文 | 有 | 双平台身份、参与范围、来源、部分完成和错误语义 | api-mock.md |\n| 用户配置 | 有 | 原生读取已知凭据来源，兼容旧GitLab配置，不静默换身份 | behavior.md |\n| 历史兼容性 | 有 | 旧快照和明确映射深链保留；非成员范围统一，原只读及隔离继续 | behavior.md |\n| 架构与依赖 | 有 | 原生凭据与平台适配分离，TS预构建，独立发行 | diagram.html |\n\n视觉源为用户确认V3，沿用docs/uiux/design/graph-prototype与aes-agent设计语言；正式验收精度在3-contract单独裁决。原型顶部场景选择器是评审工具，正式产品不复制该调试入口。\n\n适用：独立Web、Windows启动/发行、多窗口多后端。宿主chat/Settings/command palette、AesAgent desktop shell、coding-agent Provider、mobile、relay/tunnel均不新增能力；Graph自己的设置/快捷键仍需验证。\n`);
run(['round',dir,JSON.stringify({round:7,stage:'2-prototype',tier:'confirm',item:'用户确认V3原型，冻结mock字节及其行为投影，进入验收契约阶段',user:'通过验收 请你继续 workflow-interview 流程',why:'用户明确验收而非仅方向认可；V1/V2保留历史不再是有效验收基准',cost:'正式认证/同步/发行和数值/视觉验收口径仍须独立核对',artifact_sha256:hash})]);
console.log(JSON.stringify({mockSha256:hash,confirmedAt:now}));
