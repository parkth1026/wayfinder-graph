// AC-006 ruler：验尺子本身会红。向被测路径注入已知退化后对应 suite 退出码非 0（直跑 run.mjs）。
// 手法是变异测试：复制产品到隔离目录做文本补丁，跑真实 suite 子进程，不往产品里塞测试钩子；
// 样本量与门槛一律与正式运行相同（不经任何放松参数）。同一 suite 的「注入前」只跑一次，各注入共用。
// 注入矩阵落盘：注入了什么 / 注入前退出码 / 注入后退出码 / 注入后哪条断言在哪一行红。
import { caseWrap } from "../lib/harness.mjs";
import { PRODUCT_ROOT } from "../lib/product.mjs";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const INJECTIONS = [
  {
    id: "latency-slow-api",
    what: "本机 API 每个 JSON 响应前额外等待 160ms（交互路径时延升到基线的数倍）",
    patch: {
      file: join("server", "lib", "api.ts"),
      from: "  sendJson(response: ServerResponse, status: number, payload: unknown): void {\n    const body = JSON.stringify(payload);",
      to: "  sendJson(response: ServerResponse, status: number, payload: unknown): void {\n    const body = JSON.stringify(payload);\n    const until = Date.now() + 160;\n    while (Date.now() < until) {}",
    },
    suite: "latency",
    expectRedCase: /hot-switch-p95-100|filter-result-p95-100|graph-interactive-p95-100/,
  },
  {
    id: "write-per-node",
    what: "图范围 links 补齐退回逐节点落盘（每补一个节点 persist 一次，单轮写盘次数 >1）",
    patch: {
      // 快照优先改造后，图范围补齐的载体是后台补齐队列（reconcile.ts 的 drain worker）。
      file: join("server", "lib", "reconcile.ts"),
      from: "                reconciled.push(iid);",
      to: "                reconciled.push(iid);\n                store.persist();",
    },
    suite: "latency",
    expectRedCase: /sync-write-count/,
  },
  {
    id: "conditional-off",
    what: "上游条件请求关闭（空闲轮不再以 1 次请求收工）",
    patch: {
      file: join("server", "lib", "outlet.ts"),
      from: "  const conditional = opts.conditional !== false;",
      to: "  const conditional = false as boolean;",
    },
    suite: "budget",
    expectRedCase: /idle-304-one-request/,
  },
  {
    id: "per-window-polling",
    what: "前端退回每个窗口各自定时触发同步（5 个窗口 5 份请求）",
    patch: {
      file: join("web", "app.js"),
      from: "function armSync() {",
      to: 'function armSync() {\n    if (!window.__rulerPoll && state.projectId) {\n        window.__rulerPoll = setInterval(() => { void api.sync(state.projectId, "auto").catch(() => { }); }, 200 + Math.floor(Math.random() * 50));\n    }',
    },
    suite: "scheduling",
    expectRedCase: /five-windows-one-schedule/,
  },
];

function copyProductTo(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const root = resolve(PRODUCT_ROOT);
  // cpSync 在应用 filter 前就拒绝「目标位于源目录内」，而验收根按 README/契约的记录
  // 常落在产品目录下的 .aes-agents/；按同一过滤规则手工遍历拷贝，绕开该路径前缀守卫。
  // 产品根即仓库根：.git/ 与 .aes-workflow/（设计记录）不是被测产品，同样跳过。
  const skipped = (rel) =>
    rel === ".git" ||
    rel.startsWith(".aes-workflow") ||
    rel.startsWith("node_modules") ||
    rel.startsWith("dist-release") ||
    rel.startsWith("data") ||
    rel.startsWith(".aes-agents");
  const walk = (from, to, rel) => {
    if (statSync(from).isDirectory()) {
      mkdirSync(to, { recursive: true });
      for (const entry of readdirSync(from, { withFileTypes: true })) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (skipped(childRel)) continue;
        walk(join(from, entry.name), join(to, entry.name), childRel);
      }
    } else {
      copyFileSync(from, to);
    }
  };
  walk(root, dir, "");
  cpSync(join(root, "node_modules"), join(dir, "node_modules"), { recursive: true });
}

function applyPatch(root, patch) {
  const file = join(root, patch.file);
  const text = readFileSync(file, "utf8");
  if (!text.includes(patch.from))
    throw new Error(`注入锚点未找到（${patch.file}）：${patch.from.slice(0, 80)}`);
  writeFileSync(file, text.replace(patch.from, patch.to), "utf8");
}

