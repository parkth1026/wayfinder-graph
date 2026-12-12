import assert from "node:assert/strict";
import { resolve } from "node:path";
import { platformApi } from "../fixtures/index.mjs";
import { addAndSync, control, setupSuite } from "./lib/harness.mjs";
import { Run } from "./lib/report.mjs";

async function check(order, root) {
  const run = new Run("reader-update", order, resolve(root, order));
  run.fixtures = platformApi.ensureFixtures();
  const issues = run.fixtures.datasets.issues[101];
  const original = issues.find(issue => issue.iid === 11).description;
  const replacement = original.split("\n\n")[0] + "\n\n" + issues.find(issue => issue.iid === 10).description;
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const allowBody = Promise.withResolvers();
  const allowLog = Promise.withResolvers();
  const samples = [];
  try {
    await addAndSync(backend, mock, "team/alpha");
    const context = await browser.newContext({ viewport: { width: 930, height: 1066 } });
    const page = await context.newPage();
    // 只控制真实响应的顺序，保留首次读取和同步请求的原始载荷。
    let first = true;
    await page.route("**/api/v2/projects/101/issues/11", async route => {
      if (!first) await allowBody.promise;
      first = false;
      await route.continue();
    });
    await page.route("**/api/projects/101/synclog", async route => {
      await allowLog.promise;
      await route.continue();
    });
    await page.goto(backend.baseUrl + "/?project=101&issue=11", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('body[data-app-ready="1"] .p-body-card');
    const sample = async stage => {
      const point = await page.evaluate(({ stage, original, replacement }) => {
        if (stage === "reading") window.scrollTo(0, 180);
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const text = document.querySelector(".p-body-card .md-raw").textContent;
        const copy = document.querySelector(".p-body-card .p-reader-copy").innerText;
        return { stage, y: window.scrollY, top: rect(".p-body-card").top,
          readerNotice: rect("#readerUpdate").height, projectNotice: rect("#updateBar").height,
          version: text === original && copy.includes(original.split("\n\n")[1]) ? "original"
            : text === replacement && copy.includes(replacement.split("\n\n")[1]) ? "replacement" : "unknown" };
      }, { stage, original, replacement });
      samples.push(point);
    };
    await sample("reading");
    assert.equal(samples[0].y, 180);
    await control(mock, "updateIssue", { project: 101, iid: 11, patch: { description: replacement } });
    const sync = await backend.api("/api/projects/101/sync", {
      method: "POST", body: JSON.stringify({ reason: "manual" }),
    });
    assert.ok(sync.json.changes.updated.includes(11));
    const pending = page.locator('#updateBar[data-state="pending"]');
    if (order !== "log-first") {
      const backfill = page.waitForRequest("**/api/v2/projects/101/operations");
      allowBody.resolve();
      await backfill;
      await sample("backfill");
      if (order === "body-first") {
        allowLog.resolve();
        await pending.waitFor();
      }
    } else {
      allowLog.resolve();
      await pending.waitFor();
      await sample("pending");
      allowBody.resolve();
    }
    await page.locator("#readerUpdate:not(.hidden)").waitFor();
    await sample("notified");
    for (const point of samples) {
      assert.equal(point.version, "original", JSON.stringify(point));
      assert.equal(point.y, 180, JSON.stringify(point));
      assert.ok(Math.abs(point.top - samples[0].top) <= 1, JSON.stringify(point));
    }
    await page.getByRole("button", { name: "查看新版本" }).click();
    await page.waitForFunction(text => document.querySelector(".p-body-card .md-raw")?.textContent === text, replacement);
    await sample("accepted");
    assert.equal(samples.at(-1).version, "replacement");
    assert.equal(samples.at(-1).readerNotice, 0, JSON.stringify(samples.at(-1)));
    if (order === "late-log") {
      const updated = page.waitForRequest("**/api/v2/projects/101/operations");
      allowLog.resolve();
      await pending.waitFor();
      await updated;
      await sample("late-log");
      assert.equal(samples.at(-1).readerNotice, 0, JSON.stringify(samples.at(-1)));
    }
    console.log("PASS", order, JSON.stringify(samples));
  } finally {
    allowBody.resolve();
    allowLog.resolve();
    run.addJson("samples.json", samples);
    await cleanup();
  }
}

const root = resolve("data/test-results/reader-update-" + Date.now());
console.log(root);
for (const order of ["body-first", "log-first", "late-log"]) {
  try {
    await check(order, root);
  } catch (error) {
    console.error("FAIL", order, error);
    process.exitCode = 1;
  }
}
