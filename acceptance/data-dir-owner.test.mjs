import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, globSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { cleanEnv, removeDir, tmpDir, startWorld, STANDARD_SPEC, ROOT, GL_IID, GH_IID, readJson, runCli } from "./lib/desktop-open.mjs";
import { pidAlive } from "../server/lib/runtime.ts";
import { identityDirName } from "../server/lib/registry.ts";

const github = ["github", "octo-org/hello-world", GH_IID];
const gitlab = ["gitlab", "team/sub/app", GL_IID];
for (const [target, otherTarget, name] of [[github, gitlab, "github-gh-alice"], [gitlab, github, "gitlab-gl-alice"]]) {
  test(target[0] + " 同一物理目录只允许一个后端写入，Hub 冲突不接管或重启", async t => {
    const world = await startWorld(STANDARD_SPEC);
    const env = world.env({ WAYFINDER_REMOTE_WRITES: "0", WAYFINDER_CLI_READS: "0" });
    const active = new Set();
    t.after(async () => {
      for (const child of active) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
      await world.close();
    });
    async function launch(dir) {
      const child = spawn(process.execPath, [join(ROOT, "server/index.ts"), "--data-dir", dir, "--port", "0"],
        { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
      active.add(child);
      child.once("exit", () => active.delete(child));
      let output = "";
      child.stdout.setEncoding("utf8");
      const started = new Promise(resolve => child.stdout.on("data", chunk => {
        output += chunk;
        const match = output.match(/地址: (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      }));
      const url = await Promise.race([started, once(child, "close", { signal: AbortSignal.timeout(5000) }).then(() => null)]);
      const api = async (path, body) => {
        const response = await fetch(url + "/api/" + path, { signal: AbortSignal.timeout(5000),
          ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
        assert.equal(response.status, 200, path);
        return response.json();
      };
      return { child, url, api };
    }
    const open = (platform, path, iid) => world.open([world.issueUrl(platform, path, iid), "--target", "print", "--json"], { env });
    assert.equal((await open(...otherTarget)).code, 0);
    const dir = join(world.dataRoot, "identities", name);
    const alias = join(world.dataRoot, "alias");
    symlinkSync(dir, alias, "junction");
    const owner = await launch(dir);
    assert.ok(owner.url);
    assert.equal((await owner.api("auth/check", {})).auth.status, "ready");
    const root = "v2/projects/" + world.projectId(target[0], target[1]) + "/";
    const expectedAccess = (await owner.api(root + "operations")).accessContext;
    const title = loadIssueFixture("recorded-github-parking-agents-20261129").issues[0].title;
    const clientRequestId = crypto.randomUUID();
    await owner.api(root + "commands", { expectedAccess, clientRequestId, saveAsDraftOnly: true,
      action: "create-issue", payload: { title, body: title } });
    const snapshot = () => ["backend.json", "runtime.json", ...globSync("**/operations.json", { cwd: dir }).sort()]
      .map(file => [file, createHash("sha256").update(readFileSync(join(dir, file))).digest("hex")]);
    const before = snapshot();
    assert.ok(before.length >= 3);
    const entry = join(ROOT, "server/index.ts");
    assert.equal((await runCli(["--data-dir", dir, "--help"], { entry, env })).code, 0);
    const probe = await runCli(["--data-dir", dir, "--probe-identity"], { entry, env });
    assert.equal(probe.code, 2);
    assert.match(probe.stdout, /__PROBE__.*bad-args/);
    for (const path of [dir, alias, dir.toUpperCase()]) {
      const other = await launch(path);
      assert.equal(other.url, null);
      assert.equal(other.child.exitCode, 1);
      assert.deepEqual(snapshot(), before);
    }
    const result = await open(...target);
    assert.notEqual(result.code, 0);
    assert.equal(result.json.error.code, "CONNECTION_START_FAILED");
    const id = readJson(join(dir, "backend.json")).backendId;
    const statusUrl = "http://127.0.0.1:" + world.hubPort() + "/api/hub/connections/" + id + "/status";
    const status = await (await fetch(statusUrl, { signal: AbortSignal.timeout(5000) })).json();
    assert.equal(status.error.code, "STALE_BACKEND");
    assert.equal(status.supervision, undefined);
    assert.deepEqual(snapshot(), before);
    assert.equal((await owner.api("health")).pid, owner.child.pid);
    assert.equal((await owner.api("auth/check", {})).auth.status, "ready");
    if (target === gitlab) {
      const { auth, source } = readJson(join(dir, "backend.json"));
      const host = world.hostOf("gitlab");
      assert.equal(new URL(source.apiBase).hostname, "127.0.0.1");
      const slot = "glab:" + host + ":token:" + auth.account;
      const primary = identityDirName("gitlab", host, auth.expectedIdentity.id);
      symlinkSync(dir, join(world.dataRoot, "identities", primary), "junction");
      writeFileSync(join(world.dataRoot, "slots.json"), JSON.stringify({ [slot]: auth.token }));
      writeFileSync(join(world.dataRoot, "runtime/identity-cache.json"), JSON.stringify({ origins: { [host]: source } }));
      const launcher = await runCli(["--data-root", world.dataRoot, "--no-open", "--slot-prefix", slot, "--candidate", "1"], {
        entry: join(ROOT, "launcher/launcher.ts"),
        env: { ...env, TEMP: world.dataRoot, NODE_OPTIONS: '--require "' + join(ROOT, "hub/simulate-credentials.cjs").replaceAll("\\", "/") + '"' },
      });
      assert.equal(launcher.code, 1);
      assert.match(launcher.stderr, /无法独占数据目录/);
      assert.deepEqual(snapshot(), before);
    }
    const killed = once(owner.child, "exit");
    owner.child.kill();
    await killed;
    const next = await launch(dir);
    assert.ok(next.url);
    assert.equal((await next.api("backend")).auth.status, "ready");
    assert.deepEqual((await next.api(root + "operations")).operations.map(op => op.clientRequestId), [clientRequestId]);
    const stopped = once(next.child, "exit", { signal: AbortSignal.timeout(5000) });
    await next.api("backend/shutdown", {});
    assert.equal((await stopped)[0], 0);
    const afterShutdown = snapshot();
    const obsolete = spawn(process.execPath, [join(ROOT, "server/index.ts"), "--data-dir", dir, "--port", "0"], {
      windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...env, WAYFINDER_START_CONFIG_SHA256: "0".repeat(64) },
    });
    active.add(obsolete);
    obsolete.once("exit", () => active.delete(obsolete));
    const closed = once(obsolete, "close", { signal: AbortSignal.timeout(5000) });
    const [message] = await once(obsolete, "message", { signal: AbortSignal.timeout(5000) });
    assert.equal(message, "directory-conflict");
    assert.equal((await closed)[0], 1);
    assert.deepEqual(snapshot(), afterShutdown);
    assert.equal((await open(...target)).code, 0);
    assert.equal(world.calls(target[0]).filter(call => call.method === "POST").length, 0);
  });
}

for (const [target, key] of [[github, "gh-alice"], [gitlab, "gl-alice"]]) {
  test(target[0] + " 复制登记、目录联接或迁入运行记录均不能跨根接管或停机", async t => {
    const world = await startWorld(STANDARD_SPEC);
    t.after(() => world.close());
    const opened = await world.open([world.issueUrl(...target), "--target", "print", "--json"]);
    assert.equal(opened.code, 0, opened.stderr);
    const id = world.ids[key];
    const entry = readJson(join(world.dataRoot, "backends.json")).backends.find(b => b.backendId === id);
    const request = (port, path, body) => fetch("http://127.0.0.1:" + port + path, {
      redirect: "error", signal: AbortSignal.timeout(6000),
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    }).then(response => response.json());
    for (const mode of ["copied", "junction", "relocated"]) {
      const root = tmpDir("foreign-backend-");
      t.after(() => removeDir(root));
      const dataDir = mode === "copied" ? entry.dataDir : join(root, "identities", target[0] + "-" + key);
      mkdirSync(join(root, "identities"));
      if (mode === "junction") symlinkSync(entry.dataDir, dataDir, "junction");
      if (mode === "relocated") {
        mkdirSync(dataDir);
        for (const name of ["backend.json", "runtime.json"])
          copyFileSync(join(entry.dataDir, name), join(dataDir, name));
      }
      const record = { ...entry, dataDir };
      const save = () => writeFileSync(join(root, "backends.json"), JSON.stringify({ backends: [record] }));
      save();
      const launched = await runCli(["--data-root", root, "--no-open"], {
        entry: join(ROOT, "launcher/launcher.ts"), env: cleanEnv({}, root),
      });
      assert.equal(launched.code, 0, launched.stderr);
      const { port, pid } = readJson(join(root, "runtime/hub.json"));
      const api = (path, body) => request(port, "/api/hub/" + path, body);
      assert.equal((await api("health")).pid, pid);
      try {
        const status = await api("connections/" + id + "/status");
        assert.equal(status.status ?? status.error.code, mode === "relocated" ? "start-failed" : "UNKNOWN_CONNECTION");
        assert.equal(status.supervision, undefined);
        assert.equal((await api("connections")).connections.some(c => c.running), false);
        const proxy = await request(port, "/c/" + id + "/api/health");
        assert.equal(proxy.error.code, mode === "relocated" ? "BACKEND_UNREACHABLE" : "DIRECT_ONLY");
        if (mode === "relocated") {
          record.productVersion = "0.0.1";
          save();
          assert.equal((await api("connections/start", { connectionId: id })).error.code, "STALE_BACKEND");
        }
      } finally {
        assert.deepEqual((await api("shutdown", {})).stopping, []);
      }
      assert.equal((await request(entry.port, "/api/health")).pid, entry.pid);
    }
    const { port } = readJson(join(world.dataRoot, "runtime/hub.json"));
    const result = await request(port, "/api/hub/shutdown", {});
    assert.deepEqual(result.stopping, [id]);
    assert.equal(result.ok, true);
    assert.equal(pidAlive(entry.pid), false);
  });
}
