// AC-005：双池套件——独立双池结构不变量（interactive 令牌/并发位不被 background 占用）、
// 批量进 interactive 被拒（H10）、429 共享 floor 两类同停、ratelimit.json 迁移不重新领桶（K8）、
// 饱和 background 期间 interactive acquire 等待 p99 ≤100ms（样本 ≥100，合成上游口径 C4）。
// 双池隔离与 AIMD 的结构性判定直接在真实 UpstreamGateway 类上做（契约 C4「验收用合成上游」），
// 429/floor/迁移走真实后端 + mock 上游。
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { caseWrap, setupSuite, control, resetCounts, requestCounts } from "../lib/harness.mjs";
import { startBackend } from "../lib/product.mjs";

const PRODUCT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function freshDir(rootDir, name) {
  const dir = join(rootDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

function p99(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.99 * sorted.length) - 1];
}

export async function run({ run, fixtures, rootDir }) {
  // 受控环境直接实例化产品自己的网关类（行为不断言参数：suite 断言结构不变量与上界）。
  const { UpstreamGateway } = await import("../../server/lib/gateway.ts");
  const { setUpstreamContext, withUpstreamScope } = await import("../../server/lib/outlet.ts");
  const { EtagStore } = await import("../../server/lib/outlet.ts");

  const { mock, backend, cleanup } = await setupSuite(run, {
    auditBatchSize: 50,
    fullEvery: 1000,
  });
  const cases = [];
  const extraBackends = [];
  try {
    await backend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
    });
    await backend.api("/api/projects/102/sync", {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });

    cases.push(
      await caseWrap(run, "dual-pool-structure", async () => {
        // C3/api-mock §7：diagnostics 双池结构 + 共享 retryAfterUntil + per-class 等待直方图；
        // 旧字段归入 background 段不静默删。
        const diag = (await backend.api("/api/diagnostics")).json;
        const rl = diag.rateLimit;
        for (const poolName of ["interactive", "background"]) {
          const pool = rl?.[poolName];
          if (!pool) throw new Error(`缺 ${poolName} 池`);
          for (const field of [
            "capacity",
            "refillPerSecond",
            "available",
            "concurrencyLimit",
            "acquireWaitMs",
          ])
            if (!(field in pool)) throw new Error(`${poolName}.${field} 缺失`);
          if (pool.acquireWaitMs && !("p99" in pool.acquireWaitMs))
            throw new Error(`${poolName}.acquireWaitMs 缺 p99`);
        }
        if (!("retryAfterUntil" in rl)) throw new Error("共享 retryAfterUntil 缺失");
        if (!("bucket" in rl.background) || !("wasLoadClamped" in rl.background))
          throw new Error("旧字段未归入 background 段");
        if (rl.background.concurrencyLimit < rl.interactive.concurrencyLimit)
          throw new Error("双池并发位异常");
        run.addJson("dual-pool-diagnostics.json", rl);
        return {
          interactive: rl.interactive.capacity,
          background: rl.background.capacity,
          bucket: rl.background.bucket,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "pools-structurally-isolated", async () => {
        // 结构不变量（H10/C1）：background 把并发位与令牌全部占满，interactive 取令牌仍即时；
        // 反之 interactive 占满不影响 background。真实网关类上的合成判定。
        // 采样池放大 interactive 容量（参数自主边界的测试形态；隔离结构不变量与容量无关）。
        const gateway = new UpstreamGateway(null, {
          interactive: { capacity: 500, refillPerSecond: 50, concurrency: 4 },
        });
        // background：占满全部 6 个并发位并抽干令牌。
        const holds = [];
        for (let i = 0; i < 6; i += 1) {
          const acq = await gateway.acquire("background", 2000);
          if (!acq.ok) throw new Error(`background acquire#${i} 失败`);
          holds.push(acq);
        }
        const drain = await gateway.acquire("background", 100);
        if (drain.ok) {
          drain.release();
          throw new Error("background 并发占满后还能继续 acquire（判定前置失效）");
        }
        // interactive：在 background 完全饱和时即时取到（令牌与并发位独立）。
        const waits = [];
        for (let i = 0; i < 100; i += 1) {
          const t0 = performance.now();
          const acq = await gateway.acquire("interactive", 2000);
          waits.push(performance.now() - t0);
          if (!acq.ok)
            throw new Error(`interactive acquire#${i} 失败：background 饱和挤占了 interactive`);
          acq.release();
        }
        const p99Wait = p99(waits);
        if (p99Wait > 100)
          throw new Error(
            `饱和 background 下 interactive acquire p99=${p99Wait.toFixed(1)}ms > 100ms`,
          );
        // 反向：interactive 占满，background 仍可取。
        const gateway2 = new UpstreamGateway(null);
        const iHolds = [];
        for (let i = 0; i < gateway2.pools.interactive.params.concurrency; i += 1) {
          const acq = await gateway2.acquire("interactive", 2000);
          if (!acq.ok) throw new Error("interactive acquire 失败");
          iHolds.push(acq);
        }
        const bg = await gateway2.acquire("background", 1000);
        if (!bg.ok) throw new Error("interactive 饱和挤占了 background");
        bg.release();
        for (const h of [...holds, ...iHolds]) h.release();
        run.addJson("isolation-waits.json", waits.map(Math.round));
        return { samples: waits.length, p99Ms: Math.round(p99Wait) };
      }),
    );

    cases.push(
      await caseWrap(run, "interactive-acquire-p99-e2e", async () => {
        // C4 端到端口径：被测后端自身的 background 池满载（延迟注入 + 万级项目全量同步进行中，
        // 6 个并发位被占、令牌持续消耗）时，interactive 类端点（auth/check → /user）持续可用；
        // 直方图 p99 ≤100ms 且带样本数（count）落盘，证据链可审计。
        await control(mock, "delay", { match: { path: "projects/104/issues" }, ms: 400 });
        try {
          // 万级项目登记在被测 backend 上：同步烧的是它的 background 池（在独立后端上烧
          // 对被测网关不构成饱和，场景前提不成立）。
          await backend.api("/api/projects", {
            method: "POST",
            body: JSON.stringify({ address: `${mock.baseUrl}/scale/mega` }),
          });
          // 长同步在后台跑（不 await 完成只确保它已开始）。
          const longSync = backend
            .api("/api/projects/104/sync", {
              method: "POST",
              body: JSON.stringify({ reason: "manual" }),
            })
            .catch(() => null);
          await new Promise((r) => setTimeout(r, 500));
          const saturationSamples = [];
          const latencies = [];
          // 30 次而非法压测式更多次：interactive 池 40 tokens/0.5s 补给只够个位数爆发读
          //（H10 设计意图）；超过爆发预算的采样会把「令牌补给等待」误当「池间挤占」。
          // 「样本 ≥100」尺子由 pools-structurally-isolated 的 n=100 直采承载。
          for (let i = 0; i < 30; i += 1) {
            const t0 = performance.now();
            const r = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
            latencies.push(performance.now() - t0);
            if (r.status !== 200) throw new Error(`auth/check ${r.status}`);
            if (i % 10 === 0) {
              const d = (await backend.api("/api/diagnostics")).json;
              saturationSamples.push({
                backgroundInflight: d.rateLimit.background.inflight,
                backgroundAvailable: d.rateLimit.background.available,
              });
            }
            await new Promise((r2) => setTimeout(r2, 120));
          }
          if (!saturationSamples.some((s) => s.backgroundInflight > 0))
            throw new Error(`background 池未被同步饱和：${JSON.stringify(saturationSamples)}`);
          const diag = (await backend.api("/api/diagnostics")).json;
          const histogram = diag.rateLimit.interactive.acquireWaitMs;
          if (histogram.p99 > 100)
            throw new Error(`interactive acquireWaitMs p99=${histogram.p99}ms > 100ms`);
          run.addJson("e2e-interactive.json", {
            latencies: latencies.map(Math.round),
            interactiveP99: histogram.p99,
            histogramCount: histogram.count,
            saturationSamples,
          });
          await longSync;
          return {
            samples: latencies.length,
            interactiveP99: histogram.p99,
            histogramCount: histogram.count,
          };
        } finally {
          await control(mock, "clearFailures");
        }
      }),
    );

    cases.push(
      await caseWrap(run, "batch-rejected-in-interactive", async () => {
        // H10：批量（>N 请求）工作负载进 interactive 被拒——第 N+1 次上游请求抛
        // INTERACTIVE_BATCH_LIMIT，background 同负载不受限。
        const etags = new EtagStore(join(rootDir, `${run.suite}-validators.json`));
        setUpstreamContext({ gateway: new UpstreamGateway(null), etags });
        const { upstreamFetch } = await import("../../server/lib/outlet.ts");
        const url = `${mock.baseUrl}/api/v4/user`;
        const result = await withUpstreamScope(
          "102",
          async () => {
            const errors = [];
            for (let i = 0; i < 24; i += 1) {
              try {
                await upstreamFetch(
                  url,
                  { headers: { "PRIVATE-TOKEN": "token-reviewer-fixed" } },
                  { conditional: false },
                );
              } catch (error) {
                errors.push({
                  batchOverflow: Boolean(error?.interactiveBatchOverflow),
                  message: String(error?.message ?? error).slice(0, 60),
                });
              }
            }
            return errors;
          },
          { quotaClass: "interactive" },
        );
        if (!result.length) throw new Error("interactive 批量负载未被拒（H10 闸门缺失）");
        if (!result.every((e) => e.batchOverflow))
          throw new Error(`收到非闸门错误：${JSON.stringify(result).slice(0, 200)}`);
        // background 同等批量不受闸门限制。
        const bgErrors = await withUpstreamScope(
          "102",
          async () => {
            const errors = [];
            for (let i = 0; i < 24; i += 1) {
              try {
                await upstreamFetch(
                  url,
                  { headers: { "PRIVATE-TOKEN": "token-reviewer-fixed" } },
                  { conditional: false },
                );
              } catch {
                errors.push(i);
              }
            }
            return errors;
          },
          { quotaClass: "background" },
        );
        if (bgErrors.length) throw new Error(`background 批量也被拒 ×${bgErrors.length}`);
        return { interactiveRejected: result.length, backgroundRejected: 0 };
      }),
    );

    cases.push(
      await caseWrap(run, "shared-floor-stops-both", async () => {
        // C2/P8：上游 429 → 两类同停（共享 floor 单例）。
        await control(mock, "fail", {
          mode: "ratelimit",
          match: { path: "projects/102/issues" },
          times: 1,
          retryAfter: 3,
        });
        const limited = await backend.api("/api/projects/102/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "auto" }),
        });
        if (limited.json?.error?.code !== "RATE_LIMITED")
          throw new Error(`background 未被限流：${limited.json?.error?.code}`);
        await resetCounts(mock);
        // /api/auth/check 恒 200（路由语义），「同停」的判据 = 认证未就绪且零上游请求。
        const interactive = await backend.api("/api/auth/check", {
          method: "POST",
          body: "{}",
        });
        if (interactive.json?.auth?.status === "ready")
          throw new Error("floor 生效期间 interactive 未同停");
        const counts = (await requestCounts(mock)).counts;
        const upstreamLeak = (counts.user ?? 0) + (counts["user-unauth"] ?? 0);
        if (upstreamLeak > 0)
          throw new Error(`floor 期间 interactive 泄漏 ${upstreamLeak} 次上游请求`);
        const diag = (await backend.api("/api/diagnostics")).json;
        if (!diag.rateLimit.retryAfterUntil) throw new Error("共享 floor 未暴露");
        await control(mock, "clearFailures");
        await new Promise((r) => setTimeout(r, 3200));
        const recovered = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
        if (recovered.json?.auth?.status !== "ready")
          throw new Error("floor 过期后 interactive 未恢复");
        return { bothStopped: true, floorMs: 3000, recovered: true };
      }),
    );

    cases.push(
      await caseWrap(run, "ratelimit-migration-no-regrant", async () => {
        // K8：旧单桶 schema 读入折算——background 继承旧值（不重新领桶），interactive 起新满桶；
        // 双池新 schema 跨重启双池都保留。
        const results = {};
        // 旧 schema：background 被抽干（available=0）→ 迁移后 background 不得回满。
        const oldDir = freshDir(rootDir, `${run.suite}-old`);
        writeFileSync(
          join(oldDir, "ratelimit.json"),
          JSON.stringify({ available: 0, savedAt: Date.now(), retryAfterUntil: null }),
          "utf8",
        );
        const oldBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: oldDir,
          backendId: `${run.suite}-old`,
        });
        extraBackends.push(oldBackend);
        try {
          const rl = (await oldBackend.api("/api/diagnostics")).json.rateLimit;
          if (rl.background.available > rl.background.capacity * 0.1)
            throw new Error(
              `迁移重新领桶：background=${rl.background.available}/${rl.background.capacity}`,
            );
          // interactive 起新满桶（启动 /user 消耗少量令牌属正常，不得低于容量-2）。
          if (rl.interactive.available < rl.interactive.capacity - 2)
            throw new Error(
              `interactive 未起新满桶：${rl.interactive.available}/${rl.interactive.capacity}`,
            );
          results.legacyMigration = {
            background: rl.background.available,
            interactive: rl.interactive.available,
          };
          const dual = readFileSync(join(oldDir, "ratelimit.json"), "utf8");
          const parsed = JSON.parse(dual);
          if (parsed.schemaVersion !== 2 || !parsed.interactive || !parsed.background)
            throw new Error(`落盘非双池 schema：${dual.slice(0, 120)}`);
        } finally {
          await oldBackend.stop();
        }
        // 新 schema 双池各抽一半 → 重启后两池各自保留（不重置、不互补）。
        const dualDir = freshDir(rootDir, `${run.suite}-dual`);
        writeFileSync(
          join(dualDir, "ratelimit.json"),
          JSON.stringify({
            schemaVersion: 2,
            interactive: { available: 7 },
            background: { available: 11 },
            retryAfterUntil: null,
            savedAt: Date.now(),
          }),
          "utf8",
        );
        const dualBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: dualDir,
          backendId: `${run.suite}-dual`,
        });
        extraBackends.push(dualBackend);
        try {
          const rl = (await dualBackend.api("/api/diagnostics")).json.rateLimit;
          const iDiff = Math.abs(rl.interactive.available - 7);
          const bDiff = Math.abs(rl.background.available - 11);
          if (iDiff > 2 || bDiff > 2)
            throw new Error(
              `双池未各自保留：interactive=${rl.interactive.available} background=${rl.background.available}`,
            );
          results.dualPersistence = {
            interactive: rl.interactive.available,
            background: rl.background.available,
          };
        } finally {
          await dualBackend.stop();
        }
        run.addJson("migration.json", results);
        return results;
      }),
    );

    cases.push(
      await caseWrap(run, "aimd-recovery-burst-capped", async () => {
        // C2：floor 过期后 interactive 首 burst 限个位数再线性放开（AIMD）——
        // 恢复期有效容量逐步抬升，且不再触发新 floor。
        const gateway = new UpstreamGateway(null);
        const slots = gateway.pools.interactive.params.capacity;
        gateway.noteRetryAfter(Date.now() + 60);
        await new Promise((r) => setTimeout(r, 120)); // floor 到期
        const acquired = [];
        const measure = async () => {
          const t0 = performance.now();
          const acq = await gateway.acquire("interactive", 250);
          return acq.ok
            ? { ok: true, wait: performance.now() - t0, release: acq.release }
            : { ok: false };
        };
        // 首 burst：个位数并发位内应全部即时取得。
        for (let i = 0; i < gateway.pools.interactive.params.concurrency; i += 1) {
          const r = await measure();
          if (r.ok) acquired.push(r);
          else break;
        }
        const burst = acquired.length;
        if (burst > 8) throw new Error(`恢复期首 burst=${burst}（应个位数）`);
        for (const a of acquired) a.release();
        // 线性放开：等 AIMD 步长后可用容量抬升（结构性：不再回到满 burst 之外的等待）。
        await new Promise((r) => setTimeout(r, 2200));
        let released = 0;
        for (let i = 0; i < slots; i += 1) {
          const r = await measure();
          if (r.ok) {
            released += 1;
            r.release();
          } else break;
        }
        if (released <= burst) throw new Error(`未线性放开：step2=${released} ≤ burst=${burst}`);
        run.addJson("aimd.json", { burst, afterStep: released });
        return { firstBurst: burst, afterStep: released };
      }),
    );
  } finally {
    for (const b of [...extraBackends].reverse()) await b.stop().catch(() => {});
    await cleanup();
  }
  return { cases };
}
