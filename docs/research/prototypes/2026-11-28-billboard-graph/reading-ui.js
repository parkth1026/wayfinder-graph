// Prototype presentation/navigation only. No changes to golden membership or edge facts.
let readerTrail=[],readerId=null,readerGraphOrigin=null;
let graphPreviewOrigin=null;
function rememberGraphPosition(){
 const canvas=document.querySelector('.graph-scroll');
 const key=graphCtx.state.projectId+':'+demo.focus;
 return {canvas,trigger:document.activeElement,camera:{...graphCtx.state.cameras[key]},x:canvas.scrollLeft,y:canvas.scrollTop,pageY:scrollY};
}
function resumeGraphPosition(){
 const origin=graphPreviewOrigin;
 if(!origin)return;
 if(origin.canvas.isConnected && demo.view==='graph' && !fullIssuePage()){
  graphCtx.restoreCamera(origin.camera);
  origin.trigger?.focus({preventScroll:true});
  origin.canvas.scrollTo(origin.x,origin.y);
  window.scrollTo(0,origin.pageY);
 }
 graphPreviewOrigin=null;
}
function startReadingCamera(ctx,{scroll,inner,width,height}){
 const fit=fitCamera(width,height,scroll.clientWidth,scroll.clientHeight);
 if(fit.z>=0.6)return fit;
 const target=inner.querySelector(`[data-iid="${demo.focus}"]`);
 return target?{x:scroll.clientWidth/2-parseFloat(target.style.left)-NODE_W/2,y:scroll.clientHeight/2-parseFloat(target.style.top)-NODE_H/2,z:1}:fit;
}
function relationSentence(e){const label=id=>`#${id}${itemById(id)?'':'（不可读，状态未知）'}`;return e.kind==='blocks'?`${label(e.to)} blocked by ${label(e.from)}`:`${label(e.from)} 关联 ↔ ${label(e.to)}`;}
function bindIssueReaders(root){root.querySelectorAll('[data-read-issue]').forEach(b=>b.onclick=()=>showReader(Number(b.dataset.readIssue)));}
// The Issue carries its own navigation. Preserve relation direction and actual parentage.
function issueNavigator(issue,edges) {
 const kids=descendants(issue.id).map(id=>({id}));
 const groups=[['children','子单',kids],['before','blocked by',edges.filter(e=>e.kind==='blocks'&&e.to===issue.id).map(e=>({id:e.from}))],
  ['after','blocks',edges.filter(e=>e.kind==='blocks'&&e.from===issue.id).map(e=>({id:e.to}))],
  ['related','普通关联',edges.filter(e=>e.kind==='relates').map(e=>({id:e.from===issue.id?e.to:e.from}))]].filter(g=>g[2].length);
 const parent=itemById(issue.parent);
 const head=parent?`<button class="issue-nav-parent" data-nav-issue="${parent.id}" aria-haspopup="dialog" title="${safe(parent.title)}">↑ 父单 #${parent.id}</button>`:'';

 function section(rows,key,state,label){
  const matches=rows.filter(({id})=>(itemById(id)?.status??'unknown')===state);
  if(!matches.length)return '';
  return `<section class="nav-status-group" data-nav-state="${state}"><h4>${label} <small>${matches.length}</small></h4>${matches.map(({id})=>{
   const other=itemById(id);
   if(!other)return `<span class="issue-nav-unknown">#${id} · 未收录</span>`;
   const via=key==='children'&&other.parent!==issue.id?`<span class="nav-via">父单 #${other.parent}</span>`:'';
   return `<div class="issue-nav-branch" data-nav-row="${id}"><button data-nav-issue="${id}" title="${safe(other.title)}" aria-haspopup="dialog"><small>#${id}</small><span class="nav-row-copy"><strong>${safe(other.title)}</strong></span></button><span class="nav-row-tags">${dependencyBadges(other)}${tagBadges(other)}${via}</span></div>`;
  }).join('')}</section>`;
 }
 if(!groups.length)return `<nav class="issue-map-nav nav-minimal" aria-label="Issue 关系导航">${head||'<span class="issue-nav-empty">暂无已记录的关系</span>'}</nav>`;
 return `<nav class="issue-map-nav" aria-label="Issue 关系导航"><header><button class="nav-disclose" aria-expanded="true"><i aria-hidden="true">⌄</i> Issue 导航</button>${groups.length===1?`<span class="nav-only-kind">${groups[0][1]} <small>${groups[0][2].length}</small></span>`:''}${head}</header>
 <div class="nav-content"><div class="issue-nav-tabs" role="group" aria-label="关系类型" ${groups.length===1?'hidden':''}>${groups.map(([key,label,rows],k)=>`<button data-nav-kind="${key}" data-total="${rows.length}" aria-pressed="${!k}">${label} <small>${rows.length}</small></button>`).join('')}</div>
 <div class="issue-nav-filter"><div class="nav-state-jumps" role="group" aria-label="关系单据状态">${[['open','开启'],['closed','已关闭'],['unknown','状态未知']].map(([state,label])=>`<button data-jump-state="${state}">${label} <small></small></button>`).join('')}</div><label><span class="sr-only">关系导航标签</span><select data-nav-tag aria-label="关系导航标签"></select></label></div>
 ${groups.map(([key,label,rows],k)=>`<div class="issue-nav-rows" data-nav-panel="${key}" aria-label="${label}" ${k?'hidden':''}>${section(rows,key,'open','开启')}${section(rows,key,'closed','已关闭')}${section(rows,key,'unknown','状态未知')}<p class="issue-nav-empty" hidden>此标签下没有匹配的 Issue</p></div>`).join('')}</div></nav>`;
}
// Scope label counts and the reading queue to one relationship at a time.
function activateIssueNav(nav,key,{tag,state,offset=0}={}){
 const filter=nav.querySelector('[data-nav-tag]');
 const panel=nav.querySelector(`[data-nav-panel="${key}"]`);
 for(const p of nav.querySelectorAll('[data-nav-panel]'))p.hidden=p!==panel;
 for(const button of nav.querySelectorAll('[data-nav-kind]'))button.setAttribute('aria-pressed',String(button.dataset.navKind===key));
 const previousTag=tag??filter.value;
 const issues=[...panel.querySelectorAll('[data-nav-issue]')].map(b=>itemById(Number(b.dataset.navIssue)));
 filter.innerHTML=issueTagOptions(issues,previousTag);
 const unknown=panel.querySelectorAll('.issue-nav-unknown').length;
 if(unknown)filter.options[0].textContent='全部标签 · '+(issues.length+unknown);
 const counts={open:0,closed:0,unknown:0};
 for(const group of panel.querySelectorAll('[data-nav-state]')){
  for(const row of group.querySelectorAll('.issue-nav-branch,.issue-nav-unknown')){
   const id=row.querySelector('button')?.dataset.navIssue;
   row.hidden=id?!issueTagMatches(itemById(Number(id)),filter.value):Boolean(filter.value);
   if(!row.hidden)counts[group.dataset.navState]++;
  }
 }
 const activeCount=nav.querySelector('.nav-only-kind small')||nav.querySelector(`[data-nav-kind="${key}"] small`);
 const total=issues.length+unknown;
 const matched=counts.open+counts.closed+counts.unknown;
 for(const b of nav.querySelectorAll('[data-nav-kind]'))b.querySelector('small').textContent=b.dataset.total;
 activeCount.textContent=filter.value?`${matched}/${total}`:total;
 const selected=counts[state]?state:Object.keys(counts).find(s=>counts[s]);
 for(const group of panel.querySelectorAll('[data-nav-state]'))group.hidden=group.dataset.navState!==selected;
 for(const b of nav.querySelectorAll('[data-jump-state]')){
  const s=b.dataset.jumpState;
  b.hidden=s==='unknown'&&!counts.unknown;
  b.disabled=!counts[s];b.setAttribute('aria-pressed',String(selected===s));
  b.querySelector('small').textContent=counts[s];
 }
 panel.querySelector('p.issue-nav-empty').hidden=Boolean(selected);
 panel.scrollTop=offset;
}

function captureIssueNav(root){
 const nav=root.querySelector('.issue-map-nav');
 const panel=nav?.querySelector('[data-nav-panel]:not([hidden])');
 if(!panel)return null;
 return {nav:panel.dataset.navPanel,tag:nav.querySelector('[data-nav-tag]').value,
  state:nav.querySelector('[data-jump-state][aria-pressed=true]')?.dataset.jumpState,
  expandedDependencies:[...root.querySelectorAll('.p-reader-meta [data-blocker-more][aria-expanded=true], [data-nav-panel]:not([hidden]) [data-blocker-more][aria-expanded=true]')].map(b=>{
   const {owner,direction}=b.closest('.dependency-badge').dataset;
   return {owner,direction,inNav:panel.contains(b)};
  }),
  collapsed:nav.querySelector('.nav-content').hidden,offset:panel.scrollTop};
}
function restoreIssueNav(root,saved){
 if(!saved?.nav)return;
 const nav=root.querySelector('.issue-map-nav');
 if(!nav?.querySelector(`[data-nav-panel="${saved.nav}"]`))return;
 const panel=nav.querySelector(`[data-nav-panel="${saved.nav}"]`);
 const expanded=saved.expandedDependencies??(saved.expandedBlockers??[]).map(owner=>({owner,direction:'before',inNav:true}));
 for(const {owner,direction,inNav} of expanded){
  const area=inNav?panel:root.querySelector('.p-reader-meta');
  const badge=area?.querySelector(`[data-owner="${Number(owner)}"][data-direction="${direction==='after'?'after':'before'}"]`);
  if(badge?.querySelector('[data-blocker-more]'))setBlockerExpansion(badge,true);
 }
 activateIssueNav(nav,saved.nav,saved);
 const content=nav.querySelector('.nav-content');
 content.hidden=Boolean(saved.collapsed);
 nav.querySelector('.nav-disclose').setAttribute('aria-expanded',String(!content.hidden));
}
function siblingControls(list,id){
 if(!list||list.ids.length<2)return '';
 const index=list.ids.indexOf(id);
 return `<nav class="nav-siblings" aria-label="同组 Issue 翻阅"><span>${safe(list.caption)} · ${index+1}/${list.ids.length}</span>${[[-1,'↑ 上一单'],[1,'↓ 下一单']].map(([delta,text])=>`<button data-step="${delta}" ${list.ids[index+delta]==null?'disabled':''}>${text}</button>`).join('')}</nav>`;
}
let readerSiblings=null;
function showReader(id,mode='follow',siblings=null,dependencySource=null){
 const i=itemById(id);if(!i)return;const full=mode==='page',overPage=!full&&fullIssuePage(),dialog=full?$('p-issue-page'):$('p-reader'),wasOpen=dialog.open;
 if(!full)recordPreview(id,mode==='list');
 if(!wasOpen||mode==='list'){readerTrail=[];readerGraphOrigin=id;}else if(mode!=='back'&&mode!=='step'&&(readerId!==id||dependencySource)){
  readerTrail.push({id:readerId,scroll:dialog.scrollTop,siblings:readerSiblings,...captureIssueNav(dialog),
   follow:id,dependencySource,fromNav:!!document.activeElement?.closest('[data-nav-issue]')});
 }
 readerSiblings=siblings;readerId=id;demo.selected=id;graphCtx.state.selected=id;
 document.querySelectorAll('.graph-node').forEach(card=>card.classList.toggle('focus',Number(card.dataset.iid)===id));
 const edges=demoEdges.filter(e=>e.from===id||e.to===id),previous=readerTrail.at(-1);
 const atlasOrigin=!overPage&&!full&&demo.view==='atlas';
 const scopeDescription=atlasOrigin?'从项目星图 Graph 阅读':'从 Billboard 阅读';
 const platform=demo.platform==='github'?'GitHub':'GitLab';
 const fixture=['synthetic','fixture'].includes(currentData.mode);
 const status=i.status==='closed'?'已关闭':'未关闭';
 const sourceRecord=activeEvidence?.raw?.issues?.find(row=>(platform==='GitHub'?row.number:row.iid)===id);
 const author=sourceRecord?.user?.login??sourceRecord?.author?.username;
 const created=sourceRecord?.created_at?.slice(0,10);
 const nativeRepo=(platform==='GitHub'?'parkth1026/parking-agents':'neon/TWE/aes-agent');
 const canDiscuss=!fixture&&currentData.repo===nativeRepo&&location.protocol==='http:'&&location.hostname==='127.0.0.1';
 const target=full?dialog:$('p-reader-body');
 const account=sourceRecord?.user??sourceRecord?.author;
 const nativeAvatar=account?.avatar_url;
 const trustedAvatar=platform==='GitHub'?/^https:\/\/avatars\.githubusercontent\.com\//:/^https?:\/\/git\.51vr\.local\//;
 const avatar=nativeAvatar&&trustedAvatar.test(nativeAvatar)?`<img class="p-avatar" alt="" referrerpolicy="no-referrer" src="${safe(nativeAvatar)}">`:`<span aria-hidden="true" class="p-avatar">${safe((author||'?').slice(0,1).toUpperCase())}</span>`;
 const count=sourceRecord?.sub_issues_summary, children=childItems(id);
 const completed=count?.completed??children.filter(child=>child.status==='closed').length,totalChildren=count?.total??children.length;
 const progress=totalChildren?`<span class="p-progress" aria-label="子事项已完成 ${completed} / ${totalChildren}"><i style="--progress:${Math.round(completed/totalChildren*100)}%"></i> ${completed} / ${totalChildren}</span>`:'';
 const tags=i.tags.map(tagBadge).join(' ');
 const dateText=created?`<time datetime="${safe(created)}">${safe(created)}</time>`:'';
 const ownerMark=sourceRecord?.author_association==='OWNER'?'<span class="p-owner-badge">Owner</span>':'';
 const fullLink=safe(issueAddress(id)),listLink=safe(issueAddress());
 const underlying=overPage?Number($('p-issue-page').dataset.issueId):null;
 const listNav=`<a data-list-link href="${listLink}" aria-label="返回 Issue 列表"><span aria-hidden="true">←</span> Issue 列表</a>`;
 const toolbar=full?`<nav aria-label="Issue 导航" class="p-issue-nav">${listNav}<span class="p-reader-project">#${id}</span></nav>`:
 `<nav aria-label="Issue 导航" class="p-reader-head"><div class="p-reader-crumbs">${atlasOrigin?'<button id="p-back-to-graph">← 返回图中</button>':''}${listNav}${previous||underlying?`<button id="p-reader-back" aria-label="返回上一个事项 #${previous?.id??underlying}">← 返回 #${previous?.id??underlying}</button>`:`<span class="p-reader-project">#${id}</span>`}</div><div class="p-reader-tools"><a class="p-full-link" href="${fullLink}" aria-label="打开完整页面">完整页面 <span aria-hidden="true">↗</span></a><form method="dialog"><button id="p-close-reader" aria-label="关闭事项阅读" title="关闭预览">×</button></form></div></nav>`;
 target.innerHTML=`${toolbar}<div class="p-reading-column">
 ${siblingControls(siblings,id)}<div class="p-heading-row"><h1 id="p-reader-title" tabindex="-1">${safe(i.title)} <span>#${id}</span></h1>${full?'<button id="p-copy-issue" title="复制完整页面链接" aria-label="复制完整页面链接">⧉</button>':''}</div>
 <div class="p-reader-meta"><span class="p-state-pill ${i.status==='closed'?'closed':''}" aria-label="${status}"><span aria-hidden="true" class="p-status-glyph">${i.status==='closed'?'✓':'•'}</span>${i.status==='closed'?'Closed':'Open'}</span>${progress}${dependencyBadges(i)}<span class="issue-current-tags">${tagBadges(i)}</span>${canDiscuss?'<button id="p-jump-discussion">讨论</button>':''}${full?'<button id="p-meta-toggle" aria-controls="p-issue-attributes" aria-expanded="false">属性</button>':''}</div>
 ${issueNavigator(i,edges)}<div class="p-issue-columns"><div class="p-conversation">
 <section class="p-body-card"><header>${avatar}<strong>${safe(author||'作者未收录')}</strong> <span>${created?'opened on ':''}${dateText}</span>${ownerMark}</header>
 <article class="p-reader-copy">${issueMarkdown(i.body)}</article><details class="p-body-source"><summary>查看原始 Markdown</summary><pre>${safe(i.body||'（正文为空）')}</pre></details></section>
 <section id="p-discussion"><h3 tabindex="-1">Activity</h3><p class="muted" role="status">当前快照未收录讨论。</p><div class="p-comments"></div>${canDiscuss?'<button id="p-read-discussion">在线读取讨论</button>':''}</section></div>
 <aside id="p-issue-attributes" class="p-issue-aside" aria-label="Issue 属性"><section><h3>Assignees</h3><p>${safe(i.owner==='未分配'?'No one':i.owner||'No one')}</p></section><section><h3>Labels</h3><div>${tags||'None'}</div></section>
 ${sourceRecord&&'type' in sourceRecord?`<section><h3>Type</h3>${safe(sourceRecord.type?.name??sourceRecord.type??'No type')}</section>`:''}
 ${sourceRecord&&'milestone' in sourceRecord?`<section><h3>Milestone</h3>${safe(sourceRecord.milestone?.title??'No milestone')}</section>`:''}
 <section><h3>Source</h3>${platform} · ${fixture?'合成事项':'真实事项'}${i.url?`<p><a href="${safe(i.url)}" target="_blank" rel="noopener noreferrer">打开平台原始事项 ↗</a></p>`:''}</section></aside></div>
 <details class="p-more-relations"><summary>关系与来源 · ${edges.length}</summary>${edges.map(e=>{const other=e.from===id?e.to:e.from,known=itemById(other);return `<div class="p-relation"><div><strong>${safe(relationSentence(e))}</strong><small>${safe(relationSource(e))}</small><small>${known?`#${other} ${safe(known.title)} · ${known.status==='closed'?'已关闭；依赖或关联记录仍保留':'未关闭'}`:'该事项不可读，状态未知'}</small></div>${known?`<button data-follow="${other}" aria-label="继续阅读 #${other} ${safe(known.title)}">继续阅读 #${other}</button>`:'<span class="p-unknown">未知</span>'}</div>`;}).join('')||'<p class="muted">当前数据中未记录该事项的直接依赖或关联。</p>'}<h3>归属路径</h3><p class="muted">${safe(parentSource(i))}</p><nav class="p-reader-path" aria-label="事项归属路径">${[...ancestorIds(id)].reverse().map(x=>`<button data-follow="${x}">#${x} ${safe(itemById(x).title)}</button>`).concat(`<span>#${id} ${safe(i.title)}</span>`).join('<span aria-hidden="true"> / </span>')}</nav><p class="muted small">${safe(currentData.coverage??'合成演示数据')}</p></details></div>`;
 const prefix=overPage?'overlay-':'';
 renderIssueComponents(target);
 if(prefix)for(const el of target.querySelectorAll('[id]'))el.id=prefix+el.id;
 const control=name=>target.querySelector('#'+prefix+name);
 const nav=target.querySelector('.issue-map-nav');
 const filter=nav.querySelector('[data-nav-tag]');
 if(filter){
  const kind=()=>nav.querySelector('[data-nav-kind][aria-pressed=true]').dataset.navKind;
  const state=()=>nav.querySelector('[data-jump-state][aria-pressed=true]')?.dataset.jumpState;
  for(const b of nav.querySelectorAll('[data-nav-kind]'))b.onclick=()=>activateIssueNav(nav,b.dataset.navKind,{state:state()});
  for(const b of nav.querySelectorAll('[data-jump-state]'))b.onclick=()=>activateIssueNav(nav,kind(),{state:b.dataset.jumpState});
  filter.onchange=()=>activateIssueNav(nav,kind(),{state:state()});
  const disclosure=nav.querySelector('.nav-disclose'),content=nav.querySelector('.nav-content');
  disclosure.onclick=()=>{content.hidden=!content.hidden;disclosure.setAttribute('aria-expanded',String(!content.hidden));};
  const reciprocal=dependencySource? (dependencySource.direction==='before'?'after':'before') : {upstream:'after',downstream:'before'}[mode];
  activateIssueNav(nav,reciprocal&&nav.querySelector(`[data-nav-panel="${reciprocal}"]`)?reciprocal:kind());
 }
 for(const b of nav.querySelectorAll('[data-nav-issue]'))b.onclick=()=>{
  const group=b.closest('[data-nav-state]'),id=Number(b.dataset.navIssue);
  if(!group){showReader(id);return;}
  const ids=[...group.querySelectorAll('.issue-nav-branch:not([hidden]) [data-nav-issue]')].map(el=>Number(el.dataset.navIssue));
  const relation=nav.querySelector('[data-nav-kind][aria-pressed=true]').firstChild.textContent.trim();
  const category=filter.value?filter.value==='none'?'无标签':filter.value.slice(1):'全部标签';
  const mode={before:'upstream',after:'downstream'}[group.closest('[data-nav-panel]').dataset.navPanel]||'follow';
  showReader(id,mode,{ids,caption:`#${i.id} ${relation} · ${category} · ${group.dataset.navState==='open'?'开启':'已关闭'}`});
 };
 for(const b of target.querySelectorAll('[data-step]'))b.onclick=()=>{
  showReader(siblings.ids[siblings.ids.indexOf(id)+Number(b.dataset.step)],'step',siblings);
  const next=target.querySelector(`[data-step="${b.dataset.step}"]:not(:disabled)`)||target.querySelector('[data-step]:not(:disabled)');
  next?.focus({preventScroll:true});
 };
 target.querySelector('[data-list-link]').onclick=event=>{
  if(plainLinkClick(event)){event.preventDefault();returnToIssueList();}
 };
 if(!full&&readerTrail.length){
  const close=control('p-close-reader');
  close.title='关闭此预览并返回 #'+previous.id;
  close.onclick=event=>{event.preventDefault();readerBack();};
 }
 if(!full)target.querySelector('.p-full-link').onclick=event=>{
  if(plainLinkClick(event)){event.preventDefault();enterFullIssue(id);}
 };
 if(full)control('p-meta-toggle').onclick=event=>{
  const expanded=event.currentTarget.getAttribute('aria-expanded')==='true';
  event.currentTarget.setAttribute('aria-expanded',String(!expanded));
  dialog.classList.toggle('p-attributes-open',!expanded);
 };
 if(full)control('p-copy-issue').onclick=async event=>{
  const button=event.currentTarget;
  try{await navigator.clipboard.writeText(new URL(issueAddress(id),location.href).href);button.textContent='已复制';}
  catch{button.textContent='请复制地址栏链接';}
 };
 dialog.setAttribute('aria-labelledby',prefix+'p-reader-title');
 target.querySelectorAll('[data-follow]').forEach(b=>b.onclick=()=>showReader(Number(b.dataset.follow)));
 if(control('p-back-to-graph'))control('p-back-to-graph').onclick=()=>dialog.close();
 if(control('p-reader-back'))control('p-reader-back').onclick=previous?readerBack:()=>dialog.close();
 if(canDiscuss){
  const section=control('p-discussion'),button=control('p-read-discussion'),feedback=section.querySelector('[role=status]');
  let page=1,total=0;
  control('p-jump-discussion').onclick=()=>{
   section.scrollIntoView({block:'start'});section.querySelector('h3').focus({preventScroll:true});
   if(!total&&!button.disabled&&!button.hidden)button.click();
  };
  button.onclick=async()=>{
   button.disabled=true;feedback.textContent='正在读取平台讨论…';
   try{
    const params=new URLSearchParams({platform:currentData.platform,id,page});
    const response=await fetch('/api/discussion?'+params,{signal:AbortSignal.timeout(65000)});
    if(!response.ok)throw Error();
    const {items,more}=await response.json();
    if(!section.isConnected)return;
    for(const note of items){
     const comment=document.createElement('article');comment.className='p-comment';
     comment.innerHTML=`<header><strong>${safe(note.author)}</strong> · ${safe(note.createdAt?.slice(0,10))}${note.system?' · 系统记录':''}</header><div class="p-reader-copy">${issueMarkdown(note.body)}</div>`;
     bindBodyReferences(comment.querySelector('.p-reader-copy'),i);section.querySelector('.p-comments').append(comment);
    }
    renderIssueComponents(section);
    total+=items.length;page++;
    feedback.textContent=total?`在线讨论 · 已读取 ${total} 条`:'已在线核对，暂无讨论。';
    button.hidden=!more;button.textContent='读取更多讨论';
   }catch{feedback.textContent='在线讨论读取失败，可以重试。';}
   finally{button.disabled=false;}
  };
 }
 bindBodyReferences(target.querySelector('.p-reader-copy'),i);
 const origin=readerGraphOrigin;
 document.querySelectorAll('[data-row]').forEach(row=>row.classList.toggle('p-selected',Number(row.dataset.row)===origin));
 if(!full&&!wasOpen)openIssuePanel();dialog.scrollTop=0;if(!full)control('p-reader-title').focus({preventScroll:true});updateObserve();
}
function readerBack(){
 const previous=readerTrail.pop();if(!previous)return;
 showReader(previous.id,'back',previous.siblings);
 const dialog=$('p-reader');
 restoreIssueNav(dialog,previous);
 const source=previous.dependencySource??previous.blockerSource;
 if(source){
  const {owner,inNav,expanded,direction='before'}=source;
  const root=inNav?dialog.querySelector('[data-nav-panel]:not([hidden])'):dialog.querySelector('.p-reader-meta');
  const badge=root?.querySelector(`[data-owner="${owner}"][data-direction="${direction}"]`);
  if(badge&&expanded)setBlockerExpansion(badge,true);
  if(inNav&&root)root.scrollTop=previous.offset;
  dialog.scrollTop=previous.scroll;
  badge?.querySelector(`[data-dependency-target="${previous.follow}"]`)?.focus({preventScroll:true});
  return;
 }
 dialog.scrollTop=previous.scroll;
 const selector=previous.fromNav?`[data-nav-issue="${previous.follow}"]`:`[data-follow="${previous.follow}"]`;
 [...dialog.querySelectorAll(selector)].find(b=>b.getClientRects().length)?.focus({preventScroll:true});
}

