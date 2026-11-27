#!/usr/bin/env node
// Frozen V3 acceptance boundary: run current product tests; verify fresh identity and raw evidence.
import {existsSync,readFileSync,mkdirSync,statSync,readdirSync} from 'node:fs';
import {resolve,dirname,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../../../..');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=message=>{console.error('FAIL: '+message);process.exit(1);};
const spec=JSON.parse(readFileSync(join(here,'verification-spec.json'),'utf8'));
const name=process.argv[2],required=spec.suites[name];
if(!required)fail('unknown V3 suite');
for(const [path,expected]of Object.entries(spec.frozenInputs))if(!existsSync(resolve(root,path))||hash(readFileSync(resolve(root,path)))!==expected)fail('confirmed input changed: '+path);
const runner=join(root,'products/graph/acceptance/run.mjs');
if(!existsSync(runner))fail('product acceptance runner not delivered');
const rev=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});if(rev.status!==0)fail('cannot identify checkout');
const runId=randomUUID(),outputDir=join(root,'.aes-agents/graph-ux-acceptance',runId),reportPath=join(outputDir,name+'.json');mkdirSync(outputDir,{recursive:true});
const started=Date.now();
const result=spawnSync(process.execPath,[runner,'--suite','ux-'+name,'--run-id',runId,'--output',reportPath],{cwd:root,stdio:'inherit',env:{...process.env,GRAPH_ACCEPTANCE_ROOT:outputDir},timeout:15*60*1000});
if(result.error||result.status!==0)fail('fresh ux-'+name+' assertions have not passed (new UX suite may not yet be implemented)');
if(!existsSync(reportPath)||statSync(reportPath).mtimeMs<started-2000)fail('fresh report absent');
let report;try{report=JSON.parse(readFileSync(reportPath,'utf8'));}catch{fail('invalid report JSON');}
if(report.runId!==runId||report.suite!=='ux-'+name||report.head!==rev.stdout.trim()||report.status!=='PASS')fail('report identity/status mismatch');
for(const id of required.cases)if(!report.cases?.some(row=>row.id===id&&row.status==='PASS'))fail('missing or failed assertion: '+id);
if(!Array.isArray(report.artifacts)||report.artifacts.length===0)fail('raw artifacts absent');
for(const a of report.artifacts){if(typeof a.path!=='string')fail('invalid artifact path');const path=resolve(outputDir,a.path),rel=relative(outputDir,path);if(rel.startsWith('..')||isAbsolute(rel)||!existsSync(path)||!statSync(path).isFile())fail('artifact escapes run or is absent');if(hash(readFileSync(path))!==a.sha256)fail('artifact digest mismatch');}
for(const kind of required.evidence)if(!report.artifacts.some(a=>a.kind===kind))fail('evidence kind missing: '+kind);
const metadata=report.artifacts.find(a=>a.kind==='runtime-metadata');
if(!metadata)fail('runtime metadata missing');
const runtime=JSON.parse(readFileSync(resolve(outputDir,metadata.path),'utf8'));
for(const field of ['sourceDigest','testDigest','buildHash','platform','nodeVersion','startedAt','completedAt'])if(typeof runtime[field]!=='string'||!runtime[field])fail('runtime field missing: '+field);
if(!/^[a-f0-9]{64}$/i.test(runtime.sourceDigest)||!/^[a-f0-9]{64}$/i.test(runtime.testDigest)||!/^[a-f0-9]{64}$/i.test(runtime.buildHash))fail('invalid build/source/test hashes');
if(!Number.isFinite(Date.parse(runtime.startedAt))||Date.parse(runtime.startedAt)<started-2000||!Number.isFinite(Date.parse(runtime.completedAt)))fail('metadata is not from fresh execution');
if(name==='performance'){
 for(const [key,value]of Object.entries(spec.performance.fixture))if(report.fixture?.[key]!==value)fail('scale changed: '+key);
 for(const [metric,limit]of Object.entries(spec.performance.budgets)){
  const values=report.measurements?.[metric];if(!Array.isArray(values)||values.length!==20||values.some(n=>!Number.isFinite(n)||n<=0))fail('20 positive raw samples required: '+metric);
  const p95=[...values].sort((a,b)=>a-b)[18];if(p95>limit)fail(metric+' p95 exceeds '+limit+'ms');
 }
}
console.log('PASS '+name+' '+runId+'; identity, cases and evidence hashes checked. Final review must inspect actual raw operations.');
