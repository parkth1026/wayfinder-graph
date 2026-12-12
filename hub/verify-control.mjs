import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { platformApi } from "../fixtures/index.mjs";
import { pidAlive } from "../server/lib/runtime.ts";

const pkg = resolve(process.env.GRAPH_PACKAGE_DIR ?? ".");
const runtime = process.env.GRAPH_PACKAGE_DIR ? join(pkg, "runtime", "node.exe") : process.execPath;
const fixtures = platformApi.generateDatasets();
const [owner, other] = fixtures.users;
const local = port => "http://127.0.0.1:" + port;

async function until(fn, limit = 8000) {
  const end = Date.now() + limit;
  do {
    const value = await fn();
    if (value) return value;
    await wait(50);
  } while (Date.now() < end);
  assert.fail("等待正式入口响应超时");
}

async function workspace(t, { github = false, writes = false, background = false, cliReads = false, slots = false } = {}) {
  mkdirSync("data/tmp", { recursive: true });
  const root = mkdtempSync(resolve("data/tmp/hub51-"));
  const platform = { count: 0, status: 200, headers: {}, posts: 0, writes: [], cli: [] };
  const dataset = github ? fixtures.github : fixtures;
  const project = github ? dataset.repos[0] : dataset.projects[0];
  const issue = dataset.issues[project.id][0];
  const prefix = github ? "/repositories/" : "/projects/";
  const source = createServer(async (req, res) => {
    const token = req.headers["private-token"] ?? req.headers.authorization?.slice(7);
    const user = dataset.users.find(u => u.token === token);
    if (!user) return res.writeHead(401).end();
    platform.count++;
    const { id, username, name, login } = user;
    const path = req.url.replace(/^\/api\/v4/, "");
    if (req.headers["x-simulator"]) platform.cli.push(req.method + " " + path);
    if (writes && path.includes(github ? "/comments" : "/notes")) {
      const iid = issue.number ?? issue.iid;
      const post = prefix + project.id + "/issues/" + iid + (github ? "/comments" : "/notes");
      const read = (github ? prefix + project.id + "/issues/comments" : post) + "/301";
      if (path === post && req.method === "POST") {
        platform.posts++;
        let body = "";
        for await (const chunk of req) body += chunk;
        platform.comment = { id: 301, body: JSON.parse(body).body, created_at: issue.created_at,
          ...(github ? { user: { id, login }, issue_url: baseUrl + prefix + project.id + "/issues/" + iid }
            : { author: { id, username }, project_id: project.id, noteable_iid: iid }) };
        return res.writeHead(201).end(JSON.stringify(platform.comment));
      }
      if (path === read && req.method === "GET")
        return res.writeHead(200).end(JSON.stringify(platform.inconsistent
          ? { ...platform.comment, id: 302 } : platform.comment));
    }
    if (cliReads && path.startsWith(prefix + project.id + "/issues?")) {
      const url = new URL(path, baseUrl);
      if (url.searchParams.get("per_page") === "1") return res.writeHead(200, { "X-Total": "2" }).end("[]");
      if (url.searchParams.has(github ? "since" : "updated_after")) {
        if (req.headers["if-none-match"] === '"delta"') return res.writeHead(304).end();
        return res.writeHead(200, { etag: '"delta"' }).end("[]");
      }
      const second = url.searchParams.get("page") === "2";
      url.searchParams.set("page", "2");
      const next = github ? { Link: "<" + url.href + '>; rel="next"' } : { "X-Next-Page": "2" };
      const raw = dataset.issues[project.id][Number(second)];
      return res.writeHead(200, second ? {} : next).end(JSON.stringify([raw]));
    }
    if (background && path.startsWith(prefix + project.id + "/issues?")) {
      platform.polls = (platform.polls ?? 0) + 1;
      if (platform.unavailable) return res.writeHead(502).end();
      const items = dataset.issues[project.id].slice(0, 2).map(raw => ({
        ...raw, assignees: raw.assignees.map(username => ({ username })),
        updated_at: platform.updated ?? raw.updated_at,
      }));
      return res.writeHead(200, { "X-Total": String(items.length) }).end(JSON.stringify(items));
    }
    if (background && path.split("?")[0].endsWith("/links")) return res.writeHead(200).end("[]");
    if (path === prefix + project.id + "/issues" && req.method === "POST") {
      platform.posts++;
      let body = "";
      for await (const chunk of req) body += chunk;
      const item = { ...JSON.parse(body), id: 90000 + platform.posts, created_at: issue.created_at,
        ...(github ? { number: issue.number, user: { id, login } }
          : { iid: issue.iid, author: { id, username }, project_id: project.id }) };
      platform.writes.push(item);
      return res.writeHead(platform.reject ? 429 : 201, platform.headers).end(JSON.stringify(item));
    }
    if (path === prefix + project.id + "/issues/" + (issue.number ?? issue.iid))
      return res.writeHead(200).end(JSON.stringify(platform.writes.at(-1)));
    if (path !== "/user") return res.writeHead(404).end();
    if (platform.stall) {
      res.once("close", () => { platform.disconnected = true; });
      return;
    }
    if (platform.delay) {
      if (id === owner.id) {
        platform.busy = (platform.busy ?? 0) + 1;
        platform.peak = Math.max(platform.peak ?? 0, platform.busy);
      } else if (platform.busy) platform.overlap = true;
      await wait(platform.delay);
      if (id === owner.id) platform.busy--;
    }
    res.writeHead(platform.status, platform.onlyPostHeaders ? {} : platform.headers);
    res.end(JSON.stringify({ id, username, name, login }));
  });
  await new Promise(done => source.listen(0, "127.0.0.1", done));
  const baseUrl = local(source.address().port);
  const env = {
    SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, HOME: root, USERPROFILE: root,
    APPDATA: root, LOCALAPPDATA: root, GRAPH_HUB_PORT: "0", Path: root,
  };
  if (writes || cliReads) {
    if (writes) env.WAYFINDER_REMOTE_WRITES = "1";
    if (cliReads) env.WAYFINDER_CLI_READS = "1";
    env.SIMULATOR = baseUrl;
    copyFileSync(runtime, join(root, github ? "gh.exe" : "glab.exe"));
    copyFileSync(join(import.meta.dirname, "simulator.cjs"), join(root, "api"));
  }
  if (slots) {
    const targets = ["first", "second"].map(name => "glab:" + new URL(baseUrl).host + ":token:" + name);
    writeFileSync(join(root, "slots.json"), JSON.stringify(Object.fromEntries(targets.map(name => [name, owner.token]))));
    env.NODE_OPTIONS = '--require "' + join(import.meta.dirname, "simulate-credentials.cjs").replaceAll("\\", "/") + '"';
    copyFileSync(runtime, join(root, "powershell.exe"));
  }
  let hub;
  let url;
  async function get(path, post) {
    const response = await fetch(url + path, {
      method: post ? "POST" : "GET", body: post && JSON.stringify(post), signal: AbortSignal.timeout(8000),
    });
    return response.json();
  }
  async function launch() {
    const launch = spawnSync(runtime, [join(pkg, "launcher/launcher.ts"), "--data-root", root, "--no-open"],
      { env, cwd: root, stdio: "ignore", windowsHide: true, timeout: 10000 });
    assert.equal(launch.status, 0);
    await until(async () => {
      let state;
      try { state = JSON.parse(readFileSync(join(root, "runtime/hub.json"))); } catch { return false; }
      if (state.phase !== "ready") return false;
      hub = state;
      url = local(state.port);
      return (await get("/api/hub/health")).pid === hub.pid;
    });
  }
  const status = id => get("/api/hub/connections/" + id + "/status");
  const api = (id, path, post) => get("/c/" + id + "/api/" + path, post);
  async function start(id, user = dataset.users[0], expected = "ready") {
    const dir = join(root, "identities", id);
    if (mkdirSync(dir, { recursive: true })) {
      writeFileSync(join(dir, "backend.json"), JSON.stringify({
        backendId: id, source: { platform: github ? "github" : "gitlab", baseUrl,
          ...(github ? { apiBase: baseUrl + "/" } : {}) },
        auth: { adapter: "static-token", token: user.token, host: new URL(baseUrl).host,
          account: id, expectedIdentity: { id: user.id, username: user.username ?? user.login } },
        trustProxy: { proxyToken: "rotated-by-hub" },
        ...(background ? { sync: { intervalScale: 0.002 } } : {}),
      }));
      writeFileSync(join(dir, "projects.json"), JSON.stringify([
        { id: project.id, path: project.path ?? project.fullName, name: project.name, membership: true },
      ]));
    }
    const result = await get("/api/hub/connections/start", { connectionId: id });
    assert.ok(["starting", "ready"].includes(result.status), result.error?.code);
    const reached = await until(async () => {
      const current = await status(id);
      return current.status === expected && current;
    });
    if (expected === "ready") {
      const info = await api(id, "backend");
      assert.equal(info.identity.id, user.id);
      assert.equal(info.capabilities.write, writes);
    }
    return reached;
  }
  t.after(async () => {
    try {
      if (hub && pidAlive(hub.pid) && (await get("/api/hub/health")).pid === hub.pid) {
        const shutdown = await get("/api/hub/shutdown", {});
        await until(() => !pidAlive(hub.pid));
        assert.deepEqual(shutdown.refused, []);
        assert.equal(shutdown.ok, true);
      }
    } finally {
      source.closeAllConnections();
      source.close();
      await rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  await launch();
  return { api, platform, status, start, get, root, project, issue, baseUrl, async restart() {
    assert.equal((await get("/api/hub/health")).pid, hub.pid);
    process.kill(hub.pid);
    await until(() => !pidAlive(hub.pid));
    await launch();
  } };
}

test("从连接页登记同一主体的两个凭据槽，分开授权目录并共享准入", async t => {
  const w = await workspace(t, { slots: true });
  const origin = w.baseUrl;
  const listing = await w.get("/api/hub/connections/detect", { origin });
  assert.equal(listing.slots?.length, 2);
  const connections = [];
  for (const { slotTarget } of listing.slots) {
    const { connectionId, error } = await w.get("/api/hub/connections", { origin, slotTarget });
    assert.ok(connectionId, error?.code);
    await until(async () => (await w.status(connectionId)).status === "ready");
    connections.push(connectionId);
  }
  const [a, b] = connections;
  assert.notEqual(a, b);
  assert.notEqual((await w.api(a, "diagnostics")).dataDir, (await w.api(b, "diagnostics")).dataDir);
  const cards = (await w.get("/api/hub/connections")).connections;
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map(card => card.credentialAccount).sort(), ["first", "second"]);
  assert.equal(cards.find(card => card.lastUsed)?.connectionId, b);
  w.platform.status = 429;
  await w.api(a, "auth/check", {});
  const count = w.platform.count;
  assert.equal((await w.api(b, "auth/check", {})).error?.code, "RATE_LIMITED");
  assert.equal(w.platform.count, count);
});

test("Hub 在首轮身份核验时停止，不遗留尚未登记的后端", async t => {
  const w = await workspace(t);
  w.platform.stall = true;
  const starting = w.start("a").catch(() => {});
  await until(() => w.platform.count > 0);
  const pid = (await w.api("a", "health")).pid;
  const { activeInstance } = (await w.status("a")).supervision;
  assert.equal(activeInstance.pid, pid);
  try {
    const result = await w.get("/api/hub/shutdown", {});
    assert.deepEqual(result.stopping, ["a"]);
    assert.equal(pidAlive(pid), false);
  } finally {
    if (pidAlive(pid)) {
      const health = await fetch(local(activeInstance.port) + "/api/health").then(r => r.json());
      if (health.pid === pid) process.kill(pid);
    }
    await starting;
    await wait(400);
  }
});

test("首次认证被拒后停止，凭据恢复时可再次启动", async t => {
  const w = await workspace(t);
  w.platform.status = 401;
  const refused = await w.start("a", owner, "auth-failed");
  assert.equal(refused.error?.code, "AUTH_EXPIRED");
  assert.equal(refused.supervision, undefined);
  await wait(1600);
  const later = await w.status("a");
  assert.equal(later.status, "auth-failed");
  assert.equal(later.error?.code, "AUTH_EXPIRED");
  assert.equal(w.platform.count, 1);
  w.platform.status = 200;
  await w.start("a");
  assert.equal((await w.status("a")).supervision.activeInstance.pid, (await w.api("a", "health")).pid);
  assert.equal(w.platform.count, 2);
});

test("同主体的两个后端共享限额，其他主体独立；Hub 重启保留冷却", async t => {
  const w = await workspace(t);
  await w.start("a");
  await w.start("b");
  await w.start("c", other);
  assert.notEqual((await w.api("a", "health")).pid, (await w.api("b", "health")).pid);
  const check = id => w.api(id, "auth/check", {});
  w.platform.status = 403;
  w.platform.headers = { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": Math.ceil(Date.now()/1000) + 60 };
  assert.equal((await check("a")).auth.status, "error");
  w.platform.status = 200;
  w.platform.headers = {};
  const before = w.platform.count;
  assert.equal((await check("b")).error?.code, "RATE_LIMITED");
  assert.equal(w.platform.count, before);
  assert.equal((await check("c")).auth.status, "ready");
  await w.restart();
  assert.equal((await check("b")).error?.code, "RATE_LIMITED");
  assert.equal(w.platform.count, before + 1);
});

test("20 轮四个进程并发，GitLab 同主体最多两个请求且不同主体可重叠", async t => {
  const w = await workspace(t);
  for (const id of ["a", "b", "c"]) await w.start(id);
  await w.start("d", other);
  w.platform.delay = 80;
  for (let i = 0; i < 20; i++) {
    const active = ["a", "b", "c"].map(id => w.api(id, "auth/check", {}));
    await until(() => w.platform.busy >= 1);
    const statuses = await Promise.all([...active, w.api("d", "auth/check", {})]);
    assert.ok(statuses.every(s => s.auth?.status === "ready"));
  }
  t.diagnostic(JSON.stringify({ rounds: 20, peak: w.platform.peak, count: w.platform.count }));
  assert.equal(w.platform.peak, 2);
  assert.equal(w.platform.overlap, true);
  assert.equal(w.platform.count, 84);
});

test("强制终止后端后自动恢复，主动停止和失权均不触发重启", async t => {
  const w = await workspace(t);
  await w.start("a");
  const pid = (await w.api("a", "health")).pid;
  assert.equal((await w.api("a", "backend")).backendId, "a");
  process.kill(pid);
  await until(() => !pidAlive(pid));
  await until(async () => (await w.status("a")).status === "ready", 4500);
  const second = (await w.api("a", "health")).pid;
  assert.notEqual(second, pid);
  w.platform.status = 401;
  assert.equal((await w.api("a", "auth/check", {})).error?.code, "AUTH_EXPIRED");
  await wait(1600);
  assert.equal((await w.api("a", "health")).pid, second);
  await w.api("a", "backend/shutdown", {});
  await until(() => !pidAlive(second));
  await wait(2600);
  const stopped = await w.status("a");
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.supervision, undefined);
  assert.equal(w.platform.count, 3);
});

test("Hub 复用存活后端，连续四次崩溃只重启三次，人工重试可恢复", async t => {
  const w = await workspace(t, { github: true });
  await w.start("a");
  const original = (await w.api("a", "health")).pid;
  await w.restart();
  assert.equal((await w.api("a", "health")).pid, original);
  for (let n = 0; n < 4; n++) {
    const pid = (await w.api("a", "health")).pid;
    const started = Date.now();
    assert.equal((await w.api("a", "backend")).backendId, "a");
    process.kill(pid);
    await until(() => !pidAlive(pid));
    if (n < 3) {
      await until(async () => (await w.status("a")).status === "ready");
      const elapsed = Date.now() - started;
      t.diagnostic(JSON.stringify({ retry: n+1, elapsed }));
      assert.ok(elapsed >= 1000 * 2**n);
    }
  }
  await until(async () => (await w.status("a")).error?.code === "RESTART_LIMIT");
  const state = await w.status("a");
  assert.equal(state.supervision.restartsInWindow, 3);
  assert.equal(state.supervision.nextRestartAtMs, null);
  assert.equal(w.platform.count, 4);
  await w.start("a");
  assert.equal(w.platform.count, 5);
});

test("CLI 等待进程槽也受本次请求截止时间限制", async () => {
  const { CliTransport } = await import("../server/lib/cli-transport.ts");
  const cli = new CliTransport({ maxConcurrentProcesses: 1, baseEnv: { SystemRoot: process.env.SystemRoot },
    binaries: { gitlab: { binaryPath: runtime, preArgs: ["-e", "setTimeout(()=>{},500)", "--"] } } });
  const auth = { token: owner.token, accessContext: {
    bindingId: "a", platform: "gitlab", host: "127.0.0.1", principalId: String(owner.id), authGeneration: 1,
  } };
  const first = cli.execute({ auth, endpoint: "user", timeoutMs: 1500 });
  const result = await cli.execute({ auth, endpoint: "user", timeoutMs: 75 });
  await first;
  assert.equal(result.timedOut, true);
  assert.ok(result.durationMs < 400, "排队超时 " + result.durationMs + "ms");
  assert.equal(cli.activeProcessCount, 0);
});

test("同连接复核共用任务，等待超时后任务继续并提交结果", async t => {
  const w = await workspace(t);
  await w.start("a");
  w.platform.delay = 2300;
  const check = () => w.api("a", "auth/check", {});
  const one = check();
  await until(() => w.platform.count === 2);
  await wait(750);
  const two = check();
  const result = await one;
  assert.equal(result.error?.code, "CALLER_WAIT_TIMEOUT");
  assert.equal((await two).auth.status, "ready");
  assert.equal(w.platform.count, 2);
  assert.equal((await w.api("a", "backend")).auth.status, "ready");
});

test("未签名准入被拒，失权、离线与恢复可见，拒绝日志不含凭据", async t => {
  const w = await workspace(t, { github: true });
  await w.start("a");
  const denied = await w.get("/api/hub/admission", { connectionId: "a", action: "acquire" });
  assert.equal(denied.error.code, "PERMISSION_DENIED");
  const pid = (await w.api("a", "health")).pid;
  const log = (await w.api("a", "diagnostics")).logFile;
  const issue = async () => (await w.status("a")).supervision.upstreamDiagnostics.a?.kind;
  w.platform.status = 401;
  await w.api("a", "auth/check", {});
  assert.equal((await w.api("a", "projects")).error?.code, "AUTH_EXPIRED");
  assert.equal(await issue(), "AUTH_EXPIRED");
  assert.equal((await w.status("a")).identityVerified, false);
  const text = readFileSync(log, "utf8");
  assert.ok(text.includes("GET /api/projects -> 401"));
  assert.ok(!text.includes(owner.token));
  w.platform.status = 502;
  await w.api("a", "auth/check", {});
  assert.equal(await issue(), "OFFLINE");
  w.platform.status = 200;
  assert.equal((await w.api("a", "auth/check", {})).auth.status, "ready");
  assert.equal(await issue(), undefined);
  assert.equal((await w.api("a", "health")).pid, pid);
});

test("无窗口订阅时后台检查，断网恢复只合并个人变化，撤权后隐藏", async t => {
  const w = await workspace(t, { background: true });
  t.after(() => t.diagnostic(JSON.stringify({ polls: w.platform.polls, count: w.platform.count })));
  await w.start("a");
  const synced = await w.api("a", "projects/" + w.project.id + "/sync", {});
  assert.equal(synced.changes?.added.length, 2, synced.error?.code);
  w.platform.unavailable = true;
  await until(() => w.platform.polls > 1, 2500);
  w.platform.updated = new Date().toISOString();
  w.platform.unavailable = false;
  const get = () => w.api("a", "notifications");
  const summary = await until(async () => {
    const result = await get();
    return result.totalRelevantIssues && result;
  });
  assert.equal(summary.totalRelevantIssues, 1);
  assert.equal(summary.items[0].issueIid, w.issue.iid);
  assert.equal(summary.items[0].mergedUpdateCount, 1);
  w.platform.updated = new Date(Date.now() + 1000).toISOString();
  await until(async () => (await get()).items[0].mergedUpdateCount === 2);
  assert.equal((await get()).totalRelevantIssues, 1);
  w.platform.status = 401;
  await w.api("a", "auth/check", {});
  assert.equal((await get()).error?.code, "AUTH_EXPIRED");
});

for (const github of [true, false]) {
  test((github ? "GitHub" : "GitLab") + " CLI 并发新建、评论回执矛盾、重启后核验均只写一次", async t => {
    const w = await workspace(t, { github, writes: true, cliReads: true });
    await w.start("a");
    const base = "v2/projects/" + w.project.id;
    const create = () => w.api("a", base + "/commands", {
      action: "create-issue", clientRequestId: "issue", payload: { title: w.issue.title, body: w.issue.description ?? w.issue.body ?? "" },
    });
    const [first, duplicate] = await Promise.all([create(), create()]);
    assert.equal(first.operation.operationId, duplicate.operation.operationId);
    assert.equal(w.platform.posts, 1);
    const iid = w.issue.number ?? w.issue.iid;
    const comment = clientRequestId => w.api("a", base + "/commands", {
      action: "create-comment", clientRequestId, payload: { iid, body: w.issue.title },
    });
    w.platform.inconsistent = true;
    const { operation } = await comment("comment");
    assert.equal(operation.remoteOutcome, "unknown");
    assert.equal(operation.blocksTargetWrites, true);
    const pid = (await w.api("a", "health")).pid;
    process.kill(pid);
    await until(() => !pidAlive(pid));
    await until(async () => (await w.status("a")).status === "ready");
    assert.equal((await comment("duplicate")).error?.code, "TARGET_WRITE_BARRIER_UNKNOWN");
    w.platform.inconsistent = false;
    const verified = await w.api("a", base + "/operations/" + operation.operationId + "/verify", {});
    assert.equal(verified.operation.verificationState, "verified");
    assert.equal(verified.operation.target.stableId, iid + ":301");
    assert.equal((await comment("comment")).operation.operationId, operation.operationId);
    assert.equal(w.platform.posts, 2);
    assert.equal(w.platform.count, w.platform.cli.length);
    t.diagnostic(JSON.stringify({ posts: w.platform.posts, calls: w.platform.count, commentId: 301 }));
  });

  test((github ? "GitHub" : "GitLab") + " CLI 核验等待者先超时，20 秒任务截止后关闭上游并可重试", async t => {
    const w = await workspace(t, { github, cliReads: true });
    await w.start("a");
    w.platform.stall = true;
    const begin = Date.now();
    assert.equal((await w.api("a", "auth/check", {})).error?.code, "CALLER_WAIT_TIMEOUT");
    assert.ok(!w.platform.disconnected);
    const waiter = Date.now() - begin;
    await until(() => w.platform.disconnected, 23000);
    const task = Date.now() - begin;
    t.diagnostic(JSON.stringify({ waiter, task }));
    assert.ok(task < 23000);
    await until(async () => (await w.api("a", "backend")).auth.status === "error");
    w.platform.stall = false;
    assert.equal((await w.api("a", "auth/check", {})).auth.status, "ready");
    assert.equal(w.platform.cli.length, 3);
  });

  test((github ? "GitHub" : "GitLab") + " 可选 CLI 读取按页准入，处理非零退出 304 与限流", async t => {
    const w = await workspace(t, { github, cliReads: true });
    await w.start("a");
    await w.start("b");
    assert.equal(w.platform.cli.length, 2);
    const sync = () => w.api("a", "projects/" + w.project.id + "/sync", {});
    const full = await sync();
    assert.equal(full.changes?.added.length, 2, full.error?.code);
    assert.equal(w.platform.cli.filter(s => s.includes("per_page=100")).length, 2);
    assert.equal((await sync()).changes.added.length, 0);
    assert.equal((await sync()).requests.notModified, true);
    w.platform.status = 429;
    w.platform.headers = { "Retry-After": "25" };
    assert.equal((await w.api("a", "auth/check", {})).error?.code, "RATE_LIMITED");
    const before = w.platform.count;
    assert.equal((await w.api("b", "auth/check", {})).error?.code, "RATE_LIMITED");
    assert.equal(w.platform.count, before);
    assert.equal(w.platform.cli.length, before);
  });

  test((github ? "GitHub" : "GitLab") + " POST 已生效但回读暂被限额阻止时保留未决屏障", async t => {
    const w = await workspace(t, { github, writes: true });
    await w.start("a");
    w.platform.headers = {
      "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": Math.ceil(Date.now()/1000) + 60,
    };
    w.platform.onlyPostHeaders = true;
    const create = clientRequestId => w.api("a", "v2/projects/" + w.project.id + "/commands", {
      action: "create-issue", clientRequestId, payload: { title: w.issue.title, body: w.issue.description ?? w.issue.body ?? "" },
    });
    const result = await create("pending");
    assert.equal(w.platform.posts, 1);
    assert.equal(result.operation?.remoteOutcome, "unknown", result.error?.code);
    assert.equal(result.operation.blocksTargetWrites, true);
    assert.equal((await create("pending-again")).error?.code, "TARGET_WRITE_BARRIER_UNKNOWN");
    assert.equal(w.platform.posts, 1);
  });

  test((github ? "GitHub" : "GitLab") + " CLI 写入回读后收到 429，其他后端不再访问该主机", async t => {
    const w = await workspace(t, { github, writes: true });
    await w.start("a");
    await w.start("b");
    const path = "v2/projects/" + w.project.id + "/commands";
    const create = clientRequestId => w.api("a", path, {
      action: "create-issue", clientRequestId, payload: { title: w.issue.title, body: w.issue.description ?? w.issue.body ?? "" },
    });
    const result = await create("verify");
    t.diagnostic(JSON.stringify({ cli: w.platform.cli, posts: w.platform.posts }));
    assert.equal(result.operation?.verificationState, "verified", result.error?.code);
    assert.equal(w.platform.posts, 1);
    assert.equal(w.platform.cli.length, 3);
    w.platform.reject = true;
    w.platform.headers = { "Retry-After": "30" };
    const rejected = await create("deny");
    assert.equal(rejected.error?.code, "WRITE_REJECTED");
    const before = w.platform.count;
    assert.equal((await w.api("b", "auth/check", {})).error?.code, "RATE_LIMITED");
    assert.equal(w.platform.count, before);
  });
}
