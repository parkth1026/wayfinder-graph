// Public GitHub evidence is bundled; internal GitLab evidence stays local.
function activateDataset(data,evidence=null){
 validateDataset(data);proofVersion++;activeEvidence=evidence;renderedProofData=null;
 if($('p-reader').open)$('p-reader').close();
 const showAtlas=demo.view==='atlas';
 currentData=data;demoIssues=data.issues;demoEdges=data.edges;demo=initialDemo();if(showAtlas)demo.view='atlas';graphCtx.state.projectId=data.repo;graphCtx.state.cameras={};
 message=`已载入 ${data.issues.length} 个事项、${data.edges.length} 条关系；浏览状态已重置。`;renderDemo();
}
let loading=false;
async function loadDataset(){
 if(loading)return;loading=true;$('p-load').disabled=true;$('p-platform').disabled=true;$('p-example').disabled=true;
 const source=$('p-platform').value,mode=$('p-mode').value;
 $('p-example-label').hidden=source!=='synthetic';$('p-mode').disabled=source==='synthetic';
 if(source==='synthetic')$('p-mode').value='snapshot';
 const previousProject=issueProject();
 try{
  if(source==='synthetic')activateDataset(fixtureCatalog.cases.find(c=>c.id===$('p-example').value).dataset);
  else if(source==='github'&&mode==='snapshot')activateDataset(githubSnapshot,githubEvidence);
  else{
   if(location.protocol==='file:')throw Error('在线读取和内网归档需启动 serve.mjs；离线可导入 dataset.json 或带 evidence 的归档包。');
   $('p-message').textContent='正在读取平台数据与关系，可能需要一至两分钟…';
   const response=await fetch('/api/dataset?'+new URLSearchParams({platform:source,mode}),{signal:AbortSignal.timeout(180000)});
   const payload=await response.json();if(!response.ok)throw Error(payload.error||`HTTP ${response.status}`);activateDataset(payload.dataset??payload,payload.evidence??null);
  }
  if(!applyingAddress&&(previousProject!==issueProject()||addressParams().get('mode')!==currentData.mode))history.replaceState(null,'',issueAddress());
 }catch(error){$('p-message').textContent=`读取失败：${error.message} 当前数据仍为 ${currentData.repo}。`;}
 finally{loading=false;$('p-load').disabled=false;$('p-platform').disabled=false;$('p-example').disabled=false;syncDataControls();}
}
function syncDataControls(){
 const fixture=currentData.provenance?.kind==='synthetic';
 $('p-platform').value=fixture?'synthetic':currentData.platform;$('p-example-label').hidden=!fixture;$('p-mode').disabled=fixture;$('p-mode').value=currentData.mode==='online'?'online':'snapshot';
 if(currentData.fixtureId)$('p-example').value=currentData.fixtureId;
}
$('p-platform').onchange=loadDataset;$('p-example').onchange=loadDataset;$('p-mode').onchange=loadDataset;$('p-load').onclick=loadDataset;
$('p-import').onchange=async e=>{try{const payload=JSON.parse(await e.target.files[0].text()),data=payload.dataset??payload;if(data.mode==='fixture'||data.fixtureId||data.provenance?.kind==='synthetic')data.mode='fixture';else data.mode='snapshot';activateDataset(data,payload.evidence??null);syncDataControls();}catch(error){$('p-message').textContent='导入失败：'+error.message;}finally{e.target.value='';}};
const common=['filtered-journey','two-hop','deep-tree','mixed-edge-kinds','dependency-cycle','wide-120','filter-matrix','empty'];
for(const [label,keep] of [['常用阅读场景',c=>common.includes(c.family)],['状态、方向与其他边界',c=>!common.includes(c.family)]]){
 const group=document.createElement('optgroup');group.label=label;
 group.replaceChildren(...fixtureCatalog.cases.filter(keep).map(c=>{const option=document.createElement('option');option.value=c.id;option.textContent=fixtureName(c);return option;}));$('p-example').append(group);
}
$('p-example').value='github-filtered-journey';activateDataset(githubSnapshot,githubEvidence);

restoreIssueAddress();
