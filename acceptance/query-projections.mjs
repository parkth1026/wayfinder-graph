import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { platformApi } from "../fixtures/index.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";
import { addAndSync } from "./lib/harness.mjs";

async function workspace(t) {
  const review = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => review.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(7000);
  return { ...review, page };
}

test("Nested goals count all descendants on Billboard and Graph", async t => {
  const { ghBackend, ghBase, page } = await workspace(t);
  const store = ghBackend.store("1001");
  store.issue(15).nativeParent = 100;
  store.issue(100).nativeChildren.push(15);
  store.persist();
  const api = async path => (await (await fetch(ghBase + "/api/v2/projects/1001/" + path)).json()).data;
  const board = await api("billboard");
  const stars = await api("star-map");
  const { progress } = board.nodes.find(n => n.iid === 100).decision;
  assert.deepEqual([progress.closed, progress.total, progress.blocked], [11, 37, 7]);
  await page.goto(ghBase + "/?project=1001&view=billboard");
  assert.match(await page.locator('.record[data-iid="100"] .board-progress').innerText(), /11\s*\/\s*37/);
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.click('button[data-star-mode="goals"]');
  const label = await page.locator('.star-card[data-goal="100"]').innerText();
  assert.match(label, /11\s*\/\s*37.*7 受阻/);
  assert.deepEqual(stars.nodes.find(n => n.iid === 100).progress, progress);
});

test("Closed issues retain their labels without asking for a decision", async t => {
  const { ghBase, page } = await workspace(t);
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.click('[data-filter-status="closed"]');
  const row = await page.locator('.record[data-iid="131"]').innerText();
  assert.match(row, /已关闭/);
  assert.match(row, /ready-for-human/);
  assert.doesNotMatch(row, /待决策/);
  const result = await fetch(ghBase + "/api/v2/projects/1001/billboard?status=closed&q=131");
  assert.equal((await result.json()).data.nodes.find(n => n.iid === 131).decision.human, false);
});

test("Handoff includes third-hop impact and platform evidence for every step", { skip: !hasPrivateGitLab }, async t => {
  const { glBase, page } = await workspace(t);
  await page.goto(glBase + "/?project=2390&show=115");
  await page.click('[data-reader-tab="prompt"]');
  const text = await page.locator(".prompt-text").inputValue();
  assert.ok(text.includes("#115 → #118 → #122 → #124"), "missing three-hop route");
  assert.ok(text.includes("影响 7 项"), "scope should agree with Graph");
  for (const [from, to] of [[115, 118], [118, 122], [122, 124]]) {
    const line = text.split("\n").find(s => s.startsWith(`#${from} blocks #${to} · `));
    assert.ok(line && /正文 Blocked by|GitLab 原生/.test(line), `missing ${from} → ${to} source`);
  }
});

