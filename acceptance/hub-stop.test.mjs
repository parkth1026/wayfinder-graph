import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { startMockPlatformServer } from "./lib/write-upstream.mjs";

test("Windows ZIP 无参停止只作用于本根已就绪的 Hub 和后端", { skip: process.platform !== "win32" }, async t => {
  const tmp = resolve("data/tmp");
  mkdirSync(tmp, { recursive: true });
  const base = mkdtempSync(join(tmp, "停止 测试-"));
  const pkg = join(base, "wayfinder-graph-windows");
  const second = join(base, "另一个 [安装] 目录");
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
    }
    assert.equal(dirname(realpathSync(base)), realpathSync(tmp));
    rmSync(base, { recursive: true });
  });
  const system = join(process.env.SystemRoot, "System32");
  const env = name => ({
    SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    GRAPH_HUB_PORT: "0", Path: system + ";" + join(system, "WindowsPowerShell/v1.0"),
    LOCALAPPDATA: join(base, name), APPDATA: base, USERPROFILE: base, TEMP: base, TMP: base,
    WAYFINDER_REMOTE_WRITES: "0", WAYFINDER_CLI_READS: "0",
  });
  mkdirSync(second);
  for (const cwd of [base, second]) {
    execFileSync(join(system, "tar.exe"), ["-xf", resolve(process.env.GRAPH_RELEASE_ZIP)], {
      cwd, windowsHide: true, env: env("A"),
    });
  }
  const root = name => join(base, name, "AES/wayfinder-graph");
  const record = name => join(root(name), "runtime/hub.json");
  const registry = name => join(root(name), "backends.json");
  const write = (file, data) => writeFileSync(file, JSON.stringify(data));
  const read = file => JSON.parse(readFileSync(file, "utf8"));
  const options = name => ({ cwd: pkg, env: env(name), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const stop = (name, ...args) => stopFrom(pkg, name, ...args);
  async function stopFrom(cwd, name, ...args) {
    const cmd = spawn(process.env.ComSpec, ["/d", "/c", "Stop-WayfinderGraph.cmd", ...args], { ...options(name), cwd });
    children.push(cmd);
    cmd.stdout.resume();
    const [code] = await once(cmd, "close", { signal: AbortSignal.timeout(15000) });
    assert.equal(code, 0);
  }
  async function launch(entry, args, pattern) {
    const child = spawn(join(pkg, "runtime/node.exe"), [join(pkg, entry), ...args], options("A"));
    children.push(child);
    let output = "";
    child.stdout.setEncoding("utf8");
    const ready = new Promise(resolve => child.stdout.on("data", chunk => {
      output += chunk;
      if (pattern.test(output)) resolve(child);
    }));
    return Promise.race([ready, once(child, "exit", { signal: AbortSignal.timeout(8000) })
      .then(() => assert.fail("进程在就绪前退出"))]);
  }
  const health = async (entry, path) => {
    const result = await fetch("http://127.0.0.1:" + entry.port + "/api/" + path, { signal: AbortSignal.timeout(2000) });
    assert.equal((await result.json()).pid, entry.pid);
  };
  const hub = await launch("hub/hub.ts", ["--port", "0", "--data-root", root("A")], /127\.0\.0\.1:/);
  const live = read(record("A"));
  assert.equal(live.pid, hub.pid);
  await health(live, "hub/health");
  mkdirSync(join(root("B"), "runtime"), { recursive: true });
  await stop("B");
  copyFileSync(record("A"), record("B"));
  await stop("B");
  await health(live, "hub/health");

  const calls = [];
  const listener = createServer((req, res) => {
    calls.push(req.url);
    res.end(JSON.stringify({ ok: true, pid: process.pid }));
  });
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  t.after(() => listener.close());
  const port = listener.address().port;
  for (const patch of [{ phase: "starting" }, { pid: process.pid }, { port },
    { pid: process.pid, port }, { port: port + "/redirect?" }, { port: String(live.port) }]) {
    write(record("A"), { ...live, ...patch });
    await stop("A");
    assert.deepEqual(calls, []);
    await health(live, "hub/health");
  }
  write(record("A"), live);

  const token = crypto.randomUUID();
  const upstream = await startMockPlatformServer("gitlab", [], token, {
    1: loadIssueFixture("gitlab-unknown-blocks-incoming-open"),
  });
  t.after(() => upstream.close());
  const dataDir = join(root("A"), "identities/gitlab-local-1");
  mkdirSync(dataDir, { recursive: true });
  const backendId = "wayfinder-graph-gitlab-local-1";
  write(join(dataDir, "backend.json"), {
    backendId, source: { platform: "gitlab", baseUrl: "http://127.0.0.1:" + upstream.address().port },
    auth: { adapter: "static-token", token }, listen: { host: "127.0.0.1", port: 0 },
  });
  const startBackend = () => launch("server/index.ts", ["--data-dir", dataDir, "--port", "0",
    "--web-root", join(pkg, "web")], /地址: http:/);
  const backend = await startBackend();
  const entry = { ...read(join(dataDir, "runtime.json")), dataDir };
  assert.equal(entry.pid, backend.pid);
  await health(entry, "health");
  write(registry("A"), { backends: [entry] });
  copyFileSync(registry("A"), registry("B"));
  await stop("B");
  await health(entry, "health");
  const otherDir = join(root("B"), "identities/gitlab-local-1");
  mkdirSync(otherDir, { recursive: true });
  copyFileSync(join(dataDir, "runtime.json"), join(otherDir, "runtime.json"));
  write(registry("B"), { backends: [{ ...entry, dataDir: otherDir }] });
  await stop("B");
  await health(entry, "health");
  write(registry("A"), { backends: [{ ...entry, port: String(entry.port) }] });
  await stop("A");
  await health(entry, "health");
  await health(live, "hub/health");
  write(registry("A"), { backends: [{ ...entry, pid: process.pid, port }] });
  await stop("A");
  assert.deepEqual(calls, []);
  await health(live, "hub/health");
  write(registry("A"), { backends: [entry] });
  const exited = [hub, backend].map(child => once(child, "exit", { signal: AbortSignal.timeout(15000) }));
  await stop("A");
  for (const [code] of await Promise.all(exited)) assert.equal(code, 0);
  await stop("A");
  const owned = await launch("hub/hub.ts", ["--data-root", root("A"), "--owned-only"], /127\.0\.0\.1:/);
  const current = read(record("A"));
  assert.equal(current.pid, owned.pid);
  write(record("A"), { ...current, pid: live.pid });
  await stop("A");
  await health(current, "hub/health");
  write(record("A"), current);
  const target = await startBackend();
  const direct = read(join(dataDir, "runtime.json"));
  assert.equal(direct.pid, target.pid);
  const done = once(target, "exit", { signal: AbortSignal.timeout(15000) });
  await stop("A", String(direct.port));
  assert.equal((await done)[0], 0);
  await health(current, "hub/health");
  const stopped = once(owned, "exit", { signal: AbortSignal.timeout(15000) });
  await stop("A");
  assert.equal((await stopped)[0], 0);

  const standalone = await startBackend();
  const standaloneEntry = { ...read(join(dataDir, "runtime.json")), dataDir };
  assert.equal(standaloneEntry.pid, standalone.pid);
  write(registry("A"), { backends: [standaloneEntry] });
  const finished = once(standalone, "exit", { signal: AbortSignal.timeout(15000) });
  await stop("A");
  assert.equal((await finished)[0], 0);
  const other = join(second, "wayfinder-graph-windows");
  const anotherHub = await launch("hub/hub.ts", ["--port", "0", "--data-root", root("A")], /127\.0\.0\.1:/);
  const anotherBackend = await startBackend();
  const active = read(record("A"));
  const running = { ...read(join(dataDir, "runtime.json")), dataDir };
  assert.equal(active.pid, anotherHub.pid);
  assert.equal(running.pid, anotherBackend.pid);
  write(registry("A"), { backends: [running] });
  copyFileSync(record("A"), record("B"));
  copyFileSync(registry("A"), registry("B"));
  await stopFrom(other, "B");
  await health(active, "hub/health");
  await health(running, "health");
  const handler = join(pkg, "server/lib/api.ts");
  const original = readFileSync(handler);
  writeFileSync(handler, Buffer.concat([original, Buffer.from("\n")]));
  await stopFrom(other, "A");
  await health(active, "hub/health");
  await health(running, "health");
  writeFileSync(handler, original);
  const closed = Promise.all([anotherHub, anotherBackend].map(child =>
    once(child, "exit", { signal: AbortSignal.timeout(15000) })));
  await stopFrom(other, "A");
  for (const [code] of await closed) assert.equal(code, 0);
  assert.deepEqual(calls, []);
});
