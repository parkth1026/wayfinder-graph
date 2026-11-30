// Run serve.mjs first. --online additionally reads both actual upstreams.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {here,normalize} from './real-data.mjs';
import {loadIssueFixture,loadIssueFixtureEvidence} from '../../../../fixtures/index.mjs';
import {dataPaths} from '../../../../fixtures/issues/paths.mjs';
const archive=resolve(dataPaths.results,'billboard-graph/regression');mkdirSync(archive,{recursive:true});
const results=[];
for(const platform of ['github','gitlab']){
 const id=platform==='github'?'recorded-github-parking-agents-20261129':'recorded-gitlab-aes-agent-20261129';
 const saved=loadIssueFixture(id),{raw,manifest}=loadIssueFixtureEvidence(id);
 for(const [name,hash] of Object.entries(manifest.files)){const value=name==='raw.json'?raw:saved;assert.equal(createHash('sha256').update(JSON.stringify(value,null,2)+'\n').digest('hex'),hash);}
 assert.deepEqual(normalize(raw),saved);assert(saved.issues.some(i=>i.status==='open'));assert(saved.issues.some(i=>i.status==='closed'));
 if(platform==='github')assert.equal(saved.issues.find(i=>i.id===119).parent,100);
 else{assert.equal(saved.issues.find(i=>i.id===180).parent,179);assert(saved.edges.some(e=>e.kind==='blocks'));assert(saved.edges.some(e=>e.kind==='relates'));}
 results.push({check:'hash + raw replay + known relations',platform,issues:saved.issues.length,edges:saved.edges.length});
}
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:4318/');
 for(const platform of ['github','gitlab']){
  await page.selectOption('#p-platform',platform);
  await page.waitForFunction(repo=>document.querySelector('.p-repo').textContent===repo,platform==='github'?'parkth1026/parking-agents':'neon/TWE/aes-agent');
  const q=platform==='github'?'lease':'Team',id=platform==='github'?100:179;
  await page.locator('#p-query').fill(q);await page.locator('#p-reveal').click();
  const before=await page.locator('.p-summary').innerText();
  const expanded=await page.locator('[aria-expanded="true"]').count();
  await page.locator('[data-open="'+id+'"]').click();
  await page.screenshot({path:resolve(archive,platform+'-graph.png'),fullPage:true});
  await page.locator('.graph-node').first().click();
  assert(await page.locator('#p-reader').getByText('真实事项',{exact:false}).count());
  assert.equal(await page.locator('#p-reader a').count(),1);
  await page.locator('#p-close-reader').click();await page.locator('#p-return').click();
  assert.equal(await page.locator('#p-query').inputValue(),q);assert.equal(await page.locator('.p-summary').innerText(),before);assert.equal(await page.locator('[aria-expanded="true"]').count(),expanded);
  await page.screenshot({path:resolve(archive,platform+'-billboard.png'),fullPage:true});
  results.push({check:'Billboard → Graph → body/evidence → return',platform,result:'PASS'});
  if(process.argv.includes('--online')){
   await page.selectOption('#p-mode','online');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled,{},{timeout:180000});
   assert.match(await page.locator('#p-source').innerText(),/^在线读取/);results.push({check:'live API through UI',platform,result:'PASS',source:await page.locator('#p-source').innerText()});
   await page.selectOption('#p-mode','snapshot');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled);
  }
 }
 // A failed online request must keep the displayed snapshot and report failure.
 await page.route('**/api/dataset?**',route=>route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'regression injected failure'})}));
 const before=await page.locator('.p-repo').innerText();await page.selectOption('#p-mode','online');await page.waitForFunction(()=>!document.querySelector('#p-load').disabled);
 assert.equal(await page.locator('.p-repo').innerText(),before);assert.match(await page.locator('#p-message').innerText(),/读取失败/);
 await page.goto(pathToFileURL(resolve(here,'index.html')).href);await page.waitForSelector('[data-open="100"]');assert.match(await page.locator('#p-source').innerText(),/^固定快照/);
 await page.setViewportSize({width:760,height:900});await page.screenshot({path:resolve(archive,'github-offline-narrow.png'),fullPage:true});
 assert.deepEqual(errors,[]);results.push({check:'failure retains data; file offline; 760px render; page errors',result:'PASS'});
}finally{await browser.close();}
const receipt={executedAt:new Date().toISOString(),results};writeFileSync(resolve(archive,process.argv.includes('--online')?'regression-online.json':'regression.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt,null,2));
