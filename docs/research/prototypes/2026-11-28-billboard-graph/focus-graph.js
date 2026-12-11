// A one-hop projection for reading a single Issue at normal text size.
function mountFocusGraph() {
 const focus = demo.focus;
 const host = $('p-graph-host');
 const area = host.querySelector('.graph-area');
 function settings() { return demo.graphViews[focus] ??= {}; }
 const incoming = new Set(), outgoing = new Set(), related = new Set();
 for (const e of demoEdges) {
  if (e.from !== focus && e.to !== focus) continue;
  if (e.kind === 'relates') related.add(e.from === focus ? e.to : e.from);
  else {
   if (e.to === focus) incoming.add(e.from);
   if (e.from === focus) outgoing.add(e.to);
  }
 }
 const hasDirect = Boolean(incoming.size || outgoing.size || related.size);
 const controls = document.createElement('div');
 controls.className = 'p-graph-switch';
 controls.innerHTML = '<div role="group" aria-label="关系视图"><button data-graph-mode="direct">直接关系</button><button data-graph-mode="all">全图</button></div>';
 const panel = document.createElement('section');
 panel.className = 'p-direct-graph';
 panel.setAttribute('aria-label', '当前 Issue 的直接关系');
 host.prepend(panel);
 document.querySelector('.p-graph-top').append(controls);
 const narrow = matchMedia('(max-width: 999px)');
 function node(id, group) {
  const i = itemById(id);
  if (!i) return `<div class="p-direct-node unavailable"><span>#${id}</span><strong>当前数据中不可读</strong></div>`;
  const state = i.status === 'closed' ? '已关闭' : '未关闭';
  return `<button type="button" class="p-direct-node" data-direct-node="${id}" data-group="${group}" aria-haspopup="dialog" title="${safe(i.title)}" aria-label="预览 #${id} ${safe(i.title)}，${state}，${safe(i.tags.join('、')||'无标签')}"><span class="p-direct-id"><i class="p-issue-icon ${i.status==='closed'?'closed':''}" aria-hidden="true"></i>#${id} <small>${state}</small></span><strong>${safe(i.title)}</strong><span class="direct-tags">${safe(i.tags.join(' · ')||'无标签')}</span></button>`;
 }
 function lane(group, title, ids) {
  const all = [...ids].sort((a,b)=>a-b);
  const expanded = settings()[group] === true;
  return `<section class="p-direct-lane" data-lane="${group}"><h3>${title} <span>${all.length}</span></h3><div class="p-direct-stack">${all.map(id=>node(id,group)).join('') || '<p>未记录</p>'}
  ${all.length>3?`<button type="button" class="p-direct-more" data-more="${group}" aria-expanded="${expanded}">收起</button>`:''}</div></section>`;
 }
 function draw() {
  panel.innerHTML = `<div class="p-direct-stages">${lane('before',`阻塞 #${focus}`,incoming)}
   <section class="p-direct-lane" data-lane="current"><h3>当前 Issue</h3><div class="p-direct-stack">${node(focus,'current')}</div></section>
   ${lane('after',`被 #${focus} 阻塞`,outgoing)}<svg class="p-direct-lines" aria-hidden="true"></svg></div>
   ${related.size?lane('related','普通关联 · 无方向',related):''}`;
  renderIssueComponents(panel);
  panel.dataset.crowdedLane=incoming.size>=outgoing.size*2 && incoming.size>=4?'before':
   outgoing.size>=incoming.size*2 && outgoing.size>=4?'after':'balanced';
 }
 // At desktop half-width, spend available height on real neighbours before folding.
 function fitLanes(){
  const half=matchMedia('(min-width:621px) and (max-width:1100px)').matches;
  const style=getComputedStyle(panel);
  const budget=panel.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom);
  const slot=parseFloat(style.getPropertyValue('--direct-row-height'));
  for(const more of panel.querySelectorAll('[data-more]')){
   const group=more.dataset.more,stack=more.parentElement;
   const nodes=[...stack.querySelectorAll('.p-direct-node')];
   let limit=3;
   if(half && group!=='related'){
    const heading=stack.previousElementSibling;
    const room=budget-heading.offsetHeight-parseFloat(getComputedStyle(heading).marginBottom);
    const gap=parseFloat(getComputedStyle(stack).rowGap);
    const capacity=Math.floor((room+gap)/(slot+gap));
    limit=capacity>=nodes.length?nodes.length:Math.max(2,Math.floor((room-32)/(slot+gap)));
   }
   const expanded=settings()[group]===true;
   nodes.forEach((el,index)=>{el.hidden=!expanded && index>=limit;});
   more.hidden=limit>=nodes.length;
   more.setAttribute('aria-expanded',String(expanded));
   more.textContent=expanded?'收起':`展开其余 ${nodes.length-limit} 项`;
  }
 }
 function connect() {
  const stages = panel.firstElementChild;
  if (!stages || panel.hidden) return;
  const svg = stages.querySelector('svg'), bounds = stages.getBoundingClientRect();
  const box = el => {const r=el.getBoundingClientRect();return {x:r.left-bounds.left,y:r.top-bounds.top,w:r.width,h:r.height};};
  const target = box(stages.querySelector('[data-lane="current"] .p-direct-node'));
  const paths = [];
  for (const group of ['before','after']) {
   const inlet = group === 'before';
   const lane = stages.querySelector(`[data-lane="${group}"]`);
   const ends = [...lane.querySelectorAll('.p-direct-node:not([hidden]),.p-direct-more[aria-expanded="false"]:not([hidden])')];
   ends.forEach((el,index) => {
    const n=box(el), offset=(index+1)/(ends.length+1);
    const a = inlet ? {x:n.x+n.w,y:n.y+n.h/2} : {x:target.x+target.w,y:target.y+target.h*offset};
    const b = inlet ? {x:target.x,y:target.y+target.h*offset} : {x:n.x,y:n.y+n.h/2};
    const bend = a.x+(b.x-a.x)*(inlet?1-offset:offset);
    const d = Math.abs(a.y-b.y)<1 ? `M${a.x} ${a.y}H${b.x}` : roundedDiagramPath([a,{x:bend,y:a.y},{x:bend,y:b.y},b],[]);
    paths.push(`<path d="${d}" marker-end="url(#p-direct-arrow)"/>`);
   });
  }
  svg.innerHTML = `<defs><marker id="p-direct-arrow" markerUnits="userSpaceOnUse" markerWidth="7" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L7 4 L0 8Z"/></marker></defs>${paths.join('')}`;
 }
 function select() {
  const dense = incoming.size + outgoing.size >= 8;
  const mode = settings().mode ?? ((narrow.matches && hasDirect) || dense ? 'direct' : 'all');
  area.hidden = mode !== 'all';
  panel.hidden = mode !== 'direct';
  for (const button of controls.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.graphMode===mode));
  if (!panel.hidden) {fitLanes();connect();}
 }
 controls.onclick = event => {
  const mode = event.target.closest('button')?.dataset.graphMode;
  if (mode) {settings().mode=mode;select();}
 };
 panel.onclick = event => {
  const button = event.target.closest('button');
  if (button?.dataset.more) {
   const key=button.dataset.more;settings()[key]=!settings()[key];select();
   button.focus({preventScroll:true});
  } else if (button?.dataset.directNode) showReader(Number(button.dataset.directNode));
 };
 draw();select();
 // The canvas stays mounted during preview and mode changes, preserving its camera.
 const resize = new ResizeObserver(select);
 resize.observe(host);
 graphCtx.releaseFocusGraph = () => resize.disconnect();
}
