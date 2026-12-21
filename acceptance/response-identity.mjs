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
  const context = await browser.newContext({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  const unexpected = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(unexpected, []);
  });
  await context.route("**/*", route => {
    const request = route.request();
    if ([workspace.ghBase, workspace.glBase].includes(new URL(request.url()).origin) &&
        request.method() === "GET") return route.continue();
    unexpected.push(request.method() + " " + request.url());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  return page;
}

async function checkReader(t, project, iid, alter) {
  const page = await openPage(t);
  const api = workspace.ghBase + "/api/v2/projects/" + project + "/issues/" + iid;
  const url = workspace.ghBase + "/?project=" + project + "&issue=" + iid;
  await page.route(api, async route => {
    const response = await route.fetch();
    const json = await response.json();
    alter(json);
    await route.fulfill({ response, json });
  }, { times: 1 });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#resultSummary")?.textContent.includes("项目不可读取") ||
    document.querySelector("#newCommentBody"));
  assert.deepEqual(await page.locator(".reader-title-iid, #newCommentBody").evaluateAll(
    nodes => nodes.map(node => node.getAttribute("aria-label") || node.textContent)), []);
  assert.equal(await page.locator("#reader[open], .p-body-card, [data-save-comment-draft], .handoff-actions, #readerTabs button").count(), 0);
  assert.match(await page.locator("#mainContent").innerText(), /重新加载/);
  await page.goto(url);
  await page.locator("#reader[open] .p-body-card").waitFor();
  assert.equal(await page.locator(".reader-title-iid").textContent(), "#" + iid);
  assert.equal(await page.locator("#newCommentBody").getAttribute("aria-label"), "给 #" + iid + " 写评论");
  await page.getByRole("button", { name: "交接预览" }).click();
  await page.locator(".handoff-actions button").first().waitFor();
}

test("Reader refuses another Issue inside a matching envelope and recovers on reload", async t => {
  const other = await (await fetch(workspace.ghBase + "/api/v2/projects/1001/issues/142")).json();
  await checkReader(t, 1001, 141, json => { json.data = other.data; });
});

test("Reader rejects the same Issue number from a different project", async t => {
  const other = await (await fetch(workspace.ghBase + "/api/v2/projects/1002/issues/171")).json();
  assert.equal(other.data.issue.iid, 171);
  await checkReader(t, 1001, 171, json => { json.data = other.data; });
});

test("Reader refuses navigation pointing to another Issue", async t => {
  await checkReader(t, 1002, 171, json => { json.data.navigation.issueIid++; });
});

for (const [field, alter] of Object.entries({
  binding: json => { json.backendId += "-changed"; },
  account: json => { json.identityId += "-changed"; },
  platform: json => { json.platform = "gitlab"; },
  generation: json => { json.accessContext.authGeneration++; },
  resource: json => { json.resourceKey += "0"; },
  project: json => { json.projectId = "1002"; },
  "missing issue": json => { delete json.data.issue; },
  "missing projection identity": json => { delete json.data.projectId; },
  "same number, different issue project": json => { json.data.issue.projectId = "1002"; },
})) {
  test("Reader refuses inconsistent " + field, t => checkReader(t, 1001, 141, alter));
}

for (const view of ["billboard", "star-map"]) {
  for (const field of ["data", "resourceKey"]) {
    test(view + " rejects a different project's " + field + " inside a matching envelope", async t => {
      const page = await openPage(t);
      const other = await (await fetch(workspace.ghBase + "/api/v2/projects/1002/" + view)).json();
      await page.route("**/api/v2/projects/1001/" + view + "*", async route => {
        const response = await route.fetch();
        const json = await response.json();
        json[field] = other[field];
        await route.fulfill({ response, json });
      }, { times: 1 });
      const url = workspace.ghBase + "/?project=1001" + (view === "star-map" ? "&view=graph" : "&view=billboard");
      const content = page.locator(".record, .star-map-shell, .wfgraph");
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector("#resultSummary")?.textContent.includes("项目不可读取") ||
        document.querySelector(".record, .star-map-shell, .wfgraph"));
      assert.equal(await content.count(), 0);
      assert.match(await page.locator("#mainContent").innerText(), /重新加载/);
      await page.goto(url);
      await content.first().waitFor();
    });
  }
}

