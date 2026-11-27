// AC-003 latency（新路径）：七项统计门禁各 ≥100 个样本的真 p95 + 单轮写盘次数的确定性门禁。
// 统计门禁：hot-switch / filter-result / graph-interactive（120/50/180ms）；700 项目发现冷 ≤3500ms、热 ≤50ms；
// 启动器双击到交出 URL ≤300ms（从启动器进程 spawn 起、由本 suite 外部计时，不读启动器自报数）；后端 health 就绪 ≤2500ms。
// 样本量：下限 100，环境变量只能加大不能减少。离群处理：不剔除任何样本，p95 取最近秩 ceil(0.95n)-1；全部原始样本落盘。
// 确定性门禁：单轮同步写盘 ≤1，由独立的 fs 审计预加载计数（不信任产品自报的 writeCount，并核对二者一致）。
import { caseWrap, setupSuite, openApp } from "../lib/harness.mjs";
import { waitForProject, waitForRecords, waitForGraphNodes } from "../lib/browser.mjs";
import {
  switchMeasure,
  filterMeasure,
  graphMeasure,
  inputCheck,
  p95,
  BUDGETS,
} from "../lib/perf-measure.mjs";
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { readFsAudit } from "../lib/fs-audit.mjs";
import { writeTestCredential, deleteTestCredential } from "../../server/lib/credentials.ts";
import { pidAlive } from "../../server/lib/runtime.ts";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SAMPLES = Math.max(100, Number(process.env.GRAPH_LATENCY_SAMPLES ?? 100) || 100);
const OUTLIER_POLICY = "不剔除离群样本；p95 = 升序第 ceil(0.95n)-1 位（最近秩）；原始样本全部落盘";
const NEW_BUDGETS = {
  "discovery-cold": 3500,
  "discovery-warm": 50,
  "launcher-handoff": 300,
  "backend-ready": 2500,
};

function assertSamples(metric, values) {
  if (values.length < SAMPLES) throw new Error(`${metric}: 样本量 ${values.length} < ${SAMPLES}`);
  if (values.some((n) => !Number.isFinite(n) || n <= 0)) throw new Error(`${metric}: 存在非正样本`);
}

function gate(metric, values, budget) {
  assertSamples(metric, values);
  const value = p95(values);
  if (value > budget)
    throw new Error(`${metric} p95 ${Math.round(value)}ms > ${budget}ms（n=${values.length}）`);
  return { p95: Math.round(value), budget, samples: values.length };
}

