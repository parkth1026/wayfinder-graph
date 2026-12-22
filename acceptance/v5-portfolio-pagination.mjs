import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { listIssueFixtures, loadIssueFixture, platformApi } from "../fixtures/index.mjs";
import { fromFixtureDataset } from "../server/domain/kernel.ts";
import { launchBrowser } from "./lib/browser.mjs";
import { seedStoreFromDomainInput, startReviewWorkspace } from "./lib/review-workspace.mjs";
import { startMockGitHub } from "./lib/mock-github.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";

async function checkPages(browser, base, project, expected) {
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/*", route => {
    const { origin } = new URL(route.request().url());
    if (origin === new URL(base).origin) return route.continue();
    errors.push("阻止外部请求 " + origin);
    return route.abort();
  });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(base + "?project=" + project + "&view=billboard");
    await page.waitForSelector("body[data-app-ready]");
    await page.click('[data-filter-status="all"]');
    await page.waitForFunction(n => document.querySelector("#resultSummary")?.textContent.startsWith(n + " / " + n + " "), expected.length);
    const expand = page.locator("#expandBoard");
    if (await expand.isVisible() && (await expand.innerText()) === "全部展开") await expand.click();
    const read = () => page.locator(".record[data-hit=true]").evaluateAll(rows => rows.map(r => Number(r.dataset.iid)));
    const seen = new Set();
    const more = page.locator("#loadMoreRows");
    let previous = [], pages = 0;
    if (expected.length) await page.waitForSelector(".record[data-hit=true]");
    while (expected.length) {
      const slice = await read();
      assert.ok(slice.length <= 200);
      assert.equal(new Set(slice).size, slice.length);
      if (pages) assert.deepEqual(slice.slice(0, 100), previous.slice(-100));
      const start = seen.size;
      for (const id of slice) seen.add(id);
      assert.ok(seen.size > start);
      pages++;
      if (!(await more.isVisible())) break;
      previous = slice;
      const before = await more.innerText();
      await more.click();
      await page.waitForFunction(label => document.querySelector("#loadMoreRows").textContent !== label, before);
    }
    if (!expected.length) assert.deepEqual(await read(), []);
    assert.deepEqual([...seen].sort((a,b) => a-b), [...expected].sort((a,b) => a-b));
    if (pages > 2) {
      await page.click("#previousRows");
      await page.waitForFunction(ids => {
        const rows = document.querySelectorAll(".record[data-hit=true]");
        return rows.length === ids.length && Number(rows[0].dataset.iid) === ids[0];
      }, previous);
      assert.deepEqual(await read(), previous);
    }
    assert.deepEqual(errors, []);
    return pages;
  } finally {
    await page.close();
  }
}

test("每个可用的登记样本都能在单仓列表逐批读到全部编号", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const inputs = listIssueFixtures({ includePrivate: true }).filter(meta => meta.available);
  let total = 0, pages = 0;
  for (const meta of inputs) {
    const fixture = loadIssueFixture(meta.id);
    const input = fromFixtureDataset(fixture);
    const github = input.platform === "github";
    const project = github ? "1001" : "2390";
    const ws = await startReviewWorkspace({
      hub: true, isolatedWriteTest: false, upstream: { [project]: fixture },
    });
    try {
      const [backend, base] = github ? [ws.ghBackend, ws.ghEntry] : [ws.glBackend, ws.glEntry];
      seedStoreFromDomainInput(backend.store(project), input);
      const response = await fetch(base + "api/projects/" + project + "/sync", {
        method: "POST", body: JSON.stringify({ reason: "auto" }),
      });
      assert.equal(response.status, 200);
      const sync = await response.json();
      assert.deepEqual(sync.changes.removed, []);
      assert.equal(sync.summary.total, input.issues.length);
      pages += await checkPages(browser, base, project, input.issues.map(i => i.iid));
    } catch (error) {
      t.diagnostic(meta.id);
      throw error;
    } finally {
      await ws.close();
    }
    total += input.issues.length;
  }
  t.diagnostic(JSON.stringify({ fixtures: inputs.length, total, pages }));
});

test("本机协议同步后按可见列表翻完原生子项、混入拉取请求的仓库和万单仓库", async t => {
  const tmp = join(process.cwd(), "data", "tmp");
  mkdirSync(tmp, { recursive: true });
  const dataDir = mkdtempSync(join(tmp, "v5-pages-"));
  const browser = await launchBrowser();
  const datasets = platformApi.generateDatasets();
  t.after(async () => {
    await browser.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  for (const platform of ["github", "gitlab"]) {
    const gh = platform === "github";
    const mock = gh ? await startMockGitHub(datasets.github) : await startMockGitLab(datasets);
    let backend;
    try {
      backend = await startBackend({
        platform, dataDir: join(dataDir, platform), token: "token-reviewer-fixed", backendId: "pages-" + platform,
        ...(gh ? { baseUrl: mock.baseUrl, apiBase: mock.baseUrl + "/" } : { sourceBaseUrl: mock.baseUrl }),
        env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0", WAYFINDER_CLI_READS: "0" },
      });
      for (const [key, records] of Object.entries(gh ? datasets.github.issues : datasets.issues)) {
        if (records.length <= 100) continue;
        const ids = gh ? records.filter(row => !row.isPullRequest).map(row => row.number) : records.map(row => row.iid);
        const path = gh ? datasets.github.repos.find(p => String(p.id) === key).fullName :
          datasets.projects.find(p => String(p.id) === key).path;
        const add = await backend.api("/api/projects", {
          method: "POST", body: JSON.stringify({ address: gh ? path : mock.baseUrl + "/" + path }),
        });
        assert.equal(add.status, 200);
        const id = add.json.project.id;
        assert.equal(String(id), key);
        const sync = await backend.api("/api/projects/" + id + "/sync", {
          method: "POST", body: JSON.stringify({ reason: "manual" }),
        });
        assert.equal(sync.status, 200);
        assert.equal(sync.json.summary.total, ids.length);
        const pages = await checkPages(browser, backend.baseUrl + "/", id, ids);
        t.diagnostic(JSON.stringify({ platform, id, issues: ids.length, pages }));
      }
    } finally {
      await backend?.stop();
      await mock.stop();
    }
  }
});
