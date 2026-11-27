// AC-002 多窗口：5 窗口独立状态、同项目请求合并、刷新恢复、深链绑定、迟到响应丢弃、浏览器返回恢复。
import {
  caseWrap,
  setupSuite,
  addAndSync,
  control,
  openApp,
  requestCounts,
  resetCounts,
} from "../lib/harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";

export async function run({ run, fixtures }) {
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  try {
    await addAndSync(backend, mock, "team/alpha");
    await addAndSync(backend, mock, "team/beta");
    await addAndSync(backend, mock, "team/gamma");

    cases.push(
      await caseWrap(run, "five-windows-isolated", async () => {
        const w = [];
        w.push(await openApp(browser, backend, { path: "/?project=101&view=list" }));
        w.push(await openApp(browser, backend, { path: "/?project=101&view=graph&issue=15" }));
        w.push(await openApp(browser, backend, { path: "/?project=102&view=list" }));
        w.push(await openApp(browser, backend, { path: "/?project=103&view=tree" }));
        w.push(await openApp(browser, backend, { path: "/?project=101&view=list" }));
        for (const [i, win] of w.entries())
          await waitForProject(win.page, [101, 101, 102, 103, 101][i]);
        await w[0].page.waitForSelector(".record");
        await w[3].page.waitForSelector(".tree-head, .record, .empty");

        // 在 w1 应用筛选（UI 流程：筛选对话框 → 状态=已关闭 → 应用）
        await w[0].page.locator("#filtersButton").click();
        await w[0].page.locator("#fState").selectOption("closed");
        await w[0].page.locator("#applyFilters").click();
        await w[0].page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 3 / 18"),
        );

        const summaryOf = async (page) => ({
          project: await page.evaluate(() => document.body.dataset.projectId),
          view: await page.evaluate(() => document.body.dataset.view),
          summary: await page.locator("#resultSummary").textContent(),
        });
        const s0 = await summaryOf(w[0].page);
        if (!s0.summary.includes("命中 3 / 18"))
          throw new Error(`w1 filter result wrong: ${s0.summary}`);
        // 其他四窗不受影响
        const s1 = await summaryOf(w[1].page);
        const s2 = await summaryOf(w[2].page);
        const s3 = await summaryOf(w[3].page);
        const s4 = await summaryOf(w[4].page);
        if (s1.project !== "101" || s1.view !== "graph") throw new Error("w2 changed");
        if (s2.project !== "102" || !s2.summary.includes("8"))
          throw new Error(`w2(beta) changed: ${JSON.stringify(s2)}`);
        if (s3.project !== "103") throw new Error("w4 changed");
        if (s4.project !== "101" || s4.summary.includes("命中 3 / 18"))
          throw new Error(`w5 leaked filter: ${JSON.stringify(s4)}`);
        for (const [i, x] of w.entries()) {
          await run
            .screenshot(x.page, `window-${i}-${[101, 101, 102, 103, 101][i]}.png`)
            .catch(() => null);
        }
        // w2 与 w5 同项目不同焦点/视图共存
        const w2nodes = await w[1].page.locator(".graph-node").count();
        if (!w2nodes) throw new Error("w2 graph focus lost");
        await Promise.all(w.map((x) => x.context.close()));
        return { summaries: [s0, s1, s2, s3, s4] };
      }),
    );

    cases.push(
      await caseWrap(run, "same-project-read-coalescing", async () => {
        const w = [];
        for (let i = 0; i < 3; i += 1) {
          w.push(await openApp(browser, backend, { path: "/?project=101&view=list" }));
          await waitForProject(w[i].page, 101);
          await waitForRecords(w[i].page, { min: 5 });
        }
        // 放慢上游读取，保证三窗的手动同步真实并发
        await control(mock, "delay", { match: { path: "projects/101/issues" }, ms: 600 });
        await resetCounts(mock);
        await Promise.all(w.map((x) => x.page.locator("#syncButton").click()));
        await new Promise((r) => setTimeout(r, 2500));
        const counts = (await requestCounts(mock)).counts;
        await control(mock, "clearFailures");
        const listRounds = counts["issues-list#101"] ?? 0;
        if (listRounds !== 1)
          throw new Error(
            `expected 1 coalesced enumeration, got ${listRounds}; counts=${JSON.stringify(counts)}`,
          );
        await Promise.all(w.map((x) => x.context.close()));
        return { listRounds, counts };
      }),
    );

    cases.push(
      await caseWrap(run, "reload-restores-window", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 5 });
        await page.locator("#filtersButton").click();
        await page.locator("#fBlocked").selectOption("yes");
        await page.locator("#applyFilters").click();
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中"),
        );
        await page.locator(".record .title").first().click();
        await page.waitForSelector("#reader[open]");
        await page.locator('[data-reader-tab="comments"]').click();
        await page.evaluate(() => {
          document.querySelector("#mainContent").scrollTop = 120;
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector("body[data-app-ready='1']");
        await waitForProject(page, 101);
        await page.waitForSelector("#reader[open]", { timeout: 15000 });
        const summary = await page.locator("#resultSummary").textContent();
        const pressedTab = await page.getAttribute('[data-reader-tab="comments"]', "aria-pressed");
        const readerTitle = await page.locator("#readerTitle").textContent();
        if (!summary.includes("有开放blocker") && summary.includes("命中 18"))
          throw new Error(`filter not restored: ${summary}`);
        if (pressedTab !== "true") throw new Error("reader tab not restored");
        if (!readerTitle.includes("#")) throw new Error("reader not reopened");
        await run.screenshot(page, "reload-restored.png");
        await context.close();
        return { summary, readerTitle, pressedTab };
      }),
    );

    cases.push(
      await caseWrap(run, "deep-link-project-bound", async () => {
        const beta = await openApp(browser, backend, { path: "/?project=102&view=list&issue=10" });
        await waitForProject(beta.page, 102);
        await beta.page.waitForSelector("#reader[open]");
        const betaTitle = await beta.page.locator("#readerTitle").textContent();
        if (!betaTitle.includes("Beta #10"))
          throw new Error(`deep link opened wrong project object: ${betaTitle}`);
        const graph = await openApp(browser, backend, {
          path: "/?project=101&view=graph&issue=15",
        });
        await waitForProject(graph.page, 101);
        await graph.page.waitForSelector(".graph-node");
        const heading = await graph.page.locator(".graph-heading").textContent();
        if (!heading.includes("#15"))
          throw new Error(`graph focus not bound: ${heading.slice(0, 80)}`);
        const nodes = await graph.page.locator(".graph-node").count();
        if (nodes !== fixtures.expectations.alpha.graphIssue15Nodes.length)
          throw new Error(
            `closure size ${nodes} != expected ${fixtures.expectations.alpha.graphIssue15Nodes.length}`,
          );
        await run.screenshot(graph.page, "deep-link-graph.png");
        await beta.context.close();
        await graph.context.close();
        return { betaTitle, graphNodes: nodes };
      }),
    );

    cases.push(
      await caseWrap(run, "late-response-ignored", async () => {
        // alpha 的 issues 响应慢 2.5s；窗口打开 alpha 后立即切到 beta，迟到的 alpha 响应必须被丢弃
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        let intercepted = false;
        await page.route("**/api/projects/101/issues?*", async (route) => {
          const response = await route.fetch();
          intercepted = true;
          await new Promise((resolve) => setTimeout(resolve, 2500));
          await route.fulfill({ response });
        });
        await page.locator("#query").fill("Alpha");
        for (let i = 0; i < 30 && !intercepted; i++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        if (!intercepted) throw new Error("late response was not intercepted");
        await waitForProject(page, 101);
        await page.locator("#repository").click();
        await page.waitForSelector("#repositoryDialog[open]");
        await page.locator(".repo-choice", { hasText: "Beta" }).click();
        await waitForProject(page, 102);
        await waitForRecords(page, { min: 5 });
        await new Promise((r) => setTimeout(r, 3000));
        const state = await page.evaluate(() => ({
          project: document.body.dataset.projectId,
          records: document.querySelectorAll(".record").length,
          hasErrorPanel: !!document.querySelector(".auth-panel"),
          firstRecord: document.querySelector(".record .title")?.textContent ?? "",
        }));
        await control(mock, "clearFailures");
        if (state.project !== "102")
          throw new Error(`late response overwrote project: ${JSON.stringify(state)}`);
        if (state.hasErrorPanel) throw new Error("late response rendered as error");
        if (!state.firstRecord.includes("Beta"))
          throw new Error(`alpha content leaked: ${state.firstRecord}`);
        await run.screenshot(page, "late-response-ignored.png");
        await context.close();
        return state;
      }),
    );

    cases.push(
      await caseWrap(run, "browser-history-restores", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 5 });
        await page.evaluate(() => {
          document.querySelector("#mainContent").scrollTop = 200;
        });
        const scrollBefore = 200;
        await page.locator('[data-view="graph"]').click();
        await page.waitForSelector(".graph-node");
        // 图上缩放，产生窗口相机状态
        await page.mouse.move(400, 500);
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(450);
        const zoomAfter = await page.locator("#graphZoom").textContent();
        await page.goBack();
        await page.waitForFunction(() => document.body.dataset.view === "list");
        await waitForRecords(page, { min: 5 });
        await page.waitForTimeout(300);
        const restored = await page.evaluate(() => ({
          project: document.body.dataset.projectId,
          view: document.body.dataset.view,
          scrollTop: document.querySelector("#mainContent").scrollTop,
        }));
        if (restored.project !== "101" || restored.view !== "list")
          throw new Error(`back did not restore list: ${JSON.stringify(restored)}`);
        if (Math.abs(restored.scrollTop - scrollBefore) > 40)
          throw new Error(`scroll not restored: ${restored.scrollTop}`);
        await page.goForward();
        await page.waitForSelector(".graph-node");
        const zoomRestored = await page.locator("#graphZoom").textContent();
        if (zoomRestored !== zoomAfter)
          throw new Error(`camera not preserved across history: ${zoomAfter} -> ${zoomRestored}`);
        await run.screenshot(page, "history-forward-graph.png");
        await context.close();
        return { restored, zoomAfter, zoomRestored };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
