// AC-002：Hub 发现、四态裁决、POST 唤醒、301 保参与分段计时（行为 8、9、11、15、17 的入口层）。
// 全部经正式 CLI 入口：CLI 冷启 Hub，Hub 启动 server/index.ts；目标可见由隔离 Playwright 浏览器自动消费 CLI 输出实测。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import {
  GH_IID,
  GL_IID,
  STANDARD_SPEC,
  cleanEnv,
  issueTitle,
  readJson,
  removeDir,
  runCli,
  saveEvidence,
  startWorld,
  stopDataRoot,
  tmpDir,
} from "./lib/desktop-open.mjs";
import { pidAlive } from "../server/lib/runtime.ts";

const SPEC = {
  ...STANDARD_SPEC,
  connections: [
    ...STANDARD_SPEC.connections,
    { key: "gl-bob", platform: "gitlab", login: "bob-ops", id: 6102, recorded: [] },
  ],
};
const WARM_LIMIT_MS = 1500;
const COLD_LIMIT_MS = 8000;

let world;
let browser;
const evidence = { timings: [], resolutions: [], upstream: [], checks: [] };

before(async () => {
  world = await startWorld(SPEC);
  browser = await launchBrowser();
});
after(async () => {
  saveEvidence("hub-resolver.json", evidence);
  await browser?.close();
  await world?.close();
});

const readyMark = (run) => run.marks.find((m) => m.line.startsWith("Wayfinder: 连接就绪"));
const hubUrl = (path) => `http://127.0.0.1:${world.hubPort()}${path}`;
const hubGet = (path, init = {}) => fetch(hubUrl(path), { redirect: "manual", ...init });
const cards = async () => (await (await hubGet("/api/hub/connections")).json()).connections;
const card = async (key) => (await cards()).find((c) => c.connectionId === world.ids[key]);

/** 隔离浏览器自动消费 CLI 输出的地址，等待阅读器显示目标事项正文标题。返回相对 t0 的毫秒。 */
async function visibleAt(t0, url, title) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    const inflight = new Set();
    let drained = null;
    const settle = (request) => {
      inflight.delete(request);
      if (!inflight.size && drained) drained();
    };
    page.on("request", (request) => {
      if (request.resourceType() !== "eventsource" && request.url().includes("/api/")) inflight.add(request);
    });
    page.on("requestfinished", settle);
    page.on("requestfailed", settle);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      (expected) => {
        const reader = document.querySelector("#reader");
        return reader?.hasAttribute("open") && document.querySelector("#readerTitle")?.textContent?.includes(expected);
      },
      title,
      { timeout: 20_000 },
    );
    const ms = performance.now() - t0;
    const text = await page.locator("#readerTitle").textContent();
    // 阅读器按需读取关系；等页面 API 请求全部结束，避免其上游调用计入下一段匹配窗口。
    if (inflight.size) await new Promise((r) => (drained = r));
    return { ms, url: page.url(), title: text };
  } finally {
    await context.close();
  }
}

