import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

let browser, workspace;
before(async () => {
  browser = await launchBrowser();
  workspace = await startReviewWorkspace({ isolatedWriteTest: false });
});
after(async () => {
  await browser?.close();
  await workspace?.close();
});

async function open(t, route = "", width = 760) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.goto(workspace.ghBase + "/?project=1001" + (route || "&view=billboard"));
  await page.waitForSelector("body[data-app-ready] .record", { state: "attached" });
  return page;
}

test("returning from a preview deep link removes show and keeps the loaded list after reload", async t => {
  const page = await open(t, "&show=141");
  await page.waitForSelector("#reader[open] .reader-title-iid");
  const first = await page.locator(".record").first().elementHandle();
  const queries = [];
  page.on("request", req => { if (req.url().includes("/billboard?")) queries.push(req.url()); });
  const length = await page.evaluate(() => history.length);
  await page.click("#readerReturnList");
  assert.equal(new URL(page.url()).searchParams.has("show"), false);
  assert.equal(await page.evaluate(() => history.length), length);
  assert.equal(await first.evaluate(row => row.isConnected), true);
  assert.deepEqual(queries, []);
  await page.reload();
  await page.waitForSelector("body[data-app-ready] .record");
  assert.equal(await page.isVisible("#reader"), false);
});

test("keyboard preview of a blocker keeps H and Escape in the reader", async t => {
  const page = await open(t);
  const press = key => page.keyboard.press(key);
  await press("Control+k");
  await page.keyboard.type("#141");
  await press("Enter");
  await page.getByRole("button", { name: /^#141/ }).first().waitFor();
  await press("ArrowDown");
  await press("Enter");
  const blocker = page.getByRole("dialog").getByRole("button", { name: /^前置 #126 / }).first();
  await blocker.waitFor();
  for (let i = 0; i < 10 && !await blocker.evaluate(el => el === document.activeElement); i++) await press("Tab");
  assert.equal(await blocker.evaluate(el => el === document.activeElement), true);
  await press("Enter");
  await page.locator(".reader-title-iid", { hasText: "#126" }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.closest("#reader")?.id), "reader");
  await press("h");
  await page.waitForSelector('[data-reader-tab="prompt"][aria-pressed="true"]');
  await page.waitForSelector('.prompt-text');
  await press("Escape");
  await page.locator(".reader-title-iid", { hasText: "#141" }).waitFor();
  await page.waitForSelector("#reader :focus");
  assert.equal(await blocker.evaluate(el => el === document.activeElement), true);
  await press("Escape");
  await page.waitForSelector('[data-row-open="141"]:focus');
});

test("browser back and forward restore path trigger, active node and zoom", async t => {
  const page = await open(t);
  await page.click(".project-overview > summary");
  const lead = page.locator(".board-focus");
  await lead.click();
  await page.getByRole("button", { name: "项目全景" }).click();
  const node = page.locator('.star-node[data-iid="142"]');
  await node.waitFor();
  await page.mouse.move(375, 450);
  await page.mouse.wheel(0, -200);
  await page.getByText("115%", { exact: true }).waitFor();
  const camera = () => page.locator("#starStage").evaluate(el => el.style.transform);
  const before = await camera();
  await page.goBack();
  await lead.waitFor();
  assert.equal(await lead.evaluate(el => el === document.activeElement), true);
  await page.goForward();
  await node.waitFor();
  assert.equal(await node.evaluate(el => el === document.activeElement), true);
  assert.equal(await camera(), before);
  await page.keyboard.press("Enter");
  await page.waitForSelector("#reader[open] .reader-title-iid");
  await page.getByRole("button", {name:"关闭阅读",exact:true}).click();
  assert.equal(await node.evaluate(el => el === document.activeElement), true);
  assert.equal(await camera(), before);
  await page.reload();
  await node.waitFor();
  assert.equal(await camera(), before);
});

test("equivalent filters retain mounted rows while changed filters and explicit reload still query", async t => {
  const page = await open(t, "", 1440);
  const first = await page.locator(".record").first().elementHandle();
  const queries = [];
  page.on("request", req => { if (req.url().includes("/billboard?")) queries.push(req.url()); });
  await page.click('[data-filter-status="open"]');
  await page.keyboard.press("Enter");
  await page.click("#tagPopoverSummary");
  await page.click('[data-tag-match="any"]');
  await page.keyboard.press("Escape");
  await page.click("#filtersButton");
  await page.click("#applyFilters");
  await page.click('button[data-view="billboard"]');
  assert.deepEqual(queries, []);
  assert.equal(await first.evaluate(row => row.isConnected), true);
  await page.click('[data-filter-status="closed"]');
  await page.waitForSelector(".record");
  assert.equal(queries.length, 1);
  assert.equal(new URL(queries[0]).searchParams.get("status"), "closed");
  await page.reload();
  await page.waitForSelector("body[data-app-ready] .record");
  assert.equal(queries.length, 2);
  assert.equal(new URL(queries[1]).searchParams.get("status"), "closed");
});

test("when the selected node is off screen, history keeps the pan and focuses the keyboard controls", async t => {
  const page = await open(t);
  await page.click(".project-overview > summary");
  await page.click(".board-focus");
  await page.getByRole("button", { name: "项目全景" }).click();
  const node = page.locator('.star-node[data-iid="142"]');
  await node.waitFor();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  assert.ok(await node.evaluate(el => el.getBoundingClientRect().right < 0));
  const camera = () => page.locator("#starStage").evaluate(el => el.style.transform);
  const before = await camera();
  await page.goBack();
  await page.waitForSelector(".record");
  await page.goForward();
  await page.waitForSelector("#starSky:focus");
  assert.equal(await camera(), before);
  await page.keyboard.press("ArrowLeft");
  assert.notEqual(await camera(), before);
});

test("saving a draft refreshes the open issue and explicit sync reaches the project", async t => {
  const page = await open(t, "&show=141");
  const title = await page.innerText("#reader[open] .reader-title-text");
  await page.getByRole("tab", { name: /^讨论/ }).click();
  await page.fill("#newCommentBody", title);
  const board = page.waitForResponse("**/projects/1001/billboard?*");
  const issue = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/projects/1001/issues/141"));
  await page.click("[data-save-comment-draft]");
  assert.equal((await board).ok(), true);
  assert.equal((await issue).ok(), true);
  await page.waitForSelector("[data-draft-operation-id]");
  await page.keyboard.press("Escape");
  const sync = page.waitForResponse("**/projects/1001/sync");
  await page.click("#syncButton");
  assert.equal((await sync).ok(), true);
});
