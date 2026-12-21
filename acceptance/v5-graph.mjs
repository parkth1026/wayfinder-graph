import { strict as assert } from "node:assert";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

const dir = resolve("data/v5-product/reader", String(Date.now()));
mkdirSync(dir, { recursive: true });
console.log(dir);
const ws = await startReviewWorkspace({ isolatedWriteTest: false });
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true, ...chromiumLaunchOptions });
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  const errors = [];
  const calls = [];
  page.on("request",request=>{
    if (new URL(request.url()).pathname.endsWith("/star-map")) calls.push(request.url());
  });
  page.on("pageerror", (error) => {
    console.error(error);
    errors.push(error.message);
  });
  page.setDefaultTimeout(4500);
  const snap = (name) => page.screenshot({ path: resolve(dir, name + ".png") });
  await page.goto(ws.ghBase + "/?project=1001&view=graph");
  await page.waitForSelector('body[data-app-ready="1"]', { state: "attached" });
  await page.waitForFunction(() => document.querySelector(".wfgraph .wg-heading, #starSky"));
  await snap("initial-graph");
  const graph = page.locator(".wfgraph");
  assert.equal(await graph.count(), 1, "Project graph must expose dependency analysis");
  const focus = async (id) => {
    const input = graph.getByRole("textbox");
    await input.fill("#" + id);
    await input.press("Enter");
    await graph
      .locator(".wg-heading")
      .filter({ hasText: "#" + id })
      .waitFor();
  };
  await focus(142);
  await graph.locator(".wg-bar [data-toggle]").click();
  assert.match(await graph.locator(".wg-decision").innerText(), /#126.*解除阻塞/);
  await graph.locator("[data-reset]").click();
  await focus(126);
  await snap("mixed-126");
  await focus(139);
  for (const id of [136, 137, 138]) await graph.locator('[data-node="' + id + '"] [data-toggle]').click();
  await page.locator("#mainContent").evaluate((el) => (el.scrollTop = 0));
  await snap("unblocked");
  assert.match(await graph.locator(".wg-decision").innerText(), /现在可开始/);
  assert.equal(await graph.locator("path[data-satisfied=true]").count(), 3);
  await graph.locator("[data-undo]").click();
  assert.equal(calls.length,1,"all same-project focus and simulation changes reuse a single projection");
  assert.match(await graph.locator(".wg-decision").innerText(), /仍有 1/);
  if (hasPrivateGitLab) {
    await page.goto(ws.glBase + "/?project=2390&view=graph");
    await focus(115);
    await snap("three-routes");
    assert.doesNotMatch(await graph.locator(".wg-line").innerText(), /(#\d+ 正文)\s*·\s*\1/);
    for (const width of [375, 760, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const overflow = await graph.evaluate((root) => root.scrollWidth - root.clientWidth);
      assert.ok(overflow < 2, "graph overflow at " + width);
      await snap("routes-" + width);
    }
    assert.match(await graph.locator(".wg-routes").innerText(), /#115 → #118 → #122[\s\S]*#115 → #120 → #122/);
    await graph.locator("[data-route='1']").click();
    await graph.locator('[data-edge="120-122"]').waitFor({ state: "attached" });
    await focus(124);
    await graph.getByRole("button", { name: "项目全景" }).press("Enter");
    await page.locator('.star-map-shell[data-mode="path"] .atlas-issue.is-focus[data-iid="124"]').waitFor();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await ws.close();
}
