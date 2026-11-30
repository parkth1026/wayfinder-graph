// Extra navigation checks against frozen inputs. Never regenerates the golden oracle.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
import {checkGoldenInventory,sha256,readGoldenFile} from './golden-inventory.mjs';
import {dataPaths} from '../../../../fixtures/issues/paths.mjs';
const base=fileURLToPath(new URL('.',import.meta.url));
const inventory=checkGoldenInventory({publicOnly:true});
const read=name=>readFileSync(resolve(base,name),'utf8');
const inputs=JSON.parse(readGoldenFile(resolve(base,'fixtures/golden/v1/inputs.json')));
const expected=JSON.parse(read('fixtures/golden/v1/expected.json'));
const fixture=read('fixture.js'),pure=read('prototype.js').split('let demo=initialDemo()')[0];
const graph=stripTypeScriptTypes(read('source/graph.ts')).replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
const camera=read('reading-ui.js').split('function relationSentence')[0];
let assertions=0,journeys=0;
const eq=(got,want,label)=>{assert.deepEqual(JSON.parse(JSON.stringify(got)),want,label);assertions++;};
for(const c of inputs.cases.filter(c=>c.focus!=null)){
 const ctx=vm.createContext({githubSnapshot:c.dataset,structuredClone});
 vm.runInContext(fixture+'\n'+pure+'\n'+graph+'\n'+camera,ctx);
 ctx.focus=c.focus;
 const run=code=>vm.runInContext(code,ctx,{timeout:2000});
 run('var before={...initialDemo(),q:"persist",tags:["red"],expanded:[1,2],cameras:{retained:{x:3,y:4,z:1.2}}}; var entered=reduceDemo(before,{type:"OPEN",id:focus,scroll:177,pageScroll:321}); var expanded=reduceDemo(entered,{type:"EXTRA"}); var returned=reduceDemo(expanded,{type:"RETURN"}); var reopened=reduceDemo(returned,{type:"OPEN",id:focus});');
 eq(run('reopened.extra'),true,c.id+'/expanded scope retained');
 eq(run('reopened.boardScroll'),177,c.id+'/directory scroll retained');
 eq(run('reopened.pageScroll'),321,c.id+'/page scroll retained');
 eq(run('returned.selected'),c.focus,c.id+'/return selection');
 for(const key of ['q','tags','expanded','cameras'])eq(run(`reopened.${key}`),JSON.parse(JSON.stringify(run(`before.${key}`))),c.id+'/'+key);
 const scope=run('scopeFor(reopened)'),want=expected.cases[c.id].expanded??expected.cases[c.id].scope;
 for(const key of ['members','known','unknown','further'])eq([...scope[key]].sort((a,b)=>a-b),want[key],c.id+'/expanded '+key);
 eq(run('reduceDemo(reopened,{type:"OPEN",id:999999}).extra'),false,c.id+'/other target has independent expansion');
 eq(run('reduceDemo(reopened,{type:"RESET"}).graphViews'),{},c.id+'/reset clears graph views');
 const added=want.known.find(id=>!expected.cases[c.id].scope.known.includes(id));
 if(added!=null){ctx.added=added;run('var collapsed=reduceDemo({...reopened,selected:added,graphViews:{[focus]:{extra:true,factsOpen:true}}},{type:"EXTRA"});');eq(run('collapsed.selected'),c.focus,c.id+'/collapse removes invisible selection');eq(run('collapsed.graphViews[focus].factsOpen'),true,c.id+'/range toggle retains evidence panel');}
 // Actual camera helper must choose a readable, centered target when fit would be 25%.
 run('var demo={focus}; var wideRefs={width:26448,height:188,scroll:{clientWidth:760,clientHeight:400},inner:{querySelector:()=>({style:{left:"24px",top:"24px"}})}};');
 eq(run('startReadingCamera({},wideRefs)'),{x:264,y:126,z:1},c.id+'/wide initial camera');
 journeys++;
}
const names=['prototype.js','reading-ui.js','prototype.css','build.mjs','index.html','prototype.bundle.js','prototype.bundle.css','check-reading-state.mjs'];
const receipt={status:'PASS',manifestSha256:inventory.manifestSha256,journeys,assertions,sourceHashes:Object.fromEntries(names.map(n=>[n,sha256(read(n))])),browserChecks:'Separate CUA receipt; this script does not claim DOM verification.'};
const out=resolve(dataPaths.results,'billboard-graph/reading-state');mkdirSync(out,{recursive:true});
writeFileSync(resolve(out,'reading-state-verification.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt,null,2));
