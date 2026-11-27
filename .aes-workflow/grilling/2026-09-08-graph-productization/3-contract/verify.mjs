#!/usr/bin/env node
/** Locked acceptance launcher. Invokes fresh product tests; old receipts cannot pass. */
import {existsSync,readFileSync,mkdirSync,statSync} from 'node:fs';
import {resolve,dirname,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(here,'../../../..');
const suite=process.argv[2];
const cases={
 access:['explicit-backend-identity','two-projects-same-iid','no-clone-required','missing-adapter','auth-expired','project-unavailable','issues-disabled','identity-change-no-fallback'],
 windows:['five-windows-isolated','same-project-read-coalescing','reload-restores-window','deep-link-project-bound','late-response-ignored','browser-history-restores'],
 discovery:['full-result-filtering','tag-and-or','filter-apply-cancel','sort-and-count','tree-ancestor-context','unassigned-no-map','ordinary-gitlab'],
 graph:['closed-prerequisite-retained','external-blocker-visible','relates-undirected','membership-not-blocking','wheel-cursor-anchor','pan-and-reset','ui-scale-independent'],
 reading:['full-body-and-discussion','a-b-a-scroll-restore','reader-close-restores-origin','prompt-target-stable','prompt-explicit-retarget','prompt-sources-and-comments','clipboard-payload'],
 sync:['visible-30s','foreground-within-5s','hidden-idle-no-poll','same-project-inflight-one','incremental-no-full-rescan','link-change-and-delete-reconciliation','failure-retains-snapshot','reading-version-prompt'],
 performance:['twenty-projects','five-windows','ten-thousand-issues','five-hundred-nodes','hot-switch','filter-result','graph-interactive'],
 release:['windows-package','no-main-repo-runtime-dependency','no-frontend-build-tools','two-backends-different-auth','stop-only-owned-backend','legacy-link-mapping','mock-isolation'],
};
function fail(message){console.error('FAIL: '+message);process.exit(1)}
if(!cases[suite])fail('unknown acceptance suite');
const runner=join(root,'products/graph/acceptance/run.mjs');
if(!existsSync(runner))fail('required product acceptance harness has not been delivered: products/graph/acceptance/run.mjs');
const revision=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});if(revision.status!==0)fail('cannot identify checkout');
const runId=randomUUID(),outputDir=join(root,'.aes-agents/graph-acceptance',runId);mkdirSync(outputDir,{recursive:true});
const reportPath=join(outputDir,suite+'.json'),started=Date.now();
const result=spawnSync(process.execPath,[runner,'--suite',suite,'--run-id',runId,'--output',reportPath],{cwd:root,stdio:'inherit',env:{...process.env,GRAPH_ACCEPTANCE_ROOT:outputDir},timeout:15*60*1000});
if(result.error||result.status!==0)fail('fresh product tests did not pass');
if(!existsSync(reportPath)||statSync(reportPath).mtimeMs<started-2000)fail('fresh result absent');
let report;try{report=JSON.parse(readFileSync(reportPath,'utf8'))}catch{fail('invalid result JSON')}
if(report.runId!==runId||report.suite!==suite||report.head!==revision.stdout.trim())fail('result identity mismatch');
if(report.status!=='PASS')fail('suite is not PASS');
for(const id of cases[suite]){const row=report.cases?.find(x=>x.id===id);if(!row||row.status!=='PASS')fail('case missing or failed: '+id)}
if(!Array.isArray(report.artifacts)||!report.artifacts.length)fail('no raw evidence artifacts');
for(const artifact of report.artifacts){const p=resolve(outputDir,artifact.path),r=relative(outputDir,p);if(r.startsWith('..')||isAbsolute(r)||!existsSync(p))fail('artifact outside run or absent');const actual=createHash('sha256').update(readFileSync(p)).digest('hex');if(actual!==artifact.sha256)fail('artifact hash mismatch')}
if(suite==='performance'){
 if(report.fixture?.issues!==10000||report.fixture?.graphNodes!==500||report.fixture?.windows!==5||report.fixture?.projects!==20)fail('performance fixture scope mismatch');
 for(const[name,budget]of Object.entries({'hot-switch':1000,'filter-result':500,'graph-interactive':2000})){
  const values=report.measurements?.[name];if(!Array.isArray(values)||values.length!==20||values.some(x=>!Number.isFinite(x)||x<0))fail('twenty raw samples required: '+name);
  const p95=[...values].sort((a,b)=>a-b)[18];if(p95>budget)fail(name+' p95 '+p95+'ms exceeds '+budget+'ms');
 }
}
console.log('PASS '+suite+' '+runId+' — fresh run checked; raw evidence still requires review.');