test("An old backend without projection identity requires an update and restart, then a reload restores access", async t => {
  const page = await openPage(t);
  const url = workspace.ghBase + "/?project=1001&issue=141";
  await page.route("**/api/v2/projects/1001/billboard*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.data.projectId;
    await route.fulfill({ response, json });
  }, { times: 1 });
  await page.goto(url);
  await page.getByText("项目不可读取", { exact: true }).waitFor();
  assert.match(await page.locator("#mainContent").innerText(), /更新.*重启.*连接.*重新加载/);
  assert.equal(await page.locator(".record, #reader[open], #newCommentBody").count(), 0);
  await page.goto(url);
  await page.locator("#reader[open] .p-body-card").waitFor();
});

async function openHub(t) {
  const page = await openPage(t);
  const { bindingId, platform, principalId, host } = workspace.glBackend.currentAccessContext();
  const card = { connectionId: bindingId, platform, host, identityId: principalId, running: false, entry: null };
  const home = workspace.ghBase + "/hub/";
  const list = workspace.ghBase + "/api/hub/connections";
  await page.route(home + "*", route => {
    const asset = new URL(route.request().url()).pathname.split("/").pop() || "index.html";
    return route.fulfill({ path: "hub/web/" + asset });
  });
  await page.route(list, route => route.fulfill({ json: { connections: [card] } }));
  return { page, card, home, list };
}

test("Hub guides stopped direct connections and opens only the running loopback entry after restart", async t => {
  const { page, card, home } = await openHub(t);
  card.directOnly = true;
  await page.goto(home);
  const info = page.locator("[data-card]");
  const direct = info.locator('[data-act="direct"]');
  assert.match(await info.innerText(), /请先从本机启动/);
  assert.equal(await info.locator("button:enabled").count(), 0);
  card.entry = workspace.glBase + "/";
  await page.reload();
  await info.waitFor();
  assert.equal(await direct.count(), 0, "a stale port is not usable");
  card.running = true;
  card.entry = "https://example.invalid/";
  await page.reload();
  await info.waitFor();
  assert.equal(await direct.count(), 0, "an external entry is not usable");
  card.entry = workspace.glBase + "/";
  const opened = page.context().waitForEvent("page");
  await direct.click();
  const target = await opened;
  await target.waitForURL(card.entry);
  assert.equal(await target.evaluate(() => window.opener), null);
});

test("Hub rejects the wrong connection on start and enters the selected one on retry", async t => {
  const { page, card, home, list } = await openHub(t);
  const other = workspace.ghBackend.currentAccessContext().bindingId;
  const entry = "/c/" + card.connectionId + "/";
  const result = { connectionId: other, entry: "/c/" + other + "/", status: "ready" };
  await page.route(list + "/start", route => route.fulfill({ json: result }));
  await page.route("**/c/*/", route => route.fulfill({ body: "ready" }));
  await page.goto(home);
  const start = page.locator('[data-act="start"]');
  const outcome = Promise.race([
    page.waitForEvent("dialog").then(async dialog => {
      const message = dialog.message();
      await dialog.dismiss();
      return message;
    }),
    page.waitForEvent("framenavigated").then(frame => frame.url()),
  ]);
  await start.click();
  assert.match(await outcome, /连接地址不匹配/);
  assert.equal(page.url(), home);
  result.connectionId = card.connectionId;
  result.entry = entry;
  await start.click();
  await page.waitForURL(workspace.ghBase + entry);
});

test("Hub stays on the connection screen if registration returns no entry", async t => {
  const { page, home, card, list } = await openHub(t);
  await page.route(list + "/detect", route => route.fulfill({
    json: { next: "start", slots: [{ slotTarget: card.connectionId, account: card.identityId }] },
  }));
  await page.route(list, route => route.request().method() === "POST"
    ? route.fulfill({ json: { connectionId: card.connectionId, entry: null, status: "error" } })
    : route.fallback());
  await page.goto(home);
  await page.locator("#originInput").fill(workspace.glBase);
  await page.locator("#detectBtn").click();
  const failed = page.waitForEvent("dialog").then(async dialog => {
    const message = dialog.message();
    await dialog.dismiss();
    return message;
  });
  await page.locator('[data-act="register"]').click();
  assert.match(await failed, /尚未启动/);
  assert.equal(page.url(), home);
  assert.equal(await page.locator("#startingCard").isVisible(), false);
});