async function capacity(t, additional = []) {
  mkdirSync("data/tmp", { recursive: true });
  const dataDir = mkdtempSync(join(process.cwd(), "data/tmp", "capacity-"));
  const mock = await startMockGitLab(platformApi.generateDatasets());
  let backend, browser;
  t.after(async () => {
    await browser?.close();
    await backend?.stop();
    await mock.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  backend = await startBackend({
    sourceBaseUrl: mock.baseUrl, token: "token-reviewer-fixed", dataDir,
    backendId: "projection-test", fullEvery: 1000,
    env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0" },
  });
  const { sync } = await addAndSync(backend, mock, "scale/mega");
  assert.equal(sync.json.summary.total, 10000);
  for (const path of additional) await addAndSync(backend, mock, path);
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  return { page, base: backend.baseUrl };
}

test("10k focus only transfers the filtered path, ancestors and direct evidence", async t => {
  const { page, base } = await capacity(t);
  const requests = [];
  page.on("request", r => requests.push(new URL(r.url()).pathname));
  await page.goto(base + "/?project=104&view=graph");
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector('.star-card[data-goal="1"]');
  const graph = page.waitForResponse(r => r.url().includes("/star-map?") && new URL(r.url()).searchParams.get("q") === "#100");
  const start = performance.now();
  await page.fill("#query", "#100");
  await page.waitForSelector('.context-node[data-iid="494"]');
  const body = await (await graph).body();
  const { data } = JSON.parse(body);
  const ids = [...data.nodes, ...data.contextNodes].map(n => n.iid).sort((a, b) => a - b);
  const boardCalls = requests.filter(path => path.endsWith("/billboard")).length;
  t.diagnostic(JSON.stringify({ focusMs: Math.round(performance.now() - start), bytes: body.length, boardCalls, nodes: ids.length }));
  assert.equal(ids.length, 4);
  assert.deepEqual(ids, [1, 99, 100, 494]);
  assert.equal(boardCalls, 0);
  for (const from of [99, 494]) {
    assert.ok(data.contextEdges.some(edge => edge.from === from && edge.to === 100 && edge.evidence));
  }
  assert.ok(body.length < 16000);
});

test("Alternating 20 focused queries on 10k issues reduces median latency after the cold read", async t => {
  const { base } = await capacity(t);
  const timings = [];
  for (let i = 0; i < 21; ++i) {
    const route = i % 2 ? "billboard" : "star-map";
    const start = performance.now();
    const response = await fetch(base + "/api/v2/projects/104/" + route + "?q=100");
    assert.deepEqual((await response.json()).data.matchingIids, [100]);
    timings.push(performance.now() - start);
  }
  const cold = timings.shift();
  timings.sort((a, b) => a - b);
  t.diagnostic(JSON.stringify({ cold, median: timings[9], p95: timings[18] }));
  assert.ok(timings[9] < cold / 4, "warm median should use a fraction of cold query time");
});

test("Reused filters reflect a new commit even if revision and timestamp are unchanged", async t => {
  const { ghBackend, ghBase, reset } = await workspace(t);
  const read = async (route) => (await (await fetch(ghBase + "/api/v2/projects/1001/" + route + "?q=100")).json());
  const first = await read("billboard");
  const store = ghBackend.store("1001");
  store.issue(15).nativeParent = 100;
  store.issue(100).nativeChildren.push(15);
  store.persist();
  const second = await read("star-map");
  assert.equal(first.revision, second.revision);
  assert.equal(first.resourceState.lastCheckedAt, second.resourceState.lastCheckedAt);
  assert.equal(first.data.nodes.find(n => n.iid === 100).decision.progress.total, 25);
  assert.equal(second.data.nodes.find(n => n.iid === 100).progress.total, 37);
  reset(2);
  const third = await read("star-map");
  assert.equal(third.accessContext.authGeneration, 2);
  assert.equal(third.data.nodes.find(n => n.iid === 100).progress.total, 25);
});

test("Loading and returning to a range keeps at most two batches of live rows", async t => {
  const { page, base } = await capacity(t);
  await page.goto(base + "/?project=104&view=billboard");
  await page.click("#loadMoreRows");
  const ids = () => page.locator(".record").evaluateAll(rows => rows.map(r => r.dataset.iid));
  const firstTwo = await ids();
  assert.equal(firstTwo.length, 200);
  await page.click("#loadMoreRows");
  const nextTwo = await ids();
  assert.equal(nextTwo.length, 200);
  assert.deepEqual(nextTwo.slice(0, 100), firstTwo.slice(100));
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector(".star-card");
  await page.goBack();
  await page.waitForSelector(".record");
  assert.deepEqual(await ids(), nextTwo);
  await page.click("#previousRows");
  assert.deepEqual(await ids(), firstTwo);
});

test("Expanding one goal preserves the other visible rows and keyboard focus", async t => {
  const { ghBase, page } = await workspace(t);
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector('.record[data-iid="100"]');
  const stable = await page.locator('.record:not([data-iid="100"])').last().elementHandle();
  const expand = page.locator('[data-toggle-expand="100"]');
  await expand.click();
  assert.equal(await stable.evaluate(row => row.isConnected), true);
  assert.equal(await expand.getAttribute("aria-expanded"), "true");
  assert.equal(await expand.evaluate(b => b === document.activeElement), true);
  await expand.click();
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  assert.equal(await stable.evaluate(row => row.isConnected), true);
});

test("Offline reading and handoff label cached data while the reader remains open", async t => {
  const { ghBase, page } = await workspace(t);
  await page.goto(ghBase + "/?project=1001&show=141");
  await page.getByRole("tab", { name: "备注与操作" }).click();
  await page.waitForSelector(".resource-state-strip");
  await page.click('[data-reader-tab="prompt"]');
  await page.waitForSelector(".prompt-text");
  await page.context().setOffline(true);
  await page.waitForSelector('#updateBar[data-state="browser-offline"]', { state: "attached" });
  assert.ok((await page.locator(".prompt-text").inputValue()).includes("离线快照"));
  await page.getByRole("tab", { name: "备注与操作" }).click();
  const strip = await page.locator(".resource-state-strip").innerText();
  assert.match(strip, /离线快照/);
  assert.doesNotMatch(strip, /已就绪/);
});

test("Project Graph mounts local rows and reveals more on pan", async t => {
  const { base, page } = await capacity(t);
  await page.goto(base + "/?project=104&view=graph");
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector('.star-card[data-goal="1"]');
  await page.click('[data-star-mode="issues"]');
  await page.waitForSelector(".star-node");
  const visible = () => page.locator(".atlas-issue").evaluateAll(nodes => nodes.map(el => el.dataset.iid));
  const ids = await visible();
  t.diagnostic("mounted before pan " + ids.length);
  assert.ok(ids.length > 0 && ids.length < 500);
  await page.focus("#starSky");
  for (let i = 0; i < 10; ++i) await page.keyboard.press("ArrowDown");
  const next = await visible();
  assert.ok(next.length > 0 && next.length < 500);
  assert.ok(next.some(id => !ids.includes(id)));
  await page.fill("#query", "#100");
  await page.waitForSelector('.context-node[data-iid="494"]');
});

test("Closed source has zero active impact without losing historical evidence", async t => {
  const { ghBase, page } = await workspace(t);
  await page.goto(ghBase + "/?project=1001&view=graph");
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.getByRole("button", { name: "展开共享筛选" }).click();
  await page.click('[data-filter-status="closed"]');
  await page.fill("#query", "#131");
  await page.waitForSelector('.star-node[data-iid="131"]');
  assert.match(await page.locator(".star-stats").innerText(), /影响 0/);
  assert.match(await page.locator(".star-guide").innerText(), /已关闭/);
  await page.getByRole("button", { name: "关系依据" }).click();
  const proof = await page.locator(".star-proof").innerText();
  assert.match(proof, /#126/);
  assert.match(proof, /历史/);
});

test("Billboard transfers bounded row details while keeping global counts and restoring distant ranges", async t => {
  const { page, base } = await capacity(t);
  const initial = page.waitForResponse(r => r.url().includes("/billboard?"));
  await page.goto(base + "/?project=104&view=billboard");
  const body = await (await initial).body();
  const { data } = JSON.parse(body);
  t.diagnostic(JSON.stringify({ bytes: body.length, detailRows: data.nodes.length }));
  assert.equal(data.matchingIids.length, 6763);
  assert.ok(data.nodes.length <= 300);
  assert.ok(body.length < 500000);
  const ids = () => page.locator(".record").evaluateAll(rows => rows.map(r => r.dataset.iid));
  for (let batch = 2; batch <= 6; ++batch) {
    await page.click("#loadMoreRows");
    await page.waitForFunction(end => document.getElementById("loadMoreRows")?.textContent.includes("–" + end + " /"), batch * 100);
    assert.equal((await ids()).length, 200);
  }
  const sixth = await ids();
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector(".star-card");
  await page.goBack();
  await page.waitForSelector(".record");
  assert.deepEqual(await ids(), sixth);
  await page.click("#previousRows");
  await page.waitForFunction(() => document.getElementById("loadMoreRows")?.textContent.includes("–500 /"));
  assert.deepEqual((await ids()).slice(100), sixth.slice(0, 100));
});

test("Large goal overview transfers group summaries, then loads paths on demand", async t => {
  const { page, base } = await capacity(t);
  const initial = page.waitForResponse(r => r.url().includes("/star-map?"));
  await page.goto(base + "/?project=104&view=graph");
  await page.getByRole("button", { name: "项目全景" }).click();
  const body = await (await initial).body();
  const { data } = JSON.parse(body);
  t.diagnostic(JSON.stringify({ bytes: body.length, full: data.matchingCount, cards: await page.locator(".star-card").count() }));
  assert.equal(data.matchingCount, 6763);
  assert.ok(body.length < 50000);
  const goal = page.locator('.star-card[data-goal="1"]');
  assert.match(await goal.innerText(), /70\/491/);
  assert.match(await page.locator(".star-stats").innerText(), /6763/);
  await goal.click();
  await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="1"]');
  await page.click('[data-star-mode="goals"]');
  await page.waitForSelector('.star-card[data-goal="1"]');
});

test("Returning from a newer graph commit evicts old rows even with unchanged public revision", async t => {
  const { ghBackend, ghBase, page } = await workspace(t);
  await page.addInitScript(() => Object.defineProperty(document, "visibilityState", { get: () => "hidden" }));
  const paths = [];
  page.on("request", r => paths.push(new URL(r.url()).pathname));
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector('.record[data-iid="100"] .board-progress');
  const store = ghBackend.store("1001");
  store.issue(15).nativeParent = 100;
  store.issue(100).nativeChildren.push(15);
  store.persist();
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.click('button[data-star-mode="goals"]');
  assert.match(await page.locator('.star-card[data-goal="100"]').innerText(), /11\s*\/\s*37/);
  await page.getByRole("button", { name: "事项", exact: true }).first().click();
  assert.match(await page.locator('.record[data-iid="100"] .board-progress').innerText(), /11\s*\/\s*37/);
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.waitForSelector(".star-card");
  await page.getByRole("button", { name: "事项", exact: true }).first().click();
  await page.waitForSelector(".record");
  assert.equal(paths.filter(p => p.endsWith("/billboard")).length, 2);
  assert.equal(paths.filter(p => p.endsWith("/star-map")).length, 1);
});

test("Unchanged navigation only requests one projection per view", async t => {
  const { ghBase, page } = await workspace(t);
  await page.addInitScript(() => Object.defineProperty(document, "visibilityState", { get: () => "hidden" }));
  const paths = [];
  page.on("request", r => paths.push(new URL(r.url()).pathname));
  await page.goto(ghBase + "/?project=1001&view=billboard");
  await page.waitForSelector('body[data-app-ready] .record');
  await page.getByRole("button", { name: "星图", exact: true }).first().click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector(".star-node");
  await page.getByRole("button", { name: "事项", exact: true }).first().click();
  await page.waitForSelector(".record");
  assert.equal(paths.filter(p => p.endsWith("/billboard")).length, 1);
  assert.equal(paths.filter(p => p.endsWith("/star-map")).length, 1);
});

test("Reload preserves the current preview tab on an explicit view but fresh navigation clears it", async t => {
  const { ghBase, page } = await workspace(t);
  const url = ghBase + "/?project=1001&view=billboard";
  await page.goto(url);
  await page.click('[data-row-open="100"]');
  await page.click('[data-reader-tab="comments"]');
  await page.reload();
  await page.waitForSelector('body[data-app-ready] .record');
  assert.equal(await page.locator('#reader[open] [data-reader-tab="comments"][aria-selected="true"]').count(), 1);
  assert.match(await page.locator("#readerTitle").innerText(), /#100/);
  await page.goto(ghBase + "/?project=1001&view=graph");
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector("body[data-app-ready] .star-node");
  assert.equal(await page.locator("#reader[open]").count(), 0);
});

test("10k returns to the original row after graph and full reading", { timeout: 60000 }, async t => {
  const { page, base } = await capacity(t, ["team/alpha"]);
  const locate = page.locator('[data-locate="4198"]');
  const open = page.locator('[data-row-open="4198"]');
  const position = target => target.evaluate(el => {
    const bounds = document.querySelector("#mainContent").getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    return { top, visible: top >= bounds.top && bottom <= bounds.bottom,
      focused: document.activeElement === el, active: document.activeElement.id,
      scroll: document.querySelector("#mainContent").scrollTop };
  });
  const check = (before, after) => {
    assert.ok(before.visible && before.scroll > 0);
    assert.ok(after.visible && after.focused);
    assert.ok(Math.abs(before.top - after.top) <= 1);
  };
  await page.goto(base + "/?project=104&view=billboard");
  const loadFour = async () => {
    for (const end of [200, 300, 400]) {
      await page.click("#loadMoreRows");
      await page.waitForFunction(n => document.querySelector("#loadMoreRows")?.textContent.includes("–" + n + " /"), end);
    }
    assert.match(await page.innerText("#loadMoreRows"), /201–400/);
  };
  await loadFour();
  await locate.evaluate(el => el.scrollIntoView({ block: "center" }));
  await locate.focus();
  const before = await position(locate);
  await locate.press("Enter");
  await page.waitForURL(/view=graph/);
  await page.waitForSelector('.wfgraph [data-node="4198"]');
  await page.goBack();
  const after = await position(locate);
  t.diagnostic(JSON.stringify({ before, after }));
  await open.evaluate(el => el.scrollIntoView({ block: "center" }));
  const original = await position(open);
  await open.click();
  await page.click("#readerFullPage");
  await page.waitForURL(/issue=4198/);
  assert.equal(await page.evaluate(() => history.state.routeQuery), new URL(page.url()).search);
  await page.click("#readerReturnList");
  const returned = await position(open);
  const route = await page.evaluate(() => ({ search: location.search, saved: history.state.routeQuery }));
  t.diagnostic(JSON.stringify({ original, returned, route }));
  assert.equal(route.saved, route.search);
  assert.equal(new URL(page.url()).searchParams.has("issue"), false);
  check(original, returned);
  check(before, after);
  const assertFullRoute = async () => {
    await page.waitForURL(/issue=4198/);
    const { search, saved } = await page.evaluate(() => ({ search: location.search, saved: history.state.routeQuery }));
    assert.equal(saved, search);
    assert.equal(new URLSearchParams(search).get("issue"), "4198");
  };
  await page.goBack();
  await page.waitForSelector("#reader[open] #readerReturnList");
  await assertFullRoute();
  await page.goForward();
  check(original, await position(open));
  assert.equal(new URL(page.url()).searchParams.has("issue"), false);

  const graph = page.locator('.wfgraph [data-node="4198"]');
  const enterGraph = async () => {
    await locate.evaluate(el => el.scrollIntoView({ block: "center" }));
    const start = await position(locate);
    await locate.click();
    await graph.waitFor();
    return start;
  };
  const delayedBack = async action => {
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    const done = Promise.withResolvers();
    const range = url => url.pathname.endsWith("/billboard") &&
      url.searchParams.get("rows")?.split(",").includes("4198");
    await page.route(range, async route => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
      done.resolve();
    }, { times: 1 });
    await page.goBack();
    await held.promise;
    try {
      await action();
    } finally {
      release.resolve();
    }
    await done.promise;
  };
  const cached = await enterGraph();
  const requests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/billboard")) requests.push(request.url());
  });
  await page.getByRole("button", { name: "事项", exact: true }).first().click();
  const reused = await position(locate);
  t.diagnostic(JSON.stringify({ cached, reused, requests: requests.length }));
  assert.equal(requests.length, 0);
  assert.ok(reused.visible && Math.abs(reused.top - cached.top) <= 1);

  const mouse = await enterGraph();
  await delayedBack(async () => {});
  check(mouse, await position(locate));
  await page.goForward();
  await graph.waitFor();
  for (let i = 0; i < 3; i++) {
    await delayedBack(async () => {
      await page.goForward();
      await graph.waitFor();
    });
    assert.equal(await locate.count(), 0);
  }
  await page.goBack();
  check(mouse, await position(locate));

  for (const event of ["wheel", "pointerdown", "touchmove", "keydown", "focus"]) {
    await enterGraph();
    await delayedBack(async () => {
      if (event === "focus") await page.focus("#query");
      else if (event === "keydown") await page.keyboard.press("Shift");
      else await page.dispatchEvent("#mainContent", event);
    });
    const interrupted = await position(locate);
    t.diagnostic(JSON.stringify({ event, interrupted }));
    assert.equal(interrupted.focused, false);
    assert.equal(interrupted.scroll, 0);
    if (event === "focus") assert.equal(interrupted.active, "query");
  }
  await enterGraph();
  await delayedBack(async () => {
    await page.fill("#query", "#100");
    await page.waitForSelector('[data-row-open="100"]');
  });
  assert.equal(await locate.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), "query");

  await page.fill("#query", "");
  await loadFour();
  await enterGraph();
  await delayedBack(async () => {
    await page.click("#repository");
    await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "team/alpha" }).click();
    await page.waitForURL(/project=101/);
    await page.waitForSelector('[data-row-open="10"]');
  });
  assert.equal(await locate.count(), 0);
  assert.equal(new URL(page.url()).searchParams.get("project"), "101");
  assert.equal(await page.locator('[data-row-open="10"]').isVisible(), true);

  await page.goto(base + "/?project=104&issue=4198");
  await page.waitForSelector("#reader[open] .reader-title-iid");
  await assertFullRoute();
  await page.click("#readerReturnList");
  await page.waitForSelector(".record");
  const listUrl = new URL(page.url());
  t.diagnostic(listUrl.search);
  assert.equal(listUrl.searchParams.has("issue"), false);
  const fresh = await page.context().browser().newPage({ serviceWorkers: "block" });
  await fresh.goto(listUrl.href);
  await fresh.waitForSelector("body[data-app-ready]");
  t.diagnostic(JSON.stringify(await fresh.locator("#mainContent").evaluate(root => ({
    rows: root.querySelectorAll(".record").length, content: root.innerText.slice(0, 80)
  }))));
  assert.equal(listUrl.searchParams.get("view"), "billboard");
  await fresh.waitForSelector(".record");
  assert.equal(await fresh.locator("#reader[open]").count(), 0);
});
