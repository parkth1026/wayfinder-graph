// Issue data is provided exclusively by the project fixture loader.
let currentData=githubSnapshot, demoIssues=githubSnapshot.issues, demoEdges=githubSnapshot.edges;
const itemById=id=>demoIssues.find(i=>i.id===id);
const childItems=id=>demoIssues.filter(i=>i.parent===id);
function descendants(id){const out=[];for(const c of childItems(id)){out.push(c.id,...descendants(c.id));}return out;}
function ancestorIds(id){const out=[];let n=itemById(id);while(n?.parent!=null){out.push(n.parent);n=itemById(n.parent);}return out;}
function rootId(id){return ancestorIds(id).at(-1)??id;}
function safe(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
