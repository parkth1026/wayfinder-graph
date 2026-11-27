// AC-004 scheduling：调度归后端、窗口只订阅；窗口私有状态仍在前端；SSE 与 shutdown 受来源校验管辖；
// 窗口首屏按「后端在不在跑 × 本身份有无快照」2×2 呈现；mock.html 的 13 个状态在产品里存在且可达。
import {
  caseWrap,
  setupSuite,
  control,
  openApp,
  requestCounts,
  resetCounts,
} from "../lib/harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";
import { startBackend } from "../lib/product.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { connect } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 原始 TCP 发一个请求，返回状态码（undici 会按 URL 改写 Host、不发空 Origin，攻击面要手工构造）。 */
function rawStatus(port, requestText) {
  return new Promise((resolveStatus) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(requestText));
    let data = "";
    const done = (value) => {
      socket.destroy();
      resolveStatus(value);
    };
    socket.on("data", (c) => {
      data += c.toString();
      const m = data.match(/^HTTP\/1\.[01] (\d+)/);
      if (m) done(Number(m[1]));
    });
    socket.on("error", () => done(null));
    setTimeout(() => done(null), 5000);
  });
}

const waitDom = (page, fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout });

export async function run({ run, fixtures, rootDir }) {
  const { mock, backend, browser, cleanup } = await setupSuite(run, {
    auditBatchSize: 50,
    fullEvery: 1000,
    intervalScale: 0.002,
  });
  const cases = [];
  const extraBackends = [];
  const extraMocks = [];

  try {
    for (const path of ["team/alpha", "team/beta"]) {
      const add = await backend.api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ address: `${mock.baseUrl}/${path}` }),
      });
      await backend.api(`/api/projects/${add.json.project.id}/sync`, {
        method: "POST",
        body: JSON.stringify({ reason: "manual" }),
      });
    }

    cases.push(
      await caseWrap(run, "five-windows-one-schedule", async () => {
        // A6：同一时间窗里，5 个窗口看 101 与 1 个窗口看 102，上游列表请求量应同一量级。
        // 退回「每窗口一份调度」时 101 会是 102 的约 5 倍——这是能红的独立对照（不是拿计数器和自己比）。
        const windows = [];
        for (let i = 0; i < 5; i++)
          windows.push(await openApp(browser, backend, { path: "/?project=101&view=list" }));
        windows.push(await openApp(browser, backend, { path: "/?project=102&view=list" }));
        await waitForProject(windows[5].page, 102);
        const diag = (await backend.api("/api/diagnostics")).json;
        if (diag.schedule.consumers !== 6)
          throw new Error(`consumers ${diag.schedule.consumers} != 6 (5×101 + 1×102)`);
        // 两个项目都退避到封顶档（缩放后 600ms）后再采样，排除打开窗口先后造成的档位差。
        await new Promise((r) => setTimeout(r, 1800));
        await resetCounts(mock);
        await new Promise((r) => setTimeout(r, 3600));
        const counts = (await requestCounts(mock)).counts;
        const five = counts["issues-list#101"] ?? 0;
        const one = counts["issues-list#102"] ?? 0;
        if (one < 2) throw new Error(`single-window schedule produced ${one} rounds in 3.6s`);
        if (five > one + 2)
          throw new Error(`5 窗口 ${five} 次 vs 1 窗口 ${one} 次：请求随窗口数倍增`);
        await run.screenshot(windows[0].page, "scheduling-five-windows.png");
        for (const win of windows) await win.context.close();
        return { fiveWindowsListRequests: five, oneWindowListRequests: one };
      }),
    );

    cases.push(
      await caseWrap(run, "no-consumer-idle", async () => {
        const win = await openApp(browser, backend, { path: "/?project=101&view=list" });
        await waitForProject(win.page, 101);
        await win.context.close();
        // 关闭后给正在进行的一轮留出收尾时间，再开始计数
        await new Promise((r) => setTimeout(r, 400));
        await resetCounts(mock);
        await new Promise((r) => setTimeout(r, 1500));
        const counts = (await requestCounts(mock)).counts;
        const traffic = Object.entries(counts)
          .filter(([k]) => k.endsWith("#101"))
          .reduce((s, [, n]) => s + n, 0);
        if (traffic !== 0) throw new Error(`polled with no consumers: ${JSON.stringify(counts)}`);
        const diag = (await backend.api("/api/diagnostics")).json;
        if (diag.schedule.consumers !== 0)
          throw new Error(`consumers after close ${diag.schedule.consumers}`);
        return { traffic, consumers: 0 };
      }),
    );

    cases.push(
      await caseWrap(run, "window-state-stays-frontend", async () => {
        // K6：last-seen / 查询 / 视口 / 交接目标不进后端全局状态。
        // 判据：①页面发出的写请求体不含窗口状态；②后端全局报文与落盘文件不含查询哨兵，也不含窗口状态键。
        const sentinel = "wf-sentinel-query-8431";
        const win = await openApp(browser, backend, { path: "/?project=101&view=list" });
        const writes = [];
        win.page.on("request", (request) => {
          if (request.method() !== "GET")
            writes.push({ url: request.url(), body: request.postData() ?? "" });
        });
        await waitForProject(win.page, 101);
        await waitForRecords(win.page, { min: 5 });
        await win.page.fill("#query", sentinel);
        await win.page.waitForTimeout(600);
        await win.page.fill("#query", "");
        await waitForRecords(win.page, { min: 5 });
        await win.page.evaluate(() => {
          document.querySelector("#mainContent").scrollTop = 120;
        });
        await win.page.locator(".record .title").first().click();
        await win.page.waitForSelector("#reader[open]");
        await win.page.locator('[data-reader-tab="prompt"]').click();
        await win.page.waitForTimeout(400);
        await win.page.keyboard.press("Escape");
        await win.page.waitForTimeout(300);
        const windowKeys =
          /"(scroll|cameras|trail|reader|tabScroll|viewport|lastSeen|handoff|routeQuery)"/;
        for (const write of writes) {
          if (write.body.includes(sentinel) || windowKeys.test(write.body))
            throw new Error(`窗口状态随写请求发往后端：${write.url} ${write.body.slice(0, 160)}`);
        }
        const globals = {
          backend: (await backend.api("/api/backend")).json,
          diagnostics: (await backend.api("/api/diagnostics")).json,
          projects: (await backend.api("/api/projects")).json,
          synclog: (await backend.api("/api/projects/101/synclog")).json,
        };
        for (const [name, payload] of Object.entries(globals)) {
          const text = JSON.stringify(payload);
          if (text.includes(sentinel)) throw new Error(`查询哨兵出现在后端 ${name}`);
          if (windowKeys.test(text)) throw new Error(`窗口状态键出现在后端 ${name}`);
        }
        const files = ["backend.json", "projects.json", "runtime.json", "synclog.json"]
          .map((name) => join(backend.dataDir, name))
          .filter((file) => existsSync(file));
        const logsDir = join(backend.dataDir, "logs");
        if (existsSync(logsDir))
          for (const name of readdirSync(logsDir)) files.push(join(logsDir, name));
        for (const file of files) {
          const text = readFileSync(file, "utf8");
          if (text.includes(sentinel)) throw new Error(`查询哨兵落盘到 ${file}`);
          if (windowKeys.test(text)) throw new Error(`窗口状态键落盘到 ${file}`);
        }
        await win.context.close();
        return { writesChecked: writes.length, filesChecked: files.length };
      }),
    );

    cases.push(
      await caseWrap(run, "sse-and-shutdown-origin-guarded", async () => {
        // AC-004 来源校验：SSE 与 shutdown 与其他端点一样在 Host/Origin 校验之后；每种绕过都被拒且后端存活。
        const port = Number(new URL(backend.baseUrl).port);
        const good = `127.0.0.1:${port}`;
        const attempts = {
          shutdownEvilOrigin: await rawStatus(
            port,
            `POST /api/backend/shutdown HTTP/1.1\r\nHost: ${good}\r\nOrigin: http://evil.local\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          ),
          shutdownEmptyOrigin: await rawStatus(
            port,
            `POST /api/backend/shutdown HTTP/1.1\r\nHost: ${good}\r\nOrigin: \r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          ),
          shutdownNullOrigin: await rawStatus(
            port,
            `POST /api/backend/shutdown HTTP/1.1\r\nHost: ${good}\r\nOrigin: null\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          ),
          shutdownLocalhostHost: await rawStatus(
            port,
            `POST /api/backend/shutdown HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          ),
          sseEvilHost: await rawStatus(
            port,
            `GET /api/events?projects=101 HTTP/1.1\r\nHost: evil.example:9999\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n`,
          ),
          sseLocalhostHost: await rawStatus(
            port,
            `GET /api/events?projects=101 HTTP/1.1\r\nHost: localhost:${port}\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n`,
          ),
          sseEvilOrigin: await rawStatus(
            port,
            `GET /api/events?projects=101 HTTP/1.1\r\nHost: ${good}\r\nOrigin: http://evil.local\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n`,
          ),
          diagnosticsPackageEvilOrigin: await rawStatus(
            port,
            `POST /api/diagnostics/package HTTP/1.1\r\nHost: ${good}\r\nOrigin: http://evil.local\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
          ),
          healthEvilHost: await rawStatus(
            port,
            `GET /api/health HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n`,
          ),
        };
        for (const [name, status] of Object.entries(attempts))
          if (status !== 403) throw new Error(`${name} 未被拒：${status}`);
        await new Promise((r) => setTimeout(r, 400));
        const alive = (await backend.api("/api/health")).status;
        if (alive !== 200) throw new Error("backend died from a rejected request");
        const badAccept = await fetch(`${backend.baseUrl}/api/events`, {
          headers: { accept: "application/json" },
        });
        if (badAccept.status !== 406)
          throw new Error(`non-SSE accept not 406: ${badAccept.status}`);
        run.addJson("origin-guard.json", {
          attempts,
          backendAlive: alive,
          badAccept: badAccept.status,
        });
        return { attempts, badAccept: badAccept.status };
      }),
    );

    cases.push(
      await caseWrap(run, "sse-business-error-is-not-disconnect", async () => {
        // SSE 已建立后的业务错误（上游不可达）不是本机后端断线：显示「连接失败 · 保留快照」，
        // 上游恢复后下一轮成功（heartbeat）自动解除，不必等到有变化。
        const win = await openApp(browser, backend, { path: "/?project=101&view=list" });
        await waitForProject(win.page, 101);
        await waitForRecords(win.page, { min: 5 });
        await control(mock, "fail", {
          mode: "network",
          match: { path: "projects/101/issues" },
          times: 1000,
        });
        await waitDom(
          win.page,
          () => document.querySelector("#updateBar")?.dataset.state === "sync-failed",
        );
        const barText = await win.page.locator("#updateBar").textContent();
        if (!/连接失败/.test(barText)) throw new Error(`bar: ${barText}`);
        const dropped = await win.page.evaluate(
          () => document.querySelector("#updateBar").dataset.state,
        );
        if (dropped === "backend-dropped") throw new Error("业务错误被当成本机后端断线");
        await run.screenshot(win.page, "sse-business-error.png");
        await control(mock, "clearFailures");
        await waitDom(
          win.page,
          () => document.querySelector("#updateBar").classList.contains("hidden"),
          null,
          15000,
        );
        await win.context.close();
        return { barText };
      }),
    );

    cases.push(
      await caseWrap(run, "sse-reconnect-clears-dropped", async () => {
        // 后端重启：断线态可见；EventSource 自动重连后服务端 hello → 断线态解除，不停在「连接失败」。
        const dataDir = join(rootDir, "scheduling-reconnect");
        rmSync(dataDir, { recursive: true, force: true });
        const b1 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: "scheduling-reconnect",
          intervalScale: 0.002,
        });
        const port = b1.port;
        await b1.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
        });
        await b1.api("/api/projects/102/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        const win = await openApp(browser, b1, { path: "/?project=102&view=list" });
        await waitForRecords(win.page, { min: 3 });
        await b1.stop();
        await waitDom(
          win.page,
          () => document.querySelector("#updateBar")?.dataset.state === "backend-dropped",
        );
        const recordsKept = await win.page.evaluate(
          () => document.querySelectorAll(".record").length,
        );
        if (recordsKept < 3) throw new Error(`snapshot lost on disconnect: ${recordsKept}`);
        const b2 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          port,
          backendId: "scheduling-reconnect",
          intervalScale: 0.002,
        });
        extraBackends.push(b2);
        await waitDom(
          win.page,
          () => document.querySelector("#updateBar")?.dataset.state !== "backend-dropped",
          null,
          20000,
        );
        await win.context.close();
        return { recordsKept, reconnected: true };
      }),
    );

    cases.push(
      await caseWrap(run, "merged-round-single-revision", async () => {
        // 并发手动刷新合并到同一轮（inflight 共享）时，订阅者只收到一次 revision。
        const win = await openApp(browser, backend, { path: "/?project=102&view=list" });
        await waitForRecords(win.page, { min: 3 });
        await win.page.evaluate(() => {
          window.__revisions = [];
          const source = new EventSource("/api/events?projects=102");
          source.addEventListener("revision", (e) => window.__revisions.push(JSON.parse(e.data)));
          window.__probe = source;
        });
        await win.page.waitForTimeout(500);
        await control(mock, "delay", { match: { path: "projects/102/issues" }, ms: 500 });
        await control(mock, "updateIssue", {
          project: 102,
          iid: fixtures.datasets.issues[102][0].iid,
          patch: { title: "合并轮次锚点" },
        });
        const results = await Promise.all(
          [1, 2, 3].map(() =>
            backend.api("/api/projects/102/sync", {
              method: "POST",
              body: JSON.stringify({ reason: "auto" }),
            }),
          ),
        );
        await control(mock, "clearFailures");
        await win.page.waitForTimeout(1500);
        const revisions = await win.page.evaluate(() => window.__revisions);
        const changed = results.filter(
          (r) => r.status === 200 && r.json.changes.updated.length > 0,
        );
        const target = changed[0]?.json.revision;
        const deliveries = revisions.filter((r) => r.revision === target).length;
        if (target != null && deliveries !== 1)
          throw new Error(
            `revision ${target} 送达 ${deliveries} 次（期望 1）：${JSON.stringify(revisions)}`,
          );
        const distinct = new Set(revisions.map((r) => r.revision));
        if (distinct.size !== revisions.length)
          throw new Error(`同一 revision 重复广播：${JSON.stringify(revisions)}`);
        await win.context.close();
        return { revisions, sharedRounds: changed.length };
      }),
    );

    cases.push(
      await caseWrap(run, "first-screen-2x2", async () => {
        // G' 矩阵：后端在不在跑 × 本身份有无快照。
        const states = {};
        // (1) 在跑 × 有快照：直接就绪、不重演同步中，并告知接上的是已在跑的后端（②）。
        const w1 = await openApp(browser, backend, { path: "/?project=101&view=list" });
        await waitForRecords(w1.page, { min: 5 });
        await waitDom(
          w1.page,
          () => document.querySelector("#bootBar")?.dataset.kind === "reuse",
          null,
          5000,
        );
        const sawSyncing = await w1.page.evaluate(() =>
          /同步中/.test(document.querySelector("#syncButton").textContent),
        );
        if (sawSyncing) throw new Error("在跑×有快照 仍在重演同步中");
        await run.screenshot(w1.page, "g1-running-with-snapshot.png");
        states.runningWithSnapshot = "ready-with-reuse-bar";
        await w1.context.close();

        // (2) 在跑 × 无快照：等首次同步（进度不给分母）。
        await backend.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/gamma` }),
        });
        await control(mock, "delay", { match: { path: "projects/103/issues" }, ms: 2500 });
        // 不经 openApp：它等到启动流程结束才返回，首次同步那一段已经过去了。
        const w2context = await browser.newContext({ viewport: { width: 930, height: 1066 } });
        const w2 = await w2context.newPage();
        await w2.goto(`${backend.baseUrl}/?project=103&view=list`, {
          waitUntil: "domcontentloaded",
        });
        await waitDom(
          w2,
          () => /同步中…$/.test(document.querySelector("#syncButton")?.textContent ?? ""),
          null,
          10000,
        );
        const g2 = await w2.evaluate(() => ({
          button: document.querySelector("#syncButton").textContent,
          main: document.querySelector("#mainContent").textContent,
        }));
        if (/\d+ *\/ *\d+/.test(g2.button)) throw new Error(`首次同步显示了分母：${g2.button}`);
        await run.screenshot(w2, "g2-running-no-snapshot.png");
        await control(mock, "clearFailures");
        await waitDom(w2, () => document.querySelectorAll(".record").length >= 3, null, 30000);
        states.runningNoSnapshot = { ...g2, thenRecords: true };
        await w2context.close();

        // (3) 没跑 × 有快照：同一浏览器配置里曾打开过（离线壳已装、快照已缓存），后端停掉后重新打开窗口。
        const dataDir = join(rootDir, "scheduling-offline");
        rmSync(dataDir, { recursive: true, force: true });
        const offline = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: "scheduling-offline",
        });
        const port = offline.port;
        await offline.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
        });
        await offline.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        const w3 = await openApp(browser, offline, { path: "/?project=101&view=list" });
        await waitForRecords(w3.page, { min: 5 });
        await w3.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
        await offline.stop();
        const reopened = await w3.context.newPage();
        await reopened.goto(`http://127.0.0.1:${port}/?project=101&view=list`, {
          waitUntil: "domcontentloaded",
        });
        await waitDom(reopened, () => document.body.dataset.offlineSnapshot === "1", null, 10000);
        await waitDom(reopened, () => document.querySelectorAll(".record").length >= 5);
        const g3 = await reopened.evaluate(() => ({
          bar: document.querySelector("#updateBar").textContent,
          barState: document.querySelector("#updateBar").dataset.state,
          boot: document.querySelector("#bootBar").dataset.kind,
          summary: document.querySelector("#resultSummary").textContent,
        }));
        if (
          g3.barState !== "offline-snapshot" ||
          !/离线数据/.test(g3.bar) ||
          !/正在连接/.test(g3.bar)
        )
          throw new Error(`G'3 未标注离线数据·正在连接：${JSON.stringify(g3)}`);
        if (/同步中/.test(await reopened.locator("#syncButton").textContent()))
          throw new Error("G'3 假装在同步");
        await run.screenshot(reopened, "g3-offline-snapshot.png");
        // 后端就绪后自动更新：同端口同数据目录重启，窗口不刷新也回到正常就绪
        const restarted = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          port,
          backendId: "scheduling-offline",
        });
        extraBackends.push(restarted);
        await waitDom(
          reopened,
          () =>
            document.body.dataset.offlineSnapshot !== "1" && document.body.dataset.appReady === "1",
          null,
          30000,
        );
        await waitDom(
          reopened,
          () =>
            document.querySelectorAll(".record").length >= 5 &&
            document.querySelector("#updateBar").dataset.state !== "offline-snapshot",
          null,
          30000,
        );
        states.downWithSnapshot = { ...g3, autoUpdated: true };

        // (4) 没跑 × 无快照：没有可显示的快照 → 骨架 + 状态条 连接中 → 超时 → 失败（①），不空屏也不假装有数据。
        await restarted.stop();
        const w4 = await w3.context.newPage();
        await w4.goto(`http://127.0.0.1:${port}/?project=103&view=list`, {
          waitUntil: "domcontentloaded",
        });
        await waitDom(
          w4,
          () => document.querySelector("#bootBar")?.dataset.kind === "connecting",
          null,
          5000,
        );
        const g4 = await w4.evaluate(() => ({
          skeleton: Boolean(document.querySelector("[data-skeleton='1']")),
          offline: document.body.dataset.offlineSnapshot === "1",
          records: document.querySelectorAll(".record").length,
        }));
        if (!g4.skeleton || g4.offline || g4.records)
          throw new Error(`G'4 首屏：${JSON.stringify(g4)}`);
        await run.screenshot(w4, "state-boot-connecting.png");
        await waitDom(
          w4,
          () => document.querySelector("#bootBar")?.dataset.kind === "timeout",
          null,
          8000,
        );
        await run.screenshot(w4, "state-boot-timeout.png");
        await waitDom(
          w4,
          () => document.querySelector("#bootBar")?.dataset.kind === "fail",
          null,
          20000,
        );
        const failText = await w4.locator("#bootBar").textContent();
        if (!/--diagnose/.test(failText) || !/logs/.test(failText))
          throw new Error(`失败态缺日志位置或诊断包入口：${failText}`);
        await run.screenshot(w4, "state-boot-fail.png");
        states.downNoSnapshot = { ...g4, fail: true };
        // 从未打开过的浏览器配置（无离线壳）连壳都拿不到：完整启动流程由启动器负责（G'4 不变）。
        const fresh = await browser.newContext();
        const navFailed = await fresh.newPage().then((p) =>
          p.goto(`http://127.0.0.1:${port}/`).then(
            () => false,
            () => true,
          ),
        );
        await fresh.close();
        states.freshProfileWithoutShell = navFailed ? "navigation-refused" : "unexpected-success";
        await w3.context.close();
        run.addJson("first-screen-2x2.json", states);
        return states;
      }),
    );

    cases.push(
      await caseWrap(run, "mock-states-reachable", async () => {
        // mock.html 13 个状态（状态级口径）：①连接中/超时/失败（上一 case 已截图）、⑦同步中无分母/有分母/已就绪、
        // ②第二个窗口、④切换连接、⑧冷态进度、⑨热态快照、⑩复验完成、⑪诊断入口、⑫⑬诊断字段与已生成。
        const reached = {
          boot: "first-screen-2x2",
          boottimeout: "first-screen-2x2",
          bootfail: "first-screen-2x2",
        };
        // ⑦ 同步中（有分母）/ 已就绪：已有数据时手动刷新
        const win = await openApp(browser, backend, { path: "/?project=101&view=list" });
        await waitForRecords(win.page, { min: 5 });
        await waitDom(win.page, () =>
          /已同步/.test(document.querySelector("#syncButton").textContent),
        );
        reached.ready = "syncButton 已同步";
        await control(mock, "delay", { match: { path: "projects/101/issues" }, ms: 1200 });
        await win.page.locator("#syncButton").click();
        await waitDom(
          win.page,
          () => /同步中 · 当前 \d+ 条/.test(document.querySelector("#syncButton").textContent),
          null,
          5000,
        );
        await run.screenshot(win.page, "state-syncing-total.png");
        reached.syncingtotal = "syncButton 同步中 · 当前 N 条";
        await control(mock, "clearFailures");
        reached.syncing = "first-screen-2x2 (2) 同步中…（无分母）";
        reached.window2 = "first-screen-2x2 (1) reuse bar";
        // ④ 切换连接
        await win.page.locator("#connectionButton").click();
        await waitDom(
          win.page,
          () => document.querySelector("#connectionDialog[open] .connection-card.selected") != null,
        );
        await run.screenshot(win.page, "state-connection.png");
        reached.connection = await win.page
          .locator("#connectionDialog .connection-card.selected strong")
          .textContent();
        await win.page.keyboard.press("Escape");
        // ⑪⑫⑬ 诊断
        await win.page.locator("#settingsButton").click();
        await waitDom(win.page, () =>
          ["单轮写入", "限流器剩余配额", "日志文件"].every((f) =>
            document.querySelector(`#diagFields [data-field="${f}"]`),
          ),
        );
        await run.screenshot(win.page, "state-diag.png");
        reached.diag = "诊断字段齐全";
        await win.page.locator("#diagButton").click();
        await waitDom(
          win.page,
          () => /诊断包已生成/.test(document.querySelector("#diagResult").textContent),
          null,
          30000,
        );
        const diagResult = await win.page.locator("#diagResult").textContent();
        if (!/脱敏 \d+ 处/.test(diagResult)) throw new Error(`诊断包未自报脱敏计数：${diagResult}`);
        await run.screenshot(win.page, "state-diag-done.png");
        reached.diagdone = diagResult;
        await win.context.close();

        // ⑧ 冷态进度：700 个成员项目、每页带延迟的独立数据源 + 全新数据目录
        const bigMock = await startMockGitLab(fixtures.datasets, { memberProjects: 700 });
        extraMocks.push(bigMock);
        await control(bigMock, "delay", { match: { path: "/api/v4/projects" }, ms: 400 });
        const coldDir = join(rootDir, "scheduling-discovery");
        rmSync(coldDir, { recursive: true, force: true });
        const cold = await startBackend({
          sourceBaseUrl: bigMock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: coldDir,
          backendId: "scheduling-discovery",
        });
        extraBackends.push(cold);
        const pwin = await openApp(browser, cold, { path: "/" });
        await pwin.page.locator("#repository").click();
        await pwin.page.fill("#projectQuery", "member");
        await waitDom(
          pwin.page,
          () =>
            /第 \d+ \/ \d+ 页 · 已发现 \d+ 个/.test(
              document.querySelector("#projectFeedback").textContent,
            ),
          null,
          15000,
        );
        await run.screenshot(pwin.page, "state-pcold.png");
        reached.pcold = await pwin.page.locator("#projectFeedback").textContent();
        await waitDom(
          pwin.page,
          () => /命中 \d+ 个项目/.test(document.querySelector("#projectFeedback").textContent),
          null,
          30000,
        );
        await pwin.context.close();
        await cold.stop();
        await control(bigMock, "clearFailures");

        // ⑨⑩ 热态快照 → 后台复验完成：缓存改到 11 分钟前、上游新增一个项目，重启后先交旧列表，复验后新增项追加并高亮
        const cacheFile = join(coldDir, "discovery-cache.json");
        const cache = JSON.parse(readFileSync(cacheFile, "utf8"));
        // 上游真实新增一个成员项目（缓存篡改不算：条件请求会按上游 ETag 判定未变）
        const dropped = { pathWithNamespace: "scale/members/member-000z-new" };
        await control(bigMock, "addProject", {
          project: { id: 59999, name: "Scale Member 000z new", path: dropped.pathWithNamespace },
        });
        cache.fetchedAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
        writeFileSync(cacheFile, JSON.stringify(cache), "utf8");
        const hot = await startBackend({
          sourceBaseUrl: bigMock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: coldDir,
          backendId: "scheduling-discovery",
        });
        extraBackends.push(hot);
        const hwin = await openApp(browser, hot, { path: "/" });
        await hwin.page.locator("#repository").click();
        await hwin.page.fill("#projectQuery", "member-000");
        await waitDom(
          hwin.page,
          () => /后台复验中/.test(document.querySelector("#projectFeedback").textContent),
          null,
          10000,
        );
        await run.screenshot(hwin.page, "state-phot.png");
        reached.phot = await hwin.page.locator("#projectFeedback").textContent();
        await waitDom(
          hwin.page,
          () => document.querySelector("#projectFeedback").dataset.revalidated === "1",
          null,
          20000,
        );
        const newHits = await hwin.page.evaluate(() =>
          [...document.querySelectorAll(".project-option.new-hit")].map((b) => b.dataset.path),
        );
        if (!newHits.includes(dropped.pathWithNamespace))
          throw new Error(`复验新增项未高亮追加：${JSON.stringify(newHits)}`);
        const lastPath = await hwin.page.evaluate(
          () => [...document.querySelectorAll(".project-option")].at(-1)?.dataset.path,
        );
        if (lastPath !== dropped.pathWithNamespace) throw new Error(`新增项不在末尾：${lastPath}`);
        await run.screenshot(hwin.page, "state-photfresh.png");
        reached.photfresh = await hwin.page.locator("#projectFeedback").textContent();
        await hwin.context.close();
        run.addJson("mock-states.json", reached);
        const missing = [
          "boot",
          "boottimeout",
          "bootfail",
          "syncing",
          "syncingtotal",
          "ready",
          "window2",
          "connection",
          "pcold",
          "phot",
          "photfresh",
          "diag",
          "diagdone",
        ].filter((s) => !reached[s]);
        if (missing.length) throw new Error(`未到达的状态：${missing.join(",")}`);
        return { states: Object.keys(reached).length };
      }),
    );
  } finally {
    for (const b of extraBackends) await b.stop().catch(() => {});
    for (const m of extraMocks) await m.stop().catch(() => {});
    await cleanup();
  }
  return { cases };
}
