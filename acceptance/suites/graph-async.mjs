// AC-004：快照优先套件——150ms 延迟注入 + ≥500 stale 节点下 graph 即返 p95 ≤50ms（样本 ≥100）、
// links 段（staleCount/staleIids/reconciling/truncated）、links-reconciled / links-reconcile-blocked
// 事件序列、followUps 并入 staleRemaining、多窗口不同 focus 引用计数不互踩。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { caseWrap, setupSuite, control, requestCounts, resetCounts } from "../lib/harness.mjs";
import { startMockGitHub } from "../lib/mock-github.mjs";
import { startBackend } from "../lib/product.mjs";
import { launchBrowser, newWindow, waitForProject, waitForGraphNodes } from "../lib/browser.mjs";

const PRODUCT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const WARMUP = 10;
const SAMPLES = 110;

/** 外科手术配套：重置令牌桶为满桶——前面的用例在同一 mock/dataDir 上消耗了令牌，
 * 后续补齐会按 4s/枚爬行，把「事件语义」用例拖成分钟级超时。验收隔离环境下重置合法
 * （真实产品的桶跨启动持久化语义由 budget/quota 套件覆盖）。
 * 双池 schema 全满：interactive 40 / background 1000（产品默认池参数）。 */
function resetBucket(dataDir) {
  writeFileSync(
    join(dataDir, "ratelimit.json"),
    JSON.stringify({
      schemaVersion: 2,
      interactive: { available: 40 },
      background: { available: 1000 },
      retryAfterUntil: null,
      savedAt: Date.now(),
    }),
    "utf8",
  );
}

/** 文件手术：把快照中目标 iid 的 linksFetchedAtKey 置空 → 重新制造 stale（配合后端重启生效）。 */
function restaleLinks(dataDir, projectId, { all = false, iids = [] } = {}) {
  const file = join(dataDir, "snapshots", `${projectId}.json`);
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  for (const [iid, issue] of Object.entries(snapshot.issues)) {
    if (all || iids.includes(Number(iid))) issue.linksFetchedAtKey = null;
  }
  writeFileSync(file, JSON.stringify(snapshot));
}

/** 页内订阅 links SSE 事件（列表视图页——不触发图请求，保证订阅先于补齐启动）。 */
async function subscribeLinks(page, projectId) {
  await page.evaluate(async (pid) => {
    window.__linksEvents = [];
    const source = new EventSource(`/api/events?projects=${pid}`);
    source.addEventListener("links-reconciled", (e) =>
      window.__linksEvents.push(["links-reconciled", JSON.parse(e.data)]),
    );
    source.addEventListener("links-reconcile-blocked", (e) =>
      window.__linksEvents.push(["links-reconcile-blocked", JSON.parse(e.data)]),
    );
    await new Promise((r) => setTimeout(r, 400));
  }, projectId);
}

/** 等页内事件列表出现满足条件的事件。 */
function waitEvent(page, predicate, timeoutMs = 90000) {
  return page.evaluate(
    ({ timeoutMs }) =>
      new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs;
        const poll = () => {
          const list = window.__linksEvents ?? [];
          const hit = list.find((args) => {
            const [name, data] = args;
            return name === "links-reconciled" && data.staleRemaining === 0;
          });
          if (hit || Date.now() > deadline) resolve(hit ?? null);
          else setTimeout(poll, 400);
        };
        poll();
      }),
    { timeoutMs },
  );
}

