import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createServer } from "node:net";
import { prepareLegacyHub } from "../launcher/legacy-hub.ts";
import { matchesHubRoot } from "../server/lib/data-dir-owner.ts";
import test from "node:test";
import { ROOT, cleanEnv, removeDir, runCli, stopDataRoot, tmpDir } from "./lib/desktop-open.mjs";
import { pidAlive } from "../server/lib/runtime.ts";

const file = root => join(root, "runtime", "hub.json");
const open = (root, port = 0) => runCli([
  "open", "https://gitlab.corp.local/a/b", "--target", "print", "--json", "--data-root", root,
], { env: cleanEnv({ GRAPH_HUB_PORT: String(port) }, root) });

test("wayfinder open 只复用同一物理根，复制运行记录不能跨根交付或让位", async t => {
  const parent = tmpDir("hub-binding-");
  const a = join(parent, "a");
  const alias = join(parent, "alias");
  const b = join(parent, "b");
  const c = join(parent, "c");
  t.after(async () => {
    for (const root of [c, b, a]) await stopDataRoot(root);
    removeDir(parent);
  });
  const first = await open(a);
  assert.equal(first.code, 0, first.stderr);
  const before = readFileSync(file(a), "utf8");
  const { pid, port } = JSON.parse(before);
  const launcher = await runCli([], {
    env: cleanEnv({ GRAPH_HUB_PORT: String(port) }, a),
    prefix: ["--input-type=module", "-e", `
      const fetch = globalThis.fetch;
      globalThis.fetch = async () => {
        globalThis.fetch = fetch;
        console.error("injected health failure");
        throw new Error("health");
      };
      process.argv = [process.execPath, "launcher/launcher.ts", "--no-open", "--data-root", process.argv[1]];
      await import("./launcher/launcher.ts");
    `, a],
  });
  assert.match(launcher.stderr, /injected health failure/);
  assert.equal(launcher.code, 0, launcher.stderr);
  assert.ok(launcher.stdout.includes("127.0.0.1:" + port + "/"));
  assert.equal(readFileSync(file(a), "utf8"), before);
  const overlap = await runCli(["--port", "0", "--data-root", a], {
    entry: join(ROOT, "hub/hub.ts"), env: cleanEnv({}, a), timeout: 5000,
  });
  assert.equal(overlap.code, 1, overlap.stderr);
  assert.equal(readFileSync(file(a), "utf8"), before);
  symlinkSync(a, alias, "junction");
  const warm = await open(alias);
  assert.equal(warm.code, 0, warm.stderr);
  assert.equal(warm.json.hub.coldStarted, false);
  assert.equal(warm.json.hub.port, port);
  mkdirSync(join(b, "runtime"), { recursive: true });
  copyFileSync(file(a), file(b));
  const pinned = await open(b, port);
  assert.equal(pinned.code, 1, pinned.stdout);
  assert.equal(pinned.json.error.code, "HUB_START_FAILED");
  assert.equal(readFileSync(file(b), "utf8"), before);
  for (const root of [b, c]) {
    const cold = await open(root);
    assert.equal(cold.code, 0, cold.stderr);
    assert.equal(cold.json.hub.coldStarted, true);
    assert.notEqual(cold.json.hub.port, port);
    assert.notEqual(JSON.parse(readFileSync(file(root))).pid, pid);
  }
  assert.equal(readFileSync(file(a), "utf8"), before);
  assert.ok(pidAlive(pid));
});