describe("已收录直达：冷启、热态与分段计时", () => {
  const target = () => world.issueUrl("github", "octo-org/hello-world", GH_IID);
  const title = issueTitle("github", "octo-org/hello-world", GH_IID);

  test("冷启 Hub 加唤醒连接：ready 且身份已核实 <8000ms，目标在浏览器可见", async () => {
    assert.equal(world.hubPort(), null, "前置：数据根无 Hub 运行记录");
    const t0 = performance.now();
    const run = await world.open([target(), "--target", "print", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    const out = run.json;
    assert.equal(out.ok, true);
    assert.equal(out.resolution, "direct");
    assert.equal(out.hub.coldStarted, true);
    assert.deepEqual(out.target, {
      kind: "issue", platform: "github", host: "github.com", projectPath: "octo-org/hello-world", projectId: 3001, iid: GH_IID,
    });
    assert.deepEqual(out.connection, { connectionId: world.ids["gh-alice"], startedNow: true });
    assert.equal(out.destinationUrl, `http://127.0.0.1:${out.hub.port}/c/${world.ids["gh-alice"]}/?project=3001&view=graph&issue=${GH_IID}`);
    assert.deepEqual(out.delivery, { surface: "print", action: "printed", browserPageId: null });
    const ready = readyMark(run);
    assert.ok(ready, "stderr 须报告连接就绪");
    assert.ok(ready.ms < COLD_LIMIT_MS, `冷启加唤醒 ${ready.ms}ms`);
    const status = await (await hubGet(`/api/hub/connections/${world.ids["gh-alice"]}/status`)).json();
    assert.equal(status.status, "ready");
    const backend = await (await hubGet(`/c/${world.ids["gh-alice"]}/api/backend`)).json();
    assert.equal(backend.identityId, "5101", "运行身份须为 alice-gh");
    assert.equal(backend.platform, "github");
    const visible = await visibleAt(t0, out.destinationUrl, title);
    assert.equal(visible.url, out.destinationUrl);
    evidence.timings.push({ case: "cold", readyMs: ready.ms, cliExitMs: run.ms, visibleMs: visible.ms, title: visible.title });
  });

  test("热态：ready <1500ms，目标可见", async () => {
    const t0 = performance.now();
    const run = await world.open([target(), "--target", "print", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.resolution, "direct");
    assert.equal(run.json.hub.coldStarted, false);
    assert.deepEqual(run.json.connection, { connectionId: world.ids["gh-alice"], startedNow: false });
    const ready = readyMark(run);
    assert.ok(ready.ms < WARM_LIMIT_MS, `热态 ${ready.ms}ms`);
    const visible = await visibleAt(t0, run.json.destinationUrl, title);
    evidence.timings.push({ case: "warm", readyMs: ready.ms, cliExitMs: run.ms, visibleMs: visible.ms, title: visible.title });
  });

  test("纯 URL：--target print 非 JSON 时 stdout 只有一行地址", async () => {
    const run = await world.open([target(), "--target", "print"]);
    assert.equal(run.code, 0, run.stderr);
    const lines = run.stdout.split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1);
    assert.equal(lines[0], `http://127.0.0.1:${world.hubPort()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph&issue=${GH_IID}`);
    assert.match(run.stderr, /Wayfinder: CLI 完成 \(\+\d+\.\d+s\)/);
    const repoHome = await world.open([world.projectUrl("github", "octo-org/hello-world"), "--target", "print"]);
    assert.equal(repoHome.stdout.trim(), `http://127.0.0.1:${world.hubPort()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph`, "仓库主页不带 issue");
  });

  // 页面浏览会触发后端后台同步；后续零上游计数改用从未被浏览的新世界，避免把页面流量算进匹配窗口。
  after(async () => {
    await world.close();
    world = await startWorld(SPEC);
  });
});

describe("四态裁决与零上游匹配", () => {
  test("已收录直达：唤醒后再次打开，解析与匹配零上游", async () => {
    const target = world.issueUrl("github", "octo-org/hello-world", GH_IID);
    const first = await world.open([target, "--target", "print", "--json"]);
    assert.equal(first.json.resolution, "direct");
    assert.equal(first.json.connection.startedNow, true);
    const wakeCalls = world.calls("github").map((c) => c.path);
    assert.ok(wakeCalls.every((p) => p === "/user"), `唤醒只做身份核验：${wakeCalls}`);
    const before = world.upstreamCalls();
    const run = await world.open([target, "--target", "print", "--json"]);
    assert.equal(run.json.resolution, "direct");
    assert.equal(run.json.connection.startedNow, false);
    evidence.upstream.push({ case: "warm-direct", wakeCalls, delta: world.upstreamCalls() - before });
    assert.equal(world.upstreamCalls() - before, 0);
  });

  test("单连接未收录：confirm-add-project 保留路径与编号，不写本地清单", async () => {
    const before = world.upstreamCalls();
    const run = await world.open([world.issueUrl("github", "octo-org/side-repo", 7), "--target", "print", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.resolution, "confirm-add-project");
    assert.equal(run.json.target.projectId, null);
    assert.equal(run.json.destinationUrl, hubUrl(`/c/${world.ids["gh-alice"]}/?project=octo-org%2Fside-repo&view=graph&issue=7`));
    assert.deepEqual(world.localProjects("gh-alice").map((p) => p.path), ["octo-org/hello-world"]);
    evidence.resolutions.push(run.json);
    evidence.upstream.push({ case: "confirm", delta: world.upstreamCalls() - before });
    assert.equal(world.upstreamCalls() - before, 0, "连接已运行时确认路径零上游");
  });

  test("同实例双账号，候选清单不完整：pick-connection，不唤醒任何连接，零上游", async () => {
    const before = world.upstreamCalls();
    const run = await world.open([world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.resolution, "pick-connection");
    assert.equal(run.json.connection, null);
    const host = world.hostOf("gitlab");
    assert.equal(run.json.destinationUrl, hubUrl(`/?openHost=${encodeURIComponent(host)}&openProject=team%2Fsub%2Fapp&openIssue=${GL_IID}&openView=graph`));
    assert.equal((await card("gl-alice")).running, false);
    assert.equal((await card("gl-bob")).running, false);
    evidence.resolutions.push(run.json);
    evidence.upstream.push({ case: "pick", delta: world.upstreamCalls() - before });
    assert.equal(world.upstreamCalls() - before, 0);
  });

  test("无对应实例连接：add-connection 保留目标，零上游", async () => {
    const before = world.upstreamCalls();
    const run = await world.open(["https://gitlab.corp.local/a/b/-/issues/3", "--target", "print", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.resolution, "add-connection");
    assert.equal(run.json.connection, null);
    assert.equal(run.json.destinationUrl, hubUrl("/?openHost=gitlab.corp.local&openProject=a%2Fb&openIssue=3&openView=graph&add=1"));
    evidence.resolutions.push(run.json);
    assert.equal(world.upstreamCalls() - before, 0);
  });
});

describe("Hub 管理面：卡片字段、GET 无副作用、POST 唤醒、301 保参", () => {
  test("连接卡片相对既有字段只新增 localProjects", async () => {
    // HubConnectionCard at 31e7b0d, before desktop open.
    const baseline = [
      "credentialAccount", "connectionId", "platform", "host", "identityId", "identityUsername",
      "running", "lastUsed", "autoEnter", "credentialState", "credentialVerifiedAt",
      "directOnly", "entry", "productVersion", "starting",
    ];
    const list = await cards();
    assert.equal(list.length, 3);
    for (const c of list) {
      for (const key of baseline) {
        if (key !== "credentialAccount" && key !== "starting") assert.ok(Object.hasOwn(c, key), key);
      }
      const added = Object.keys(c).filter((k) => !baseline.includes(k));
      assert.deepEqual(added, ["localProjects"], `${c.connectionId} 新增字段`);
      for (const p of c.localProjects) assert.deepEqual(Object.keys(p).sort(), ["id", "path"]);
    }
    assert.deepEqual((await card("gh-alice")).localProjects, [{ id: 3001, path: "octo-org/hello-world" }]);
    assert.deepEqual((await card("gl-alice")).localProjects, [{ id: 2390, path: "team/sub/app" }]);
    assert.deepEqual((await card("gl-bob")).localProjects, []);
    evidence.checks.push({ baseline, cards: list.map((c) => ({ id: c.connectionId, localProjects: c.localProjects })) });
  });

  test("管理 GET 不启动、不写盘；跨源 POST 被拒；本机 POST 唤醒", async () => {
    const id = world.ids["gl-alice"];
    const runtime = join(world.dataRoot, "identities", "gitlab-gl-alice", "runtime.json");
    const before = world.upstreamCalls();
    for (const path of ["/api/hub/connections", `/api/hub/connections/${id}/status`, `/c/${id}/`, `/c/${id}/?project=2390&view=graph`])
      assert.notEqual((await hubGet(path)).status, 500, path);
    assert.equal((await card("gl-alice")).running, false, "GET 不得唤醒连接");
    assert.equal(readJson(runtime), null, "GET 不得写运行记录");
    const foreign = await hubGet("/api/hub/connections/start", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ connectionId: id }),
    });
    assert.equal(foreign.status, 403, "originOk 拒绝跨源唤醒");
    assert.equal((await card("gl-alice")).running, false);
    assert.equal(world.upstreamCalls() - before, 0);
    const run = await world.open([world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"], {});
    assert.equal(run.json.resolution, "pick-connection", "候选不完整时 CLI 也不替用户唤醒");
    const wake = await hubGet("/api/hub/connections/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectionId: id }),
    });
    assert.equal(wake.status, 200);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(await card("gl-alice")).running) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await card("gl-alice")).running, true, "POST 唤醒后连接运行");
    assert.ok(readJson(runtime)?.pid, "唤醒后写运行记录");
  });

  test("无尾斜杠 301 保留完整查询串", async () => {
    const id = world.ids["gh-alice"];
    const query = `?project=3001&view=graph&issue=${GH_IID}`;
    const response = await hubGet(`/c/${id}${query}`);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), `/c/${id}/${query}`);
    evidence.checks.push({ redirect: response.headers.get("location") });
  });
});

