// Dependency ranks use SCCs so cycles cannot inflate the canvas to artificial depths.
// Cards wrap within a rank; membership, edge direction and scope remain unchanged.
function diagramBoard(nodes,edges){
 const ids=nodes.map(n=>n.iid).sort((a,b)=>a-b),known=new Set(ids);
 const outgoing=new Map(ids.map(id=>[id,[]]));
 for(const e of edges)if(e.kind==='blocks'&&known.has(e.from)&&known.has(e.to))outgoing.get(e.from).push(e.to);
 let clock=0;const index=new Map(),low=new Map(),stack=[],active=new Set(),groups=[];
 function visit(id){index.set(id,clock);low.set(id,clock++);stack.push(id);active.add(id);
  for(const next of outgoing.get(id)){if(!index.has(next)){visit(next);low.set(id,Math.min(low.get(id),low.get(next)));}else if(active.has(next))low.set(id,Math.min(low.get(id),index.get(next)));}
  if(low.get(id)===index.get(id)){const group=[];let next;do{next=stack.pop();active.delete(next);group.push(next);}while(next!==id);groups.push(group);}
 }
 ids.forEach(id=>{if(!index.has(id))visit(id);});
 const groupOf=new Map();groups.forEach((g,k)=>g.forEach(id=>groupOf.set(id,k)));
 const rank=new Map(groups.map((_,k)=>[k,0]));
 for(let pass=0;pass<groups.length;pass++){let changed=false;for(const e of edges){if(e.kind!=='blocks')continue;const a=groupOf.get(e.from),b=groupOf.get(e.to);if(a==null||b==null||a===b)continue;if(rank.get(b)<rank.get(a)+1){rank.set(b,rank.get(a)+1);changed=true;}}if(!changed)break;}
 const rows=new Map();for(const id of ids){const r=rank.get(groupOf.get(id));if(!rows.has(r))rows.set(r,[]);rows.get(r).push(id);}
 const gutter=edges.length>32?64+Math.ceil(edges.length/2)*16:64;
 const positions=new Map();let row=0;
 for(const [,list] of [...rows].sort((a,b)=>a[0]-b[0])){list.forEach((id,i)=>positions.set(id,{x:gutter+(i%4)*352,y:64+(row+Math.floor(i/4))*256}));row+=Math.ceil(list.length/4);}
 return {width:Math.min(4,Math.max(1,...[...rows.values()].map(r=>r.length)))*352+gutter*2-64,height:row*256+64,ranks:new Map(ids.map(id=>[id,rank.get(groupOf.get(id))])),positions};
}

function roundedDiagramPath(points,older){
 let d=`M${points[0].x} ${points[0].y}`;
 // Segment crossings are bridged on the newly drawn route. Corners use 8px elbows.
 function segment(a,b){
  const horizontal=a.y===b.y,forward=horizontal?b.x>a.x:b.y>a.y;
  const axis=p=>horizontal?p.x:p.y,start=axis(a),end=axis(b),crossings=[];
  for(const line of older){for(let i=1;i<line.length;i++){
   const c=line[i-1],e=line[i];if(horizontal?(c.x!==e.x):(c.y!==e.y))continue;
   const at=horizontal?c.x:c.y,along=horizontal?a.y:a.x,c0=horizontal?c.y:c.x,c1=horizontal?e.y:e.x;
   if(at>Math.min(start,end)+10&&at<Math.max(start,end)-10&&along>Math.min(c0,c1)&&along<Math.max(c0,c1))crossings.push(at);
  }}
  const unique=[...new Set(crossings)].sort((x,y)=>forward?x-y:y-x),sign=forward?1:-1;
  let last=null;
  for(const at of unique){if(last!=null&&Math.abs(at-last)<12)continue;last=at;
   if(horizontal)d+=`L${at-sign*6} ${a.y}a6 6 0 0 ${forward?1:0} ${sign*12} 0`;
   else d+=`L${a.x} ${at-sign*6}a6 6 0 0 ${forward?0:1} 0 ${sign*12}`;
  }
  d+=`L${b.x} ${b.y}`;
 }
 let previous=points[0];
 for(let i=1;i<points.length;i++){
  const b=points[i],c=points[i+1];if(!c){segment(previous,b);break;}
  const a=points[i-1],r=Math.min(8,(Math.abs(b.x-a.x)+Math.abs(b.y-a.y))/2,(Math.abs(c.x-b.x)+Math.abs(c.y-b.y))/2);
  const entry={x:b.x-Math.sign(b.x-a.x)*r,y:b.y-Math.sign(b.y-a.y)*r},exit={x:b.x+Math.sign(c.x-b.x)*r,y:b.y+Math.sign(c.y-b.y)*r};
  segment(previous,entry);const sweep=(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)>0?1:0;
  d+=`A${r} ${r} 0 0 ${sweep} ${exit.x} ${exit.y}`;previous=exit;
 }
 return d;
}

