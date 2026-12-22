import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const pkg = resolve(process.env.GRAPH_PACKAGE_DIR ?? ".");
const runtime = process.env.GRAPH_PACKAGE_DIR ? join(pkg, "runtime", "node.exe") : process.execPath;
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

function hubPublication(t) {
  const cleanup = [];
  mkdirSync("data/tmp", { recursive: true });
  const root = mkdtempSync(resolve("data/tmp/hub-record-"));
  const dir = join(root, "runtime");
  mkdirSync(dir);
  const file = join(dir, "hub.json");
  const previous = JSON.stringify({ phase: "ready", pid: 0, port: 0 });
  writeFileSync(file, previous);
  const children = [];
  t.after(async () => {
    for (const { child, exit } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exit;
    }
    for (const close of cleanup) await close();
    await rm(root, { recursive: true, force: true });
  });
  function start(lock, port = 0, args = [], launcher = false) {
    const entry = launcher ? [join(pkg, "launcher/launcher.ts"), "--no-open"]
      : [...(lock ? ["--require", join(import.meta.dirname, "lib/simulate-hub-lock.cjs")] : []),
        join(pkg, "hub/hub.ts"), "--port", String(port), ...args];
    const child = spawn(runtime, [...entry, "--data-root", root], {
      cwd: root, windowsHide: true, env: { SystemRoot: process.env.SystemRoot,
        TEMP: root, TMP: root, GRAPH_HUB_PORT: String(port), HUB_LOCK: JSON.stringify(lock) },
    });
    let stderr = "", stdout = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    const exit = once(child, "close").then(([code]) => ({ code, stderr, stdout }));
    children.push({ child, exit });
    async function ready() {
      const state = await until(() => {
        const record = JSON.parse(readFileSync(file));
        return record.pid === child.pid && record.phase === "ready" && record;
      });
      const health = await fetch(local(state.port) + "/api/hub/health").then(r => r.json());
      assert.equal(health.pid, child.pid);
    }
    return { child, exit, ready };
  }
  return { root, dir, file, previous, start, cleanup };
}

for (const args of [[], ["--owned-only"]]) {
  for (const foreign of [false, true]) {
    const action = foreign ? "拒绝跨根复用" : "复用保留原进程";
    test("Hub 直接启动" + action + (args[0] ?? "默认"), { timeout: 15000 }, async t => {
      const w = hubPublication(t);
      const live = w.start();
      await live.ready();
      const before = readFileSync(w.file, "utf8");
      const target = foreign ? hubPublication(t) : w;
      const outcome = await target.start(undefined, JSON.parse(before).port, args).exit;
      assert.equal(outcome.code, foreign ? 3 : 0, outcome.stderr);
      if (foreign) assert.match(outcome.stderr, /全部被占用/);
      else assert.match(outcome.stdout, /已在运行/);
      assert.equal(readFileSync(w.file, "utf8"), before);
      await live.ready();
    });
  }
}

