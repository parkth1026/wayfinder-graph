// 桌面打开（wayfinder open）验收共享件：受控环境、异步 CLI、Git 仓库、Orca/浏览器桩与双平台模拟世界。
// 世界只由已登记 fixture 派生；Hub 与连接后端全部经正式入口（CLI 冷启 Hub → Hub 启动 server/index.ts）运行。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadIssueFixture } from "../../fixtures/index.mjs";
import { Backend } from "../../server/lib/api.ts";
import { fromFixtureDataset } from "../../server/domain/kernel.ts";
import { matchesBackend, matchesHubRoot } from "../../server/lib/data-dir-owner.ts";
import { pidAlive } from "../../server/lib/runtime.ts";
import { seedStoreFromDomainInput } from "./review-workspace.mjs";
import { startMockPlatformServer } from "./write-upstream.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const BEFORE_DESKTOP_OPEN = "31e7b0d87d878d3db37cd9687f37d64de17c86dc";
export const CLI = join(ROOT, "launcher", "wayfinder.ts");
export const ORCA_STUB = join(ROOT, "acceptance", "lib", "orca-stub.mjs");
export const REAL_ORCA = join(
  process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? ".", "AppData", "Local"),
  "Programs", "orca", "resources", "bin", "orca.exe",
);
export const EVIDENCE_DIR = join(ROOT, "data", "evidence", "desktop-open");
const TMP = join(ROOT, "data", "tmp");

// ── 已登记 fixture 派生的项目数据（零独立样本复制） ──

const ghFixture = loadIssueFixture("recorded-github-parking-agents-20261129");
const glFixture = loadIssueFixture("gitlab-unknown-blocks-incoming-open");
export const GL_IID = glFixture.issues.at(-1).id;
export const GH_IID = ghFixture.issues.find((i) => i.status === "open" && i.id !== GL_IID).id;
export const MISSING_IID = 987654;

/** 每个项目的事项标题带项目路径后缀，页面正文可区分项目。 */
export function projectData(platform, path) {
  const base = platform === "github" ? ghFixture : glFixture;
  return { ...base, issues: base.issues.map((issue) => ({ ...issue, title: `${issue.title} 〔${path}〕` })) };
}
export function issueTitle(platform, path, iid) {
  return projectData(platform, path).issues.find((i) => i.id === iid)?.title ?? null;
}

// ── 环境与进程 ──

export function tmpDir(prefix) {
  mkdirSync(TMP, { recursive: true });
  return mkdtempSync(join(TMP, prefix));
}

export function removeDir(dir) {
  for (let i = 0; i < 20; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      spawnSync(process.execPath, ["-e", "setTimeout(()=>{},150)"]);
    }
  }
}

/** 子进程环境：去掉宿主注入的 ORCA_* 与本项目开关，固定临时端口，隔离 LOCALAPPDATA。 */
export function cleanEnv(extra = {}, localAppData = TMP) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^ORCA_/i.test(k) || /^WAYFINDER_/i.test(k) || /^WF_/i.test(k) || k === "GRAPH_HUB_PORT") continue;
    env[k] = v;
  }
  const merged = { ...env, GRAPH_HUB_PORT: "0", LOCALAPPDATA: localAppData, ...extra };
  // extra 中值为 null 的键表示「不设置」（例如放开 GRAPH_HUB_PORT 走默认端口段）。
  for (const [k, v] of Object.entries(merged)) if (v == null) delete merged[k];
  return merged;
}

export function runCli(args, { cwd = ROOT, env = cleanEnv(), timeout = 60_000, entry = CLI, command = process.execPath, prefix } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, prefix ?? [entry, ...args], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    // 每行 stderr 到达测试进程的相对时间（自 spawn 前计时）。
    const marks = [];
    let pending = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => {
      stderr += c;
      pending += c;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      const at = performance.now() - started;
      for (const line of lines) if (line) marks.push({ ms: at, line });
    });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("close", (code) => {
      clearTimeout(timer);
      let json = null;
      for (const line of stdout.trim().split(/\r?\n/).reverse()) {
        try {
          json = JSON.parse(line);
          break;
        } catch {}
      }
      resolve({ code, stdout, stderr, json, marks, ms: performance.now() - started });
    });
  });
}

