// AC-006 同步：可见 30 秒增量、切回 5 秒内、隐藏/无消费者不轮询、同项目一轮 inflight、
// 增量不重扫、links/删除对账、失败保留快照、阅读新版本提示。受控时钟 + 请求计数证明。
import {
  caseWrap,
  setupSuite,
  addAndSync,
  control,
  openApp,
  requestCounts,
  resetCounts,
} from "../lib/harness.mjs";
import { startBackend } from "../lib/product.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";
import { join } from "node:path";

export async function run({ run, fixtures }) {
  // intervalScale=0.002：退避阶梯缩到 30ms/60ms/…，真实节奏的调度语义在受控时间内可观测。
  const { mock, backend, browser, cleanup } = await setupSuite(run, {
    auditBatchSize: 50,
    fullEvery: 1000,
    intervalScale: 0.002,
  });
  const cases = [];
  const listCount = async (projectId) =>
    (await requestCounts(mock)).counts[`issues-list#${projectId}`] ?? 0;

  try {
    await addAndSync(backend, mock, "team/alpha");
    await addAndSync(backend, mock, "team/beta");

    const openClockWindow = async (project = 101, path) => {
      const win = await openApp(browser, backend, {
        path: path ?? `/?project=${project}&view=list`,
        clock: true,
      });
      await waitForProject(win.page, project);
      await waitForRecords(win.page, { min: 5 });
      return win;
    };

    cases.push(
      await caseWrap(run, "backend-cadence-ladder", async () => {
        // A3：调度在后端。窗口订阅（SSE）后按阶梯轮询；上游零变化时轮次以条件请求 304 收工。
        const win = await openClockWindow();
        await resetCounts(mock);
        await new Promise((r) => setTimeout(r, 1200));
        const rounds = await listCount(101);
        if (rounds < 3)
          throw new Error(`scaled cadence produced ${rounds} rounds in 1.2s (expected >=3)`);
        const entries = (await requestCounts(mock)).entries.filter((e) => e.kind === "issues-list");
        if (!entries.length || !entries[0].path.includes("updated_after="))
          throw new Error("incremental param missing");
        const afterChange = await control(mock, "updateIssue", {
          project: 101,
          iid: 12,
          patch: { title: "节奏锚点：标题已更新" },
        });
        if (!afterChange.ok) throw new Error("mock update failed");
        await new Promise((r) => setTimeout(r, 900));
        const roundsAfter = await listCount(101);
        if (roundsAfter <= rounds) throw new Error("no round after upstream change");
        await win.context.close();
        return { rounds, roundsAfter };
      }),
    );

    cases.push(
      await caseWrap(run, "foreground-resubscribe-immediate", async () => {
        // A4/A5：隐藏=退订（不轮询）；切回=重新订阅，距上轮过半程即立刻补一轮。
        const win = await openApp(browser, backend, {
          path: "/?project=101&view=list",
          clock: true,
          visibilityShim: true,
        });
        await waitForProject(win.page, 101);
        await waitForRecords(win.page, { min: 5 });
        const page = win.page;
        await resetCounts(mock);
        await page.evaluate(() => window.__setVisibility("hidden"));
        await new Promise((r) => setTimeout(r, 800));
        const hiddenCount = await listCount(101);
        if (hiddenCount !== 0) throw new Error(`hidden page still polled: ${hiddenCount} rounds`);
        const started = Date.now();
        await page.evaluate(() => window.__setVisibility("visible"));
        let seen = 0;
        for (let i = 0; i < 50 && !seen; i += 1) {
          await new Promise((r) => setTimeout(r, 100));
          seen = await listCount(101);
        }
        const elapsed = Date.now() - started;
        if (!seen) throw new Error("resubscribe did not trigger a round");
        if (elapsed > 5000) throw new Error(`resubscribe round took ${elapsed}ms (>5000)`);
        await win.context.close();
        return { hiddenCount, elapsedMs: elapsed };
      }),
    );

    cases.push(
      await caseWrap(run, "windows-closed-no-consumer-idle", async () => {
        // A5：全部窗口关闭 → 消费者归零 → no-consumer idle，不轮询。
        const win = await openClockWindow();
        await win.context.close();
        await new Promise((r) => setTimeout(r, 80));
        await resetCounts(mock);
        await new Promise((r) => setTimeout(r, 1500));
        const counts = (await requestCounts(mock)).counts;
        const alphaTraffic = Object.entries(counts)
          .filter(([key]) => key.endsWith("#101"))
          .reduce((sum, [, n]) => sum + n, 0);
        if (alphaTraffic !== 0)
          throw new Error(`no-consumer backend polled: ${JSON.stringify(counts)}`);
        const diag = await backend.api("/api/diagnostics");
        if (diag.json.schedule.consumers !== 0)
          throw new Error(`consumers after close: ${diag.json.schedule.consumers}`);
        return { counts, consumers: diag.json.schedule.consumers };
      }),
    );

    cases.push(
      await caseWrap(run, "five-windows-one-schedule", async () => {
        // A6：5 个窗口看同一项目 → 后端一份调度；每轮恰好 1 次列表请求，不随窗口数倍增。
        const windows = [];
        for (let i = 0; i < 5; i++) windows.push(await openClockWindow());
        const diagOpen = await backend.api("/api/diagnostics");
        if (diagOpen.json.schedule.consumers !== 5)
          throw new Error(`consumers: ${diagOpen.json.schedule.consumers} != 5`);
        await resetCounts(mock);
        await new Promise((r) => setTimeout(r, 1200));
        const rounds = await listCount(101);
        const counts = (await requestCounts(mock)).counts;
        if (rounds < 1) throw new Error("no scheduled rounds with consumers");
        if ((counts["issues-list#101"] ?? 0) !== rounds)
          throw new Error(`list requests ${counts["issues-list#101"]} != rounds ${rounds}`);
        for (const win of windows) await win.context.close();
        return { rounds, consumers: 5 };
      }),
    );

    cases.push(
      await caseWrap(run, "incremental-no-full-rescan", async () => {
        const megaBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: join(run.rootDir, "sync-env", "backend-mega"),
          auditBatchSize: 5,
          fullEvery: 1000,
        });
        try {
          await megaBackend.api("/api/projects", {
            method: "POST",
            body: JSON.stringify({ address: `${mock.baseUrl}/scale/mega` }),
          });
          const initial = await megaBackend.api("/api/projects/104/sync", {
            method: "POST",
            body: JSON.stringify({ reason: "manual" }),
          });
          if (initial.json.summary.total !== 10000) throw new Error("initial sync incomplete");
          await control(mock, "updateIssue", {
            project: 104,
            iid: 600,
            patch: { title: "增量锚点：标题已更新" },
          });
          await resetCounts(mock);
          const incremental = await megaBackend.api("/api/projects/104/sync", {
            method: "POST",
            body: JSON.stringify({ reason: "manual" }),
          });
          const counts = (await requestCounts(mock)).counts;
          const listPages = counts["issues-list#104"] ?? 0;
          if (listPages !== 1)
            throw new Error(`incremental used ${listPages} list pages (expected 1)`);
          const entries = (await requestCounts(mock)).entries;
          const firstList = entries.find((e) => e.kind === "issues-list");
          if (!firstList?.path.includes("updated_after="))
            throw new Error("no updated_after on incremental");
          if (!incremental.json.changes.updated.includes(600))
            throw new Error("change not detected");
          if (incremental.json.full) throw new Error("round flagged as full");
          const log = await megaBackend.api("/api/projects/104/synclog");
          const last = log.json.entries.at(-1);
          // A7 计数对账取代固定 detail 探测：增量轮 list=1 + count=1，detail 探测为 0。
          if (
            last.requests.list !== 1 ||
            last.requests.detail !== 0 ||
            !last.requests.countReconciled
          ) {
            throw new Error(
              `synclog mismatch (A7 count reconciliation): ${JSON.stringify(last.requests)}`,
            );
          }
          if ((last.writeCount ?? 0) > 1)
            throw new Error(`single-round write count ${last.writeCount} > 1`);
          run.addJson("incremental-synclog.json", log.json.entries.slice(-3));
          return { listPages, requests: last.requests, full: last.full };
        } finally {
          await megaBackend.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "link-change-and-delete-reconciliation", async () => {
        // links 新增：真实 GitLab 在 link 变化时 bump 两端 updated_at → 增量轮捕获（时间戳不 bump 的静默 link 变化按 A1 语义留给兜底轮，budget suite 另测）
        await control(mock, "addLink", { project: 101, a: 12, b: 16 });
        const s1 = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        if (
          !s1.json.changes.linksAdded.some(
            ([a, b]) => (a === 12 && b === 16) || (a === 16 && b === 12),
          )
        ) {
          throw new Error(`link add not reconciled: ${JSON.stringify(s1.json.changes)}`);
        }
        const detail = await backend.api("/api/projects/101/issues/12");
        if (!detail.json.issue.relations.some((r) => r.kind === "relates" && r.iid === 16))
          throw new Error("new link not visible in relations");
        await control(mock, "removeLink", { project: 101, a: 12, b: 16 });
        const unlinked = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: "{}",
        });
        if (!unlinked.json.changes.linksRemoved.some(([a, b]) => a === 12 && b === 16))
          throw new Error("unlink not reconciled");
        // 删除：老 issue 的删除不产生 updated_after 信号，列表 304 挡不住它（A8 边界）→ 全量兜底轮对账（K9）
        await control(mock, "deleteIssue", { project: 101, iid: 14 });
        const s2 = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "full" }),
        });
        if (!s2.json.changes.removed.includes(14))
          throw new Error(`deletion not reconciled: ${JSON.stringify(s2.json.changes)}`);
        const after = await backend.api("/api/projects/101/issues");
        if (after.json.total !== 17) throw new Error(`total after delete: ${after.json.total}`);
        const detail13 = await backend.api("/api/projects/101/issues/13");
        if (detail13.json.issue.relations.some((r) => r.iid === 14))
          throw new Error("stale link to deleted issue kept");
        // 状态变化对账
        await control(mock, "updateIssue", { project: 101, iid: 12, patch: { state: "closed" } });
        const s3 = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        if (!s3.json.changes.stateChanges.some((c) => c.iid === 12 && c.to === "closed"))
          throw new Error("state change not reconciled");
        run.addJson("reconciliation-changes.json", {
          s1: s1.json.changes,
          s2: s2.json.changes,
          s3: s3.json.changes,
        });
        return { removed: s2.json.changes.removed, stateChanges: s3.json.changes.stateChanges };
      }),
    );

    cases.push(
      await caseWrap(run, "failure-retains-snapshot", async () => {
        const win = await openApp(browser, backend, {
          path: "/?project=101&view=list",
          clock: true,
          viewport: { width: 760, height: 640 },
        });
        await waitForProject(win.page, 101);
        await waitForRecords(win.page, { min: 10 });
        const page = win.page;
        try {
          await page.locator("#toggleFlat").click();
          await page.locator('[data-filter-status="all"]').click();
          await waitForRecords(page, { min: 17 });
          const beforeRecords = await page.locator(".record").evaluateAll(rows => rows.map(row => row.dataset.iid));
          await page.evaluate(() => {
            document.querySelector("#mainContent").scrollTop = 130;
          });
          await control(mock, "fail", {
            mode: "network",
            match: { path: "projects/101" },
            times: 50,
          });
          await page.clock.fastForward(30000);
          await page.waitForFunction(
            () => document.querySelector("#syncButton").textContent.includes("离线快照"),
            null,
            { timeout: 15000 },
          );
          const barText = await page.locator("#updateBar").textContent();
          if (!barText.includes("连接失败") || !barText.includes("保留最后同步的快照"))
            throw new Error(`offline bar: ${barText}`);
          await page.waitForTimeout(400);
          const state = await page.evaluate(() => ({
            records: Array.from(document.querySelectorAll(".record"), row => row.dataset.iid),
            scrollTop: Math.round(document.querySelector("#mainContent").scrollTop),
          }));
          if (new Set(beforeRecords).size !== 17 || state.records.join() !== beforeRecords.join())
            throw new Error(
              `snapshot lost on failure: ${state.records} != ${beforeRecords} records`,
            );
          if (Math.abs(state.scrollTop - 130) > 40)
            throw new Error(`viewport reset on failure: ${state.scrollTop}`);
          await run.screenshot(page, "offline-snapshot-retained.png");
          await control(mock, "clearFailures");
          await page
            .locator("#updateBar button", { hasText: "重试" })
            .click({ timeout: 3000 })
            .catch(() => {});
          await page.waitForFunction(
            () => document.querySelector("#syncButton").textContent.includes("已同步"),
            null,
            { timeout: 15000 },
          );
          return { barText, state };
        } finally {
          await control(mock, "clearFailures").catch(() => {});
          await win.context.close().catch(() => {});
        }
      }),
    );

    cases.push(
      await caseWrap(run, "reading-version-prompt", async () => {
        const win = await openClockWindow();
        const page = win.page;
        const before = (await backend.api("/api/v2/projects/101/billboard")).json.resourceState.lastCheckedAt;
        await control(mock, "updateIssue", {
          project: 101,
          iid: 12,
          patch: { description: "Part of #10\nBlocked by: #11\n\n阅读版本的正文更新载荷。" },
        });
        await page.clock.fastForward(30000);
        await page.waitForFunction(
          () =>
            document.querySelector("#updateBar") &&
            !document.querySelector("#updateBar").classList.contains("hidden"),
          null,
          { timeout: 15000 },
        );
        await run.screenshot(page, "pending-changes.png");
        // prompt 的同步时间随批次加载更新为新水位
        await page.locator("#toggleFlat").click();
        await page.locator('[data-filter-status="all"]').click();
        await page.locator('[data-row-open="12"]').click();
        await page.waitForSelector("#reader[open]");
        await page.locator('[data-reader-tab="prompt"]').click();
        const promptText = await page.locator(".prompt-text").inputValue();
        const syncLine = promptText.split("\n").find((l) => l.startsWith("同步时间："));
        const afterTime = syncLine.replace("同步时间：", "");
        if (!afterTime || afterTime === "未同步") throw new Error("sync time missing in prompt");
        if (!(Date.parse(afterTime) > Date.parse(before)))
          throw new Error(`sync time not advanced: ${before} -> ${syncLine}`);
        if (!promptText.includes("阅读版本的正文更新载荷。"))
          throw new Error(`updated body not in payload: ${promptText}`);
        await win.context.close();
        return { syncLine };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
