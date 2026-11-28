// The graph and reader below are byte-identical production snapshots, served from baseline-source.
import {renderGraph} from '/current/graph.js';
import {openReader,renderReader,readerBack} from '/current/reader.js';
import {entries,get,detail} from './fixture.mjs';
const focus=Number(new URL(location.href).searchParams.get('focus')||103);
if(new URL(location.href).searchParams.has('embed')){
 document.querySelectorAll('.sourcebar,.toolbar,.summary,.footer').forEach(e=>e.style.display='none');
 document.querySelector('.app').style.maxWidth='none';
 document.querySelector('.app').style.border='0';
}
const ctx={
 state:{projectId:'demo/reading',selected:focus,view:'graph',cameras:{},filters:{},reader:null},
 dom:{mainContent:document.getElementById('mainContent')},
 projects:[{id:'demo/reading',name:'reading-demo',path:'example/reading-demo'}],
 backendInfo:{source:{platform:'github',baseUrl:'https://github.com'},platform:'github'},
 projectEpoch:1,detailCache:new Map(),syncedAt:'2026-11-28T10:00:00+08:00',
 api:{issueDetail:async(_p,iid)=>({issue:detail(iid)})},
 rememberPosition(){},save(){},persistHistory(){},reportError(e){document.getElementById('footer').textContent=String(e);},
 navigate(){document.getElementById('footer').textContent='本对照只挂载真实关系图与阅读器；完整列表/归属树属于现有产品，本原型未重建。';},
 openReader(iid){return openReader(ctx,iid);}
};
document.getElementById('repository').textContent='example / reading-demo';
document.getElementById('identity').textContent='GitHub · 模拟只读快照';
document.getElementById('pageTitle').textContent='Issue 关系';
document.getElementById('resultSummary').textContent='同一份样例 · 12 个事项 · 现有模块直接渲染';
document.getElementById('footer').textContent='现有关系图 + 阅读器 · 真实代码，模拟数据；未接入完整后端';
document.getElementById('query').disabled=true;
document.getElementById('query').placeholder='此对照固定样例，避免搜索结果影响比较';
for(const id of ['repository','connectionButton','settingsButton','filtersButton','syncButton']) document.getElementById(id).disabled=true;
document.querySelectorAll('[data-view]').forEach(b=>{b.disabled=b.dataset.view!=='graph';b.setAttribute('aria-pressed',String(b.dataset.view==='graph'));});
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>document.getElementById(b.dataset.close).close());
document.querySelectorAll('[data-reader-tab]').forEach(b=>b.onclick=()=>{ctx.state.reader.tab=b.dataset.readerTab;renderReader(ctx);});
document.getElementById('readerBack').onclick=()=>readerBack(ctx);
const graph=await fetch(`/api/graph?focus=${focus}`).then(r=>r.json());
renderGraph(ctx,graph,new Set(entries.map(e=>e.iid)),false);
window.addEventListener('message',e=>{if(e.origin!==location.origin)return;if(e.data?.type==='openBaselineIssue')ctx.openReader(e.data.iid);});
