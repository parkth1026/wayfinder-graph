// AC-002 budget：两条分层上游请求预算 + 限流器。
// 启动期 /user ≤2（默认路径与选择器路径）；命中 304 的空闲轮 1 次请求收工（GitLab 与 GitHub）；
// 多页项目任一页的条件请求不得吞掉已取的页（全量兜底轮的删除对账必须成立）；
// 稳态 ≤60 次/小时/项目/身份（空闲与上游持续变化两种情形，受控缩放）；
// 429 的 Retry-After（秒数/HTTP-date/缺省）是下限，任何上游路径都不得绕过；令牌桶跨重启存活且读回有封顶；并发受网关管制。
import { caseWrap, setupSuite, control, requestCounts, resetCounts } from "../lib/harness.mjs";
import { startBackend } from "../lib/product.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { startMockGitHub } from "../lib/mock-github.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { writeTestCredential, deleteTestCredential } from "../../server/lib/credentials.ts";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = resolve(here, "..", "..");
const LAUNCHER = join(PRODUCT_ROOT, "launcher", "launcher.ts");

function runLauncher(launcherArgs, { input = "", timeoutMs = 90000 } = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [LAUNCHER, ...launcherArgs], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    child.stdout.on("data", (c) => stdout.push(c.toString("utf8")));
    child.stderr.on("data", (c) => stdout.push(c.toString("utf8")));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout: stdout.join("") });
    });
    if (input) for (const line of input.split("\n")) child.stdin.write(`${line}\n`);
    child.stdin.end();
  });
}

async function stopRegistry(dataRoot) {
  // 先停 hub（runtime/hub.json 记录端口与 pid；hub 收到 shutdown 会顺带停它管理的
  // backends），再兜底逐个停 backends。只停 backends 会把 detached 的 hub 进程留在后台，
  // 它锁着 dataRoot 的日志文件，下一次运行的 freshDir 直接 EPERM（连续两轮运行实际发生）。
  try {
    const hub = JSON.parse(readFileSync(join(dataRoot, "runtime", "hub.json"), "utf8"));
    if (hub?.port)
      await fetch(`http://127.0.0.1:${hub.port}/api/hub/shutdown`, { method: "POST" }).catch(
        () => {},
      );
  } catch {}
  try {
    const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
    for (const entry of registry.backends ?? [])
      await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" }).catch(
        () => {},
      );
  } catch {}
  await new Promise((r) => setTimeout(r, 700));
}

async function upstreamCount(mock, projectId) {
  const counts = (await requestCounts(mock)).counts;
  return Object.entries(counts)
    .filter(([key]) => key.endsWith(`#${projectId}`))
    .reduce((sum, [, n]) => sum + n, 0);
}

const sync = (b, projectId, reason) =>
  b.api(`/api/projects/${projectId}/sync`, { method: "POST", body: JSON.stringify({ reason }) });