function setBlockerExpansion(badge,expanded){
 const extra=badge.querySelector('.blocked-extra'),button=badge.querySelector('[data-blocker-more]');
 extra.hidden=!expanded;button.setAttribute('aria-expanded',String(expanded));
 button.textContent=expanded?'收起':'+'+extra.children.length;
}
document.addEventListener('click',event=>{
 const more=event.target.closest('[data-blocker-more]');
 if(more){setBlockerExpansion(more.closest('.dependency-badge'),more.getAttribute('aria-expanded')==='false');return;}
 const link=event.target.closest('a[data-dependency-target]');
 if(!link||!plainLinkClick(event))return;
 event.preventDefault();link.focus({preventScroll:true});
 const badge=link.closest('.dependency-badge');
 const source={owner:Number(badge.dataset.owner),direction:badge.dataset.direction,inNav:!!link.closest('[data-nav-panel]'),expanded:!!badge.querySelector('[aria-expanded=true]')};
 const mode=badge.dataset.direction==='before'?'upstream':'downstream';
 showReader(Number(link.dataset.dependencyTarget),link.closest('#p-board')?'list':mode,null,source);
});
$('p-reader').addEventListener('cancel',event=>{
 if(readerTrail.length){event.preventDefault();readerBack();}
});

$('p-reader').addEventListener('close',()=>{if($('p-reader').open)return;clearPreviewAddress();document.body.classList.remove('p-split');readerId=null;readerTrail=[];readerGraphOrigin=null;});
document.addEventListener('keydown',e=>{if(!e.altKey||e.key!=='ArrowLeft')return;if($('p-reader').open){e.preventDefault();if(readerTrail.length)readerBack();else $('p-reader').close();}});

