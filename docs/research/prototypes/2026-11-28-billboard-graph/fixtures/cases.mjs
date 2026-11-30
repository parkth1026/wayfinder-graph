// Declarative, synthetic contract examples. Expected sets below do not call the SUT.
const platforms=['github','gitlab'],states=['open','closed'];
export const node=(id,parent=null,extra={})=>({id,parent,parentEvidence:parent==null?null:`合成 fixture：Part of #${parent}`,title:`样本事项 ${id}`,tags:[],status:'open',workflow:null,owner:'未分配',body:'',url:null,...extra});
const edge=(from,to,kind='blocks')=>({from,to,kind,evidence:`合成 fixture：#${from} ${kind} #${to}`});
const dataset=(id,platform,issues,edges=[])=>({fixtureId:id,platform,repo:`fixtures/${id}`,mode:'fixture',capturedAt:null,provenance:{kind:'synthetic',inspiredBy:['parking-agents','aes-agent'],note:'结构参考真实归档；编号、内容及状态组合人为构造，不是平台记录'},warnings:[],coverage:'仅用于确定性回归的合成数据；不代表平台当前记录或平台支持所有图结构。',issues,edges});
const scope=(members,known=members,unknown=[],further=[])=>({members,known,unknown,further});
export function makeCases(){
 const cases=[];
 const add=(id,platform,issues,edges,expected,extra={})=>cases.push({id:`${platform}-${id}`,family:extra.family??id,dataset:dataset(`${platform}-${id}`,platform,issues,edges),focus:issues.length?1:null,expected,...extra});
 for(const p of platforms){
  add('empty',p,[],[],null);
  add('singleton',p,[node(1)],[],scope([1]));
  for(const a of states)for(const b of states)add(`parent-${a}-${b}`,p,[node(1,null,{status:a}),node(2,1,{status:b})],[],scope([1,2]),{family:'parent-state-pair'});
  for(const kind of p==='github'?['blocks']:['blocks','relates'])for(const a of states)for(const b of states)for(const location of ['internal','incoming','outgoing']){
   const internal=location==='internal',from=location==='incoming'?10:2,to=internal?3:location==='incoming'?2:10;
   const issues=[node(1),node(2,1,{status:from===2?a:b}),internal?node(3,1,{status:b}):node(10,null,{status:from===10?a:b})];
   add(`${kind}-${a}-${b}-${location}`,p,issues,[edge(from,to,kind)],internal?scope([1,2,3]):scope([1,2],[1,2,10]),{family:'relation-state-scope',dimensions:{platform:p,kind,fromStatus:a,toStatus:b,location}});
  }
  add('deep-tree',p,Array.from({length:7},(_,i)=>node(i+1,i?i:null,{tags:i===6?['needle']:[]})),[],scope([1,2,3,4,5,6,7]));
  add('forest',p,[node(1),node(2,1),node(3),node(4,3)],[],scope([1,2]));
  add('diamond',p,[node(1),node(2,1),node(3,1),node(4,1),node(5,1)],[edge(2,3),edge(2,4),edge(3,5),edge(4,5)],scope([1,2,3,4,5]));
  add('dependency-cycle',p,[node(1),node(2,1),node(3,1)],[edge(1,2),edge(2,3),edge(3,1)],scope([1,2,3]));
  for(const kind of p==='github'?['blocks']:['blocks','relates'])for(const direction of ['incoming','outgoing'])for(const status of states){
   add(`unknown-${kind}-${direction}-${status}`,p,[node(1),node(2,1,{status})],[direction==='incoming'?edge(99,2,kind):edge(2,99,kind)],scope([1,2],[1,2],[99]),{family:'unknown-endpoint'});
  }
  add('two-hop',p,[node(1),node(2,1),node(10),node(11),node(12)],[edge(10,2),edge(11,10),edge(12,11)],scope([1,2],[1,2,10],[],[11]),{expanded:scope([1,2],[1,2,10,11],[],[12])});
  add('filtered-journey',p,[node(1,null,{status:'closed'}),node(2,1,{tags:['red']}),node(3,2,{status:'closed',tags:['blue']}),node(4,1),node(10,null,{status:'closed',tags:['blue']}),node(11,null,{tags:['red']}),node(12)],
   [edge(10,2),edge(2,11),edge(12,10),edge(99,3)],scope([1,2,3,4],[1,2,3,4,10,11],[99],[12]),
   {expanded:scope([1,2,3,4],[1,2,3,4,10,11,12],[99]),filter:{status:'open',tags:['red']},projection:{hits:[2,11],retained:[1,2,11]}});
  add('display-literals',p,[node(1,null,{title:'<img src=x onerror="globalThis.fixtureXss=1"> 中文 👩🏽‍💻',tags:['a"<b>','__proto__'],body:'</SCRIPT><script>globalThis.fixtureXss=2</script>\n& < > "\'\n'+'长正文'.repeat(100),owner:'A & B <C>'}),node(2,1,{title:'很长的标题'.repeat(35),tags:Array.from({length:25},(_,i)=>`tag-${i}`)})],[],scope([1,2]));
  add('wide-120',p,Array.from({length:120},(_,i)=>node(i+1,i?1:null,{status:i%2?'closed':'open'})),[],scope(Array.from({length:120},(_,i)=>i+1)));
  const dense=Array.from({length:12},(_,i)=>node(i+1,i?1:null));
  add('dense-dag',p,dense,dense.flatMap((n,i)=>dense.slice(i+1).map(m=>edge(n.id,m.id))),scope(dense.map(n=>n.id)));
  if(p==='gitlab')add('mixed-edge-kinds',p,[node(1),node(2,1)],[edge(1,2),edge(1,2,'relates')],scope([1,2]));
  add('filter-matrix',p,[
   node(1,null,{title:'Root',workflow:'Todo'}),
   node(2,1,{title:'Alpha',tags:['red'],workflow:'In progress'}),
   node(3,2,{title:'Needle 中文',tags:['red','blue'],status:'closed',workflow:'Done'}),
   node(4,1,{title:'Beta',tags:['blue'],status:'closed',workflow:'In review'}),
   node(5,null,{title:'Other',tags:[],workflow:null}),
   node(6,5,{title:'ALPHA child',tags:['blue'],workflow:'Todo'})
  ],[],scope([1,2,3,4]));
 }
 return cases;
}
// Independent truth table. Intersection/union is the oracle, not matches()/projection().
export function filterVectors(platform){
 const universe=[1,2,3,4,5,6],queries={'':universe,'alpha':[2,6],'中文':[3],'#3':[3],'red':[2,3],'absent':[]};
 const statuses={all:universe,open:[1,2,5,6],closed:[3,4]};
 const workflows={all:universe,Todo:[1,6],'In progress':[2],'In review':[4],Done:[3]};
 const ancestors={1:[],2:[1],3:[2,1],4:[1],5:[],6:[5]},red=[2,3],blue=[3,4,6];
 const selections=[[],['red'],['blue'],['red','blue'],['absent']];
 const vectors=[];
 for(const [q,qids] of Object.entries(queries))for(const [status,sids] of Object.entries(statuses))for(const [workflow,wids] of Object.entries(platform==='github'?workflows:{all:universe}))for(const tags of selections)for(const tagMatch of ['all','any']){
  const tagSets=tags.map(t=>t==='red'?red:t==='blue'?blue:[]);
  const tids=!tags.length?universe:universe.filter(id=>tagMatch==='all'?tagSets.every(s=>s.includes(id)):tagSets.some(s=>s.includes(id)));
  const hits=universe.filter(id=>[qids,sids,wids,tids].every(s=>s.includes(id)));
  const retained=[...new Set(hits.flatMap(id=>[id,...ancestors[id]]))].sort((a,b)=>a-b);
  vectors.push({input:{q,status,workflow,tags,tagMatch},expected:{hits,retained}});
 }
 return vectors;
}
export function invalidCases(){
 const base=makeCases().find(c=>c.id==='github-singleton').dataset;
 const bad=(id,mutate)=>{const data=structuredClone(base);mutate(data);return {id,data};};
 return [bad('duplicate-node',d=>d.issues.push({...d.issues[0]})),bad('zero-id',d=>d.issues[0].id=0),bad('string-id',d=>d.issues[0].id='1'),bad('missing-parent',d=>d.issues[0].parent=99),bad('parent-cycle',d=>d.issues[0].parent=1),bad('two-parent-cycle',d=>{d.issues[0].parent=2;d.issues.push(node(2,1));}),bad('wrong-status',d=>d.issues[0].status='maybe'),bad('wrong-title',d=>d.issues[0].title={}),bad('wrong-tags',d=>d.issues[0].tags=[{}]),bad('duplicate-tag',d=>d.issues[0].tags=['x','x']),bad('unsafe-url',d=>d.issues[0].url='javascript:alert(1)'),bad('wrong-body',d=>d.issues[0].body=3),bad('wrong-edge-kind',d=>d.edges=[edge(1,99,'parent')]),bad('self-edge',d=>d.edges=[edge(1,1)]),bad('duplicate-edge',d=>d.edges=[edge(1,99),edge(1,99)]),bad('duplicate-reverse-relates',d=>d.edges=[edge(1,99,'relates'),edge(99,1,'relates')]),bad('both-endpoints-absent',d=>d.edges=[edge(98,99)]),bad('missing-provenance',d=>delete d.provenance),bad('wrong-owner',d=>d.issues[0].owner={}),bad('string-parent',d=>d.issues[0].parent='1')];
}
