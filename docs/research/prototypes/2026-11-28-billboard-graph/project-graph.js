import {forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY} from 'd3-force';
import {select} from 'd3-selection';
import {zoom, zoomIdentity, zoomTransform} from 'd3-zoom';

export function remember() { demo.atlasPage=scrollY; }
export function switchView(view) {
 if (demo.view===view) return;
 if (demo.view==='atlas') remember();
 if (demo.view==='billboard') demo.pageScroll=scrollY;
 if ($('p-reader').open) $('p-reader').close();
 demo={...demo,view,graphFromAtlas:false};
 message='';
 renderDemo();
 window.scrollTo(0,view==='atlas'?demo.atlasPage??0:demo.pageScroll??0);
 document.querySelector('[data-project-view="'+view+'"]').focus({preventScroll:true});
}
export function syncNavigation() {
 for(const b of document.querySelectorAll('[data-project-view]')){
  b.setAttribute('aria-pressed',String(b.dataset.projectView===(demo.view==='billboard'?'billboard':'atlas')));
  b.onclick=()=>switchView(b.dataset.projectView);
 }
}

function constellation(issues,width,height) {
 const nodes=issues.map(i=>({id:i.id,issue:i,degree:0,type:issueKindTag(i),hasChildren:childItems(i.id).length>0}));
 const byId=new Map(nodes.map(n=>[n.id,n]));
 const links=[];
 function connect(from,to,kind) {
  if(!byId.has(from)||!byId.has(to))return;
  byId.get(from).degree++;byId.get(to).degree++;
  links.push({source:from,target:to,kind});
 }
 for(const e of demoEdges)connect(e.from,e.to,e.kind);
 for(const i of issues)connect(i.parent,i.id,'parent');
 const sim=forceSimulation(nodes).force('links',forceLink(links).id(n=>n.id).distance(l=>l.kind==='parent'?53:78).strength(.32))
  .force('charge',forceManyBody().strength(-120)).force('space',forceCollide(13))
  .force('x',forceX().strength(.043)).force('y',forceY().strength(.065)).stop();
 sim.tick(175);
 const xs=nodes.map(n=>n.x),ys=nodes.map(n=>n.y);
 const minX=Math.min(...xs),minY=Math.min(...ys),dx=Math.max(...xs)-minX,dy=Math.max(...ys)-minY;
 for (const n of nodes) {
  n.x=dx?26+(n.x-minX)/dx*(width-52):width/2;
  n.y=dy?34+(n.y-minY)/dy*(height-82):height/2;
 }
 return {nodes,links};
}

function edgePath({source:a,target:b}) {
 const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
 if(!len)return `M ${a.x-2} ${a.y-4} c -18 -22 22 -22 5 0`;
 const bend=Math.min(26,len*.12)/len;
 return `M${a.x} ${a.y} Q${(a.x+b.x)/2-dy*bend} ${(a.y+b.y)/2+dx*bend} ${b.x-7*dx/len} ${b.y-7*dy/len}`;
}

