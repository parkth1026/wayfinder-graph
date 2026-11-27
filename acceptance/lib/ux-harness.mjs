// ux- 套件公共基建：双 mock（GitLab + GitHub）+ 双后端（各一平台/身份）+ 真实浏览器。
// 证据带 kind：browser-trace（Playwright trace）、request-log（mock 请求日志）。
import { mkdirSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { startMockGitLab } from "./mockSource.mjs";
import { startMockGitHub } from "./mock-github.mjs";
import { startBackend } from "./product.mjs";
import { launchBrowser } from "./browser.mjs";

export async function setupUxSuite(
  run,
  fixtures,
  { gitlabToken = "token-reviewer-fixed", githubToken = "token-reviewer-fixed" } = {},
) {
  const dir = join(run.rootDir, `${run.suite}-env`);
  if (relative(resolve(run.rootDir), resolve(dir)).startsWith(".."))
    throw new Error("environment outside run root");
  mkdirSync(dir, { recursive: true });
  const mockGitLab = await startMockGitLab(fixtures.datasets);
  const mockGitHub = await startMockGitHub(fixtures.datasets.github);
  const gitlab = await startBackend({
    sourceBaseUrl: mockGitLab.baseUrl,
    token: gitlabToken,
    dataDir: join(dir, "backend-gitlab"),
    auditBatchSize: 50,
    fullEvery: 1000,
    backendId: `${run.suite}-gitlab`,
  });
  const github = await startBackend({
    platform: "github",
    apiBase: `${mockGitHub.baseUrl}/`,
    baseUrl: `http://${mockGitHub.baseUrl.replace("http://", "")}`,
    token: githubToken,
    dataDir: join(dir, "backend-github"),
    auditBatchSize: 50,
    fullEvery: 1000,
    backendId: `${run.suite}-github`,
  });
  let browser;
  try {
    browser = await launchBrowser();
  } catch (error) {
    await gitlab.stop();
    await github.stop();
    await mockGitLab.stop();
    await mockGitHub.stop();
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
      run.registerExisting(path, "browser-trace");
      await close();
    };
    return context;
  };
  const cleanup = async () => {
    run.addJson("browser-version.json", { version: browser.version() });
    run.addJson("requests-gitlab.json", await requestCounts(mockGitLab), "request-log");
    run.addJson("requests-github.json", await requestCounts(mockGitHub), "request-log");
    try {
      for (const context of browser.contexts()) await context.close();
      await browser.close();
    } catch {}
    for (const backend of [gitlab, github]) {
      try {
        await backend.stop();
      } catch {}
    }
    await mockGitLab.stop().catch(() => {});
    await mockGitHub.stop().catch(() => {});
  };
  return { mockGitLab, mockGitHub, gitlab, github, browser, dir, cleanup };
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

export async function openApp(browser, backend, { path = "/", viewport } = {}) {
  const { newWindow } = await import("./browser.mjs");
  return newWindow(browser, `${backend.baseUrl}${path}`, { viewport });
}
