import {readFileSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url)),dir=resolve(here,'..');
const doc=readFileSync(join(here,'acceptance-candidates.md'),'utf8');
const sections=doc.split(/^## /m);
const definitions=[
 ['Q-C1',sections.find(x=>x.startsWith('完整验收')),['12项失败后果与自动化加真实复核均认可','按用户指定AC修改后果或验证深度']],
 ['Q-C2',sections.find(x=>x.startsWith('V3复刻')),['固定样例和真实数据双轨','固定场景逐像素复刻']],
 ['Q-C3',sections.find(x=>x.startsWith('GitHub同步')),['30秒轻量检查，关系完整对账受配额调度并明示新鲜度','全部关系要求固定最坏新鲜度']],
];
for(const [id,question,texts] of definitions){
 const row={round:8,stage:'3-contract',tier:'ask',q_id:id,question,known_facts:'V3已明确确认；继承旧契约数值基线与现有8套验收框架，本轮新增GitHub和Windows原生凭据范围。具体证据与代价见本问题正文。',options:texts.map((text,i)=>({key:i?'B':'A',text,pct:i?25:75,recommended:!i})),required:true,allow_custom:true,user_choice:null,user_verbatim:null,triggered_by:'3-contract/acceptance-candidates.md'};
 const r=spawnSync(process.execPath,['G:/GIT/AI_WorkFlow/parking-agents-manual/skills/workflow/workflow-interview/scripts/session.mjs','round',dir,JSON.stringify(row)],{encoding:'utf8'});
 process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||'');if(r.status!==0)process.exit(r.status||1);
}
