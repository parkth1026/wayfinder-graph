// AC-007 故障恢复。注入端口耗尽、启动失败、认证过期、权限拒绝、加入后同步失败和事项不存在。
// 逐例检查可见提示、退出码或页面恢复、目标保留与重试请求次数：未授权不写入，重试同步不重加，缺失事项保留正确星图。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import {
  GH_IID,
  GL_IID,
  MISSING_IID,
  issueTitle,
  readJson,
  saveEvidence,
  startWorld,
} from "./lib/desktop-open.mjs";
import { pidAlive } from "../server/lib/runtime.ts";

const TIMEOUT = 30_000;
const DEFAULT_PORTS = Array.from({ length: 10 }, (_, i) => 17600 + i);
const evidence = { cases: [] };

const SPEC = {
  projects: {
    github: [
      { id: 3001, path: "octo-org/hello-world" },
      { id: 3003, path: "octo-org/locked", members: [9999] },
      { id: 3004, path: "octo-org/flaky" },
    ],
    gitlab: [{ id: 2390, path: "team/sub/app" }],
  },
  connections: [
    { key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] },
    { key: "gl-alice", platform: "gitlab", login: "alice", id: 6101, recorded: ["team/sub/app"] },
  ],
};

let browser;
let world;

before(async () => {
  browser = await launchBrowser();
  world = await startWorld(SPEC);
});
after(async () => {
  saveEvidence("recovery.json", evidence);
  await world?.close();
  await browser?.close();
});

const paths = (list) => list.map((p) => p.path).sort();
const projectPosts = (requests) => requests.filter((r) => r.method === "POST" && /\/api\/projects$/.test(r.path));
const ghTarget = (path, iid) => [world.issueUrl("github", path, iid), "--target", "print", "--json"];

/** Hub 日志中某连接的后端拉起次数（每次拉起一行 spawn backend）。 */
function spawnCount(connectionId) {
  const logs = join(world.dataRoot, "logs");
  let n = 0;
  for (const f of readdirSync(logs).filter((f) => f.startsWith("hub-")))
    n += readFileSync(join(logs, f), "utf8").split(/\r?\n/).filter((l) => l.includes(`spawn backend connection=${connectionId} `)).length;
  return n;
}

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const requests = [];
  context.on("request", (r) => requests.push({ method: r.method(), path: new URL(r.url()).pathname }));
  return { context, page: await context.newPage(), requests };
}

async function confirmJoin(page) {
  await page.waitForFunction(() => document.querySelector("#joinDialog")?.open === true, null, { timeout: TIMEOUT });
  await page.locator("#joinConfirm").click();
}

async function problem(page, title) {
  await page.waitForFunction(
    (t) => document.querySelector(".join-problem h2")?.textContent === t,
    title,
    { timeout: TIMEOUT },
  );
  return page.evaluate(() => {
    const box = document.querySelector(".join-problem");
    return {
      role: box?.getAttribute("role"),
      note: box?.querySelector("p")?.textContent ?? "",
      buttons: [...(box?.querySelectorAll(".row button") ?? [])].map((b) => b.textContent),
      focus: document.activeElement?.textContent ?? null,
      readerOpen: document.querySelector("#reader")?.hasAttribute("open") ?? false,
    };
  });
}

async function readerShows(page, title) {
  await page.waitForFunction(
    (t) => document.querySelector("#reader")?.hasAttribute("open") && document.querySelector("#readerTitle")?.textContent?.includes(t),
    title,
    { timeout: TIMEOUT },
  );
}

