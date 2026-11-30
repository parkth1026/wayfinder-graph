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
      await page.waitForFunction(() => document.querySelectorAll(".record").length === 1);
      await page.locator("#filtersButton").click();
      const labels = await page.locator("#filterTags label").allTextContents();
      const allTags = [
        ...new Set(run.fixtures.datasets.issues[104].flatMap((issue) => issue.labels)),
      ];
      for (const tag of allTags)
        assert.ok(
          labels.some((label) => label.trim() === tag),
          `missing facet ${tag}`,
        );
      await page.locator('[data-close="filtersDialog"]').first().click();
      await page.locator("#query").fill("#2");
      await page.waitForFunction(() => document.querySelector(".record")?.dataset.iid === "2");
      assert.equal(await page.locator(".record .badge").first().textContent(), "未关闭");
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
      for (let count = 200; count <= 600; count += 100) {
        await page.locator(".loadmore").click({ timeout: 2500 });
        await page.waitForFunction(
          (n) => document.querySelector("#resultSummary").textContent.includes(`已显示 ${n} /`),
          count,
          { timeout: 3000 },
        );
      }
      await page.reload();
      await page.waitForFunction(
        () => document.querySelector("#resultSummary").textContent.includes("已显示 600 /"),
        null,
        { timeout: 5000 },
      );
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
      await page.waitForSelector("#reader[open]");
      await page.evaluate(() => {
        document.querySelector("#readerScroll").scrollTop = 180;
      });
      await page.waitForTimeout(200);
      const before = await page.locator("#readerScroll").evaluate((el) => el.scrollTop);
      assert.ok(before > 0);
      await page.reload();
      await page.waitForSelector("#reader[open]");
      await page.waitForTimeout(200);
      assert.ok(
        Math.abs((await page.locator("#readerScroll").evaluate((el) => el.scrollTop)) - before) < 3,
      );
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
