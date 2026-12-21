import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { startReviewWorkspace } from "../../acceptance/lib/review-workspace.mjs";
import { chromiumLaunchOptions } from "../../acceptance/lib/browser.mjs";

const out = "data/test-results/wayfinder90/product";
mkdirSync(out, { recursive: true });
const workspace = await startReviewWorkspace({ isolatedWriteTest: false });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome", ...chromiumLaunchOptions });
const results = [], errors = [], screenshots = [];
try {
  for (const width of [760, 375, 480, 640, 820, 999, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 850 } });
    await context.route("**/*", route => {
      const { origin } = new URL(route.request().url());
      if (origin === workspace.ghBase || origin === workspace.glBase) return route.continue();
      errors.push("阻止外部请求 " + origin);
      return route.abort();
    });
    const page = await context.newPage();
    context.on("page", p => p.on("pageerror", err => errors.push(err.message)));
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(7000);
    const check = async (phase, selectors) => {
      const bad = await page.evaluate(selectors => {
        const bad = document.documentElement.scrollWidth > innerWidth ? ["document"] : [];
        for (const selector of selectors) {
          const el = [...document.querySelectorAll(selector)].find(item => item.getClientRects().length);
          const rect = el?.getBoundingClientRect();
          if (!rect || rect.width < 1 || rect.height < 1 || rect.left < -1 || rect.right > innerWidth + 1 ||
              rect.top < -1 || rect.bottom > innerHeight + 1) bad.push(selector);
        }
        return bad;
      }, selectors);
      const file = width + "-" + phase + ".png";
      await page.screenshot({ path: out + "/" + file });
      screenshots.push(file);
      assert.deepEqual(bad, [], file);
    };
    const start = performance.now();
    await page.goto(workspace.ghBase + "/?project=1001&view=billboard");
    await page.waitForSelector("body[data-app-ready] .record");
    const ready = Math.round(performance.now() - start);
    assert.equal(await page.locator(".record").count(), 15);
    await check("board", ["#query", "#actionsButton", "#filtersButton", "[data-view=graph]"]);
    await page.keyboard.press("Control+k");
    await page.fill("#actionQuery", "141");
    const begin = performance.now();
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-row-open="141"]');
    const search = Math.round(performance.now() - begin);
    assert.equal(await page.locator('.record[data-ancestor-context=true][data-iid="100"]').count(), 1);
    await check("search", ['[data-row-open="141"]']);
    await page.locator("[data-view=graph]:visible").click();
    await page.locator(".wfgraph [data-map]").click();
    const node = '.star-node[data-iid="141"]';
    await page.waitForSelector(node);
    for (const [from, to] of [[142,126],[126,141]]) {
      await page.waitForSelector('.star-edge-blocks[data-from="' + from + '"][data-to="' + to + '"]', { state: "attached" });
    }
    await check("path", [node, "#starSky"]);
    await page.click(node);
    await page.waitForSelector("#newCommentBody", { state: "attached" });
    assert.ok(await page.locator("[data-submit-comment]").isDisabled());
    await check("reader", ["#readerClose", "#readerTitle", "#readerTabs"]);
    results.push({ width, ready, search });
    if (width === 760) {
      await page.locator("#readerPrompt").click();
      await page.waitForSelector(".prompt-text");
      assert.match(await page.inputValue(".prompt-text"), /目标：#141/);
      await check("handoff", [".prompt-text"]);
      await page.click("#readerClose");
      const reopened = await context.newPage();
      await reopened.goto(workspace.ghBase);
      await reopened.getByRole("heading", { name: "工作概览" }).waitFor({ timeout: 6000 });
      await reopened.close();
      await page.reload();
      await page.waitForSelector(node, { timeout: 6000 });
      assert.equal(await page.inputValue("#query"), "#141");
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await context.setOffline(true);
      await page.waitForFunction(() => document.querySelector("#syncButton").innerText.includes("离线快照"), null, { timeout: 1000 });
      assert.match(await page.innerText("#updateBar"), /本地时间/);
      await check("disconnected", ["#updateBar"]);
      await page.reload();
      await page.waitForSelector("body[data-offline-snapshot] .record");
      assert.ok(await page.locator("#newIssueButton").isDisabled());
      assert.match(await page.innerText("#updateBar"), /离线数据.*本地时间/);
      await check("offline", ["#updateBar"]);
      await context.setOffline(false);
      await page.waitForSelector(node);
      await page.goto(workspace.ghBase + "/?project=1002&view=billboard");
      await page.waitForSelector(".record");
      assert.equal(await page.inputValue("#query"), "");
      await check("conflicts", ["#query"]);
      // The derived conflict input deliberately retains the original repository URL.
      const wrong = "https://github.com/parkth1026/parking-agents/issues/171";
      const correct = "https://github.com/parkth1026/workflow-lab/issues/171";
      await page.fill("#query", wrong);
      await page.waitForFunction(() => /\b0\s*\/\s*3\b/.test(document.querySelector("#resultSummary").textContent));
      assert.equal(await page.locator(".record").count(), 0);
      await page.fill("#query", correct + "#issuecomment-1");
      await page.click('[data-row-open="171"]');
      await page.locator('#readerMeta button.origin').click();
      await page.waitForSelector("#gitlabOriginal[href]");
      assert.equal(await page.getAttribute("#gitlabOriginal", "href"), correct);
      await check("source", ["#gitlabOriginal"]);
      await page.click('[data-reader-tab="prompt"]');
      const handoff = await page.inputValue(".prompt-text");
      assert.ok(handoff.includes("来源：" + correct) && !handoff.includes("来源：" + wrong));
      await page.goto(workspace.glBase + "/?project=2390&view=billboard");
      await page.waitForSelector(".record");
      await check("gitlab", ["#query"]);
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  assert.ok(results.every(r => r.ready < 2000 && r.search < 5000));
  console.log("PASS", results);
} finally {
  writeFileSync(out + "/report.json", JSON.stringify({ results, errors, screenshots }, null, 2));
  writeFileSync(out + "/index.html", '<meta charset="utf-8"><title>Wayfinder Graph · 体验记录</title><style>body{background:#edf2fa;color:#172641;font:16px system-ui;margin:3vw}img{max-width:100%}</style><h1>Wayfinder Graph · Chrome 体验记录</h1>' +
    screenshots.map(file => '<h2>' + file + '</h2><img loading="lazy" src="' + file + '">').join(""));
  await browser.close();
  await workspace.close();
}
