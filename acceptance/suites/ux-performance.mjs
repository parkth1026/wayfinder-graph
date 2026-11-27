// D-06 ux-performance（冻结路径）：verify.mjs performance 的实际载体。
// 受 verification-spec.json 冻结规格约束：8 个 case ID、fixture 4 项（20 项目/5 窗口/10000 Issue/500 节点）、
// 每指标恰好 20 个正数原始样本、evidence runtime-metadata/assertions/browser-trace。
// 断言同样下沉：p95（sorted[18] 形态）超 120/50/180ms 即本 suite 红，不依赖 verify.mjs 才会红。
import { caseWrap } from "../lib/harness.mjs";
import { requestCounts, openApp } from "../lib/ux-harness.mjs";
import { waitForProject, waitForRecords, waitForGraphNodes } from "../lib/browser.mjs";
import {
  switchMeasure,
  filterMeasure,
  graphMeasure,
  inputCheck,
  p95Frozen,
  BUDGETS,
} from "../lib/perf-measure.mjs";

const SAMPLES = 20;

function assertSamples(metric, values) {
  if (values.length !== SAMPLES)
    throw new Error(`${metric}: 样本数 ${values.length} != ${SAMPLES}（冻结规格要求恰好 20）`);
  if (values.some((n) => !Number.isFinite(n) || n <= 0))
    throw new Error(`${metric}: 存在非正或非有限样本`);
}