const splitScreen=matchMedia('(min-width: 1000px)');
function openIssuePanel(){
 const split=!fullIssuePage()&&splitScreen.matches&&demo.view==='billboard';
 document.body.classList.toggle('p-split',split);
 if(split)$('p-reader').show();else $('p-reader').showModal();
}
splitScreen.addEventListener('change',()=>{
 const dialog=$('p-reader');
 if(!dialog.open||fullIssuePage()||demo.view!=='billboard')return;
 const offset=dialog.scrollTop,focus=document.activeElement;
 dialog.close();openIssuePanel();dialog.scrollTop=offset;
 if(dialog.contains(focus))focus.focus({preventScroll:true});
});
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&document.body.classList.contains('p-split')&&$('p-reader').open){
  event.preventDefault();if(readerTrail.length)readerBack();else $('p-reader').close();
 }
});
function bindBodyReferences(article,issue){
 if(!issue.url)return;
 const issuesByPath=new Map();
 const key=url=>url.origin+url.pathname.replace('/-/work_items/','/-/issues/').replace(/\/$/,'');
 for(const item of demoIssues){
  if(!item.url)continue;
  try{issuesByPath.set(key(new URL(item.url)),item.id);}catch{continue;}
 }
 function bind(link,id){
  link.removeAttribute('target');link.href=issueAddress(id);link.dataset.follow=String(id);
  link.onclick=event=>{if(!plainLinkClick(event))return;event.preventDefault();showReader(id);};
 }
 for(const link of article.querySelectorAll('a[href]')){
  const url=new URL(link.href);
  if(!url.hash&&issuesByPath.has(key(url)))bind(link,issuesByPath.get(key(url)));
 }
 const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT),texts=[];
 while(walker.nextNode())if(!walker.currentNode.parentElement.closest('a,code,pre'))texts.push(walker.currentNode);
 for(const node of texts){
  const value=node.data,fragment=document.createDocumentFragment();let offset=0;
  for(const match of value.matchAll(/(?<![\w/#-])#(\d+)\b/g)){
   const other=itemById(Number(match[1]));if(!other?.url)continue;
   fragment.append(value.slice(offset,match.index));const link=document.createElement('a');
   link.textContent=match[0];link.href=other.url;bind(link,other.id);fragment.append(link);
   offset=match.index+match[0].length;
  }
  if(offset){fragment.append(value.slice(offset));node.replaceWith(fragment);}
 }
}
