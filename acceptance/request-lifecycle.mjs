import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

let browser, workspace;
before(async () => {
  browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions });
  workspace = await startReviewWorkspace({ isolatedWriteTest: false });
});
after(async () => {
  await browser?.close();
  await workspace?.close();
});

async function openPage(t) {
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  return page;
}

test("a closed preview cannot overwrite a newer Issue when reopened", async t => {
  const page = await openPage(t);
  const store = workspace.ghBackend.store("1002");
  t.after(() => workspace.reset());
  const url = workspace.ghBase + "/api/v2/projects/1002/issues/171";
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route(url, async route => {
    const response = await route.fetch();
    held.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.goto(workspace.ghBase + "/?project=1002&view=billboard");
  const row = page.locator('[data-row-open="171"]');
  const title = page.locator("#reader[open] .reader-title-text");
  const close = async () => {
    await page.keyboard.press("Escape");
    await page.locator("#reader[open]").waitFor({ state: "hidden" });
  };
  const first = page.waitForRequest(url);
  await row.click();
  const request = await first;
  const old = await held.promise;
  await close();

  const updated = old.data.issue.title + " (rev 2)";
  store.issue(171).title = updated;
  store.data.revision++;
  store.persist();
  await row.click();
  assert.equal(await title.textContent(), updated);
  release.resolve();
  const late = await request.response();
  if (late) await late.finished();
  await close();
  await row.click();
  assert.equal(await title.textContent(), updated, "reopening must not resurrect the old response");
  assert.ok(request.failure(), "closing the preview should cancel its pending detail request");
});

async function openHub(t, autoEnter = false) {
  const page = await openPage(t);
  const { bindingId, platform, principalId, host } = workspace.ghBackend.currentAccessContext();
  const list = workspace.ghBase + "/api/hub/connections";
  const card = { connectionId: bindingId, platform, host, identityId: principalId, running: false, autoEnter };
  const home = workspace.ghBase + "/hub/";
  await page.route(home + "*", route => {
    const asset = new URL(route.request().url()).pathname.split("/").pop() || "index.html";
    return route.fulfill({ path: "hub/web/" + asset });
  });
  await page.route(list, route => route.fulfill({ json: { connections: [card] } }));
  await page.route(list + "/start", route => route.fulfill({
    status: 409, json: { error: { message: "连接暂不可用" } },
  }));
  return { page, home, list };
}

test("Hub retries leave no animation timers after a failed start", async t => {
  const { page, home, list } = await openHub(t);
  await page.addInitScript(() => {
    const active = new Set();
    const start = window.setInterval, stop = window.clearInterval;
    window.setInterval = (...args) => {
      const timer = start(...args);
      active.add(timer);
      return timer;
    };
    window.clearInterval = timer => {
      active.delete(timer);
      stop(timer);
    };
    window.intervalCount = () => active.size;
  });
  await page.goto(home);
  const start = page.locator('[data-act="start"]');
  await start.waitFor();
  const baseline = await page.evaluate(() => window.intervalCount());
  for (let i = 0; i < 3; i++) {
    const failure = page.waitForEvent("dialog").then(async dialog => {
      const message = dialog.message();
      await dialog.dismiss();
      return message;
    });
    const retry = page.waitForResponse(list);
    await start.click();
    assert.match(await failure, /连接暂不可用/);
    await retry;
    await page.locator("#startingCard").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.intervalCount()), baseline);
  }
});

test("Hub decides auto-entry from the same connection list it displays", async t => {
  const { page, home, list } = await openHub(t, true);
  const calls = [];
  page.on("request", request => {
    if (request.url().startsWith(list)) calls.push(request.url());
  });
  const failure = page.waitForEvent("dialog");
  await page.goto(home);
  const dialog = await failure;
  const boot = calls.slice();
  await dialog.dismiss();
  assert.deepEqual(boot, [list, list + "/start"]);
  await page.locator('[data-act="start"]').waitFor();
});