test("带根绑定的旧版本只向同根 wayfinder open 让位", async t => {
  const a = tmpDir("hub-upgrade-");
  const b = tmpDir("hub-foreign-");
  const old = spawn(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { resolve } from "node:path";
    import { syncBuiltinESMExports } from "node:module";
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => path === resolve("package.json")
      ? JSON.stringify({ version: "0.0.0" }) : read(path, ...args);
    syncBuiltinESMExports();
    process.argv = [process.execPath, "hub/hub.ts", "--port", "0", "--data-root", process.argv[1]];
    await import("./hub/hub.ts");
  `, a], { cwd: ROOT, env: cleanEnv({}, a), windowsHide: true });
  const closed = once(old, "close");
  t.after(async () => {
    if (old.exitCode === null && old.signalCode === null) old.kill();
    await closed;
    await stopDataRoot(a);
    removeDir(a);
    removeDir(b);
  });
  await Promise.race([once(old.stdout, "data"), closed]);
  const before = readFileSync(file(a), "utf8");
  const { port, pid, productVersion } = JSON.parse(before);
  assert.equal(pid, old.pid);
  assert.equal(productVersion, "0.0.0");
  mkdirSync(join(b, "runtime"));
  copyFileSync(file(a), file(b));
  const foreign = await open(b, port);
  assert.equal(foreign.code, 1, foreign.stdout);
  assert.equal(foreign.json.error.code, "HUB_START_FAILED");
  assert.ok(pidAlive(pid));
  assert.equal(readFileSync(file(a), "utf8"), before);
  const replaced = await open(a, port);
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.equal(replaced.json.hub.port, port);
  assert.equal(replaced.json.hub.coldStarted, true);
  assert.equal(pidAlive(pid), false);
  assert.notEqual(JSON.parse(readFileSync(file(a))).pid, pid);
});

const windows = { skip: process.platform !== "win32" };

function assertProbeLog(root, reason) {
  const dir = join(root, "logs");
  const files = readdirSync(dir).filter(name => /^hub-.*\.log$/.test(name));
  assert.equal(files.length, 1);
  const line = readFileSync(join(dir, files[0]), "utf8").trim();
  assert.match(line, /^[\dT:.-]+Z WARN\s+legacy\s+probe \{"reason":"[A-Z_0-9]+","elapsedMs":\d+\}$/);
  assert.equal(JSON.parse(line.slice(line.indexOf("{"))).reason, reason);
}

for (const [reason, result] of [
  ["ETIMEDOUT", { error: Object.assign(new Error("private argument"), { code: "ETIMEDOUT" }), signal: "SIGTERM", status: null }],
  ["EXIT_1", { status: 1, stderr: "private path" }],
  ["PARSE", { status: 0, stdout: "private command" }],
]) {
  test("旧进程查询仅记录类别和耗时 " + reason, windows, async t => {
    const root = tmpDir("hub-probe-");
    const server = createServer().listen(0, "127.0.0.1");
    t.after(() => {
      server.close();
      removeDir(root);
    });
    await once(server, "listening");
    mkdirSync(join(root, "runtime"));
    const record = JSON.stringify({ phase: "ready", pid: process.pid, port: server.address().port, productVersion: "1.4.0" });
    writeFileSync(file(root), record);
    const probe = t.mock.method(childProcess, "spawnSync", () => result);
    syncBuiltinESMExports();
    try {
      await prepareLegacyHub(root);
    } finally {
      probe.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(readFileSync(file(root), "utf8"), record);
    assertProbeLog(root, reason);
  });
}

test("仅 IPv6 回环端口有监听时保留登记且不发 HTTP 请求", windows, async t => {
  const root = tmpDir("hub-ipv6-");
  const server = createServer(socket => socket.destroy()).listen(0, "::1");
  t.after(() => {
    server.close();
    removeDir(root);
  });
  await once(server, "listening");
  mkdirSync(join(root, "runtime"));
  const record = JSON.stringify({ phase: "ready", pid: process.pid, port: server.address().port, productVersion: "1.4.0" });
  writeFileSync(file(root), record);
  const requests = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected HTTP"); });
  await prepareLegacyHub(root);
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(readFileSync(file(root), "utf8"), record);
  assert.ok(server.listening);
  assertProbeLog(root, "NO_IPV4_OWNER");
});

for (const [failure, replace, reason] of [
  ["返回空列表", script => script.replace("LocalPort=$env:WF_PORT", "LocalPort=0"), "SNAPSHOT_MISMATCH"],
  ["返回部分结果并报错", script => script.replace(/Get-CimInstance .*MSFT_NetTCPConnection.*/, "$&; Write-Error 'private' -ErrorAction Continue"), "OWNER_QUERY_FAILED"],
]) {
  test("端口仍有监听但 CIM " + failure + "时保留旧登记", windows, async t => {
    const root = tmpDir("hub-snapshot-");
    const server = createServer(socket => socket.destroy()).listen(0, "127.0.0.1");
    t.after(() => {
      server.close();
      removeDir(root);
    });
    await once(server, "listening");
    mkdirSync(join(root, "runtime"));
    const record = JSON.stringify({ phase: "ready", pid: process.pid, port: server.address().port, productVersion: "1.4.0" });
    writeFileSync(file(root), record);
    const requests = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected HTTP"); });
    const { spawnSync } = childProcess;
    let injected = false;
    const probe = t.mock.method(childProcess, "spawnSync", (exe, args, options) => {
      const script = args.at(-1);
      const broken = replace(script);
      injected = broken !== script;
      const result = spawnSync(exe, [...args.slice(0, -1), broken], options);
      assert.equal(result.status, 0, result.stderr);
      return result;
    });
    syncBuiltinESMExports();
    try {
      await prepareLegacyHub(root);
    } finally {
      probe.mock.restore();
      syncBuiltinESMExports();
    }
    assert.ok(injected);
    assert.equal(requests.mock.callCount(), 0);
    assertProbeLog(root, reason);
    assert.equal(readFileSync(file(root), "utf8"), record);
    assert.ok(server.listening);
  });
}

for (const [name, exe, args] of [
  ["Node eval", process.execPath, ["--no-warnings", "-e", "process.stdin.resume()"]],
  ["cmd", process.env.ComSpec, ["/d", "/q"]],
]) {
  test("旧 PID 已由无关进程复用，冷启动保留 " + name, windows, async t => {
    const root = tmpDir("hub-stale-");
    const child = spawn(exe, args, { env: cleanEnv({}, root), windowsHide: true });
    const end = once(child, "exit");
    t.after(async () => {
      child.stdin.end();
      await end;
      const { pid, port } = JSON.parse(readFileSync(file(root)));
      if (pid !== child.pid && await matchesHubRoot(root, pid, port)) await stopDataRoot(root);
      removeDir(root);
    });
    const guard = createServer().listen(0, "127.0.0.1");
    await once(guard, "listening");
    const port = guard.address().port;
    await new Promise(done => guard.close(done));
    mkdirSync(join(root, "runtime"));
    writeFileSync(file(root), JSON.stringify({ phase: "ready", pid: child.pid, port, productVersion: "1.4.0" }));
    const result = await open(root);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.json.hub.coldStarted, true);
    const current = JSON.parse(readFileSync(file(root)));
    assert.notEqual(current.pid, child.pid);
    assert.ok(await matchesHubRoot(root, current.pid, current.port));
    assert.ok(pidAlive(child.pid));
  });
}

test("旧 Hub 无法核对目录或脚本时保留登记，不泄露路径或请求停机", windows, async t => {
  const root = tmpDir("hub-old-");
  const entry = join(root, "hub", "hub.ts");
  const alias = join(root, "missing");
  mkdirSync(join(root, "hub"));
  mkdirSync(join(root, "runtime"));
  writeFileSync(entry, `
    import { createServer } from "node:http";
    createServer((req, res) => {
      if (req.method !== "GET") process.stderr.write(req.method);
      res.end(JSON.stringify({ ok: true, pid: process.pid, port: req.socket.localPort, productVersion: "1.4.0" }));
    }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
  `);
  const old = spawn(process.execPath, [entry, "--data-root", alias], { env: cleanEnv({}, root), windowsHide: true });
  const end = once(old, "close");
  let errors = "";
  old.stderr.on("data", chunk => { errors += chunk; });
  t.after(async () => {
    if (old.exitCode === null && old.signalCode === null) old.kill();
    await end;
    removeDir(root);
    assert.equal(errors, "");
  });
  const port = Number((await once(old.stdout, "data", { signal: AbortSignal.timeout(5000) }))[0]);
  const record = JSON.stringify({ phase: "ready", pid: old.pid, port, productVersion: "1.4.0" });
  writeFileSync(file(root), record);
  await prepareLegacyHub(root);
  assert.equal(readFileSync(file(root), "utf8"), record);
  symlinkSync(root, alias, "junction");
  unlinkSync(entry);
  await prepareLegacyHub(root);
  assert.equal(readFileSync(file(root), "utf8"), record);
  assert.ok(pidAlive(old.pid));
});

test("旧 PID 指向调用 CLI 的 Node 脚本，独立冷启保留调用方监听", windows, async t => {
  const root = tmpDir("hub-parent-");
  const server = createServer(socket => socket.destroy()).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  mkdirSync(join(root, "runtime"));
  writeFileSync(file(root), JSON.stringify({ phase: "ready", pid: process.pid, port, productVersion: "1.4.0" }));
  t.after(async () => {
    await new Promise(done => server.close(done));
    const current = JSON.parse(readFileSync(file(root)));
    if (await matchesHubRoot(root, current.pid, current.port)) await stopDataRoot(root);
    removeDir(root);
  });
  const result = await open(root);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.hub.coldStarted, true);
  assert.notEqual(result.json.hub.port, port);
  assert.ok(server.listening);
});

test("拒查或无归属证明的监听进程不能让位或丢失登记", windows, async t => {
  const root = tmpDir("hub-unknown-");
  const old = spawn(process.execPath, ["-e", `
    require("node:http").createServer((req, res) => {
      if (req.method !== "GET") process.stderr.write(req.method);
      res.writeHead(404).end();
    }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
  `], { env: cleanEnv({}, root), windowsHide: true });
  const end = once(old, "close");
  let errors = "";
  old.stderr.on("data", chunk => { errors += chunk; });
  t.after(async () => {
    if (old.exitCode === null && old.signalCode === null) old.kill();
    await end;
    const current = JSON.parse(readFileSync(file(root)));
    if (await matchesHubRoot(root, current.pid, current.port)) await stopDataRoot(root);
    removeDir(root);
    assert.equal(errors, "");
  });
  const port = Number((await once(old.stdout, "data", { signal: AbortSignal.timeout(5000) }))[0]);
  mkdirSync(join(root, "runtime"));
  const record = JSON.stringify({ phase: "ready", pid: old.pid, port, productVersion: "1.4.0" });
  writeFileSync(file(root), record);
  const system = process.env.SystemRoot;
  try {
    process.env.SystemRoot = root;
    await prepareLegacyHub(root);
  } finally {
    process.env.SystemRoot = system;
  }
  assertProbeLog(root, "SPAWN");
  assert.equal(readFileSync(file(root), "utf8"), record);
  const result = await open(root);
  assert.equal(result.code, 1);
  assert.equal(result.json.error.code, "HUB_START_FAILED");
  assert.equal(result.json.error.retryable, true);
  assert.equal(readFileSync(file(root), "utf8"), record);
  assert.ok(pidAlive(old.pid));
});

for (const [name, options, http, cold] of [
  ["相对路径含空格", () => ["--no-warnings"], false, true],
  ["预加载入口", () => ["--import=data:text/javascript,0"], false, false],
  ["入口由环境文件配置", root => ["--env-file=" + join(root, "caller.env")], false, false],
  ["监听者返回 HTTP 错误", () => [], true, false],
]) {
  test("旧登记调用方 " + name, windows, async t => {
    const root = tmpDir("hub caller ");
    const script = join(root, "caller script.mjs");
    mkdirSync(join(root, "runtime"));
    writeFileSync(join(root, "caller.env"), "NODE_OPTIONS=--no-warnings");
    writeFileSync(script, `
      import { createServer } from "node:http";
      import { writeFileSync } from "node:fs";
      import { runCli, cleanEnv } from "${new URL("./lib/desktop-open.mjs", import.meta.url)}";
      const root = import.meta.dirname;
      const methods = [];
      const server = createServer((req, res) => {
        methods.push(req.method);
        if (${http}) res.writeHead(404).end();
        else req.socket.destroy();
      });
      server.listen(0, "127.0.0.1", async () => {
        const port = server.address().port;
        const record = JSON.stringify({ phase: "ready", pid: process.pid, port, productVersion: "1.4.0" });
        writeFileSync(root + "/runtime/hub.json", record);
        const result = await runCli(["open", "https://gitlab.corp.local/a/b", "--target", "print", "--json", "--data-root", root],
          { env: cleanEnv({}, root) });
        console.log(JSON.stringify({ record, methods, listening: server.listening, code: result.code, reply: result.json }));
        server.close();
      });
    `);
    t.after(async () => {
      const current = JSON.parse(readFileSync(file(root)));
      if (await matchesHubRoot(root, current.pid, current.port)) await stopDataRoot(root);
      removeDir(root);
    });
    const entry = cold ? relative(ROOT, script) : script;
    const run = await runCli([], { env: cleanEnv({}, root), prefix: [...options(root), entry] });
    assert.equal(run.code, 0, run.stderr);
    const { record, methods, listening, code, reply } = run.json;
    assert.ok(listening);
    assert.ok(methods.every(method => method === "GET"));
    if (cold) {
      assert.equal(code, 0);
      assert.equal(reply.hub.coldStarted, true);
      assert.notEqual(reply.hub.port, JSON.parse(record).port);
    } else {
      assert.equal(code, 1);
      assert.equal(reply.error.code, "HUB_START_FAILED");
      assert.equal(readFileSync(file(root), "utf8"), record);
    }
  });
}

async function cleanupPeer(t, root, kind, redirect = "") {
  const dataDir = join(root, "identities", "x");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(root, "runtime"), { recursive: true });
  const log = join(root, kind + ".log");
  writeFileSync(log, "");
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createServer } from "node:http";
    import { appendFileSync } from "node:fs";
    import { once } from "node:events";
    import { acquireDataDir, bindHubRoot } from "./server/lib/data-dir-owner.ts";
    const [root, dir, kind, log, redirect] = process.argv.slice(1);
    process.on("disconnect", () => process.exit(0));
    const server = createServer((req, res) => {
      appendFileSync(log, req.method + " " + req.url + "\\n");
      res.setHeader("Connection", "close");
      if (redirect === "exit") return process.exit(0);
      if (redirect === req.method && req.url !== "/unexpected")
        return res.writeHead(307, { Location: "/unexpected" }).end();
      res.end(JSON.stringify({ ok: true, pid: process.pid, port }));
      if (req.method === "POST") server.close(() => process.exit(0));
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    const owner = kind === "hub" ? await bindHubRoot(root, port) : await acquireDataDir(dir);
    if (kind !== "hub") await owner.publish("x", port);
    process.send(port);
  `, root, dataDir, kind, log, redirect], {
    cwd: ROOT, env: cleanEnv({}, root), stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true,
  });
  const end = once(child, "exit");
  t.after(async () => {
    if (child.connected) child.disconnect();
    await end;
  });
  const [port] = await Promise.race([once(child, "message"), end.then(() => [])]);
  assert.ok(port);
  return {
    record: { pid: child.pid, port, backendId: "x", dataDir },
    requests: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
    end,
  };
}

test("清理拒绝跨根复制、改写路径、目录联接及伪端口，保留原记录和进程", windows, async t => {
  const parent = tmpDir("cleanup-binding-");
  const root = join(parent, "a");
  const sibling = join(parent, "a-copy");
  const hub = await cleanupPeer(t, sibling, "hub");
  const backend = await cleanupPeer(t, sibling, "backend");
  t.after(() => removeDir(parent));
  const dir = join(root, "identities", "x");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "runtime"));
  const alias = join(parent, "alias");
  symlinkSync(sibling, alias, "junction");
  const linked = join(root, "identities", "linked");
  symlinkSync(backend.record.dataDir, linked, "junction");
  const records = [
    [file(root), hub.record],
    [file(sibling), hub.record],
    [join(root, "backends.json"), { backends: [backend.record, { ...backend.record, dataDir: dir },
      { ...backend.record, dataDir: linked }] }],
    [join(dir, "runtime.json"), { ...backend.record, dataDir: dir }],
    [join(backend.record.dataDir, "runtime.json"), backend.record],
  ];
  for (const [path, value] of records) writeFileSync(path, JSON.stringify(value));
  await stopDataRoot(root);
  await stopDataRoot(alias);
  for (const [path, value] of records) assert.equal(readFileSync(path, "utf8"), JSON.stringify(value));
  writeFileSync(file(sibling), JSON.stringify({ ...hub.record, port: backend.record.port }));
  writeFileSync(join(backend.record.dataDir, "runtime.json"), JSON.stringify({ ...backend.record, pid: hub.record.pid }));
  await stopDataRoot(sibling);
  for (const peer of [hub, backend]) {
    assert.deepEqual(peer.requests(), []);
    assert.ok(pidAlive(peer.record.pid));
  }
});

