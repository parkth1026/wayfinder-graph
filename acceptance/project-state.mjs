import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";
import { injectExternalParent } from "./lib/fault-parent.mjs";
import { platformApi } from "../fixtures/index.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";
import { addAndSync } from "./lib/harness.mjs";
import { join } from "node:path";

const viewport = { width: 760, height: 850 };
let browser, workspace;

before(async () => {
  browser = await launchBrowser();
  workspace = await startReviewWorkspace({ isolatedWriteTest: false });
});

after(async () => {
  await browser?.close();
  await workspace?.close();
});

async function open(t, route, options = {}) {
  const page = await browser.newPage({ viewport, serviceWorkers: "block", ...options });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.goto(workspace.ghBase + route);
  await page.waitForSelector("body[data-app-ready] .record", { state: "attached" });
  return page;
}

async function chooseProject(page, name) {
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: name }).click();
}

async function pauseRequest(t, page, url) {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const requested = page.waitForRequest(url);
  await page.route(url, async route => {
    await gate.promise;
    await route.continue().catch(() => {});
  }, { times: 1 });
  return { requested, release: gate.resolve };
}

test("switch isolates same-number rows while the new project is pending", async t => {
  const page = await open(t, "/?project=1002&view=billboard");
  const previous = page.locator('[data-row-open="171"]');
  await previous.waitFor();
  const gate = await pauseRequest(t, page, "**/projects/1001/billboard*");
  await chooseProject(page, "parking-agents");
  await gate.requested;
  assert.equal(await previous.count(), 0);
  assert.doesNotMatch(await page.innerText("#resultSummary"), /3 \/ 3/);
  assert.equal(await page.locator("#workflowFilterWrap").isVisible(), false);
  gate.release();
  await page.locator("#resultSummary").filter({ hasText: /^47 \/ 101/ }).waitFor();
  await previous.click();
  await page.getByRole("button", { name: "查看原链接 parking-agents #171" }).click();
  await page.waitForSelector('#reader[open] a[href="https://github.com/parkth1026/parking-agents/issues/171"]');
});

