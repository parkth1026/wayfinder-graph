// AC-002 多窗口：5 窗口独立状态、同项目请求合并、刷新恢复、深链绑定、迟到响应丢弃、浏览器返回恢复。
import assert from "node:assert/strict";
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

async function issueIds(locator) {
  return locator.evaluateAll((rows) => rows.map((row) => Number(row.dataset.iid)).sort((a, b) => a - b));
}

async function holdResponse(page, matches, trigger) {
  const intercepted = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(matches, (route) => {
    intercepted.resolve(route);
    return release.promise;
  });
  await Promise.all([page.waitForRequest((r) => matches(new URL(r.url()))), trigger()]);
  const route = await intercepted.promise;
  const upstream = await route.fetch();
  assert.equal(upstream.status(), 200);
  assert.equal(String((await upstream.json()).projectId), "101");
  return async () => {
    await route.fulfill({ response: upstream }).finally(release.resolve);
    const request = route.request();
    const response = await request.response();
    if (!response) return request.failure()?.errorText;
    assert.equal(await response.finished(), null);
    return response.status();
  };
}

export async function run({ run, fixtures }) {
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];
  const { alpha, beta } = fixtures.expectations;
  const alphaTitle = fixtures.datasets.issues[101].find((issue) => issue.iid === 15).title + " #15";
  const betaTitle = beta.iid10Title + " #10";

  try {
    await addAndSync(backend, mock, "team/alpha");
    await addAndSync(backend, mock, "team/beta");
    await addAndSync(backend, mock, "team/gamma");

    cases.push(
      await caseWrap(run, "five-windows-isolated", async () => {
        const w = [];
        w.push(await openApp(browser, backend, { path: "/?project=101&view=billboard" }));
        w.push(await openApp(browser, backend, { path: "/?project=101&view=graph&issue=15" }));
        w.push(await openApp(browser, backend, { path: "/?project=102&view=billboard" }));
        w.push(await openApp(browser, backend, { path: "/?project=103&view=billboard" }));
        w.push(await openApp(browser, backend, { path: "/?project=101&view=billboard" }));
        for (const [i, win] of w.entries())
          await waitForProject(win.page, [101, 101, 102, 103, 101][i]);
        await w[0].page.waitForSelector(".record");
        await waitForRecords(w[3].page);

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
        if (s4.project !== "101" || s4.view !== "billboard" || !s4.summary.includes("命中 15 / 18"))
          throw new Error(`w5 leaked filter: ${JSON.stringify(s4)}`);
        for (const [i, x] of w.entries()) {
          await run
            .screenshot(x.page, `window-${i}-${[101, 101, 102, 103, 101][i]}.png`)
            .catch(() => null);
        }
        // w2 与 w5 同项目不同焦点/视图共存
        assert.equal(await w[1].page.locator("#readerTitle").textContent(), alphaTitle);
        assert.deepEqual(await issueIds(w[1].page.locator(".graph-node")), alpha.open);
        await Promise.all(w.map((x) => x.context.close()));
        return { summaries: [s0, s1, s2, s3, s4] };
      }),
    );

    cases.push(
      await caseWrap(run, "same-project-read-coalescing", async () => {
        const w = [];
        for (let i = 0; i < 3; i += 1) {
          w.push(await openApp(browser, backend, { path: "/?project=101&view=billboard" }));
          await waitForProject(w[i].page, 101);
          await waitForRecords(w[i].page, { min: 5 });
        }
        // 放慢上游读取，保证三窗的手动同步真实并发
        await control(mock, "delay", { match: { path: "projects/101/issues" }, ms: 600 });
        await resetCounts(mock);
        await Promise.all(w.map(async ({ page }) => {
          const [response] = await Promise.all([
            page.waitForResponse("**/api/projects/101/sync"),
            page.locator("#syncButton").click(),
          ]);
          assert.equal(response.status(), 200);
          await response.finished();
        }));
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
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 5 });
        await page.locator("#filtersButton").click();
        await page.locator("#fBlocked").selectOption("yes");
        await page.locator("#applyFilters").click();
        const hits = page.locator('.record[data-hit="true"]');
        await page.locator('[data-row-open="15"]').waitFor();
        assert.deepEqual(await issueIds(hits), alpha.blockedYes);
        await page.locator('[data-row-open="15"]').click();
        const discussion = page.getByRole("tab", { name: /讨论/ });
        await discussion.click();
        assert.equal(await discussion.getAttribute("aria-selected"), "true");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector("body[data-app-ready='1']");
        await waitForProject(page, 101);
        await page.waitForSelector("#reader[open]", { timeout: 15000 });
        const selectedTab = await discussion.getAttribute("aria-selected");
        const readerTitle = await page.locator("#readerTitle").textContent();
        const summary = await page.locator("#resultSummary").textContent();
        const blocked = await issueIds(hits);
        assert.equal(selectedTab, "true");
        assert.equal(readerTitle, alphaTitle);
        assert.deepEqual(blocked, alpha.blockedYes);
        assert.ok(summary.includes(`命中 ${blocked.length} / ${alpha.total} 条`), summary);
        assert.match(await page.locator("#chips").innerText(), /有开放\s*blocker/);
        await run.screenshot(page, "reload-restored.png");
        await context.close();
        return { summary, readerTitle, selectedTab, blocked };
      }),
    );

    cases.push(
      await caseWrap(run, "deep-link-project-bound", async () => {
        const other = await openApp(browser, backend, { path: "/?project=102&view=billboard&issue=10" });
        await waitForProject(other.page, 102);
        await other.page.getByRole("heading", { name: betaTitle, exact: true }).waitFor();
        const graph = await openApp(browser, backend, {
          path: "/?project=101&view=graph&issue=15",
        });
        await waitForProject(graph.page, 101);
        await graph.page.getByRole("heading", { name: alphaTitle, exact: true }).waitFor();
        await graph.page.getByRole("button", { name: /返回星图/ }).click();
        await graph.page.locator('.graph-node[data-iid="15"]:focus').waitFor();
        assert.deepEqual(await issueIds(graph.page.locator('.graph-node[data-active="true"]')), [15]);
        const nodes = await issueIds(graph.page.locator(".graph-node"));
        assert.deepEqual(nodes, alpha.open);
        assert.equal(await other.page.locator("#readerTitle").textContent(), betaTitle);
        await run.screenshot(graph.page, "deep-link-graph.png");
        await other.context.close();
        await graph.context.close();
        return { betaTitle, alphaTitle, graphNodes: nodes };
      }),
    );

    for (const [id, outcome] of [
      ["old-project-requests-cancelled", "net::ERR_ABORTED"],
      ["late-response-ignored", 200],
    ]) {
      cases.push(await caseWrap(run, id, async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=billboard",
          viewport: { width: 1440, height: 850 },
        });
        await waitForProject(page, 101);
        if (outcome === 200) {
          // 只让被拦截的 Alpha 请求在取消后继续传输，保留应用自身的 AbortSignal 和项目校验。
          await page.evaluate(() => {
            const fetch = window.fetch;
            window.fetch = (input, options) => {
              const url = new URL(input, location.href);
              const held = url.pathname === "/api/v2/projects/101/issues/10" ||
                (url.pathname === "/api/v2/projects/101/billboard" && url.searchParams.get("q") === "#10");
              return fetch(input, held ? { ...options, signal: undefined } : options);
            };
          });
        }
        const openTen = () => page.locator('[data-row-open="10"]').click();
        const releaseReader = await holdResponse(
          page, (url) => url.pathname === "/api/v2/projects/101/issues/10", openTen,
        );
        const releaseList = await holdResponse(
          page, (url) => url.pathname === "/api/v2/projects/101/billboard" && url.searchParams.get("q") === "#10",
          () => page.locator("#query").fill("#10"),
        );
        await page.locator("#repository").click();
        await page.waitForSelector("#repositoryDialog[open]");
        await page.locator(".repo-choice", { hasText: "Beta" }).click();
        await waitForProject(page, 102);
        await waitForRecords(page, { min: 5 });
        await openTen();
        await page.getByRole("heading", { name: betaTitle, exact: true }).waitFor();
        const list = await releaseList();
        const reader = await releaseReader();
        assert.equal(list, outcome);
        assert.equal(reader, outcome);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const state = await page.evaluate(() => ({
          project: document.body.dataset.projectId,
          records: document.querySelectorAll(".record").length,
          hasErrorPanel: !!document.querySelector(".auth-panel"),
          firstRecord: document.querySelector(".record .title")?.textContent ?? "",
        }));
        const body = fixtures.datasets.issues[102].find((issue) => issue.iid === 10).description.split("\n")[0];
        async function checkReader() {
          assert.equal(new URL(page.url()).searchParams.get("project"), "102");
          assert.match(await page.locator("#readerProject").textContent(), /team\/beta/);
          assert.equal(await page.locator("#readerTitle").textContent(), betaTitle);
          assert.ok((await page.locator("#reader[open] .p-body-card .p-reader-copy").textContent()).includes(body));
        }
        await checkReader();
        const titles = await page.locator(".record .title").allTextContents();
        const expected = fixtures.datasets.issues[102].filter((issue) => issue.state === "opened")
          .map((issue) => `#${issue.iid} ${issue.title}`);
        assert.deepEqual(titles.sort(), expected.sort());
        if (state.project !== "102")
          throw new Error(`late response overwrote project: ${JSON.stringify(state)}`);
        if (state.hasErrorPanel) throw new Error("late response rendered as error");
        if (!state.firstRecord.includes("Beta"))
          throw new Error(`alpha content leaked: ${state.firstRecord}`);
        await run.screenshot(page, id + ".png");
        await page.locator("#readerClose").click();
        await page.locator("#reader[open]").waitFor({ state: "hidden" });
        const rereads = [];
        page.on("request", request => {
          if (new URL(request.url()).pathname.endsWith("/issues/10")) rereads.push(request.url());
        });
        await openTen();
        await page.getByRole("heading", { name: betaTitle, exact: true }).waitFor();
        await checkReader();
        assert.deepEqual(rereads, [], "reopen Beta #10 from its own cache");
        await context.close();
        return { ...state, list, reader, betaTitle, rereads };
      }));
    }

    cases.push(
      await caseWrap(run, "browser-history-restores", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=billboard",
          viewport: { width: 760, height: 850 },
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 5 });
        await page.getByRole("button", { name: "全部展开", exact: true }).click();
        const rows = page.locator('.record[data-hit="true"]');
        assert.deepEqual(await issueIds(rows), alpha.open);
        const scrollBefore = await page.locator("#mainContent").evaluate((list) => {
          list.scrollTop = 200;
          return list.scrollTop;
        });
        assert.equal(scrollBefore, 200, "Billboard must scroll before leaving");
        await page.locator('button[data-view="graph"]').click();
        const zoom = page.getByTestId("star-zoom-label");
        const zoomBefore = await zoom.innerText();
        await page.locator("#starSky").hover();
        await page.mouse.wheel(0, -240);
        await page.waitForFunction(
          (before) => parseInt(document.querySelector("#starZoomLabel").textContent) > before,
          parseInt(zoomBefore),
        );
        const zoomAfter = await zoom.innerText();
        await page.goBack();
        await waitForRecords(page);
        assert.deepEqual(await issueIds(rows), alpha.open);
        const restored = await page.evaluate(() => ({
          project: document.body.dataset.projectId,
          view: document.body.dataset.view,
          scrollTop: document.querySelector("#mainContent").scrollTop,
        }));
        if (restored.project !== "101" || restored.view !== "billboard")
          throw new Error(`back did not restore Billboard: ${JSON.stringify(restored)}`);
        if (Math.abs(restored.scrollTop - scrollBefore) > 40)
          throw new Error(`scroll not restored: ${restored.scrollTop}`);
        await page.goForward();
        await waitForProject(page, 101);
        await page.locator(".graph-node").first().waitFor();
        const zoomRestored = await zoom.innerText();
        await run.screenshot(page, "history-forward-graph.png");
        if (zoomRestored !== zoomAfter)
          throw new Error(`camera not preserved across history: ${zoomAfter} -> ${zoomRestored}`);
        await context.close();
        return { restored, zoomBefore, zoomAfter, zoomRestored };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
