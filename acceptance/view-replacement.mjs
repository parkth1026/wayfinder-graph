import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

// Different markup, event handling and return keys. Only the view modules change.
const body = stripTypeScriptTypes(readFileSync(new URL("./lib/replacement-views.ts", import.meta.url), "utf8"));

async function open(t, replaceGraph = false) {
  const workspace = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => workspace.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const replace = route => route.fulfill({ contentType: "text/javascript", body });
  await page.route("**/billboard.js", replace);
  if (replaceGraph) await page.route("**/graph.js", replace);
  await page.goto(workspace.ghBase + "/?project=1001&view=billboard");
  assert.deepEqual(errors, []);
  await page.waitForSelector("body[data-app-ready] #mainContent li button");
  return page;
}

test("a replacement Billboard owns keyboard entry, preview return and the location trigger in history", async t => {
  const page = await open(t);
  const search = page.locator("#query");
  await search.fill("#141");
  const title = page.locator('#mainContent button[value="141"]');
  await title.waitFor();
  await search.press("ArrowDown");
  assert.equal(await title.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  await page.locator("#reader[open] .reader-title-iid", { hasText: "#141" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#reader[open]", { state: "hidden" });
  assert.equal(await title.evaluate(el => el === document.activeElement), true);
  const path = page.getByRole("button", { name: "路径 141" });
  await path.press("Enter");
  await page.getByRole("button", { name: "项目全景" }).press("Enter");
  await page.waitForSelector('.is-focus[data-iid="141"]:focus');
  await page.goBack();
  await path.waitFor();
  assert.equal(await path.evaluate(el => el === document.activeElement), true);
});

test("a replacement Graph accepts reader location, keyboard entry, preview return and history", async t => {
  const page = await open(t, true);
  await page.fill("#query", "#141");
  await page.locator('#mainContent button[value="141"]').press("Enter");
  await page.locator("#reader[open] #readerLocateGraph").press("Enter");
  const link = page.locator('#mainContent nav a[href="#141"][aria-current]');
  const focusedLink = page.locator('#mainContent nav a[href="#141"][aria-current]:focus');
  await focusedLink.waitFor();
  const focused = () => link.evaluate(el => el === document.activeElement);
  assert.equal(await focused(), true);
  await page.goBack();
  await page.waitForSelector("#reader[open] #readerLocateGraph");
  await page.goForward();
  await focusedLink.waitFor();
  assert.equal(await focused(), true);
  await page.locator("#query").press("ArrowDown");
  await focusedLink.waitFor();
  assert.equal(await focused(), true);
  await page.keyboard.press("Enter");
  await page.locator("#reader[open] .reader-title-iid", { hasText: "#141" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#reader[open]", { state: "hidden" });
  await focusedLink.waitFor();
  assert.equal(await focused(), true);
});
