import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const runtime = process.execPath;
const product = "wayfinder-graph-windows";
const json = file => JSON.parse(readFileSync(file, "utf8"));

function checkout(t, source = root) {
  const base = join(root, "data", "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "release-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  for (const path of ["LICENSE", "package.json", "package-lock.json", "tsconfig.json", "web-src", "web",
    "release", "scripts", "server", "hub", "launcher", "shared", "integrations/orca-wayfinder"]) {
    cpSync(join(source, path), join(dir, path), { recursive: true });
  }
  // Mirror the installed, locked build toolchain. Optional native packages differ by OS.
  const { packages } = json(join(source, "package-lock.json"));
  for (const [path, locked] of Object.entries(packages)) {
    if (!path.startsWith("node_modules/") || path.includes("/node_modules/")) continue;
    if (locked.optional && !existsSync(join(source, path))) continue;
    assert.equal(json(join(source, path, "package.json")).version, locked.version, path);
    cpSync(join(source, path), join(dir, path), { recursive: true });
  }
  return dir;
}

function run(cwd, args, env = {}, node = runtime) {
  const result = spawnSync(node, args, {
    cwd, env: { ...process.env, GRAPH_RELEASE_DIR: join(cwd, "dist-release"), NODE_OPTIONS: "", ...env },
    windowsHide: true, timeout: 60000, encoding: "utf8",
  });
  if (result.error) throw result.error;
  return result;
}

test("runtime below engines.node cannot publish a Windows package", t => {
  const dir = checkout(t);
  const pkg = join(dir, "package.json");
  const metadata = json(pkg);
  metadata.engines.node = ">=" + (Number(process.versions.node.split(".")[0]) + 1);
  writeFileSync(pkg, JSON.stringify(metadata));
  const result = run(dir, ["release/build.mjs"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /engines.node/);
  assert.ok(result.stderr.includes(metadata.engines.node));
  assert.ok(!existsSync(join(dir, "dist-release", product)));
});

const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const snapshot = dir => Object.fromEntries(
  readdirSync(dir).sort().map(name => [name, hash(join(dir, name))]),
);
const rebuild = dir => {
  const result = run(dir, ["scripts/build-web.mjs"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};

test("web rebuild ignores interrupted compiler output and replaces stale static files", t => {
  const dir = checkout(t);
  for (const dependency of Object.keys(json(join(dir, "package.json")).devDependencies)) {
    assert.ok(existsSync(join(dir, "node_modules", dependency, "package.json")), `缺少隔离构建依赖 ${dependency}`);
  }
  const web = join(dir, "web");
  rebuild(dir);
  const expected = snapshot(web);
  const notices=readFileSync(join(web,"THIRD-PARTY-NOTICES.txt"),"utf8");
  for (const packageName of ["lucide-react", "react-dom", "shadcn/ui", "marked"]) assert.ok(notices.includes(packageName));
  const previous = join(dir, "dist-web/web-src");
  mkdirSync(previous, { recursive: true });
  cpSync(join(web, "app.js"), join(previous, "retired.js"));
  cpSync(join(web, "styles.css"), join(web, "retired.css"));
  rebuild(dir);
  assert.deepEqual(snapshot(web), expected);
});

test("missing stylesheet preserves last complete web publication and cleans staging", t => {
  const dir = checkout(t);
  const web = join(dir, "web");
  const previous = snapshot(web);
  rmSync(join(dir, "web-src/reader.css"));
  const result = run(dir, ["scripts/build-web.mjs"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reader.css/);
  assert.deepEqual(snapshot(web), previous);
  assert.deepEqual(readdirSync(join(dir, "data/tmp")), []);
});

test("launcher rejects an invalid isolated Hub port before contacting a service", t => {
  const dir = checkout(t);
  rmSync(join(dir, "hub/hub.ts"));
  const result = run(dir, ["launcher/launcher.ts", "--data-root", join(dir, "empty"), "--no-open"],
    { GRAPH_HUB_PORT: "invalid" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /GRAPH_HUB_PORT/);
});

async function checkHub(data, result, reopen) {
  const pid = Number(result.stdout.match(/hub 启动中…\s+pid (\d+)/)?.[1]);
  assert.ok(pid > 0, result.stdout + result.stderr);
  const record = join(data, "runtime/hub.json");
  for (let i = 0; i < 100; i++) {
    if (existsSync(record) && json(record).pid === pid && json(record).phase === "ready") {
      const { port, productVersion } = json(record);
      const base = "http://127.0.0.1:" + port;
      const health = await (await fetch(base + "/api/hub/health")).json();
      assert.equal(health.pid, pid);
      try {
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.ok(result.stdout.includes(base));
        assert.equal(health.productVersion, productVersion);
        assert.match(await (await fetch(base + "/")).text(), /<html/i);
        if (reopen) {
          const second = reopen();
          assert.equal(second.status, 0);
          assert.ok(second.stdout.includes(base) && second.stdout.includes("pid " + pid));
        }
      } finally {
        const stopped = await fetch(base + "/api/hub/shutdown", { method: "POST" });
        assert.equal(stopped.status, 200);
        for (let n = 0; n < 100; n++) {
          if (!await fetch(base + "/api/hub/health").catch(() => null)) break;
          await delay(50);
        }
        assert.equal(await fetch(base + "/api/hub/health").catch(() => null), null, "owned Hub did not exit");
      }
      return;
    }
    await delay(50);
  }
  assert.fail(result.stdout + result.stderr);
}

test("launcher recovers from an earlier failed Hub without touching the default port", async t => {
  const dir = checkout(t);
  const data = join(dir, "isolated");
  mkdirSync(join(data, "runtime"), { recursive: true });
  writeFileSync(join(data, "runtime/hub.json"), JSON.stringify({ pid: -1, phase: "failed", port: 0 }));
  const result = run(dir, ["launcher/launcher.ts", "--data-root", data, "--no-open"],
    { GRAPH_HUB_PORT: "0" });
  await checkHub(data, result);
});


test("release rejects stale web JavaScript and keeps source and existing web intact", t => {
  const dir = checkout(t);
  rebuild(dir);
  const js = join(dir, "web/app.js");
  cpSync(join(dir, "web/reader.js"), js);
  const stale = hash(js);
  const result = run(dir, ["release/build.mjs"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /npm run build:web/);
  assert.equal(hash(js), stale);
  assert.ok(!existsSync(join(dir, "dist-release", product)));
});

const zip = product + "-x64.zip";
const buildRelease = dir => {
  const result = run(dir, ["release/build.mjs"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return join(dir, "dist-release");
};

test("invalid runtime entry keeps the previous package and archive together", t => {
  const dir = checkout(t);
  rebuild(dir);
  const out = join(dir, "dist-release");
  mkdirSync(join(out, product), { recursive: true });
  const old = join(out, product, "MANIFEST.json");
  cpSync(join(dir, "package.json"), old);
  cpSync(join(dir, "package-lock.json"), join(out, zip));
  const before = [hash(old), hash(join(out, zip))];
  cpSync(join(dir, "web/index.html"), join(dir, "launcher/launcher.ts"));
  const result = run(dir, ["release/build.mjs"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /launcher.ts/);
  assert.deepEqual([hash(old), hash(join(out, zip))], before);
  assert.deepEqual(readdirSync(out).sort(), [product, zip]);
});

test("same source in independent checkouts yields identical ZIP bytes and manifest", t => {
  const source = checkout(t);
  const archives = ["\n", "\r\n"].map(eol => {
    const dir = checkout(t, source);
    for (const source of ["web-src/index.html", "web-src/shell.css", "web-src/sw.js", "launcher/launcher.ts"]) {
      const file = join(dir, source);
      writeFileSync(file, readFileSync(file, "utf8").replace(/\r?\n/g, eol));
    }
    rebuild(dir);
    const out = buildRelease(dir);
    return [hash(join(out, zip)), hash(join(out, product, "MANIFEST.json"))];
  });
  assert.deepEqual(archives[0], archives[1]);
  t.diagnostic(JSON.stringify({ zipSha256: archives[0][0], manifestSha256: archives[0][1] }));
  if (process.env.GRAPH_RELEASE_ZIP) assert.equal(hash(process.env.GRAPH_RELEASE_ZIP), archives[0][0]);
});

test("manifest binds runtime and compiler to production files only", t => {
  const dir = checkout(t);
  rebuild(dir);
  cpSync(join(dir, "package.json"), join(dir, "hub/local.json"));
  const out = buildRelease(dir);
  const pkg = join(out, product);
  const manifest = json(join(pkg, "MANIFEST.json"));
  const files = manifest.files.map(item => item.path);
  assert.deepEqual(files.filter(name => /verify-|simulator|local.json/.test(name)), []);
  assert.equal(manifest.nodeRuntime, process.version);
  assert.equal(manifest.typescript, json(join(dir, "package-lock.json")).packages["node_modules/typescript"].version);
  assert.equal(manifest.productVersion, json(join(dir, "package-lock.json")).version);
  assert.equal(manifest.productVersion, json(join(dir, "package-lock.json")).packages[""].version);
  assert.equal(manifest.lockHash, hash(join(dir, "package-lock.json")));
  assert.match(manifest.webSourceHash, /^[a-f0-9]{64}$/);
  assert.equal(hash(join(pkg, "runtime/node.exe")), hash(runtime));
});

function extractPackage(t, archive = process.env.GRAPH_RELEASE_ZIP) {
  const dir = checkout(t);
  if (!archive) {
    rebuild(dir);
    archive = join(buildRelease(dir), zip);
  }
  const cwd = join(dir, "离线 解压");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "package.json"), "{}");
  cpSync(archive, join(cwd, zip));
  const system = join(process.env.SystemRoot, "System32");
  const env = { SystemRoot: process.env.SystemRoot, Path: system, GRAPH_HUB_PORT: "0",
    USERPROFILE: cwd, LOCALAPPDATA: cwd, APPDATA: cwd, HOME: cwd, TEMP: cwd, TMP: cwd };
  const exec = (exe, args, extra = {}) => {
    const result = spawnSync(join(system, exe), args, {
      cwd, env: { ...env, ...extra }, windowsHide: true, encoding: "utf8", timeout: 20000, input: "\r\n",
    });
    if (result.error) throw result.error;
    return result;
  };
  const tar = (...args) => {
    const result = exec("tar.exe", args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  tar("-xf", zip);
  const pkg = join(cwd, product);
  const manifest = json(join(pkg, "MANIFEST.json"));
  const files = readdirSync(pkg, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(pkg.length+1).replaceAll("\\", "/"));
  assert.deepEqual(files.sort(), ["MANIFEST.json", ...manifest.files.map(f => f.path)].sort());
  for (const item of manifest.files) assert.equal(hash(join(pkg, item.path)), item.sha256, item.path);
  t.diagnostic(JSON.stringify({ sha256: hash(archive), node: manifest.nodeRuntime, web: manifest.webBuildHash, files: files.length }));
  const cmd = (args, extra, data = "state") => exec("cmd.exe", ["/d", "/c", join(product, "WayfinderGraph.cmd"), "--no-open", "--data-root", data, ...args], extra);
  return { cwd, pkg, cmd, exec, tar, manifest };
}

test("Windows ZIP replaces the running Hub and backend, then reuses its own pair", {
  skip: !process.env.GRAPH_RC03_ZIP && "Set GRAPH_RC03_ZIP to the original 1.3.0 RC03 or 1.4.0-rc.1 archive",
}, async t => {
  const archive = process.env.GRAPH_RC03_ZIP;
  const baselines = [
    "b96df7ad373d5fcb6b9523fb7fee4269ff6e6d7c67968d6850737bbfe120c584", // 1.3.0 RC03
    "6716215d1d76ee0ad86d85ea3c1144504c7f3e71c4f71b97cf04bcacd2790436", // 1.4.0-rc.1
  ];
  assert.ok(baselines.includes(hash(archive)), "unrecognized previous Windows ZIP");
  const previous = extractPackage(t, archive);
  const current = extractPackage(t);
  assert.equal(current.manifest.productVersion, json(join(root, "package.json")).version);
  const data = join(previous.cwd, "state");
  const connectionId = randomUUID();
  const dir = join(data, "identities", connectionId);
  mkdirSync(dir, { recursive: true });
  const { platformApi } = await import("../fixtures/index.mjs");
  const [{ id, username, name, token }] = platformApi.generateDatasets().users;
  const source = createServer((req, res) => {
    if (req.url !== "/api/v4/user" || req.headers["private-token"] !== token)
      return res.writeHead(403).end();
    res.end(JSON.stringify({ id, username, name }));
  });
  await new Promise(done => source.listen(0, "127.0.0.1", done));
  const baseUrl = "http://127.0.0.1:" + source.address().port;
  writeFileSync(join(dir, "backend.json"), JSON.stringify({
    backendId: connectionId, source: { platform: "gitlab", baseUrl },
    auth: { adapter: "static-token", token, host: new URL(baseUrl).host,
      account: connectionId, expectedIdentity: { id, username } },
    trustProxy: { proxyToken: "rotated-by-hub" },
  }));
  let port = 0;
  let pid;
  const request = async (path, post) => {
    const response = await fetch("http://127.0.0.1:" + port + path, {
      headers: { connection: "close" },
      method: post ? "POST" : "GET", body: post && JSON.stringify(post), signal: AbortSignal.timeout(6000),
    });
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  };
  const launch = async ({ cmd, manifest }) => {
    const result = cmd([], { GRAPH_HUB_PORT: String(port) }, data);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const record = json(join(data, "runtime/hub.json"));
    assert.equal(record.phase, "ready");
    assert.ok(record.port > 0 && (!port || port === record.port));
    assert.ok(result.stdout.includes("pid " + record.pid), result.stdout);
    port = record.port;
    pid = record.pid;
    const health = await request("/api/hub/health");
    assert.equal(health.pid, pid);
    assert.equal(health.productVersion, manifest.productVersion);
    await request("/api/hub/connections/start", { connectionId });
    const deadline = Date.now() + 8000;
    for (;;) {
      const status = await request("/api/hub/connections/" + connectionId + "/status");
      if (status.status === "ready") break;
      assert.equal(status.status, "starting", JSON.stringify(status));
      assert.ok(Date.now() < deadline, "backend startup timed out");
      await delay(50);
    }
    const backend = await request("/c/" + connectionId + "/api/diagnostics");
    assert.equal(backend.identityId, String(id));
    assert.equal(backend.dataDir, dir);
    assert.equal(backend.productVersion, manifest.productVersion);
    assert.ok(backend.pid > 0);
    const pair = { version: health.productVersion, port, hub: pid, backend: backend.pid };
    t.diagnostic(JSON.stringify(pair));
    return pair;
  };
  try {
    const old = await launch(previous);
    const next = await launch(current);
    assert.notEqual(next.hub, old.hub, "launcher reused the previous Hub");
    assert.notEqual(next.backend, old.backend, "Hub reused the previous backend");
    assert.notEqual(next.version, old.version);
    assert.deepEqual(await launch(current), next);
  } finally {
    source.close();
    if (pid && (await request("/api/hub/health")).pid === pid) {
      assert.equal((await request("/api/hub/shutdown", {})).ok, true);
      for (let i = 0; i < 100; i++) {
        if (!await request("/api/hub/health").catch(() => null)) break;
        await delay(50);
      }
      assert.equal(await request("/api/hub/health").catch(() => null), null, "owned Hub did not exit");
    }
  }
});

test("offline ZIP runs from CMD, reuses its own Hub and diagnoses a failed backend", async t => {
  const { cwd, pkg, cmd, exec, tar, manifest } = extractPackage(t);
  const data = join(cwd, "state");
  await checkHub(data, cmd([]), () => cmd([]));
  const failed = exec("cmd.exe", ["/d", "/c", join(product, "WayfinderGraph-Backend.cmd"), "state"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /backend.json/);
  const result = cmd(["--diagnose"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const diagnostics = join("state", "diagnostics", readdirSync(join(data, "diagnostics"))[0]);
  assert.match(tar("-xOf", diagnostics), /startup failed/);
  assert.match(tar("-xOf", diagnostics), new RegExp(manifest.nodeRuntime.replaceAll(".", "\\.")));
  const inherited = cmd(["--help"], { NODE_OPTIONS: "--no-experimental-strip-types" });
  assert.equal(inherited.status, 0, inherited.stderr);
  assert.match(inherited.stdout, /--diagnose/);
  const verified = cmd(["--verify"]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /SHA-256 OK/);
  cpSync(join(pkg, "web/reader.js"), join(pkg, "web/app.js"));
  const mismatch = cmd(["--verify"]);
  assert.equal(mismatch.status, 2, mismatch.stdout + mismatch.stderr);
  assert.match(mismatch.stderr, /web\/app\.js/);
  rmSync(join(pkg, "web/app.js"));
  const damaged = cmd(["--help"]);
  assert.equal(damaged.status, 2, damaged.stdout + damaged.stderr);
  assert.match(damaged.stdout, /Extract the entire ZIP/);
});

test("ZIP upgrade imports once and refuses to overwrite a newer identity or its projects", async t => {
  const { platformApi } = await import("../fixtures/index.mjs");
  const { users, projects } = platformApi.generateDatasets();
  const { cwd, cmd } = extractPackage(t);
  const source = "old";
  const data = join(cwd, source, "data");
  const old = join(data, "backends", "legacy");
  const account = users[0];
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "backend.json"), JSON.stringify({
    backendId: "legacy", source: { platform: "gitlab", baseUrl: "http://127.0.0.1" },
    auth: { adapter: "static-token", expectedIdentity: { id: account.id, username: account.username } },
  }));
  writeFileSync(join(old, "projects.json"), JSON.stringify([projects[0]]));
  const migrate = () => cmd(["--import-from", source]);
  const config = join(old, "backend.json");
  const bytes = readFileSync(config);
  writeFileSync(config, bytes.subarray(0, 8));
  const invalid = migrate();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /backend.json/);
  assert.ok(!existsSync(join(data, "migrated-by-wayfinder-graph.json")));
  writeFileSync(config, bytes);
  const first = migrate();
  assert.equal(first.status, 0, first.stderr);
  const identities = join(cwd, "state", "identities");
  const current = join(identities, readdirSync(identities)[0]);
  assert.deepEqual(snapshot(current), snapshot(old));
  writeFileSync(join(current, "projects.json"), JSON.stringify([projects[1]]));
  const before = snapshot(current);
  assert.equal(migrate().status, 0);
  assert.deepEqual(snapshot(current), before);
  rmSync(join(data, "migrated-by-wayfinder-graph.json"));
  const conflict = migrate();
  assert.deepEqual(snapshot(current), before);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /保留现有/);
  assert.ok(!existsSync(join(data, "migrated-by-wayfinder-graph.json")));
});