export async function run({ run, fixtures, rootDir }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run, {
    auditBatchSize: 50,
    fullEvery: 1000,
  });
  const cases = [];
  const extraWindows = [];
  try {
    await backend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${mock.baseUrl}/scale/mega` }),
    });
    // 首轮全量同步（full round 不做 links 即时对账 → 图范围节点 links 全部 stale）。
    const sync = await backend.api("/api/projects/104/sync", {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });
    if (sync.status !== 200) throw new Error(`mega 同步失败：${sync.status}`);

    cases.push(
      await caseWrap(run, "graph-instant-under-latency-p95", async () => {
        // B1：150ms/请求上游延迟 + 500 stale 节点，graph 端点本地即返 p95 ≤50ms（样本 ≥100，预热不计）。
        await control(mock, "delay", { match: { path: "/links" }, ms: 150 });
        try {
          const first = await backend.api("/api/projects/104/graph?focus=1");
          if (first.status !== 200) throw new Error(`graph: ${first.status}`);
          const nodeCount = first.json.nodes.length;
          if (nodeCount < 500) throw new Error(`节点 ${nodeCount} < 500（fixture 前置失效）`);
          if (first.json.links?.staleCount == null)
            throw new Error(`响应缺 links 段：${Object.keys(first.json).join(",")}`);
          const samples = [];
          for (let i = 0; i < WARMUP + SAMPLES; i += 1) {
            const t0 = performance.now();
            const r = await backend.api("/api/projects/104/graph?focus=1");
            const dt = performance.now() - t0;
            if (r.status !== 200) throw new Error(`graph ${r.status}`);
            samples.push(dt);
          }
          const counted = samples.slice(WARMUP).sort((a, b) => a - b);
          const p95 = counted[Math.ceil(0.95 * counted.length) - 1];
          const p50 = counted[Math.ceil(0.5 * counted.length) - 1];
          if (p95 > 50)
            throw new Error(`graph 即返 p95=${p95.toFixed(1)}ms > 50ms（上游状态影响了交互）`);
          if (counted.length < 100) throw new Error(`样本 ${counted.length} < 100`);
          run.addJson("graph-latency-samples.json", { samples: counted.map(Math.round), p50, p95 });
          return { samples: counted.length, p50: Math.round(p50), p95: Math.round(p95) };
        } finally {
          await control(mock, "clearFailures");
        }
      }),
    );

    cases.push(
      await caseWrap(run, "links-section-bounded", async () => {
        // §6a：staleIids 有界（≤64），超界截断并置 truncated；reconciling=true。
        // 重新制造全量 stale：置 links 延迟 + 推高 updatedAt 不可行——改用重置快照的 linksFetchedAtKey：
        // 直接删掉快照里所有 linksFetchedAtKey 字段再重启后端成本高；这里用「新 focus 大范围」验证：
        // mega 图 focus=1 的 500 节点首轮同步后 stale>64。
        const r = await backend.api("/api/projects/104/graph?focus=1");
        const links = r.json.links;
        if (!links) throw new Error("缺 links 段");
        if (links.staleIids.length > 64)
          throw new Error(`staleIids ${links.staleIids.length} > 64 无界`);
        if (links.staleCount > 64 && links.truncated !== true)
          throw new Error(`staleCount=${links.staleCount} 但 truncated 未置位`);
        if (typeof links.reconciling !== "boolean") throw new Error("reconciling 缺失");
        run.addJson("links-section.json", links);
        return {
          staleCount: links.staleCount,
          staleIids: links.staleIids.length,
          truncated: links.truncated,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "reconciled-event-and-refetch", async () => {
        // §6b/B2：补齐完成推 links-reconciled（前端幂等 refetch 语义），stale 归零；事件不含增量数据。
        // 确定性：文件手术重制造全量 stale → 重启后端 → 列表页先订阅 → API 触发补齐（订阅先于队列启动）。
        const dataDir = backend.dataDir;
        await backend.stop();
        // restale 限定范围内 100 个节点（2..101 ∈ map#1 子项）：case1 已消耗大半令牌桶，
        // 全量 500 的补齐会因令牌回填速度（4s/枚）拖到分钟级——事件语义验证用 100 个即可。
        restaleLinks(dataDir, 104, { iids: Array.from({ length: 100 }, (_, i) => i + 2) });
        resetBucket(dataDir);
        const b3 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-b3`,
        });
        try {
          const { context, page } = await newWindow(browser, `${b3.baseUrl}/?project=104`);
          extraWindows.push(context);
          await waitForProject(page, 104);
          await subscribeLinks(page, 104);
          const graph = await b3.api("/api/projects/104/graph?focus=1");
          if (graph.json.links.staleCount < 80)
            throw new Error(`stale=${graph.json.links.staleCount} < 80`);
          const final = await waitEvent(page, null);
          if (!final) throw new Error("未收到 staleRemaining=0 的 links-reconciled");
          // 事件=通知（可分批）：断言所有 reconciled 事件的并集覆盖范围 + 终态归零。
          const allEvents = await page.evaluate(() => window.__linksEvents ?? []);
          const union = new Set();
          for (const [, data] of allEvents)
            for (const iid of data.reconciledIids ?? []) union.add(iid);
          if (union.size < 80) throw new Error(`reconciledIids 并集=${union.size} < 80`);
          const payload = final[1];
          if (payload.staleRemaining !== 0) throw new Error("终态未归零");
          if (typeof payload.revision !== "number") throw new Error("事件缺 revision guard");
          const allowed = new Set(["projectId", "revision", "reconciledIids", "staleRemaining"]);
          for (const key of Object.keys(payload))
            if (!allowed.has(key)) throw new Error(`事件携带了增量数据字段 ${key}`);
          const after = await b3.api("/api/projects/104/graph?focus=1");
          if (after.json.links.staleCount !== 0 || after.json.links.reconciling !== false)
            throw new Error(`refetch 后 links：${JSON.stringify(after.json.links)}`);
          // 补齐不递增 revision：图响应 snapshot.revision 与事件 revision 一致（monotonic guard 口径）。
          if (after.json.snapshot.revision < payload.revision)
            throw new Error("补齐递增了 revision");
          run.addJson("reconciled-final.json", { payload, events: allEvents });
          await context.close();
          return { reconciledUnion: union.size, staleRemaining: 0 };
        } finally {
          await b3.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "blocked-event-and-retry", async () => {
        // B6：上游限流中的补齐 → links-reconcile-blocked（RATE_LIMITED/retryable）；受阻期间图仍即返；
        // 清障后按退避重试成功归零。
        const dataDir = backend.dataDir;
        await backend.stop().catch(() => {});
        restaleLinks(dataDir, 104, { iids: [5, 6, 7] });
        resetBucket(dataDir);
        const b4 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-b4`,
        });
        try {
          const { context, page } = await newWindow(browser, `${b4.baseUrl}/?project=104`);
          extraWindows.push(context);
          await waitForProject(page, 104);
          await subscribeLinks(page, 104);
          await control(mock, "fail", {
            mode: "ratelimit",
            match: { path: "/links" },
            times: 3,
            retryAfter: 2,
          });
          await b4.api("/api/projects/104/graph?focus=1");
          const blocked = await page.evaluate(
            () =>
              new Promise((resolve) => {
                const deadline = Date.now() + 30000;
                const poll = () => {
                  const hit = (window.__linksEvents ?? []).find(
                    ([n]) => n === "links-reconcile-blocked",
                  );
                  if (hit || Date.now() > deadline) resolve(hit ?? null);
                  else setTimeout(poll, 300);
                };
                poll();
              }),
          );
          if (!blocked) throw new Error("未收到 links-reconcile-blocked");
          if (blocked[1].reason !== "RATE_LIMITED" || blocked[1].retryable !== true)
            throw new Error(`blocked 载荷：${JSON.stringify(blocked[1])}`);
          // 受阻期间图仍即返（上游状态不影响交互）。
          const t0 = performance.now();
          const quick = await b4.api("/api/projects/104/graph?focus=1");
          const dt = performance.now() - t0;
          if (quick.status !== 200 || dt > 200)
            throw new Error(`受阻期间图 ${quick.status} ${dt.toFixed(0)}ms`);
          await control(mock, "clearFailures");
          const recovered = await waitEvent(page, null, 60000);
          if (!recovered) throw new Error("清障后未恢复补齐");
          run.addJson("blocked-events.json", { blocked: blocked[1], recovered: true });
          await context.close();
          return { blocked: blocked[1].reason, quickMs: Math.round(dt), recoveredAfterClear: true };
        } finally {
          await control(mock, "clearFailures");
          await b4.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "followups-in-stale-remaining", async () => {
        // B7：后台补齐队列消费 followUps（GitHub 原生父子差集，与同步轮同语义）。
        // 场景：#16 原生父从 #10 改为 #20（setParent 不动 updatedAt）→ 仅 restale #16 →
        // 队列补齐 #16 时发现父变更 → followUps=[新父20, 旧父10] 入队——从未直接入队的 #20
        // 只能经 followUp 出现在 reconciledIids；staleRemaining 归零 = 关系验证完整（含跟进项）。
        const mockGitHub = await startMockGitHub(fixtures.datasets.github);
        const dataDir = join(rootDir, `${run.suite}-gh`);
        rmSync(dataDir, { recursive: true, force: true });
        const ghBackend = await startBackend({
          platform: "github",
          apiBase: `${mockGitHub.baseUrl}/`,
          baseUrl: mockGitHub.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-gh`,
        });
        try {
          const added = await ghBackend.api("/api/projects", {
            method: "POST",
            // github 后端绑定 github.com：地址用 owner/repo 形态（mock 上游由 apiBase 指向）。
            body: JSON.stringify({ address: "studio/agent-tools" }),
          });
          if (added.status !== 200) throw new Error(`github 添加项目：${added.status}`);
          await ghBackend.api("/api/projects/901/sync", {
            method: "POST",
            body: JSON.stringify({ reason: "manual" }),
          });
          // B4 冷启动路径：首次图打开按范围补齐（全量轮新增不自动入队——B3 只入队 updated）。
          // warmup 用 focus=16（issue 焦点，#16 在范围内）：先把 #16 的原生父（当时是 #10）
          // 落进快照——后续父变更的 followUp 判定依赖 prevParent 已知。map 焦点不含 map
          // 自身节点，focus=10 补不到 #16。
          await ghBackend.api("/api/projects/901/graph?focus=16");
          let settled = null;
          for (let i = 0; i < 100; i += 1) {
            const g = await ghBackend.api("/api/projects/901/graph?focus=16");
            if (
              g.status === 200 &&
              g.json?.links &&
              g.json.links.staleCount === 0 &&
              !g.json.links.reconciling
            ) {
              settled = g;
              break;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
          if (!settled) throw new Error("首轮范围补齐未落定");
          // 上游父关系变更（不动 updatedAt）+ 仅 restale #16 → 后端重启加载手术快照。
          await fetch(`${mockGitHub.baseUrl}/__control/setParent`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ repo: 901, number: 16, parentNumber: 20 }),
          });
          await ghBackend.stop();
          restaleLinks(dataDir, 901, { iids: [16] });
          const gh2 = await startBackend({
            platform: "github",
            apiBase: `${mockGitHub.baseUrl}/`,
            baseUrl: mockGitHub.baseUrl,
            token: "token-reviewer-fixed",
            dataDir,
            backendId: `${run.suite}-gh2`,
          });
          const { context, page } = await newWindow(browser, `${gh2.baseUrl}/?project=901`);
          extraWindows.push(context);
          await waitForProject(page, 901);
          await subscribeLinks(page, 901);
          const graph = await gh2.api("/api/projects/901/graph?focus=16");
          if (graph.status !== 200) throw new Error(`graph: ${graph.status}`);
          if (JSON.stringify(graph.json.links.staleIids) !== "[16]")
            throw new Error(
              `初始 stale 应恰为 [16]：${JSON.stringify(graph.json.links.staleIids)}`,
            );
          const final = await waitEvent(page, null, 60000);
          if (!final) throw new Error("补齐未归零");
          const allEvents = await page.evaluate(() => window.__linksEvents ?? []);
          const union = new Set();
          for (const [, data] of allEvents)
            for (const iid of data.reconciledIids ?? []) union.add(iid);
          if (!union.has(16))
            throw new Error(`#16 未补齐，原始事件：${JSON.stringify(allEvents).slice(0, 600)}`);
          if (!union.has(20)) throw new Error(`followUp 新父 #20 未被消费：${[...union]}`);
          if (!union.has(10)) throw new Error(`followUp 旧父 #10 未被消费：${[...union]}`);
          // 归零等价关系完整：#16 的关系面出现新原生父 #20。
          const detail = await gh2.api("/api/projects/901/issues/16");
          const newParent = detail.json.issue.relations.find(
            (r) => r.kind === "native-parent" && r.iid === 20,
          );
          if (!newParent) throw new Error("补齐后 #16 未见新原生父 #20");
          run.addJson("followups.json", { events: allEvents, union: [...union] });
          await context.close();
          return { staleSeed: [16], followUps: [20, 10], reconciledUnion: [...union] };
        } finally {
          await ghBackend.stop();
          await mockGitHub.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "multi-window-refcount", async () => {
        // B5：多窗口同项目不同 focus——共享 iid 只拉一次上游；关掉一窗不取消其余窗口的补齐。
        const dataDir = backend.dataDir;
        await backend.stop().catch(() => {});
        // restale：#600（focusA 范围）、#7000（focusB 范围）与共享祖先 #1、#2。
        restaleLinks(dataDir, 104, { iids: [1, 2, 600, 7000] });
        resetBucket(dataDir);
        const b6 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-b6`,
        });
        try {
          const winA = await newWindow(browser, `${b6.baseUrl}/?project=104`);
          const winB = await newWindow(browser, `${b6.baseUrl}/?project=104`);
          extraWindows.push(winA.context, winB.context);
          await waitForProject(winA.page, 104);
          await waitForProject(winB.page, 104);
          await subscribeLinks(winB.page, 104);
          const reset = await fetch(`${mock.baseUrl}/__control/requests/reset`, { method: "POST" });
          void reset;
          const [gA, gB] = await Promise.all([
            b6.api("/api/projects/104/graph?focus=600"),
            b6.api("/api/projects/104/graph?focus=7000"),
          ]);
          const staleA = gA.json.links.staleIids;
          const staleB = gB.json.links.staleIids;
          const shared = staleA.filter((iid) => staleB.includes(iid));
          // 立即关掉窗口 A：B 的补齐不得被取消。
          await winA.context.close();
          const done = await waitEvent(winB.page, null, 60000);
          if (!done) throw new Error("关掉窗口 A 后 B 的补齐未完成（互踩）");
          // 共享 iid 只拉一次上游（队列按 per-iid 去重）。
          const counts = (await requestCounts(mock)).entries.filter((e) =>
            String(e.path ?? "").includes("/links"),
          );
          const iidFetches = {};
          for (const e of counts) {
            const m = String(e.path).match(/issues\/(\d+)\/links/);
            if (m) iidFetches[m[1]] = (iidFetches[m[1]] ?? 0) + 1;
          }
          for (const [iid, n] of Object.entries(iidFetches))
            if (n > 1) throw new Error(`iid ${iid} 的 links 拉了 ${n} 次（per-iid 去重失效）`);
          // 两窗口的 stale 都被消费：两个 focus 的图都归零。
          for (const focus of [600, 7000]) {
            const g = await b6.api(`/api/projects/104/graph?focus=${focus}`);
            if (g.json.links.staleCount !== 0)
              throw new Error(`focus=${focus} 补齐后 stale=${g.json.links.staleCount}`);
          }
          run.addJson("multi-window.json", {
            sharedIids: shared,
            iidFetches,
            reconciled: done[1].reconciledIids.length,
          });
          await winB.context.close();
          return { sharedIids: shared.length, reconciledIids: done[1].reconciledIids.length };
        } finally {
          await b6.stop();
        }
      }),
    );
  } finally {
    for (const c of [...extraWindows].reverse()) await c.close().catch(() => {});
    await cleanup();
  }
  return { cases };
}