export function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** 新建本地 Git 仓库并配置远程（不访问网络）。 */
export function makeRepo(dir, remotes = {}) {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  for (const [name, url] of Object.entries(remotes)) git(dir, ["remote", "add", name, url]);
  return dir;
}

// ── 宿主桩 ──

export function orcaStub(dir, initial = {}) {
  mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, "orca-state.json");
  const logFile = join(dir, "orca-calls.jsonl");
  writeFileSync(stateFile, JSON.stringify({ tabs: {}, ...initial }, null, 2));
  writeFileSync(logFile, "");
  const normal = (wt) => wt.toLowerCase();
  return {
    dir,
    env: { WAYFINDER_ORCA_CLI: ORCA_STUB, WF_ORCA_STATE: stateFile, WF_ORCA_LOG: logFile, WF_REAL_ORCA: REAL_ORCA },
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    set(next) {
      writeFileSync(stateFile, JSON.stringify(next, null, 2));
    },
    setTabs(worktree, tabs, current = tabs.find((t) => t.active)?.browserPageId ?? null) {
      const s = this.state();
      s.tabs[normal(worktree)] = tabs;
      s.current = current;
      this.set(s);
    },
    tabs(worktree) {
      return this.state().tabs[normal(worktree)] ?? [];
    },
    calls: () => readFileSync(logFile, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)),
    clearCalls: () => writeFileSync(logFile, ""),
  };
}

