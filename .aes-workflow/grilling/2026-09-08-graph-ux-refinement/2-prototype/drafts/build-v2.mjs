import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir=dirname(fileURLToPath(import.meta.url));
let html=readFileSync(join(dir,'v1-mock.html'),'utf8');
function replace(from,to){if(!html.includes(from))throw new Error(`Missing source fragment: ${from.slice(0,80)}`);html=html.replace(from,to);}
replace('draft v1 | published 2026-09-09T00:10:00+08:00','draft v2 | published 2026-09-09T00:40:00+08:00');
replace('用户意见：只显示membership项目；Windows凭据直接读取优先；旧prototype定整体样式','用户意见：同源aes-agent设计体系；本期增加GitHub.com，GHES不在本期');
html=html.replaceAll('UX修订草稿 v1','UX修订草稿 v2').replaceAll('UX 草稿 v1','UX 草稿 v2');
replace('<b>UX 草稿 v2</b>','<b>UX 草稿 v2</b><label class="row">演示后端 <select id="reviewPlatform" aria-label="演示平台"><option value="github">GitHub.com</option><option value="gitlab">GitLab</option></select></label>');
replace('class="review" aria-label="草稿评审工具"','class="review" aria-label="草稿评审工具：平台选择仅模拟不同后端"');
replace('const projects=[','let projects=[');
replace('class="node map" style="left:274px','id="rootGraphNode" class="node map" style="left:274px');
replace('MAP · #82','<span id="rootKind">MAP · #82</span>');
replace('<span class="meta">Map · chen · 3个子Issue</span>','<span class="meta" id="rootMeta">Map · chen · 3个子Issue</span>');
replace('function renderReader(){','function renderReaderBase(){');
replace('function launchRender(){','function launchRenderBase(){');
replace('function launchContinue(){','function launchContinueBase(){');
replace('function showWorkspace(){','function showWorkspaceBase(){');
replace('const p=projects.find(p=>p.id===id);if(!p.read)','const p=projects.find(p=>p.id===id);if(!p.read)');
replace("$('updateNotice').classList.add('hide');showWorkspace();", "$('updateNotice').classList.add('hide');showWorkspace();");
replace("renderIssues();openProjects();", "renderIssues();applyPlatform('github',false);openProjects();");
const additions=String.raw`
const platformDefinitions={gitlab:{name:'GitLab',host:'git.example.test',scope:'仅显示成员项目',api:'GET /projects?membership=true&search=aes',root:'Map',path:'neon/workflow/aes-agent-manual'},github:{name:'GitHub',host:'github.com',scope:'仅显示我拥有或参与的仓库',api:'GET /user/repos?affiliation=owner,collaborator,organization_member',root:'父 Issue',path:'chen/graph-workbench'}};
let platform='github';
const gitlabProjects=projects.map(p=>({...p}));
const githubProjects=[{id:1,name:'graph-workbench',path:'chen/graph-workbench',recent:true,read:true},{id:2,name:'agent-tools',path:'studio/agent-tools',recent:true,read:true},{id:3,name:'agent-tools',path:'research/agent-tools',recent:false,read:true},{id:4,name:'private-planning',path:'studio/private-planning',recent:false,read:false}];
let rateLimited=false;
function applyPlatform(next,reopen=true){platform=next;projects=(next==='github'?githubProjects:gitlabProjects).map(p=>({...p}));activeProject=projects[0];issues[0].type=next==='github'?'Issue':'Map';issues[0].meta=next==='github'?'3个原生子Issue':'3个子Issue';$('projectName').textContent=activeProject.name;$('projectPath').textContent=activeProject.path.split('/').join(' / ');$('rootKind').textContent=next==='github'?'父 ISSUE · #82':'MAP · #82';$('rootMeta').textContent=next==='github'?'原生父子关系 · chen · 3个子Issue':'Map · chen · 3个子Issue';$('rootGraphNode').classList.toggle('map',next==='gitlab');rateLimited=false;$('updateNotice').classList.add('hide');$('sync').disabled=false;updatePlatformChrome();renderIssues();if(reopen){for(const d of document.querySelectorAll('dialog[open]'))d.close();openProjects();}}
function updatePlatformChrome(){const d=platformDefinitions[platform];document.querySelector('.identity').innerHTML='<span class="host">'+d.name+' · '+d.host+' · </span>chen · <span class="green badge">已验证</span>';document.querySelector('#projects header p').textContent=d.name+' · '+d.host+' · chen';document.querySelector('#projects .dialog-body>.row .badge').textContent=platform==='github'?'我参与的仓库':'我参与的项目';document.querySelector('#projects .dialog-body>.row .muted').textContent=d.scope;document.querySelector('.footer span:last-child').textContent='在 '+d.name+' 查看原文及编辑';$('original').lastChild.textContent=d.name+' 原文';$('graphLegend').innerHTML=platform==='github'?'<span>灰线：原生父子关系</span><span>红箭头：前项阻塞后项</span><span>父 Issue 不自动归类为 Map</span>':'<span>紫色节点：Map</span><span>灰线：归属</span><span>红箭头：前项阻塞后项</span>';}
function showWorkspace(){showWorkspaceBase();updatePlatformChrome();}
function renderReader(){renderReaderBase();const d=platformDefinitions[platform];const meta=$('readerMeta').querySelector('.purple');if(meta)meta.textContent=currentIssue===82?d.root:(platform==='github'?'父 Issue #82':'所属 Map #82');$('original').lastChild.textContent=d.name+' 原文';$('readerBody').querySelectorAll('pre').forEach(p=>{if(p.textContent.startsWith('GET /projects'))p.textContent=d.api});if(platform==='github'){for(const el of $('readerBody').querySelectorAll('button')){if(el.textContent.startsWith('所属 Map'))el.textContent=el.textContent.replace('所属 Map','原生父 Issue')}for(const el of $('readerBody').querySelectorAll('blockquote'))el.textContent='参与仓库不代表当前凭据有编辑权限。Graph 仍只读。';if(readerTab==='relations'){const p=document.createElement('p');p.className='muted small';p.textContent='父子关系与阻塞来自 GitHub 原生关系；正文约定作为独立来源保留。';$('readerBody').prepend(p);}}}
function launchRender(){launchRenderBase();const d=platformDefinitions[platform];let t=$('terminal').textContent;if(platform==='github')t=t.replaceAll('git.example.test','github.com').replace('http · Windows 凭据','https · Windows 凭据').replaceAll('GitLab','GitHub').replaceAll('glab','gh').replace('lab.example.test','git.example.test / GitLab').replaceAll('成员项目','参与仓库');$('terminal').textContent=t;$('launchFeedback').textContent='固定示例：每次选择建立独立的平台/实例/身份绑定；不在运行中的后端切换账号。';}
function launchContinue(){if($('launchEnter').disabled)return;showWorkspace();openProjects();$('projectFeedback').textContent=platformDefinitions[platform].name+' / chen · 当前后端身份已验证。';}
$('reviewPlatform').onchange=e=>applyPlatform(e.target.value);
$('original').onclick=()=>{$('readerFeedback').textContent='正式产品将打开当前 Issue 的 '+platformDefinitions[platform].name+' 原文；草稿不跳转示例地址。'};
const rateButton=document.createElement('button');rateButton.textContent='演示配额状态';rateButton.id='reviewRate';document.querySelector('.review').append(rateButton);
rateButton.onclick=()=>{if($('projects').open)$('projects').close();showWorkspace();rateLimited=!rateLimited;$('updateNotice').classList.toggle('hide',!rateLimited);$('sync').disabled=rateLimited;if(rateLimited){$('updateNotice').innerHTML='<div class="row between"><span>'+platformDefinitions[platform].name+' 请求额度暂时不足，更新已延后</span><button id="quotaDetails">查看状态</button></div>';$('syncStatus').textContent='上次成功同步 08:40 · 09:00 后重新检查';$('quotaDetails').onclick=()=>{$('updateNotice').innerHTML='<strong>更新等待中</strong><p>已有快照仍可阅读，关系范围可能不是最新。下一次检查时间：09:00。服务恢复后继续当前浏览位置。</p>'};}else{$('updateNotice').innerHTML='<div class="row between"><span>上次查看后，2 条 Issue 有更新</span><button id="showChanges">查看变化</button></div>';$('showChanges').onclick=()=>openReader(86);$('syncStatus').textContent='刚刚同步 · 已恢复检查';}};
`;
replace("renderIssues();applyPlatform('github',false);openProjects();",additions+"\nrenderIssues();applyPlatform('github',false);openProjects();");
// Definitions are initialized after handlers, before the initial render.
new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
html=html.replace('状态：待确认','状态：待确认；v1被v2替代');
html=html.replace('</body>','<!-- v2新增：GitHub.com参与仓库、原生父Issue来源、配额状态；评审平台选择模拟两个独立后端，不是产品内切换后端身份。旧GitLab-only限制由本轮用户明确推翻。两平台均只读，GHES/PR管理/Discussions不在本期。 -->\n</body>');
writeFileSync(join(dir,'v2-mock.html'),html);
for(const name of ['behavior.md','api-mock.md','example-run.md','diagram.html']){
  let content=readFileSync(join(dir,'v1-'+name),'utf8').replace('draft v1 | published 2026-09-09T00:10:00+08:00','draft v2 | published 2026-09-09T00:40:00+08:00').replaceAll('v1-mock.html','v2-mock.html').replaceAll('v1-api-mock.md','v2-api-mock.md');
  if(name!=='diagram.html')content=content.replace('不新增GitHub、远程部署、Agent模拟操作','新增GitHub.com，不新增GHES、远程部署、Agent模拟操作')+'\n\n## v2双平台修订（优先于上述v1继承行）\n\n详见v2-platform-scope.md，用户已确认本期为GitLab + GitHub.com，GHES不在本期。Windows原生凭据分别支持已知glab与gh账号格式；两平台保持独立实例/身份后端。GitHub参与仓库范围采用owner/collaborator/organization_member，保留token权限限制；排除PR，原生父子/阻塞关系保留来源、方向、分页及跨仓库身份。配额延迟、404不确定性、旧GitLab兼容须进入验收。v1中仅GitLab的文案与示例不是v2平台范围上限。\n';
  else content=content.replaceAll('成员项目发现与原生凭据','GitLab / GitHub.com 与原生凭据').replaceAll('GitLab API','GitLab / GitHub API').replaceAll('GitLab成员项目','GitLab成员项目或GitHub参与仓库').replaceAll('已知来源 / 当前登录用户','glab / gh已存凭据 · 当前用户').replaceAll('glab.exe强制运行依赖移除','glab.exe/gh.exe强制运行依赖移除').replaceAll('不删除Windows条目','不删除Windows条目；两平台分别绑定后端').replace('GitLab数据源','两平台数据源');
  writeFileSync(join(dir,'v2-'+name),content);
}
console.log('Created v2 mock and four companion drafts. No product changes.');
