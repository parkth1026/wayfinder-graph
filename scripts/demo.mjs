import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { startMockPlatformServer } from "../acceptance/lib/write-upstream.mjs";
import { loadDemoProjects } from "../fixtures/index.mjs";
import { HubServer } from "../hub/lib/server.ts";
import { Backend } from "../server/lib/api.ts";
import { acquireDataDir, bindHubRoot } from "../server/lib/data-dir-owner.ts";
import { PRODUCT_VERSION } from "../server/lib/product.ts";
import { registerBackendEntry, writeHubRuntime } from "../server/lib/registry.ts";

process.env.WAYFINDER_CLI_READS = "0";
const root = resolve(import.meta.dirname, "..");
const tmp = join(root, "data", "tmp");
mkdirSync(tmp, { recursive: true });
const dataRoot = mkdtempSync(join(tmp, "wf-demo-"));
const hub = new HubServer({
  fixedConnections: true, dataRoot, packageRoot: root, productVersion: PRODUCT_VERSION,
  serverEntry: join(root, "server", "index.ts"), webRoot: join(root, "hub", "web"),
  log(level, message) { if (level === "error") console.error(message); },
});
const cleanup = new AsyncDisposableStack();
cleanup.defer(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3 }));
const { promise: stopped, resolve: stop } = Promise.withResolvers();
const terminal = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
terminal?.once("line", stop);
terminal?.once("SIGINT", stop);
terminal?.once("close", stop);
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function connect(snapshot) {
  const { platform, repo } = snapshot;
  const backendId = "demo-" + platform;
  const dataDir = join(dataRoot, "identities", backendId);
  const project = {
    platform, id: 1, path: repo, name: repo.split("/")[1],
    webUrl: `https://${platform}.example.com/${repo}`, membership: true, issueAccess: "readable",
  };
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "projects.json"), JSON.stringify([project]));
  const mock = await startMockPlatformServer(platform, [project], "demo", { 1: snapshot });
  cleanup.defer(() => new Promise(resolve => mock.close(resolve)));
  const token = mock.rotateToken({ id: 1, login: "demo", username: "demo", name: "Demo" });
  const baseUrl = "http://127.0.0.1:" + mock.address().port;
  const apiBase = baseUrl + (platform === "github" ? "/" : "/api/v4/");
  const owner = await acquireDataDir(dataDir);
  cleanup.defer(owner.release);
  const config = {
    backendId, trustProxy: { proxyToken: randomBytes(32).toString("base64url") },
    source: { platform, baseUrl, apiBase }, auth: { adapter: "static-token", token },
  };
  writeFileSync(join(dataDir, "backend.json"), JSON.stringify(config));
  const backend = new Backend({
    dataDir, webRoot: join(root, "web"), portOverride: 0, isolatedWriteTest: false, onShutdown: stop,
    config,
  });
  cleanup.defer(() => backend.stop());
  await backend.start();
  await owner.publish(backendId, backend.port);
  await backend.authReady;
  if (backend.authError) throw backend.authError;
  const endpoint = `http://127.0.0.1:${backend.port}/api/projects/1`;
  const sync = await fetch(endpoint + "/sync", {
    method: "POST", body: JSON.stringify({ reason: "full" }),
  });
  if (!sync.ok) throw new Error(`${repo} sync failed: ${await sync.text()}`);
  for (const issue of snapshot.issues) {
    const detail = await fetch(`${endpoint}/issues/${issue.id}?refresh=relations`);
    if (!detail.ok) throw new Error(`${repo} #${issue.id}: ${await detail.text()}`);
  }
  const { username, id } = backend.identity;
  await registerBackendEntry(dataRoot, {
    candidateKey: backendId, backendId, platform, host: backend.currentAccessContext().host,
    account: username, identityId: String(id), identityUsername: username,
    pid: process.pid, port: backend.port, dataDir, packageDir: root, productVersion: PRODUCT_VERSION,
    createdAt: new Date().toISOString(),
  });
}

try {
  cleanup.defer(() => hub.stop());
  const { port } = await hub.bind();
  const binding = await bindHubRoot(dataRoot, port);
  cleanup.defer(() => binding.close());
  writeHubRuntime(dataRoot, { port, pid: process.pid, productVersion: PRODUCT_VERSION, startedAt: new Date().toISOString() });
  for (const project of loadDemoProjects()) await connect(project);
  console.log(`Wayfinder Graph demo: http://127.0.0.1:${port}/c/demo-github/`);
  console.log("Open 管理仓库范围 and select 加入 gitlab.");
  if (terminal) console.log("Press Enter to stop. 按回车键停止演示。");
  await stopped;
} finally {
  terminal?.close();
  await cleanup.disposeAsync();
}
