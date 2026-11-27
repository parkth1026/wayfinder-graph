import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../../../..');
const validator='G:/GIT/AI_WorkFlow/parking-agents-manual/skills/workflow/workflow-interview/scripts/validate-goal-contract.mjs';
const result={at:new Date().toISOString(),contracts:[],summary:{valid:0,pass:0,fail:0,unrunnable:0,manual:0}};
for(const file of ['contract.md','contract-m2.md','contract-m3.md']){
 const path=join(here,file),source=readFileSync(path,'utf8'),validation=spawnSync(process.execPath,[validator,path],{cwd:root,encoding:'utf8'});
 const row={file,sha256:createHash('sha256').update(source).digest('hex'),validationExit:validation.status,validationOutput:validation.stdout+validation.stderr,smoke:[],manual:[]};
 if(validation.status===0)result.summary.valid++;
 let ac;
 for(const line of source.split('\n')){
  const match=line.match(/^- (AC-\d+):/);if(match)ac=match[1];
  if(!line.trimStart().startsWith('- Verify:'))continue;
  if(line.includes('[C]')){row.manual.push({ac,steps:line.split('[C]')[1].trim()});result.summary.manual++;}
  const command=line.match(/\[A\]\s+`node ([^`]+)`/);if(!command)continue;
  const argv=command[1].split(' '),run=spawnSync(process.execPath,argv,{cwd:root,encoding:'utf8',timeout:60000});
  const verdict=run.error?'UNRUNNABLE':run.status===0?'PASS':'FAIL';
  row.smoke.push({ac,command:'node '+command[1],verdict,exitCode:run.status,output:run.stdout+run.stderr});result.summary[verdict.toLowerCase()]++;
 }
 result.contracts.push(row);
}
writeFileSync(join(here,'family-check.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result.summary));
process.exit(result.summary.valid===3&&result.summary.unrunnable===0?0:1);