async function routeOriginal(page, url) {
  await page.route(url.split("#")[0], (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><title>原页</title><h1 id="orig">原页</h1>` }),
  );
}

describe("CLI 层：端口耗尽、启动失败、认证过期", () => {
  test("端口耗尽：17600–17609 全被外部进程占用，退出码 1 并提示可重试；释放后重试同一命令成功", async () => {
    const holders = [];
    for (const port of DEFAULT_PORTS) {
      const srv = createServer((_, res) => res.writeHead(404).end());
      const bound = await new Promise((r) => {
        srv.once("error", () => r(false));
        srv.listen(port, "127.0.0.1", () => r(true));
      });
      if (bound) holders.push(srv);
    }
    const env = { GRAPH_HUB_PORT: null };
    const callsBefore = world.upstreamCalls();
    const args = ghTarget("octo-org/hello-world", GH_IID);
    let failed;
    try {
      failed = await world.open(args, { env });
    } finally {
      await Promise.all(holders.map((s) => new Promise((r) => {
        s.close(() => r());
        s.closeAllConnections();
      })));
    }
    assert.equal(failed.code, 1, failed.stderr);
    assert.deepEqual(failed.json, {
      ok: false,
      error: {
        code: "HUB_START_FAILED",
        message: "本机端口 17600–17609 均被外部进程占用，Hub 无法绑定端口。",
        retryable: true,
        candidates: null,
      },
    });
    assert.match(failed.stderr, /正在启动本机 Hub…/);
    assert.equal(world.upstreamCalls(), callsBefore, "Hub 未启动前不得访问上游");
    const record = readJson(join(world.dataRoot, "runtime", "hub.json"));
    assert.ok(!record || !pidAlive(record.pid), "失败后不得残留 Hub 进程");

    const retry = await world.open(args, { env });
    assert.equal(retry.code, 0, retry.stderr);
    assert.equal(retry.json.resolution, "direct");
    assert.ok(DEFAULT_PORTS.includes(retry.json.hub.port));
    assert.equal(retry.json.hub.coldStarted, true);
    assert.deepEqual([retry.json.target.projectPath, retry.json.target.iid], ["octo-org/hello-world", GH_IID], "目标保留");
    assert.equal(spawnCount(world.ids["gh-alice"]), 1, "重试只拉起一次后端");
    evidence.cases.push({ case: "ports-exhausted", held: holders.length, retry: retry.json.destinationUrl });
    await world.stopProcesses();
  });

  test("启动失败：原后端进程未退出，退出码 1 并提示可重试，零拉起；进程退出后重试同一命令只拉起一次", async () => {
    const connectionId = world.ids["gh-alice"];
    const dummy = spawn(process.execPath, ["-e", "setInterval(()=>{},1e5)"], { stdio: "ignore", windowsHide: true });
    const dummyExited = new Promise((r) => dummy.once("exit", r));
    try {
    const deadPort = await new Promise((r) => {
      const s = createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => r(port));
      });
    });
    const registryFile = join(world.dataRoot, "backends.json");
    const args = ghTarget("octo-org/hello-world", GH_IID);
    const warm = await world.open(args);
    assert.equal(warm.code, 0, warm.stderr);
    const real = readJson(registryFile).backends.find((b) => b.backendId === connectionId);
    assert.ok(real, "首次打开后应登记后端");
    await world.stopProcesses();
    const registry = readJson(registryFile) ?? { backends: [] };
    registry.backends = [
      ...(registry.backends ?? []).filter((b) => b.backendId !== connectionId),
      { ...real, pid: dummy.pid, port: deadPort },
    ];
    writeFileSync(registryFile, JSON.stringify(registry, null, 2));
    const spawnsBefore = spawnCount(connectionId);
    const failed = await world.open(args);
    assert.equal(failed.code, 1, failed.stderr);
    assert.equal(failed.json.error.code, "CONNECTION_START_FAILED", failed.stderr + failed.stdout);
    assert.equal(failed.json.error.retryable, true);
    assert.ok(failed.json.error.message.length > 0);
    assert.match(failed.json.error.message, /请稍后重试/);
    assert.doesNotMatch(failed.stderr, /唤醒连接.*就绪/, "失败时不得提示就绪");
    assert.equal(spawnCount(connectionId), spawnsBefore, "原进程未退出时不得拉起第二个后端");
    assert.equal(pidAlive(dummy.pid), true, "不得结束无法确认身份的进程");
    dummy.kill();
    await dummyExited;
    const retry = await world.open(args);
    assert.equal(retry.code, 0, retry.stderr + retry.stdout);
    assert.equal(retry.json.resolution, "direct");
    assert.equal(retry.json.connection.connectionId, connectionId);
    assert.deepEqual([retry.json.target.projectPath, retry.json.target.iid], ["octo-org/hello-world", GH_IID], "目标保留");
    assert.equal(spawnCount(connectionId), spawnsBefore + 1, "重试只拉起一次");
    evidence.cases.push({ case: "start-failed", message: failed.json.error.message });
    } finally {
      if (dummy.exitCode == null) dummy.kill();
    }
  });

  test("认证过期：唤醒时凭据失效，退出码 1 提示恢复原账号，不换号、不写清单；恢复后重试成功", async () => {
    const key = "gl-alice";
    const token = world.tokens.get(key);
    const before = paths(world.localProjects(key));
    const args = [world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"];
    world.mocks.gitlab.srv.expiredTokens.add(token);
    let failed;
    try {
      failed = await world.open(args);
    } finally {
      world.mocks.gitlab.srv.expiredTokens.delete(token);
    }
    assert.equal(failed.code, 1, failed.stderr);
    assert.deepEqual(failed.json.error, {
      code: "CONNECTION_START_FAILED",
      message: "凭据已失效，请恢复 @alice 的凭据后重试。",
      retryable: true,
      candidates: null,
    });
    assert.deepEqual(paths(world.localProjects(key)), before, "未授权不得写清单");
    assert.equal(world.mocks.gitlab.srv.calls.filter((c) => c.method && c.method !== "GET").length, 0, "未授权不得写上游");

    const retry = await world.open(args);
    assert.equal(retry.code, 0, retry.stderr);
    assert.equal(retry.json.resolution, "direct");
    assert.equal(retry.json.connection.connectionId, world.ids[key], "不得换号");
    assert.deepEqual([retry.json.target.projectPath, retry.json.target.iid, retry.json.target.projectId], ["team/sub/app", GL_IID, 2390]);
    assert.deepEqual(paths(world.localProjects(key)), before);
    evidence.cases.push({ case: "auth-expired", retry: retry.json.destinationUrl });
  });
});

describe("页面层：权限拒绝、加入后同步失败、事项不存在", () => {
  test("权限拒绝：确认后显示无权限，零写入；取得权限后重新确认只加入一次并打开原事项", async () => {
    const path = "octo-org/locked";
    const before = paths(world.localProjects("gh-alice"));
    const cli = await world.open(ghTarget(path, GH_IID));
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "confirm-add-project");
    const locked = world.mocks.github.list.find((p) => p.path === path);
    const { context, page, requests } = await newPage();
    try {
      await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await confirmJoin(page);
      const shown = await problem(page, "没有项目访问权限");
      assert.equal(shown.role, "alert");
      assert.equal(shown.note, "项目未加入。请在原账号取得权限后重试。");
      assert.deepEqual(shown.buttons, ["重新确认", "返回原页"]);
      assert.equal(shown.focus, "重新确认");
      assert.equal(shown.readerOpen, false);
      assert.equal(projectPosts(requests).length, 1);
      assert.deepEqual(paths(world.localProjects("gh-alice")), before, "未授权不得写入");

      locked.members = [9999, 5101];
      await page.locator(".join-problem button", { hasText: "重新确认" }).click();
      await confirmJoin(page);
      await readerShows(page, issueTitle("github", path, GH_IID));
      const url = new URL(page.url());
      assert.equal(url.searchParams.get("project"), "3003");
      assert.equal(url.searchParams.get("issue"), String(GH_IID));
      assert.equal(projectPosts(requests).length, 2, "重新确认只加入一次");
      assert.deepEqual(paths(world.localProjects("gh-alice")), [...before, path].sort());
      evidence.cases.push({ case: "permission-denied", final: page.url() });
    } finally {
      await context.close();
    }
  });

  test("加入后同步失败：项目已加入，提示重试同步；重试只同步不重加，打开原事项", async () => {
    const path = "octo-org/flaky";
    const before = paths(world.localProjects("gh-alice"));
    const cli = await world.open(ghTarget(path, GH_IID));
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "confirm-add-project");
    world.mocks.github.srv.failIssueList.add(3004);
    const { context, page, requests } = await newPage();
    try {
      await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await confirmJoin(page);
      const shown = await problem(page, "首次同步失败");
      assert.equal(shown.note, "项目已加入。重试只同步数据。");
      assert.deepEqual(shown.buttons, ["重试同步", "返回原页"]);
      assert.equal(shown.focus, "重试同步");
      assert.equal(shown.readerOpen, false);
      assert.equal(projectPosts(requests).length, 1);
      assert.deepEqual(paths(world.localProjects("gh-alice")), [...before, path].sort(), "项目已加入");
      assert.equal(new URL(page.url()).searchParams.get("project"), "3004");

      world.mocks.github.srv.failIssueList.delete(3004);
      await page.locator(".join-problem button", { hasText: "重试同步" }).click();
      await readerShows(page, issueTitle("github", path, GH_IID));
      assert.equal(projectPosts(requests).length, 1, "重试同步不得重新加入");
      assert.equal(new URL(page.url()).searchParams.get("issue"), String(GH_IID));
      assert.deepEqual(paths(world.localProjects("gh-alice")), [...before, path].sort());
      evidence.cases.push({ case: "sync-failed", final: page.url() });
    } finally {
      world.mocks.github.srv.failIssueList.delete(3004);
      await context.close();
    }
  });

  for (const action of ["留在星图", "返回原页"]) {
    test(`事项不存在（${action}）：提示缺失，保留正确项目星图，阅读器关闭，不打开其他事项`, async () => {
      const original = world.issueUrl("github", "octo-org/hello-world", MISSING_IID);
      const cli = await world.open(ghTarget("octo-org/hello-world", MISSING_IID));
      assert.equal(cli.code, 0, cli.stderr);
      assert.equal(cli.json.resolution, "direct");
      assert.equal(new URL(cli.json.destinationUrl).searchParams.get("issue"), String(MISSING_IID));
      const { context, page, requests } = await newPage();
      try {
        await routeOriginal(page, original);
        await page.goto(original, { waitUntil: "domcontentloaded" });
        await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".missing-issue", { timeout: TIMEOUT });
        const shown = await page.evaluate(() => ({
          title: document.querySelector(".missing-issue h2")?.textContent,
          note: document.querySelector(".missing-issue p")?.textContent,
          buttons: [...document.querySelectorAll(".missing-issue button")].map((b) => b.textContent),
          focus: document.activeElement?.textContent ?? null,
          readerOpen: document.querySelector("#reader")?.hasAttribute("open") ?? false,
          repository: document.querySelector("#repository")?.textContent,
          graph: document.querySelector("button[data-view='graph']")?.getAttribute("aria-pressed"),
        }));
        assert.deepEqual(shown, {
          title: `未找到事项 #${MISSING_IID}`,
          note: "已保留项目星图。未打开其他事项。",
          buttons: ["留在星图", "返回原页"],
          focus: "留在星图",
          readerOpen: false,
          repository: "octo-org/hello-world ▾",
          graph: "true",
        });
        const url = new URL(page.url());
        assert.deepEqual([...url.searchParams].sort(), [["project", "3001"], ["view", "graph"]]);
        assert.equal(url.pathname, `/c/${world.ids["gh-alice"]}/`);
        assert.equal(projectPosts(requests).length, 0);
        await page.locator(".missing-issue button", { hasText: action }).click();
        if (action === "留在星图") {
          await page.waitForSelector(".missing-issue", { state: "detached" });
          assert.equal(await page.locator("#reader").evaluate((d) => d.hasAttribute("open")), false);
          assert.equal(new URL(page.url()).searchParams.get("project"), "3001");
        } else {
          await page.waitForURL(original, { timeout: TIMEOUT });
          assert.equal(await page.locator("#orig").textContent(), "原页");
        }
        evidence.cases.push({ case: `missing-issue-${action}`, final: page.url() });
      } finally {
        await context.close();
      }
    });
  }
});