export async function run({ run, fixtures, rootDir }) {
  // 专用目录每次从空开始：同一输出目录上一次运行留下的数据会让冷态/首轮用例测不到。
  const freshDir = (name) => {
    const dir = join(rootDir, name);
    rmSync(dir, { recursive: true, force: true });
    return dir;
  };
  if (process.platform !== "win32") {
    return { cases: [{ id: "windows-only", status: "FAIL", message: "Windows-only suite" }] };
  }
  // intervalScale=0.001：退避阶梯缩到 15ms 起、封顶 300ms，一个「小时」≈ 3.6s 真实时间。
  const { mock, backend, cleanup } = await setupSuite(run, {
    auditBatchSize: 50,
    fullEvery: 1000,
    intervalScale: 0.001,
  });
  const cases = [];
  const hostPort = mock.baseUrl.replace("http://", "");
  const tag = `bd${Date.now().toString(36).slice(-5)}`;
  const extras = [];

  try {
    await backend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
    });
    await sync(backend, 101, "manual");

    cases.push(
      await caseWrap(run, "startup-user-calls", async () => {
        // G5/P14 默认路径：复用上次身份时启动器不打 /user（由后端验证），一次启动总计 ≤2。
        const dataRoot = freshDir(`${run.suite}-launcher`);
        const target = `glab:${hostPort}:token:${tag}`;
        await writeTestCredential(target, "token-reviewer-fixed", "");
        try {
          const first = await runLauncher(
            ["--data-root", dataRoot, "--no-open", "--slot-prefix", target],
            { input: "\n" },
          );
          if (first.code !== 0)
            throw new Error(`first launch failed: ${first.stdout.slice(0, 300)}`);
          await stopRegistry(dataRoot);
          await resetCounts(mock);
          // 新默认路径（A1/A2）：起 hub——launcher/hub 全程零 /user（C4：身份由后端验证）。
          const second = await runLauncher(["--data-root", dataRoot, "--no-open"]);
          if (second.code !== 0)
            throw new Error(`default-path (hub) launch failed: ${second.stdout.slice(0, 300)}`);
          if (!/hub/.test(second.stdout)) throw new Error("默认路径未走 hub 形态");
          const hubCountsNow = (await requestCounts(mock)).counts;
          const hubUser = (hubCountsNow.user ?? 0) + (hubCountsNow["user-unauth"] ?? 0);
          if (hubUser !== 0) throw new Error(`hub 启动期间多发 /user：${hubUser} 次（C4：应为 0）`);
          // 控制台兜底（--pick）复用上次身份再起后端：启动期 /user 由后端那 1 次构成。
          const third = await runLauncher(
            ["--data-root", dataRoot, "--no-open", "--slot-prefix", target, "--pick"],
            { input: "\n" },
          );
          if (third.code !== 0)
            throw new Error(`picker relaunch failed: ${third.stdout.slice(0, 300)}`);
          if (!/[上次使用]/.test(third.stdout)) throw new Error("控制台路径未标注上次使用");
          const counts = (await requestCounts(mock)).counts;
          const userCalls = (counts.user ?? 0) + (counts["user-unauth"] ?? 0);
          await stopRegistry(dataRoot);
          if (userCalls > 2) throw new Error(`startup /user calls: ${userCalls} > 2`);
          run.addJson("startup-user-calls.json", {
            userCalls,
            counts,
            launchOutput: second.stdout.slice(0, 800),
          });
          return { userCalls };
        } finally {
          await deleteTestCredential(target).catch(() => {});
        }
      }),
    );

    cases.push(
      await caseWrap(run, "startup-user-calls-picker", async () => {
        // G5 选择器路径：两个槽的验证结果都已过期时，列表用缓存展示，只重新验证选中的那一个。
        const dataRoot = freshDir(`${run.suite}-picker`);
        const prefix = `glab:${hostPort}:token:${tag}-p`;
        const slots = [`${prefix}1`, `${prefix}2`];
        for (const slot of slots) await writeTestCredential(slot, "token-reviewer-fixed", "");
        try {
          const first = await runLauncher([
            "--data-root",
            dataRoot,
            "--no-open",
            "--slot-prefix",
            prefix,
            "--candidate",
            "1",
          ]);
          if (first.code !== 0)
            throw new Error(`first picker launch failed: ${first.stdout.slice(0, 300)}`);
          await stopRegistry(dataRoot);
          const cacheFile = join(dataRoot, "runtime", "identity-cache.json");
          const cache = JSON.parse(readFileSync(cacheFile, "utf8"));
          for (const slot of slots) {
            if (!cache.slots?.[slot])
              throw new Error(`slot ${slot} not cached after first discovery`);
            cache.slots[slot].verifiedAt = Date.now() - 10 * 60 * 1000;
          }
          writeFileSync(cacheFile, JSON.stringify(cache), "utf8");
          await resetCounts(mock);
          const second = await runLauncher([
            "--data-root",
            dataRoot,
            "--no-open",
            "--slot-prefix",
            prefix,
            "--candidate",
            "1",
          ]);
          if (second.code !== 0)
            throw new Error(`stale picker launch failed: ${second.stdout.slice(0, 300)}`);
          const counts = (await requestCounts(mock)).counts;
          const userCalls = (counts.user ?? 0) + (counts["user-unauth"] ?? 0);
          await stopRegistry(dataRoot);
          if (userCalls > 2) throw new Error(`picker startup /user calls: ${userCalls} > 2`);
          if (!/上次验证过/.test(second.stdout)) throw new Error("选择器未使用缓存展示过期身份");
          return { userCalls };
        } finally {
          for (const slot of slots) await deleteTestCredential(slot).catch(() => {});
        }
      }),
    );

    cases.push(
      await caseWrap(run, "idle-304-one-request", async () => {
        // 确定性门禁：上游零改动的一轮，以 1 次上游请求收工（列表 304）。
        await sync(backend, 101, "manual");
        await sync(backend, 101, "auto");
        await resetCounts(mock);
        const idle = await sync(backend, 101, "auto");
        if (idle.status !== 200)
          throw new Error(`idle round failed: ${JSON.stringify(idle.json).slice(0, 200)}`);
        if (idle.json.requests.notModified !== true) throw new Error("list round not 304");
        const total = await upstreamCount(mock, 101);
        if (total !== 1)
          throw new Error(
            `idle round upstream requests: ${JSON.stringify((await requestCounts(mock)).counts)}`,
          );
        const log = await backend.api("/api/projects/101/synclog");
        const last = log.json.entries.at(-1);
        if ((last.writeCount ?? 0) > 1) throw new Error(`write count ${last.writeCount} > 1`);
        return { upstreamRequests: total, notModified: true, writeCount: last.writeCount };
      }),
    );

    cases.push(
      await caseWrap(run, "multi-page-full-round-no-data-loss", async () => {
        // 多页项目（208 条，3 页）：第 1 页变、第 2 页不变、第 3 页有删除。
        // 多页全量逐页核对，第一页 304 和总数无法证明后页未发生等量替换。
        const pm = await startMockGitLab(fixtures.datasets);
        extras.push(pm);
        for (let i = 0; i < 200; i += 1)
          await control(pm, "addIssue", {
            project: 102,
            issue: {
              iid: 1000 + i,
              title: `分页载荷 ${i}`,
              description: "",
              labels: [],
              assignees: [],
            },
          });
        const pb = await startBackend({
          sourceBaseUrl: pm.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-pages`),
          backendId: `${run.suite}-pages`,
          auditBatchSize: 50,
          fullEvery: 1000,
        });
        extras.push(pb);
        await pb.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${pm.baseUrl}/team/beta` }),
        });
        const first = await sync(pb, 102, "manual");
        if (first.json.summary.total !== 208)
          throw new Error(`initial total ${first.json.summary.total}`);
        await sync(pb, 102, "full");
        const top = (await pb.api("/api/projects/102/issues?sort=updated&limit=1")).json.items[0]
          .iid;
        const originals = [...fixtures.datasets.issues[102]].sort((a, b) =>
          a.updated_at.localeCompare(b.updated_at),
        );
        const deleted = originals[0].iid;
        await control(pm, "deleteIssue", { project: 102, iid: deleted });
        await control(pm, "updateIssue", {
          project: 102,
          iid: top,
          patch: { title: "第 1 页变化锚点" },
        });
        const full = await sync(pb, 102, "full");
        if (!full.json.changes.removed.includes(deleted))
          throw new Error(
            `第 3 页的删除没有对账出来：${JSON.stringify(full.json.changes).slice(0, 300)}`,
          );
        if (!full.json.changes.updated.includes(top)) throw new Error("第 1 页的更新丢失");
        if (full.json.summary.total !== 207)
          throw new Error(`total after delete ${full.json.summary.total}`);

        await resetCounts(pm);
        const idleFull = await sync(pb, 102, "full");
        const idleCounts = (await requestCounts(pm)).counts;
        if (!idleFull.json.full || idleFull.json.requests.list !== 3 ||
            idleFull.json.summary.total !== 207 || idleFull.json.summary.changeCount !== 0)
          throw new Error(`空闲兜底轮未完整核对 3 页：${JSON.stringify(idleFull.json.requests)}`);
        if (
          (idleCounts["issues-list#102"] ?? 0) !== 3 ||
          (idleCounts["issues-count#102"] ?? 0) !== 0
        )
          throw new Error(`空闲兜底轮请求：${JSON.stringify(idleCounts)}`);

        const deleted2 = originals[1].iid;
        await control(pm, "deleteIssue", { project: 102, iid: deleted2 });
        await control(pm, "addIssue", {
          project: 102,
          issue: { iid: 2000, title: "等量替换", description: "", labels: [], assignees: [] },
        });
        const swap = await sync(pb, 102, "full");
        if (
          !swap.json.changes.removed.includes(deleted2) ||
          !swap.json.changes.added.includes(2000)
        )
          throw new Error(`一增一删未对账：${JSON.stringify(swap.json.changes).slice(0, 300)}`);

        await sync(pb, 102, "auto");
        for (let i = 0; i < 150; i += 1)
          await control(pm, "updateIssue", {
            project: 102,
            iid: 1000 + i,
            patch: { title: `批量变更 ${i}` },
          });
        const bulk = await sync(pb, 102, "auto");
        const bulkUpdated = new Set(bulk.json.changes.updated);
        const missing = Array.from({ length: 150 }, (_, i) => 1000 + i).filter(
          (iid) => !bulkUpdated.has(iid),
        );
        if (missing.length)
          throw new Error(`增量轮 >100 条变更丢失 ${missing.length} 条（如 #${missing[0]}）`);
        const after = await sync(pb, 102, "auto");
        if (after.json.changes.updated.length > 1)
          throw new Error(`批量变更下一轮仍在补拉：${after.json.changes.updated.length}`);
        const titles = (await pb.api("/api/projects/102/issues?q=批量变更&limit=500")).json.total;
        if (titles !== 150) throw new Error(`本地快照批量变更条数 ${titles} != 150`);
        return {
          removed: [deleted, deleted2],
          idleFullRequests: idleCounts["issues-list#102"],
          bulkUpdated: bulkUpdated.size,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "github-idle-304-one-request", async () => {
        // A2：GitHub 空闲轮同样 1 次请求（304 必须透传，不能落入删除审计的 25×5 次请求）。
        const gh = await startMockGitHub(fixtures.datasets.github);
        extras.push(gh);
        const gb = await startBackend({
          platform: "github",
          apiBase: `${gh.baseUrl}/`,
          baseUrl: `http://${gh.baseUrl.replace("http://", "")}`,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-github`),
          backendId: `${run.suite}-github`,
          auditBatchSize: 25,
          fullEvery: 1000,
        });
        extras.push(gb);
        const add = await gb.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: "studio/agent-tools" }),
        });
        if (add.status !== 200)
          throw new Error(`add github repo: ${JSON.stringify(add.json).slice(0, 200)}`);
        const repoId = add.json.project.id;
        await sync(gb, repoId, "manual");
        await sync(gb, repoId, "auto");
        await sync(gb, repoId, "auto");
        await resetCounts(gh);
        const idle = await sync(gb, repoId, "auto");
        const entries = (await requestCounts(gh)).entries.filter(
          (e) => String(e.repoId) === String(repoId) && e.kind !== "not-modified",
        );
        if (idle.json.requests.notModified !== true)
          throw new Error(`GitHub 空闲轮未 304：${JSON.stringify(idle.json.requests)}`);
        if (entries.length !== 1)
          throw new Error(
            `GitHub 空闲轮上游请求 ${entries.length} 次：${entries.map((e) => e.kind).join(",")}`,
          );

        // 多页仓库（131 条）的兜底轮：删除与更新都对账出来。
        const wide = await gb.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: "chen/wide-family" }),
        });
        if (wide.status === 200) {
          const wideId = wide.json.project.id;
          await sync(gb, wideId, "manual");
          const issues = [...fixtures.datasets.github.issues[wideId]]
            .filter((i) => !i.isPullRequest)
            .sort((a, b) => a.updated_at.localeCompare(b.updated_at));
          await control(gh, "deleteIssue", { repo: wideId, number: issues[0].number });
          const full = await sync(gb, wideId, "full");
          if (!full.json.changes.removed.includes(issues[0].number))
            throw new Error("GitHub 多页兜底轮未对账删除");
        }
        return { idleRequests: entries.length, wideRepo: wide.status };
      }),
    );

    cases.push(
      await caseWrap(run, "steady-hour-budget", async () => {
        // 稳态（上游零变化）≤60 次/小时/项目/身份：缩放后一个虚拟小时 = 3.6s，观测两个虚拟小时。
        const browser = await launchBrowser();
        try {
          const context = await browser.newContext();
          const p = await context.newPage();
          await p.goto(`${backend.baseUrl}/?project=101&view=list`);
          await p.waitForSelector("body[data-app-ready='1']", { timeout: 20000 });
          await new Promise((r) => setTimeout(r, 800));
          await resetCounts(mock);
          const virtualHours = 2;
          await new Promise((r) => setTimeout(r, 3600_000 * 0.001 * virtualHours));
          const count = await upstreamCount(mock, 101);
          const diag = (await backend.api("/api/diagnostics")).json;
          await context.close();
          if (diag.schedule.consumers < 1) throw new Error("no consumers observed");
          if (count > 60 * virtualHours)
            throw new Error(
              `steady upstream requests ${count} > ${60 * virtualHours} in ${virtualHours}h`,
            );
          run.addJson("steady-hour.json", {
            count,
            virtualHours,
            consumers: diag.schedule.consumers,
          });
          return { count, budget: 60 * virtualHours };
        } finally {
          await browser.close();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "steady-budget-under-churn", async () => {
        // 上游持续变化时预算照样成立：任意一个（缩放后的）小时窗口内，该项目上游请求 ≤ 60。
        const cb = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-churn`),
          backendId: `${run.suite}-churn`,
          auditBatchSize: 50,
          fullEvery: 1000,
          intervalScale: 0.001,
        });
        extras.push(cb);
        await cb.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/gamma` }),
        });
        await sync(cb, 103, "manual");
        const iid = fixtures.datasets.issues[103][0].iid;
        const browser = await launchBrowser();
        try {
          const context = await browser.newContext();
          const p = await context.newPage();
          await p.goto(`${cb.baseUrl}/?project=103&view=list`);
          await p.waitForSelector("body[data-app-ready='1']", { timeout: 20000 });
          await resetCounts(mock);
          const windowMs = 3600;
          const end = Date.now() + windowMs * 2;
          let n = 0;
          while (Date.now() < end) {
            await control(mock, "updateIssue", {
              project: 103,
              iid,
              patch: { title: `持续变化 ${n++}` },
            });
            await new Promise((r) => setTimeout(r, 20));
          }
          const entries = (await requestCounts(mock)).entries
            .filter((e) => String(e.projectId) === "103")
            .map((e) => Date.parse(e.at))
            .sort((a, b) => a - b);
          let maxInWindow = 0;
          for (let i = 0, j = 0; i < entries.length; i += 1) {
            while (entries[i] - entries[j] >= windowMs) j += 1;
            maxInWindow = Math.max(maxInWindow, i - j + 1);
          }
          await context.close();
          run.addJson("steady-churn.json", { changes: n, requests: entries.length, maxInWindow });
          if (maxInWindow > 60)
            throw new Error(`上游持续变化时一个小时窗口内 ${maxInWindow} 次请求 > 60`);
          if (entries.length < 10)
            throw new Error(
              `持续变化期间几乎没有同步（${entries.length} 次），预算门禁不能靠停摆通过`,
            );
          return { changes: n, requests: entries.length, maxInWindow };
        } finally {
          await browser.close();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "retry-after-floor", async () => {
        // A9/P8：429 + Retry-After 是下限——窗口期内任何同步不得发出上游请求。
        await control(mock, "fail", {
          mode: "ratelimit",
          match: { path: "projects/101/issues" },
          times: 1,
          retryAfter: 2,
        });
        await resetCounts(mock);
        const limited = await sync(backend, 101, "auto");
        if (limited.status === 200) throw new Error("rate-limited round unexpectedly succeeded");
        if (limited.json?.error?.code !== "RATE_LIMITED")
          throw new Error(`code: ${limited.json?.error?.code}`);
        const diag = (await backend.api("/api/diagnostics")).json;
        if (!diag.rateLimit?.retryAfterUntil) throw new Error("retryAfterUntil not exposed");
        await resetCounts(mock);
        const blocked = await sync(backend, 101, "auto");
        if (blocked.status === 200) throw new Error("retry-after window bypassed");
        const leaked = await upstreamCount(mock, 101);
        if (leaked !== 0) throw new Error(`upstream requests during retry-after window: ${leaked}`);
        await new Promise((r) => setTimeout(r, 2500));
        await control(mock, "clearFailures");
        const recovered = await sync(backend, 101, "auto");
        if (recovered.status !== 200)
          throw new Error(`recovery failed: ${JSON.stringify(recovered.json).slice(0, 160)}`);
        return { retryAfterUntil: diag.rateLimit.retryAfterUntil, leaked, recovered: true };
      }),
    );

    cases.push(
      await caseWrap(run, "retry-after-forms", async () => {
        // Retry-After 的 HTTP-date 形态按日期生效；429 不带 Retry-After 时也有保守下限（不是 15s 后照打）。
        const results = {};
        for (const [form, retryAfter, minMs, maxMs] of [
          ["http-date", new Date(Date.now() + 6000).toUTCString(), 3000, 8000],
          ["missing", "none", 50_000, 70_000],
        ]) {
          const fb = await startBackend({
            sourceBaseUrl: mock.baseUrl,
            token: "token-reviewer-fixed",
            dataDir: freshDir(`${run.suite}-ra-${form}`),
            backendId: `${run.suite}-ra-${form}`,
          });
          try {
            await fb.api("/api/projects", {
              method: "POST",
              body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
            });
            await sync(fb, 102, "manual");
            await control(mock, "fail", {
              mode: "ratelimit",
              match: { path: "projects/102/issues" },
              times: 1,
              retryAfter,
            });
            const limited = await sync(fb, 102, "auto");
            await control(mock, "clearFailures");
            if (limited.json?.error?.code !== "RATE_LIMITED")
              throw new Error(`${form}: code ${limited.json?.error?.code}`);
            const until = (await fb.api("/api/diagnostics")).json.rateLimit.retryAfterUntil;
            const delta = until - Date.now();
            if (!(delta >= minMs && delta <= maxMs))
              throw new Error(`${form}: 下限 ${delta}ms 不在 [${minMs}, ${maxMs}]`);
            results[form] = delta;
          } finally {
            await fb.stop();
          }
        }
        return results;
      }),
    );

    cases.push(
      await caseWrap(run, "no-upstream-bypass-during-retry-after", async () => {
        // 限流窗口内，同步之外的上游路径（选择项目核验、加入项目、图补齐、讨论拉取）同样不发请求。
        const xb = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-bypass`),
          backendId: `${run.suite}-bypass`,
        });
        extras.push(xb);
        await xb.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
        });
        await sync(xb, 101, "manual");
        await control(mock, "fail", {
          mode: "ratelimit",
          match: { path: "projects/101/issues" },
          times: 1,
          retryAfter: 30,
        });
        await sync(xb, 101, "auto");
        await control(mock, "clearFailures");
        await resetCounts(mock);
        const iid = fixtures.datasets.issues[101][0].iid;
        const responses = {
          selection: (
            await xb.api("/api/project-selection", {
              method: "POST",
              body: JSON.stringify({ projectId: "101" }),
            })
          ).status,
          addProject: (
            await xb.api("/api/projects", {
              method: "POST",
              body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
            })
          ).status,
          graph: (await xb.api(`/api/projects/101/graph?focus=${iid}`)).status,
          notes: (await xb.api(`/api/projects/101/issues/${iid}?refresh=notes`)).status,
        };
        const counts = (await requestCounts(mock)).counts;
        const total = Object.values(counts).reduce((s, n) => s + n, 0);
        if (total !== 0)
          throw new Error(
            `限流窗口内仍有上游请求：${JSON.stringify(counts)}（响应 ${JSON.stringify(responses)}）`,
          );
        return { responses };
      }),
    );

    cases.push(
      await caseWrap(run, "bucket-survives-restart", async () => {
        // D10：桶状态落盘跨重启——重启后立即同步不得发出请求（仍在 Retry-After 窗口内）。
        const dataDir = freshDir(`${run.suite}-bucket`);
        const b1 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-bucket`,
        });
        await b1.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
        });
        await sync(b1, 102, "auto");
        await control(mock, "fail", {
          mode: "ratelimit",
          match: { path: "projects/102/issues" },
          times: 1,
          retryAfter: 8,
        });
        const limited = await sync(b1, 102, "auto");
        if (limited.status === 200) throw new Error("expected rate limit");
        await b1.stop();
        const b2 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir,
          backendId: `${run.suite}-bucket`,
        });
        try {
          await resetCounts(mock);
          const blocked = await sync(b2, 102, "auto");
          if (blocked.status === 200) throw new Error("bucket state lost across restart (bypass)");
          if ((await upstreamCount(mock, 102)) !== 0)
            throw new Error("restart bypassed the retry-after floor");
          const diag = (await b2.api("/api/diagnostics")).json;
          if (!diag.rateLimit?.retryAfterUntil)
            throw new Error("retryAfterUntil not restored from disk");
          run.addJson("bucket-restart.json", {
            blocked: blocked.json?.error?.code,
            retryAfterUntil: diag.rateLimit.retryAfterUntil,
          });
          return { code: blocked.json?.error?.code };
        } finally {
          await control(mock, "clearFailures");
          await b2.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "bucket-refill-clamped-on-load", async () => {
        // 读回封顶：落盘时空桶、墙上时钟过去 30 天（休眠/改时间）→ 读回不得补满；时钟倒退 → 不补。
        const results = {};
        for (const [label, savedAt] of [
          ["slept-30-days", Date.now() - 30 * 86400_000],
          ["clock-moved-back", Date.now() + 3600_000],
        ]) {
          const dataDir = freshDir(`${run.suite}-clamp-${label}`);
          mkdirSync(dataDir, { recursive: true });
          writeFileSync(
            join(dataDir, "ratelimit.json"),
            JSON.stringify({ available: 0, savedAt, retryAfterUntil: null }),
            "utf8",
          );
          const b = await startBackend({
            sourceBaseUrl: mock.baseUrl,
            token: "token-reviewer-fixed",
            dataDir,
            backendId: `${run.suite}-clamp`,
          });
          try {
            const rl = (await b.api("/api/diagnostics")).json.rateLimit;
            // 双池结构（api-mock §7）：旧单桶字段归入 background 段。
            if (!rl.background.wasLoadClamped) throw new Error(`${label}: wasLoadClamped 未置位`);
            if (rl.background.available > rl.background.capacity * 0.1)
              throw new Error(
                `${label}: 读回补到 ${rl.background.available} / ${rl.background.capacity}`,
              );
            results[label] = rl.background.available;
          } finally {
            await b.stop();
          }
        }
        return results;
      }),
    );

    cases.push(
      await caseWrap(run, "concurrency-bounded", async () => {
        // R8：并发由出口网关管制（≤6）。快照优先（B1）后图冷打开不再同步取 links，过期 links
        // 转入后台补齐队列（C1：批量补齐=background）——「多路并发需求、上游峰值仍 ≤6」的
        // 等价载体是双项目同时补齐：mock 侧先 bump 一批 issue 让下一轮 sync 标记 stale 入队，
        // /links 加 150ms 延迟拉开并发窗口。测量窗内只剩本后端后台池流量：不开图、不碰主后端
        // （本用例是 suite 最后一个，先停掉主后端，避免它的请求污染 mock 的 maxInflight 口径）。
        const cBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: freshDir(`${run.suite}-conc`),
          backendId: `${run.suite}-conc`,
        });
        const poolsIdle = async () => {
          const d = (await cBackend.api("/api/diagnostics")).json;
          return !d.rateLimit?.interactive?.inflight && !d.rateLimit?.background?.inflight;
        };
        const drainPools = async () => {
          for (let i = 0; i < 300 && !(await poolsIdle()); i += 1)
            await new Promise((r) => setTimeout(r, 100));
        };
        try {
          for (const path of ["neon/TWE/aes-agent", "team/alpha"])
            await cBackend.api("/api/projects", {
              method: "POST",
              body: JSON.stringify({ address: `${mock.baseUrl}/${path}` }),
            });
          await sync(cBackend, 120, "manual");
          await sync(cBackend, 101, "manual");
          // 等初始同步轮留下的补齐队列排空（双池 inflight 归零），让测量窗从静默开始；
          // 用 diagnostics 观测而不是开图轮询——打开被测图本身会把它的 stale 消费掉。
          await drainPools();
          await backend.stop();
          for (const project of [120, 101]) {
            for (let iid = 1; iid <= 12; iid += 1)
              await control(mock, "updateIssue", {
                project,
                iid,
                patch: { title: `R8 bump ${iid}` },
              });
          }
          await control(mock, "delay", { match: { path: "/links" }, ms: 150 });
          // reset 先于触发 sync：sync 轮的分页取数与后台补齐都走 background 池（outlet 默认
          // quotaClass=background，C1 分类），窗口内全部上游流量由同一并发闸（≤6）管制。
          await fetch(`${mock.baseUrl}/__control/requests/reset-inflight`, { method: "POST" });
          await Promise.all([sync(cBackend, 120, "manual"), sync(cBackend, 101, "manual")]);
          await drainPools();
          const observed = (await requestCounts(mock)).maxInflight;
          if (observed > 6) throw new Error(`max concurrent upstream requests ${observed} > 6`);
          if (observed < 2) throw new Error(`并发未发生（峰值 ${observed}），无法证明网关管制`);
          return { maxInflight: observed };
        } finally {
          await control(mock, "clearFailures");
          await control(mock, "delay", { match: { path: "/links" }, ms: 0 });
          await cBackend.stop();
        }
      }),
    );
  } finally {
    for (const item of [...extras].reverse()) await item.stop().catch(() => {});
    await cleanup();
  }
  return { cases };
}
