(() => {
  'use strict';
  const M = window.V3Model;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clone = value => JSON.parse(JSON.stringify(value));
  const labelPlatform = repo => repo?.platform === 'github' ? 'GitHub' : 'GitLab';
  const stamp = value => value ? new Date(value).toLocaleString('zh-CN', {hour12:false}) : '未采集';
  const defaults = () => ({q:'',state:'all',owner:'all',kind:'all',tags:[],tagMatch:'all',blockedOnly:false,sort:'updated',parentKey:'all'});
  const SESSION = 'graph-v3-window-state';
  const SHARED = 'graph-v3-review-revisions';
  const defaultRepo = M.getRepo('gitlab|git.51vr.local|2390') || M.repos.find(r => r.availability === 'ready') || M.repos[0];
  let shared = readStorage(localStorage, SHARED, {});
  let state = readStorage(sessionStorage, SESSION, {repoKey:defaultRepo.key, repos:{}, scale:1, scenario:'ready'});
  if (!M.getRepo(state.repoKey)) state.repoKey = defaultRepo.key;
  state.repos ||= {}; state.scale ||= 1; state.scenario ||= 'ready';
  let graph = null, treeRows = [], listLimit = 100, treeLimit = 150, filterDraft = null;
  let projectResults = [], projectIndex = 0, projectEpoch = 0, projectTimer;
  let selectedConnection = null, connectionStage = 'select', connectionOperation = 'open';
  let toastTimer, persistTimer, restoreFocus = null;
  const originalIssues = new Map();
  const allIssueByRepo = new Map();
  const sourceIssues = new Map();
  for (const issue of M.data.issues) {
    if (!allIssueByRepo.has(issue.repoKey)) allIssueByRepo.set(issue.repoKey, []);
    allIssueByRepo.get(issue.repoKey).push(issue);
    const url=sourceIdentity(issue.sourceUrl);if(url){if(!sourceIssues.has(url))sourceIssues.set(url,[]);sourceIssues.get(url).push(issue);}
  }
  function readStorage(storage, key, fallback) { try { return JSON.parse(storage.getItem(key)) || fallback; } catch { return fallback; } }
  function writeStorage(storage, key, value) { try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }
  function revision(repoKey = state.repoKey) { return shared[repoKey]?.revision || 0; }
  function repoState(key = state.repoKey) {
    if (!state.repos[key]) state.repos[key] = {filters:defaults(),view:key === defaultRepo.key?'graph':'list',focusKey:key === defaultRepo.key && M.getIssue(`${key}#73`)?`${key}#73`:null,mode:key===defaultRepo.key?'neighbors':'scope',depth:key===defaultRepo.key?1:2,relationKinds:['parent','blocks','relates'],parentKind:'all',collapsed:[],viewport:null,selectedKey:null,reader:null,targetKey:null,includeComments:false,lastSeen:revision(key),scrollTop:0};
    const value = state.repos[key]; value.filters = {...defaults(),...value.filters}; value.collapsed ||= []; value.relationKinds ||= ['parent','blocks','relates'];
    return value;
  }
  const repo = () => M.getRepo(state.repoKey);
  const current = () => repoState();
  function save() { writeStorage(sessionStorage, SESSION, state); }
  function scheduleSave() { clearTimeout(persistTimer); persistTimer = setTimeout(save, 120); }
  function safeUrl(raw) { try { const u = new URL(raw); return ['http:','https:'].includes(u.protocol) ? u.href : null; } catch { return null; } }
  function sourceIdentity(raw){try{const u=new URL(raw);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?`${u.origin}${u.pathname.replace(/\/$/,'')}`:null;}catch{return null;}}
  function knownIssueLink(url,readingIssue){
    const candidates=sourceIssues.get(sourceIdentity(url))||[];
    const sameRepo=candidates.find(i=>i.repoKey===readingIssue?.repoKey);if(sameRepo)return sameRepo;
    const contextRepo=M.getRepo(readingIssue?.repoKey),sameSource=candidates.filter(i=>{const r=M.getRepo(i.repoKey);return r?.sourceKind===contextRepo?.sourceKind&&r?.platform===contextRepo?.platform&&r?.host===contextRepo?.host;});
    return sameSource.length===1?sameSource[0]:candidates.length===1?candidates[0]:null;
  }
  function issueName(key) { const i=M.getIssue(key),r=i&&M.getRepo(i.repoKey); return i?`${r?.path || i.repoKey} #${i.iid} ${i.title}`:`不可用对象 · ${key}`; }
  function badge(issue) { return `<span class="badge ${issue.state==='closed'?'green':'amber'}">${issue.state==='closed'?'已关闭':'未关闭'}</span>`; }
  function toast(text) { $('toast').textContent=text; $('toast').classList.remove('hide'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('toast').classList.add('hide'),3200); }
  function markup() {
    $('v3-root').innerHTML = `
      <aside class="review-bar" aria-label="原型评审控制面"><strong>UX v3 · 对照物</strong><label>数据 <select id="reviewDataset" aria-label="评审数据集"></select></label><label>场景 <select id="reviewScenario"><option value="ready">正常快照</option><option value="offline">离线</option><option value="rate">配额延后</option><option value="denied">访问已拒绝</option><option value="partial">关系不完整</option><option value="credential-none">无已有凭据</option><option value="credential-expired">凭据已失效</option><option value="identity-changed">外部账号变化</option><option value="port-conflict">启动端口冲突</option><option value="upgrade">升级恢复</option></select></label><button id="reviewUpdate">模拟当前项目更新</button><button id="reviewRecover">恢复场景</button><span class="muted review-hint">真实采集快照与明确标注的 fixtures；不连接认证或远端，不启动服务。</span></aside>
      <main class="app-shell" id="appShell"><header class="app-header row between"><div class="row"><svg class="brand-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="5" cy="6" r="3"/><circle cx="19" cy="6" r="3"/><circle cx="12" cy="19" r="3"/><path d="M8 6h8M6.5 8.5l4 8M17.5 8.5l-4 8"/></svg><div><h1>Graph</h1><div id="identity" class="identity"></div></div></div><div class="row header-actions"><button id="openConnection" class="ghost">另一连接</button><button id="newWindow" class="ghost" title="在独立窗口打开当前上下文">新窗口 ↗</button><button id="settingsButton" class="icon" aria-label="显示与诊断设置">⚙</button></div></header>
      <section class="project-line row between"><button id="projectSwitch" class="project-button"><strong id="projectName"></strong><small id="projectPath"></small></button><div class="provenance" id="provenance"></div></section>
      <div id="scenarioNotice" role="status"></div><div id="updateNotice" aria-live="polite"></div>
      <section class="toolbar"><nav class="tabs" aria-label="Issue视图"><button data-view="list">列表</button><button data-view="tree">层级树</button><button data-view="graph">关系图</button></nav><input id="issueQuery" class="query" type="search" placeholder="搜索编号、标题、标签、负责人" aria-label="搜索Issue"><button id="filtersButton">筛选</button><select id="sortSelect" aria-label="结果排序"><option value="updated">最近更新</option><option value="iid">编号升序</option><option value="title">标题</option></select><button id="syncButton" class="ghost">检查更新</button></section>
      <div id="filterChips" class="chips"></div><div id="scopeTools" class="scope-tools row wrap"></div><div id="deniedSurface" class="hide"></div>
      <section id="listSurface"></section><section id="treeSurface" class="hide"></section><section id="graphSurface" class="hide"><div id="graphHost" class="graph-host"></div><div class="legend"><span>紫线：父子/Map归属</span><span>琥珀箭头：前项阻塞后项</span><span>灰色虚线：普通关联</span><span>命中与上下文分别标识；关闭 ≠ 验收通过</span></div></section>
      <div class="count-line"><span id="resultCount"></span><span id="syncStatus"></span></div><footer class="app-footer"><span>只读 · 对象、关系与原始证据可核对</span><span id="footerSource"></span></footer></main>
      <dialog id="projectDialog" class="dialog"><header class="dialog-head row between"><div><h2>选择项目</h2><p id="projectConnection" class="muted small"></p></div><button data-close="projectDialog" aria-label="关闭项目选择">×</button></header><div class="dialog-body"><p id="projectScope" class="small muted"></p><input id="projectQuery" class="project-search" type="search" placeholder="按名称或完整路径搜索" aria-label="项目关键词"><div id="projectFeedback" class="small muted" role="status"></div><div id="projectOptions"></div><div class="row" style="margin-top:16px"><input id="projectAddress" class="grow" placeholder="或粘贴本实例项目URL / owner/repo" aria-label="项目地址"><button id="projectAddressOpen">打开地址</button></div></div></dialog>
      <dialog id="filterDialog" class="dialog"><header class="dialog-head row between"><div><h2>筛选 Issue</h2><p class="muted small">修改保留在草稿中，应用后更新全部视图。</p></div><button data-close="filterDialog" aria-label="关闭筛选">×</button></header><div class="dialog-body"><div id="filterFields" class="filter-grid"></div><div style="margin-top:16px"><h3>标签组合</h3><div class="row wrap" style="margin-top:8px"><label><input type="radio" name="tagMatch" value="all">全部匹配 AND</label><label><input type="radio" name="tagMatch" value="any">任一匹配 OR</label></div><div id="filterTags" class="filter-tags"></div></div><p id="filterPreview" class="muted small" style="margin-top:14px" role="status"></p></div><footer class="dialog-actions"><button id="filterReset">重置草稿</button><span class="spacer"></span><button data-close="filterDialog">取消</button><button id="filterApply" class="primary">应用筛选</button></footer></dialog>
      <dialog id="readerDialog" class="dialog reader-dialog"><header class="dialog-head"><div class="row between"><div class="row"><button id="readerBack" aria-label="返回上一个阅读对象">← 返回</button><button id="readerGraph">聚焦关系图</button></div><div class="row"><a id="originalLink" target="_blank" rel="noopener noreferrer">原平台原文 ↗</a><button id="readerCopyLink" aria-label="复制Issue深链">复制链接</button><button data-close="readerDialog" aria-label="关闭阅读器">×</button></div></div><h2 id="readerTitle" class="reader-title"></h2><div id="readerMeta" class="reader-meta row wrap"></div></header><div id="readerTrail" class="reader-trail"></div><nav class="reader-tabs" aria-label="阅读器内容"><button data-reader-tab="body">正文</button><button data-reader-tab="relations">直接关系</button><button data-reader-tab="comments">讨论</button><button data-reader-tab="handoff">交接</button></nav><div id="readerBody" class="dialog-body"></div><footer class="dialog-actions"><span id="readerFeedback" class="grow small muted" role="status"></span><button id="readerTarget">设为交接目标</button></footer></dialog>
      <dialog id="connectionDialog" class="dialog"><header class="dialog-head row between"><div><h2 id="connectionTitle">打开另一连接</h2><p class="muted small">每个后端固定平台、实例与身份；这里模拟连接选择，不读取凭据。</p></div><button data-close="connectionDialog" aria-label="关闭连接选择">×</button></header><div id="connectionBody" class="dialog-body"></div><footer class="dialog-actions"><button id="connectionCancel">取消</button><button id="connectionContinue" class="primary">确认并打开</button></footer></dialog>
      <dialog id="settingsDialog" class="dialog"><header class="dialog-head row between"><h2>显示与诊断</h2><button data-close="settingsDialog" aria-label="关闭设置">×</button></header><div class="dialog-body stack"><div class="settings-line"><label for="uiScale">整体界面缩放（含阅读器）</label><select id="uiScale"><option value="0.85">85%</option><option value="1">100%</option><option value="1.15">115%</option><option value="1.25">125%</option></select></div><p class="small muted">整体界面缩放与关系画布缩放独立。</p><div id="diagnostics"></div><button id="copyAppLink">复制当前工作台链接</button></div></dialog>
      <dialog id="changesDialog" class="dialog"><header class="dialog-head row between"><h2>相对本窗口上次查看的变化</h2><button data-close="changesDialog">×</button></header><div id="changesBody" class="dialog-body"></div><footer class="dialog-actions"><button data-close="changesDialog">稍后查看</button><button id="acceptChanges" class="primary">载入并标记已查看</button></footer></dialog><div id="toast" class="toast hide" role="status"></div>`;
  }
  function syncUrl(push = false) {
    const rs=current(), u=new URL(location.href); u.search=''; u.searchParams.set('repo',state.repoKey); u.searchParams.set('view',rs.view);
    if(rs.focusKey)u.searchParams.set('focus',rs.focusKey); if(rs.reader)u.searchParams.set('issue',rs.reader.key);
    u.searchParams.set('mode',rs.mode); u.searchParams.set('depth',rs.depth); if(rs.filters.q)u.searchParams.set('q',rs.filters.q);
    const f={...rs.filters};delete f.q;if(JSON.stringify(f)!==JSON.stringify((({q,...rest})=>rest)(defaults())))u.searchParams.set('filters',JSON.stringify(f));
    try{history[push?'pushState':'replaceState']({graphV3:clone(state)},'',u);}catch{}save();
  }
  function readUrl() {
    const p=new URLSearchParams(location.search), key=p.get('repo'); if(key&&M.getRepo(key))state.repoKey=key;
    const rs=current(); if(['list','tree','graph'].includes(p.get('view')))rs.view=p.get('view');
    if(p.has('q'))rs.filters.q=p.get('q'); if(p.has('filters'))try{rs.filters={...defaults(),...rs.filters,...JSON.parse(p.get('filters'))};}catch{}
    if(p.has('focus'))rs.focusKey=M.getIssue(p.get('focus'))?p.get('focus'):null;
    if(['scope','neighbors','upstream','downstream'].includes(p.get('mode')))rs.mode=p.get('mode');
    if(p.has('depth'))rs.depth=Math.max(1,Math.min(8,Number(p.get('depth'))||2));
    if(p.has('issue')&&M.getIssue(p.get('issue')))rs.reader={key:p.get('issue'),tab:'body',top:0,trail:[],issueSnapshot:clone(M.getIssue(p.get('issue')))};
    else if(p.has('repo'))rs.reader=null;
  }
  function filtered(filters=current().filters) {
    let rows=M.query(state.repoKey,filters);
    if(filters.parentKey!=='all')rows=rows.filter(i=>{
      const parents=M.relationships(i.key).filter(r=>r.edge.kind==='parent'&&r.direction==='in');
      return filters.parentKey==='none'?parents.length===0:parents.some(r=>r.key===filters.parentKey);
    });
    return rows;
  }
  function applyReviewData() {
    for(const [key,original]of originalIssues){const i=M.getIssue(key);if(i)Object.assign(i,clone(original));}
    for(const [repoKey,entry] of Object.entries(shared))for(const change of entry.events||[]){
      const i=M.getIssue(change.key); if(!i||i.repoKey!==repoKey)continue;
      if(!originalIssues.has(i.key))originalIssues.set(i.key,clone(i));
      i.bodyMd=`${originalIssues.get(i.key).bodyMd}\n\n---\n\n### 评审模拟更新 v${change.revision}\n\n此段由 v3 评审控制面注入，非远端数据。${change.note || ''}`;
      i.updatedAt=change.at;
    }
  }
  function renderHeader(){
    const r=repo(),rs=current();$('identity').textContent=`${labelPlatform(r)} · ${r.host} · 本后端固定身份（快照演示）`;
    $('projectName').textContent=r.name;$('projectPath').textContent=r.path;
    $('provenance').innerHTML=`<span class="badge ${r.sourceKind==='fixture'?'amber':''}">${r.sourceKind==='fixture'?'受控 fixture · 模拟仓库':'真实采集快照 · 非实时'}</span><br>采集 ${esc(stamp(r.capturedAt||M.data.capturedAt))}`;
    $('footerSource').textContent=`${labelPlatform(r)} 原文可回源；Graph 不编辑 Issue`;
    $('issueQuery').value=rs.filters.q;$('sortSelect').value=rs.filters.sort;
    document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===rs.view));
    $('reviewDataset').value=r.key;$('reviewScenario').value=state.scenario;
    document.documentElement.style.setProperty('--scale',state.scale);$('uiScale').value=String(state.scale);
  }
  function renderChips(){
    const f=current().filters, chips=[];
    if(f.q)chips.push(['q',`搜索：${f.q}`]);if(f.state!=='all')chips.push(['state',f.state==='closed'?'已关闭':'未关闭']);
    if(f.owner!=='all')chips.push(['owner',`负责人：${f.owner==='unassigned'?'未分配':f.owner}`]);if(f.kind!=='all')chips.push(['kind',`类型：${f.kind}`]);
    if(f.blockedOnly)chips.push(['blockedOnly','存在未关闭或未知前置']);if(f.parentKey!=='all')chips.push(['parentKey',`父项：${f.parentKey==='none'?'无归属':issueName(f.parentKey)}`]);
    f.tags.forEach(t=>chips.push([`tag:${t}`,`标签 ${t}`]));
    $('filterChips').innerHTML=chips.map(([key,text])=>`<button class="chip" data-remove-filter="${esc(key)}" title="移除此条件">${esc(text)} ×</button>`).join('')+(f.tags.length>1?`<span class="badge">${f.tagMatch==='all'?'AND 全部':'OR 任一'}</span>`:'')+(chips.length?'<button class="chip ghost" id="clearAllFilters">清空条件</button>':'');
    $('filtersButton').textContent=`筛选${chips.length?` · ${chips.length}`:''}`;
  }
  function renderScope(){
    const rs=current();if(rs.view==='list'){$('scopeTools').innerHTML='';$('scopeTools').classList.add('hide');return;}$('scopeTools').classList.remove('hide');
    if(rs.view==='tree'){$('scopeTools').innerHTML=`<label class="row small">树的归属来源 <select id="treeParentKind"><option value="all">全部（来源保留）</option><option value="native">原生父子</option><option value="map">Wayfinder Map</option></select></label><span class="small muted">祖先补齐不计入命中；循环与重复归属显式标注。</span>`;$('treeParentKind').value=rs.parentKind;return;}
    $('scopeTools').innerHTML=`<label class="row small">范围<select id="graphMode"><option value="scope">当前查询</option><option value="neighbors">焦点邻域</option><option value="upstream">前置闭包</option><option value="downstream">后续影响</option></select></label><label class="row small">深度<select id="graphDepth">${[1,2,3,4,6,8].map(n=>`<option>${n}</option>`).join('')}</select></label><span id="focusLabel" class="small muted grow truncate"></span><button id="clearFocus" class="icon">清焦点</button><button id="graphFit" class="icon" title="适配全部可见节点">适配</button><button id="graphReset" class="icon" title="100%并居中">100%</button><button id="graphOut" class="icon" aria-label="画布缩小">−</button><button id="graphIn" class="icon" aria-label="画布放大">＋</button><div class="row wrap small">${[['parent','归属'],['blocks','阻塞'],['relates','关联']].map(([kind,name])=>`<label><input type="checkbox" data-relation-kind="${kind}" ${rs.relationKinds.includes(kind)?'checked':''}>${name}</label>`).join('')}</div>`;
    $('graphMode').value=rs.mode;$('graphDepth').value=rs.depth;$('focusLabel').textContent=rs.focusKey?`焦点 ${issueName(rs.focusKey)}`:'无焦点 · 按完整查询结果';
  }
  function renderList(rows){
    $('listSurface').innerHTML=`<div class="record head"><span>编号</span><span>标题 / 标签</span><span>状态</span><span class="extra">类型</span><span class="extra">负责人</span><span></span></div>`+rows.slice(0,listLimit).map(i=>`<div class="record ${current().selectedKey===i.key?'selected':''}"><span class="mono muted">#${i.iid}</span><div><button class="issue-title" data-open="${esc(i.key)}">${esc(i.title)}</button><div class="issue-subtitle">${i.labels.slice(0,4).map(t=>`<span class="badge">${esc(t)}</span>`).join('')}${i.labels.length>4?`<span>+${i.labels.length-4}</span>`:''}</div></div>${badge(i)}<span class="extra small ${i.kind==='map'?'purple':'muted'}">${esc(i.kind)}</span><span class="extra small muted">${esc(i.assignees.join(', ')||'未分配')}</span><button data-focus="${esc(i.key)}" class="icon ghost" aria-label="聚焦 #${i.iid} 关系图">◎</button></div>`).join('')+(rows.length?rows.length>listLimit?`<button id="loadList" class="load-more">继续显示（已显示 ${listLimit} / ${rows.length}）</button>`:'':emptyQuery());
  }
  function emptyQuery(){return '<div class="empty"><h3>没有匹配的 Issue</h3><p>查询作用于当前项目的完整采集数据；可清空条件或选择其他项目。</p><button id="resetQuery">清空查询与筛选</button></div>';}
  function renderTree(rows){
    treeRows=M.tree(state.repoKey,{matchKeys:rows.map(i=>i.key),parentKind:current().parentKind});
    const collapsed=new Set(current().collapsed), hiddenDepth=[];let shown=[];
    for(const row of treeRows){while(hiddenDepth.length&&row.depth<=hiddenDepth.at(-1))hiddenDepth.pop();if(hiddenDepth.length)continue;shown.push(row);if(collapsed.has(row.issue.key))hiddenDepth.push(row.depth);}
    $('treeSurface').innerHTML=shown.slice(0,treeLimit).map(row=>{const i=row.issue,hasChildren=M.relationships(i.key).some(r=>r.edge.kind==='parent'&&r.direction==='out'&&(current().parentKind==='all'||r.edge.parentKind===current().parentKind));return `<div class="tree-row ${row.context?'context':''}" style="padding-left:${Math.min(row.depth,12)*18+5}px"><button class="icon ghost" data-collapse="${esc(i.key)}" aria-label="${collapsed.has(i.key)?'展开':'折叠'} #${i.iid}" ${hasChildren?'':'disabled'}>${hasChildren?(collapsed.has(i.key)?'▸':'▾'):'·'}</button><span class="mono muted small">#${i.iid}</span><button class="issue-title" data-open="${esc(i.key)}">${esc(i.title)}</button>${row.context?'<span class="badge">祖先上下文</span>':''}${row.cycle?'<span class="badge amber">循环/重复归属</span>':''}${i.repoKey!==state.repoKey?`<small>${esc(M.getRepo(i.repoKey)?.path||'跨仓')}</small>`:''}${badge(i)}<button class="icon ghost" data-focus="${esc(i.key)}" aria-label="聚焦此项">◎</button></div>`;}).join('')+(shown.length>treeLimit?`<button id="loadTree" class="load-more">继续显示（${treeLimit} / ${shown.length} 行）</button>`:'')+(!treeRows.length?emptyQuery():'');
    return {rows:treeRows.length,ancestors:treeRows.filter(r=>r.context).length};
  }
  function renderGraph(rows){
    const rs=current(), result=M.graph(state.repoKey,{focusKey:rs.focusKey,mode:rs.mode,depth:rs.depth,relationKinds:rs.relationKinds,matchKeys:rows.map(i=>i.key),limit:500});
    resizeGraphHost();
    if(!graph)graph=new window.V3Graph($('graphHost'),{onOpen:key=>openReader(key),onFocus:key=>focusIssue(key),onViewportChange:viewport=>{current().viewport=viewport;scheduleSave();}});
    graph.setData(result,{selectedKey:rs.selectedKey,viewport:rs.viewport||undefined,preserveViewport:!!rs.viewport});
    return result;
  }
  function resizeGraphHost(){
    const host=$('graphHost');if(!host||$('graphSurface').classList.contains('hide'))return;
    host.style.height=`${Math.max(360,(window.innerHeight-host.getBoundingClientRect().top)/state.scale-105)}px`;
  }
  function pending(){return(shared[state.repoKey]?.events||[]).filter(e=>e.revision>(current().lastSeen||0));}
  function renderStatus(){
    const scenario=state.scenario, denied=scenario==='denied'||scenario==='identity-changed';let html='';
    if(scenario==='offline')html='<div class="notice"><strong>网络不可用（评审模拟）</strong><p>显示最后采集快照，无法确认当前权限或最新变化；本状态不等于已确认失权。</p><button id="retryScenario">重试</button></div>';
    if(scenario==='rate')html='<div class="notice"><strong>更新已延后（评审模拟配额）</strong><p>保留已有快照与当前位置。模拟预算恢复前不发起检查；实际产品等待时间应取服务端响应。</p><button id="quotaInfo">查看调度状态</button></div>';
    if(scenario==='partial')html='<div class="notice"><strong>关系采集范围不完整（评审模拟）</strong><p>仅显示已知边；空白不表示“无关系”。图与交接材料均保留缺口提示。</p><button id="retryScenario">重试缺失范围</button></div>';
    if(denied)html='<div class="notice error"><strong>访问校验未通过（评审模拟）</strong><p>当前项目内容与阅读缓存暂停展示；保留本机记录，恢复原身份/权限后重新验证。</p></div>';
    $('scenarioNotice').innerHTML=html;
    $('deniedSurface').classList.toggle('hide',!denied);if(denied){$('deniedSurface').innerHTML='<div class="deny-overlay"><h2>此项目暂不可读取</h2><p>不把授权失败当作项目为空，也不删除保存的快照。请恢复原账号的项目权限，再重新检测。</p><button id="retryScenario">重新检测</button> <button id="deniedConnection">打开另一连接</button></div>';if($('readerDialog').open){current().reader=null;$('readerDialog').close();}}
    const events=pending();$('updateNotice').innerHTML=events.length&&!denied?`<div class="notice blue row between"><span>本窗口上次查看后，${new Set(events.map(e=>e.key)).size} 条 Issue 有模拟更新 <span class="small muted">v${current().lastSeen||0} → v${revision()}</span></span><button id="showChanges">查看变化</button></div>`:'';
    $('syncButton').disabled=['rate','denied','identity-changed'].includes(scenario);
    $('syncStatus').textContent=denied?'访问不可用':scenario==='rate'?'配额等待 · 未声称最新':scenario==='offline'?'离线快照':`采集 ${stamp(repo().capturedAt||M.data.capturedAt)}${revision()?` · 模拟修订 v${revision()}`:''}`;
    return denied;
  }
  function render(){
    renderHeader();renderChips();renderScope();const denied=renderStatus(),rs=current();
    for(const view of ['list','tree','graph'])$(`${view}Surface`).classList.toggle('hide',denied||rs.view!==view);
    if(denied){$('resultCount').textContent='内容已遮蔽 · 非空结果';save();return;}
    const rows=filtered();let suffix='';
    if(rs.view==='list')renderList(rows);if(rs.view==='tree'){const t=renderTree(rows);suffix=` · ${t.ancestors} 行祖先上下文（不计命中）`;}
    if(rs.view==='graph'){const g=renderGraph(rows);suffix=` · 图内 ${g.nodes.length} / ${g.totalNodes} 节点${g.omitted?` · ${g.omitted} 节点未展示`:''}${g.unknownCount?` · ${g.unknownCount} 不可用引用`:''}`;}
    $('resultCount').textContent=`${rows.length} / ${(allIssueByRepo.get(state.repoKey)||[]).length} 条命中${suffix}${state.scenario==='partial'?' · 关系不完整':''}`;save();
  }
  function setView(view,push=true){rememberReader();current().view=view;listLimit=100;treeLimit=150;render();syncUrl(push);}
  function focusIssue(key){if(!M.getIssue(key))return toast('该目标未采集，无法伪造节点内容');const rs=current();rs.selectedKey=key;rs.focusKey=key;rs.mode='neighbors';rs.view='graph';rs.viewport=null;render();syncUrl(true);}
  function switchRepo(key,{push=true}={}){
    const r=M.getRepo(key);if(!r)return;if(!r.member)return toast('此项目不在当前成员/参与范围');if(r.availability==='denied')return toast('当前快照标记此项目访问被拒绝，请核验权限');
    rememberReader();state.repoKey=key;repoState();listLimit=100;treeLimit=150;projectEpoch++;if($('projectDialog').open)$('projectDialog').close();if($('readerDialog').open)$('readerDialog').close();
    current().reader=null;render();syncUrl(push);$('projectSwitch').focus();
  }
  function activeConnectionRepos(){const r=repo();return M.repos.filter(p=>p.platform===r.platform&&p.host===r.host&&p.sourceKind===r.sourceKind);}
  function openProjects(){restoreFocus=$('projectSwitch');$('projectConnection').textContent=`${labelPlatform(repo())} · ${repo().host} · 固定快照身份`;$('projectScope').textContent=repo().platform==='github'?'当前凭据可访问的自有、协作、组织参与仓库 · 此处为受控数据':'仅成员项目 · 名称与完整命名空间检索 · 此处为采集/受控数据';$('projectQuery').value='';$('projectAddress').value='';projectIndex=0;renderProjects();$('projectDialog').showModal();$('projectQuery').focus();}
  function renderProjects(){
    const q=$('projectQuery').value.trim().toLowerCase();projectResults=activeConnectionRepos().filter(r=>r.member&&`${r.name} ${r.path}`.toLowerCase().includes(q));projectIndex=Math.max(0,Math.min(projectIndex,projectResults.length-1));
    $('projectFeedback').textContent=`当前完整载入 ${activeConnectionRepos().filter(r=>r.member).length} 个成员项目 · 命中 ${projectResults.length} 个（本地对照数据，不代表远端全集）`;
    $('projectOptions').innerHTML=projectResults.map((r,index)=>`<button class="repo-option ${index===projectIndex?'selected':''}" data-project="${esc(r.key)}" ${r.availability==='denied'?'aria-disabled="true"':''}><div class="row between"><strong>${esc(r.name)}</strong><span class="badge">${r.sourceKind==='fixture'?'fixture':'采集快照'}</span></div><div class="repo-path">${esc(r.path)}</div><div class="small muted">${r.availability==='denied'?'当前访问不可用':state.repos[r.key]?'最近查看 · 已建立本窗口基线':'可读取 · 首次进入建立基线'}</div></button>`).join('')||'<div class="empty"><h3>没有匹配项目</h3><p>该结果仅针对当前连接已载入的成员范围。</p><button id="clearProjectSearch">清空关键词</button></div>';
  }
  function addressOpen(){
    let value=$('projectAddress').value.trim(),path=value;const r=repo();if(!value)return;
    if(/^https?:\/\//i.test(value)){try{const u=new URL(value);if(u.host!==r.host)throw new Error('该URL不属于当前实例；请先打开对应连接。');if(u.username||u.password)throw new Error('请使用不含凭据的项目URL。');path=decodeURIComponent(u.pathname).replace(/^\/|\/$/g,'').replace(/\.git$/,'');}catch(e){$('projectFeedback').textContent=e.message;return;}}
    else if(value.includes('://')){$('projectFeedback').textContent='仅支持本实例的HTTP(S) URL或项目路径。';return;}
    const target=activeConnectionRepos().find(p=>p.path===path.replace(/^\/|\/$/g,''));if(!target||!target.member){$('projectFeedback').textContent='当前载入范围无法确认此项目的成员关系/访问；不会跳到其他实例或猜测同名项目。';return;}switchRepo(target.key);
  }
  function openFilters(){filterDraft=clone(current().filters);renderFilterDraft();$('filterDialog').showModal();$('draftState').focus();}
  function renderFilterDraft(){
    const all=allIssueByRepo.get(state.repoKey)||[],owners=[...new Set(all.flatMap(i=>i.assignees))].sort(),kinds=[...new Set(all.map(i=>i.kind))].sort(),tags=[...new Set(all.flatMap(i=>i.labels))].sort();
    const parents=[...new Set(M.data.edges.filter(e=>e.kind==='parent'&&M.getIssue(e.to)?.repoKey===state.repoKey).map(e=>e.from))].filter(key=>M.getIssue(key));
    const options=(values,selected)=>values.map(([value,label])=>`<option value="${esc(value)}" ${selected===value?'selected':''}>${esc(label)}</option>`).join('');
    $('filterFields').innerHTML=`<label class="field">状态<select id="draftState">${options([['all','全部'],['opened','未关闭'],['closed','已关闭']],filterDraft.state)}</select></label><label class="field">负责人<select id="draftOwner">${options([['all','全部'],['unassigned','未分配'],...owners.map(v=>[v,v])],filterDraft.owner)}</select></label><label class="field">类型<select id="draftKind">${options([['all','全部'],...kinds.map(v=>[v,v])],filterDraft.kind)}</select></label><label class="field">直接父项 / Map归属<select id="draftParent">${options([['all','全部'],['none','无直接父项'],...parents.map(key=>[key,issueName(key)])],filterDraft.parentKey)}</select></label><label class="row"><input type="checkbox" id="draftBlocked" ${filterDraft.blockedOnly?'checked':''}>存在未关闭或未知前置</label>`;
    $('filterTags').innerHTML=tags.map(t=>`<label><input type="checkbox" data-draft-tag="${esc(t)}" ${filterDraft.tags.includes(t)?'checked':''}>${esc(t)}</label>`).join('')||'<p class="muted">当前项目没有标签</p>';
    document.querySelectorAll('input[name=tagMatch]').forEach(i=>i.checked=i.value===filterDraft.tagMatch);previewDraft();
  }
  function readDraft(){if(!filterDraft)return;Object.assign(filterDraft,{state:$('draftState').value,owner:$('draftOwner').value,kind:$('draftKind').value,parentKey:$('draftParent').value,blockedOnly:$('draftBlocked').checked,tags:[...document.querySelectorAll('[data-draft-tag]:checked')].map(i=>i.dataset.draftTag),tagMatch:document.querySelector('input[name=tagMatch]:checked')?.value||'all'});previewDraft();}
  function previewDraft(){$('filterPreview').textContent=`应用后 ${filtered(filterDraft).length} 条命中。当前列表、树与图尚未改变。`;}
  function removeFilter(key){const f=current().filters;if(key.startsWith('tag:'))f.tags=f.tags.filter(t=>t!==key.slice(4));else f[key]=defaults()[key];current().viewport=null;render();syncUrl();}
  function markdown(source,readingIssue){
    if(!window.marked||!window.DOMPurify)throw new Error('v3 build must inline marked and DOMPurify before app.js');
    const html=window.marked.parse(String(source||''),{gfm:true,breaks:false});
    const clean=window.DOMPurify.sanitize(html,{FORBID_TAGS:['script','style','iframe','form','input','button','video','audio','object','embed'],FORBID_ATTR:['style','srcset'],ADD_ATTR:['target']});
    const template=document.createElement('template');template.innerHTML=clean;
    template.content.querySelectorAll('a').forEach(a=>{const raw=a.getAttribute('href');if(!raw)return;let url=safeUrl(raw);if(!url&&readingIssue?.sourceUrl)try{url=safeUrl(new URL(raw,readingIssue.sourceUrl).href);}catch{}if(url){a.href=url;a.target='_blank';a.rel='noopener noreferrer';const known=raw.startsWith('#')?null:knownIssueLink(url,readingIssue);if(known){a.dataset.issueLink=known.key;a.title='在阅读器中打开已采集Issue；原始链接仍保留';}}else{a.removeAttribute('href');a.title='该链接未能解析为安全原平台地址';}});
    template.content.querySelectorAll('img').forEach(img=>{const note=document.createElement('span');note.className='media-placeholder';note.textContent=`图片：${img.alt||'原文图片'} · 为避免加载受保护或外部资源，请在原平台查看。`;const url=safeUrl(img.getAttribute('src'));if(url){const a=document.createElement('a');a.href=url;a.textContent=' 打开图片原地址 ↗';a.target='_blank';a.rel='noopener noreferrer';note.append(a);}img.replaceWith(note);});
    return template.innerHTML;
  }
  function rememberReader(){const rs=current();if(rs.reader&&$('readerDialog')?.open)rs.reader.top=$('readerBody').scrollTop;save();}
  function openReader(key,follow=false){
    if(['denied','identity-changed'].includes(state.scenario))return toast('访问暂停，不能读取缓存正文');const i=M.getIssue(key);if(!i)return toast('该引用对象未采集或不可访问，不提供伪造正文');
    rememberReader();const rs=current(),old=rs.reader;restoreFocus=document.activeElement;
    rs.reader={key,tab:'body',top:0,trail:follow&&old?[...(old.trail||[]),{key:old.key,tab:old.tab,top:old.top,issueSnapshot:old.issueSnapshot}].slice(-30):[],issueSnapshot:clone(i)};
    if(!rs.targetKey)rs.targetKey=key;rs.selectedKey=key;renderReader();if(!$('readerDialog').open)$('readerDialog').showModal();$('readerBody').scrollTop=0;syncUrl(true);
  }
  function relationCards(key){return M.relationships(key).map(r=>`<article class="relation-card"><div class="row wrap"><span class="badge ${r.edge.kind==='blocks'?'amber':''}">${esc(r.label)}</span><span class="badge">${r.edge.origin==='native'?'平台原生':'正文约定'}${r.edge.parentKind?` · ${r.edge.parentKind==='map'?'Map归属':'父子层级'}`:''}</span>${r.issue?badge(r.issue):'<span class="badge amber">未采集/不可用</span>'}</div>${r.issue?`<button class="issue-title" data-follow="${esc(r.key)}" style="margin-top:7px">${esc(issueName(r.key))}</button>`:`<p class="small muted" style="margin-top:8px">${esc(r.key)} · 保留引用，不猜测标题或状态。</p>`}<p class="relation-evidence">${esc(r.edge.sourceText||'来源说明未采集')}</p></article>`).join('')||'<div class="empty">当前采集范围没有已知直接关系；这不是远端关系完整性的保证。</div>';}
  function handoffText(){
    const rs=current(),held=rs.reader?.key===rs.targetKey?rs.reader:(rs.reader?.trail||[]).find(item=>item.key===rs.targetKey),i=held?.issueSnapshot||M.getIssue(rs.targetKey);if(!i)return '交接目标未采集，不能生成任务正文。';const r=M.getRepo(i.repoKey),rels=M.relationships(i.key);
    const lines=[`请处理 ${labelPlatform(r)} ${r.host} / ${r.path} 中的 Issue #${i.iid}：${i.title}`,'',`对象身份：${i.key}`,`原文：${i.sourceUrl||'未采集'}`,`Issue更新时间：${i.updatedAt||'未采集'}`,`采集时间：${r.capturedAt||M.data.capturedAt||'未采集'}`,`数据性质：${r.sourceKind==='fixture'?'受控 fixture，不是真实远端仓库':'已采集快照，不代表远端当前状态'}`,`可用性：${state.scenario==='partial'?'关系不完整（评审模拟）':state.scenario==='offline'?'离线，仅最后快照':state.scenario==='rate'?'配额延后，仅最后快照':'当前采集数据'}；未采集/不可用引用不能解释为无依赖。`,'','## 原始正文',i.bodyMd||'（空正文）','','## 已知直接关系'];
    for(const rel of rels)lines.push(`- ${rel.label}：${rel.issue?issueName(rel.key):`${rel.key}（未采集/不可用）`}；来源：${rel.edge.origin}/${rel.edge.parentKind||rel.edge.kind}；证据：${rel.edge.sourceText||'未采集'}${rel.issue?.sourceUrl?`；原文：${rel.issue.sourceUrl}`:''}`);
    if(!rels.length)lines.push('当前采集范围没有已知直接关系，不承诺远端关系为空。');
    if(rs.includeComments){lines.push('','## 讨论');if(i.comments===null)lines.push('讨论未采集，不能伪造为0条。');else{for(const c of i.comments||[])lines.push(`### ${c.author} · ${c.createdAt}\n${c.body}`);if(!i.commentsComplete)lines.push('讨论采集不完整；未展示项未知。');if(i.commentsComplete&&!i.comments?.length)lines.push('当前完整采集范围内无讨论。');}}
    lines.push('','Graph 为只读交接工具；不会发送给 Agent 或修改原平台。');return lines.join('\n');
  }
  function renderReader(){
    const rs=current(),rd=rs.reader;if(!rd)return;const i=rd.issueSnapshot||M.getIssue(rd.key),r=M.getRepo(i.repoKey);if(!i)return;
    $('readerTitle').textContent=`#${i.iid} ${i.title}`;$('readerBack').disabled=!(rd.trail?.length);
    $('readerMeta').innerHTML=`${badge(i)}<span class="small muted">${esc(labelPlatform(r))} · ${esc(r.path)}</span><span class="small muted">${esc(i.assignees.join(', ')||'未分配')}</span><span class="badge ${i.kind==='map'?'purple':''}">${esc(i.kind)}</span><span class="small muted">更新 ${esc(stamp(i.updatedAt))}</span>`;
    const source=safeUrl(i.sourceUrl);$('originalLink').textContent=source?`${labelPlatform(r)} 原文 ↗`:'原文不可用（fixture / 未采集）';if(source)$('originalLink').href=source;else $('originalLink').removeAttribute('href');
    $('readerTrail').textContent=`${r.sourceKind==='fixture'?'受控 fixture':'采集快照'} · ${(rd.trail||[]).map(t=>`#${M.getIssue(t.key)?.iid||'?'}`).concat(`#${i.iid}`).join(' → ')} · 对象 ${i.key}`;
    document.querySelectorAll('[data-reader-tab]').forEach(b=>b.classList.toggle('active',b.dataset.readerTab===rd.tab));
    let content='';if(rd.tab==='body')content=`<article class="markdown">${markdown(i.bodyMd||'（此Issue正文为空）',i)}</article>`;
    if(rd.tab==='relations'){
      const parents=M.relationships(i.key).filter(rel=>rel.edge.kind==='parent'&&rel.direction==='in');
      content=`${parents.length>1?'<div class="notice"><strong>存在多个归属来源</strong><p>分别保留原生父子与正文Map归属；未将一方覆盖为唯一父级。</p></div>':''}${state.scenario==='partial'?'<div class="notice">关系不完整（评审模拟）；只展示已知证据。</div>':''}${relationCards(i.key)}`;
    }
    if(rd.tab==='comments')content=i.comments===null?'<div class="empty"><h3>讨论尚未采集</h3><p>这不是“没有讨论”。请通过上方原平台链接核对。</p></div>':`${!i.commentsComplete?'<div class="notice">讨论只采集了部分内容，剩余范围未知。</div>':''}${(i.comments||[]).map(c=>`<article class="comment-card"><div class="row between"><strong>${esc(c.author)}</strong><span class="small muted">${esc(stamp(c.createdAt))}</span></div><div class="markdown">${markdown(c.body,i)}</div></article>`).join('')||'<div class="empty">当前完整采集范围内没有讨论。</div>'}`;
    if(rd.tab==='handoff')content=`<div class="notice blue"><strong>交接目标：${esc(issueName(rs.targetKey))}</strong>${rs.targetKey!==rd.key?'<p>当前阅读对象与交接目标不同。连续追踪关系不会偷偷改变目标。</p><button id="retarget">改为当前阅读对象</button>':''}</div><label class="row"><input id="includeComments" type="checkbox" ${rs.includeComments?'checked':''}>将目标Issue的已采集讨论加入交接材料</label><pre id="handoffPreview" class="handoff-preview"></pre><button id="copyHandoff" class="primary">复制以上完整内容</button><p class="small muted" style="margin-top:9px">预览与复制使用同一份字符串；不自动发送。</p>`;
    $('readerBody').innerHTML=content;if(rd.tab==='handoff')$('handoffPreview').textContent=handoffText();
    const changed=pending().some(e=>e.key===rd.key);$('readerFeedback').textContent=changed?'此对象存在模拟新版本；当前正文保留进入阅读时的版本。查看变化后可载入。':`来源：${r.sourceKind==='fixture'?'fixture':'采集快照'} · ${i.comments===null?'讨论未采集':`${i.comments.length}条已采集讨论`}`;
    $('readerTarget').textContent=rs.targetKey===rd.key?'已是交接目标':'设为交接目标';$('readerTarget').disabled=rs.targetKey===rd.key;
    requestAnimationFrame(()=>$('readerBody').scrollTop=rd.top||0);save();
  }
  function readerBack(){rememberReader();const rs=current(),last=rs.reader.trail.pop();if(!last)return;rs.reader={...last,trail:rs.reader.trail};renderReader();syncUrl(true);}
  function closeDialog(id){const dialog=$(id);if(id==='readerDialog'){rememberReader();current().reader=null;syncUrl();}if(id==='filterDialog')filterDraft=null;dialog.close();if(restoreFocus?.isConnected)restoreFocus.focus();}
  function changesDialog(){const events=pending();$('changesBody').innerHTML=`<p class="muted small">仅评审模拟事件 · 当前窗口已看 v${current().lastSeen||0}，共享数据 v${revision()}。其他窗口检查不会消耗本窗口提醒。</p>`+events.map(e=>`<article class="relation-card"><button class="issue-title" data-change-open="${esc(e.key)}">${esc(issueName(e.key))}</button><p class="small muted">模拟修订 v${e.revision} · ${esc(stamp(e.at))}</p></article>`).join('');$('changesDialog').showModal();}
  function acceptChanges(){const rs=current();rememberReader();rs.lastSeen=revision();if(rs.reader)rs.reader.issueSnapshot=clone(M.getIssue(rs.reader.key));$('changesDialog').close();render();if($('readerDialog').open)renderReader();save();}
  function injectUpdate(){
    if(['denied','identity-changed'].includes(state.scenario))return toast('此场景已暂停访问，先恢复场景');shared=readStorage(localStorage,SHARED,{});
    const key=current().reader?.key||current().focusKey||filtered()[0]?.key;if(!key||M.getIssue(key)?.repoKey!==state.repoKey)return toast('请先选中当前项目的一个Issue');
    const entry=shared[state.repoKey]||{revision:0,events:[]};entry.revision++;entry.events.push({key,revision:entry.revision,at:new Date().toISOString(),note:'可在另一窗口回访核对独立变化基线。'});entry.events=entry.events.slice(-100);shared[state.repoKey]=entry;
    writeStorage(localStorage,SHARED,shared);applyReviewData();renderStatus();if($('readerDialog').open)$('readerFeedback').textContent='发现评审模拟新版本；阅读内容尚未替换。';toast(`已注入模拟修订 v${entry.revision}，没有写远端`);
  }
  function checkUpdates(){if(state.scenario==='rate')return toast('配额等待中，不绕过调度');if(state.scenario==='offline')return toast('模拟网络仍不可用；通过评审恢复后重新检测');shared=readStorage(localStorage,SHARED,{});applyReviewData();renderStatus();if(pending().length)changesDialog();else toast('本窗口已查看最新模拟修订；采集快照仍非实时数据');}
  function allConnections(){const map=new Map();for(const r of M.repos.filter(r=>r.member&&r.availability!=='denied')){const key=`${r.platform}|${r.host}|${r.sourceKind}`;if(!map.has(key))map.set(key,{key,repoKey:r.key,platform:r.platform,host:r.host,sourceKind:r.sourceKind,identity:r.sourceKind==='fixture'?'fixture账号':'采集账号'});}return [...map.values()];}
  function openConnections(operation='open'){connectionOperation=operation;connectionStage=['credential-none','credential-expired','identity-changed','port-conflict','upgrade'].includes(state.scenario)?state.scenario:'select';selectedConnection=allConnections().find(c=>c.platform===repo().platform&&c.host===repo().host)?.key||allConnections()[0]?.key;renderConnections();$('connectionDialog').showModal();}
  function renderConnections(){
    $('connectionTitle').textContent=connectionOperation==='first'?'首次连接':'打开另一连接';let body='',canContinue=connectionStage==='select';
    if(connectionStage==='select')body=`<p class="small muted">受控候选模拟；凭据与认证结果不会写入此页面。单候选可回车确认，多候选用方向键/序号选择。</p><div style="margin-top:12px">${allConnections().map((c,n)=>`<div class="connection-card ${selectedConnection===c.key?'selected':''}" role="button" tabindex="0" data-connection="${esc(c.key)}"><span class="badge">${n+1}</span><div class="grow"><strong>${esc(c.platform==='github'?'GitHub.com':'GitLab')} · ${esc(c.host)}</strong><p>${esc(c.identity)} · ${c.sourceKind==='fixture'?'受控fixture':'采集快照'} · 原生凭据来源格式 ${c.platform==='github'?'gh':'glab'}（模拟）</p></div><span class="badge green">可选</span></div>`).join('')}</div><p class="small muted">确认后打开独立连接上下文；实际产品将复用匹配健康后端或创建隔离后端。这里不启动任何服务。</p>`;
    if(connectionStage==='credential-none'||connectionStage==='credential-expired'){
      const gh=repo().platform==='github';body=`<div class="notice"><h3>${connectionStage==='credential-none'?'未发现受支持的已有凭据':'已有凭据已失效'}</h3><p>本期草稿复用已由 ${gh?'gh':'glab'} 写入Windows的受支持凭据，不在Graph输入token。</p></div><ol class="flow-steps"><li class="flow-step">在外部配置工具完成${gh?'GitHub':'GitLab'}认证：<code>${gh?'gh auth login --hostname github.com':`glab auth login --hostname ${esc(repo().host)} --api-protocol ${repo().host==='git.51vr.local'?'http':'https'}`}</code>。密钥只输入外部工具。</li><li class="flow-step">确认外部账号为预期身份并具备目标项目Issue读取权限。</li><li class="flow-step">回到Graph重新检测，再明确选择候选。</li></ol><div class="notice"><strong>若无法安装/使用原配置工具</strong><p>当前草稿没有覆盖零凭据初始化的替代供应途径。这是明确待裁决的产品边界；重新检测不会凭空创建认证。</p></div><button id="connectionRetry">重新检测（保留当前模拟结果）</button>`;
    }
    if(connectionStage==='identity-changed')body='<div class="notice error"><h3>已有连接身份不匹配</h3><p>外部账号改变不重绑定本后端。恢复原账号后重新检测，或明确创建另一连接；原项目内容暂停展示。</p></div><button id="chooseOtherConnection">选择另一连接</button>';
    if(connectionStage==='port-conflict')body='<div class="notice error"><h3>当前启动地址被其他进程占用</h3><p>不终止未知进程。产品应自动选择可用地址并保持该连接数据隔离。</p></div><button id="useAvailablePort">使用可用地址继续（模拟）</button>';
    if(connectionStage==='upgrade')body='<div class="notice"><h3>检测到已有数据与另一版本后端（模拟）</h3><p>先验证版本与身份；不覆盖旧快照，不用空项目掩盖迁移失败。</p></div><div class="flow-steps"><div class="flow-step">1. 保留连接配置与可恢复数据副本。</div><div class="flow-step">2. 验证格式兼容后加载；失败停在恢复，不写空文件覆盖。</div><div class="flow-step">3. 当前原型不操作真实发行包或磁盘迁移。</div></div><button id="simulateMigration">模拟兼容加载完成</button>';
    if(connectionStage==='cancelled')body='<div class="empty"><h3>本次连接流程已取消</h3><p>没有启动服务、写配置或删除凭据。重新打开连接入口可开始新流程。</p></div>';
    $('connectionBody').innerHTML=body;$('connectionContinue').disabled=!canContinue;$('connectionContinue').textContent=canContinue?'确认并打开':'暂不可继续';
  }
  function confirmConnection(){if(connectionStage!=='select')return;const c=allConnections().find(c=>c.key===selectedConnection);if(!c)return;state.scenario='ready';$('connectionDialog').close();switchRepo(c.repoKey);toast('已打开该连接的独立上下文（模拟，未启动后端）');openProjects();}
  function reviewScenario(value){state.scenario=value;if(['credential-none','credential-expired','identity-changed','port-conflict','upgrade'].includes(value))openConnections('first');render();save();}
  function recover(){state.scenario='ready';if($('connectionDialog').open){connectionStage='select';renderConnections();}render();toast('已恢复评审场景；未自动标记变化已查看');}
  async function copyText(text){try{await navigator.clipboard.writeText(text);toast('已复制');return true;}catch{toast('剪贴板不可用，请在预览中手动选择复制');return false;}}
  function deepLink(key=null){const u=new URL(location.href);if(key){u.searchParams.set('repo',M.getIssue(key)?.repoKey||state.repoKey);u.searchParams.set('issue',key);}return u.href;}
  function settings(){
    $('diagnostics').innerHTML=`<div class="status-item"><strong>当前连接</strong><p class="mono small">${esc(repo().platform)} | ${esc(repo().host)} | ${esc(repo().id)}</p></div><div class="status-item"><strong>数据与权限</strong><p class="small muted">${repo().sourceKind==='fixture'?'受控fixture':'真实采集快照'} · 未运行认证/后端 · 当前场景 ${esc(state.scenario)}</p></div><div class="status-item"><strong>版本</strong><p class="small muted">prototype v3 · 本窗口观察v${current().lastSeen||0} / 共享模拟v${revision()}</p></div>`;$('settingsDialog').showModal();
  }
  function bind(){
    $('readerBody').addEventListener('click',e=>{const link=e.target.closest('a[data-issue-link]');if(!link||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;e.preventDefault();openReader(link.dataset.issueLink,true);});
    document.addEventListener('click',e=>{const b=e.target.closest('button,[data-connection]');if(!b)return;
      if(b.dataset.close)return closeDialog(b.dataset.close);if(b.dataset.open)return openReader(b.dataset.open);if(b.dataset.follow)return openReader(b.dataset.follow,true);if(b.dataset.focus)return focusIssue(b.dataset.focus);if(b.dataset.project)return switchRepo(b.dataset.project);if(b.dataset.view)return setView(b.dataset.view);if(b.dataset.removeFilter)return removeFilter(b.dataset.removeFilter);
      if(b.dataset.collapse){const rs=current();rs.collapsed=rs.collapsed.includes(b.dataset.collapse)?rs.collapsed.filter(k=>k!==b.dataset.collapse):[...rs.collapsed,b.dataset.collapse];render();return;}
      if(b.dataset.connection){selectedConnection=b.dataset.connection;renderConnections();return;}
      if(b.dataset.readerTab){rememberReader();current().reader.tab=b.dataset.readerTab;current().reader.top=0;renderReader();return;}
      if(b.dataset.changeOpen){$('changesDialog').close();return openReader(b.dataset.changeOpen);}
      const actions={projectSwitch:openProjects,filtersButton:openFilters,filterReset:()=>{filterDraft={...defaults(),q:current().filters.q};renderFilterDraft();},filterApply:()=>{readDraft();current().filters=clone(filterDraft);current().viewport=null;closeDialog('filterDialog');render();syncUrl();},clearAllFilters:()=>{current().filters=defaults();current().viewport=null;render();syncUrl();},resetQuery:()=>{current().filters=defaults();current().viewport=null;render();syncUrl();},loadList:()=>{listLimit+=100;render();},loadTree:()=>{treeLimit+=150;render();},clearProjectSearch:()=>{$('projectQuery').value='';renderProjects();$('projectQuery').focus();},projectAddressOpen:addressOpen,readerBack,readerGraph:()=>{const key=current().reader.key;closeDialog('readerDialog');focusIssue(key);},readerTarget:()=>{current().targetKey=current().reader.key;renderReader();},retarget:()=>{current().targetKey=current().reader.key;renderReader();},copyHandoff:()=>copyText($('handoffPreview').textContent),readerCopyLink:()=>copyText(deepLink(current().reader.key)),graphFit:()=>graph?.fit(),graphReset:()=>graph?.reset(),graphIn:()=>graph?.zoomBy(1.2),graphOut:()=>graph?.zoomBy(1/1.2),clearFocus:()=>{current().focusKey=null;current().mode='scope';current().viewport=null;render();syncUrl();},syncButton:checkUpdates,showChanges:changesDialog,acceptChanges,reviewUpdate:injectUpdate,reviewRecover:recover,retryScenario:()=>toast('实际权限/网络未被此原型修改；评审控制面“恢复场景”模拟外部条件恢复'),quotaInfo:()=>toast('模拟等待中；正式产品按服务端Retry-After/预算调度'),settingsButton:settings,copyAppLink:()=>copyText(deepLink()),openConnection:()=>openConnections(),deniedConnection:()=>openConnections(),connectionContinue:confirmConnection,connectionCancel:()=>{connectionStage='cancelled';renderConnections();},connectionRetry:()=>toast('重新检测仍未发现可用凭据；没有伪造成功'),chooseOtherConnection:()=>{connectionStage='select';renderConnections();},useAvailablePort:()=>{connectionStage='select';renderConnections();toast('已模拟选择可用地址，未启动或终止任何进程');},simulateMigration:()=>{connectionStage='select';renderConnections();toast('兼容加载模拟完成，未修改真实文件');},newWindow:()=>{const u=new URL(deepLink());u.searchParams.set('freshWindow','1');window.open(u.href,'_blank','noopener');}};
      actions[b.id]?.();
    });
    $('issueQuery').addEventListener('input',()=>{current().filters.q=$('issueQuery').value;listLimit=100;treeLimit=150;current().viewport=null;render();syncUrl();$('issueQuery').focus();});
    $('sortSelect').addEventListener('change',()=>{current().filters.sort=$('sortSelect').value;render();syncUrl();});
    $('projectQuery').addEventListener('input',()=>{const epoch=++projectEpoch;clearTimeout(projectTimer);projectIndex=0;projectResults=[];$('projectOptions').replaceChildren();$('projectFeedback').textContent='正在查询当前连接完整数据…';projectTimer=setTimeout(()=>{if(epoch!==projectEpoch)return;renderProjects();},140);});
    $('projectQuery').addEventListener('keydown',e=>{if(['ArrowDown','ArrowUp','Enter'].includes(e.key)){e.preventDefault();clearTimeout(projectTimer);projectEpoch++;renderProjects();if(e.key==='Enter'){const selected=projectResults[projectIndex];if(selected)switchRepo(selected.key);return;}projectIndex=Math.max(0,Math.min(projectResults.length-1,projectIndex+(e.key==='ArrowDown'?1:-1)));renderProjects();$('projectOptions').querySelector('.selected')?.scrollIntoView({block:'nearest'});}});
    $('projectAddress').addEventListener('keydown',e=>{if(e.key==='Enter')addressOpen();});
    $('filterDialog').addEventListener('change',readDraft);
    $('scopeTools').addEventListener('change',e=>{const rs=current();if(e.target.id==='graphMode')rs.mode=e.target.value;if(e.target.id==='graphDepth')rs.depth=Number(e.target.value);if(e.target.id==='treeParentKind')rs.parentKind=e.target.value;if(e.target.dataset.relationKind)rs.relationKinds=[...$('scopeTools').querySelectorAll('[data-relation-kind]:checked')].map(i=>i.dataset.relationKind);rs.viewport=null;render();syncUrl();});
    $('readerBody').addEventListener('change',e=>{if(e.target.id==='includeComments'){current().includeComments=e.target.checked;$('handoffPreview').textContent=handoffText();save();}});
    $('readerBody').addEventListener('scroll',()=>{if(current().reader){current().reader.top=$('readerBody').scrollTop;scheduleSave();}});
    $('uiScale').addEventListener('change',()=>{state.scale=Number($('uiScale').value);render();});
    $('reviewDataset').addEventListener('change',()=>{state.scenario='ready';switchRepo($('reviewDataset').value);});$('reviewScenario').addEventListener('change',()=>reviewScenario($('reviewScenario').value));
    document.querySelectorAll('dialog').forEach(d=>{d.addEventListener('cancel',e=>{e.preventDefault();if(d.id==='connectionDialog'){connectionStage='cancelled';renderConnections();}else closeDialog(d.id);});});
    $('connectionDialog').addEventListener('keydown',e=>{if(connectionStage!=='select')return;const choices=allConnections(),idx=choices.findIndex(c=>c.key===selectedConnection);if(/^[1-9]$/.test(e.key)&&choices[Number(e.key)-1]){selectedConnection=choices[Number(e.key)-1].key;renderConnections();}if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();selectedConnection=choices[Math.max(0,Math.min(choices.length-1,idx+(e.key==='ArrowDown'?1:-1)))].key;renderConnections();}if(e.key==='Enter'){e.preventDefault();confirmConnection();}});
    window.addEventListener('storage',e=>{if(e.key!==SHARED)return;shared=readStorage(localStorage,SHARED,{});applyReviewData();renderStatus();});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){shared=readStorage(localStorage,SHARED,{});applyReviewData();renderStatus();}else{rememberReader();save();}});
    window.addEventListener('popstate',e=>{if(e.state?.graphV3){state=clone(e.state.graphV3);state.scenario ||= 'ready';}else readUrl();render();if(current().reader){renderReader();if(!$('readerDialog').open)$('readerDialog').showModal();}else if($('readerDialog').open)$('readerDialog').close();});
    window.addEventListener('beforeunload',()=>{rememberReader();save();});
    window.addEventListener('resize',resizeGraphHost);
  }
  markup();
  if(new URLSearchParams(location.search).has('freshWindow')){state={repoKey:defaultRepo.key,repos:{},scale:1,scenario:'ready'};}
  applyReviewData();readUrl();
  $('reviewDataset').innerHTML=M.repos.filter(r=>r.member&&r.availability==='ready').map(r=>`<option value="${esc(r.key)}">${esc(`${r.sourceKind==='fixture'?'Fixture':'快照'} · ${r.platform} · ${r.path}`)}</option>`).join('');
  bind();render();syncUrl();
  if(current().reader){renderReader();$('readerDialog').showModal();}
  setInterval(()=>{if(document.visibilityState!=='visible'||!['ready','partial'].includes(state.scenario))return;shared=readStorage(localStorage,SHARED,{});applyReviewData();renderStatus();},30000);
  window.V3App={getState:()=>clone(state),getShared:()=>clone(shared),switchRepo,openReader,focusIssue,render,injectUpdate,filtered,handoffText};
})();
