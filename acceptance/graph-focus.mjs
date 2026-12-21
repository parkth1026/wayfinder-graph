import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

async function workspace(t) {
  const env = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => env.close());
  const browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions });
  t.after(() => browser.close());
  return async (project, width) => {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: "block" });
    page.setDefaultTimeout(4000);
    const url = (project === 1001 ? env.ghBase : env.glBase) + "/?project=" + project;
    await page.goto(url + "&view=billboard");
    await page.locator("body[data-app-ready] .project-overview > summary").press("Enter");
    await page.waitForSelector(".board-focus");
    const shot = async name => {
      if (process.env.GRAPH_RESULTS) await page.screenshot({
        path: join(process.env.GRAPH_RESULTS, [project, width, name].join("-") + ".png"),
      });
    };
    return { page, shot };
  };
}

async function checkFocus(page, iid) {
  const focus = await page.evaluate(() => {
    const e = document.activeElement;
    const r = e.getBoundingClientRect();
    const frame = document.querySelector("#starSky").getBoundingClientRect();
    return {
      id: e.dataset.iid ?? e.id,
      visible: e.matches(":focus-visible") && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      inside: r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom,
    };
  });
  assert.deepEqual(focus, { id: String(iid), visible: true, inside: true });
}

test("Keyboard enters the path start directly, and preview returns there", async t => {
  const open = await workspace(t);
  for (const [project, iid] of [[1001, 142], ...hasPrivateGitLab ? [[2390, 115]] : []]) {
    for (const width of [760, 375, 1440]) {
      const { page, shot } = await open(project, width);
      for (let i = 0; i < 12 && !(await page.locator(".board-focus:focus").count()); i++)
        await page.keyboard.press("Tab");
      assert.equal(await page.locator(".board-focus:focus").count(), 1);
      await page.keyboard.press("Enter");
      await page.getByRole("button",{name:"项目全景"}).press("Enter");
      await page.waitForSelector('.star-map-shell[data-mode="path"] .atlas-issue');
      await shot("keyboard-start");
      await checkFocus(page, iid);
      await page.keyboard.press("Enter");
      await page.waitForSelector("#reader[open] .p-reader-copy");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#reader[open]", { state: "hidden" });
      await checkFocus(page, iid);
      await page.close();
    }
  }
});

test("Refocusing a path reveals the chosen node even after panning, including reader location", async t => {
  const open = await workspace(t);
  const { page } = await open(1001, 375);
  await page.locator(".board-focus").press("Enter");
  await page.getByRole("button",{name:"项目全景"}).press("Enter");
  await page.waitForSelector('.atlas-issue[data-iid="142"]');
  await page.keyboard.press("Tab");
  await checkFocus(page, 126);
  await page.keyboard.press("Space");
  await page.waitForSelector('.is-focus[data-iid="126"]');
  await checkFocus(page, 126);
  for (let i = 0; i < 8; ++i) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#reader[open] .p-reader-copy");
  await page.locator("#readerLocateGraph").press("Enter");
  await page.waitForSelector('.is-focus[data-iid="126"]');
  await checkFocus(page, 126);
});

test("Moving to search during a path request cancels the focus transfer", async t => {
  const open = await workspace(t);
  const { page } = await open(1001, 760);
  const { promise: request, resolve } = Promise.withResolvers();
  await page.route("**/star-map**", route => resolve(route), {times:1});
  await page.locator(".board-focus").press("Enter");
  const route = await request;
  await page.locator("#query").click();
  await route.continue();
  await page.locator('.wfgraph .wg-heading [data-open="142"]').waitFor();
  assert.equal(await page.locator("#query:focus").count(), 1);
});

test("Pointer and keyboard expose full path titles and directions outside the drawing", async t => {
  const open = await workspace(t);
  for (const width of [375, 760, 1440]) {
    const { page, shot } = await open(1001, width);
    await page.locator(".board-focus").press("Enter");
    await page.getByRole("button",{name:"项目全景"}).press("Enter");
    const peer = page.locator('.atlas-issue[data-iid="126"]');
    await peer.waitFor();
    const title = loadIssueFixture("recorded-github-parking-agents-20261129").issues.find(i => i.id === 126).title;
    const verify = async () => {
      const hud = page.locator("#starHud");
      const visible = await hud.innerText();
      assert.ok(visible.includes(title), visible);
      assert.match(visible, /blocked by #142/);
      assert.match(visible, /blocks #114、#134、#141/);
      assert.deepEqual(await hud.evaluate(root => [root, ...root.querySelectorAll("*")]
        .filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
        .map(e => e.className)), []);
      assert.ok((await page.locator("#starSky").boundingBox()).height > 300);
    };
    await page.keyboard.press("Tab");
    await checkFocus(page, 126);
    await shot("reading-keyboard");
    await verify();
    await page.keyboard.press("Shift+Tab");
    await checkFocus(page, 142);
    await peer.hover();
    await shot("reading-mouse");
    await verify();
    await page.mouse.move(10, 10);
    await checkFocus(page, 142);
    assert.match(await page.locator("#starHud").innerText(), /当前查看 #142/);
    await page.close();
  }
});

test("The keyboard selection remains visible after resizing a dependency path", async t => {
  const open = await workspace(t);
  const { page } = await open(1001, 760);
  await page.locator(".board-focus").press("Enter");
  await page.getByRole("button",{name:"项目全景"}).press("Enter");
  await page.waitForSelector('.atlas-issue[data-iid="142"]');
  await page.keyboard.press("Tab");
  await checkFocus(page, 126);
  await page.setViewportSize({ width: 375, height: 850 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkFocus(page, 126);
});


test("Moving to search cancels a pending panorama path request too", async t => {
  const open = await workspace(t);
  const { page } = await open(1001, 760);
  await page.locator(".board-focus").press("Enter");
  await page.getByRole("button",{name:"项目全景"}).press("Enter");
  const { promise: request, resolve } = Promise.withResolvers();
  await page.route("**/star-map**", route => resolve(route), {times:1});
  await page.locator('.atlas-issue[data-iid="126"]').press("Space");
  const route = await request;
  await page.locator("#query").click();
  await route.continue();
  await page.waitForSelector('.atlas-issue.is-focus[data-iid="126"]');
  assert.equal(await page.locator("#query:focus").count(), 1);
});
