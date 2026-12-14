import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

test("概览只请求选中的连接，每连接一次。换代后丢弃旧选择", async t => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(ws.close);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  const requests = [];
  const external = [];
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === ws.hubBase) return route.continue();
    external.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  t.after(() => assert.deepEqual(external, []));
  page.on("request", req => requests.push(new URL(req.url()).pathname));
  await page.goto(ws.ghEntry + "api/health");
  const current = await page.evaluate(async () => {
    const api = await import("../portfolio.js");
    const access = (await (await fetch("./backend")).json()).accessContext;
    const result = await api.loadPortfolio({ access });
    window.reviewAccess = access;
    return result.projects.map(p => p.projectId);
  });
  assert.deepEqual(current, ["1001", "1002"]);
  assert.ok(!requests.some(path => path.includes("/u2-gl-binding/") || path.startsWith("/api/hub/")));
  requests.length = 0;
  const merged = await page.evaluate(async () => {
    const api = await import("../portfolio.js");
    const [card] = await api.listPortfolioConnections();
    const peer = await api.joinPortfolioConnection(card);
    window.reviewPeer = peer;
    const result = await api.loadPortfolio({
      access: window.reviewAccess, connections: [peer, peer], filters: { q: "#142" },
    });
    return result.projects.map(p => [p.baseUrl, p.projectId, p.matchingIids]);
  });
  assert.deepEqual(merged, [
    ["/c/u2-gh-binding/", "1001", [142]], ["/c/u2-gh-binding/", "1002", []],
    ["/c/u2-gl-binding/", "2390", hasPrivateGitLab ? [142] : []],
  ]);
  assert.equal(requests.filter(path => path.endsWith("/portfolio")).length, 2);
  assert.ok(!requests.some(path => path.includes("/projects/")));
  const targetIid = hasPrivateGitLab ? 115 : 1;
  const item = await page.evaluate(async iid => {
    const api = await import("../portfolio.js");
    const project = { accessContext: window.reviewPeer, projectId: "2390" };
    const reader = await api.fetchPortfolioIssue(project, iid);
    return [reader.accessContext.bindingId, reader.data.projectId, reader.data.issue.iid];
  }, targetIid);
  assert.deepEqual(item, ["u2-gl-binding", "2390", targetIid]);
  const home = ws.ghEntry + "api/v2/portfolio*";
  await page.route(home, route => route.fulfill({
    status: 403, json: { backendId: "u2-gl-binding", error: { code: "FORBIDDEN", message: "拒绝其他连接" } },
  }));
  await assert.rejects(page.evaluate(async () => {
    const api = await import("../portfolio.js");
    return api.loadPortfolio({ access: window.reviewAccess });
  }), /连接授权已变化/);
  await page.unroute(home);
  ws.glBackend.authGeneration++;
  await assert.rejects(page.evaluate(async iid => {
    const api = await import("../portfolio.js");
    return api.fetchPortfolioIssue({ accessContext: window.reviewPeer, projectId: "2390" }, iid);
  }, targetIid), /授权/);
  const missing = await page.evaluate(async () => {
    const api = await import("../portfolio.js");
    const result = await api.loadPortfolio({ access: window.reviewAccess, connections: [window.reviewPeer] });
    return { projects: result.projects.map(p => p.projectId), unavailable: result.unavailable };
  });
  assert.deepEqual(missing, { projects: ["1001", "1002"], unavailable: ["u2-gl-binding"] });
});
