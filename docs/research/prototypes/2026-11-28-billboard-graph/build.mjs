// PROTOTYPE: build one offline HTML. Product sources are read/copied, never edited.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {loadIssueFixture,loadIssueFixtureEvidence,verifyIssueFixtureInventory,fixturesDir as issueFixturesDir} from '../../../../fixtures/index.mjs';
import {checkGoldenInventory,loadGoldenCatalog} from './golden-inventory.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const repo=resolve(here,'../../../..');
const issueInventory=verifyIssueFixtureInventory();if(issueInventory.status!=='PASS')throw Error('Project Issue fixtures incomplete: '+issueInventory.missing.join(', '));
if(existsSync(resolve(here,'fixtures/golden/v1/manifest.json')))checkGoldenInventory({publicOnly:true});
mkdirSync(resolve(here,'source'),{recursive:true});
const manifest={date:'2026-11-28',head:execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),files:[]};
// Refresh the historical product snapshot only when explicitly requested.
if(process.argv.includes('--refresh-source')){for(const name of ['graph.ts','styles.css']){
 const relative=`web-src/${name}`, bytes=readFileSync(resolve(repo,relative));
 writeFileSync(resolve(here,'source',name),bytes);
 manifest.files.push({path:relative,sha256:createHash('sha256').update(bytes).digest('hex')});
}
writeFileSync(resolve(here,'source/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
}
let graph=stripTypeScriptTypes(readFileSync(resolve(here,'source/graph.ts'),'utf8'))
 .replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
// Display wording only. The snapshot above remains byte-identical to product source.
graph=graph.replaceAll('归属见卡片Map标签','归属见卡片目标标签').replaceAll('Map #','目标 #').replaceAll('无所属Map','无所属目标').replaceAll('返回列表','返回 Billboard').replaceAll('阅读焦点','阅读目标').replaceAll('外部依赖','范围外');
// Prototype-only guard: external successors/relates have no outgoing blocker lane.
// Leave these at their ordinary depth instead of assigning a non-array lane index.
graph=graph.replace('if (isMap && node.external) {','if (isMap && node.external && edges.some(e => e.kind === "blocks" && e.from === node.iid)) {');
// Prototype camera hooks: keep very wide graphs readable and keyboard targets visible.
const cameraStart='state.cameras[key] || fitCamera(width, height, scroll.clientWidth, scroll.clientHeight)';
if(!graph.includes(cameraStart)||!graph.includes('fitButton.onclick = fit;'))throw new Error('Historical Graph camera seam changed');
graph=graph.replace(cameraStart,'state.cameras[key] || startReadingCamera(ctx, refs)');
graph=graph.replace('fitButton.onclick = fit;',`fitButton.onclick = fit;
  ctx.locateNode = (iid, readable = false) => {
    const card = inner.querySelector('[data-iid="' + iid + '"]');
    if (!card) return;
    const z = readable ? 1 : Math.max(0.65, camera.z);
    camera = { x: scroll.clientWidth / 2 - (parseFloat(card.style.left) + NODE_W / 2) * z,
      y: scroll.clientHeight / 2 - (parseFloat(card.style.top) + NODE_H / 2) * z, z };
    paint();
  };
  scroll.addEventListener('focusin', event => {
    const card = event.target.closest?.('.graph-node');
    if (!card) return;
    const r = card.getBoundingClientRect(), v = scroll.getBoundingClientRect();
    if (camera.z < 0.6 || r.left < v.left || r.right > v.right || r.top < v.top || r.bottom > v.bottom)
      ctx.locateNode(Number(card.dataset.iid));
  });`);
const css=readFileSync(resolve(here,'source/styles.css'),'utf8')+'\n'+readFileSync(resolve(here,'prototype.css'),'utf8');
const snapshot=(JSON.stringify(loadIssueFixture('recorded-github-parking-agents-20261129'),null,2)+'\n').replaceAll('<','\\u003c');
// Scope/filter expectations belong to this consumer; normalized input belongs to the project.
const consumerCatalog=loadGoldenCatalog();
for(const c of consumerCatalog.cases){const input=loadIssueFixture(c.id);if(JSON.stringify(input)!==JSON.stringify(c.dataset))throw Error('Project fixture differs from frozen consumer input: '+c.id);c.dataset=input;}
const catalog=(JSON.stringify(consumerCatalog,null,2)+'\n').replaceAll('<','\\u003c');
const validator=readFileSync(resolve(issueFixturesDir,'validate.mjs'),'utf8').replace(/^export /gm,'');
const portable=name=>readFileSync(resolve(here,name),'utf8').replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
const githubEvidence=loadIssueFixtureEvidence('recorded-github-parking-agents-20261129');
const vectors=readFileSync(resolve(here,'fixtures/filter-vectors.json'),'utf8').replaceAll('<','\\u003c');
const js='const githubSnapshot='+snapshot+';\nconst githubEvidence='+JSON.stringify(githubEvidence).replaceAll('<','\\u003c')+';\nconst fixtureVectors='+vectors+';\nconst fixtureCatalog='+catalog+';\n'+validator+'\n'+portable('dataset-normalization.mjs')+'\n'+portable('data-evidence.mjs')+'\n'+readFileSync(resolve(here,'fixture.js'),'utf8')+'\n'+graph+'\n'+readFileSync(resolve(here,'data-proof-ui.js'),'utf8')+'\n'+readFileSync(resolve(here,'prototype.js'),'utf8')+'\n'+readFileSync(resolve(here,'reading-ui.js'),'utf8')+'\n'+readFileSync(resolve(here,'data-ui.js'),'utf8');
// Version the small page entry; fixture payloads are only in ignored build outputs.
writeFileSync(resolve(here,'prototype.bundle.css'),css);
writeFileSync(resolve(here,'prototype.bundle.js'),js);
const html=readFileSync(resolve(here,'shell.html'),'utf8').replace('<style>/* INLINE_STYLE */</style>','<link rel="stylesheet" href="prototype.bundle.css">').replace('<script>/* INLINE_SCRIPT */</script>','<script src="prototype.bundle.js"></script>');
writeFileSync(resolve(here,'index.html'),html);
console.log('Built prototype entry + ignored local bundles: '+resolve(here,'index.html'));
