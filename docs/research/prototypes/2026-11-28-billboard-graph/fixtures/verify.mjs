import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {validateDataset} from '../dataset-validation.mjs';
import {features} from './generate.mjs';
import {adapterCases} from './adapter-cases.mjs';
import {normalize} from '../real-data.mjs';
import {checkTinyGraphs} from './tiny-graphs.mjs';
const dir=dirname(fileURLToPath(import.meta.url)),base=resolve(dir,'..');
const read=name=>JSON.parse(readFileSync(resolve(dir,name)));
const {cases,aliases}=read('catalog.json'),vectors=read('filter-vectors.json'),invalid=read('invalid.json'),coverage=read('coverage.json');
const fixture=readFileSync(resolve(base,'fixture.js'),'utf8'),pure=readFileSync(resolve(base,'prototype.js'),'utf8').split('let demo=initialDemo()')[0];
const graph=stripTypeScriptTypes(readFileSync(resolve(base,'source/graph.ts'),'utf8')).replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
let assertions=0;const eq=(actual,expected,label)=>{assert.deepEqual(actual,expected,label);assertions++;};
function model(data){const ctx=vm.createContext({githubSnapshot:data,structuredClone});vm.runInContext(fixture+'\n'+pure+'\n'+graph,ctx);return {ctx,run:code=>vm.runInContext(code,ctx,{timeout:2000})};}
const list=x=>[...x].sort((a,b)=>a-b);
const plain=x=>JSON.parse(JSON.stringify(x));
eq(cases.filter(c=>c.family==='relation-state-scope').length,36,'relation matrix cardinality');
eq(new Set(cases.filter(c=>c.family==='relation-state-scope').map(c=>JSON.stringify(c.dimensions))).size,36,'unique relation cells');
eq(cases.filter(c=>c.family==='parent-state-pair').length,8,'parent matrix cardinality');
eq(cases.filter(c=>c.family==='unknown-endpoint').length,12,'unknown endpoint matrix cardinality');
eq(vectors.github.length,900,'GitHub full filter product');eq(vectors.gitlab.length,180,'GitLab full filter product');
for(const c of cases){
 validateDataset(c.dataset);assertions++;
 const m=model(c.dataset);
 if(c.filter){m.ctx.filter=c.filter;const p=m.run('projection({...initialDemo(),...filter})');eq(list(p.hits),c.projection.hits,c.id+'/filtered hits');eq(list(p.retained),c.projection.retained,c.id+'/filtered ancestors');}
 if(c.focus!=null){
  m.ctx.focus=c.focus;
  for(const [expanded,expected] of [[false,c.expected],[true,c.expanded??c.expected]]){
   m.ctx.extra=expanded;
   const actual=m.run('scopeFor({...initialDemo(),focus,extra})');
   for(const k of ['members','known','unknown','further'])eq(list(actual[k]),list(expected[k]),`${c.id}/${expanded}/${k}`);
  }
  // Exercise the actual captured layout on every scope; circles must not produce NaN/Infinity.
  const result=m.run('(()=>{const s=scopeFor({...initialDemo(),focus,extra:false});return layout(s.known.map(id=>({iid:id,external:!s.members.has(id)})),demoEdges.filter(e=>s.known.includes(e.from)&&s.known.includes(e.to)),false);})()');
  assert(Number.isFinite(result.width)&&Number.isFinite(result.height));assertions++;
  for(const position of result.positions.values()){assert(Number.isFinite(position.x)&&Number.isFinite(position.y));assertions++;}
 }
 // State must survive reading/return, including camera object, filters and scroll.
 m.run('globalThis.before={...initialDemo(),q:"persist",tags:["red"],expanded:[1],boardScroll:177,cameras:{test:{x:8,y:9,z:1.2}}}');
 const after=m.run('reduceDemo(reduceDemo(before,{type:"OPEN",id:1,scroll:177}),{type:"RETURN"})');
 for(const k of ['q','tags','expanded','boardScroll','cameras'])eq(plain(after[k]),plain(m.run(`before.${k}`)),`${c.id}/return/${k}`);
}
let filterChecks=0;
for(const platform of ['github','gitlab']){
 const c=cases.find(c=>c.id===platform+'-filter-matrix'),m=model(c.dataset);
 for(const v of vectors[platform]){m.ctx.input=v.input;const p=m.run('projection({...initialDemo(),...input})');eq(list(p.hits),v.expected.hits,platform+'/filter/hits '+JSON.stringify(v.input));eq(list(p.retained),v.expected.retained,platform+'/filter/ancestors');filterChecks++;}
}
for(const c of invalid){assert.throws(()=>validateDataset(c.data),undefined,c.id);assertions++;}
for(const c of adapterCases()){
 if(c.error){assert.throws(()=>normalize(c.raw),new RegExp(c.error),c.id);assertions++;continue;}
 const d=normalize(c.raw);validateDataset(d);
 eq(d.issues.map(i=>[i.id,i.parent]),c.parents,c.id+'/parents');
 eq(d.edges.map(e=>[e.from,e.to,e.kind]).sort(),c.edges.toSorted(),c.id+'/edges');
 eq(d.warnings.length,c.warnings,c.id+'/warnings');
}
for(const gap of coverage.gaps)assert(cases.some(c=>c.id===gap.supplement)||aliases.some(c=>c.id===gap.supplement));
const representativeChecks={};
for(const platform of ['github','gitlab']){
 const file=platform==='github'?resolve(dir,'real-github.json'):resolve(base,'../../../../data/billboard-graph/fixtures/real-gitlab.json');
 if(!existsSync(file)){representativeChecks[platform]='NOT_AVAILABLE';continue;}
 const d=JSON.parse(readFileSync(file));validateDataset(d);const observed=new Set(features(d).flatMap(r=>r.keys));
 eq([...observed].sort(),coverage.archives[platform].features,platform+'/representative feature preservation');
 const signatures=new Set(features(d).map(r=>r.keys.join('|')));
 for(const s of coverage.archives[platform].signatures){assert(signatures.has(s),platform+'/lost co-occurrence signature '+s);assertions++;}
 representativeChecks[platform]='PASS';
}
const tinyModel=model(cases[0].dataset);
const install=tinyModel.run('(data)=>{currentData=data;demoIssues=data.issues;demoEdges=data.edges;}');
const exhaustive=checkTinyGraphs(install,tinyModel.run('scopeFor'));
const sourceHashes=Object.fromEntries(['prototype.js','fixture.js','real-data.mjs','dataset-normalization.mjs','data-evidence.mjs','dataset-validation.mjs','fixtures/catalog.json','fixtures/filter-vectors.json'].map(name=>[name,createHash('sha256').update(readFileSync(resolve(base,name))).digest('hex')]));
const receipt={status:'PASS',representativeChecks,cases:cases.length,aliasCases:aliases.length,filterVectors:filterChecks,invalidCases:invalid.length,adapterCases:adapterCases().length,assertions,exhaustive,limits:coverage.bounds,sourceHashes,notClaimed:coverage.excluded};
writeFileSync(resolve(dir,'verification.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt,null,2));
