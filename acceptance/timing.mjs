// Node 24, Playwright Chromium, from repo root: node acceptance/timing.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { launchBrowser } from "./lib/browser.mjs";
import { buildWeb } from "../scripts/build-web.mjs";
import { loadIssueFixture, platformApi } from "../fixtures/index.mjs";
import { addAndSync } from "./lib/harness.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { budgets, installClock, summarize } from "./lib/timing.mjs";

const results = resolve("data/test-results");
mkdirSync(results, { recursive: true });
const dir = mkdtempSync(join(results, "timing-"));
console.log(dir);
const fixture = "recorded-github-parking-agents-20261129";
const { issues } = loadIssueFixture(fixture);
assert.equal(issues.length, 101);
const report = {
  verdict: "INCOMPLETE", scope: "Chrome 本机协议演练，线上未验证",
  method: "Navigation start or input/click/Escape capture → visible status/result → two animation frames. " +
    "20 contexts per dataset. 10k hot queries share the last context. Delayed requests excluded from p95.",
  fixture, capacity: "scale/mega",
  env: { date: new Date(), node: process.version, platform: process.platform, cpu: cpus()[0].model,
    width: 760, height: 850, head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() },
  errors: [], samples: [], widths: [], summary: {},
};
const save = () => writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
const fail = err => { report.errors.push(String(err.stack ?? err)); save(); console.error(err); };
const stage = join(dir, "product");
let browser, review, backend, mock;

function prepare() {
  for (const path of ["server", "shared", "hub/lib", "acceptance/lib", "package.json"])
    cpSync(path, join(stage, path), { recursive: true });
  mkdirSync(join(stage, "fixtures"));
  writeFileSync(join(stage, "fixtures/index.mjs"), 'export * from "' + pathToFileURL(resolve("fixtures/index.mjs")) + '";');
  buildWeb(stage);
  process.chdir(stage);
  const hash = createHash("sha256");
  for (const dir of ["server", "shared", "hub/lib", "web", "acceptance/lib"]) {
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort())
      hash.update(file).update(readFileSync(file));
  }
  report.env.productAndAdaptersSHA256 = hash.digest("hex");
}

