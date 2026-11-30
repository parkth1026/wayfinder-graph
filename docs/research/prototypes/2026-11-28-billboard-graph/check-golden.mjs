// Active runner: original expectations and oracle hashes remain frozen.
import {dataPaths} from '../../../../fixtures/issues/paths.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {readGoldenFile,checkGoldenInventory,goldenDir,prototypeDir,sha256,bytesOf} from './golden-inventory.mjs';
import {validateDataset} from './dataset-validation.mjs';
import {normalize} from './dataset-normalization.mjs';
import {verifyDataEvidence} from './data-evidence.mjs';
import {checkTinyGraphs} from './fixtures/tiny-graphs.mjs';
const version=process.argv.find(a=>a.startsWith('--version='))?.slice(10)??'v1';
const inventory=checkGoldenInventory({version,publicOnly:process.argv.includes('--public-only')});
if(inventory.status!=='PASS')throw Error('INCOMPLETE_PRIVATE_EVIDENCE: '+inventory.missing.join(', '));
const folder=resolve(goldenDir,version),inputs=JSON.parse(readGoldenFile(resolve(folder,'inputs.json'))),expected=JSON.parse(readFileSync(resolve(folder,'expected.json')));
const source=name=>readFileSync(resolve(prototypeDir,name),'utf8');
const fixture=source('fixture.js'),pure=source('prototype.js').split('let demo=initialDemo()')[0];
if(!pure.includes('function scopeFor('))throw Error('SUT seam unavailable');
function model(data,modelSource=pure){const ctx=vm.createContext({githubSnapshot:data,structuredClone});vm.runInContext(fixture+'\n'+modelSource,ctx);return {run:code=>vm.runInContext(code,ctx,{timeout:2000}),ctx};}
const sorted=values=>[...values].sort((a,b)=>a-b);let assertions=0;
const eq=(actual,want,label)=>{assert.deepEqual(actual,want,label);assertions++;};
for(const c of inputs.cases){
 validateDataset(c.dataset);assertions++;
 const sut=model(c.dataset),want=expected.cases[c.id];assert(want,c.id+' missing expected');
 if(c.focus!=null)for(const extra of [false,true]){sut.ctx.state={focus:c.focus,extra};const out=sut.run('scopeFor(state)'),scope=extra?(want.expanded??want.scope):want.scope;for(const key of ['members','known','unknown','further'])eq(sorted(out[key]),sorted(scope[key]),c.id+'/'+key);}
}
for(const platform of ['github','gitlab']){
 const c=inputs.cases.find(c=>c.id===platform+'-filter-matrix'),sut=model(c.dataset);
 eq(inputs.filterVectors[platform].length,platform==='github'?900:180,'filter matrix size');
 for(let i=0;i<inputs.filterVectors[platform].length;i++){sut.ctx.input=inputs.filterVectors[platform][i];const out=sut.run('projection({...initialDemo(),...input})');for(const key of ['hits','retained'])eq(sorted(out[key]),expected.filterVectors[platform][i][key],platform+'/filter/'+i+'/'+key);}
}
for(const c of inputs.invalid){assert(expected.invalid[c.id]?.reject);assert.throws(()=>validateDataset(c.data),undefined,c.id);assertions++;}
for(const c of inputs.adapters){const want=expected.adapters[c.id];if(want.errorPattern){assert.throws(()=>normalize(c.raw),new RegExp(want.errorPattern),c.id);assertions++;}else{const out=normalize(c.raw);eq(out.issues.map(i=>[i.id,i.parent]),want.parents,c.id+'/parents');eq(out.edges.map(e=>[e.from,e.to,e.kind]).sort(),want.edges.toSorted(),c.id+'/edges');eq(out.warnings.length,want.warnings,c.id+'/warnings');}}
const recorded=[];
for(const item of inventory.manifest.recordedSources){if(inventory.scope==='PUBLIC_ONLY'&&item.visibility==='local-private')continue;const names=Object.keys(item.files);const readSuffix=suffix=>JSON.parse(readGoldenFile(resolve(prototypeDir,names.find(n=>n.endsWith('/'+suffix)&&!n.includes('/fixtures/')))));const dataset=readSuffix('dataset.json'),raw=readSuffix('raw.json'),manifest=readSuffix('manifest.json');const proof=await verifyDataEvidence(dataset,{raw,manifest});eq(proof.status,'PASS',item.id);recorded.push({source:item.id,status:'PASS',issues:dataset.issues.length,edges:dataset.edges.length});}
const tiny=model(inputs.cases[0].dataset),install=tiny.run('(data)=>{currentData=data;demoIssues=data.issues;demoEdges=data.edges;}');
const exhaustive=checkTinyGraphs(install,tiny.run('scopeFor'));
// Sabotage fixtures and expectations in memory. The pinned inventory must detect every change.
const mutations=[];
for(const name of ['inputs.json','expected.json','semantics.json','manifest.json']){
 const path=resolve(folder,name),overrides=new Map([[path,Buffer.concat([readGoldenFile(path),Buffer.from(' ')])]]);
 assert.throws(()=>checkGoldenInventory({version,publicOnly:inventory.scope==='PUBLIC_ONLY',read:p=>overrides.get(p)??readGoldenFile(p)}));mutations.push({id:'tamper-'+name,caught:true});
}
const matrix=inputs.cases.find(c=>c.id==='github-filter-matrix');
const ancestorMutation=pure.replace('retained.add(p)','(void p)');assert.notEqual(ancestorMutation,pure);
const mutated=model(matrix.dataset,ancestorMutation);mutated.ctx.input={...mutated.run('initialDemo()'),q:'中文'};
const badProjection=mutated.run('projection(input)');assert.notDeepEqual(sorted(badProjection.retained),[1,2,3]);mutations.push({id:'SUT-drops-ancestor-path',caught:true});
const childMutation=pure.replace('new Set([s.focus,...children])','new Set([s.focus])');assert.notEqual(childMutation,pure);
const badScope=model(inputs.cases.find(c=>c.id==='github-parent-open-open').dataset,childMutation).run('scopeFor({focus:1,extra:false})');assert.notDeepEqual(sorted(badScope.members),[1,2]);mutations.push({id:'SUT-drops-descendants',caught:true});
const portable=source('dataset-normalization.mjs').replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
const reverse=portable.replace("add(b.number,Number(id),'blocks'","add(Number(id),b.number,'blocks'");assert.notEqual(reverse,portable);
const adapter=inputs.adapters.find(c=>c.id==='github-native-over-body'),reverseCtx=vm.createContext({validateDataset,raw:adapter.raw});vm.runInContext(reverse,reverseCtx);const reversed=vm.runInContext('normalize(raw)',reverseCtx);assert.notDeepEqual(Array.from(reversed.edges,e=>[e.from,e.to,e.kind]),expected.adapters[adapter.id].edges);mutations.push({id:'SUT-reverses-blocking-direction',caught:true});
const sourceHashes=Object.fromEntries(['prototype.js','fixture.js','dataset-validation.mjs','dataset-normalization.mjs','data-evidence.mjs','data-ui.js','data-proof-ui.js'].map(n=>[n,sha256(source(n))]));
const receipt={status:'PASS',scope:inventory.scope,baseline:version,manifestSha256:inventory.manifestSha256,inventoryChecks:inventory.checks,counts:inventory.manifest.counts,assertions,recorded,exhaustive,negativeControls:mutations,sourceHashes,layoutHashes:Object.fromEntries(['golden-inventory.mjs','check-golden.mjs','fixtures/catalog.refs.json','fixtures/golden/v1/inputs.refs.json'].map(n=>[n,sha256(source(n))])),humanProductAcceptance:'NOT_RUN',limits:inventory.manifest.status};
const output=resolve(dataPaths.results,'billboard-graph/golden');mkdirSync(output,{recursive:true});writeFileSync(resolve(output,`${version}-${inventory.scope.toLowerCase()}-verification.json`),bytesOf(receipt));console.log(JSON.stringify(receipt,null,2));
