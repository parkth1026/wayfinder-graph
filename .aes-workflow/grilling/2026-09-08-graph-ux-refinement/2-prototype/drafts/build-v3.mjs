import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const dir=dirname(fileURLToPath(import.meta.url)),src=join(dir,'v3');
const repo=resolve(dir,'../../../../..');
const vendor=join(repo,'.aes-agents/graph-ux-prototype-20260909/vendor');
const asset=path=>readFileSync(path,'utf8');
const names=['template.html','app.css','graph.css','model.js','graph.js','app.js','data.json'];
for(const name of names)if(!existsSync(join(src,name)))throw new Error(`Not ready: ${name}`);
let html=asset(join(src,'template.html'));
html=`<!-- draft v3 | published ${new Date().toISOString()}\n     用户意见：按完整UX建议制作新prototype，使用subagent并复用既有数据\n     状态：待用户确认；真实快照与受控模拟均非实时平台连接 -->\n${html}`;
const data=asset(join(src,'data.json')).replaceAll('<','\\u003c').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029');
JSON.parse(data);
const libs=[['marked 18.0.5',join(vendor,'marked-18.0.5.umd.js')],['DOMPurify 3.4.15',join(vendor,'package/dist/purify.min.js')]];
const code=libs.map(([name,path])=>`/* ${name} */\n${asset(path).replace(/^\/\/# sourceMappingURL=.*$/gm,'')}`).concat(['model.js','graph.js','app.js'].map(name=>`/* ${name} */\n${asset(join(src,name))}`));
for(const name of ['model.js','graph.js','app.js'])new Function(asset(join(src,name)));
const replacements={
  '<!--V3_DATA-->':`<script id="v3-data" type="application/json">${data}</script>`,
  '<!--V3_STYLES-->':`<style>${asset(join(src,'app.css'))}\n${asset(join(src,'graph.css'))}</style>`,
  '<!--V3_SCRIPTS-->':code.map(js=>`<script>${js.replace(/<\/script/gi,'<\\/script')}</script>`).join('\n'),
};
for(const [marker,value]of Object.entries(replacements)){if(!html.includes(marker))throw new Error(`Missing marker ${marker}`);html=html.replace(marker,()=>value);}
html+='\n<!-- 新增：统一数据/状态驱动的项目、查询、树、焦点图、真实正文讨论、交接与恢复；复用441真实Issue及既有规模夹具。保留：GitLab+GitHub.com、只读、Windows凭据复用优先、一后端一身份、aes-agent同源视觉、居中阅读器。此文件不证明真实认证/发行/配额性能验收。 -->\n';
const out=join(dir,'v3-mock.html');writeFileSync(out,html);
const parsed=JSON.parse(asset(join(src,'data.json')));
const metadata={builtAt:new Date().toISOString(),output:out,bytes:Buffer.byteLength(html),sha256:createHash('sha256').update(html).digest('hex'),repos:parsed.repos.length,issues:parsed.issues.length,edges:parsed.edges.length,sourceFiles:names.map(name=>({name,sha256:createHash('sha256').update(asset(join(src,name))).digest('hex')})),libraries:libs.map(([name,path])=>({name,sha256:createHash('sha256').update(asset(path)).digest('hex')})),status:'DRAFT_UNCONFIRMED'};
writeFileSync(join(dir,'v3-build.json'),JSON.stringify(metadata,null,2));console.log(JSON.stringify({bytes:metadata.bytes,repos:metadata.repos,issues:metadata.issues,edges:metadata.edges,sha256:metadata.sha256,output:out}));
