// AC 性能（直跑路径）：本地确定性数据源、20 项目 / 5 窗口 / 单项目 10000 Issue / 单图 500 节点；
// 断言下沉到 suite 内部：热切换 p95≤120ms、筛选 p95≤50ms、图可交互 p95≤180ms（契约 2026-09-11 收紧预算），
// 直跑 run.mjs 超标即退出码非 0（H1），不再依赖 verify.mjs 才会红。
import { caseWrap, setupSuite, openApp, requestCounts, resetCounts } from "../lib/harness.mjs";
import { waitForProject, waitForRecords, waitForGraphNodes } from "../lib/browser.mjs";
import {
  switchMeasure,
  filterMeasure,
  graphMeasure,
  inputCheck,
  p95Frozen,
  BUDGETS,
} from "../lib/perf-measure.mjs";
import { startBackend } from "../lib/product.mjs";

const SAMPLES = 20;

function assertBudget(metric, values, limit) {
  if (values.length !== SAMPLES)
    throw new Error(`${metric}: 样本数 ${values.length} != ${SAMPLES}`);
  if (values.some((n) => !Number.isFinite(n) || n <= 0)) throw new Error(`${metric}: 存在非正样本`);
  const value = p95Frozen(values);
  if (value > limit)
    throw new Error(`${metric}: p95 ${Math.round(value)}ms > ${limit}ms（实测基线 45/17/62ms）`);
  return value;
}

export async function run({ run, fixtures }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run, {
    auditBatchSize: 5,
    fullEvery: 1000,
  });
  const cases = [];
  const measurements = { "hot-switch": [], "filter-result": [], "graph-interactive": [] };

  try {
    // 注册可用项目为常用仓库：team/disabled 是访问样例（Issue 功能禁用），性能规模取其余 20 个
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

    // 5 个常驻窗口：跨项目并发在线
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
      await caseWrap(run, "five-hundred-nodes", async () => {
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

    // ── 热项目切换 ──
    cases.push(
      await caseWrap(run, "hot-switch", async () => {
        const page = residentWindows[0].page; // 当前 101
        await page.bringToFront();
        // 预热一次（不计时）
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
        const p95Value = assertBudget(
          "hot-switch",
          measurements["hot-switch"],
          BUDGETS["hot-switch"],
        );
        await run.screenshot(page, "perf-hot-switch.png");
        return {
          p95: p95Value,
          budget: BUDGETS["hot-switch"],
          samples: measurements["hot-switch"].length,
        };
      }),
    );

    // ── 列表筛选（10000 Issue 完整结果计数 + 首屏渲染） ──
    cases.push(
      await caseWrap(run, "filter-result", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=list" });
        const page = win.page;
        await waitForProject(page, 104);
        await waitForRecords(page, { min: 100 });
        const expectedCount = (state) =>
          fixtures.datasets.issues[104].filter(
            (issue) =>
              issue.state === (state === "open" ? "opened" : "closed") && !issue.assignees.length,
          ).length;
        await filterMeasure(page, { stateValue: "closed", expectedCount: expectedCount("closed") }); // 预热
        for (let i = 0; i < SAMPLES; i += 1) {
          const state = i % 2 === 0 ? "open" : "closed";
          const ms = await filterMeasure(page, {
            stateValue: state,
            expectedCount: expectedCount(state),
          });
          measurements["filter-result"].push(ms);
        }
        const p95Value = assertBudget(
          "filter-result",
          measurements["filter-result"],
          BUDGETS["filter-result"],
        );
        await run.screenshot(page, "perf-filter.png");
        await win.context.close();
        return {
          p95: p95Value,
          budget: BUDGETS["filter-result"],
          samples: measurements["filter-result"].length,
        };
      }),
    );

    // ── 500 节点图可交互 ──
    cases.push(
      await caseWrap(run, "graph-interactive", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=graph&issue=1" });
        const page = win.page;
        await waitForProject(page, 104);
        // 首次打开：按需补齐 500 节点 links 后入图（预热，不计时）
        await waitForGraphNodes(page, { min: 500, timeout: 60000 });
        // 每个样本计时后做真实输入检查：滚轮可改变画布、节点可点击（不计入时间）
        await graphMeasure(page); // 预热
        await inputCheck(page);
        for (let i = 0; i < SAMPLES; i += 1) {
          const ms = await graphMeasure(page);
          measurements["graph-interactive"].push(ms);
          if (i % 5 === 0) await inputCheck(page);
        }
        await inputCheck(page);
        const p95Value = assertBudget(
          "graph-interactive",
          measurements["graph-interactive"],
          BUDGETS["graph-interactive"],
        );
        await run.screenshot(page, "perf-graph-500.png");
        run.addJson("perf-samples.json", measurements);
        await win.context.close();
        return {
          p95: p95Value,
          budget: BUDGETS["graph-interactive"],
          samples: measurements["graph-interactive"].length,
        };
      }),
    );

    for (const win of residentWindows) await win.context.close();

    run.addJson("perf-request-counts.json", (await requestCounts(mock)).counts);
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