describe("实例发现：失效记录、端口顺延与耗尽", () => {
  test("失效运行记录（死 pid、非本 Hub 的活 pid）不被认领，独立冷启", async () => {
    await world.stopProcesses();
    const file = join(world.dataRoot, "runtime", "hub.json");
    const real = readJson(file);
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    const deadPid = Number(dead.stdout);
    assert.equal(pidAlive(deadPid), false);
    const decoy = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => decoy.once("listening", r));
    try {
      for (const stale of [
        { ...real, pid: deadPid, phase: "ready" },
        { ...real, pid: process.pid, port: decoy.address().port, phase: "ready" },
      ]) {
        writeFileSync(file, JSON.stringify(stale));
        const run = await world.open([world.issueUrl("github", "octo-org/hello-world", GH_IID), "--target", "print", "--json"]);
        assert.equal(run.code, 0, run.stderr);
        assert.equal(run.json.hub.coldStarted, true, "失效记录不得被认领");
        assert.notEqual(world.hubPid(), stale.pid);
        assert.equal(pidAlive(process.pid), true);
        assert.equal(run.json.resolution, "direct");
        evidence.checks.push({ staleRecord: { pid: stale.pid, port: stale.port }, newHub: { pid: world.hubPid(), port: world.hubPort() } });
        await world.stopProcesses();
      }
      assert.equal(decoy.listening, true, "不得关闭非本数据根的监听者");
    } finally {
      decoy.close();
    }
  });

  test("默认端口段：首个空闲端口被外部占用时顺延；钉死端口被占时退出 1 并说明原因", async () => {
    const free = async (port) =>
      new Promise((r) => {
        const s = createServer();
        s.once("error", () => r(false));
        s.listen(port, "127.0.0.1", () => s.close(() => r(true)));
      });
    let first = null;
    for (let p = 17600; p <= 17608 && first == null; p += 1) if (await free(p)) first = p;
    assert.ok(first, "17600–17608 须至少一个空闲端口");
    const blocker = createServer().listen(first, "127.0.0.1");
    await new Promise((r) => blocker.once("listening", r));
    const dataRoot = tmpDir("wf-port-");
    try {
      const run = await runCli(["open", "https://gitlab.corp.local/a/b", "--target", "print", "--json", "--data-root", dataRoot], {
        env: cleanEnv({ GRAPH_HUB_PORT: null }, dataRoot),
      });
      assert.equal(run.code, 0, run.stderr);
      const port = run.json.hub.port;
      assert.ok(port > first && port <= 17609, `顺延到 ${port}（占用 ${first}）`);
      assert.equal(readJson(join(dataRoot, "runtime", "hub.json")).port, port);
      evidence.checks.push({ blocked: first, fellThroughTo: port });
      await stopDataRoot(dataRoot);

      const exhausted = await runCli(["open", "https://gitlab.corp.local/a/b", "--json", "--data-root", dataRoot], {
        env: cleanEnv({ GRAPH_HUB_PORT: String(first) }, dataRoot),
      });
      assert.equal(exhausted.code, 1);
      assert.equal(exhausted.json.error.code, "HUB_START_FAILED");
      assert.equal(exhausted.json.error.retryable, true);
      assert.match(exhausted.json.error.message, new RegExp(String(first)));
      const record = readJson(join(dataRoot, "runtime", "hub.json"));
      assert.ok(!record?.pid || !pidAlive(record.pid) || record.phase !== "ready", "端口耗尽不得留下就绪 Hub");
      assert.equal(blocker.listening, true);
      evidence.checks.push({ exhausted: exhausted.json.error });
    } finally {
      await stopDataRoot(dataRoot);
      blocker.close();
      removeDir(dataRoot);
    }
  });
});