export async function run({ run, fixtures, rootDir }) {
  void rootDir;
  const expect = fixtures.expectations;
  const { setupUxSuite } = await import("../lib/ux-harness.mjs");
  const { mockGitLab, gitlab: backend, browser, cleanup } = await setupUxSuite(run, fixtures);
  const mock = mockGitLab;
  const cases = [];
  const measurements = { "hot-switch": [], "filter-result": [], "graph-interactive": [] };
  const inputChecks = { count: 0 };

  const assertBudget = (metric, limit) => {
    assertSamples(metric, measurements[metric]);
    const value = p95Frozen(measurements[metric]);
    if (value > limit)
      throw new Error(
        `${metric}: p95 ${Math.round(value)}ms > ${limit}ms（实测基线 45/17/62ms，预算为 2-3 倍余量）`,
      );
    return value;
  };

  try {
    const usable = fixtures.datasets.projects.filter((p) => p.issuesEnabled !== false);
    if (usable.length !== 20) throw new Error(`usable projects ${usable.length} != 20`);
    for (const project of usable) {
      const add = await backend.api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ address: `${mock.baseUrl}/${project.path}` }),
      });
      if (add.status !== 200)
        throw new Error(`register ${project.path} failed: ${JSON.stringify(add.json)}`);
    }
    await backend.api("/api/projects/101/sync", {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });
    await backend.api("/api/projects/103/sync", {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });
    const megaSync = await backend.api("/api/projects/104/sync", {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });

    cases.push(
      await caseWrap(run, "twenty-projects", async () => {
        const list = (await backend.api("/api/projects")).json;
        if (list.projects.length !== 20) throw new Error(`projects: ${list.projects.length}`);
        await run.addJson(
          "project-list.json",
          list.projects.map((p) => ({ id: p.id, path: p.path })),
        );
        return { count: list.projects.length };
      }),
    );

    cases.push(
      await caseWrap(run, "ten-thousand-issues", async () => {
        if (megaSync.json.summary.total !== 10000)
          throw new Error(`mega: ${megaSync.json.summary.total}`);
        return { total: megaSync.json.summary.total };
      }),
    );

    const residentWindows = [];
    for (const projectId of [101, 102, 103, 108, 110]) {
      const win = await openApp(browser, backend, { path: `/?project=${projectId}&view=list` });
      await waitForProject(win.page, projectId);
      await waitForRecords(win.page, { min: 1 });
      residentWindows.push(win);
    }

    cases.push(
      await caseWrap(run, "five-windows", async () => {
        const states = [];
        for (const win of residentWindows) {
          const state = await win.page.evaluate(() => ({
            project: document.body.dataset.projectId,
            records: document.querySelectorAll(".record").length,
            ready: document.body.dataset.appReady,
          }));
          if (state.ready !== "1" || state.records < 1)
            throw new Error(`window not interactive: ${JSON.stringify(state)}`);
          states.push(state);
        }
        await Promise.all(
          residentWindows.slice(0, 3).map((w, i) => run.screenshot(w.page, `perf-window-${i}.png`)),
        );
        return { states };
      }),
    );

    cases.push(
      await caseWrap(run, "five-hundred-rendered-nodes", async () => {
        const graph = await backend.api("/api/projects/104/graph?focus=1");
        if (graph.json.scope.shownNodes !== expect.mega.graphMap1NodeCount) {
          throw new Error(
            `graph nodes: ${graph.json.scope.shownNodes} != ${expect.mega.graphMap1NodeCount}`,
          );
        }
        if (graph.json.scope.shownNodes < 500) throw new Error("scope below 500");
        return { shownNodes: graph.json.scope.shownNodes };
      }),
    );

    cases.push(
      await caseWrap(run, "hot-switch-p95", async () => {
        const page = residentWindows[0].page;
        await page.bringToFront();
        await switchMeasure(page, { targetId: 104, excludeText: "Alpha" });
        await page.waitForTimeout(300);
        await switchMeasure(page, { targetId: 101, excludeText: "规模" });
        await page.waitForTimeout(300);
        for (let i = 0; i < SAMPLES; i += 1) {
          if ((await page.locator("body").getAttribute("data-project-id")) !== "101")
            throw new Error("sample must start at Alpha");
          const ms = await switchMeasure(page, { targetId: 104, excludeText: "Alpha" });
          measurements["hot-switch"].push(ms);
          await switchMeasure(page, { targetId: 101, excludeText: "规模" });
          await page.waitForTimeout(150);
        }
        const p95Value = assertBudget("hot-switch", BUDGETS["hot-switch"]);
        await run.screenshot(page, "perf-hot-switch.png");
        return { p95: p95Value, budget: BUDGETS["hot-switch"], samples: SAMPLES };
      }),
    );

    cases.push(
      await caseWrap(run, "filter-result-p95", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=list" });
        const page = win.page;
        await waitForProject(page, 104);
        await waitForRecords(page, { min: 100 });
        const expectedCount = (state) =>
          fixtures.datasets.issues[104].filter(
            (issue) =>
              issue.state === (state === "open" ? "opened" : "closed") && !issue.assignees.length,
          ).length;
        await filterMeasure(page, { stateValue: "closed", expectedCount: expectedCount("closed") });
        for (let i = 0; i < SAMPLES; i += 1) {
          const state = i % 2 === 0 ? "open" : "closed";
          const ms = await filterMeasure(page, {
            stateValue: state,
            expectedCount: expectedCount(state),
          });
          measurements["filter-result"].push(ms);
        }
        const p95Value = assertBudget("filter-result", BUDGETS["filter-result"]);
        await run.screenshot(page, "perf-filter.png");
        await win.context.close();
        return { p95: p95Value, budget: BUDGETS["filter-result"], samples: SAMPLES };
      }),
    );

    cases.push(
      await caseWrap(run, "graph-interactive-p95", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=graph&issue=1" });
        const page = win.page;
        await waitForProject(page, 104);
        await waitForGraphNodes(page, { min: 500, timeout: 60000 });
        await graphMeasure(page);
        await inputCheck(page);
        inputChecks.count += 1;
        for (let i = 0; i < SAMPLES; i += 1) {
          const ms = await graphMeasure(page);
          measurements["graph-interactive"].push(ms);
          if (i % 5 === 0) {
            await inputCheck(page);
            inputChecks.count += 1;
          }
        }
        await inputCheck(page);
        inputChecks.count += 1;
        const p95Value = assertBudget("graph-interactive", BUDGETS["graph-interactive"]);
        await run.screenshot(page, "perf-graph-500.png");
        await win.context.close();
        return { p95: p95Value, budget: BUDGETS["graph-interactive"], samples: SAMPLES };
      }),
    );

    cases.push(
      await caseWrap(run, "twenty-real-input-samples", async () => {
        for (const metric of Object.keys(measurements)) assertSamples(metric, measurements[metric]);
        if (inputChecks.count < 3) throw new Error(`real input checks: ${inputChecks.count} < 3`);
        run.addJson("perf-samples.json", measurements);
        run.addJson("perf-input-checks.json", { count: inputChecks.count });
        return { samplesPerMetric: SAMPLES, inputChecks: inputChecks.count };
      }),
    );

    for (const win of residentWindows) await win.context.close();
    run.addJson("perf-request-counts.json", (await requestCounts(mock)).counts, "request-log");
  } finally {
    await cleanup();
  }

  return {
    cases,
    extra: {
      fixture: { projects: 20, windows: 5, issues: 10000, graphNodes: 500 },
      measurements,
    },
  };
}
