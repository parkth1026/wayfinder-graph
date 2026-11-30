// Portable projection shared by archived replay, live collection and the browser.
import {validateDataset} from './dataset-validation.mjs';
const repo='parkth1026/parking-agents';
export function normalize(raw){
 const github=raw.platform==='github';
 const issues=raw.issues.map(i=>({id:github?i.number:i.iid,parent:null,title:i.title,tags:(i.labels??[]).map(l=>typeof l==='string'?l:l.name),status:i.state==='closed'?'closed':'open',workflow:null,owner:(i.assignees??[]).map(a=>a.login??a.username).join(', ')||'未分配',body:(github?i.body:i.description)??'',url:github?i.html_url:i.web_url,updatedAt:i.updated_at}));
 const byId=new Map(issues.map(i=>[i.id,i])), edges=[],warnings=[];
 const add=(from,to,kind,evidence)=>{if(!edges.some(e=>e.from===from&&e.to===to&&e.kind===kind))edges.push({from,to,kind,evidence});};
 if(github){for(const [id,r] of Object.entries(raw.relations)){
   for(const child of r.children){if(!child.html_url?.startsWith(`https://github.com/${repo}/issues/`)){warnings.push(`External child of #${id}: ${child.html_url}`);continue;}const i=byId.get(child.number);if(i){if(i.parent!==null&&i.parent!==Number(id))throw Error(`Conflicting parents #${i.id}`);i.parent=Number(id);i.parentEvidence=`GitHub sub_issues API · #${id} → #${i.id}`;}}
   for(const b of r.blockers){if(!b.html_url?.startsWith(`https://github.com/${repo}/issues/`)){warnings.push(`External blocker of #${id}: ${b.html_url}`);continue;}add(b.number,Number(id),'blocks',`GitHub dependencies/blocked_by API · #${b.number} 阻塞 #${id}`);}
 }}else{for(const i of issues){
   // Only standalone convention lines outside Markdown examples count as facts.
   let fence=null;const text=i.body.split(/\r?\n/).filter(line=>{const mark=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);if(mark){if(!fence)fence={char:mark[1][0],length:mark[1].length};else if(mark[1][0]===fence.char&&mark[1].length>=fence.length&&!mark[2].trim())fence=null;return false;}return !fence;}).join('\n');
   const parents=[...text.matchAll(/^Part of[ \t]+#?(\d+)[ \t]*$/gm)];if(new Set(parents.map(m=>m[1])).size>1)throw Error(`Conflicting parents #${i.id}`);
   const parent=parents[0];if(parent){i.parent=Number(parent[1]);i.parentEvidence=`#${i.id} 正文原文：${parent[0].trim()}`;if(!byId.has(i.parent)){warnings.push(`Missing parent #${i.parent} for #${i.id}`);i.parent=null;}}
   const blocked=text.match(/^Blocked by:?[ \t]+(.+)$/m);if(blocked)for(const m of blocked[1].matchAll(/#(\d+)/g))add(Number(m[1]),i.id,'blocks',`#${i.id} 正文原文：${blocked[0].trim()}`);
   for(const r of raw.relations[i.id]?.links??[]){if(r.project_id!==raw.projectId){warnings.push(`External link from #${i.id}: ${r.web_url}`);continue;}if(r.link_type==='relates_to')add(Math.min(i.id,r.iid),Math.max(i.id,r.iid),'relates',`GitLab issue links API · relates_to · #${i.id} ↔ #${r.iid}`);else warnings.push(`Unmapped link type ${r.link_type} #${i.id}`);}
 }}
 // Refuse a corrupt hierarchy rather than hanging descendants()/ancestorIds().
 for(const i of issues){const seen=new Set([i.id]);let n=i;while(n.parent!=null){if(seen.has(n.parent))throw Error(`Hierarchy cycle #${i.id}`);seen.add(n.parent);n=byId.get(n.parent);if(!n)break;}}
 return validateDataset({platform:raw.platform,repo:raw.repo,capturedAt:raw.completedAt,mode:'snapshot',issues,edges,warnings,coverage:'所有可见 Issue（含关闭，不含 PR）；正文、原生 GitHub 子事项/阻塞或 GitLab links。未采集评论、Projects 工作流及跨仓库关系。'});
}
