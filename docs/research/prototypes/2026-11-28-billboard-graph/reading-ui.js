// Prototype presentation/navigation only. No changes to golden membership or edge facts.
let readerTrail=[],readerId=null,readerGraphOrigin=null;
function startReadingCamera(ctx,{scroll,inner,width,height}){
 const fit=fitCamera(width,height,scroll.clientWidth,scroll.clientHeight);
 if(fit.z>=0.6)return fit;
 const target=inner.querySelector(`[data-iid="${demo.focus}"]`);
 return target?{x:scroll.clientWidth/2-parseFloat(target.style.left)-NODE_W/2,y:scroll.clientHeight/2-parseFloat(target.style.top)-NODE_H/2,z:1}:fit;
}
function relationSentence(e){const label=id=>`#${id}${itemById(id)?'':'（不可读，状态未知）'}`;return `${label(e.from)} ${e.kind==='blocks'?'阻塞 →':'关联 ↔'} ${label(e.to)}`;}
function bindIssueReaders(root){root.querySelectorAll('[data-read-issue]').forEach(b=>b.onclick=()=>showReader(Number(b.dataset.readIssue)));}
function enhanceGraph(scope,hits){
 const host=$('p-graph-host'),filtered=hasFilters(demo),focus=itemById(demo.focus);
 const heading=host.querySelector('.graph-heading');
 heading.querySelector('span').innerHTML=`<b>阅读目标 #${focus.id} · ${safe(focus.title)}</b><br><span class="muted">目标自身 + ${scope.members.size-1} 个后代 · ${scope.known.filter(id=>!scope.members.has(id)).length} 个范围外事项${filtered?` · ${scope.known.filter(id=>hits.has(id)).length} 个筛选命中`:' · 无筛选'}；筛选不裁掉关系。</span>`;
 const legend=host.querySelector('#graphLegend');legend.classList.remove('hidden');legend.classList.add('p-inline-legend');legend.innerHTML='<span>红箭头：前置 → 后续</span><span>绿虚线：普通关联，无方向</span><span>虚线卡片：范围外</span><span>归属看“父事项”；不由连线推断</span>';
 const legendButton=[...host.querySelectorAll('button')].find(b=>b.textContent==='图例');if(legendButton)legendButton.hidden=true;
 const locate=document.createElement('button');locate.textContent='定位阅读目标';locate.onclick=()=>{graphCtx.locateNode(demo.focus,true);host.querySelector(`[data-iid="${demo.focus}"]`)?.focus({preventScroll:true});};host.querySelector('.graph-tools .row').prepend(locate);
 for(const card of host.querySelectorAll('.graph-node')){
  const id=Number(card.dataset.iid),i=itemById(id),external=!scope.members.has(id),target=id===demo.focus;
  card.classList.toggle('p-reading-target',target);card.title=i.title;
  const role=target?'阅读目标':external?'范围外':'目标内';
  card.innerHTML=`<span class="p-card-top">#${id} · ${i.status==='closed'?'已关闭':'未关闭'} <span>${role}</span></span><strong>${safe(i.title)}</strong><span class="p-node-meta"><span>${i.parent==null?'未记录父事项':`父事项 #${i.parent}`}</span>${filtered?`<span class="${hits.has(id)?'p-hit-label':'muted'}">${hits.has(id)?'筛选命中':'未命中筛选'}</span>`:''}</span>`;
  card.setAttribute('aria-label',`阅读 #${id} ${i.title}，${i.status==='closed'?'已关闭':'未关闭'}，${role}${i.parent==null?'':`，父事项 #${i.parent}`}${filtered?hits.has(id)?'，筛选命中':'，未命中筛选':''}`);
 }
 const edges=demoEdges.filter(e=>scope.ids.has(e.from)&&scope.ids.has(e.to));
 const unknownEdges=edges.filter(e=>!itemById(e.from)||!itemById(e.to));
 const warning=host.querySelector('.notice');if(warning){warning.innerHTML=`<strong>有 ${scope.unknown.length} 个关系节点不可读，图中未绘制其连线：</strong>${unknownEdges.map(e=>{const known=itemById(e.from)?e.from:e.to;return `<span>${safe(relationSentence(e))} <button data-read-issue="${known}">阅读 #${known} 的依据</button></span>`;}).join('')}`;bindIssueReaders(warning);}
 // A relates line on the same pair as blocks was entirely hidden under the red path.
 const related=edges.filter(e=>e.kind==='relates'&&itemById(e.from)&&itemById(e.to)),lines=[...host.querySelectorAll('svg line')];
 related.forEach((e,index)=>{if(!edges.some(b=>b.kind==='blocks'&&((b.from===e.from&&b.to===e.to)||(b.from===e.to&&b.to===e.from))))return;
  const a=host.querySelector(`[data-iid="${e.from}"]`),b=host.querySelector(`[data-iid="${e.to}"]`);if(!a||!b||!lines[index])return;
  const x1=parseFloat(a.style.left)+NODE_W,y1=parseFloat(a.style.top)+NODE_H/2,x2=parseFloat(b.style.left)+NODE_W,y2=parseFloat(b.style.top)+NODE_H/2,lane=Math.max(x1,x2)+16;
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.classList.add('p-parallel-relation');path.setAttribute('d',`M${x1} ${y1}H${lane}V${y2}H${x2}`);path.setAttribute('stroke','#8edaba');path.setAttribute('stroke-width','2');path.setAttribute('stroke-dasharray','5 5');path.setAttribute('fill','none');lines[index].replaceWith(path);
 });
 const facts=document.createElement('details');facts.className='p-relation-facts';facts.innerHTML=`<summary>关系文字与依据（${edges.length} 条）</summary><p>归属、依赖和关联分别读取；已关闭事项的依赖记录仍保留。</p><ul>${edges.map(e=>`<li><strong>${safe(relationSentence(e))}</strong><small>${safe(relationSource(e))}</small>${[...new Set([e.from,e.to])].filter(itemById).map(id=>`<button data-read-issue="${id}">阅读 #${id}</button>`).join(' ')}</li>`).join('')||'<li>当前范围没有依赖或关联线；事项之间的父子归属仍可从卡片读取。</li>'}</ul>`;
 const targetId=demo.focus;facts.open=demo.graphViews?.[targetId]?.factsOpen??false;
 facts.ontoggle=()=>{if(facts.isConnected)demo.graphViews={...demo.graphViews,[targetId]:{...demo.graphViews?.[targetId],factsOpen:facts.open}};};
 $('p-graph-facts').replaceChildren(facts);bindIssueReaders(facts);
}
function showReader(id,mode='follow'){
 const i=itemById(id);if(!i)return;const dialog=$('p-reader'),wasOpen=dialog.open;
 if(!wasOpen){readerTrail=[];readerGraphOrigin=id;}else if(mode!=='back'&&readerId!==id)readerTrail.push({id:readerId,scroll:dialog.scrollTop,follow:id});
 readerId=id;demo.selected=id;graphCtx.state.selected=id;
 document.querySelectorAll('.graph-node').forEach(card=>card.classList.toggle('focus',Number(card.dataset.iid)===id));
 const edges=demoEdges.filter(e=>e.from===id||e.to===id),previous=readerTrail.at(-1);
 const scope=demo.view==='graph'?scopeFor(demo):null,visible=scope?.known.includes(id),canExpand=scope&&!visible&&!demo.extra&&scopeFor({...demo,extra:true}).known.includes(id);
 const location=scope?`当前 Graph 目标 #${demo.focus} · ${scope.members.has(id)?'目标内事项':'范围外事项'} · ${visible?'已在当前图中':'未在当前图中显示'}`:'从 Billboard 阅读';
 $('p-reader-body').innerHTML=`<div class="p-reader-head"><span class="muted small">${demo.platform==='github'?'GitHub':'GitLab'} · ${['synthetic','fixture'].includes(currentData.mode)?'合成事项':'真实事项'} #${id}</span><form method="dialog"><button id="p-close-reader" aria-label="关闭事项阅读">关闭 ×</button></form></div>${previous?`<button id="p-reader-back" aria-label="返回上一个事项 #${previous.id}">← 返回 #${previous.id}</button>`:''}<h1 id="p-reader-title" tabindex="-1" autofocus>#${id} ${safe(i.title)}</h1><p class="muted">${safe(location)}</p>${scope?visible||canExpand?`<p><button id="p-reader-locate">${canExpand?"展开更远关系并定位":"在 Graph 中定位"} #${id}</button></p>`:'<p class="muted">当前范围不包含此事项；可继续阅读正文，关闭后回到原图。</p>':''}<p>${i.status==='closed'?'已关闭':'未关闭'} · ${safe(parentSource(i))}</p><p class="p-reader-copy">${safe(i.body||'（正文为空）')}</p>${i.url?`<p><a href="${safe(i.url)}" target="_blank" rel="noopener noreferrer">打开平台原始事项 ↗</a></p>`:''}<h3>关系与来源</h3>${edges.map(e=>{const other=e.from===id?e.to:e.from,known=itemById(other);return `<div class="p-relation"><div><strong>${safe(relationSentence(e))}</strong><small>${safe(relationSource(e))}</small><small>${known?`#${other} ${safe(known.title)} · ${known.status==='closed'?'已关闭；依赖或关联记录仍保留':'未关闭'}`:'该事项不可读，状态未知'}</small></div>${known?`<button data-follow="${other}" aria-label="继续阅读 #${other} ${safe(known.title)}">继续阅读 #${other}</button>`:'<span class="p-unknown">未知</span>'}</div>`;}).join('')||'<p class="muted">当前数据中未记录该事项的直接依赖或关联。</p>'}<h3>归属路径</h3><nav class="p-reader-path" aria-label="事项归属路径">${[...ancestorIds(id)].reverse().map(x=>`<button data-follow="${x}">#${x} ${safe(itemById(x).title)}</button>`).concat(`<span>#${id} ${safe(i.title)}</span>`).join('<span aria-hidden="true"> / </span>')}</nav><p class="muted small">关闭阅读器返回原视图。${safe(currentData.coverage??'合成演示数据')}</p>`;
 dialog.setAttribute('aria-labelledby','p-reader-title');
 dialog.querySelectorAll('[data-follow]').forEach(b=>b.onclick=()=>showReader(Number(b.dataset.follow)));
 if($('p-reader-locate'))$('p-reader-locate').onclick=()=>{dialog.close();if(canExpand)dispatch({type:'EXTRA'});graphCtx.locateNode(id,true);document.querySelector(`.graph-node[data-iid="${id}"]`)?.focus({preventScroll:true});document.querySelector('.graph-scroll')?.scrollIntoView({block:'nearest'});};if(previous)$('p-reader-back').onclick=readerBack;
 if(!wasOpen)dialog.showModal();dialog.scrollTop=0;$('p-reader-title').focus({preventScroll:true});updateObserve();
}
function readerBack(){const previous=readerTrail.pop();if(!previous)return;showReader(previous.id,'back');$('p-reader').scrollTop=previous.scroll;document.querySelector(`#p-reader [data-follow="${previous.follow}"]`)?.focus({preventScroll:true});}
$('p-reader').addEventListener('close',()=>{if(demo.view==='graph'&&!scopeFor(demo).known.includes(demo.selected)){demo.selected=scopeFor(demo).known.includes(readerGraphOrigin)?readerGraphOrigin:demo.focus;graphCtx.state.selected=demo.selected;document.querySelectorAll('.graph-node').forEach(card=>card.classList.toggle('focus',Number(card.dataset.iid)===demo.selected));updateObserve();}readerId=null;readerTrail=[];readerGraphOrigin=null;});
document.addEventListener('keydown',e=>{if(!e.altKey||e.key!=='ArrowLeft')return;if($('p-reader').open){e.preventDefault();if(readerTrail.length)readerBack();else $('p-reader').close();}else if(demo.view==='graph'){e.preventDefault();dispatch({type:'RETURN'});}});
