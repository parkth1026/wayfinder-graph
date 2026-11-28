// PROTOTYPE: build one offline HTML. Product sources are read/copied, never edited.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url));
const repo=resolve(here,'../../../..');
mkdirSync(resolve(here,'source'),{recursive:true});
const manifest={date:'2026-11-28',head:execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),files:[]};
for(const name of ['graph.ts','styles.css']){
 const relative=`web-src/${name}`, bytes=readFileSync(resolve(repo,relative));
 writeFileSync(resolve(here,'source',name),bytes);
 manifest.files.push({path:relative,sha256:createHash('sha256').update(bytes).digest('hex')});
}
writeFileSync(resolve(here,'source/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
let graph=stripTypeScriptTypes(readFileSync(resolve(here,'source/graph.ts'),'utf8'))
 .replace(/^import[^;]+;\s*$/gm,'').replace(/^export /gm,'');
// Display wording only. The snapshot above remains byte-identical to product source.
graph=graph.replaceAll('归属见卡片Map标签','归属见卡片目标标签').replaceAll('Map #','目标 #').replaceAll('无所属Map','无所属目标').replaceAll('返回列表','返回 Billboard').replaceAll('阅读焦点','阅读目标').replaceAll('外部依赖','范围外');
// Prototype-only guard: external successors/relates have no outgoing blocker lane.
// Leave these at their ordinary depth instead of assigning a non-array lane index.
graph=graph.replace('if (isMap && node.external) {','if (isMap && node.external && edges.some(e => e.kind === "blocks" && e.from === node.iid)) {');
const css=readFileSync(resolve(here,'source/styles.css'),'utf8')+'\n'+readFileSync(resolve(here,'prototype.css'),'utf8');
const js=readFileSync(resolve(here,'fixture.js'),'utf8')+'\n'+graph+'\n'+readFileSync(resolve(here,'prototype.js'),'utf8');
const html=readFileSync(resolve(here,'shell.html'),'utf8').replace('/* INLINE_STYLE */',css).replace('/* INLINE_SCRIPT */',js.replaceAll('</script','<\\/script'));
writeFileSync(resolve(here,'index.html'),html);
console.log('Built offline prototype: '+resolve(here,'index.html'));