test("Hub 直接启动只请求本根登记的旧版本让位", { timeout: 15000 }, async t => {
  const w = hubPublication(t);
  const old = spawn(runtime, ["--input-type=module", "-e", `
    import { createServer } from "node:http";
    import { bindHubRoot } from "${new URL("../server/lib/data-dir-owner.ts", import.meta.url)}";
    process.once("message", async root => {
      await bindHubRoot(root, server.address().port);
      process.send("bound");
      process.disconnect();
    });
    const server = createServer((req, res) => {
      res.setHeader("Connection", "close");
      if (req.url === "/api/hub/health") {
        res.end(JSON.stringify({ ok: true, pid: process.pid, port: server.address().port, productVersion: "0.0.0" }));
      } else if (req.url === "/api/hub/shutdown" && req.method === "POST") {
        res.end(JSON.stringify({ ok: true }));
        server.close();
      } else process.exitCode = 1;
    });
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  `], { cwd: w.root, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"], env: { SystemRoot: process.env.SystemRoot } });
  const closed = once(old, "close");
  w.cleanup.push(async () => {
    if (old.exitCode === null && old.signalCode === null) old.kill();
    await closed;
  });
  const port = Number((await once(old.stdout, "data"))[0]);
  assert.equal((await w.start(undefined, port).exit).code, 3);
  assert.equal(old.exitCode, null);
  writeFileSync(w.file, JSON.stringify({ phase: "ready", port, pid: old.pid, productVersion: "0.0.0" }));
  const previous = readFileSync(w.file, "utf8");
  assert.equal((await w.start(undefined, port).exit).code, 3);
  for (const args of [[], ["--owned-only"]]) {
    const unbound = w.start(undefined, 0, args);
    const result = await Promise.race([unbound.exit, unbound.ready()]);
    assert.equal(result?.code, 1, result?.stderr);
    assert.equal(readFileSync(w.file, "utf8"), previous);
    assert.equal(old.exitCode, null);
  }
  const denied = await w.start(undefined, port, [], true).exit;
  assert.equal(denied.code, 1);
  assert.equal(readFileSync(w.file, "utf8"), previous);
  assert.equal(old.exitCode, null);
  const bound = once(old, "message");
  old.send(w.root);
  assert.equal((await bound)[0], "bound");
  const replacement = w.start(undefined, port);
  assert.equal(await Promise.race([replacement.ready(), replacement.exit]), undefined);
  assert.equal((await closed)[0], 0);
  assert.equal(JSON.parse(readFileSync(w.file)).port, port);
});

test("Hub 直接启动绑定失败退出 1", { timeout: 15000 }, async t => {
  const outcome = await hubPublication(t).start(undefined, 65536).exit;
  assert.equal(outcome.code, 1, outcome.stderr);
  assert.match(outcome.stderr, /启动失败/);
});

test("Hub 直接复用后启动器识别未变的运行记录", { timeout: 10000 }, async t => {
  const w = hubPublication(t);
  const { PRODUCT_VERSION } = await import("../server/lib/product.ts");
  let probes = 0;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/api/hub/health");
    res.end(JSON.stringify({ ok: ++probes > 1, pid: process.pid, productVersion: PRODUCT_VERSION }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  w.cleanup.push(() => new Promise(done => server.close(done)));
  const { port } = server.address();
  const record = JSON.stringify({ phase: "ready", pid: process.pid, port, productVersion: PRODUCT_VERSION });
  writeFileSync(w.file, record);
  const { bindHubRoot } = await import("../server/lib/data-dir-owner.ts");
  const binding = await bindHubRoot(w.root, port);
  w.cleanup.push(() => new Promise(done => binding.close(done)));
  const outcome = await w.start(undefined, port, [], true).exit;
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.ok(outcome.stdout.includes(local(port) + "/"));
  assert.equal(readFileSync(w.file, "utf8"), record);
});

for (const [code, failures, attempts, succeeds] of [
  ["EPERM", 1, 2, true], ["EBUSY", 4, 5, true], ["EPERM", 10, 5, false], ["EACCES", 1, 1, false],
]) {
  test("Windows Hub 运行记录 " + code + " × " + failures, { skip: process.platform !== "win32", timeout: 15000 }, async t => {
    const w = hubPublication(t);
    const hub = w.start({ code, failures });
    if (succeeds) {
      assert.equal(await Promise.race([hub.exit, hub.ready()]), undefined);
    } else {
      const outcome = await hub.exit;
      assert.equal(outcome.code, 1);
      assert.match(outcome.stderr, new RegExp(code));
      assert.equal(readFileSync(w.file, "utf8"), w.previous);
    }
    const log = readFileSync(join(w.root, "attempts"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(log.length, attempts);
    assert.ok(log.every(row => row.previous === w.previous));
    assert.deepEqual(readdirSync(w.dir), ["hub.json"]);
  });
}

test("Windows Hub 运行记录并发暂存，迟到的旧启动不能覆盖新实例", { skip: process.platform !== "win32", timeout: 15000 }, async t => {
  const w = hubPublication(t);
  const older = w.start({ pause: true });
  await until(() => existsSync(join(w.root, "staged")));
  const [pending] = readdirSync(w.dir).filter(name => name !== "hub.json");
  const staged = join(w.dir, pending);
  assert.equal(JSON.parse(readFileSync(staged)).pid, older.child.pid);
  const newer = w.start({});
  await newer.ready();
  const published = readFileSync(w.file, "utf8");
  assert.equal(JSON.parse(readFileSync(staged)).pid, older.child.pid);
  writeFileSync(join(w.root, "resume"), "");
  assert.equal((await older.exit).code, 1);
  assert.equal(readFileSync(w.file, "utf8"), published);
  assert.deepEqual(readdirSync(w.dir), ["hub.json"]);
  await newer.ready();
});

test("临时根绑定关闭不等待半开客户端，下一相位可立即发布", {
  skip: process.platform !== "win32", timeout: 5000,
}, async t => {
  const { root } = hubPublication(t);
  const { bindHubRoot } = await import("../server/lib/data-dir-owner.ts");
  const { createConnection } = await import("node:net");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(done => server.close(done)));
  const port = server.address().port;
  const binding = await bindHubRoot(root, port);
  const client = createConnection({ path: binding.address(), allowHalfOpen: true });
  t.after(() => client.destroy());
  client.on("error", () => client.destroy());
  client.pause();
  await once(client, "readable");
  await binding.close();
  const next = await bindHubRoot(root, port);
  await next.close();
});