/** 直接 spawn 后端并以 10ms 粒度计 spawn → health 200 的耗时。 */
async function spawnTimed(dataDir, config) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "backend.json"), JSON.stringify(config, null, 2), "utf8");
  const started = performance.now();
  const child = spawn(
    process.execPath,
    [
      join(PRODUCT_ROOT, "server", "index.ts"),
      "--data-dir",
      dataDir,
      "--port",
      "0",
      "--web-root",
      join(PRODUCT_ROOT, "web"),
    ],
    { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
  );
  let out = "";
  child.stdout.on("data", (c) => (out += c.toString()));
  let port = null;
  for (;;) {
    if (child.exitCode != null) throw new Error(`backend exited early: ${out.slice(0, 200)}`);
    if (performance.now() - started > 30000) throw new Error("backend never became healthy");
    port ??= Number(out.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/)?.[1] ?? 0) || null;
    if (port) {
      const ok = await fetch(`http://127.0.0.1:${port}/api/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  const readyMs = performance.now() - started;
  const stop = async () => {
    await fetch(`http://127.0.0.1:${port}/api/backend/shutdown`, { method: "POST" }).catch(
      () => {},
    );
    await new Promise((resolveExit) => {
      if (child.exitCode != null) return resolveExit();
      const timer = setTimeout(() => {
        child.kill();
        resolveExit();
      }, 3000);
      child.on("exit", () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
  };
  return { port, readyMs, stop };
}

export async function run({ run, fixtures, rootDir }) {
  // 专用目录每次从空开始：同一输出目录上一次运行留下的数据会让冷态/首轮用例测不到。
  const freshDir = (name) => {
    const dir = join(rootDir, name);
    rmSync(dir, { recursive: true, force: true });
    return dir;
  };
  const { mock, backend, browser, cleanup } = await setupSuite(run, {
    auditBatchSize: 5,
    fullEvery: 1000,
  });
  const cases = [];
  const samples = {};
  const extras = [];

  try {
    for (const project of fixtures.datasets.projects.filter((p) => p.issuesEnabled !== false)) {
      await backend.api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ address: `${mock.baseUrl}/${project.path}` }),
      });
    }
    for (const id of [101, 104])
      await backend.api(`/api/projects/${id}/sync`, {
        method: "POST",
        body: JSON.stringify({ reason: "manual" }),
      });

    cases.push(
      await caseWrap(run, "sync-write-count", async () => {
        // 确定性门禁：单轮同步（首轮全量、增量有变化、图范围 links 补齐）落到快照文件的写盘 ≤1 次。
        const auditFile = join(rootDir, `${run.suite}-fs-audit.json`);
        rmSync(auditFile, { force: true });
        const audited = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-audited`),
          backendId: `${run.suite}-audited`,
          auditBatchSize: 5,
          fullEvery: 1000,
          nodeArgs: [
            "--import",
            pathToFileURL(join(PRODUCT_ROOT, "acceptance", "lib", "fs-audit.mjs")).href,
          ],
          env: { ...process.env, GRAPH_FS_AUDIT_FILE: auditFile },
        });
        extras.push(audited);
        const rounds = [];
        const measure = async (label, action, projectId) => {
          const before = readFsAudit(auditFile).snapshotWrites;
          const response = await action();
          if (response.status !== 200)
            throw new Error(
              `${label}: HTTP ${response.status} ${JSON.stringify(response.json).slice(0, 160)}`,
            );
          const writes = readFsAudit(auditFile).snapshotWrites - before;
          const selfReported =
            projectId != null
              ? (await audited.api(`/api/projects/${projectId}/synclog`)).json.entries.at(-1)
                  ?.writeCount
              : (await audited.api("/api/diagnostics")).json.io.lastRoundWriteCount;
          rounds.push({ label, writes, selfReported });
          if (writes > 1) throw new Error(`${label}: 独立审计计到写盘 ${writes} 次 > 1`);
          if (selfReported !== writes)
            throw new Error(`${label}: 产品自报 ${selfReported} 与独立审计 ${writes} 不一致`);
        };
        for (const path of ["team/gamma", "neon/TWE/aes-agent"])
          await audited.api("/api/projects", {
            method: "POST",
            body: JSON.stringify({ address: `${mock.baseUrl}/${path}` }),
          });
        await measure(
          "首轮全量",
          () =>
            audited.api("/api/projects/103/sync", {
              method: "POST",
              body: JSON.stringify({ reason: "manual" }),
            }),
          103,
        );
        await fetch(`${mock.baseUrl}/__control/updateIssue`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            project: 103,
            iid: fixtures.datasets.issues[103][0].iid,
            patch: { title: "写盘审计锚点" },
          }),
        });
        await measure(
          "增量有变化",
          () =>
            audited.api("/api/projects/103/sync", {
              method: "POST",
              body: JSON.stringify({ reason: "auto" }),
            }),
          103,
        );
        await measure(
          "首轮全量 120",
          () =>
            audited.api("/api/projects/120/sync", {
              method: "POST",
              body: JSON.stringify({ reason: "manual" }),
            }),
          120,
        );
        // 图范围补齐已转后台（B1）：图即返（0 写盘），补齐完成后一次落盘。
        // 口径：先证图即返不写盘，再等补齐落定后独立审计恰好 1 次写、自报一致。
        {
          const before = readFsAudit(auditFile).snapshotWrites;
          const t0 = performance.now();
          const graph = await audited.api("/api/projects/120/graph?focus=10");
          const instantMs = performance.now() - t0;
          if (graph.status !== 200) throw new Error(`graph: ${graph.status}`);
          const immediateWrites = readFsAudit(auditFile).snapshotWrites - before;
          rounds.push({
            label: "图即返",
            writes: immediateWrites,
            instantMs: Math.round(instantMs),
          });
          if (immediateWrites > 0)
            throw new Error(`图即返路径写了 ${immediateWrites} 次快照（应 0，快照优先）`);
          let settled = null;
          for (let i = 0; i < 150; i += 1) {
            const g = await audited.api("/api/projects/120/graph?focus=10");
            if (g.json?.links && g.json.links.staleCount === 0 && !g.json.links.reconciling) {
              settled = g;
              break;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
          if (!settled) throw new Error("后台补齐未在时限内落定");
          await new Promise((r) => setTimeout(r, 300)); // 落盘后审计可见
          const writes = readFsAudit(auditFile).snapshotWrites - before;
          const selfReported = (await audited.api("/api/diagnostics")).json.io.lastRoundWriteCount;
          rounds.push({ label: "图范围 links 补齐(后台)", writes, selfReported });
          if (writes > 1) throw new Error(`后台补齐写盘 ${writes} 次 > 1`);
          if (selfReported !== writes)
            throw new Error(`后台补齐自报 ${selfReported} 与独立审计 ${writes} 不一致`);
        }
        run.addJson("sync-write-audit.json", { rounds, audit: readFsAudit(auditFile) });
        return { rounds };
      }),
    );

    const resident = await openApp(browser, backend, { path: "/?project=101&view=list" });
    await waitForProject(resident.page, 101);
    await waitForRecords(resident.page, { min: 5 });

    cases.push(
      await caseWrap(run, "hot-switch-p95-100", async () => {
        const page = resident.page;
        await page.bringToFront();
        await switchMeasure(page, { targetId: 104, excludeText: "Alpha" });
        await page.waitForTimeout(200);
        await switchMeasure(page, { targetId: 101, excludeText: "规模" });
        await page.waitForTimeout(200);
        samples["hot-switch"] = [];
        for (let i = 0; i < SAMPLES; i += 1) {
          samples["hot-switch"].push(
            await switchMeasure(page, { targetId: 104, excludeText: "Alpha" }),
          );
          await switchMeasure(page, { targetId: 101, excludeText: "规模" });
          await page.waitForTimeout(60);
        }
        return gate("hot-switch", samples["hot-switch"], BUDGETS["hot-switch"]);
      }),
    );

    cases.push(
      await caseWrap(run, "filter-result-p95-100", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=list" });
        await waitForProject(win.page, 104);
        await waitForRecords(win.page, { min: 100 });
        const expectedCount = (state) =>
          fixtures.datasets.issues[104].filter(
            (issue) =>
              issue.state === (state === "open" ? "opened" : "closed") && !issue.assignees.length,
          ).length;
        await filterMeasure(win.page, {
          stateValue: "closed",
          expectedCount: expectedCount("closed"),
        });
        samples["filter-result"] = [];
        for (let i = 0; i < SAMPLES; i += 1) {
          const state = i % 2 === 0 ? "open" : "closed";
          samples["filter-result"].push(
            await filterMeasure(win.page, {
              stateValue: state,
              expectedCount: expectedCount(state),
            }),
          );
        }
        await win.context.close();
        return gate("filter-result", samples["filter-result"], BUDGETS["filter-result"]);
      }),
    );

    cases.push(
      await caseWrap(run, "graph-interactive-p95-100", async () => {
        const win = await openApp(browser, backend, { path: "/?project=104&view=graph&issue=1" });
        await waitForProject(win.page, 104);
        await waitForGraphNodes(win.page, { min: 500, timeout: 60000 });
        await graphMeasure(win.page);
        await inputCheck(win.page);
        samples["graph-interactive"] = [];
        for (let i = 0; i < SAMPLES; i += 1) {
          samples["graph-interactive"].push(await graphMeasure(win.page));
          if (i % 10 === 0) await inputCheck(win.page);
        }
        await inputCheck(win.page);
        await win.context.close();
        return gate(
          "graph-interactive",
          samples["graph-interactive"],
          BUDGETS["graph-interactive"],
        );
      }),
    );
    await resident.context.close();

    cases.push(
      await caseWrap(run, "discovery-700-cold-and-backend-ready-p95-100", async () => {
        // 700 个成员项目的真实规模：每个冷样本一个全新数据目录的后端（发现缓存为空），同一次 spawn 顺带量 health 就绪。
        const bigMock = await startMockGitLab(fixtures.datasets, { memberProjects: 700 });
        extras.push(bigMock);
        samples["discovery-cold"] = [];
        samples["backend-ready"] = [];
        for (let i = 0; i < SAMPLES; i += 1) {
          const dataDir = join(rootDir, `${run.suite}-cold`, String(i));
          rmSync(dataDir, { recursive: true, force: true });
          const b = await spawnTimed(dataDir, {
            backendId: `${run.suite}-cold-${i}`,
            source: { platform: "gitlab", baseUrl: bigMock.baseUrl },
            auth: { adapter: "static-token", token: "token-reviewer-fixed" },
            listen: { host: "127.0.0.1", port: 0 },
          });
          try {
            samples["backend-ready"].push(b.readyMs);
            const t0 = performance.now();
            const response = await fetch(
              `http://127.0.0.1:${b.port}/api/project-discovery?q=member`,
            );
            const body = await response.json();
            const ms = performance.now() - t0;
            if (response.status !== 200 || body.items.length < 700)
              throw new Error(
                `cold discovery sample ${i}: ${response.status} items=${body.items?.length}`,
              );
            if (body.cache?.state !== "fresh")
              throw new Error(`sample ${i} was not a cold enumeration`);
            samples["discovery-cold"].push(ms);
          } finally {
            await b.stop();
          }
          rmSync(dataDir, { recursive: true, force: true });
        }
        return {
          cold: gate("discovery-cold", samples["discovery-cold"], NEW_BUDGETS["discovery-cold"]),
          backendReady: gate(
            "backend-ready",
            samples["backend-ready"],
            NEW_BUDGETS["backend-ready"],
          ),
        };
      }),
    );

    cases.push(
      await caseWrap(run, "discovery-700-warm-p95-100", async () => {
        const bigMock =
          extras.find((e) => e.baseUrl && e.projects?.length > 700) ??
          (await startMockGitLab(fixtures.datasets, { memberProjects: 700 }));
        if (!extras.includes(bigMock)) extras.push(bigMock);
        const warm = await startBackend({
          sourceBaseUrl: bigMock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-warm`),
          backendId: `${run.suite}-warm`,
        });
        extras.push(warm);
        const primed = await warm.api("/api/project-discovery?q=member");
        if (primed.json.items.length < 700)
          throw new Error("warm backend not primed with 700 projects");
        samples["discovery-warm"] = [];
        const queries = [
          "member-0",
          "member-01",
          "member-012",
          "scale",
          "member-06",
          "Scale Member 03",
        ];
        for (let i = 0; i < SAMPLES; i += 1) {
          const t0 = performance.now();
          const response = await fetch(
            `${warm.baseUrl}/api/project-discovery?q=${encodeURIComponent(queries[i % queries.length])}`,
          );
          await response.json();
          samples["discovery-warm"].push(performance.now() - t0);
          if (response.status !== 200)
            throw new Error(`warm discovery sample ${i}: ${response.status}`);
        }
        return gate("discovery-warm", samples["discovery-warm"], NEW_BUDGETS["discovery-warm"]);
      }),
    );

    cases.push(
      await caseWrap(run, "launcher-handoff-p95-100", async () => {
        // G1：双击到交出 URL。默认路径（复用上次身份、后端未在跑）：从启动器进程 spawn 起，到输出里出现交出 URL 的那一行。
        const hostPort = mock.baseUrl.replace("http://", "");
        const cred = `glab:${hostPort}:token:lat${Date.now().toString(36).slice(-5)}`;
        await writeTestCredential(cred, "token-reviewer-fixed", "");
        const dataRoot = freshDir(`${run.suite}-launcher`);
        rmSync(dataRoot, { recursive: true, force: true });
        const launcher = join(PRODUCT_ROOT, "launcher", "launcher.ts");
        const shutdownRegistered = async () => {
          try {
            const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
            for (const entry of registry.backends ?? []) {
              await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, {
                method: "POST",
              }).catch(() => {});
              for (let i = 0; i < 100 && pidAlive(entry.pid); i += 1)
                await new Promise((r) => setTimeout(r, 30));
            }
          } catch {}
        };
        try {
          const setup = await new Promise((resolveRun) => {
            const child = spawn(
              process.execPath,
              [
                launcher,
                "--data-root",
                dataRoot,
                "--no-open",
                "--slot-prefix",
                cred,
                "--candidate",
                "1",
              ],
              { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
            );
            let out = "";
            child.stdout.on("data", (c) => (out += c.toString("utf8")));
            child.on("close", (code) => resolveRun({ code, out }));
          });
          if (setup.code !== 0)
            throw new Error(`launcher setup failed: ${setup.out.slice(0, 300)}`);
          samples["launcher-handoff"] = [];
          for (let i = 0; i < SAMPLES; i += 1) {
            await shutdownRegistered();
            const started = performance.now();
            const child = spawn(
              process.execPath,
              [launcher, "--data-root", dataRoot, "--no-open"],
              { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
            );
            const handoff = await new Promise((resolveHandoff, reject) => {
              let out = "";
              const timer = setTimeout(
                () => reject(new Error(`sample ${i}: no handoff line: ${out.slice(0, 300)}`)),
                30000,
              );
              child.stdout.on("data", (c) => {
                out += c.toString("utf8");
                const m = out.match(/入口就绪 → http:\/\/127\.0\.0\.1:(\d+)\//);
                if (m) {
                  clearTimeout(timer);
                  resolveHandoff({ ms: performance.now() - started, out });
                }
              });
              child.on("close", () => {
                clearTimeout(timer);
                if (!/入口就绪/.test(out))
                  reject(
                    new Error(`sample ${i}: launcher exited without handoff: ${out.slice(0, 300)}`),
                  );
              });
            });
            if (/复用健康后端/.test(handoff.out))
              throw new Error(`sample ${i} hit the reuse path, not a fresh start`);
            samples["launcher-handoff"].push(handoff.ms);
            await new Promise((resolveExit) => child.on("close", resolveExit));
          }
          await shutdownRegistered();
          // 样本经默认端口起/复用 hub（A9）——收尾停掉，不给后续验收留常驻占用。
          try {
            const hubRuntime = JSON.parse(
              readFileSync(join(dataRoot, "runtime", "hub.json"), "utf8"),
            );
            await fetch(`http://127.0.0.1:${hubRuntime.port}/api/hub/shutdown`, {
              method: "POST",
            }).catch(() => {});
            for (let i = 0; i < 100; i += 1) {
              const alive = await fetch(`http://127.0.0.1:${hubRuntime.port}/api/hub/health`).then(
                () => true,
                () => false,
              );
              if (!alive) break;
              await new Promise((r) => setTimeout(r, 50));
            }
          } catch {}
          return gate(
            "launcher-handoff",
            samples["launcher-handoff"],
            NEW_BUDGETS["launcher-handoff"],
          );
        } finally {
          await shutdownRegistered();
          await deleteTestCredential(cred).catch(() => {});
        }
      }),
    );
  } finally {
    run.addJson("latency-samples.json", {
      samplesPerMetric: SAMPLES,
      outlierPolicy: OUTLIER_POLICY,
      budgets: { ...BUDGETS, ...NEW_BUDGETS },
      p95: Object.fromEntries(
        Object.entries(samples).map(([k, v]) => [
          k,
          v.length ? Math.round(p95(v) * 10) / 10 : null,
        ]),
      ),
      raw: samples,
    });
    for (const item of [...extras].reverse()) await item.stop().catch(() => {});
    await cleanup();
  }
  return {
    cases,
    extra: {
      outlierPolicy: OUTLIER_POLICY,
      measurementsCount: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, v.length])),
    },
  };
}
