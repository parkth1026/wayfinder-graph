import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";
import { injectExternalParent } from "./lib/fault-parent.mjs";
import { platformApi } from "../fixtures/index.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";
import { addAndSync } from "./lib/harness.mjs";
import { join, resolve } from "node:path";
import { HubServer } from "../hub/lib/server.ts";
import { Backend } from "../server/lib/api.ts";
import { identitiesDirPath, writeRegistrySync } from "../server/lib/registry.ts";

const viewport = { width: 760, height: 850 };
let browser, workspace;

before(async () => {
  browser = await chromium.launch({ channel: "chrome" });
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
  await page.getByRole("button", { name: "交接预览" }).click();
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
  await page.locator("#resultSummary").filter({ hasText: /^1 \// }).waitFor();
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
  const dataRoot = mkdtempSync(resolve("data/tmp/hub45-"));
  const hub = new HubServer({ dataRoot, packageRoot: process.cwd(), webRoot: resolve("hub/web"),
    serverEntry: resolve("server/index.ts"), productVersion: "1.3.0", log() {} });
  const dataDir = join(identitiesDirPath(dataRoot), "proxied");
  mkdirSync(dataDir, { recursive: true });
  const baseUrl = "http://127.0.0.1:" + workspace.ghMock.address().port;
  const config = {
    backendId: "proxied", source: { platform: "github", baseUrl, apiBase: baseUrl + "/" },
    trustProxy: { proxyToken: crypto.randomUUID() },
    auth: { adapter: "static-token", token: "gh-u2-test-token" },
  };
  writeFileSync(join(dataDir, "backend.json"), JSON.stringify(config));
  const backend = new Backend({ config, dataDir, webRoot: resolve("web"), portOverride: 0 });
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, serviceWorkers: "block" });
  t.after(async () => {
    await page.close();
    hub.stop();
    backend.stop();
    rmSync(dataRoot, { recursive: true, force: true });
  });
  await backend.start();
  await backend.authReady;
  const direct = join(identitiesDirPath(dataRoot), "direct");
  mkdirSync(direct);
  const directConfig = join(direct, "backend.json");
  writeFileSync(directConfig, "{}");
  const entries = [];
  for (const [backendId, dir, base] of [["proxied", dataDir, "http://127.0.0.1:" + backend.port], ["direct", direct, workspace.glBase]]) {
    const info = await (await fetch(base + "/api/backend")).json();
    entries.push({ backendId, dataDir: dir, platform: info.platform, host: info.source.host,
      identityId: info.identityId, identityUsername: info.identityUsername, pid: process.pid, port: info.listen.port });
  }
  writeRegistrySync(dataRoot, { backends: entries });
  const pinned = process.env.GRAPH_HUB_PORT;
  try {
    process.env.GRAPH_HUB_PORT = "0";
    await hub.bind();
  } finally {
    if (pinned == null) delete process.env.GRAPH_HUB_PORT;
    else process.env.GRAPH_HUB_PORT = pinned;
  }
  page.setDefaultTimeout(6000);
  await page.goto("http://127.0.0.1:" + hub.port + "/c/proxied/");
  await page.waitForSelector("body[data-app-ready]");
  return { page, directConfig };
}

test("Hub opens a direct-only connection without starting it", async t => {
  const { page } = await openHub(t);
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
  writeFileSync(directConfig, JSON.stringify({ trustProxy: { proxyToken: crypto.randomUUID() } }));
  await page.click("#connectionButton");
  const direct = page.locator('[data-backend-id="direct"] button');
  await direct.waitFor();
  writeFileSync(directConfig, "{}");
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
