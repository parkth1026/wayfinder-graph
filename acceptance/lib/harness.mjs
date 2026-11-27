// suite 公共基建：mock 源 + 产品后端 + 浏览器的启动/清理，与通用断言流。
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { startMockGitLab } from "./mockSource.mjs";
import { startBackend } from "./product.mjs";
import { launchBrowser } from "./browser.mjs";

export async function setupSuite(
  run,
  {
    auditBatchSize = 50,
    fullEvery = 1000,
    token = "token-reviewer-fixed",
    adapter = "static-token",
    expectedIdentity,
    intervalScale,
  } = {},
) {
  const dir = join(run.rootDir, `${run.suite}-env`);
  if (relative(resolve(run.rootDir), resolve(dir)).startsWith(".."))
    throw new Error("environment outside run root");
  // 每次运行从空环境开始：同一输出目录上一次留下的快照/缓存会让「首次同步」「冷态」这类用例测不到。
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const mock = await startMockGitLab(run.fixtures.datasets);
  const backend = await startBackend({
    sourceBaseUrl: mock.baseUrl,
    token,
    dataDir: join(dir, "backend-a"),
    auditBatchSize,
    fullEvery,
    adapter,
    expectedIdentity,
    intervalScale,
    backendId: `${run.suite}-backend`,
  });
  let browser;
  try {
    browser = await launchBrowser();
  } catch (error) {
    await backend.stop();
    await mock.stop();
    throw error;
  }
  let contextNumber = 0;
  const originalNewContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await originalNewContext(options);
    const name = `browser-${++contextNumber}.zip`;
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    const close = context.close.bind(context);
    let closed = false;
    context.close = async () => {
      if (closed) return;
      closed = true;
      const path = join(run.rootDir, name);
      await context.tracing.stop({ path });
      run.registerExisting(path);
      await close();
    };
    return context;
  };
  const cleanup = async () => {
    run.addJson("browser-version.json", { version: browser.version() });
    run.addJson("requests.json", await requestCounts(mock));
    try {
      for (const context of browser.contexts()) await context.close();
      await browser.close();
    } catch {}
    try {
      await backend.stop();
    } catch {}
    try {
      await mock.stop();
    } catch {}
    run.addJson("cleanup.json", {
      pid: backend.pid,
      port: backend.port,
      exitCode: backend.child.exitCode,
      stoppedAt: new Date().toISOString(),
    });
  };
  return { mock, backend, browser, dir, cleanup };
}

export async function addAndSync(backend, mock, projectPath, reason = "manual") {
  const add = await backend.api("/api/projects", {
    method: "POST",
    body: JSON.stringify({ address: `${mock.baseUrl}/${projectPath}` }),
  });
  if (add.status !== 200)
    throw new Error(`add project ${projectPath} failed: ${JSON.stringify(add.json)}`);
  const id = add.json.project.id;
  const sync = await backend.api(`/api/projects/${id}/sync`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
  if (sync.status !== 200)
    throw new Error(`sync ${projectPath} failed: ${JSON.stringify(sync.json)}`);
  return { id, sync };
}

export async function control(mock, op, body = {}) {
  const response = await fetch(`${mock.baseUrl}/__control/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

export async function requestCounts(mock) {
  const response = await fetch(`${mock.baseUrl}/__control/requests`);
  return response.json();
}

export async function resetCounts(mock) {
  await fetch(`${mock.baseUrl}/__control/requests/reset`, { method: "POST" });
}

export async function openApp(
  browser,
  backend,
  { path = "/", viewport, clock = false, visibilityShim = false } = {},
) {
  const { launchBrowser: _unused, ...browserLib } = await import("./browser.mjs");
  const { newWindow } = browserLib;
  return newWindow(browser, `${backend.baseUrl}${path}`, { viewport, clock, visibilityShim });
}

/** 断言失败的抛出位置：栈里第一个 suites/*.mjs 帧（ruler 注入矩阵「哪条断言在哪一行红」用）。 */
export function throwSite(error) {
  // 栈顶可能是套件里的小工具函数（如 waitDom），连同调用它的那一行一起给出：「工具行 <- 断言行」。
  const frames = [];
  for (const line of String(error?.stack ?? "").split("\n")) {
    const m = line.match(/suites[\\/]([^\\/:\s)]+\.mjs):(\d+):\d+/);
    if (m && !line.includes("Module.run")) frames.push(`${m[1]}:${m[2]}`);
    if (frames.length === 2) break;
  }
  return frames.length ? frames.join(" <- ") : null;
}

export async function caseWrap(run, id, fn) {
  const started = Date.now();
  try {
    const evidence = await fn();
    const detail = { id, status: "PASS", durationMs: Date.now() - started };
    if (evidence) detail.evidence = evidence;
    console.log(`  [PASS] ${id} (${detail.durationMs}ms)`);
    return detail;
  } catch (error) {
    const detail = {
      id,
      status: "FAIL",
      durationMs: Date.now() - started,
      message: String(error?.message ?? error),
      where: throwSite(error),
    };
    console.log(`  [FAIL] ${id}: ${detail.message}`);
    run.addJson(`${id}-failure.json`, { error: String(error?.stack ?? error) });
    return detail;
  }
}