function diagramEdges(board,nodes,edges){
 const rects=nodes.map(n=>({...board.positions.get(n.iid),id:n.iid,w:NODE_W,h:NODE_H}));
 const byId=new Map(rects.map(r=>[r.id,r])),ports=new Map(),requests=new Map();
 const assignments=edges.map((e,k)=>{
  const a=byId.get(e.from),b=byId.get(e.to);if(!a||!b)return null;
  const sides=a.y<b.y?['bottom','top']:a.y>b.y?['top','bottom']:a.x<b.x?['right','left']:['left','right'];
  for(const [id,side,end] of [[e.from,sides[0],'from'],[e.to,sides[1],'to']]){
   const key=id+':'+side;if(!requests.has(key))requests.set(key,[]);requests.get(key).push({k,end,id,side});
  }return e;
 });
 for(const list of requests.values())list.forEach((q,i)=>{
  const r=byId.get(q.id),vertical=['top','bottom'].includes(q.side),length=vertical?r.w:r.h;
  const offset=Math.round((length*(i+1)/(list.length+1))/4)*4;
  const p=vertical?{x:r.x+offset,y:r.y+(q.side==='bottom'?r.h:0)}:{x:r.x+(q.side==='right'?r.w:0),y:r.y+offset};
  const stub={x:p.x+(q.side==='right'?16:q.side==='left'?-16:0),y:p.y+(q.side==='bottom'?16:q.side==='top'?-16:0)};
  ports.set(q.k+':'+q.end,{p,stub});
 });
 const xs=new Set(),ys=new Set();for(let x=16;x<board.width;x+=16)xs.add(x);for(let y=16;y<board.height;y+=16)ys.add(y);
 for(const {stub} of ports.values()){for(const d of [-12,0,12]){if(stub.x+d>0&&stub.x+d<board.width)xs.add(stub.x+d);if(stub.y+d>0&&stub.y+d<board.height)ys.add(stub.y+d);}}
 const X=[...xs].sort((a,b)=>a-b),Y=[...ys].sort((a,b)=>a-b),nx=X.length;
 const xi=new Map(X.map((v,i)=>[v,i])),yi=new Map(Y.map((v,i)=>[v,i]));
 const point=id=>({x:X[id%nx],y:Y[Math.floor(id/nx)]}),key=p=>yi.get(p.y)*nx+xi.get(p.x);
 const reserved=new Set([...ports.values()].map(({stub})=>key(stub)));
 const occupied=new Set(),used=new Set(),blocked=new Map();
 const segKey=(a,b)=>a<b?a+':'+b:b+':'+a;
 function clear(a,b){const k=segKey(a,b);if(blocked.has(k))return !blocked.get(k);const s=point(a),t=point(b);
  const hit=rects.some(r=>s.x===t.x?s.x>r.x-8&&s.x<r.x+r.w+8&&Math.max(s.y,t.y)>r.y-8&&Math.min(s.y,t.y)<r.y+r.h+8:s.y>r.y-8&&s.y<r.y+r.h+8&&Math.max(s.x,t.x)>r.x-8&&Math.min(s.x,t.x)<r.x+r.w+8);
  blocked.set(k,hit);return !hit;
 }
 function route(start,end,shared=false){
  const goal=key(end),first=key(start),dist=new Map([[first,0]]),prev=new Map(),heap=[];
  const heuristic=id=>{const p=point(id);return Math.abs(p.x-end.x)+Math.abs(p.y-end.y);};
  const push=item=>{heap.push(item);let i=heap.length-1;while(i){const p=(i-1)>>1;if(heap[p].score<=item.score)break;heap[i]=heap[p];i=p;}heap[i]=item;};
  const pop=()=>{const first=heap[0],last=heap.pop();if(heap.length){let i=0;while(i*2+1<heap.length){let c=i*2+1;if(c+1<heap.length&&heap[c+1].score<heap[c].score)c++;if(heap[c].score>=last.score)break;heap[i]=heap[c];i=c;}heap[i]=last;}return first;};
  push({id:first,cost:0,score:heuristic(first)});
  while(heap.length){const {id,cost}=pop();if(cost!==dist.get(id))continue;if(id===goal){const path=[];for(let p=id;p!=null;p=prev.get(p))path.push(point(p));path.reverse();for(let i=1;i<path.length;i++){used.add(segKey(key(path[i-1]),key(path[i])));occupied.add(key(path[i]));}return path;}
   const col=id%nx,row=Math.floor(id/nx),a=point(id),prior=prev.has(id)?point(prev.get(id)):null;
   for(const next of [col? id-1:null,col<nx-1?id+1:null,row?id-nx:null,row<Y.length-1?id+nx:null]){
    if(next==null||!clear(id,next))continue;
    const crowded=(next!==goal&&next!==first&&reserved.has(next))||used.has(segKey(id,next));
    if(crowded&&!shared)continue;
    const b=point(next),turn=prior&&((a.x===prior.x)!==(b.x===a.x));
    const value=cost+(crowded?192:0)+Math.abs(a.x-b.x)+Math.abs(a.y-b.y)+(turn?12:0)+(occupied.has(next)?48:0);
    if(value<(dist.get(next)??Infinity)){dist.set(next,value);prev.set(next,id);push({id:next,cost:value,score:value+heuristic(next)});}
   }
  }if(!shared)return route(start,end,true);
  throw Error('无法为关系找到独立路径：'+JSON.stringify({start,end,visited:dist.size,nx,ny:Y.length,ports:ports.size}));
 }
 const older=[],paths=[];
 assignments.forEach((e,k)=>{if(!e)return;const a=ports.get(k+':from'),b=ports.get(k+':to');
  const raw=[a.p,...route(a.stub,b.stub),b.p],points=raw.filter((p,i)=>i===0||i===raw.length-1||!((raw[i-1].x===p.x&&raw[i+1].x===p.x)||(raw[i-1].y===p.y&&raw[i+1].y===p.y)));
  const d=roundedDiagramPath(points,older);older.push(points);
  paths.push(`<path data-edge="${e.from}:${e.to}:${e.kind}" data-route-points='${JSON.stringify(points)}' d="${d}" fill="none" stroke="${e.kind==='relates'?'#6e7781':'#59636e'}" stroke-width="1.5" ${e.kind==='relates'?'stroke-dasharray="6 4"':'marker-end="url(#issue-arrow)"'}/>`);
 });
 return `<svg role="img" aria-labelledby="issue-graph-title issue-graph-desc" style="position:absolute;inset:0" width="${board.width}" height="${board.height}"><title id="issue-graph-title">当前目标的依赖与关联</title><desc id="issue-graph-desc">实线箭头从前置指向后续，虚线为无向关联；完整文字与来源见画布下方的关系依据。</desc><defs><marker id="issue-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><path d="M0 0L8 3L0 6Z" fill="#59636e"/></marker></defs>${paths.join('')}</svg>`;
}