function runSuite(dir, suite, runId) {
  // 每次运行独立环境根：前后两跑共享环境会让「补齐过的缓存」掩盖注入退化（曾实际发生）。
  const envRoot = resolve(dir, "ruler-env", runId);
  const reportPath = join(envRoot, `${runId}.json`);
  const env = { ...process.env, GRAPH_ACCEPTANCE_ROOT: envRoot };
  delete env.GRAPH_LATENCY_SAMPLES;
  const result = spawnSync(
    process.execPath,
    [
      join(dir, "acceptance", "run.mjs"),
      "--suite",
      suite,
      "--run-id",
      runId,
      "--output",
      reportPath,
    ],
    {
      encoding: "utf8",
      timeout: 25 * 60 * 1000,
      env,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.status === null)
    throw new Error(
      `${suite} 子进程超时或被终止（${result.signal ?? result.error?.message ?? "?"}）`,
    );
  let report = null;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {}
  return { exit: result.status, output: (result.stdout ?? "") + (result.stderr ?? ""), report };
}

function p95Of(report, caseIdPattern) {
  const out = {};
  for (const c of report?.cases ?? []) {
    if (!caseIdPattern.test(c.id)) continue;
    const value =
      c.evidence?.p95 ?? Number(String(c.message ?? "").match(/p95 (\d+)ms/)?.[1] ?? NaN);
    if (Number.isFinite(value)) out[c.id] = value;
  }
  return out;
}

export async function run({ run, rootDir }) {
  const cases = [];
  const workspace = resolve(rootDir, `${run.suite}-workspace`);
  rmSync(workspace, { recursive: true, force: true });
  mkdirSync(workspace, { recursive: true });
  const matrix = [];
  const baselines = new Map();

  const baselineFor = (suite) => {
    if (!baselines.has(suite)) {
      const dir = join(workspace, `baseline-${suite}`);
      copyProductTo(dir);
      const before = runSuite(dir, suite, `before-${suite}`);
      baselines.set(suite, before);
      rmSync(join(dir, "node_modules"), { recursive: true, force: true });
    }
    return baselines.get(suite);
  };

  try {
    for (const injection of INJECTIONS) {
      cases.push(
        await caseWrap(run, `inject-${injection.id}`, async () => {
          const before = baselineFor(injection.suite);
          if (before.exit !== 0) {
            const red = (before.report?.cases ?? [])
              .filter((c) => c.status !== "PASS")
              .map((c) => `${c.id}: ${c.message}`)
              .join(" | ");
            throw new Error(
              `注入前 ${injection.suite} 已红（非注入原因的失败）：${red.slice(0, 400) || before.output.slice(-400)}`,
            );
          }
          const dir = join(workspace, injection.id);
          copyProductTo(dir);
          applyPatch(dir, injection.patch);
          if (!readFileSync(join(dir, injection.patch.file), "utf8").includes(injection.patch.to))
            throw new Error(`注入后文件未包含补丁文本：${injection.patch.file}`);
          const after = runSuite(dir, injection.suite, `after-${injection.id}`);
          rmSync(join(dir, "node_modules"), { recursive: true, force: true });
          if (after.exit === 0) throw new Error(`注入后 ${injection.suite} 仍绿——尺子测不到该退化`);
          const failed = (after.report?.cases ?? []).filter((c) => c.status !== "PASS");
          if (!failed.length)
            throw new Error(
              `注入后退出码 ${after.exit} 但报告里没有红的断言（suite 级崩溃而非断言红）：${after.output.slice(-300)}`,
            );
          const hit = failed.find((c) => injection.expectRedCase.test(c.id));
          if (!hit) throw new Error(`注入后红的不是预期断言：${failed.map((c) => c.id).join(",")}`);
          const row = {
            injected: injection.what,
            suite: injection.suite,
            exitBefore: before.exit,
            exitAfter: after.exit,
            redAssertion: hit.id,
            redAt: hit.where ?? null,
            redMessage: String(hit.message ?? "").slice(0, 300),
            alsoRed: failed.filter((c) => c !== hit).map((c) => c.id),
          };
          if (injection.suite === "latency" && injection.id === "latency-slow-api") {
            const pattern = /-p95-100$/;
            const b = p95Of(before.report, pattern);
            const a = p95Of(after.report, pattern);
            row.p95BeforeAfterMs = Object.fromEntries(
              Object.keys(b).map((k) => [
                k,
                {
                  before: b[k],
                  after: a[k] ?? null,
                  factor: a[k] ? Math.round((a[k] / b[k]) * 10) / 10 : null,
                },
              ]),
            );
          }
          if (!row.redAt)
            throw new Error(
              `红的断言没有定位到 suite 源码行：${JSON.stringify(hit).slice(0, 200)}`,
            );
          matrix.push(row);
          return row;
        }),
      );
    }
  } finally {
    run.addJson("injection-matrix.json", matrix, "injection-matrix");
    try {
      rmSync(workspace, { recursive: true, force: true });
    } catch {}
  }
  return {
    cases,
    extra: {
      injectionMatrix: matrix,
      baselines: Object.fromEntries([...baselines].map(([k, v]) => [k, v.exit])),
    },
  };
}
