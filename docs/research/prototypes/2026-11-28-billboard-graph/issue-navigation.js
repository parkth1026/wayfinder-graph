// Opening a preview changes the workspace selection while keeping the list URL.
function issueProject(data=currentData){
 return data.fixtureId || data.repo;
}
function issueAddress(id=null,view='issue'){
 const query=new URLSearchParams({project:issueProject()});
 if(currentData.mode==='online')query.set('mode','online');
 if(id!=null)query.set(view,String(id));
 return (location.protocol==='file:'?'#?':'?')+query;
}
function addressParams(){
 return new URLSearchParams(location.protocol==='file:'?location.hash.slice(2):location.search);
}
function storeReadingPosition(){
 const reader=$('p-reader'),preview=reader.open?{id:readerId,nav:captureIssueNav(reader),siblings:readerSiblings,trail:readerTrail}:null;
 const state={...history.state,project:issueProject(),reading:{...demo,pageScroll:scrollY},offset:reader.scrollTop,preview};
 history.replaceState(state,'');
}
function recordPreview(id,fromList){
 if(applyingAddress||fullIssuePage())return;
 const existing=$('p-reader').open;
 if(!existing)storeReadingPosition();
 const saved=history.state;
 const listPosition=existing&&saved?.listPosition?saved.listPosition:{
  boardScroll:$('p-board')?.scrollTop??demo.boardScroll,
  pageScroll:demo.view==='graph'?demo.pageScroll:scrollY
 };
 const returnId=fromList?id:existing?saved?.returnId:(demo.returnSelected??id);
 const state={...saved,previewId:id,preview:null,listPosition,returnId,reading:{...demo},project:issueProject()};
 history[existing?'replaceState':'pushState'](state,'');
}
function clearPreviewAddress(){
 if(applyingAddress||fullIssuePage())return;
 if(history.state?.previewId||addressParams().has('show')){
  history.replaceState({...history.state,previewId:null,offset:0},'',addressParams().has('show')?issueAddress():location.href);
 }
}
function fullIssuePage(){return !$('p-issue-page').hidden;}
function leaveIssueReader(){
 if($('p-reader').open)$('p-reader').close();
 $('p-reader-body').replaceChildren();
 const page=$('p-issue-page');page.replaceChildren();page.hidden=true;page.classList.remove('p-attributes-open');
 document.body.classList.remove('p-full','p-split');
 document.querySelector('.p-workspace').hidden=false;
}
function enterFullIssue(id){
 const nav=readerId===id&&$('p-reader').open?captureIssueNav($('p-reader')):null;
 if(!fullIssuePage())storeReadingPosition();
 const state={...history.state,standaloneNav:nav,previewId:null,project:issueProject(),reading:{...demo}};
 history.pushState(state,'',issueAddress(id));
 openStandalone(id);
}
function returnToIssueList(){
 const full=fullIssuePage(),saved=history.state;
 const row=saved?.returnId??readerGraphOrigin??demo.returnSelected??demo.selected;
 const pos=saved?.listPosition;
 leaveIssueReader();
 if(demo.view!=='billboard')demo={...reduceDemo(demo,{type:'RETURN'}),graphFromAtlas:false};
 demo={...demo,...pos,selected:row};
 const state={project:issueProject(),reading:{...demo}};
 if(full)history.pushState(state,'',issueAddress());
 else history.replaceState(state,'',addressParams().has('show')?issueAddress():location.href);
 renderDemo();window.scrollTo(0,demo.pageScroll);
 (document.querySelector(`[data-read="${row}"]`)||$('p-query')).focus({preventScroll:true});
}
function plainLinkClick(event){
 return event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey;
}
let applyingAddress=false;
async function restoreIssueAddress(){
 const params=addressParams(),project=params.get('project')||history.state?.project,id=Number(params.get('issue')||history.state?.previewId||params.get('show'));
 applyingAddress=true;
 try{
  leaveIssueReader();
  if(project&&(project!==issueProject()||(params.get('mode')==='online')!==(currentData.mode==='online'))){
   const source={'parkth1026/parking-agents':'github','neon/TWE/aes-agent':'gitlab'}[project];
   const sample=fixtureCatalog.cases.find(c=>c.id===project);
   if(source||sample){
    $('p-platform').value=source||'synthetic';$('p-mode').value=params.get('mode')==='online'?'online':'snapshot';
    if(sample)$('p-example').value=sample.id;
    await loadDataset();
   }
   if(project!==issueProject()||(params.get('mode')==='online')!==(currentData.mode==='online')){
    $('p-message').textContent='无法载入链接指定的项目或数据版本。请检查连接，或导入对应的离线快照。';return;
   }
  }
  const saved=history.state;
  if(saved?.project===issueProject()&&saved.reading){
   demo={...demo,...saved.reading};
   // Older tabs stored the old default even when there was no tag combination.
   if(saved.reading.tagMatchExplicit===undefined && demo.tags.length<2)demo.tagMatch='any';
  if(demo.view==='graph')demo.view='billboard';
  if(params.get('view')==='graph')demo.view='atlas';
  renderDemo();window.scrollTo(0,demo.pageScroll||0);
 } else if(params.get('view')==='graph'){demo.view='atlas';renderDemo();}
  if(params.has('issue')||params.has('show')||saved?.previewId){
   if(!Number.isSafeInteger(id)||!itemById(id)){$('p-message').textContent='此项目的当前数据中找不到该 Issue。';return;}
   if(params.has('issue'))openStandalone(id);
   else {
    const preview=saved?.preview?.id===id?saved.preview:null;
    showReader(id,'list',preview?.siblings);
    if(preview?.trail?.length){readerTrail=preview.trail;showReader(id,'back',preview.siblings);}
    restoreIssueNav($('p-reader'),preview?.nav);$('p-reader').scrollTop=saved?.offset||0;
   }
  }
 }finally{applyingAddress=false;}
}
function openStandalone(id){
 leaveIssueReader();
 const page=$('p-issue-page');page.dataset.issueId=id;page.hidden=false;
 document.body.classList.add('p-full');document.querySelector('.p-workspace').hidden=true;
 showReader(id,'page');restoreIssueNav(page,history.state?.standaloneNav);document.title=itemById(id).title+' · #'+id+' · '+currentData.repo;
 window.scrollTo(0,0);$('p-reader-title').focus({preventScroll:true});
}
window.addEventListener('pagehide',()=>{if(!fullIssuePage())storeReadingPosition();});
window.addEventListener('popstate',()=>{void restoreIssueAddress();});

