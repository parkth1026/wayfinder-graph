import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { launchBrowser } from "./lib/browser.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";
import { loadIssueFixture } from "../fixtures/index.mjs";

let browser, workspace;
const evidence = "data/v5-product/front/" + Date.now();
before(async () => {
  mkdirSync(evidence, { recursive: true });
  console.log("Evidence", evidence);
  browser = await launchBrowser();
  workspace = await startReviewWorkspace({ isolatedWriteTest: false, hub:true });
});

test("compare actionable upstream issues and open a precise match with Enter", async t=>{
  const page=await browser.newPage({viewport:{width:760,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/single.png"});await page.close()});
  page.setDefaultTimeout(3800);
  await page.goto(workspace.ghBase+"/?project=1001");
  await page.locator(".compare .topic").first().waitFor();
  assert.doesNotMatch(await page.locator(".compare").innerText(),/#126\s*◆?\s*#100/);
  await page.locator("#query").fill("#141");
  await page.locator("#query").press("Enter");
  await page.locator("#reader[open]").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#query").inputValue(),"#141");
});

test("explicit Hub opt-in, precise results, remote read and return",async t=>{
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/hub.png"});await page.close()});
  page.setDefaultTimeout(5000);
  const requests=[];
  page.on("request",req=>{if(req.url().startsWith(workspace.glEntry)) requests.push(req.url())});
  await page.goto(workspace.ghEntry);
  await page.getByRole("heading",{name:"工作概览"}).waitFor();
  assert.deepEqual(requests,[]);
  await page.locator(".repoSwitch").click();
  await page.getByRole("button",{name:/加入 gitlab/i}).click();
  await page.locator("#worknav").getByRole("button",{name:"aes-agent",exact:true}).waitFor();
  const data=loadIssueFixture(hasPrivateGitLab?"recorded-gitlab-aes-agent-20261129":"gitlab-unknown-blocks-incoming-open");
  const id=hasPrivateGitLab?142:data.issues[0].id;
  const q="#"+id;
  await page.locator("#query").fill(q);
  const row=page.locator(".record").filter({hasText:"aes-agent"}).filter({hasText:q}).first();
  await row.waitFor();
  assert.equal(await page.locator(".record.is-ancestor-context").count(),0);
  await row.locator("[data-row-open]").click();
  await page.locator("#reader[open]").waitFor();
  await page.locator("#readerFullPage").click();
  await page.getByRole("button",{name:"退出专注"}).waitFor();
  await page.locator("#readerReturnList").click();
  await row.waitFor();
  assert.equal(await page.locator("#query").inputValue(),q);
  assert.ok(page.url().startsWith(workspace.ghEntry));
});

test("a subsequent recent view includes a directly opened legacy URL",async t=>{
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  t.after(()=>page.close());
  page.setDefaultTimeout(3800);
  await page.goto(workspace.ghBase+"/?project=1001&issue=142");
  await page.locator("#readerHome").click();
  await page.locator(".atlasBand").waitFor();
  await page.locator("#worknav").getByRole("button",{name:"最近阅读",exact:true}).click();
  await page.locator('[data-row-open="142"]').waitFor();
});

test("cross-connection reading keeps the same sequence and merges verified recent issues",async t=>{
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/sequence.png"});await page.close()});
  page.setDefaultTimeout(12000);
  await page.goto(workspace.ghEntry);
  await page.locator(".atlasBand").waitFor();
  await page.locator(".repoSwitch").click();
  await page.getByRole("button",{name:/加入 gitlab/i}).click();
  await page.locator("#worknav").getByRole("button",{name:"aes-agent",exact:true}).waitFor();
  const q=hasPrivateGitLab?"#142":"样本";
  await page.locator("#query").fill(q);
  const rows=page.locator(".record[data-hit=true]");
  await rows.filter({hasText:"aes-agent"}).first().waitFor();
  const total=await rows.count();
  assert.ok(total>1);
  const next=(await rows.allInnerTexts()).findIndex(t=>t.includes("aes-agent"));
  assert.ok(next>0);
  await rows.nth(next-1).locator("[data-row-open]").click();
  const heading=page.locator("#readIndex .indexQuery");
  const list=page.locator("#readIndex .indexItems");
  assert.equal(await heading.innerText(),q);
  const before=(await list.boundingBox()).y;
  await page.locator("#readerSequence").getByRole("button",{name:"下一项"}).click();
  await page.locator("#reader[open]").waitFor();
  await page.getByText("列表结果",{exact:true}).waitFor();
  assert.equal((await page.locator("#readerSequence small").innerText()).replaceAll(" ",""),(next+1)+"/"+total);
  await page.screenshot({path:evidence+"/remote-1440.png"});
  assert.deepEqual({label:await heading.allTextContents(),top:(await list.boundingBox()).y},{label:[q],top:before});
  await page.setViewportSize({width:760,height:850});
  await page.locator("#readerSequence").getByRole("button",{name:"上一项"}).click();
  await page.waitForURL(url=>url.href.startsWith(workspace.ghEntry));
  await page.locator("#readerReturnList").click();
  await rows.filter({hasText:"aes-agent"}).first().waitFor();
  assert.equal(await page.locator("#query").inputValue(),q);
  await page.setViewportSize({width:1440,height:850});
  await page.locator("#worknav .recents [title*='aes-agent']").waitFor();
});

test("from a peer reader, overview returns to both explicitly selected connections",async t=>{
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/peer-overview.png"});await page.close()});
  page.setDefaultTimeout(12000);
  await page.goto(workspace.ghEntry);
  await page.locator(".atlasBand").waitFor();
  await page.locator(".repoSwitch").click();
  await page.getByRole("button",{name:/加入 gitlab/i}).click();
  await page.locator("#worknav").getByRole("button",{name:"aes-agent",exact:true}).waitFor();
  const totals=await page.locator(".stats").innerText();
  await page.locator("#query").fill(hasPrivateGitLab?"#142":"样本");
  const rows=page.locator(".record[data-hit=true]");
  await rows.filter({hasText:"aes-agent"}).first().waitFor();
  const next=(await rows.allInnerTexts()).findIndex(t=>t.includes("aes-agent"));
  assert.ok(next>0);
  await rows.nth(next-1).locator("[data-row-open]").click();
  await page.locator("#readerSequence").getByRole("button",{name:"下一项"}).click();
  await page.waitForURL(url=>url.href.startsWith(workspace.glEntry));
  await page.locator("#readerHome").click();
  await page.locator(".atlasBand").waitFor();
  assert.equal(await page.locator(".stats").innerText(),totals);
  assert.equal(await page.locator(".recents button").count(),2);
  await page.goto(workspace.glEntry+"?project=2390");
  await page.locator(".atlasBand").waitFor();
  assert.equal(await page.locator("#worknav [data-do^='repo:']").count(),1);
});

test("project changes preserve the list, keep half screen controls within budget",async t=>{
  const page=await browser.newPage({viewport:{width:760,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/half-list.png"});await page.close()});
  page.setDefaultTimeout(4000);
  await page.goto(workspace.ghBase+"/?project=1002&view=billboard");
  await page.locator(".record").first().waitFor();
  await page.locator("#repository").click();
  await page.locator(".repo-choice").filter({hasText:/parking-agents/}).first().click();
  await page.locator("[data-row-open='171']").waitFor();
  const {top,controls}=await page.locator(".record").first().evaluate(row=>{
    const top=row.getBoundingClientRect().top;
    const controls=[...document.querySelectorAll("button,a[href],summary,select,input")].filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width&&r.height&&r.bottom<=top+.5&&r.top>=0&&!el.disabled&&!el.closest("[inert]")&&
        el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }).map(el=>el.id||el.innerText);
    return {top,controls};
  });
  t.diagnostic(JSON.stringify({top,controls}));
  assert.ok(top<=240 && controls.length<=12);
});
after(async () => {
  await browser?.close();
  await workspace?.close();
});

for (const width of [760, 1440, 375]) test("work overview, scope, search and return at " + width, async t => {
  const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("request",req=>{
    const url=new URL(req.url());
    if (url.origin!==workspace.ghBase || url.pathname.includes("node_modules/")) errors.push(req.url());
  });
  page.setDefaultTimeout(4200);
  t.after(async () => {
    await page.screenshot({ path: evidence + "/last-" + width + ".png" });
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(workspace.ghBase + "/");
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  await page.getByRole("heading", { name: "目标进展" }).waitFor();
  await page.screenshot({ path: evidence + "/home-" + width + ".png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator("#query").fill("#142");
  await page.locator(".record").first().waitFor();
  await page.screenshot({ path: evidence + "/results-" + width + ".png" });
  await page.locator(".record").filter({hasText:"#142"}).first().getByRole("button",{name:/^#142/}).first().click();
  await page.locator("#reader[open]").waitFor();
  await page.locator("#readerReturnList").click();
  assert.equal(await page.locator("#query").inputValue(), "#142");
  await page.getByRole("button", {name:"概览", exact:true}).first().click();
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
});

test("single project shortcuts and recent reading retain the source context",async t=>{
  const page=await browser.newPage({viewport:{width:760,height:850}});
  t.after(async()=>{await page.screenshot({path:evidence+"/recent.png"});await page.close()});
  page.setDefaultTimeout(5000);
  const visit=()=>page.goto(workspace.ghBase+"/?project=1001");
  await visit();
  await page.locator(".metric.ai").click();
  await page.locator(".record[data-hit=true]").first().waitFor();
  await page.screenshot({path:evidence+"/ai.png"});
  await page.locator("#clearFiltersBtn").click();
  await page.locator("#query").fill("#142");
  await page.locator('[data-row-open="142"]').click();
  const body=page.getByRole("article").filter({has:page.locator("table")}).last();
  const table=body.locator("table").first();
  await table.scrollIntoViewIfNeeded();
  const before=await table.boundingBox();
  await page.locator("#readerHome").click();
  await page.locator(".atlasBand").waitFor();
  await page.locator("#workhead .menu").click();
  await page.getByRole("dialog").getByRole("button",{name:"最近阅读"}).click();
  await page.locator('[data-row-open="142"]').click();
  await table.waitFor();
  await page.waitForFunction(y=>{
    const rect=document.querySelector("#reader article table")?.getBoundingClientRect();
    return rect && Math.abs(rect.y-y)<48;
  },before.y);
  await page.locator("#readerHome").click();
  await page.locator(".atlasBand").waitFor();
});

test("single repository issue stream is usable on a phone",async t=>{
  const page=await browser.newPage({viewport:{width:375,height:820}});
  t.after(async()=>{await page.screenshot({path:evidence+"/phone-list.png"});await page.close()});
  page.setDefaultTimeout(4500);
  await page.goto(workspace.ghBase+"/?project=1001&view=billboard");
  const first=page.locator(".record").first();
  await first.waitFor();
  const width=await page.evaluate(()=>document.documentElement.scrollWidth);
  assert.ok(width<=375,"no horizontal overflow");
  assert.ok((await first.boundingBox()).y<360,"first issue should appear in the first half screen");
});

test("wide preview provides the matching queue while preserving list position",async t=>{
  const page=await browser.newPage({viewport:{width:760,height:850}});
  t.after(()=>page.close());
  page.setDefaultTimeout(4500);
  await page.goto(workspace.ghBase+"/?project=1001&view=billboard");
  await page.locator(".record").first().waitFor();
  const initial=page.locator("[data-row-open]").first();
  await initial.click();
  await page.locator("#reader[open] article").first().waitFor();
  for(const width of [960,1024,1440,2195]){
    await page.setViewportSize({width,height:850});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await page.screenshot({path:evidence+"/multi-"+width+".png"});
    if(width < 1000) assert.equal((await page.locator("#reader").boundingBox()).x,0);
    if(width>=1440) {
      const box=await page.locator("#reader").boundingBox();
      assert.ok(box.x>=330 && box.x<=360 && box.y===0 && box.x+box.width===width);
      assert.ok(await page.getByText("列表结果",{exact:true}).isVisible());
      assert.ok(!await page.locator("#workhead").isVisible());
    }
  }
  assert.match(await page.locator("#readerSequence").innerText(),/\b1\s*\//);
  await page.locator("#readerReturnList").click();
  await initial.waitFor();
  await page.locator("#query").fill("#142");
  await page.locator("[data-row-open='142']").click();
  await page.locator("#reader[open] article").first().waitFor();
  assert.equal((await page.locator("#reader").boundingBox()).x,0);
});

test("dependency analysis keeps optional shared filters collapsed and reachable",async t=>{
  const page=await browser.newPage({viewport:{width:760,height:850}});
  t.after(()=>page.close());
  page.setDefaultTimeout(4000);
  await page.goto(workspace.ghBase+"/?project=1001&view=graph");
  await page.locator(".wfgraph .wg-heading").waitFor();
  await page.screenshot({path:evidence+"/graph-760.png"});
  assert.ok(!(await page.locator("#filtersButton").isVisible()));
  await page.getByRole("button",{name:/展开共享筛选/}).press("Enter");
  await page.locator("#filtersButton").waitFor();
  await page.locator("[data-preset-tag='wayfinder:task']").click();
  await page.getByRole("button",{name:/收起共享筛选/}).click();
  await page.locator("#chips").getByText(/task/).first().waitFor();
});
