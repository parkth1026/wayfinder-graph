import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Run } from "./lib/report.mjs";
import { platformApi } from "../fixtures/index.mjs";
const { ensureFixtures } = platformApi;
import { setupSuite, addAndSync, openApp, control } from "./lib/harness.mjs";
import { deriveLinks } from "../server/lib/model.ts";

const run = new Run(
  "regressions",
  String(Date.now()),
  resolve(".aes-agents/graph-acceptance", `regressions-${Date.now()}`),
);
run.fixtures = ensureFixtures();
const { backend, mock, browser, cleanup } = await setupSuite(run);
let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${name}: ${error.message}`);
  }
}
try {
  await addAndSync(backend, mock, "team/alpha");
  await addAndSync(backend, mock, "scale/mega");
  await addAndSync(backend, mock, "team/gamma");
  await check("ordinary-graph-shows-one-hop-native-relation", async () => {
    const graph = await backend.api("/api/projects/103/graph?focus=3");
    assert.ok(graph.json.nodes.some((node) => node.iid === 5));
    assert.ok(
      graph.json.edges.some((edge) => edge.kind === "relates" && edge.directional === false),
    );
  });
  await check("opened-state-and-full-project-filter-options", async () => {
    const { page, context } = await openApp(browser, backend, { path: "/?project=104&view=list" });
    try {
      await page.locator("#query").fill("#600");
      await page.getByRole("button", { name: "查看全部状态" }).click();
      const hits = page.locator('.record[data-hit="true"]');
      await hits.locator('[data-row-open="600"]').waitFor();
      assert.equal(await hits.count(), 1);
      assert.equal(await hits.locator(".wf-status-pill").innerText(), "已关闭");
      await page.locator("#filtersButton").click();
      const labels = await page.locator("#filterTags label:visible").allInnerTexts();
      const allTags = [
        ...new Set(run.fixtures.datasets.issues[104].flatMap((issue) => issue.labels)),
      ];
      for (const tag of allTags)
        assert.ok(
          labels.some((label) => label.trim() === (tag === "wayfinder:map" ? `◆ ${tag}` : tag)),
          `missing facet ${tag}`,
        );
      await page.locator('[data-close="filtersDialog"]').first().click();
      await page.locator("#query").fill("#2");
      await hits.locator('[data-row-open="2"]').waitFor();
      assert.equal(await hits.count(), 1);
      assert.equal(await hits.locator(".wf-status-pill").innerText(), "未关闭");
      await page.locator('.record[data-ancestor-context="true"] [data-row-open="1"]').waitFor();
    } finally {
      await context.close();
    }
  });
  await check("native-blocking-provenance-and-project-identity", async () => {
    await control(mock, "addLink", {
      project: 101,
      a: 16,
      b: 15,
      linkType: "blocks",
      preserveTimestamp: true,
    });
    await backend.api("/api/projects/101/sync", { method: "POST", body: "{}" });
    const graph = await backend.api("/api/projects/101/graph?focus=10");
    assert.ok(
      graph.json.edges.some(
        (edge) => edge.from === 16 && edge.to === 15 && edge.source.kind === "native-links",
      ),
    );
    const relation = deriveLinks(
      [{ iid: 12, project_id: 102, link_type: "relates_to", title: "Other project" }],
      12,
      101,
    );
    assert.equal(relation.relates.length, 0);
    assert.equal(relation.external[0].projectId, 102);
  });
  await check("unchanged-timestamp-link-reconciliation", async () => {
    await backend.api("/api/projects/101/issues/12");
    await control(mock, "addLink", { project: 101, a: 12, b: 16, preserveTimestamp: true });
    const synced = await backend.api("/api/projects/101/sync", { method: "POST", body: "{}" });
    assert.ok(synced.json.changes.linksAdded.some(([a, b]) => a === 12 && b === 16));
    await control(mock, "removeLink", { project: 101, a: 12, b: 16, preserveTimestamp: true });
    const removed = await backend.api("/api/projects/101/sync", { method: "POST", body: "{}" });
    assert.ok(removed.json.changes.linksRemoved.some(([a, b]) => a === 12 && b === 16));
  });
  await check("tree-pagination-beyond-500", async () => {
    const { page, context } = await openApp(browser, backend, { path: "/?project=104&view=tree" });
    try {
      await page.getByRole("button", { name: "全部展开" }).click();
      const rows = page.locator(".billboard-list .record");
      const readRange = async (end, timeout) => {
        const start = Math.max(1, end - 199);
        await page.getByRole("button", { name: `加载更多 · 当前 ${start}–${end} /` }).waitFor({ timeout });
        const ids = await rows.locator(".record-iid").allInnerTexts();
        assert.equal(ids.length, end - start + 1);
        return ids;
      };
      const seen = await readRange(100, 3000);
      for (let count = 200; count <= 600; count += 100) {
        await page.getByRole("button", { name: /加载更多 · 当前/ }).click({ timeout: 2500 });
        const batch = await readRange(count, 3000);
        assert.deepEqual(batch.slice(0, 100), seen.slice(-100));
        seen.push(...batch.slice(100));
      }
      assert.equal(new Set(seen).size, 600);
      await page.reload();
      assert.deepEqual(await readRange(600, 5000), seen.slice(-200));
      await page.getByRole("button", { name: "全部折叠" }).waitFor();
    } finally {
      await context.close();
    }
  });
  await check("unknown-project-deeplink-does-not-reuse-session", async () => {
    const { page, context } = await openApp(browser, backend, { path: "/?project=101&view=list" });
    try {
      await page.goto(`${backend.baseUrl}/?project=999999&issue=12`);
      await page.waitForSelector('body[data-app-ready="1"]');
      assert.equal(await page.locator("body").getAttribute("data-project-id"), "");
      assert.equal(await page.locator("#reader").getAttribute("open"), null);
    } finally {
      await context.close();
    }
  });
  await check("reader-reload-retains-scroll", async () => {
    const { page, context } = await openApp(browser, backend, {
      path: "/?project=101&view=list&issue=11",
    });
    try {
      const article = page.locator("body.mode-fullpage #reader[open] .p-body-card .p-reader-copy");
      const issue = page.locator("#readerTitle .reader-title-iid");
      await article.waitFor();
      assert.equal(await issue.innerText(), "#11");
      await page.evaluate(() => window.scrollTo(0, 180));
      await page.waitForFunction(() => window.scrollY === 180, null, { timeout: 3000 });
      const before = await page.evaluate(() => window.scrollY);
      await page.reload();
      await article.waitFor();
      await page.waitForSelector('body[data-app-ready="1"]');
      assert.equal(await issue.innerText(), "#11");
      const after = await page.evaluate(() => window.scrollY);
      assert.ok(Math.abs(after - before) < 3, `reader scroll changed from ${before} to ${after}`);
      await page.goto(`${backend.baseUrl}/?project=101&issue=13`);
      await article.waitFor();
      await page.waitForSelector('body[data-app-ready="1"]');
      assert.equal(await issue.innerText(), "#13");
      assert.equal(await page.evaluate(() => window.scrollY), 0);
    } finally {
      await context.close();
    }
  });
  await check("revoked-project-cache-denied", async () => {
    await control(mock, "revokeAccess", { project: 101, user: "reviewer", mode: "forbidden" });
    await backend.api("/api/projects/101/sync", { method: "POST", body: "{}" });
    for (const suffix of ["issues", "maps", "graph?focus=10"]) {
      const response = await backend.api(`/api/projects/101/${suffix}`);
      assert.equal(response.status, 403, suffix);
    }
  });
} finally {
  await cleanup();
}
process.exitCode = failures ? 1 : 0;