for (const kind of ["hub", "registry", "runtime"]) {
  test("清理只停止已绑定的本根实例 " + kind, windows, async t => {
    const root = tmpDir("cleanup-local-");
    const peer = await cleanupPeer(t, root, kind);
    t.after(() => removeDir(root));
    const { pid, port, backendId, dataDir } = peer.record;
    if (kind === "hub") writeFileSync(file(root), JSON.stringify({ pid, port, phase: "ready" }));
    if (kind === "registry") writeFileSync(join(root, "backends.json"), JSON.stringify({ backends: [peer.record] }));
    if (kind === "runtime") {
      writeFileSync(join(root, "backends.json"), "{");
      writeFileSync(join(dataDir, "runtime.json"), JSON.stringify({ pid, port, backendId }));
    }
    await stopDataRoot(root);
    assert.equal(pidAlive(pid), false);
    assert.deepEqual(await peer.end, [0, null]);
    assert.deepEqual(peer.requests(), kind === "hub"
      ? ["GET /api/hub/health", "POST /api/hub/shutdown"]
      : ["GET /api/health", "POST /api/backend/shutdown"]);
  });
}

for (const method of ["GET", "POST"]) {
  test("清理不跟随 " + method + " 重定向", windows, async t => {
    const root = tmpDir("cleanup-redirect-");
    const peer = await cleanupPeer(t, root, "hub", method);
    t.after(() => removeDir(root));
    writeFileSync(file(root), JSON.stringify(peer.record));
    await stopDataRoot(root);
    assert.deepEqual(peer.requests(), method === "GET"
      ? ["GET /api/hub/health"] : ["GET /api/hub/health", "POST /api/hub/shutdown"]);
    assert.ok(pidAlive(peer.record.pid));
  });
}


test("清理遇到健康检查中途退出的 Hub，仍释放已绑定后端", windows, async t => {
  const root = tmpDir("cleanup-interrupted-");
  const hub = await cleanupPeer(t, root, "hub", "exit");
  const backend = await cleanupPeer(t, root, "backend");
  t.after(() => removeDir(root));
  writeFileSync(file(root), JSON.stringify(hub.record));
  writeFileSync(join(backend.record.dataDir, "runtime.json"), JSON.stringify(backend.record));
  await stopDataRoot(root);
  assert.deepEqual(await hub.end, [0, null]);
  assert.deepEqual(hub.requests(), ["GET /api/hub/health"]);
  assert.equal(pidAlive(backend.record.pid), false);
  assert.deepEqual(await backend.end, [0, null]);
  assert.deepEqual(backend.requests(), ["GET /api/health", "POST /api/backend/shutdown"]);
});