test("external parent handoff keeps the upstream repository and number", async t => {
  const env = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => env.close());
  const { child, outside, repository_url } = injectExternalParent(env);
  const page = await browser.newPage({ viewport, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const reader = env.ghBase + "/api/v2/projects/1001/issues/" + child.iid;
  for (let n = 0; ; n++) {
    const response = await page.request.get(reader);
    assert.equal(response.status(), 200);
    if (!(await response.json()).refreshHandle) break;
    assert.ok(n < 50, "parent refresh did not settle");
    await page.waitForTimeout(30);
  }
  await page.goto(env.ghBase + "/?project=1001&show=" + child.iid);
  await page.getByRole("button", { name: "交接预览", exact: true })
    .or(page.getByRole("tab", { name: "交接给 Agent", exact: true })).click();
  const prompt = await page.inputValue(".prompt-text");
  assert.ok(prompt.includes(repository_url + "#" + outside.number));
  assert.match(prompt, /未收录|状态未知/);
  assert.doesNotMatch(prompt, /所属父单：#20 /);
});

test("preview deep link stays closed after Escape and reload", async t => {
  const page = await open(t, "/?project=1001&show=141");
  await page.waitForSelector("#reader[open] .reader-title-iid");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#reader[open]", { state: "hidden" });
  assert.equal(new URL(page.url()).searchParams.has("show"), false);
  await page.reload();
  await page.waitForSelector("body[data-app-ready] .record");
  assert.equal(await page.locator("#reader[open]").count(), 0);
});

test("history resets project references on back and forward", async t => {
  const page = await open(t, "/?project=1002&view=billboard");
  const checkReferences = async () => {
    await page.click('[data-row-open="171"]');
    await page.waitForSelector(".p-body-card");
    assert.equal(await page.locator('[data-md-issue="153"]').count(), 0);
    await page.keyboard.press("Escape");
  };
  await checkReferences();
  await chooseProject(page, "parking-agents");
  await page.locator("#resultSummary").filter({ hasText: /^47 \/ 101/ }).waitFor();
  await page.click('[data-filter-status="all"]');
  await page.locator("#resultSummary").filter({ hasText: /^101 \/ 101/ }).waitFor();
  await page.goBack();
  await page.locator("#resultSummary").filter({ hasText: /^3 \/ 3/ }).waitFor();
  await checkReferences();
  await page.goForward();
  await page.locator("#resultSummary").filter({ hasText: /^101 \/ 101/ }).waitFor();
});

async function isolatedGitLab(t, project, serviceWorkers = "allow", additional = []) {
  const datasets = platformApi.generateDatasets();
  const actor = datasets.users.find(u => u.username === "reviewer");
  const mock = await startMockGitLab(datasets);
  const dataDir = mkdtempSync("data/tmp/state45-");
  let backend;
  t.after(async () => {
    await backend?.stop();
    await mock.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  backend = await startBackend({
    sourceBaseUrl: mock.baseUrl, token: actor.token, dataDir,
    fullEvery: 1000, nodeArgs: process.execArgv.filter(v => v === "--experimental-strip-types"),
    env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0" },
  });
  await addAndSync(backend, mock, project);
  for (const path of additional) await addAndSync(backend, mock, path);
  const context = await browser.newContext({ viewport, serviceWorkers });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  t.after(() => context.close());
  const id = datasets.projects.find(p => p.path === project).id;
  await page.goto(backend.baseUrl + "/?project=" + id + "&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  return { page, mock, actor, id, datasets };
}

test("GitLab switch keeps the old #10 inert from the first frame through delayed delivery", async t => {
  const { page, datasets } = await isolatedGitLab(t, "team/alpha", "block", ["team/beta"]);
  const title = id => datasets.issues[id].find(row => row.iid === 10).title;
  const row = page.locator('[data-row-open="10"]');
  await page.fill("#query", "#10");
  await page.locator("#resultSummary").filter({ hasText: /^(?:命中 )?1 \// }).waitFor();
  assert.ok((await row.innerText()).includes(title(101)));
  const gate = await pauseRequest(t, page, "**/projects/102/billboard*");
  const requests = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (/\/issues\/10$/.test(path) || /\/commands$/.test(path)) requests.push(path);
  });
  await page.click("#repository");
  const beta = page.locator("#repositoryOptions .repo-choice").filter({ hasText: "team/beta" });
  await beta.evaluate(el => el.addEventListener("click", () => {
    window.firstFrame = new Promise(resolve => requestAnimationFrame(() => {
      const old = document.querySelector('[data-row-open="10"]');
      resolve(Boolean(old && !old.closest("[inert],[disabled]") && old.getClientRects().length));
    }));
  }, { once: true }));
  await beta.click();
  await gate.requested;
  const clickable = await page.evaluate(() => window.firstFrame);
  if (clickable) await row.click({ timeout: 350 });
  await page.waitForTimeout(500);
  gate.release();
  assert.deepEqual({ clickable, requests }, { clickable: false, requests: [] });
  await row.filter({ hasText: title(102) }).waitFor();
  assert.ok((await row.innerText()).includes(title(102)));
  await row.click();
  await page.waitForSelector("#reader[open] .p-body-card");
  assert.ok((await page.innerText("#readerTitle")).includes(title(102)));
  assert.equal(requests[0], "/api/v2/projects/102/issues/10");
  await page.keyboard.press("Escape");
  await page.goBack();
  await row.filter({ hasText: title(101) }).waitFor();
  assert.ok((await row.innerText()).includes(title(101)));
  await page.goForward();
  await row.filter({ hasText: title(102) }).waitFor();
  assert.ok((await row.innerText()).includes(title(102)));
});

test("pagination and camera survive graph filtering and history", async t => {
  const { page } = await isolatedGitLab(t, "scale/mega");
  const rows = page.locator(".record");
  await page.click("#loadMoreRows");
  assert.equal(await rows.count(), 200);
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector(".star-card");
  await page.fill("#query", "#100");
  await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="100"]');
  await page.click('[data-star-zoom="in"]');
  const camera = () => page.locator("#starStage").evaluate(el => el.style.transform);
  const before = await camera();
  await page.goBack();
  await page.waitForSelector(".record");
  assert.equal(await rows.count(), 200);
  await page.goForward();
  await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="100"]');
  assert.equal(await camera(), before);
});

test("search invalidates older rows and requests on input before debounce", async t => {
  const page = await open(t, "/?project=1001&view=billboard");
  const old = await pauseRequest(t, page, "**/billboard*");
  await page.fill("#query", "#141");
  await old.requested;
  const next = await pauseRequest(t, page, "**/billboard*");
  const pending = await page.evaluate(() => {
    const input = document.querySelector("#query");
    input.value = "#142";
    const start = performance.now();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return {
      rows: document.querySelectorAll(".record").length,
      status: document.querySelector("#resultSummary").innerText,
      elapsed: performance.now() - start,
    };
  });
  t.diagnostic(JSON.stringify(pending));
  assert.match(pending.status, /正在查询/);
  assert.equal(pending.rows, 0);
  assert.ok(pending.elapsed <= 100);
  old.release();
  await next.requested;
  assert.equal(await page.locator(".record").count(), 0);
  next.release();
  await page.waitForSelector('[data-row-open="142"]');
  assert.equal(await page.locator('[data-row-open="141"]').count(), 0);
});

test("clearing a keyword keeps closed status and AND matching", async t => {
  const page = await open(t, "/?project=1001&view=billboard");
  await page.click('[data-filter-status="closed"]');
  await page.locator("#resultSummary").filter({ hasText: /^54 \/ 101/ }).waitFor();
  await page.click("#tagPopoverSummary");
  await page.click("[data-tag-match=all]");
  await page.click("#tagPopoverSummary");
  await page.fill("#query", "#131");
  await page.waitForSelector('[data-row-open="131"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector(".record");
  assert.match(await page.innerText("#resultSummary"), /^54 \/ 101 项$/);
  assert.equal(await page.getAttribute("[data-tag-match=all]", "aria-pressed"), "true");
  await page.click("#clearFiltersBtn");
  await page.locator("#resultSummary").filter({ hasText: /^47 \/ 101/ }).waitFor();
  assert.equal(await page.getAttribute("[data-tag-match=any]", "aria-pressed"), "true");
});

async function revokeMembership(mock, actor, id) {
  const res = await fetch(mock.baseUrl + "/__control/setMembership", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: id, user: actor.username, member: false }),
  });
  assert.equal(res.ok, true);
}

for (const reopen of [false, true]) test("revoked membership removes cached rows even offline" +
  (reopen ? " after online reload" : " immediately"), async t => {
  const { page, actor, id, mock } = await isolatedGitLab(t, "team/alpha");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await page.waitForSelector("body[data-app-ready] .record");
  await revokeMembership(mock, actor, id);
  const sync = page.waitForResponse(r => r.url().endsWith("/sync"));
  await page.click("#syncButton");
  assert.equal((await sync).status(), 403);
  await page.waitForSelector("#mainContent .empty");
  const label = await page.innerText("#syncButton");
  if (reopen) {
    await page.reload();
    await page.waitForSelector("body[data-app-ready]");
    assert.equal(await page.locator(".record, #reader[open]").count(), 0);
  }
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForFunction(() => performance.now() >= 850);
  assert.equal(await page.evaluate(() => !navigator.onLine && Boolean(navigator.serviceWorker.controller)), true);
  assert.equal(await page.locator(".record").count(), 0);
  assert.equal(await page.locator("[data-offline-snapshot], #reader[open], .p-body-card").count(), 0);
  assert.doesNotMatch(label, /已同步/);
});

test("generation changes reject late reader data and prevent drafts", async t => {
  const previous = await fetch(workspace.ghBase + "/api/v2/projects/1001/issues/141");
  assert.ok(previous.ok);
  const body = await previous.text();
  workspace.reset(2);
  t.after(() => workspace.reset(1));
  const page = await open(t, "/?project=1001&view=billboard");
  await page.route("**/projects/1001/issues/141*", route => route.fulfill({ body, contentType: "application/json" }));
  await page.fill("#query", "#141");
  await page.click('[data-row-open="141"]');
  await page.waitForSelector(".p-body-card, .wf-alert-danger, #mainContent .empty");
  assert.equal(await page.locator(".p-body-card").count(), 0);
  assert.equal(await page.locator("[data-save-comment-draft]:enabled").count(), 0);
  assert.match(await page.innerText("body"), /授权|身份/);
});

test("offline reload cannot restore another generation's project", async t => {
  const page = await open(t, "/?project=1002&view=billboard", { serviceWorkers: "allow" });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  workspace.reset(2);
  t.after(() => workspace.reset(1));
  await page.goto(workspace.ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  await page.context().setOffline(true);
  await page.goto(workspace.ghBase + "/?project=1002&view=billboard");
  await page.waitForFunction(() => performance.now() >= 850);
  assert.equal(await page.locator(".record").count(), 0);
  await page.goto(workspace.ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector("body[data-offline-snapshot] .record");
  assert.equal(await page.locator("#mainContent").evaluate(el => el.inert), true);
});

test("deep link opens once and reuses the same revision when switching views", async t => {
  const page = await browser.newPage({ viewport, serviceWorkers: "block" });
  t.after(() => page.close());
  // Hold the subscription so the scheduler cannot advance the revision between views.
  const subscription = await pauseRequest(t, page, "**/api/events*");
  const calls = [];
  page.on("response", async response => {
    if (!/\/(billboard|star-map)\?/.test(response.url())) return;
    const { revision, serviceEpoch } = await response.json();
    t.diagnostic(JSON.stringify({ revision, serviceEpoch, route: new URL(response.url()).pathname }));
  });
  page.on("request", r => calls.push(new URL(r.url()).pathname));
  await page.goto(workspace.ghBase + "/?project=1001&show=141");
  await subscription.requested;
  await page.waitForSelector("body[data-app-ready] #newCommentBody", { state: "attached" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector(".star-map-shell");
  const counts = ["projects", "operations", "billboard", "star-map"].map(path =>
    calls.filter(call => call.endsWith("/" + path)).length);
  assert.deepEqual(counts, [1, 1, 1, 1]);
});

async function openHub(t) {
  const workspace = await startReviewWorkspace({ hub: true, directGitLab: true, isolatedWriteTest: false });
  t.after(workspace.close);
  const directConfig = join(workspace.glBackend.dataDir, "backend.json");
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.goto(workspace.ghEntry);
  await page.waitForSelector("body[data-app-ready]");
  return { page, directConfig, workspace };
}

test("Hub opens a direct-only connection without starting it", async t => {
  const { page, workspace } = await openHub(t);
  const starts = [];
  page.on("request", r => { if (r.url().endsWith("/connections/start")) starts.push(r.url()); });
  await page.click("#connectionButton");
  const direct = page.locator('[data-backend-id="direct"] button');
  assert.match(await direct.innerText(), /直连/);
  const opened = page.context().waitForEvent("page", { timeout: 5000 });
  await direct.click();
  const next = await opened;
  await next.waitForSelector("body[data-app-ready]");
  assert.equal(new URL(next.url()).origin, workspace.glBase);
  assert.equal(starts.length, 0);
});

test("Hub explains an entry that changed to direct-only before start", async t => {
  const { page, directConfig } = await openHub(t);
  const original = readFileSync(directConfig, "utf8");
  writeFileSync(directConfig, JSON.stringify({ ...JSON.parse(original), trustProxy: { proxyToken: crypto.randomUUID() } }));
  await page.click("#connectionButton");
  const direct = page.locator('[data-backend-id="direct"] button');
  await direct.waitFor();
  writeFileSync(directConfig, original);
  const response = page.waitForResponse(r => r.url().endsWith("/connections/start"));
  await direct.click();
  assert.equal((await response).status(), 409);
  await page.waitForFunction(() => document.querySelector("#connectionList").innerText.includes("直连"),
    null, { timeout: 1000 });
  assert.equal(await direct.isEnabled(), true);
});

test("keyboard search enters the first match instead of an ancestor", async t => {
  const page = await open(t, "/?project=1001&view=billboard");
  await page.keyboard.press("Control+k");
  await page.fill("#actionQuery", "141");
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-row-open="141"]');
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rowOpen), "141");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#reader[open] .reader-title-iid");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rowOpen), "141");
});

test("membership denial clears another tab's open reader and blocks cached rows", async t => {
  const { page, actor, id, mock } = await isolatedGitLab(t, "team/alpha", "block");
  const second = await page.context().newPage();
  await second.route("**/api/events*", route => route.abort());
  await second.goto(page.url() + "&show=10");
  await second.waitForSelector("#reader[open] .p-body-card");
  await second.waitForSelector("#newCommentBody", { state: "attached" });
  await second.route("**/api/**", route => route.abort());
  await page.bringToFront();
  await revokeMembership(mock, actor, id);
  await page.click("#syncButton");
  await page.waitForSelector("#mainContent .empty");
  await second.bringToFront();
  await second.waitForSelector("#mainContent .empty", { timeout: 1600 });
  assert.equal(await second.locator(".record, #reader[open], .p-body-card").count(), 0);
  assert.equal(await second.locator("#newIssueButton").isDisabled(), true);
});

test("offline browser recovers a deep link after the startup retry budget", async t => {
  const page = await open(t, "/?project=1002&view=billboard", { serviceWorkers: "allow" });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.clock.install();
  await page.context().setOffline(true);
  await page.goto(workspace.ghBase + "/?project=1002&view=billboard&show=171&state=all&sort=id");
  await page.waitForSelector("body[data-offline-snapshot] .record");
  await page.clock.fastForward(110000);
  await page.locator("#bootBar").filter({ hasText: /浏览器.*离线/ }).waitFor();
  assert.doesNotMatch(await page.innerText("body"), /请启动|未运行|未响应/);
  const filtered = page.waitForRequest(r => r.url().includes("/billboard?") && new URL(r.url()).searchParams.get("sort") === "id");
  await page.context().setOffline(false);
  await filtered;
  await page.locator("#reader[open] #trail").filter({ hasText: "#171" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("project"), "1002");
  assert.equal(new URL(page.url()).searchParams.get("state"), "all");
});

test("a definite backend error shows its reason", async t => {
  const page = await open(t, "/?project=1002&view=billboard");
  await page.route("**/api/backend", route => route.fulfill({ status: 409,
    json: { error: { code: "DIRECT_ONLY", message: "请从连接卡片直连打开" } } }));
  await page.reload();
  await page.locator("#bootBar").filter({ hasText: "请从连接卡片直连打开" }).waitFor();
  assert.equal(await page.locator(".record").count(), 0);
});

test("loopback remains readable when only the browser offline hint is set", async t => {
  const page = await open(t, "/?project=1002&view=billboard");
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.reload();
  await page.locator("body[data-app-ready] .record").first().waitFor();
  assert.equal(await page.locator("#bootBar").isVisible(), false);
  assert.equal(await page.locator("body[data-offline-snapshot]").count(), 0);
});

for (const available of [true, false]) test("startup distinguishes health availability " + available, async t => {
  const page = await open(t, "/?project=1002&view=billboard");
  await page.clock.install();
  await page.route("**/api/health", r => available
    ? r.fulfill({ json: { ok: true, identityVerified: false } }) : r.abort());
  await page.route("**/api/backend", r => r.abort());
  const probe = page.waitForEvent(available ? "response" : "requestfailed", r => r.url().endsWith("/api/health"));
  await page.reload();
  await page.clock.fastForward(3000);
  await probe;
  const bar = page.locator("#bootBar");
  if (available) {
    await bar.filter({ hasText: /启动中/ }).waitFor();
  } else {
    await page.locator('#bootBar[data-kind="timeout"]').waitFor();
    assert.doesNotMatch(await bar.innerText(), /启动中/);
    await page.clock.fastForward(16000);
    await bar.filter({ hasText: /本机服务未响应/ }).waitFor();
    assert.match(await bar.innerText(), /--diagnose/);
  }
});
const shell = ["worknav", "workhead", "projectFilters", "footer"];

for (const width of [760, 1440]) test("snapshot preserves layout and blocks input through project lookup " + width, async t => {
  const page = await open(t, "/?project=1002&view=billboard", { viewport: { width, height: 850 } });
  const visible = () => Promise.all(shell.map(id => page.locator("#" + id).isVisible()));
  const normal = await visible();
  const backend = await pauseRequest(t, page, "**/api/backend");
  const projects = await pauseRequest(t, page, "**/api/projects");
  await page.reload();
  await backend.requested;
  await page.waitForSelector("body[data-offline-snapshot] .record");
  assert.deepEqual(await visible(), normal);
  const calls = [];
  page.on("request", r => { if (r.url().includes("/api/")) calls.push(r.url()); });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  for (const id of [...shell, "mainContent"]) {
    const area = page.locator("#" + id);
    assert.ok(await area.evaluate(el => el.inert));
    const button = area.locator("button:visible").first();
    const target = await button.count() ? await button.boundingBox() : null;
    if (target) await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  }
  assert.deepEqual(calls, []);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  backend.release();
  await projects.requested;
  assert.deepEqual(await visible(), shell.map(() => false));
  assert.equal(await page.locator(".record").count(), 0);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  assert.equal(calls.some(url => url.includes("/api/events?")), false);
  projects.release();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").first().waitFor();
  assert.deepEqual(await visible(), normal);
});

for (const fault of ["transient", "persistent", "direct"]) test("Hub startup " + fault, async t => {
  const { page, workspace: hub } = await openHub(t);
  const server = hub.ghBackend.server;
  const emit = server.emit;
  let unavailable = false;
  t.mock.method(server, "emit", function (event, ...args) {
    if (unavailable && event === "request" && args[0].url === "/api/health") {
      args[0].socket.destroy();
      return true;
    }
    return emit.call(this, event, ...args);
  });
  let reads = 0, starts = 0, checks = 0;
  page.on("request", r => {
    if (r.url().endsWith("/connections/start")) starts++;
    if (r.url().endsWith("/status")) checks++;
  });
  await page.route("**/api/backend", async route => {
    if (++reads > 1) return route.continue();
    unavailable = fault !== "direct";
    const url = fault === "direct" ? hub.hubBase + "/c/" + hub.glBackend.backendId + "/api/backend" : route.request().url();
    const response = await route.fetch({ url });
    unavailable = fault === "persistent";
    const { error } = await response.json();
    console.log(fault, response.status(), error.code, error.retryable);
    assert.deepEqual([response.status(), error.code, error.retryable],
      fault === "direct" ? [409, "DIRECT_ONLY", false] : [502, "BACKEND_UNREACHABLE", true]);
    await route.fulfill({ response });
  });
  await page.goto(hub.ghEntry + "?project=1002&view=billboard");
  await page.waitForSelector("body[data-app-ready]");
  if (fault === "transient") assert.ok(await page.locator(".record").count());
  else assert.match(await page.innerText("#bootBar"), fault === "direct" ? /直连/ : /已停止/);
  assert.equal(reads, fault === "transient" ? 2 : 1);
  assert.equal(checks, fault === "direct" ? 0 : 1);
  assert.equal(starts, 0);
});

test("snapshot hides the cached shell when another tab invalidates the identity", async t => {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(workspace.ghBase + "/?project=1002&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  const other = await context.newPage();
  await other.goto(workspace.ghBase + "/api/health");
  const backend = await pauseRequest(t, page, "**/api/backend");
  await page.reload();
  await backend.requested;
  await page.waitForSelector("body[data-offline-snapshot] .record");
  await other.evaluate(() => localStorage.clear());
  await page.waitForSelector("#mainContent .empty");
  assert.equal(await page.locator(".record").count(), 0);
  for (const id of shell) assert.equal(await page.locator("#" + id).isVisible(), false);
  backend.release();
  await page.waitForSelector("body[data-app-ready]");
});

test("Hub snapshot stays idle until manual reconnect when the offline hint persists", async t => {
  const { page, workspace: hub } = await openHub(t);
  await page.goto(hub.ghEntry + "?project=1002&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  await page.clock.install();
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.route("**/api/backend", route => route.abort(), { times: 1 });
  await page.reload();
  await page.waitForSelector("body[data-offline-snapshot] .record");
  const calls = [];
  page.on("request", r => { if (r.url().includes("/api/")) calls.push(new URL(r.url()).pathname); });
  await page.clock.fastForward(110000);
  await page.locator("#bootBar").filter({ hasText: /浏览器.*离线/ }).waitFor();
  assert.deepEqual(calls, []);
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await page.waitForSelector("body[data-app-ready] .record");
  assert.equal(await page.locator("body[data-offline-snapshot]").count(), 0);
});
