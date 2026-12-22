import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cpSync, linkSync, unlinkSync, mkdirSync, readdirSync, readFileSync, writeFileSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";
import { identityDirName } from "../server/lib/registry.ts";
import { generateDiagnosticsPackage } from "../server/lib/diagnose.ts";

const post = { method: "POST", body: "{}" };
const read = file => JSON.parse(readFileSync(file, "utf8"));
const save = (file, data) => writeFileSync(file, JSON.stringify(data));
function unpack(zip, startup = false) {
  const tar = (...args) => execFileSync("tar", args, { encoding: "utf8" });
  const files = tar("-tf", zip).split(/\r?\n/).filter(name => name && !name.endsWith("/"));
  const contents = Object.fromEntries(files.map(name => [name.replace(/^\.\//, ""), tar("-xOf", zip, name)]));
  assert.equal(files.length, 5);
  assert.deepEqual(Object.keys(contents).sort(), [
    "data-listing.json", "identities.json", "logs/diagnostics.log", "manifest.json", "synclog.json",
  ]);
  for (const [name, content] of Object.entries(contents)) {
    assert.doesNotMatch(content, /SENTINEL|Authorization|[a-z]:\\|u2-test-token|glpat-|proxy-secret|backend\.json|"pid"|dataDir/i, name);
    if (startup && name === "logs/diagnostics.log")
      assert.deepEqual(JSON.parse(content), { dataRoot: "***", events: [], backend: "startup failed: missing configuration" });
    else assert.doesNotMatch(content, /startup failed/, name);
  }
  const all = JSON.stringify(contents);
  assert.doesNotMatch(all, /SENTINEL|Authorization|[a-z]:\\\\|u2-test-token|glpat-|proxy-secret/i);
  return JSON.parse(contents["synclog.json"]);
}

test("offline diagnostics recognize only a recent standalone missing configuration exit", t => {
  mkdirSync(resolve("data/tmp"), { recursive: true });
  const root = mkdtempSync(resolve("data/tmp/SENTINEL-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const check = (startup = false) => {
    const result = generateDiagnosticsPackage({ dataRoot: root });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(unpack(result.zipPath, startup), {});
  };
  const fail = dir => assert.throws(() => execFileSync(process.execPath,
    [resolve("server/index.ts"), "--data-dir", dir], {
      stdio: "pipe", windowsHide: true, timeout: 15000,
    }), error => error.status === 1 && error.stderr.toString().includes("backend.json"));
  check();
  fail(root);
  check(true);
  const logs = join(root, "logs");
  const file = join(logs, readdirSync(logs)[0]);
  const original = readFileSync(file, "utf8");
  for (const text of [
    "SENTINEL Authorization: Bearer proxy-secret\n" + original,
    original.replace("缺少后端配置 ", "SENTINEL startup failed: 缺少后端配置 "),
    original.replace(root, root + "/identities/.."),
    original.replace(/^\d{4}-.*?Z/gm, new Date(Date.now() - 3600_000).toISOString()),
    original.replace(/^\d{4}-.*?Z/gm, "2000-01-01T00:00:00.000Z"),
    original + original.split("\n")[0] + "\n",
    "SENTINEL".repeat(800000) + "\n" + original,
  ]) {
    writeFileSync(file, text);
    check();
  }
  writeFileSync(file, original);
  linkSync(file, join(root, "alias"));
  check();
  unlinkSync(join(root, "alias"));
  renameSync(logs, logs + "-saved");
  symlinkSync(logs + "-saved", logs, "junction");
  check();
  unlinkSync(logs);
  renameSync(logs + "-saved", logs);
  save(join(root, "backend.json"), { token: "SENTINEL" });
  check();
  unlinkSync(join(root, "backend.json"));
  fail(root);
  check(true);
  unlinkSync(file);
  check();
  fail(join(root, "identities", "SENTINEL"));
  check();
  rmSync(join(root, "identities"), { recursive: true });
  check();
});

for (const [prefix, project, iid] of [["gh", 1001, 171], ["gl", 2390, 1]]) {
  test(prefix + " cached detail returns while comments are paused", {timeout:15000}, async t => {
    const w = await startReviewWorkspace();
    t.after(() => w.close());
    const mock = w[prefix+"Mock"];
    const backend = w[prefix+"Backend"];
    const issue = backend.store(String(project)).issue(iid);
    issue.notesFetchedAtKey = null;
    const url = w[prefix+"Base"] + "/api/projects/" + project + "/issues/" + iid;
    const [serve] = mock.listeners("request");
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    mock.off("request", serve);
    mock.on("request", async (req,res) => {
      if (/\/(comments|notes)(\?|$)/.test(req.url)) {
        held.resolve();
        await release.promise;
      }
      return serve(req,res);
    });
    const events = await fetch(w[prefix+"Base"] + "/api/events?projects=" + project, {
      headers: { Accept: "text/event-stream" }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(events.status, 200);
    let initialRevision;
    try {
      const cached = fetch(url, {signal:AbortSignal.timeout(1000)}).then(r => r.json());
      const [snapshot] = await Promise.all([cached, held.promise]);
      initialRevision = snapshot.revision;
      assert.equal(snapshot.issue.title, issue.title);
      assert.deepEqual(snapshot.issue.notes, issue.notes);
      const modern = await (await fetch(url.replace("/api/", "/api/v2/"))).json();
      assert.equal(modern.data.subResources.comments.coverage, "partial");
      assert.equal(modern.refreshHandle.status, "shared-inflight");
      if (prefix === "gh") {
        const other = await (await fetch(url.replace("/1001/", "/1002/"))).json();
        assert.equal(other.issue.project.id, 1002);
      }
    } finally { release.resolve(); }
    let text = "";
    for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      if (text.includes('"issueIid":' + iid)) break;
    }
    assert.match(text, /event: revision/);
    const refreshed = await (await fetch(url)).json();
    assert.deepEqual(refreshed.issue.notes, []);
    assert.ok(refreshed.revision > initialRevision);
    const before = mock.calls.length;
    const explicit = await fetch(url+"?refresh=notes");
    assert.equal(explicit.status,200);
    assert.ok(mock.calls.slice(before).some(c => /\/(comments|notes)$/.test(c.path)));
    const modern = await (await fetch(url.replace("/api/", "/api/v2/"))).json();
    assert.equal(modern.data.subResources.comments.coverage, "complete");
  });

  test(prefix + " package contains current sync only", async t => {
    const w = await startReviewWorkspace();
    t.after(() => w.close());
    const b = w[prefix+"Backend"];
    const base = w[prefix+"Base"];
    const root = b.dataDir;
    const sync = await fetch(base + "/api/projects/"+project+"/sync", post);
    assert.equal(sync.status,200,await sync.text());
    const bindingFile = join(root, "access-binding.json");
    const initial = read(bindingFile);
    assert.deepEqual(Object.keys(initial).sort(), ["fingerprint", "generation"]);
    assert.equal(initial.generation, b.currentAccessContext().authGeneration);
    assert.equal(initial.generation, 1);
    const { backendId, source, auth } = b.config;
    assert.equal(initial.fingerprint, createHash("sha256").update(JSON.stringify([
      backendId, source.platform, source.apiBase, b.identity.id,
      "static-token", null, null, null, auth.token,
    ])).digest("hex"));
    assert.equal((await fetch(base+"/api/auth/check",post)).status, 200);
    assert.deepEqual(read(bindingFile), initial);
    const rows = read(b.syncLog.file);
    assert.equal(rows.at(-1).projectId,String(project));
    save(b.syncLog.file, [
      ...rows.map(row => ({ ...row, extra: "proxy-secret Authorization glpat-leakedleakedleaked " + b.config.auth.token })),
      { projectId: "999", revision: 999, failed: "SENTINEL" },
    ]);
    const pkg = async () => {
      const r = await fetch(base+"/api/diagnostics/package", post);
      const data = await r.json();
      assert.equal(r.status,200,JSON.stringify(data));
      return data.zipPath;
    };
    const firstZip = await pkg();
    const archive = unpack(firstZip);
    assert.notEqual(await pkg(), firstZip);
    const foreign = {...initial, fingerprint:"0".repeat(64)};
    save(bindingFile, foreign);
    assert.deepEqual(unpack(await pkg()), {});
    save(bindingFile, initial);
    assert.deepEqual(Object.keys(archive), [String(b.identity.id)]);
    const entries = Object.values(archive).flat();
    assert.deepEqual(entries.map(e=>e.projectId),[String(project)]);
    assert.equal(entries[0].revision,rows.at(-1).revision);
    const sibling = w[prefix === "gh" ? "glBackend" : "ghBackend"];
    sibling.syncLog.append(String(project), { revision: 999, failed: "SENTINEL" });
    const logs = join(root,"logs");
    mkdirSync(logs,{recursive:true});
    writeFileSync(join(logs,"backend-today.log"),"SENTINEL Authorization: Bearer proxy-secret");
    save(join(root,"backends.json"),{backends:[{dataDir:sibling.dataDir,identityUsername:"SENTINEL"}]});
    assert.deepEqual(unpack(await pkg()), archive);

    const offline = mkdtempSync(join(root,"offline-"));
    const ctx = b.currentAccessContext();
    const dir = join(offline,"identities",identityDirName(ctx.platform,ctx.host,ctx.principalId));
    mkdirSync(dir,{recursive:true});
    for (const file of ["backend.json","access-binding.json","project-owner.json","projects.json","partitions"])
      cpSync(join(root,file),join(dir,file),{recursive:true});
    cpSync(logs,join(offline,"logs"),{recursive:true});
    const config = read(join(dir,"backend.json"));
    config.trustProxy = {proxyToken:"proxy-secret"};
    save(join(dir,"backend.json"),config);
    symlinkSync(root,join(offline,"identities","SENTINEL"),"junction");
    const diagnose = (reason) => {
      const out = execFileSync(process.execPath,[resolve("launcher/launcher.ts"),"--diagnose","--data-root",offline],{
        env:{...process.env,USERPROFILE:offline},encoding:"utf8",timeout:15000});
      if (reason) assert.match(out, reason);
      assert.match(out,/脱敏 [1-9]/);
      return Object.values(unpack(out.match(/[A-Za-z]:\\[^\r\n]+?\.zip/)[0])).flat();
    };
    assert.deepEqual(diagnose(),entries);
    const projects = join(dir,"projects.json");
    const list = read(projects);
    save(projects,list.map(p => ({...p,membership:false})));
    assert.deepEqual(diagnose(),[]);
    save(projects,list);
    config.auth.token = "SENTINEL";
    save(join(dir,"backend.json"),config);
    assert.deepEqual(diagnose(/凭据不匹配/),[]);
    config.auth.token = b.config.auth.token;
    save(join(dir,"backend.json"),config);
    const binding = join(dir,"access-binding.json");
    const active = read(binding);
    save(binding,{fingerprint:active.fingerprint,generation:active.generation});
    assert.deepEqual(diagnose(),entries);
    save(binding,{...active,generation:active.generation+1});
    assert.deepEqual(diagnose(),[]);
    save(binding,{...active,revoked:true});
    assert.deepEqual(diagnose(),[]);
    save(binding,active);
    const partition = join(dir,"partitions",basename(dirname(b.syncLog.file)));
    const system = {...config, auth:{...config.auth,adapter: prefix === "gh" ? "windows-gh" : "windows-glab"}};
    delete system.auth.token;
    save(join(dir,"backend.json"),system);
    assert.deepEqual(diagnose(/离线无法核验系统凭据/),[]);
    save(join(dir,"backend.json"),config);
    const log = join(partition,"synclog.json");
    const alias = join(offline,"alias.json");
    linkSync(log, alias);
    assert.deepEqual(diagnose(/文件不可信/),[]);
    unlinkSync(alias);
    const savedRows = read(log);
    save(log,[...savedRows,{...savedRows[0],revision:999999}]);
    assert.deepEqual(diagnose(), entries);
    save(log,savedRows);
    renameSync(partition,partition+"-untrusted");
    symlinkSync(dirname(b.syncLog.file),partition,"junction");
    assert.deepEqual(diagnose(),[]);
    w[prefix+"Mock"].deniedProject = project;
    assert.ok(!(await fetch(base + "/api/projects/"+project+"/sync",post)).ok);
    assert.deepEqual(Object.values(unpack(await pkg())).flat(),[]);
    w[prefix+"Mock"].identityMismatch = true;
    const checked = await (await fetch(base+"/api/auth/check",post)).json();
    assert.equal(checked.auth.status,"error");
    assert.equal((await fetch(base+"/api/diagnostics/package",post)).status,409);
  });
}
