// PROTOTYPE question: does all-level filtering -> Graph -> exact return feel coherent?
// Pure state/selection functions below have no DOM dependencies.
function initialDemo(){return {platform:currentData.platform,view:'billboard',q:'',tags:[],tagMatch:'any',tagMatchExplicit:false,status:'open',workflow:'all',expanded:[],collapsedDuringFilter:[],expandedDuringFilter:[],selected:null,focus:null,extra:false,boardScroll:0,cameras:{},graphViews:{},pageScroll:0};}
function hasFilters(s){return Boolean(s.q||s.untagged||s.tags.length||s.status!=='all'||s.workflow!=='all');}
function hasDeepFilter(s){return Boolean(s.q||s.untagged||s.tags.length||(s.platform==='github'&&s.workflow!=='all'));}
function matches(s,i){return (!s.q||`${i.id} ${i.title} ${i.tags.join(' ')}`.toLowerCase().includes(s.q.toLowerCase().replace(/^#/,'')))&&(s.status==='all'||i.status===s.status)&&(s.platform!=='github'||s.workflow==='all'||i.workflow===s.workflow)&&(!s.untagged||!i.tags.length)&&(!s.tags.length||(s.tagMatch==='all'?s.tags.every(t=>i.tags.includes(t)):s.tags.some(t=>i.tags.includes(t))));}
function projection(s){const hits=new Set(demoIssues.filter(i=>matches(s,i)).map(i=>i.id));const retained=new Set(hits);if(hasFilters(s))for(const id of hits)for(const p of ancestorIds(id))retained.add(p);return {hits,retained};}
function effectiveExpanded(s,p=projection(s)){if(!hasDeepFilter(s))return new Set(s.expanded);const set=new Set([...s.expanded,...(s.expandedDuringFilter||[])]);for(const id of p.hits)for(const a of ancestorIds(id))set.add(a);for(const id of s.collapsedDuringFilter||[])set.delete(id);return set;}
function reduceDemo(s,a){
 if(a.type==='RESET')return {...initialDemo(),platform:s.platform};
 if(a.type==='PLATFORM')return {...initialDemo(),platform:a.value};
 if(a.type==='FILTER'){
  const next={...s,[a.key]:a.value,tagMatchExplicit:a.key==='tagMatch'||s.tagMatchExplicit,collapsedDuringFilter:[],expandedDuringFilter:[],starCamera:null,boardScroll:0};
  if(a.key==='q'&&s.q&&!a.value)return {...next,status:'open',tagMatch:'any',tagMatchExplicit:false};
  return next;
 }
 if(a.type==='UNTAGGED')return {...s,untagged:!s.untagged,tags:[],collapsedDuringFilter:[],expandedDuringFilter:[],starCamera:null,boardScroll:0};
 if(a.type==='TAG')return {...s,untagged:false,collapsedDuringFilter:[],expandedDuringFilter:[],starCamera:null,tags:s.tags.includes(a.value)?s.tags.filter(t=>t!==a.value):[...s.tags,a.value],boardScroll:0};
 if(a.type==='CLEAR')return {...s,untagged:false,labelQuery:'',collapsedDuringFilter:[],expandedDuringFilter:[],starCamera:null,q:'',tags:[],tagMatch:'any',tagMatchExplicit:false,status:'open',workflow:'all',boardScroll:0};
 if(a.type==='TOGGLE'){
  if(hasDeepFilter(s)){
   const open=effectiveExpanded(s).has(a.id);
   const collapsed=(s.collapsedDuringFilter||[]).filter(id=>id!==a.id);
   const opened=(s.expandedDuringFilter||[]).filter(id=>id!==a.id);
   if(open)collapsed.push(a.id);else opened.push(a.id);
   return {...s,collapsedDuringFilter:collapsed,expandedDuringFilter:opened};
  }
  return {...s,expanded:s.expanded.includes(a.id)?s.expanded.filter(id=>id!==a.id):[...s.expanded,a.id]};
 }
 if(a.type==='REVEAL'){if(hasDeepFilter(s))return {...s,collapsedDuringFilter:[]};const p=projection(s);return {...s,expanded:[...new Set([...s.expanded,...[...p.hits].flatMap(ancestorIds)])]};}
 if(a.type==='OPEN')return {...s,view:'graph',focus:a.id,selected:a.id,returnSelected:a.id,extra:s.graphViews?.[a.id]?.extra??false,boardScroll:a.scroll??s.boardScroll,pageScroll:a.pageScroll??s.pageScroll};
 if(a.type==='RETURN')return {...s,view:'billboard',selected:s.returnSelected??s.selected};
 if(a.type==='EXTRA'){const next={...s,extra:!s.extra,graphViews:{...s.graphViews,[s.focus]:{...s.graphViews?.[s.focus],extra:!s.extra}}};return {...next,selected:scopeFor(next).known.includes(s.selected)?s.selected:s.focus};}
 return s;
}
function scopeFor(s){const children=descendants(s.focus);const members=new Set([s.focus,...children]);const ids=new Set(members);for(const e of demoEdges)if(members.has(e.from)||members.has(e.to)){ids.add(e.from);ids.add(e.to);}const direct=new Set(ids);if(s.extra)for(const e of demoEdges)if(direct.has(e.from)||direct.has(e.to)){ids.add(e.from);ids.add(e.to);}const further=new Set();for(const e of demoEdges)if(ids.has(e.from)||ids.has(e.to)){for(const id of [e.from,e.to])if(!ids.has(id)&&itemById(id))further.add(id);}return {members,ids,further,known:[...ids].filter(itemById),unknown:[...ids].filter(id=>!itemById(id))};}
let demo=initialDemo(),message='默认只列根事项。点击箭头展开，或筛选任意层级的事项。',lastTrigger=null;
const $=id=>document.getElementById(id);
const graphCtx={state:{projectId:'synthetic',selected:null,cameras:{}},dom:{mainContent:null},linksBlocked:false,save(){demo.cameras=graphCtx.state.cameras;updateObserve();},persistHistory(){},navigate(){dispatch({type:'RETURN'});},openReader(id){showReader(id);}};
function relationSource(e){if(currentData.mode!=='synthetic')return e.evidence;if(demo.platform==='github')return e.kind==='relates'?'模拟普通关联':`GitHub 原生依赖 · #${e.from} 阻塞 #${e.to}`;return e.kind==='relates'?'GitLab relation · relates_to':`#${e.to} 正文：Blocked by #${e.from}`;}
function parentSource(i){if(currentData.mode!=='synthetic')return i.parentEvidence??'本次采集范围内无父事项';return i.parent==null?'根事项':demo.platform==='github'?`GitHub 原生父事项 #${i.parent}`:`正文：Part of #${i.parent}`;}
function hasWorkflow(){return demo.platform==='github'&&demoIssues.some(i=>typeof i.workflow==='string');}
function statusText(i){return hasWorkflow()&&i.workflow?i.workflow:i.status==='closed'?'已关闭':'未关闭';}
function dispatch(a){if(a.type==='OPEN'&&demo.view==='billboard'){a.scroll=$('p-board')?.scrollTop??demo.boardScroll;a.pageScroll=window.scrollY;}const previousSelected=demo.selected;lastTrigger=document.activeElement;if($('p-reader').open)$('p-reader').close();demo=reduceDemo(demo,a);message=a.type==='RETURN'?'已返回 Billboard：筛选、展开、选择及滚动位置已恢复。':a.type==='OPEN'?'已进入 Graph：保留完整关系；虚线卡片表示范围外，文字标注筛选是否命中。':a.type==='REVEAL'?'已展开通向所有命中事项的祖先路径；未命中的旁支保持隐藏。':a.type==='PLATFORM'?'已切换模拟来源。两平台使用相同层级样例；GitLab 不提供原生工作流状态。':a.type==='EXTRA'?'仅改变关系阅读范围；Billboard 的筛选与展开保持。':'条件已更新；所有层级参与匹配，祖先用于保留路径。';renderDemo();if(a.type==='OPEN'){$('p-graph-title')?.focus({preventScroll:true});$('p-main').scrollIntoView({block:'start'});}else if(a.type==='RETURN')window.scrollTo({top:demo.pageScroll??0});else if(a.type==='EXTRA'){$('p-extra')?.focus({preventScroll:true});if(previousSelected!==demo.selected){graphCtx.locateNode(demo.selected,true);message='已收回更远关系，图内选择回到阅读目标。';updateObserve();}}}
function renderDemo(){
 graphCtx.releaseFocusGraph?.();
 $('p-source').textContent=currentData.mode==='fixture'?`合成 fixture · ${currentData.fixtureId}`:currentData.mode==='synthetic'?'合成边界样例':`${currentData.mode==='online'?'在线读取':'固定快照'} · ${currentData.capturedAt} · ${currentData.warnings.length} 条范围警告`;document.querySelector('.p-repo').textContent=currentData.repo;document.querySelector('.p-lab').textContent=['synthetic','fixture'].includes(currentData.mode)?'合成数据':'只读';
 document.title=`${demo.view==='atlas'?'Graph':'Issues'} · ${currentData.repo} · Wayfinder`;
 projectGraph.syncNavigation();
 syncProjectFilters();
 if(demo.view==='atlas')projectGraph.render();else renderBillboard();updateObserve();renderGuide();if(typeof renderDataProof==='function')renderDataProof();
 renderIssueComponents(document.querySelector('.p-shell'));
}
// The toolbar stays mounted when switching views or typing a search.
let filterDataset;
let projectPresetTags;
document.addEventListener('pointerdown',e=>{
 const panel=document.querySelector('#project-filters details[open]');
 if(panel&&!panel.contains(e.target))panel.open=false;
});
function syncProjectFilters(){
 const bar=$('project-filters');
 bar.hidden=false;
 if(filterDataset!==currentData){
  filterDataset=currentData;
  const labels=[...new Set(demoIssues.flatMap(i=>i.tags))].sort();
  const builtIn=[...tagHues.keys()].filter(t=>t.startsWith('wayfinder:'));
  projectPresetTags=new Set([...builtIn,...labels.filter(t=>t.startsWith('wayfinder:'))]);
  bar.innerHTML=`<input id="p-query" type="search" aria-label="搜索所有层级" placeholder="搜索标题、编号或标签…">
   <select id="p-status" aria-label="开闭状态"><option value="open">未关闭</option><option value="closed">已关闭</option><option value="all">状态：全部</option></select>
   <select id="p-workflow" aria-label="原生工作流状态" ${hasWorkflow()?'':'hidden disabled'}><option value="all">原生工作流：全部</option>${['Todo','In progress','In review','Done'].map(x=>`<option>${x}</option>`).join('')}</select>
   <details class="p-label-filter"><summary>更多标签 ▾</summary><div class="p-label-panel"><label for="p-label-search">查找标签</label><input id="p-label-search" type="search">
   <div class="p-label-options">${labels.map(t=>`<button class="p-chip" data-tag="${safe(t)}">${tagBadge(t)}</button>`).join('')}
   ${demoIssues.some(i=>!i.tags.length)?'<button class="p-chip" data-untagged>无标签</button>':''}</div>
   <select id="p-tagmatch" aria-label="标签组合"><option value="any">满足任一标签</option><option value="all">满足全部标签</option></select></div></details>
   <button id="p-clear" class="quiet small">清除条件</button>
   <div class="project-presets" role="group" aria-label="Wayfinder 快捷标签"><span>Wayfinder</span>${[...projectPresetTags].map(t=>
    `<button class="p-tag issue-tag${t===mapTag?' map-tag':''}" style="${tagStyle(t)}" data-preset="${safe(t)}" aria-label="${safe(t)}" title="${safe(t)}">${safe(t.slice('wayfinder:'.length))}</button>`).join('')}</div>
   <div class="p-active-tags"></div>`;
  const change=(key,value)=>dispatch({type:'FILTER',key,value});
  $('p-query').oninput=e=>change('q',e.target.value);
  $('p-status').onchange=e=>change('status',e.target.value);
  $('p-workflow').onchange=e=>change('workflow',e.target.value);
  $('p-tagmatch').onchange=e=>change('tagMatch',e.target.value);
  $('p-label-search').oninput=e=>{demo.labelQuery=e.target.value;syncProjectFilters();};
  bar.onclick=e=>{
   const button=e.target.closest('button');
   if(!button)return;
   const removing=button.closest('.p-active-tags');
   if(button.id==='p-clear')dispatch({type:'CLEAR'});
   else if(button.hasAttribute('data-untagged'))dispatch({type:'UNTAGGED'});
   else dispatch({type:'TAG',value:button.dataset.preset??button.dataset.tag??button.dataset.removeTag});
   if(removing)bar.querySelector('summary').focus({preventScroll:true});
  };
  const panel=bar.querySelector('details');
  panel.onkeydown=e=>{if(e.key==='Escape'){panel.open=false;panel.querySelector('summary').focus();}};
  panel.addEventListener('focusout',e=>{if(e.relatedTarget&&!panel.contains(e.relatedTarget))panel.open=false;});
 }
 for(const [id,value] of [['p-query',demo.q],['p-status',demo.status],['p-workflow',demo.workflow],['p-tagmatch',demo.tagMatch],['p-label-search',demo.labelQuery||'']]){
  if($(id).value!==value)$(id).value=value;
 }
 const query=(demo.labelQuery||'').toLowerCase();
 for(const button of bar.querySelectorAll('[data-preset],[data-tag],[data-untagged]')){
  const tag=button.dataset.preset??button.dataset.tag;
  button.setAttribute('aria-pressed',String(tag?demo.tags.includes(tag):!!demo.untagged));
  if(!button.hasAttribute('data-preset'))button.hidden=!(tag??'无标签').toLowerCase().includes(query);
 }
 bar.querySelector('summary').textContent=demo.tags.length>1?('标签 · '+(demo.tagMatch==='all'?'满足全部':'满足任一')+' ▾'):'更多标签 ▾';
 const extra=demo.tags.filter(t=>!projectPresetTags.has(t));
 bar.querySelector('.p-active-tags').innerHTML=extra.map(t=>`<button data-remove-tag="${safe(t)}" aria-label="移除标签 ${safe(t)}">${tagBadge(t)} ×</button>`).join('')+
  (demo.untagged?'<button data-untagged aria-label="移除无标签条件">无标签 ×</button>':'');
}
function renderBillboard(){
 const {hits,retained}=projection(demo),filtered=hasFilters(demo),deepFiltered=hasDeepFilter(demo),expandedSet=effectiveExpanded(demo,{hits,retained});const roots=demoIssues.filter(i=>i.parent==null&&retained.has(i.id));let shown=0;
 const rows=(i,depth)=>{
  shown++;
  const children=childItems(i.id), kids=children.filter(c=>retained.has(c.id));
  const expanded=expandedSet.has(i.id), hit=hits.has(i.id), closed=i.status==='closed';
  const toggle=children.length?`<button class="p-toggle" data-toggle="${i.id}" aria-expanded="${expanded}" aria-label="${expanded?'收起':'展开'} ${safe(i.title)}">${expanded?'▾':'▸'} ${children.length} 个子项</button>`:'';
  const match=filtered&&(!hit||demo.q||demo.tags.length||demo.untagged||demo.workflow!=='all')?`<span class="${hit?'p-hit-label':'p-path-label'}">${hit?'筛选命中':'祖先路径'}</span>`:'';
  const row=`<div class="p-item ${filtered&&!hit?'p-path':''} ${demo.selected===i.id?'p-selected':''}" data-row="${i.id}">
   <div class="p-title-wrap" style="--depth:${depth}"><span class="p-issue-icon ${closed?'closed':''}" role="img" aria-label="${closed?'已关闭':'未关闭'}"></span>
   <div class="p-title-copy"><button type="button" class="p-title" data-read="${i.id}" aria-haspopup="dialog">${safe(i.title)}</button>
   <div class="p-number"><span>#${i.id}</span>${toggle}${match}${i.owner&&i.owner!=='—'&&i.owner!=='未分配'?`<span>${safe(i.owner)}</span>`:''}${i.workflow?`<span>${safe(i.workflow)}</span>`:''}
   ${dependencyBadges(i)}${i.tags.map(tagBadge).join('')}</div></div></div>
   </div>`;
  return row+(expanded?kids.map(c=>rows(c,depth+1)).join(''):'');
 };
 const body=roots.map(i=>rows(i,0)).join('');
 const showReveal=!deepFiltered||(demo.collapsedDuringFilter||[]).length>0;
 $('p-main').innerHTML=`<section class="p-surface"><div class="p-summary"><span>${filtered?`${hits.size} 个事项命中 · 另保留 ${retained.size-hits.size} 个祖先路径节点`:`${demoIssues.length} 个 Issue · ${roots.length} 个根事项`}</span><button id="p-reveal" class="quiet small"${showReveal?'':' hidden'}>${deepFiltered?'展开命中路径':'展开全部层级'}</button></div><div class="p-board" id="p-board" tabindex="0" aria-label="Billboard 事项层级">${body||(demoIssues.length?'<div class="p-empty"><strong>没有匹配的事项</strong>试试清除某个状态或标签条件；隐藏不代表事项不存在。</div>':'<div class="p-empty"><strong>当前数据没有事项</strong>可切换其他数据来源或样例。</div>')}</div></section>`;
 $('p-reveal').onclick=()=>deepFiltered?dispatch({type:'REVEAL'}):(demo.expanded=demoIssues.filter(i=>childItems(i.id).length).map(i=>i.id),message='已展开全部层级。',renderDemo());
 document.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>{demo.boardScroll=$('p-board').scrollTop;dispatch({type:'TOGGLE',id:Number(b.dataset.toggle)});document.querySelector(`[data-toggle="${b.dataset.toggle}"]`)?.focus({preventScroll:true});});
 $('p-board').onclick=event=>{
  const row=event.target.closest('[data-row]');
  if(!row||event.target.closest('button:not([data-read]),a'))return;
  if(!event.target.closest('[data-read]')&&!window.getSelection().isCollapsed)return;
  showReader(Number(row.dataset.row),'list');
 };
 $('p-board').scrollTop=demo.boardScroll;$('p-board').onscroll=e=>{if(demo.view!=='billboard'||e.currentTarget!==$('p-board'))return;demo.boardScroll=e.currentTarget.scrollTop;updateObserve();};
 if(demo.selected&&!$('project-filters').contains(document.activeElement)){const b=document.querySelector(`[data-read="${demo.selected}"]`);if(b)b.focus({preventScroll:true});}
}
function filterDescription(){return [demo.q&&`搜索“${demo.q}”`,demo.status!=='all'&&(demo.status==='open'?'未关闭':'已关闭'),demo.workflow!=='all'&&demo.workflow,demo.untagged&&'无标签',demo.tags.length&&`标签 ${demo.tags.join(demo.tagMatch==='all'?' 且 ':' 或 ')}`].filter(Boolean).join(' · ')||'无筛选条件';}
function updateObserve(){const expandedCount=effectiveExpanded(demo).size;$('p-observe').innerHTML=`<div><span>当前视图 / 来源</span>${demo.view==='atlas'?'Graph':'Billboard'} · ${demo.platform==='github'?'GitHub':'GitLab'}</div><div><span>保留的筛选条件</span>${safe(filterDescription())}</div><div><span>目录状态</span>展开 ${expandedCount} 项 · 滚动 ${Math.round(demo.boardScroll)} px</div><div><span>当前选择</span>${demo.selected?'#'+demo.selected:'未选择'}</div>`;$('p-message').textContent=message;}
function renderGuide(){$('p-scenarios').replaceChildren();$('p-guide-desc').textContent='从列表或项目总图打开预览，在 Issue 导航中按关系、状态和标签阅读。固定快照可重复回归，在线读取会反映平台变化。';$('p-guide-steps').textContent=currentData.coverage+(currentData.warnings.length?' 范围警告：'+currentData.warnings.join('；'):'');}
$('p-platform').onchange=e=>dispatch({type:'PLATFORM',value:e.target.value});$('p-reset').onclick=()=>{if($('p-reader').open)$('p-reader').close();dispatch({type:'RESET'});};renderDemo();