async function runPage(url, width, tag, run, open) {
  const page = await browser.newPage({
    viewport: { width, height: 850 }, deviceScaleFactor: 1, locale: "zh-CN", serviceWorkers: "block",
  });
  try {
    page.setDefaultTimeout(8000);
    page.on("pageerror", fail);
    await page.route("**/*", route =>
      new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
    if (open) await page.addInitScript(installClock, open);
    await page.goto(url, { waitUntil: "commit" });
    if (open === "open10k") await page.getByRole("button", { name: "项目全景" }).click();
    await run(page);
  } catch (err) {
    fail(tag + ": " + err.stack);
    await page.screenshot({ path: join(dir, tag + "-failure.png") }).catch(fail);
    await page.locator("body").innerText().then(text => writeFileSync(join(dir, tag + "-failure.txt"), text)).catch(fail);
  } finally {
    await page.close();
    save();
  }
}

async function measure(page, name, round, event, action, delayed = false) {
  if (action) {
    await page.evaluate(({ name, event }) => window.arm(name, event), { name, event });
    await action();
  }
  const row = await page.evaluate(() => window.sample);
  assert(row, "No measurement for " + name);
  report.samples.push({ name, round, delayed, ...row });
  save();
  assert(!row.error, name + ": " + row.error);
  assert.equal(row.stale, false, name + ": previous target still enabled on first frame");
  if (!delayed && round === 1) await page.screenshot({ path: join(dir, name + ".png") });
  if (delayed && event === "input") {
    assert.match(row.feedback, /^正在查询/);
    assert(row.hintFrames <= 100 && row.dom >= 500, JSON.stringify(row));
  }
}

async function slowQuery(url, name, endpoint, value) {
  const open = name === "find141" ? "open101" : "open10k";
  await runPage(url, 760, "slow-" + name, async page => {
    await measure(page, open, 1, null, null, true);
    let intercepted = 0;
    await page.route("**/" + endpoint + "?*", async route => {
      intercepted++;
      await wait(500);
      await route.continue();
    });
    await measure(page, name, 1, "input", async () => {
      await page.fill("#query", value);
      await page.waitForTimeout(150);
      assert.match(await page.innerText("#resultSummary"), /^正在查询/);
      assert.equal(await page.locator(':is(.board-focus,[data-row-open],[data-locate],.star-card):enabled:not([inert] *)').count(), 0);
      await page.screenshot({ path: join(dir, "slow-" + name + ".png") });
    }, true);
    assert.equal(intercepted, 1);
  }, open);
}

async function checkIssue(page, id) {
  const issue = issues.find(i => i.id === id);
  await page.waitForSelector("#reader[open] .p-reader-copy");
  assert.equal(await page.textContent("#readerTitle .reader-title-iid"), "#" + id);
  assert.equal(await page.textContent("#readerTitle .reader-title-text"), issue.title);
  assert.equal(await page.getAttribute("#gitlabOriginal", "href"), issue.url);
}

async function ordinary(url) {
  await slowQuery(url, "find141", "billboard", "#141");
  for (let i = 1; i <= 20; i++) {
    await runPage(url, 760, "ordinary-" + i, async page => {
      await measure(page, "open101", i);
      await measure(page, "find141", i, "input", () => page.fill("#query", "#141"));
      await measure(page, "locate141", i, "click", async () => {
        await page.click('[data-locate="141"]');
        await page.getByRole("button", { name: "项目全景" }).click();
      });
      await measure(page, "read141", i, "click", () => page.click('.star-node[data-iid="141"]'));
      await checkIssue(page, 141);
      await measure(page, "esc141", i, "keydown", () => page.keyboard.press("Escape"));
    }, "open101");
  }
}

async function capacity() {
  const { startBackend } = await import(pathToFileURL(resolve("acceptance/lib/product.mjs")));
  const inputs = platformApi.ensureFixtures();
  report.env.datasetSHA256 = inputs.datasetSha256;
  mock = await startMockGitLab(inputs.datasets);
  backend = await startBackend({
    sourceBaseUrl: mock.baseUrl, token: "token-reviewer-fixed", dataDir: join(dir, "capacity"),
    auditBatchSize: 50, fullEvery: 1000, env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0" },
  });
  const { id, sync } = await addAndSync(backend, mock, "scale/mega");
  assert.equal(sync.json.summary.total, 10000);
  const url = backend.baseUrl + "/?project=" + id + "&view=graph";
  await slowQuery(url, "find10k", "star-map", "#100");
  for (let i = 1; i <= 20; i++) {
    await runPage(url, 760, "capacity-" + i, async page => {
      await measure(page, "open10k", i);
      if (i !== 20) return;
      for (let j = 1; j <= 20; j++) {
        await measure(page, "find10k", j, "input", () => page.fill("#query", "#100"));
        await measure(page, "zoom10k", j, "click", () => page.click('[data-star-zoom="in"]'));
        await measure(page, "fit10k", j, "click", () => page.click('[data-star-zoom="reset"]'));
        await measure(page, "clear10k", j, "click", () => page.click("#clearFiltersBtn"));
      }
    }, "open10k");
  }
}

const widths = [375, 480, 640, 760, 820, 999, 1440];
const states = {
  list: ["#query", ".board-focus", '[data-row-open="171"]'],
  reader: ["#readerTitle", "#readerClose", '[data-reader-tab="prompt"]'],
  handoff: [".prompt-text", '[data-reader-tab="comments"]'],
  comments: [".p-comments-head", "#readerClose"],
  path: ['.star-node[data-iid="142"]', '.atlas-issue[data-iid="126"]', '.atlas-issue[data-iid="141"]',
    '[data-star-mode="issues"]', '[data-star-zoom="reset"]'],
  project: ['[data-star-mode="issues"][aria-pressed="true"]', "#starSky", "#query"],
  empty: ["#mainContent .empty", "#clearFiltersBtn"],
  offline: ['#updateBar[data-state="browser-offline"]', '[data-row-open="171"]'],
  recovered: ["#readerTitle", "#readerClose", '[data-reader-tab="prompt"]'],
};

function layout(selectors) {
  const targets = selectors.map(selector => {
    const element = document.querySelector(selector);
    if (!element) return { selector, ok: false };
    const { x, y, right, bottom, width, height } = element.getBoundingClientRect();
    const hit = element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    const enabled = !element.closest(":disabled,[inert],[aria-disabled=true]");
    const visible = element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const inside = x >= -1 && right <= innerWidth + 1 && y >= -1 && bottom <= innerHeight + 1;
    const ok = hit && visible && enabled && inside && width > 0 && height > 0;
    return { selector, x, y, width, height, hit, enabled, visible, inside, ok };
  });
  const clipped = [...document.querySelectorAll(
    "#projectFilters,.reader-header,#readerScroll,.reader-tabs,.reader-prompt-panel,.star-toolbar,.board-focus,.record"
  )].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
    .map(el => ({ node: el.id || el.className, excess: el.scrollWidth - el.clientWidth }));
  return { viewport: innerWidth, document: document.documentElement.scrollWidth, targets, clipped };
}

async function exerciseWidth(page, width, round) {
  const capture = async state => {
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const shot = width + "-" + round + "-" + state + ".png";
    const geometry = await page.evaluate(layout, states[state]);
    await page.screenshot({ path: join(dir, shot), animations: "disabled" });
    report.widths.push({ width, round, state, shot, ...geometry });
    save();
    if (geometry.document > width || geometry.viewport !== width || geometry.clipped.length ||
      geometry.targets.some(t => !t.ok)) fail("Layout " + shot + " " + JSON.stringify(geometry));
  };

  await page.waitForSelector('body[data-app-ready] [data-row-open="171"]');
  await page.click(".project-overview > summary");
  assert.match(await page.innerText(".board-focus"), /目标\s*#100.*#142.*直接.*#126.*间接.*#141/s);
  await capture("list");
  await page.click('[data-row-open="171"]');
  await checkIssue(page, 171);
  await capture("reader");
  await page.click('[data-reader-tab="prompt"]');
  assert.match(await page.inputValue(".prompt-text"), /parking-agents.*目标：#171\b/s);
  await capture("handoff");
  await page.click('[data-reader-tab="comments"]');
  await page.waitForSelector('[data-reader-tab="comments"][aria-selected="true"]');
  await page.waitForSelector(".p-comments-section");
  await capture("comments");
  await page.click("#readerClose");
  await page.click(".board-focus");
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="142"]');
  assert.match(await page.innerText(".star-guide"), /路径起点 #142\b/);
  for (const [from, to] of [[142, 126], [126, 141]])
    assert.equal(await page.locator('.star-edge-blocks[data-from="' + from + '"][data-to="' + to + '"]').count(), 1);
  await capture("path");
  await page.click('[data-star-mode="issues"]');
  await page.waitForSelector('.star-map-shell[data-mode="issues"] .star-node');
  assert.match(await page.innerText(".star-stats"), /47 项命中.*11 个目标/);
  await capture("project");
  await page.getByRole("button", { name: "事项", exact: true }).first().click();
  await page.waitForSelector(".project-overview");
  if (!await page.locator(".board-focus").isVisible()) await page.click(".project-overview > summary");
  await page.waitForSelector(".board-focus");
  await page.fill("#query", "#99999999");
  await page.waitForSelector("#mainContent .empty");
  assert.match(await page.innerText("#mainContent"), /没有匹配/);
  await capture("empty");
  await page.click("#clearFiltersBtn");
  await page.waitForSelector('[data-row-open="171"]');
  await page.context().setOffline(true);
  await page.waitForSelector('#updateBar[data-state="browser-offline"]');
  assert.match(await page.innerText("#updateBar"), /离线.*过期/);
  await capture("offline");
  const sync = page.waitForResponse(r => new URL(r.url()).pathname === "/api/projects/1001/sync");
  await page.context().setOffline(false);
  const response = await sync;
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).summary.total, 101);
  await page.waitForSelector('#updateBar[data-state="browser-offline"]', { state: "hidden" });
  await page.click('[data-row-open="171"]');
  await checkIssue(page, 171);
  await capture("recovered");
}

async function responsive(startReviewWorkspace) {
  for (let round = 1; round <= 3; round++) {
    for (const width of widths) {
      const workspace = await startReviewWorkspace({ isolatedWriteTest: false });
      try {
        await runPage(workspace.ghBase + "/?project=1001&view=billboard", width, width + "-" + round,
          page => exerciseWidth(page, width, round));
      } finally {
        await workspace.close();
      }
    }
  }
  assert.equal(report.widths.length, 3 * widths.length * Object.keys(states).length);
}

try {
  save();
  prepare();
  const { startReviewWorkspace } = await import(pathToFileURL(resolve("acceptance/lib/review-workspace.mjs")));
  review = await startReviewWorkspace({ isolatedWriteTest: false });
  browser = await launchBrowser();
  report.env.chrome = browser.version();
  const url = review.ghBase + "/?project=1001&view=billboard";
  await ordinary(url);
  await review.close();
  review = null;
  await capacity();
  for (const name of Object.keys(budgets)) {
    const rows = report.samples.filter(r => r.name === name && !r.delayed);
    try {
      const result = report.summary[name] = summarize(name, rows);
      console.log(name, "p95", result.hint.p95, result.hintFrames.p95, result.twoFrames.p95);
      if (!result.pass) fail(name + " over budget");
    } catch (err) { fail(err); }
  }
  await responsive(startReviewWorkspace);
} catch (err) {
  fail(err);
} finally {
  await browser?.close();
  await review?.close();
  await backend?.stop();
  await mock?.stop();
  report.verdict = report.errors.length ? "FAIL" : "PASS";
  save();
  console.log(report.verdict, dir);
  if (report.errors.length) process.exitCode = 1;
}
