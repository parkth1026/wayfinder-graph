import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {repoRoot,fixtureAssetPath} from './issues/paths.mjs';
import {readIssueFixtureManifest} from './issues/index.mjs';
export function verifyFixtureLayout(){
 const findings=[];
 for(const name of ['data/fixtures','data/billboard-graph','data/private-baselines','data/captures','acceptance/fixtures'])if(existsSync(resolve(repoRoot,name)))findings.push('Input outside fixture registry: '+name);
 function hasIssueRecords(value){
  if(Array.isArray(value))return value.some(hasIssueRecords);
  if(!value||typeof value!=='object')return false;
  if(Array.isArray(value.issues)&&(Array.isArray(value.edges)||value.platform&&value.relations))return true;
  return Object.values(value).some(hasIssueRecords);
 }
 let scanned=0;
 function visit(dir){if(!existsSync(dir))return;for(const e of readdirSync(dir,{withFileTypes:true})){const path=resolve(dir,e.name);if(e.isDirectory())visit(path);else if(e.name.endsWith('.json')){scanned++;if(hasIssueRecords(JSON.parse(readFileSync(path))))findings.push('Copied Issue input: '+relative(repoRoot,path));}}}
 const prototype=resolve(repoRoot,'docs/research/prototypes/2026-11-28-billboard-graph');
 visit(prototype);visit(resolve(repoRoot,'acceptance'));
 const index=resolve(prototype,'index.html');if(existsSync(index)&&readFileSync(index,'utf8').includes('const githubSnapshot='))findings.push('Issue payload embedded in committed HTML');
 let privateInputsIgnored='NOT_RUN_NO_GIT';
 if(existsSync(resolve(repoRoot,'.git'))){
  const paths=Object.keys(readIssueFixtureManifest().privateFiles).map(p=>relative(repoRoot,fixtureAssetPath(p,true)).replaceAll('\\','/'));
  paths.push('fixtures/issues/captures/check-private-capture.json');
  const git=spawnSync('git',['check-ignore','--stdin'],{cwd:repoRoot,input:paths.join('\n')+'\n',encoding:'utf8',windowsHide:true});
  const ignored=new Set((git.stdout??'').trim().split(/\r?\n/));
  for(const path of paths)if(!ignored.has(path))findings.push('Private input is not ignored: '+path);
  privateInputsIgnored=findings.length?'FAIL':'PASS';
 }
 if(findings.length)throw Error('FIXTURE_LAYOUT_DRIFT: '+findings.join('; '));
 return {status:'PASS',scannedConsumerJson:scanned,entry:'fixtures/index.mjs',consumerIssueCopies:0,privateInputsIgnored};
}
