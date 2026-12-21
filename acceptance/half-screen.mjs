import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

async function setup(t) {
  const env = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => env.close());
  const browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(4500);
  const shot = async name => {
    if (process.env.WF_SCREENSHOTS) await page.screenshot({ path: process.env.WF_SCREENSHOTS + "/" + name + ".png" });
  };
  return { ...env, page, shot };
}

test("Half screen leads with a verifiable goal and reason before the first issue", async t => {
  const { page, shot, ghBase, glBase } = await setup(t);
  for (const [url, project, reason] of [
    [ghBase, 1001, /目标\s*#100.*#142.*直接.*#126.*间接.*#141/s],
    ...hasPrivateGitLab ? [[glBase, 2390, /#115.*直接.*#118.*间接.*7 项/s]] : [],
  ]) {
    await page.goto(url + "/?project=" + project + "&view=billboard");
    await page.waitForSelector("body[data-app-ready] .record");
    await shot("list-" + project);
    const measurement = await page.locator(".record").first().evaluate(row => {
      const top = row.getBoundingClientRect().top;
      const controls = [...document.querySelectorAll("button,a[href],summary,select,input")].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width && r.height && r.bottom <= top + .5 && r.top >= 0 && !el.disabled && !el.closest("[inert]") &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      return { top, controls: controls.length };
    });
    t.diagnostic(JSON.stringify({ project, ...measurement }));
    assert.ok(measurement.top <= 240 && measurement.controls <= 12);
    await page.click(".project-overview > summary");
    assert.match(await page.innerText(".board-focus"), reason);
    await page.click(".board-focus");
    await page.getByRole("button", { name: "项目全景" }).click();
    await page.waitForSelector('.star-map-shell[data-mode="path"]');
  }
});

test("Search keeps a one-line footer and reaches the first match without waiting through the debounce", async t => {
  const { page, shot, ghBase } = await setup(t);
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  await page.keyboard.press("Control+k");
  await page.fill("#actionQuery", "141");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.waitForSelector('[data-row-open="141"]');
  await shot("keyboard");
  assert.equal(await page.locator('[data-row-open="141"]').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  await page.waitForSelector(".p-reader-copy");
  await page.keyboard.press("Escape");
  await page.click("#clearFiltersBtn");
  await page.click(".project-overview > summary");
  await page.waitForSelector(".board-focus");
  assert.ok((await page.locator("footer#footer").boundingBox()).height <= 46);
  await page.click(".project-overview > summary");
  await page.click('[data-preset-tag="wayfinder:task"]');
  await page.waitForSelector("#chips .chip");
  await shot("tags");
});

test("The reader keeps project and number in view, prioritizes text and exposes freshness and handoff", async t => {
  const { page, shot, ghBase } = await setup(t);
  for (const width of [760, 375, 480, 640, 820, 999, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(ghBase + "/?project=1001&show=126");
    await page.waitForSelector(".p-reader-copy");
    const status = page.locator(".resource-state-strip");
    const body = await page.locator(".p-reader-copy").first().boundingBox();
    await shot("read-" + width);
    await page.getByRole("tab", { name: "备注与操作" }).click();
    await status.waitFor();
    const stamps = await status.innerText();
    await page.click('[data-reader-tab="comments"]');
    await page.waitForSelector(".p-comment");
    await shot("discussion-" + width);
    const header = await page.innerText(".reader-header");
    await page.click('[data-reader-tab="prompt"]');
    const copy = page.getByRole("button", { name: "复制 prompt" });
    const bounds = await copy.boundingBox();
    await shot("handoff-" + width);
    t.diagnostic(JSON.stringify({ width, bodyY: body.y, copyY: bounds.y, stamps }));
    assert.match(header, /parking-agents/);
    assert.match(await page.locator("#readerProject").getAttribute("title"), /parkth1026\/parking-agents/);
    assert.match(header, /#126/);
    assert.ok(body.y <= 640);
    assert.equal((stamps.match(/\d\d:\d\d/g) ?? []).length, 1);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 850);
    assert.equal(await copy.evaluate(el => el === document.activeElement), true);
  }
});

test("A five-issue reading trail restores the exact origin and provides a keyboard handoff", async t => {
  const { page, shot, ghBase } = await setup(t);
  await page.goto(ghBase + "/?project=1001&show=126");
  await page.waitForSelector("#reader[open] .p-reader-copy");
  for (const iid of [136, 139, 138, 125]) {
    if (iid !== 125) await page.getByRole("tab", { name: "关系依据" }).click();
    const control = page.locator(
      `#reader [data-nav-open="${iid}"], #reader [data-header-blocker="${iid}"], #reader [data-header-blocks="${iid}"], #reader [data-md-issue="${iid}"]`
    ).filter({ visible: true }).first();
    await control.click();
    await page.waitForSelector(`#readerBody[data-content-key$=":${iid}"] .p-body-card`);
    await shot("step-" + iid);
  }
  for (const [iid, target] of [[138, 125], [139, 138], [136, 139], [126, 136]]) {
    await page.keyboard.press("Escape");
    const section = iid === 138 ? "正文" : "关系依据";
    await page.getByRole("tab", { name: section, selected: true }).waitFor();
    await page.waitForSelector(`#readerBody[data-content-key$=":${iid}"] :focus`);
    const current = await page.evaluate(() => {
      const el = document.activeElement;
      const r = el.getBoundingClientRect();
      return { text: el.innerText, visible: el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)) };
    });
    t.diagnostic(JSON.stringify({ iid, ...current }));
    assert.ok(current.visible);
    assert.ok(current.text.includes("#" + target));
  }
  await page.keyboard.press("h");
  const prompt = await page.locator(".prompt-text").inputValue();
  assert.match(prompt, /目标：#126 /);
  assert.match(prompt, /#142 blocks #126 · /);
  assert.equal(await page.locator(":focus").textContent(), "复制 prompt");
});

test("Seven widths keep list controls visible, apply reading scale and recover a foreign URL search", async t => {
  const { page, shot, ghBase } = await setup(t);
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector(".record");
  for (const width of [375, 480, 640, 760, 820, 999, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await shot("board-" + width);
    await page.click(".project-overview > summary");
    await page.waitForSelector(".board-focus");
    const bad = await page.evaluate(() => [...document.querySelectorAll("#workhead, .board-focus, #query, #workhead button[data-view], #worknav button[data-view], .record:first-child, #footer button, #filtersButton, #tagPopoverSummary")].filter(el => {
      const r = el.getBoundingClientRect();
      if (!r.width && (el.closest("#worknav,#navmini") || el.id === "repository")) return false;
      return r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight || !r.width || el.scrollWidth > el.clientWidth + 1;
    }).map(el => el.id || el.className || el.innerText));
    assert.deepEqual(bad, [], "width " + width);
    for (const name of ["事项", "星图", "parking-agents"]) {
      await page.getByRole("button", { name, exact: true }).first().waitFor();
    }
    await page.click(".project-overview > summary");
  }
  await page.setViewportSize({width:760, height:850});
  const titleSize = () => page.locator("[data-row-open]").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const initial = await titleSize();
  await page.click("#settingsButton");
  await page.getByRole("button", {name: "125%"}).click();
  await page.keyboard.press("Escape");
  assert.ok(await titleSize() >= initial * 1.24);
  await shot("scale-125");
  await page.fill("#query", "https://github.com/parkth1026/workflow-lab/issues/171");
  await page.waitForSelector(".empty");
  await shot("foreign-link");
  assert.match(await page.innerText(".empty"), /项目|仓库/);
  await page.click("#clearFiltersBtn");
  await page.click("#expandBoard");
  await page.waitForSelector('[data-row-open="126"]');
});

test("While reading lower sections, offline warnings remain visible and reconnect keeps the issue", async t => {
  const { page, shot, ghBase } = await setup(t);
  await page.goto(ghBase + "/?project=1001&show=141");
  await page.waitForSelector("#reader .p-reader-copy");
  await page.getByRole("tab", { name: /^讨论/ }).click();
  await page.locator("#newCommentBody").focus();
  await page.context().setOffline(true);
  await page.waitForSelector('#updateBar[data-state="browser-offline"]', {state: "attached"});
  await shot("offline-reader");
  assert.match(await page.innerText("#reader .reader-header"), /离线.*写入/);
  await page.context().setOffline(false);
  await page.waitForFunction(() => !document.querySelector(".reader-header").innerText.includes("离线"));
  assert.match(await page.innerText("#readerTitle"), /#141/);
});
