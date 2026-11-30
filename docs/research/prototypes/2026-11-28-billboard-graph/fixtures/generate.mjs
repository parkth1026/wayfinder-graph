import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {makeCases,filterVectors,invalidCases} from './cases.mjs';
const dir=dirname(fileURLToPath(import.meta.url)),base=resolve(dir,'..'),local=resolve(base,'../../../../data/billboard-graph');
const write=(path,data)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify(data,null,2)+'\n');};
export function features(data){
 const map=new Map(data.issues.map(i=>[i.id,i]));
 const root=id=>{let i=map.get(id);while(i?.parent!=null)i=map.get(i.parent);return i?.id;};
 return data.issues.map(i=>{
  const keys=new Set([`state:${i.status}`,`tags:${i.tags.length===0?'none':i.tags.length===1?'one':'many'}`,`label-set:${JSON.stringify(i.tags.toSorted())}`,`owner:${i.owner==='未分配'?'none':'assigned'}`,`body:${i.body?'present':'empty'}`]);
  let depth=0,n=i;while(n.parent!=null){depth++;n=map.get(n.parent);}
  keys.add(`depth:${Math.min(depth,3)}`);keys.add(`role:${i.parent==null?'root':'child'}`);
  if(i.parent!=null)keys.add(`parent:${map.get(i.parent).status}>${i.status}`);
  for(const e of data.edges)if(e.from===i.id||e.to===i.id){
   keys.add(`${e.kind}:${map.get(e.from)?.status??'unknown'}>${map.get(e.to)?.status??'unknown'}`);
   keys.add(`edge-scope:${root(e.from)===root(e.to)?'same-root':'cross-root'}`);
   keys.add(`direction:${e.from===i.id?'out':'in'}:${e.kind}`);
  }
  return {id:i.id,keys:[...keys].sort()};
 });
}
function audit(data){
 const rows=features(data),all=new Set(rows.flatMap(r=>r.keys));
 const nodeKeys=new Map();for(const r of rows){const key=r.keys.join('|');if(!nodeKeys.has(key))nodeKeys.set(key,[]);nodeKeys.get(key).push(r.id);}
 // One witness per COMPLETE co-occurring feature signature, not a set cover of single features.
 const chosen=[...nodeKeys.values()].map(ids=>Math.min(...ids)).sort((a,b)=>a-b);
 const ids=new Set(chosen),byId=new Map(data.issues.map(i=>[i.id,i]));
 // Keep witnesses' direct relationship context plus complete ancestor paths; no dangling parents.
 const anchors=new Set(chosen);
 for(const e of data.edges)if(anchors.has(e.from)||anchors.has(e.to)){if(byId.has(e.from))ids.add(e.from);if(byId.has(e.to))ids.add(e.to);}
 for(const id of [...ids]){let n=byId.get(id);while(n?.parent!=null){ids.add(n.parent);n=byId.get(n.parent);}}
 const issues=data.issues.filter(i=>ids.has(i.id)),edges=data.edges.filter(e=>(ids.has(e.from)&&ids.has(e.to))||(!byId.has(e.from)&&ids.has(e.to))||(ids.has(e.from)&&!byId.has(e.to)));
 const summary={inputIssues:data.issues.length,inputEdges:data.edges.length,exactDuplicateNodes:data.issues.length-new Set(data.issues.map(i=>i.id)).size,exactDuplicateEdges:data.edges.length-new Set(data.edges.map(e=>`${e.kind}:${e.from}:${e.to}`)).size,equivalenceClasses:nodeKeys.size,witnesses:chosen,representativeIssues:issues.length,representativeEdges:edges.length,featureCount:all.size,features:[...all].sort(),signatures:[...nodeKeys.keys()].sort(),equivalentGroups:[...nodeKeys.values()].filter(a=>a.length>1),policy:'每种完整离散特征组合至少保留一个代表，再补齐所有代表的直接关系上下文及祖先。不声称最小图或完整拓扑同构；原始归档不删。'};
 return {summary,dataset:{...data,repo:data.repo+' / representatives',issues,edges,provenance:{kind:'real-derived',sourceRepo:data.repo,witnesses:chosen},coverage:data.coverage+' 代表性子集，不用于规模回归。'}};
}
export function generate(){
const all=makeCases(),seen=new Map(),aliases=[],cases=[];
for(const c of all){const signature=JSON.stringify([c.dataset.platform,c.dataset.issues,c.dataset.edges,c.focus,c.expected,c.expanded??null]);if(seen.has(signature)){aliases.push({id:c.id,canonical:seen.get(signature)});continue;}seen.set(signature,c.id);cases.push(c);}
write(resolve(dir,'catalog.json'),{schemaVersion:1,cases,aliases});
write(resolve(dir,'filter-vectors.json'),Object.fromEntries(['github','gitlab'].map(p=>[p,filterVectors(p)])));
write(resolve(dir,'invalid.json'),invalidCases());
const archives={};
for(const platform of ['github','gitlab']){
 const path=platform==='github'?resolve(base,'datasets/github-2026-11-29/dataset.json'):resolve(local,'gitlab/2026-11-29/dataset.json');
 if(!existsSync(path)){archives[platform]={status:'NOT_AVAILABLE'};continue;}
 const input=readFileSync(path),data=JSON.parse(input),result=audit(data);
 const output=platform==='github'?resolve(dir,'real-github.json'):resolve(local,'fixtures/real-gitlab.json');write(output,result.dataset);
 archives[platform]={status:'AUDITED',sourceSha256:createHash('sha256').update(input).digest('hex'),...result.summary};
}
const required=[];
for(const p of ['github','gitlab'])for(const a of ['open','closed'])for(const b of ['open','closed'])required.push({platform:p,feature:`parent:${a}>${b}`,supplement:`${p}-parent-${a}-${b}`});
for(const p of ['github','gitlab'])for(const kind of p==='github'?['blocks']:['blocks','relates'])for(const a of ['open','closed'])for(const b of ['open','closed'])required.push({platform:p,feature:`${kind}:${a}>${b}`,supplement:`${p}-${kind}-${a}-${b}-internal`});
for(const p of ['github','gitlab']){
 required.push({platform:p,feature:'depth:3',supplement:`${p}-deep-tree`},{platform:p,feature:'body:empty',supplement:`${p}-singleton`});
 for(const kind of p==='github'?['blocks']:['blocks','relates'])for(const status of ['open','closed'])for(const direction of ['incoming','outgoing'])required.push({platform:p,feature:`${kind}:${direction==='incoming'?'unknown':status}>${direction==='incoming'?status:'unknown'}`,supplement:`${p}-unknown-${kind}-${direction}-${status}`});
}
const gaps=required.filter(r=>!archives[r.platform].features?.includes(r.feature));
const contract={schemaVersion:1,scope:'Billboard/Graph 当前归属、依赖、关联、筛选、范围与返回规则；不是所有有限图的穷举。',archives,gaps,synthetic:{candidateCases:all.length,uniqueCases:cases.length,aliases,relationCells:36,parentCells:8,filterVectors:Object.values(Object.fromEntries(['github','gitlab'].map(p=>[p,filterVectors(p)]))).reduce((n,v)=>n+v.length,0),invalidCases:invalidCases().length},bounds:{maxDepth:6,maxIssues:120,denseDagIssues:12,denseDagEdges:66,extraRelationHops:1},excluded:['任意规模、任意深度或任意图同构穷举','跨仓库同号节点与跨平台聚合（当前 ID 模型不支持，需后续决策）','评论/Projects 工作流的真实采集与存储保存（原型未实现）','权限身份矩阵、分页网络重试与多请求一致性（数据 fixture 不等于在线适配器验收）','性能阈值与人工可读性结论（规模样本仅验证可渲染）']};
write(resolve(dir,'coverage.json'),contract);
console.log(JSON.stringify({archives:Object.fromEntries(Object.entries(archives).map(([p,a])=>[p,{issues:a.inputIssues,witnesses:a.witnesses?.length,representatives:a.representativeIssues,features:a.featureCount}])),gaps,synthetic:contract.synthetic},null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))generate();