export function browserStub(dir) {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "browser-stub.mjs");
  const log = join(dir, "browser-urls.txt");
  writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, process.argv[2] + "\\n");\n`);
  writeFileSync(log, "");
  return {
    env: { WAYFINDER_OPEN_BROWSER: script },
    urls: () => readFileSync(log, "utf8").trim().split(/\r?\n/).filter(Boolean),
  };
}

// ── 世界：数据根 + 模拟平台 + 已停的身份连接 ──

function record(platform, project, origin) {
  return {
    id: project.id, path: project.path, name: project.path.split("/").at(-1), webUrl: `${origin}/${project.path}`,
    platform, membership: true, issueAccess: "readable", snapshot: { lastSuccessAt: "2026-12-12T02:00:00Z" },
  };
}

/**
 * spec.projects: { github?: [{id, path, members?}], gitlab?: [...] }
 * spec.connections: [{ key, platform, login, id, recorded: [path] }]
 * 连接以已停状态落盘（backend.json 含 trustProxy 与 expectedIdentity），由 Hub 经正式入口启动。
 */
export async function startWorld(spec, { dataRoot = tmpDir("wf-desk-") } = {}) {
  const identities = join(dataRoot, "identities");
  mkdirSync(identities, { recursive: true });
  const mocks = {};
  const projects = { github: spec.projects?.github ?? [], gitlab: spec.projects?.gitlab ?? [] };
  const connections = spec.connections ?? [];
  const tokenOf = (c) => `tok-${c.key}-${randomBytes(4).toString("hex")}`;
  const tokens = new Map(connections.map((c) => [c.key, tokenOf(c)]));
  const actorOf = (c) => (c.platform === "github" ? { id: c.id, login: c.login, name: c.login } : { id: c.id, username: c.login, name: c.login });
  for (const platform of ["github", "gitlab"]) {
    const accounts = connections.filter((c) => c.platform === platform);
    const extra = spec.extraAccounts?.filter((a) => a.platform === platform) ?? [];
    if (!accounts.length && !projects[platform].length && !extra.length) continue;
    const list = projects[platform].map((p) => ({ ...p, name: p.path.split("/").at(-1), platform, membership: true, webUrl: "" }));
    const snapshots = Object.fromEntries(list.map((p) => [p.id, projectData(platform, p.path)]));
    const mock = await startMockPlatformServer(platform, list, "unused-" + randomBytes(6).toString("hex"), snapshots, {
      accounts: [
        ...accounts.map((c) => ({ token: tokens.get(c.key), actor: actorOf(c) })),
        ...extra.map((a) => ({ token: a.token, actor: actorOf(a) })),
      ],
    });
    mock.expiredTokens = new Set();
    mock.failIssueList = new Set();
    const origin = `http://127.0.0.1:${mock.address().port}`;
    for (const p of list) p.webUrl = `${origin}/${p.path}`;
    mocks[platform] = { srv: mock, origin, host: origin.slice(7), list };
  }
  const hostOf = (platform) => (platform === "github" ? "github.com" : mocks.gitlab.host);
  const webOf = (platform) => (platform === "github" ? "https://github.com" : mocks.gitlab.origin);
  const ids = {};
  for (const c of connections) {
    const mock = mocks[c.platform];
    const dataDir = join(identities, `${c.platform}-${c.key}`);
    mkdirSync(dataDir, { recursive: true });
    const recorded = (c.recorded ?? []).map((path) => mock.list.find((p) => p.path === path));
    writeFileSync(join(dataDir, "projects.json"), JSON.stringify(recorded.map((p) => record(c.platform, p, webOf(c.platform)))));
    const backendId = `wf-desk-${c.key}`;
    const backend = new Backend({
      dataDir,
      webRoot: join(ROOT, "web"),
      portOverride: 0,
      config: {
        backendId,
        source: { platform: c.platform, baseUrl: mock.origin, apiBase: c.platform === "github" ? `${mock.origin}/` : `${mock.origin}/api/v4/` },
        auth: { adapter: "static-token", token: tokens.get(c.key) },
      },
    });
    await backend.start();
    if (backend.authReady) await backend.authReady;
    assert.ok(backend.identity && String(backend.identity.id) === String(c.id), `连接 ${c.key} 未通过模拟身份核对`);
    for (const p of recorded) seedStoreFromDomainInput(backend.store(String(p.id)), fromFixtureDataset(projectData(c.platform, p.path)));
    await backend.stop?.();
    await new Promise((r) => (backend.server?.listening ? backend.server.close(() => r()) : r()));
    const file = join(dataDir, "backend.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    config.auth = { ...config.auth, host: hostOf(c.platform), account: c.login, expectedIdentity: { id: c.id, username: c.login } };
    config.trustProxy = { proxyToken: randomBytes(32).toString("base64url") };
    config.listen = { host: "127.0.0.1", port: 0 };
    writeFileSync(file, JSON.stringify(config, null, 2));
    rmSync(join(dataDir, "runtime.json"), { force: true });
    ids[c.key] = backendId;
  }
  const world = {
    dataRoot,
    mocks,
    ids,
    tokens,
    hostOf,
    issueUrl: (platform, path, iid) =>
      platform === "github" ? `https://github.com/${path}/issues/${iid}` : `${mocks.gitlab.origin}/${path}/-/issues/${iid}`,
    projectUrl: (platform, path) => `${webOf(platform)}/${path}`,
    remoteUrl: (platform, path) => (platform === "github" ? `git@github.com:${path}.git` : `${mocks.gitlab.origin}/${path}.git`),
    projectId: (platform, path) => mocks[platform].list.find((p) => p.path === path).id,
    upstreamCalls: () => Object.values(mocks).reduce((n, m) => n + m.srv.calls.length, 0),
    calls: (platform) => mocks[platform]?.srv.calls ?? [],
    hubPort: () => readJson(join(dataRoot, "runtime", "hub.json"))?.port ?? null,
    hubPid: () => readJson(join(dataRoot, "runtime", "hub.json"))?.pid ?? null,
    env: (extra = {}) => cleanEnv(extra, dataRoot),
    open: (args, opts = {}) => runCli(["open", ...args, "--data-root", dataRoot], { env: world.env(opts.env), cwd: opts.cwd ?? ROOT, timeout: opts.timeout }),
    localProjects: (key) => readJson(join(identities, `${connections.find((c) => c.key === key).platform}-${key}`, "projects.json")) ?? [],
    async stopProcesses() {
      await stopDataRoot(dataRoot);
    },
    async close() {
      await stopDataRoot(dataRoot);
      for (const m of Object.values(mocks)) await new Promise((r) => m.srv.close(() => r()));
      removeDir(dataRoot);
    },
  };
  return world;
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function waitDead(pid, ms = 5000) {
  const deadline = Date.now() + ms;
  while (pidAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  return !pidAlive(pid);
}

function plainDirectory(dir) {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function cleanupRecord(path) {
  try {
    return lstatSync(path).isFile() ? readJson(path) : null;
  } catch {
    return null;
  }
}

async function stopBound(record, owns, hub = false) {
  const { pid, port, exitedAt } = record ?? {};
  if (exitedAt || pid === process.pid || !Number.isInteger(port) || port < 1 || port > 65535 || !pidAlive(pid)) return;
  if (!(await owns().catch(() => false))) return;
  const api = `http://127.0.0.1:${port}/api`;
  const health = await fetch(api + (hub ? "/hub/health" : "/health"), {
    redirect: "error", signal: AbortSignal.timeout(1500),
  }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (health?.ok !== true || health.pid !== pid || (hub && health.port !== port)) return;
  if (!pidAlive(pid) || !(await owns().catch(() => false))) return;
  const response = await fetch(api + (hub ? "/hub/shutdown" : "/backend/shutdown"), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(hub ? 5000 : 3000),
  }).catch(() => null);
  if (response?.ok) await waitDead(pid);
}

export async function stopDataRoot(dataRoot) {
  const root = resolve(dataRoot);
  function localRoot() {
    if (!root.startsWith(TMP + sep)) return false;
    let dir = TMP;
    if (!plainDirectory(dir)) return false;
    for (const part of root.slice(TMP.length + 1).split(sep)) {
      dir = join(dir, part);
      if (!plainDirectory(dir)) return false;
    }
    return true;
  }
  if (!localRoot()) return;
  const runtime = join(root, "runtime");
  if (plainDirectory(runtime)) {
    const hub = cleanupRecord(join(runtime, "hub.json"));
    await stopBound(hub, async () => localRoot() && plainDirectory(runtime) &&
      matchesHubRoot(root, hub.pid, hub.port), true);
  }

  const identities = join(root, "identities");
  if (!localRoot() || !plainDirectory(identities)) return;
  const registry = cleanupRecord(join(root, "backends.json"));
  const entries = Array.isArray(registry?.backends) ? registry.backends : [];
  for (const name of readdirSync(identities)) {
    const dir = join(identities, name);
    const local = () => localRoot() && plainDirectory(identities) && plainDirectory(dir);
    if (!local()) continue;
    const rt = cleanupRecord(join(dir, "runtime.json"));
    const targets = entries.filter(entry => entry?.dataDir === dir);
    if (rt && (rt.dataDir === undefined || rt.dataDir === dir)) targets.push(rt);
    const seen = new Set();
    for (const target of targets) {
      const { backendId, pid, port } = target;
      if (typeof backendId !== "string" || !backendId || target.exitedAt) continue;
      const key = JSON.stringify([backendId, pid, port]);
      if (seen.has(key)) continue;
      seen.add(key);
      await stopBound(target, async () => local() && matchesBackend(dir, backendId, pid, port));
    }
  }
}

// ── 证据 ──

export function saveEvidence(name, value) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(EVIDENCE_DIR, name), typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

/** 标准双平台世界：GitHub Alice 已收录 hello-world；GitLab Alice 已收录 group/sub/app，Bob 未收录。 */
export const STANDARD_SPEC = {
  projects: {
    github: [
      { id: 3001, path: "octo-org/hello-world" },
      { id: 3002, path: "octo-org/side-repo" },
    ],
    gitlab: [
      { id: 2390, path: "team/sub/app" },
      { id: 2391, path: "team/other" },
    ],
  },
  connections: [
    { key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] },
    { key: "gl-alice", platform: "gitlab", login: "alice", id: 6101, recorded: ["team/sub/app"] },
  ],
};
