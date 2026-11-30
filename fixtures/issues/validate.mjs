// Project normalized Issue fixture contract; validation never mutates its input.
export function validateDataset(data){
 const fail=reason=>{throw Error(`无效数据集：${reason}`);};
 if(!data||!Array.isArray(data.issues)||!Array.isArray(data.edges)||!['github','gitlab'].includes(data.platform))fail('结构或平台');
 if(typeof data.repo!=='string'||!Array.isArray(data.warnings)||data.warnings.some(w=>typeof w!=='string'))fail('来源或警告');
 if(!['fixture','snapshot','online','synthetic'].includes(data.mode)||typeof data.coverage!=='string')fail('模式或覆盖范围');
 if(data.capturedAt!=null&&typeof data.capturedAt!=='string')fail('采集时间类型');
 if(data.fixtureId!==undefined&&typeof data.fixtureId!=='string')fail('fixture 编号类型');
 if(data.provenance!==undefined&&(!data.provenance||typeof data.provenance!=='object'||Array.isArray(data.provenance)))fail('来源声明类型');
 if(data.mode==='fixture'&&data.provenance?.kind!=='synthetic')fail('fixture 缺少合成来源声明');
 const integer=n=>Number.isSafeInteger(n)&&n>0;
 const ids=new Set();
 for(const i of data.issues){
  if(!i||!integer(i.id)||ids.has(i.id))fail('重复或非法编号');ids.add(i.id);
  if(i.parent!==null&&!integer(i.parent))fail('非法父事项');
  if(typeof i.title!=='string'||typeof i.body!=='string'||typeof i.owner!=='string')fail('标题、正文或负责人类型');
  if(!Array.isArray(i.tags)||i.tags.some(t=>typeof t!=='string')||new Set(i.tags).size!==i.tags.length)fail('标签类型或重复标签');
  if(!['open','closed'].includes(i.status)||!(i.workflow===null||typeof i.workflow==='string'))fail('状态');
  if(i.parentEvidence!=null&&typeof i.parentEvidence!=='string')fail('归属依据类型');
  if(i.updatedAt!=null&&typeof i.updatedAt!=='string')fail('更新时间类型');
  if(i.url!=null){let u;try{u=new URL(i.url);}catch{fail('来源链接');}if(!['http:','https:'].includes(u.protocol))fail('来源链接协议');}
 }
 const map=new Map(data.issues.map(i=>[i.id,i]));
 for(const i of data.issues){let n=i;const seen=new Set([i.id]);while(n.parent!==null){if(!map.has(n.parent)||seen.has(n.parent))fail('缺失父事项或归属环');seen.add(n.parent);n=map.get(n.parent);}}
 const seenEdges=new Set();
 for(const e of data.edges){
  if(!e||!integer(e.from)||!integer(e.to)||e.from===e.to||!['blocks','relates'].includes(e.kind)||(!ids.has(e.from)&&!ids.has(e.to)))fail('关系端点或类型');
  if(e.evidence!==undefined&&typeof e.evidence!=='string')fail('关系依据类型');
  const pair=e.kind==='relates'?[e.from,e.to].sort((a,b)=>a-b):[e.from,e.to],key=`${e.kind}:${pair.join(':')}`;
  if(seenEdges.has(key))fail('重复关系');seenEdges.add(key);
 }
 return data;
}
