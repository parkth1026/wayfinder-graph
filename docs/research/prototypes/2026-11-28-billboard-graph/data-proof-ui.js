let activeEvidence=null,proofVersion=0,renderedProofData=null;
function fixtureName(c){
 const p=c.dataset.platform==='github'?'GitHub':'GitLab',id=c.id.replace(/^(github|gitlab)-/,''),state=s=>s==='open'?'未关闭':'已关闭';
 const names={'empty':'空仓库','singleton':'单个独立事项','deep-tree':'深层命中与祖先路径','forest':'多个根事项','diamond':'多前置与多后续','dependency-cycle':'循环依赖','two-hop':'展开更远关系','filtered-journey':'筛选 → 完整关系 → 返回','display-literals':'长文本与特殊字符','wide-120':'120 项宽层级','dense-dag':'密集依赖关系','mixed-edge-kinds':'同一对事项同时有依赖和关联','filter-matrix':`筛选组合（${p==='GitHub'?900:180} 组）`};
 if(names[id])return `${names[id]} · ${p}`;
 const parent=id.match(/^parent-(open|closed)-(open|closed)$/);if(parent)return `父项${state(parent[1])} / 子项${state(parent[2])} · ${p}`;
 const relation=id.match(/^(blocks|relates)-(open|closed)-(open|closed)-(internal|incoming|outgoing)$/);
 if(relation)return `${relation[1]==='blocks'?'依赖':'关联'}：${state(relation[2])}${relation[1]==='blocks'?' → ':' ↔ '}${state(relation[3])} · ${{internal:'范围内',incoming:'范围外进入',outgoing:'连到范围外'}[relation[4]]} · ${p}`;
 const unknown=id.match(/^unknown-(blocks|relates)-(incoming|outgoing)-(open|closed)$/);
 if(unknown)return `不可读${unknown[1]==='blocks'?'依赖':'关联'} · ${unknown[2]==='incoming'?'前端':'后端'}未知 / 已知事项${state(unknown[3])} · ${p}`;
 return `回归场景 · ${p}`;
}
function currentFixture(){return fixtureCatalog.cases.find(c=>c.id===currentData.fixtureId);}
function renderDataProof(){
 const c=currentFixture(),isFixture=currentData.provenance?.kind==='synthetic';
 document.querySelector('.p-repo').textContent=isFixture?(c?fixtureName(c):'导入的人工样例'):currentData.repo;
 $('p-example-label').hidden=!isFixture;$('p-mode').disabled=isFixture;
 $('p-source').textContent=isFixture?'人工构造 · 用于固定回归':`${currentData.mode==='online'?'本次在线读取':'固定快照'} · ${new Date(currentData.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false})}（香港时间）`;
 if(renderedProofData===currentData)return;renderedProofData=currentData;
 const sourceUrl=currentData.platform==='github'?'https://github.com/parkth1026/parking-agents/issues':'http://git.51vr.local/neon/TWE/aes-agent/-/issues';
 $('p-data-proof').innerHTML=`<div class="p-proof-head"><div><strong>${isFixture?'Fixture 样例 · 人工构造':currentData.mode==='online'?'真实数据 · 本次在线读取':'真实数据 · 固定归档'}</strong><p>${isFixture?'与真实仓库分开。校验输入是否保持原样，以及当前规则的实际输出是否符合预期。':'从原始 API 响应核对展示数据；固定归档用于复现，在线数据用于核对当前平台。'}</p></div><button id="p-verify-data">校验当前数据</button></div><p id="p-proof-result" role="status" aria-live="polite">待校验</p><details><summary>查看来源与校验依据</summary><div id="p-proof-detail"></div><p>${isFixture?'编号与内容为人工构造，不是平台记录。':'完整性校验不等于平台签名或实时一致性；逐请求采集也不是事务快照。'}</p>${isFixture?'':`<a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">打开原始仓库 Issues ↗</a>`}</details>`;
 $('p-proof-detail').textContent=isFixture?`${c?fixtureName(c):'未登记场景'}\n调试编号：${currentData.fixtureId??'未登记'}\n${currentData.coverage}`:`仓库：${currentData.repo}\n采集窗口：${activeEvidence?.manifest.startedAt??'未附'} ～ ${currentData.capturedAt}\n${currentData.issues.length} 个事项，${currentData.edges.length} 条依赖或关联\n${currentData.coverage}\n${currentData.warnings.length} 条范围警告：${currentData.warnings.join('；')||'无'}`;
 $('p-verify-data').onclick=verifyCurrentData;
}
async function verifyCurrentData(){
 const version=++proofVersion,data=currentData,result=$('p-proof-result'),button=$('p-verify-data');button.disabled=true;result.textContent='校验中…';
 try{
  const c=currentFixture();let text;
  if(data.provenance?.kind==='synthetic'){
   validateDataset(data);
   if(!c)text='仅结构校验通过；此样例未登记固定预期，无法验证回归结果。';
   else{
    if(artifactJSON(data)!==artifactJSON(c.dataset))throw Error('样例输入与登记版本不一致');
    let checked=0;const same=(actual,expected,label)=>{if(JSON.stringify([...actual].sort((a,b)=>a-b))!==JSON.stringify([...expected].sort((a,b)=>a-b)))throw Error(label+'不符合预期');checked++;};
    if(c.focus!=null)for(const extra of [false,true]){const actual=scopeFor({...initialDemo(),focus:c.focus,extra}),expected=extra?(c.expanded??c.expected):c.expected;for(const key of ['members','known','unknown','further'])same(actual[key],expected[key],key);}
    if(c.filter){const actual=projection({...initialDemo(),...c.filter});for(const key of ['hits','retained'])same(actual[key],c.projection[key],key);}
    const vectors=c.id.endsWith('filter-matrix')?fixtureVectors[data.platform]:[];
    for(const vector of vectors){const actual=projection({...initialDemo(),...vector.input});same(actual.hits,vector.expected.hits,'筛选命中');same(actual.retained,vector.expected.retained,'祖先路径');}
    text=`校验通过：样例输入与登记版本一致；${checked} 项范围/筛选预期通过${vectors.length?`（${vectors.length} 组筛选）`:''}。`;
    if(!c.dataset.issues.length)text='校验通过：登记的空数据样例，结构与输入一致。';
   }
  }else{const report=await verifyDataEvidence(data,activeEvidence);text=report.status==='PASS'?`校验通过：${report.checks.join('；')}。`:`来源未验证：${report.checks.join('；')}`;}
  if(version!==proofVersion||data!==currentData)return;
  result.textContent=text;result.dataset.result=text.startsWith('校验通过')?'pass':'unverified';
  const hashes=activeEvidence?.manifest.files;if(hashes&&!$('p-proof-detail').textContent.includes('raw.json SHA-256'))$('p-proof-detail').textContent+=`\nraw.json SHA-256：${hashes['raw.json']}\ndataset.json SHA-256：${hashes['dataset.json']}`;
 }catch(error){if(version!==proofVersion||data!==currentData)return;result.textContent='校验失败：'+error.message;result.dataset.result='fail';}
 finally{if(version===proofVersion&&data===currentData)button.disabled=false;}
}