export function render() {
 const issues=demoIssues.filter(i=>matches(demo,i));
 $('p-main').innerHTML=`<section class="star-map" aria-label="项目关系图"><header><h2>项目关系图</h2><span>${issues.length} 个 Issue</span></header>
 <svg class="star-sky" aria-label="可平移和缩放的 Issue 总图" tabindex="0"><defs><marker id="star-arrow" viewBox="0 0 7 7" refX="6" refY="3.5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 7 3.5 0 7z" fill="#b7cac4"/></marker><radialGradient id="star-halo"><stop stop-color="white" stop-opacity=".56"/><stop offset=".35" stop-color="white" stop-opacity=".17"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><g class="sky-dust" aria-hidden="true"></g><g class="star-world"></g></svg>
 <footer><div class="star-caption"><div class="star-key"><span>◆ Map</span><span>◎ 含子单</span><span>─ 父子</span><span>→ blocks</span><span>┄ 关联</span></div><span class="star-note" role="status">${issues.length?'拖动平移 · 滚轮缩放 · 点星查看原文':'当前筛选下没有 Issue'}</span></div><div class="star-controls"><button data-camera="out" aria-label="缩小">−</button><button data-camera="fit" aria-label="还原全图">全图</button><button data-camera="in" aria-label="放大">＋</button></div></footer></section>`;
 const root=$('p-main').querySelector('.star-map'),svg=root.querySelector('svg.star-sky'),world=svg.querySelector('.star-world'),note=root.querySelector('.star-note');
 const width=svg.clientWidth||720,height=svg.clientHeight||500;
 svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
 // Fixed, sparse background separates decorative dust from interactive Issue stars.
 let seed=931;const random=()=>((seed=seed*16807%2147483647)/2147483647);
 svg.querySelector('.sky-dust').innerHTML=Array.from({length:140},()=>`<circle cx="${random()*width}" cy="${random()*height}" r="${.3+random()*.55}" opacity="${.12+random()*.42}"/>`).join('');
 const {nodes,links}=constellation(issues,width,height);
 world.innerHTML=links.map(e=>`<path class="star-edge ${e.kind}" data-from="${e.source.id}" data-to="${e.target.id}" d="${edgePath(e)}" ${e.kind==='blocks'?'marker-end="url(#star-arrow)"':''}/>`).join('')+nodes.map(n=>{
  const isMap=n.type===mapTag,r=isMap||n.hasChildren?5.5:n.degree?4.2:3;
  return `<g class="star-node ${n.issue.status}${isMap?' map':''}" ${n.type?`data-kind="${safe(n.type)}" style="${tagStyle(n.type)}"`:''} data-atlas-node="${n.id}" transform="translate(${n.x} ${n.y})" tabindex="0" role="button" aria-haspopup="dialog" aria-label="预览 #${n.id} ${safe(n.issue.title)}，${safe(n.issue.tags.join('、')||'无标签')}"><title>#${n.id} ${safe(n.issue.title)} · ${safe(n.issue.tags.join(' · ')||'无标签')}</title><circle r="${r*3.1}" fill="url(#star-halo)"/><circle class="star-hit" r="${r+6}" fill="transparent"/>${n.hasChildren?`<circle r="${r+3.3}" class="star-orbit"/>`:''}${isMap?'<path d="M0 -7 L7 0 0 7 -7 0Z" class="star-core"/>':`<circle r="${r}" class="star-core"/>`}</g>`;
 }).join('')+'<g class="star-labels" aria-hidden="true"></g>';
 const ordered=[...nodes].sort((a,b)=>Number(b.type===mapTag)-Number(a.type===mapTag)||b.degree-a.degree||a.id-b.id);
 let active=null;
 const camera=zoom().extent([[0,0],[width,height]]).scaleExtent([.55,5]).on('zoom',({transform:t})=>{
  demo.starCamera={x:t.x,y:t.y,k:t.k};
  world.setAttribute('transform',t.toString());labels(t);
 });
 function labels(t) {
  const rects=[],out=[],named=new Set();
  // Spread the first labels across the viewport before filling denser neighborhoods.
  const zones=new Set(),spaced=[],rest=[];
  for(const n of ordered){
   const key=Math.floor(t.applyX(n.x)/170)+':'+Math.floor(t.applyY(n.y)/100);
   if(zones.has(key))rest.push(n);else{zones.add(key);spaced.push(n);}
  }
  const candidates=[...spaced,...rest];
  for(const n of active?[active,...candidates.filter(i=>i!==active)]:candidates) {
   const x=t.applyX(n.x),y=t.applyY(n.y)+14,featured=n===active;
   const title=[...n.issue.title],limit=featured?26:15;
   const kind=n.type||n.issue.tags[0];
   const category=demo.tags.length===1&&demo.tags[0]===kind?null:kind;
   const suffix=category?' · '+category:'';
   const prefix='#'+n.id+' '+title.slice(0,limit).join('')+(title.length>limit?'…':'');
   const label=prefix+suffix;
   const w=Array.from(label).reduce((sum,c)=>sum+(c.charCodeAt(0)>255?12:7),0);
   const left=Math.max(4,Math.min(width-w-4,x-w/2));
   if(x<0||x>width||y<5||y+16>height)continue;
   if(!featured&&nodes.some(other=>other!==n&&t.applyX(other.x)>left-5&&t.applyX(other.x)<left+w+5&&Math.abs(t.applyY(other.y)-y-5)<10))continue;
   if(!featured&&rects.some(r=>left<r.right+6&&left+w+6>r.left&&y<r.bottom+7&&y+17>r.top))continue;
   named.add(n.id);
   rects.push({left,right:left+w,top:y,bottom:y+14});
   out.push(`<text x="${t.invertX(left)}" y="${t.invertY(y+10)}" style="font-size:${12/t.k}px" class="${featured?'active':''}">${safe(prefix)}${category?`<tspan class="star-tag" style="${tagStyle(category)}">${safe(suffix)}</tspan>`:''}</text>`);
   if(out.length>=Math.min(36,Math.max(5,Math.round(width/95)*t.k+3)))break;
  }
  // Give remaining stars their number wherever it fits at the current zoom.
  const dots=nodes.map(n=>({n,x:t.applyX(n.x),y:t.applyY(n.y)}));
  for(const {n,x,y} of dots){
   if(named.has(n.id)||x<0||x>width||y<0||y>height)continue;
   const id='#'+n.id,w=id.length*7;
   for(const [left,top] of [[x+7,y-8],[x-7-w,y-8],[x-w/2,y+8],[x-w/2,y-22]]){
    const right=left+w,bottom=top+13;
    if(left<3||right>width-3||top<2||bottom>height-2)continue;
    if(rects.some(r=>left<r.right+3&&right+3>r.left&&top<r.bottom+2&&bottom+2>r.top))continue;
    if(dots.some(dot=>dot.n!==n&&dot.x>left-4&&dot.x<right+4&&dot.y>top-4&&dot.y<bottom+4))continue;
    out.push(`<text class="star-number" x="${t.invertX(left)}" y="${t.invertY(bottom-2)}" style="font-size:${11/t.k}px">${id}</text>`);
    rects.push({left,right,top,bottom});break;
   }
  }
  world.querySelector('.star-labels').innerHTML=out.join('');
 }
 function inspect(el) {
  const id=el?Number(el.dataset.atlasNode):null;
  if((active?.id??null)===id)return;
  world.querySelector('[data-inspected]')?.removeAttribute('data-inspected');
  el?.setAttribute('data-inspected','');
  active=nodes.find(n=>n.id===id);
  for(const p of world.querySelectorAll('.star-edge'))p.classList.toggle('lit',active!=null&&(Number(p.dataset.from)===active.id||Number(p.dataset.to)===active.id));
  if(active){
   // Active peers already have preview links. Keep closed and unresolved edges visible as records.
   const openBefore=new Set(activePeers(active.issue,'before')),openAfter=new Set(activePeers(active.issue,'after'));
   const blockers=demoEdges.filter(e=>e.kind==='blocks'&&e.to===active.id&&!openBefore.has(e.from)).map(e=>'#'+e.from);
   const blocked=demoEdges.filter(e=>e.kind==='blocks'&&e.from===active.id&&!openAfter.has(e.to)).map(e=>'#'+e.to);
   note.innerHTML=[safe(`#${active.id} ${active.issue.title}`),dependencyBadges(active.issue),tagBadges(active.issue),
    blockers.length?'blocked by '+blockers.join(' '):'',blocked.length?'blocks '+blocked.join(' '):''].filter(Boolean).join(' ｜ ');
  }else if(nodes.length)note.textContent='拖动平移 · 滚轮缩放 · 点星查看原文';
  labels(zoomTransform(svg));
 }
 const selection=select(svg).call(camera).on('dblclick.zoom',null),saved=demo.starCamera;
 selection.call(camera.transform,saved?zoomIdentity.translate(saved.x,saved.y).scale(saved.k):zoomIdentity);
 // Dismissing a modal can generate pointerover on the newly exposed star under the close button.
 // Only an actual pointer move should replace the inspection restored by focus.
 svg.onpointermove=e=>{
  if(!e.movementX&&!e.movementY)return;
  const node=e.target.closest('[data-atlas-node]');
  if(node)inspect(node);
 };
 svg.addEventListener('focusin',e=>inspect(e.target.closest('[data-atlas-node]')));

 function preview(n){
  world.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  n.setAttribute('aria-current','true');
  n.focus({preventScroll:true});inspect(n);
  showReader(Number(n.dataset.atlasNode));
 }
 svg.onclick=e=>{const n=e.target.closest('[data-atlas-node]');if(n&&!e.defaultPrevented)preview(n);};
 svg.onkeydown=e=>{
  const n=e.target.closest('[data-atlas-node]');
  if(n&&['Enter',' '].includes(e.key)){e.preventDefault();preview(n);return;}
  const pan={ArrowRight:[-45,0],ArrowLeft:[45,0],ArrowUp:[0,45],ArrowDown:[0,-45]}[e.key];
  if(pan){e.preventDefault();selection.call(camera.translateBy,...pan);}
 };
 for(const b of root.querySelectorAll('[data-camera]'))b.onclick=()=>b.dataset.camera==='fit'?selection.call(camera.transform,zoomIdentity):selection.call(camera.scaleBy,b.dataset.camera==='in'?1.35:1/1.35);
}
