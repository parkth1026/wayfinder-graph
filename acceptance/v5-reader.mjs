import { strict as assert } from "node:assert";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

const dir = resolve("data/v5-product/reader", String(Date.now()));
mkdirSync(dir, { recursive: true });
console.log(dir);
const ws = await startReviewWorkspace({ isolatedWriteTest: false });
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true, ...chromiumLaunchOptions });
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(4500);
  const snap = (name) => page.screenshot({ path: resolve(dir, name + ".png") });
  const nav = page.locator("#reader .wf-reader-graph");
  const issue = async (id) => {
    const url = ws.ghBase + "/?project=1001";
    await page.goto(url + "&show=" + id);
    await page.locator("#reader[open] .p-reader-copy").first().waitFor();
  };
  await issue(139);
  await page.setViewportSize({width:375,height:850});
  assert.ok(await page.locator("#readerProject").isVisible(),"mobile shows repository name");
  assert.match(await page.locator("#readerCopy").innerText(),/复制交接/);
  await page.locator("#readerHome").press("h");
  await page.locator(".prompt-text").waitFor();
  assert.equal(await page.locator("#readerPrompt").getAttribute("aria-pressed"),"true");
  await page.locator("#readerPrompt").click();
  await page.locator(".p-reader-copy").first().waitFor();
  await page.setViewportSize({width:760,height:850});
  await snap("three-predecessors");
  assert.equal(
    await nav.locator("svg g path[marker-end]").count(),
    3,
    "#139 must show the three active predecessors",
  );
  assert.match(await nav.innerText(), /等待 3 项/);
  await nav.locator("[aria-expanded]").click();
  assert.match(await nav.innerText(), /历史前置[\s\S]*#135[\s\S]*已关闭/);
  await nav.locator('[data-issue="136"]').press("Enter");
  await page.locator("#readerTitle").filter({ hasText: "#136" }).waitFor();
  await page.locator("#readerBack").click();
  await page.locator("#readerTitle").filter({ hasText: "#139" }).waitFor();
  assert.equal(await nav.locator("[aria-expanded]").getAttribute("aria-expanded"), "true");
  await page.getByRole("tab", { name: "Markdown", exact: true }).click();
  const raw = await page.locator(".md-raw").innerText();
  assert.ok(raw.length > 100);
  await page.getByRole("tab", { name: "正文", exact: true }).click();
  await issue(142);
  await snap("reader-142");
  assert.match(await nav.innerText(), /阻塞 1 项/);
  assert.ok((await page.locator(".p-reader-copy").first().boundingBox()).y < 550);
  await page.getByRole("button", { name: "专注阅读" }).click();
  assert.equal(await nav.count(), 0);
  await page.getByRole("button", { name: "退出专注" }).click();
  await nav.waitFor();
  const table = page.getByRole("table").first();
  await table.scrollIntoViewIfNeeded();
  const settle = () =>
    page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await settle();
  const original = await table.boundingBox();
  await snap("table");
  await page.getByRole("button", { name: "专注阅读" }).click();
  for (const width of [760, 960, 1440, 760]) {
    await page.setViewportSize({ width, height: 850 });
    await settle();
    const box = await table.boundingBox();
    console.log("position", width, original.y, box.y);
    await snap("focus-" + width);
    assert.ok(Math.abs(original.y - box.y) < 3, "table position after focusing");
  }
  await page.getByRole("button", { name: "退出专注" }).click();
  await settle();
  assert.ok(Math.abs(original.y - (await table.boundingBox()).y) < 3, "table position after exiting");
  await page.goto(ws.ghBase + "/?project=1001&issue=142");
  await page.waitForSelector("#reader[open] .p-reader-copy");
  assert.equal(await nav.count(), 1, "normal deep link includes neighbors");
  const copy = page.locator("#readerCopy");
  await copy.click();
  await page.waitForFunction(() => window.copied?.includes("#142 blocks #126"));
  const text = await page.evaluate(() => window.copied);
  assert.match(text, /#126 blocks #141/);
  await nav.locator('[data-issue="126"]').click();
  await page.waitForSelector('#readerTitle:has-text("#126")');
  assert.match(await page.locator("#readerLock").innerText(), /parking-agents #142/);
  await page.locator("#readerLock button").first().click();
  await copy.click();
  await page.waitForFunction(() => window.copied?.includes("目标：#126 "));
  await page.locator("#readerBack").click();
  await page.waitForSelector('#readerTitle:has-text("#142")');
  await page.locator('[data-reader-tab="actions"]').click();
  const memo = page.getByRole("textbox", { name: "本地备注" });
  await memo.fill("review on this device");
  await page.reload();
  await page.locator('[data-reader-tab="actions"]').click();
  assert.equal(await memo.inputValue(), "review on this device");
  for (const width of [375, 480, 640, 760, 820, 999, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await page.locator('[data-reader-tab="body"]').click();
    await page.waitForSelector(".p-reader-copy");
    const frame = await page.locator("#reader").evaluate((e) => e.scrollWidth - e.clientWidth);
    assert.ok(frame <= 1, "no horizontal page overflow at " + width);
    assert.ok(await page.locator("#readerProject").isVisible(),"visible project name at "+width);
    assert.ok(await page.locator("#readerCopy").isVisible(),"handoff at "+width);
    await snap("deep-" + width);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await ws.close();
}
