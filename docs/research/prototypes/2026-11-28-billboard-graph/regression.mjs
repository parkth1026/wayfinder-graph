// Run serve.mjs first. --online additionally reads both actual upstreams.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {chromiumLaunchOptions} from '../../../../acceptance/lib/browser.mjs';
import {here,normalize} from './real-data.mjs';
import {loadIssueFixture,loadIssueFixtureEvidence} from '../../../../fixtures/index.mjs';
import {dataPaths} from '../../../../fixtures/issues/paths.mjs';
const archive=resolve(dataPaths.results,'billboard-graph/regression');mkdirSync(archive,{recursive:true});
const results=[];
async function checkNestedAtlasReturn(page){
 const sky=page.locator('.star-sky'),star=sky.locator('[data-atlas-node="125"]'),reader=page.locator('#p-reader');
 const url=page.url();
 const pose=()=>star.evaluate(el=>{
  const center=new DOMPoint().matrixTransform(el.getScreenCTM());
  return {transform:el.closest('.star-world').getAttribute('transform'),x:center.x,y:center.y,pageY:scrollY};
 });
 await page.locator('[data-camera=in]').click({clickCount:2});
 const rect=await sky.boundingBox(),zoomed=await pose();
 const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+100,y-65,{steps:12});await page.mouse.up();
 await star.hover();
 const before=await pose();assert.notEqual(before.transform,zoomed.transform);
 await star.click();
 const meta=reader.locator('.p-reader-meta'),expand=meta.locator('[data-blocker-more]');
 await expand.click();
 const last=meta.locator('[data-blocker="128"]');await last.click();
 const next=meta.locator('[data-direction=after] [data-dependency-target="120"]');await next.click();
 const heading=reader.locator('h1');
 assert((await heading.innerText()).endsWith('#120'));
 await reader.locator('form[method=dialog] button').click();
 assert((await heading.innerText()).endsWith('#128'));assert(await next.evaluate(el=>el===document.activeElement));
 await page.keyboard.press('Escape');
 assert((await heading.innerText()).endsWith('#125'));assert(await last.evaluate(el=>el===document.activeElement));
 assert.equal(await expand.getAttribute('aria-expanded'),'true');
 // Leave the pointer above a different star while dismissing the drawer.
 const other=await star.evaluate(origin=>{
  for(const el of origin.ownerSVGElement.querySelectorAll('[data-atlas-node]')){
   const {x,y}=new DOMPoint().matrixTransform(el.getScreenCTM());
   if(el!==origin&&x>100&&x<innerWidth-40&&y>180&&y<innerHeight-80)return {x,y};
  }
 });
 assert(other);await page.mouse.move(other.x,other.y);await page.keyboard.press('Escape');await reader.waitFor({state:'hidden'});
 assert.deepEqual(await pose(),before);assert.equal(page.url(),url);
 assert(await star.evaluate(el=>el===document.activeElement));assert.equal(await star.getAttribute('aria-current'),'true');
 assert((await sky.locator('text.active').textContent()).startsWith('#125 '));
 assert((await page.locator('.star-note').textContent()).startsWith('#125 '));
 await page.locator('[data-camera=fit]').click();
 results.push({check:'drag and zoom, #125 → #128 → #120, nested close restores selected graph star and camera',platform:'gitlab',result:'PASS'});
}
async function checkProjectGraph(page,platform,data){
 await page.setViewportSize({width:760,height:850});
 await page.locator('[data-project-view="atlas"]').click();
 const sky=page.locator('.star-sky'),url=page.url();
 const ids=async()=>sky.locator('[data-atlas-node]').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.atlasNode)).sort((a,b)=>a-b));
 const sorted=issues=>issues.map(i=>i.id).sort((a,b)=>a-b);
 const open=data.issues.filter(i=>i.status!=='closed');
 assert.deepEqual(await ids(),sorted(open));
 const mapIds=await sky.locator('.star-node.map').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.atlasNode)).sort((a,b)=>a-b));
 assert.deepEqual(mapIds,sorted(open.filter(i=>i.tags.includes('wayfinder:map'))));
 for(const status of ['closed','open']){
  await page.locator('#p-status').selectOption(status);
  const subset=data.issues.filter(i=>i.status===status);
  assert.deepEqual(await ids(),sorted(subset));
  const allowed=new Set(subset.map(i=>i.id));
  const paths=await sky.locator('.star-edge:not(.parent)').evaluateAll(edges=>edges.map(p=>[p.dataset.from,p.dataset.to,p.classList.contains('blocks')?'blocks':'relates'].join('/')).sort());
  assert.deepEqual(paths,data.edges.filter(e=>allowed.has(e.from)&&allowed.has(e.to)).map(e=>[e.from,e.to,e.kind].join('/')).sort());
 }
 assert(await sky.locator('.star-number').count()>0);
 const graphTag='wayfinder:task';
 const preset=page.getByRole('button',{name:graphTag,exact:true});
 await page.locator('[data-project-view=billboard]').click();
 await preset.click();
 await page.locator('[data-project-view=atlas]').click();
 const taskIds=sorted(open.filter(i=>i.tags.includes(graphTag)));
 assert.deepEqual(await ids(),taskIds);
 assert.equal(await preset.getAttribute('aria-pressed'),'true');
 await sky.locator('[data-atlas-node]').first().focus();
 assert((await page.locator('.star-note').innerText()).includes(graphTag));
 const mapPreset=page.locator('[data-preset="wayfinder:map"]');
 await mapPreset.click();
 const union=[...new Set([...taskIds,...mapIds])].sort((a,b)=>a-b);
 assert.deepEqual(await ids(),union);
 await page.locator('[data-project-view=billboard]').click();
 // Q4: tag filter auto-expands matched ancestor paths without manual reveal.
 assert.deepEqual(await page.locator('.p-item:not(.p-path)').evaluateAll(rows=>rows.map(r=>Number(r.dataset.row)).sort((a,b)=>a-b)),union);
 await page.locator('.p-label-filter summary').click();
 const match=page.locator('#p-tagmatch');
 assert.equal(await match.inputValue(),'any');
 await match.selectOption('all');
 await page.locator('[data-project-view=atlas]').click();
 assert.deepEqual(await ids(),taskIds.filter(id=>mapIds.includes(id)));
 await page.locator('#p-clear').click();
 assert.equal(await match.inputValue(),'any');
 await page.locator('#p-status').selectOption('open');
 await preset.click();
 results.push({check:'default tag union across Graph and Billboard, explicit intersection, clear restores union',platform,count:union.length,result:'PASS'});
 await page.locator('#p-query').fill('#'+taskIds[0]);
 const filtered=await ids();
 assert(filtered.includes(taskIds[0]));
 await page.locator('[data-project-view=billboard]').click();
 assert.equal(await page.locator('#p-query').inputValue(),'#'+taskIds[0]);
 // Q4: search + tag filter auto-expands matched paths automatically.
 const hits=await page.locator('.p-item:not(.p-path)').evaluateAll(rows=>rows.map(r=>Number(r.dataset.row)).sort((a,b)=>a-b));
 assert.deepEqual(hits,filtered);
 await page.locator('#p-status').selectOption('closed');
 await page.locator('.p-label-filter summary').click();
 await match.selectOption('all');
 await page.locator('.p-label-filter summary').click();
 await page.locator('#p-query').fill('');
 assert.equal(await page.locator('#p-status').inputValue(),'open');
 assert.equal(await match.inputValue(),'any');
 assert.equal(await preset.getAttribute('aria-pressed'),'true');
 const visiblePresets=await page.locator('[data-preset]:visible').evaluateAll(chips=>chips.map(chip=>chip.dataset.preset));
 const builtInTags=['map','task','grilling','research','prototype'].map(kind=>'wayfinder:'+kind);
 assert.deepEqual(visiblePresets,[...new Set([...builtInTags,...data.issues.flatMap(i=>i.tags).filter(t=>t.startsWith('wayfinder:')).sort()])]);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('[data-project-view=atlas]').click();
 assert.equal(page.url(),url);
 await page.locator('#p-clear').click();
 assert.deepEqual(await ids(),sorted(open));
 results.push({check:'shared search, preset tags, status and identical matching IDs in both views at 760px',platform,result:'PASS'});
 if(platform==='gitlab')await checkNestedAtlasReturn(page);
 await page.locator('[data-camera="in"]').click();
 const pose=await sky.locator('.star-world').getAttribute('transform');
 const node=sky.locator('[data-atlas-node]').first();await node.focus();await page.keyboard.press('Enter');
 await page.locator('#p-back-to-graph').click();
 assert.equal(page.url(),url);assert.equal(await sky.locator('.star-world').getAttribute('transform'),pose);
 assert(await node.evaluate(n=>document.activeElement===n));
 await page.locator('[data-camera="fit"]').click();
 await page.screenshot({path:resolve(archive,platform+'-star-map.png')});
 await page.locator('[data-project-view="billboard"]').click();
 await page.locator('#p-status').selectOption('all');
 const mapId=platform==='github'?100:66;
 await page.locator('#p-query').fill('#'+mapId);await page.locator('[data-read="'+mapId+'"]').click();
 const reader=page.locator('#p-reader'),nav=reader.locator('.issue-map-nav');
 const childIds=parent=>data.issues.filter(i=>i.parent===parent).flatMap(i=>[i.id,...childIds(i.id)]);
 const childList=nav.locator('[data-nav-panel=children]'),expected=childIds(mapId);
 const shownIds=locator=>locator.locator('[data-nav-issue]:visible').evaluateAll(bs=>bs.map(b=>Number(b.dataset.navIssue)));
 const issue=id=>data.issues.find(i=>i.id===id);
 async function selectState(state,matches){
  const b=nav.locator(`[data-jump-state="${state}"]`);
  assert.equal(await b.locator('small').textContent(),String(matches.length));
  if(matches.length){await b.click();assert.equal(await b.getAttribute('aria-pressed'),'true');}
  else assert(await b.isDisabled());
 }
 for(const state of ['open','closed']){
  const matches=expected.filter(id=>issue(id).status===state);
  await selectState(state,matches);
  if(matches.length)assert.deepEqual(await shownIds(childList),matches);
 }
 const category=platform==='github'?'ready-for-agent':'wayfinder:grilling',state=platform==='github'?'open':'closed';
 const select=nav.locator('[data-nav-tag]'),group=childList.locator(`[data-nav-state="${state}"]`);
 await select.selectOption(':'+category);
 const categoryIds=expected.filter(id=>issue(id).tags.includes(category)&&issue(id).status===state);
 await selectState(state,categoryIds);
 assert.deepEqual(await shownIds(childList),categoryIds);assert(categoryIds.length>=2);
 assert(!await nav.locator('[data-jump-state=unknown]').isVisible());
 const row=group.locator('[data-nav-issue]:visible').first();
 assert.deepEqual(await row.locator('..').locator('.issue-tag').allTextContents(),issue(categoryIds[0]).tags);
 // Every relation row derives its active blocker signal from open incoming edges, independently of labels.
 for(const id of expected){
  const predecessors=data.edges.filter(e=>e.kind==='blocks'&&e.to===id&&issue(e.from)?.status==='open').map(e=>'#'+e.from);
  const badge=childList.locator(`[data-nav-row="${id}"] .blocked-badge`);
  if(issue(id).status==='open'&&predecessors.length){
   assert.match(await badge.textContent(),/blocked by #\d+/);
   assert.equal(await badge.getAttribute('title'),'blocked by '+predecessors.join(', '));
  }else assert.equal(await badge.count(),0);
 }
 if(platform==='github'){
  const link=childList.locator('[data-nav-row="141"] [data-blocker="126"]');
  await childList.evaluate(el=>el.scrollTop=30);
  await reader.evaluate(el=>el.scrollTop=35);
  const position=()=>link.evaluate(el=>({
   list:el.closest('[data-nav-panel]').scrollTop,reader:el.closest('dialog').scrollTop,
   y:el.getBoundingClientRect().top,page:scrollY
  }));
  const origin=await position();
  assert(origin.list>0&&origin.reader>0);
  assert.equal(await link.evaluate(el=>el.closest('button')),null);
  for(const close of ['button','Escape']){
   if(close==='button')await link.click();
   else {await link.focus();await page.keyboard.press('Enter');}
   assert((await reader.locator('h1').innerText()).endsWith('#126'));
   assert.equal(await reader.locator('.p-body-source pre').textContent(),issue(126).body);
   assert.equal(page.url(),url);
   if(close==='button'){
    await page.screenshot({path:resolve(archive,'github-blocker-126-preview-760.png')});
    await reader.locator('#p-close-reader').click();
   }else await page.keyboard.press('Escape');
   assert((await reader.locator('h1').innerText()).endsWith('#100'));
   assert.equal(await select.inputValue(),':'+category);
   assert.equal(await nav.locator('[data-jump-state=open]').getAttribute('aria-pressed'),'true');
   assert.deepEqual(await position(),origin);
   assert(await link.evaluate(el=>el===document.activeElement));
   assert.equal(page.url(),url);
  }
  await page.screenshot({path:resolve(archive,'github-blocker-141-return-760.png')});
  // Begin at #141's own preview. Return through both directions, then back to its filtered Map row.
  const row141=childList.locator('[data-nav-issue="141"]');
  await row141.click();
  const meta=reader.locator('.p-reader-meta');
  const upstream=meta.locator('[data-direction=before] [data-dependency-target="126"]');
  const readerPosition=el=>({offset:el.closest('dialog').scrollTop,y:el.getBoundingClientRect().top,page:scrollY});
  await reader.evaluate(el=>el.scrollTop=16);
  const at141=await upstream.evaluate(readerPosition);
  await upstream.click();
  const downstream=meta.locator('[data-direction=after] [data-dependency-target="134"]');
  assert.deepEqual(await meta.locator('.blocks-badge a').allTextContents(),['#114','#134','#141']);
  await page.screenshot({path:resolve(archive,'github-126-blocks-760.png')});
  assert.equal(await nav.locator('[data-nav-kind=after]').getAttribute('aria-pressed'),'true');
  assert.equal(await nav.locator('[data-jump-state=closed] small').textContent(),'1');
  await nav.locator('[data-jump-state=closed]').click();
  assert.deepEqual(await shownIds(nav.locator('[data-nav-panel=after]')),[140]);
  await nav.locator('[data-jump-state=open]').click();
  await select.selectOption(':ready-for-agent');
  await reader.evaluate(el=>el.scrollTop=32);
  const at126=await downstream.evaluate(readerPosition);
  assert(at126.y>55&&at126.y<850);
  await downstream.click();
  assert((await reader.locator('h1').innerText()).endsWith('#134'));
  assert.equal(await reader.locator('.p-body-source pre').textContent(),issue(134).body);
  assert.equal(await nav.locator('[data-nav-kind=before]').getAttribute('aria-pressed'),'true');
  await reader.locator('#p-close-reader').click();
  assert((await reader.locator('h1').innerText()).endsWith('#126'));
  assert(await downstream.evaluate(el=>el===document.activeElement));
  assert.deepEqual(await downstream.evaluate(readerPosition),at126);
  assert.equal(await select.inputValue(),':ready-for-agent');
  assert.equal(await nav.locator('[data-nav-kind=after]').getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Escape');
  assert((await reader.locator('h1').innerText()).endsWith('#141'));
  assert(await upstream.evaluate(el=>el===document.activeElement));
  assert.deepEqual(await upstream.evaluate(readerPosition),at141);
  await reader.locator('#p-close-reader').click();
  assert((await reader.locator('h1').innerText()).endsWith('#100'));
  assert(await row141.evaluate(el=>el===document.activeElement));
  assert.deepEqual(await position(),origin);
  assert.equal(page.url(),url);
  const labels=childList.locator('[data-nav-row="142"] .issue-tag');
  const colors=await labels.evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).backgroundColor));
  assert.equal(new Set(colors).size,2);
  const listLabels=page.locator('.p-label-options [data-tag="ready-for-agent"] .issue-tag');
  assert.equal(await listLabels.evaluate(n=>getComputedStyle(n).backgroundColor),colors[0]);
 }
 await page.screenshot({path:resolve(archive,platform+'-tag-navigation-760.png')});
 await page.setViewportSize({width:375,height:850});
 assert(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.setViewportSize({width:760,height:850});
 await row.click();await reader.locator('[data-step="1"]').click();
 assert((await reader.locator('h1').innerText()).includes('#'+categoryIds[1]));
 assert.equal(page.url(),url);
 await reader.locator('[data-step="-1"]').click();
 await reader.locator('#p-reader-back').click();
 assert.equal(await select.inputValue(),':'+category);assert(await row.evaluate(el=>el===document.activeElement));
 const disclosure=nav.locator('.nav-disclose');
 const expandedY=await reader.locator('.p-body-card').evaluate(el=>el.getBoundingClientRect().top);
 await disclosure.click();
 assert.equal(await disclosure.getAttribute('aria-expanded'),'false');
 assert(await reader.locator('.p-body-card').evaluate(el=>el.getBoundingClientRect().top)<expandedY-80);
 await reader.locator('.p-full-link').click();
 const standalone=page.locator('#p-issue-page .issue-map-nav');
 assert.equal(await standalone.locator('.nav-disclose').getAttribute('aria-expanded'),'false');
 assert.equal(await standalone.locator('[data-nav-tag]').inputValue(),':'+category);
 await page.goBack();await reader.waitFor();
 assert.equal(await disclosure.getAttribute('aria-expanded'),'false');
 await disclosure.click();assert.equal(await select.inputValue(),':'+category);
 await select.selectOption('');
 const last=childList.locator('[data-nav-issue]:visible').last(),lastId=Number(await last.getAttribute('data-nav-issue'));
 await last.scrollIntoViewIfNeeded();const offset=await childList.evaluate(el=>el.scrollTop);
 await last.click();assert((await reader.locator('h1').innerText()).includes('#'+lastId));
 await reader.locator('#p-reader-back').click();assert.equal(await childList.evaluate(el=>el.scrollTop),offset);
 assert(await last.evaluate(el=>el===document.activeElement));
 await reader.locator('.p-full-link').click();
 const pageNav=page.locator('#p-issue-page .issue-map-nav'),fullURL=page.url();
 assert.equal(await pageNav.locator('[data-nav-tag]').inputValue(),'');
 await pageNav.locator('[data-nav-tag]').selectOption(':'+category);
 await pageNav.locator(`[data-jump-state="${state}"]`).click();
 await pageNav.locator('[data-nav-panel=children] button:visible').first().click();assert.equal(page.url(),fullURL);
 assert.equal(await reader.locator('h1').evaluate(el=>getComputedStyle(el).color),'rgb(31, 35, 40)');
 await reader.getByRole('button',{name:'返回上一个事项 #'+mapId,exact:true}).click();
 await page.waitForSelector('#p-reader',{state:'hidden'});
 assert(await pageNav.isVisible());assert.equal(page.url(),fullURL);
 await page.locator('#p-issue-page [data-list-link]').click();
 const focus=platform==='github'?27:125;
 await page.locator('#p-query').fill('#'+focus);
 await page.locator(`[data-read="${focus}"]`).click();
 for(const [kind,from,to] of [['before','to','from'],['after','from','to']]){
  const peers=data.edges.filter(e=>e.kind==='blocks'&&e[from]===focus).map(e=>issue(e[to]));
  if(!peers.length){assert.equal(await nav.locator(`[data-nav-kind="${kind}"]`).count(),0);continue;}
  const kindButton=nav.locator(`[data-nav-kind="${kind}"]`);
  if(await kindButton.isVisible())await kindButton.click();
  assert.equal(await select.locator('option').first().textContent(),'全部标签 · '+peers.length);
  const label=peers.find(i=>i.tags.length)?.tags[0];
  if(label)await select.selectOption(':'+label);
  const panel=nav.locator(`[data-nav-panel="${kind}"]`);
  for(const state of ['open','closed']){
   const matches=peers.filter(i=>i.status===state&&(!label||i.tags.includes(label))).map(i=>i.id);
   await selectState(state,matches);
   assert.deepEqual(await shownIds(panel.locator(`[data-nav-state="${state}"]`)),matches);
  }
  await select.selectOption('');
 }
 await reader.locator('#p-close-reader').click();
 await page.locator('#p-clear').click();
 await page.setViewportSize({width:1440,height:1100});
 results.push({check:'Star map tag and status partitions, Map children, same-tag sibling navigation, preview and return',platform,open:open.length,mapId,descendants:expected.length});
}
async function checkDenseIssueNav(page,platform){
 const github=platform==='github';
 const id=github?27:125,kind=github?'after':'before',field=github?'from':'to',peer=github?'to':'from';
 const data=loadIssueFixture(github?'recorded-github-parking-agents-20261129':'recorded-gitlab-aes-agent-20261129');
 await page.setViewportSize({width:760,height:850});
 await page.locator('#p-status').selectOption('all');
 await page.locator('#p-query').fill('#'+id);
 await page.locator(`[data-read="${id}"]`).click();
 const reader=page.locator('#p-reader'),nav=reader.locator('.issue-map-nav');
 const kindBtn=nav.locator(`[data-nav-kind="${kind}"]`);
 if(await kindBtn.isVisible())await kindBtn.click();
 const expected=data.edges.filter(e=>e.kind==='blocks'&&e[field]===id).map(e=>e[peer]).sort((a,b)=>a-b);
 const actual=await nav.locator(`[data-nav-panel="${kind}"] [data-nav-issue]`).evaluateAll(els=>els.map(el=>Number(el.dataset.navIssue)).sort((a,b)=>a-b));
 assert.deepEqual(actual,expected);
 const firstBtn=nav.locator(`[data-nav-panel="${kind}"] [data-nav-issue]:visible`).first();
 const other=Number(await firstBtn.getAttribute('data-nav-issue'));
 await firstBtn.click();
 await reader.locator('.p-body-source summary').click();
 assert.equal(await reader.locator('.p-body-source pre').textContent(),data.issues.find(i=>i.id===other).body);
 await reader.locator('#p-reader-back').click();
 assert((await reader.locator('h1').innerText()).endsWith('#'+id));
 for(const width of [375,640,760]){
  await page.setViewportSize({width,height:850});
  assert(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 }
 await reader.locator('#p-close-reader').click();
 await page.locator('#p-clear').click();
 results.push({check:'dense directed relations via Issue navigation, original Markdown, responsive widths and exact return',platform,id,result:'PASS'});
}
for(const platform of ['github','gitlab']){
 const id=platform==='github'?'recorded-github-parking-agents-20261129':'recorded-gitlab-aes-agent-20261129';
 const saved=loadIssueFixture(id),{raw,manifest}=loadIssueFixtureEvidence(id);
 for(const [name,hash] of Object.entries(manifest.files)){const value=name==='raw.json'?raw:saved;assert.equal(createHash('sha256').update(JSON.stringify(value,null,2)+'\n').digest('hex'),hash);}
 assert.deepEqual(normalize(raw),saved);assert(saved.issues.some(i=>i.status==='open'));assert(saved.issues.some(i=>i.status==='closed'));
 if(platform==='github')assert.equal(saved.issues.find(i=>i.id===119).parent,100);
 else{assert.equal(saved.issues.find(i=>i.id===180).parent,179);assert(saved.edges.some(e=>e.kind==='blocks'));assert(saved.edges.some(e=>e.kind==='relates'));}
 results.push({check:'hash + raw replay + known relations',platform,issues:saved.issues.length,edges:saved.edges.length});
}
const browser=await (async()=>{try{return await chromium.launch({headless:true});}catch{for(const channel of ['chrome','msedge']){try{return await chromium.launch({headless:true,channel,...chromiumLaunchOptions});}catch{}}throw new Error('No browser executable found');}})();
try{
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:4318/');
 for(const platform of ['github','gitlab']){
  await page.selectOption('#p-platform',platform);
  await page.waitForFunction(repo=>document.querySelector('.p-repo').textContent===repo,platform==='github'?'parkth1026/parking-agents':'neon/TWE/aes-agent');
  await checkProjectGraph(page,platform,loadIssueFixture(platform==='github'?'recorded-github-parking-agents-20261129':'recorded-gitlab-aes-agent-20261129'));
  const q=platform==='github'?'lease':'Team',id=platform==='github'?100:179;
 await page.locator('#p-query').fill(q);
  const preview=page.locator(`.p-title[data-read="${id}"]`),listURL=page.url();
  assert.equal(await preview.getAttribute('data-slot'),'button');
  assert.equal(await page.locator('#p-query').getAttribute('data-slot'),'input');
  assert.equal(await page.locator('#p-status').getAttribute('data-slot'),'native-select');
  await preview.focus();await page.keyboard.press('Enter');
  await page.waitForSelector('#p-reader[open]');
  assert(await page.locator('#p-reader [data-slot="card"] .p-reader-copy').isVisible());
  assert.equal(page.url(),listURL);
  const fullURL=new URL(await page.locator('.p-full-link').getAttribute('href'),page.url()).href;
  await page.evaluate(()=>window.sameDocument=true);
  await page.locator('.p-full-link').click();
  await page.waitForSelector('#p-issue-page:not([hidden]) .p-body-card');
  assert.equal(page.url(),fullURL);
  assert(await page.evaluate(()=>window.sameDocument));
  assert.equal(await page.locator('#p-reader').isVisible(),false);
  assert.equal(await page.locator('#p-issue-page [data-list-link]').getAttribute('data-slot'),'button');
  await page.reload();await page.waitForSelector('#p-issue-page:not([hidden]) .p-body-card');
  const original=await page.locator('#p-reader-title').innerText();assert(original.endsWith('#'+id));
  for(const width of [1280,760,375]){
   await page.setViewportSize({width,height:900});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'full issue overflow '+width);
   if(width<=900){
    assert(!await page.locator('#p-issue-page aside').isVisible());
    await page.locator('#p-meta-toggle').click();
   }
   const body=await page.locator('#p-issue-page .p-body-card').boundingBox(),aside=await page.locator('#p-issue-page aside').boundingBox();
   assert(width>900?aside.x>=body.x+body.width:aside.y+aside.height<=body.y+1,'issue metadata reflow '+width);
   if(width<=900)await page.locator('#p-meta-toggle').click();
   await page.evaluate(()=>document.fonts.ready);
   if(width!==375)await page.screenshot({path:resolve(archive,platform+'-full-issue-'+width+'.png')});
  }
  await page.goBack();await page.waitForSelector('#p-reader[open]');
  assert.equal(await page.locator('#p-query').inputValue(),q);
  await page.goBack();await page.waitForSelector('#p-board');
  assert(!await page.locator('#p-reader').isVisible());
  const direct=await browser.newPage();
  try{
   await direct.goto(fullURL);await direct.waitForSelector('#p-issue-page:not([hidden]) .p-reader-copy');
   assert.equal(await direct.locator('#p-reader-title').innerText(),original);
   assert.equal(await direct.locator('#p-reader').isVisible(),false);
   await direct.getByRole('link',{name:'返回 Issue 列表'}).click();
   await direct.waitForSelector('#p-board');
   assert.equal(await direct.locator('#p-platform').inputValue(),platform);
  }finally{await direct.close();}
  results.push({check:'title opens preview at list URL; full page in place; reload, Back and direct entry; responsive metadata',platform,result:'PASS'});
  for(const width of [1440,999,820,760,640,480,375]){
   await page.setViewportSize({width,height:900});
   const title=page.locator(`[data-read="${id}"]`);
   await title.scrollIntoViewIfNeeded();
   const origin=await page.locator('#p-board').evaluate(el=>el.scrollTop);
   await title.click();
   const reader=page.locator('#p-reader');
   assert(await reader.locator('.p-reader-copy').innerText());
   const bounds=await reader.boundingBox();
   assert(Math.abs(bounds.x+bounds.width-width)<2,platform+' reader right edge '+width);
   assert(width>=1000?bounds.x>300:width>=600?bounds.x>=39&&bounds.x<74:bounds.x===0,platform+' reader width '+width);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),platform+' list overflow '+width);
   assert(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1),platform+' reader overflow '+width);
   if(width===760||width===1440)await page.screenshot({path:resolve(archive,platform+'-reader-'+width+'.png')});
   if(width===1440){
    const other=page.locator(`[data-read]:not([data-read="${id}"])`).first();
    const otherId=await other.getAttribute('data-read');
    await other.click();
    assert((await page.locator('#p-reader-title').innerText()).includes('#'+otherId));
    await title.click();
   }
   if(width===760){
    const reference=reader.locator('.p-reader-copy [data-follow]').first();
    if(await reference.count()){
     const followed=await reference.getAttribute('data-follow');
     await reference.click();assert((await reader.locator('h1').innerText()).includes('#'+followed));
     await reader.locator('#p-reader-back').click();
     assert((await reader.locator('h1').innerText()).includes('#'+id));
    }
    if(process.argv.includes('--discussion')){
     await reader.locator('#p-jump-discussion').click();
     await page.waitForFunction(()=>/在线讨论 · 已读取|已在线核对/.test(document.querySelector('#p-discussion [role=status]').textContent),null,{timeout:70000});
     results.push({check:'read live discussion in issue panel',platform,result:await reader.locator('#p-discussion [role=status]').innerText()});
    }
   }
   if(width===760||width===1440){
    const expected=await page.locator('[data-toggle][aria-expanded="true"]').count();
    await reader.locator('.p-full-link').click();
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
    const nav=page.getByRole('link',{name:'返回 Issue 列表'});
    assert((await nav.boundingBox()).y>=0);
    await nav.click();
    assert.equal(await page.locator('[data-toggle][aria-expanded="true"]').count(),expected);
    assert(await title.evaluate(el=>el===document.activeElement));
   }else await reader.getByRole('link',{name:'返回 Issue 列表'}).click();
   assert(!await reader.isVisible());
   assert.equal(await page.locator('#p-query').inputValue(),q);
   if(width<1000)assert(Math.abs(await page.locator('#p-board').evaluate(el=>el.scrollTop)-origin)<2);
  }
  await page.locator(`[data-read="${id}"]`).click();
  assert.equal(await page.locator('#p-reader-graph,[data-open]').count(),0);
  await page.locator('#p-reader [data-list-link]').click();
  assert.equal(await page.locator('#p-query').inputValue(),q);
  results.push({check:'Issue list, right panel, full-width reader, original body, retained search and scroll',platform,widths:[1440,999,820,760,640,480,375],result:'PASS'});
  await page.setViewportSize({width:1440,height:1100});
  await page.screenshot({path:resolve(archive,platform+'-billboard.png'),fullPage:true});
  await page.locator('#p-clear').click();
  await page.locator('#p-reveal').click();
  for(const width of [1440,760]){
   await page.setViewportSize({width,height:900});
   const board=page.locator('#p-board');
   await board.evaluate(el=>el.scrollTop=el.scrollHeight/2);
   const position=await board.evaluate(el=>el.scrollTop);
   assert(position>100);
   const rowId=await board.evaluate(el=>{
    const bounds=el.getBoundingClientRect();
    return [...el.querySelectorAll('[data-row]')].find(row=>{
     const r=row.getBoundingClientRect();return r.top>=bounds.top&&r.bottom<=bounds.bottom;
    }).dataset.row;
   });
   const listAddress=page.url();
   await page.locator(`[data-row="${rowId}"] .p-number>span`).first().click();
   await page.waitForSelector('#p-reader[open]');
   assert.equal(page.url(),listAddress);
   await page.reload();await page.waitForSelector('#p-reader[open]');
   assert((await page.locator('#p-reader-title').innerText()).endsWith('#'+rowId));
   await page.locator('.p-full-link').click();
   await page.getByRole('link',{name:'返回 Issue 列表'}).click();
   assert(Math.abs(await board.evaluate(el=>el.scrollTop)-position)<2);
   assert(await page.locator(`[data-read="${rowId}"]`).evaluate(el=>el===document.activeElement));
  }
  results.push({check:'click row number, reload preview, full page, return to scrolled list and originating row',platform,result:'PASS'});
 await checkDenseIssueNav(page,platform);
  if(process.argv.includes('--online')){
   await page.locator('details:has(#p-mode)').evaluate(el=>el.open=true);
   await page.selectOption('#p-mode','online');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled,{},{timeout:180000});
   assert.match(await page.locator('#p-source').textContent(),/在线读取/);results.push({check:'live API through UI',platform,result:'PASS',source:await page.locator('#p-source').textContent()});
   await page.selectOption('#p-mode','snapshot');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled);
  }
 }
 // A failed online request must keep the displayed snapshot and report failure.
 await page.route('**/api/dataset?**',route=>route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'regression injected failure'})}));
 await page.locator('details:has(#p-mode)').evaluate(el=>el.open=true);
 const before=await page.locator('.p-repo').innerText();await page.selectOption('#p-mode','online');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled);
 assert.equal(await page.locator('.p-repo').innerText(),before);assert.match(await page.locator('#p-message').innerText(),/读取失败/);
 await page.goto(pathToFileURL(resolve(here,'index.html')).href);await page.waitForSelector('[data-read="100"]');assert.match(await page.locator('#p-source').textContent(),/^固定快照/);
 await page.setViewportSize({width:760,height:900});await page.screenshot({path:resolve(archive,'github-offline-narrow.png'),fullPage:true});
 await page.locator('[data-read="100"]').click();await page.locator('.p-full-link').click();
 assert.equal(await page.locator('#p-issue-page .p-reader-copy').isVisible(),true);
 await page.getByRole('link',{name:'返回 Issue 列表'}).click();assert(await page.locator('#p-board').isVisible());
 assert.deepEqual(errors,[]);results.push({check:'failure retains data; file offline; 760px render; page errors',result:'PASS'});
}finally{await browser.close();}
const receipt={executedAt:new Date().toISOString(),results};writeFileSync(resolve(archive,process.argv.includes('--online')?'regression-online.json':'regression.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt,null,2));
