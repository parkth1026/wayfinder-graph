import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import {loadGoldenCatalog} from '../golden-inventory.mjs';
import {loadInvalidIssueFixtures} from '../../../../../fixtures/index.mjs';
import {dataPaths} from '../../../../../fixtures/issues/paths.mjs';
const dir=dirname(fileURLToPath(import.meta.url)),base=resolve(dir,'..');
const {cases}=loadGoldenCatalog(),invalid=loadInvalidIssueFixtures();
const output=resolve(dataPaths.results,'billboard-graph/matrix');mkdirSync(output,{recursive:true});
const browser=await chromium.launch({headless:true}),errors=[],results=[];
try{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});page.on('pageerror',e=>errors.push(e.message));
 await page.goto(pathToFileURL(resolve(base,'index.html')).href);
 for(const c of cases){
  await page.selectOption('#p-platform','synthetic');await page.selectOption('#p-example',c.id);
  assert.match(await page.locator('#p-source').textContent(),/^人工构造/);
  assert.match(await page.locator('.p-lab').innerText(),/合成数据/);
  await page.locator('#p-status').selectOption('all');
  assert.equal(await page.locator('[data-read]').count(),c.dataset.issues.filter(i=>i.parent==null).length,c.id+'/roots');
  if(c.focus!=null){
   if(c.filter){await page.locator('.p-label-filter > summary').click();await page.locator('[data-tag="red"]').click();await page.locator('.p-label-filter > summary').click();await page.locator('#p-status').selectOption('open');await page.locator('#p-reveal').click();}
   if(c.id.endsWith('wide-120'))await page.locator('#p-reveal').click();
   await page.locator('#p-board').evaluate(el=>el.scrollTop=170);
   const scroll=await page.locator('#p-board').evaluate(el=>el.scrollTop);
   await page.locator('[data-read="1"]').click();
   assert(await page.locator('#p-reader .issue-map-nav').isVisible());
   assert.equal(await page.locator('#p-reader-graph,[data-open]').count(),0);
   await page.locator('#p-close-reader').click();
   // Exercise the frozen local graph renderer independently of product navigation.
   await page.evaluate(()=>dispatch({type:'OPEN',id:1}));
   await page.locator('[data-graph-mode="all"]').click();
   assert.equal(await page.locator('.graph-node').count(),c.expected.known.length,c.id+'/known nodes');
   if(c.filter){assert.equal(await page.locator('.graph-node.hit').count(),2);assert.equal(await page.locator('.graph-node.context').count(),4);}
   if(c.expected.unknown.length)assert.match(await page.locator('.notice').innerText(),/#99/);
   await page.locator('#graphPlus').click();const zoom=await page.locator('#graphZoom').innerText();
   await page.getByRole('button',{name:'阅读目标',exact:true}).click();
   assert.match(await page.locator('#p-reader').innerText(),/合成事项/);
   assert.equal(await page.locator('#p-reader img, #p-reader script').count(),0,c.id+'/literal HTML');
   assert.equal(await page.evaluate(()=>globalThis.fixtureXss??null),null);
   await page.locator('#p-close-reader').click();
   if(c.filter)await page.keyboard.press('Alt+ArrowLeft');else await page.locator('#p-return').click();
   if(c.filter){assert.equal(await page.locator('#p-status').inputValue(),'open');assert.equal(await page.locator('[data-tag="red"]').getAttribute('aria-pressed'),'true');}
   if(scroll===0)assert.equal(await page.locator('#p-board').evaluate(el=>el.scrollTop),0);
   await page.evaluate(()=>dispatch({type:'OPEN',id:1}));assert.equal(await page.locator('#graphZoom').innerText(),zoom,c.id+'/camera restored');
   if(c.expanded){await page.locator('#p-extra').click();assert.equal(await page.locator('.graph-node').count(),c.expanded.known.length);}
   if(c.id.endsWith('display-literals')||c.id.endsWith('dependency-cycle'))await page.screenshot({path:resolve(output,c.id+'-graph.png'),fullPage:true});
   await page.locator('#p-return').click();
  }
  results.push({id:c.id,status:'PASS'});
 }
 // Browser import must use the same rejecting boundary and leave the active dataset intact.
 await page.selectOption('#p-platform','synthetic');await page.selectOption('#p-example','github-singleton');
 for(const c of invalid){await page.locator('#p-import').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(c.data))});await page.waitForFunction(()=>document.querySelector('#p-import').value==='');assert.match(await page.locator('#p-message').innerText(),/导入失败/,c.id);assert.equal(await page.locator('.p-repo').innerText(),'单个独立事项 · GitHub');}
 // Multi-step filter/reader/back restores actual scroll and expanded paths.
 await page.selectOption('#p-platform','synthetic');await page.selectOption('#p-example','github-wide-120');await page.locator('#p-status').selectOption('closed');await page.locator('#p-reveal').click();
 await page.locator('[data-read="70"]').scrollIntoViewIfNeeded();const scroll=await page.locator('#p-board').evaluate(el=>el.scrollTop);assert(scroll>0);
 await page.locator('[data-read="70"]').click();await page.locator('#p-reader [data-list-link]').click();assert.equal(await page.locator('#p-status').inputValue(),'closed');assert(Math.abs(await page.locator('#p-board').evaluate(el=>el.scrollTop)-scroll)<2);
 await page.setViewportSize({width:760,height:900});await page.screenshot({path:resolve(output,'wide-filter-return-narrow.png'),fullPage:true});
 assert.deepEqual(errors,[]);
 const receipt={status:'PASS',htmlSha256:createHash('sha256').update(readFileSync(resolve(base,'index.html'))).digest('hex'),browser:'Chromium headless',viewport:[1440,1100],caseCount:results.length,invalidImports:invalid.length,additional:['literal HTML never executes','camera round-trip','filtered scroll round-trip','760px screenshot'],pageErrors:errors,results};
 writeFileSync(resolve(output,'browser-verification.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify({...receipt,results:undefined},null,2));
}finally{await browser.close();}
