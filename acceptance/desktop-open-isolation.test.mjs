// AC-006 隔离分支（行为 13–16）。两工作树、两身份、两数据根交叉实跑：A 占默认端口段时 B 不读取 A 清单、不让位、不停 A。
// 旧归属、分区、缺失与损坏的身份清单不串号；未知归属不参与命中。受控宿主注入焦点转移、页关闭、地址变化、
// 保护参数不支持与并发操作，核对导航参数与调用日志：未确认时零覆盖，同请求一次交付，不同请求不丢失。
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  GH_IID,
  GL_IID,
  ROOT,
  STANDARD_SPEC,
  cleanEnv,
  makeRepo,
  orcaStub,
  readJson,
  removeDir,
  runCli,
  saveEvidence,
  startWorld,
  tmpDir,
} from "./lib/desktop-open.mjs";
import { canonicalApiBase, projectOwner } from "../server/lib/project-list.ts";
import { pidAlive } from "../server/lib/runtime.ts";
import { createWayfinderPlugin } from "../integrations/orca-wayfinder/worker.ts";

const PLUGIN_DIR = join(ROOT, "integrations", "orca-wayfinder");
const DEFAULT_PORTS = Array.from({ length: 10 }, (_, i) => 17600 + i);
const evidence = { cases: [] };

after(() => saveEvidence("isolation.json", evidence));

const health = (port) =>
  fetch(`http://127.0.0.1:${port}/api/hub/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => null);
const cards = async (port) => (await (await fetch(`http://127.0.0.1:${port}/api/hub/connections`)).json()).connections;
const runtimeOf = (world, dir) => readJson(join(world.dataRoot, "identities", dir, "runtime.json"));
const connectionAlive = (world, dir) => {
  const rt = runtimeOf(world, dir);
  return Boolean(rt?.pid && !rt.exitedAt && pidAlive(rt.pid));
};

describe("两数据根交叉：A 占默认端口段，B 独立启动", () => {
  let worldA;
  let worldB;
  let repoA;
  let repoB;
  const defaultEnv = (world) => world.env({ GRAPH_HUB_PORT: null });
  const openWith = (world, cwd) =>
    runCli(["open", "--cwd", cwd, "--target", "print", "--json", "--data-root", world.dataRoot], { env: defaultEnv(world) });

  before(async () => {
    worldA = await startWorld({
      projects: { github: [{ id: 3001, path: "octo-org/hello-world" }, { id: 3002, path: "octo-org/side-repo" }] },
      connections: [{ key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] }],
    });
    worldB = await startWorld({
      projects: { github: [{ id: 3001, path: "octo-org/hello-world" }, { id: 3002, path: "octo-org/side-repo" }] },
      connections: [{ key: "gh-bob", platform: "github", login: "bob-gh", id: 5202, recorded: ["octo-org/side-repo"] }],
    });
    repoA = makeRepo(tmpDir("wf-iso-wtA-"), { origin: worldA.remoteUrl("github", "octo-org/hello-world") });
    repoB = makeRepo(tmpDir("wf-iso-wtB-"), { origin: worldB.remoteUrl("github", "octo-org/side-repo") });
  });
  after(async () => {
    await worldA?.close();
    await worldB?.close();
    removeDir(repoA);
    removeDir(repoB);
  });

  test("A、B 各自直达本身份项目；交叉目标只进本数据根的加入确认；A 的 Hub、连接与上游不受 B 影响", async () => {
    const a = await openWith(worldA, repoA);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(a.json.resolution, "direct");
    assert.equal(a.json.connection.connectionId, worldA.ids["gh-alice"]);
    assert.equal(a.json.target.projectId, 3001);
    const portA = a.json.hub.port;
    assert.ok(DEFAULT_PORTS.includes(portA), `A 须绑定默认端口段：${portA}`);
    const pidA = worldA.hubPid();
    assert.equal((await health(portA))?.pid, pidA);
    assert.equal(connectionAlive(worldA, "github-gh-alice"), true);

    const b = await openWith(worldB, repoB);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(b.json.hub.coldStarted, true, "B 须独立冷启，不复用 A");
    const portB = b.json.hub.port;
    assert.ok(DEFAULT_PORTS.includes(portB) && portB !== portA, `B 须在默认段另占端口：${portB}`);
    assert.notEqual(worldB.hubPid(), pidA);
    assert.equal(b.json.resolution, "direct");
    assert.equal(b.json.connection.connectionId, worldB.ids["gh-bob"]);
    assert.equal(b.json.target.projectId, 3002);
    assert.equal(new URL(b.json.destinationUrl).port, String(portB));

    // 交叉：B 打开 A 的工作树，A 打开 B 的工作树，并发进行。
    const [ba, ab] = await Promise.all([openWith(worldB, repoA), openWith(worldA, repoB)]);
    assert.equal(ba.code, 0, ba.stderr);
    assert.equal(ba.json.resolution, "confirm-add-project", "B 不得命中 A 清单中的项目");
    assert.equal(ba.json.connection.connectionId, worldB.ids["gh-bob"]);
    assert.equal(ba.json.target.projectId, null);
    assert.equal(ba.json.target.projectPath, "octo-org/hello-world");
    assert.equal(new URL(ba.json.destinationUrl).port, String(portB));
    assert.equal(ab.code, 0, ab.stderr);
    assert.equal(ab.json.resolution, "confirm-add-project");
    assert.equal(ab.json.connection.connectionId, worldA.ids["gh-alice"]);
    assert.equal(ab.json.target.projectPath, "octo-org/side-repo");
    assert.equal(new URL(ab.json.destinationUrl).port, String(portA));

    // B 的 Hub 只列 B 的连接；A 未让位、未被停止，A 的上游计数不因 B 变化。
    assert.deepEqual((await cards(portB)).map((c) => c.connectionId), [worldB.ids["gh-bob"]]);
    assert.deepEqual((await cards(portA)).map((c) => c.connectionId), [worldA.ids["gh-alice"]]);
    assert.equal(worldA.hubPid(), pidA);
    assert.equal(worldA.hubPort(), portA);
    assert.equal((await health(portA))?.pid, pidA);
    assert.equal(connectionAlive(worldA, "github-gh-alice"), true, "A 的连接不得被停");
    evidence.cases.push({ case: "two-data-roots", portA, portB, cross: [ba.json.destinationUrl, ab.json.destinationUrl] });
  });
});

describe("身份清单：旧归属、分区、缺失与损坏不串号", () => {
  let world;
  const ALICE = "gitlab-gl-alice";
  const BOB = "gitlab-gl-bob";
  const dirOf = (name) => join(world.dataRoot, "identities", name);
  const ownerOf = (name) => {
    const config = JSON.parse(readFileSync(join(dirOf(name), "backend.json"), "utf8"));
    return projectOwner(config.backendId, config.source.platform, canonicalApiBase(config), String(config.auth.expectedIdentity.id));
  };
  const rec = (path) => {
    const p = world.mocks.gitlab.list.find((x) => x.path === path);
    return { id: p.id, path: p.path, name: p.path.split("/").at(-1), webUrl: p.webUrl, platform: "gitlab", membership: true, issueAccess: "readable" };
  };
  let pristine;
  const snapshot = (name) => ({
    owner: readFileSync(join(dirOf(name), "project-owner.json"), "utf8"),
    projects: readFileSync(join(dirOf(name), "projects.json"), "utf8"),
  });
  const restore = () => {
    for (const name of [ALICE, BOB]) {
      writeFileSync(join(dirOf(name), "project-owner.json"), pristine[name].owner);
      writeFileSync(join(dirOf(name), "projects.json"), pristine[name].projects);
      rmSync(join(dirOf(name), "project-lists"), { recursive: true, force: true });
    }
  };
  const writeLegacy = (name, legacyPaths, partitionPaths) => {
    writeFileSync(join(dirOf(name), "project-owner.json"), JSON.stringify({ owner: "f".repeat(64) }));
    writeFileSync(join(dirOf(name), "projects.json"), JSON.stringify(legacyPaths.map(rec)));
    mkdirSync(join(dirOf(name), "project-lists"), { recursive: true });
    writeFileSync(join(dirOf(name), "project-lists", `${ownerOf(name)}.json`), JSON.stringify(partitionPaths.map(rec)));
  };
  const open = () => world.open([world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"]);

  before(async () => {
    world = await startWorld({
      projects: STANDARD_SPEC.projects,
      connections: [
        ...STANDARD_SPEC.connections,
        { key: "gl-bob", platform: "gitlab", login: "bob-ops", id: 6102, recorded: ["team/other"] },
      ],
    });
    pristine = { [ALICE]: snapshot(ALICE), [BOB]: snapshot(BOB) };
    assert.equal(JSON.parse(pristine[BOB].owner).owner, ownerOf(BOB), "世界须以本身份归属落盘");
  });
  after(async () => {
    await world?.close();
  });

  for (const [label, mutate] of [
    ["Bob 归属记录缺失", () => rmSync(join(dirOf(BOB), "project-owner.json"))],
    ["Bob 清单损坏", () => writeFileSync(join(dirOf(BOB), "projects.json"), "{not json")],
    ...[{ id: 0 }, { id: true }, { path: "team/../app" }, { membership: "true" }].map((damage) => [
      `Bob 清单混有损坏记录 ${JSON.stringify(damage)}`,
      () => writeFileSync(join(dirOf(BOB), "projects.json"), JSON.stringify([
        rec("team/other"), { ...rec("team/sub/app"), ...damage },
      ])),
    ]),
    ["Bob 归属记录损坏", () => writeFileSync(join(dirOf(BOB), "project-owner.json"), "{\"owner\":42}")],
  ])
    test(`${label}：未知归属不参与命中，多候选进选择页，零上游、不唤醒任何连接`, async () => {
      restore();
      mutate();
      const before = world.upstreamCalls();
      const r = await open();
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.json.resolution, "pick-connection", "含未知归属时不得自动选 Alice");
      assert.equal(r.json.connection, null);
      const dest = new URL(r.json.destinationUrl);
      assert.equal(dest.pathname, "/");
      assert.equal(dest.searchParams.get("openHost"), world.hostOf("gitlab"));
      assert.equal(dest.searchParams.get("openProject"), "team/sub/app");
      assert.equal(dest.searchParams.get("openIssue"), String(GL_IID));
      const bob = (await cards(world.hubPort())).find((c) => c.connectionId === world.ids["gl-bob"]);
      assert.deepEqual(bob.localProjects, []);
      assert.equal(world.upstreamCalls(), before, "匹配阶段零上游");
      assert.equal(connectionAlive(world, ALICE), false);
      assert.equal(connectionAlive(world, BOB), false);
      evidence.cases.push({ case: label, resolution: r.json.resolution });
    });

  test("Bob 旧归属清单含目标、分区清单不含：旧记录不计入 Bob，Alice 唯一命中直达", async () => {
    restore();
    writeLegacy(BOB, ["team/sub/app", "team/other"], ["team/other"]);
    const bob = (await cards(world.hubPort())).find((c) => c.connectionId === world.ids["gl-bob"]);
    assert.deepEqual(bob.localProjects, [{ id: 2391, path: "team/other" }], "只读本身份分区");
    const r = await open();
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.resolution, "direct");
    assert.equal(r.json.connection.connectionId, world.ids["gl-alice"]);
    assert.equal(r.json.target.projectId, 2390);
    assert.equal(connectionAlive(world, BOB), false, "Bob 不得被唤醒");
    evidence.cases.push({ case: "bob-legacy", destinationUrl: r.json.destinationUrl });
  });

  test("Alice 主清单属旧身份、分区含目标：命中来自 Alice 分区，ID 经 Alice 连接复核", async () => {
    restore();
    writeLegacy(ALICE, ["team/other"], ["team/sub/app"]);
    const alice = (await cards(world.hubPort())).find((c) => c.connectionId === world.ids["gl-alice"]);
    assert.deepEqual(alice.localProjects, [{ id: 2390, path: "team/sub/app" }]);
    const r = await open();
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.resolution, "direct");
    assert.equal(r.json.connection.connectionId, world.ids["gl-alice"]);
    assert.equal(r.json.target.projectId, 2390);
    assert.equal(new URL(r.json.destinationUrl).searchParams.get("issue"), String(GL_IID));
    assert.equal(connectionAlive(world, BOB), false);
    evidence.cases.push({ case: "alice-partition", destinationUrl: r.json.destinationUrl });
  });
});

describe("受控宿主：焦点转移、页关闭、地址变化、保护参数不支持与并发", () => {
  let la;
  let world;
  let repo;
  let repoGl;
  let stub;
  let env;
  const ghIssue = () => world.issueUrl("github", "octo-org/hello-world", GH_IID);
  const notes = { browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: false };
  const wt = (dir) => dir.toLowerCase();
  const navigations = () => stub.calls().filter((c) => c.key === "goto" || c.key === "tab create" || c.key === "tab switch");
  const flagOf = (call, name) => call.args[call.args.indexOf(name) + 1];

  function reset(extra = {}) {
    stub.set({
      tabs: { [wt(repo)]: [{ browserPageId: "page-1", url: ghIssue(), title: "issue", active: true }, { ...notes }] },
      current: "page-1",
      ...extra,
    });
    stub.clearCalls();
  }
  const page = (id, dir = repo) => stub.tabs(dir).find((t) => t.browserPageId === id);
  const orcaOpen = (args) => runCli(["open", ...args, "--cwd", repo, "--target", "orca", "--json"], { env });

  function fakeHost(workspacePath) {
    const h = { calls: [], commands: new Map(), api: null };
    h.api = {
      commands: { register: (id, handler) => h.commands.set(id, handler) },
      events: { on: () => {} },
      host: {
        call: async (method, params) => {
          h.calls.push({ method, params });
          if (method === "workspace.readContext") return { workspaceId: "ws-1" };
          if (method === "workspace.list") return { workspaces: [{ id: "ws-1", path: workspacePath, hostId: "local" }] };
          return {};
        },
      },
      log: () => {},
    };
    return h;
  }

  before(async () => {
    la = tmpDir("wf-iso-la-");
    world = await startWorld(STANDARD_SPEC, { dataRoot: join(la, "AES", "wayfinder-graph") });
    repo = makeRepo(tmpDir("wf-iso-repo-"), { origin: world.remoteUrl("github", "octo-org/hello-world") });
    repoGl = makeRepo(tmpDir("wf-iso-repo-gl-"), { origin: world.remoteUrl("gitlab", "team/sub/app") });
    stub = orcaStub(tmpDir("wf-iso-stub-"));
    env = cleanEnv({ ...stub.env }, la);
  });
  after(async () => {
    saveEvidence("isolation-host-calls.json", stub?.calls() ?? []);
    await world?.close();
    removeDir(repo);
    removeDir(repoGl);
    removeDir(la);
    if (stub) removeDir(stub.dir);
  });

  test("同数据根并发冷启：只有一个有效 Hub，每个连接只启动一次，三个请求都交付", async () => {
    const gh = ["open", ghIssue(), "--target", "print", "--json"];
    const gl = ["open", world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"];
    const runs = await Promise.all([gh, gh, gl].map((args) => runCli(args, { env })));
    for (const r of runs) assert.equal(r.code, 0, r.stderr);
    const ports = new Set(runs.map((r) => r.json.hub.port));
    assert.equal(ports.size, 1, "三个请求须落在同一 Hub");
    assert.equal(runs.filter((r) => r.json.hub.coldStarted).length, 1, "只有一个请求冷启 Hub");
    assert.equal((await health([...ports][0]))?.pid, world.hubPid());
    assert.equal(runs.slice(0, 2).filter((r) => r.json.connection.startedNow).length, 1, "同一连接只启动一次");
    assert.equal(runs[2].json.connection.connectionId, world.ids["gl-alice"]);
    assert.equal(runs[2].json.target.platform, "gitlab");
    assert.equal(runs[0].json.target.platform, "github");
    assert.equal(runs[0].json.destinationUrl, runs[1].json.destinationUrl);
    evidence.cases.push({ case: "concurrent-cold", port: [...ports][0] });
  });

  test("焦点转移：导航前重核发现原页失焦，停止且零覆盖，不改为新建", async () => {
    reset({ mutations: [{ before: "tab list", nth: 2, op: "blur", pageId: "page-1" }] });
    const r = await orcaOpen([ghIssue()]);
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, "ORCA_CLI_FAILED");
    assert.equal(r.json.error.message, "当前页面已变化，请重新选择目标。");
    assert.equal(r.json.error.candidates, null, "调用方已持有地址时不另给候选");
    assert.deepEqual(navigations(), [], "未确认时不得导航或新建");
    assert.equal(page("page-1").url, ghIssue());
    assert.equal(page("page-2").url, notes.url);
  });

  test("页关闭：智能入口停止并给出原目标候选，不新建、不碰其他页", async () => {
    reset({ mutations: [{ before: "tab list", nth: 2, op: "close", pageId: "page-1" }] });
    const r = await orcaOpen(["--intent", "smart"]);
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, "ORCA_CLI_FAILED");
    assert.equal(r.json.error.message, "当前页面已变化，请重新选择目标。");
    assert.deepEqual(r.json.error.candidates, [ghIssue()]);
    assert.deepEqual(navigations(), []);
    assert.deepEqual(stub.tabs(repo).map((t) => t.browserPageId), ["page-2"]);
    assert.equal(page("page-2").url, notes.url);
  });

  test("地址变化：受保护跳转被宿主拒绝，原页保留新地址，只发一次导航", async () => {
    const moved = `${ghIssue()}#note_77`;
    reset({ mutations: [{ before: "goto", nth: 1, op: "setUrl", pageId: "page-1", url: moved }] });
    const r = await orcaOpen([ghIssue()]);
    assert.equal(r.code, 1);
    assert.equal(r.json.error.message, "当前页面已变化，请重新选择目标。");
    const nav = navigations();
    assert.deepEqual(nav.map((c) => c.key), ["goto"], "不得重发或改为新建");
    assert.equal(flagOf(nav[0], "--page"), "page-1");
    assert.equal(flagOf(nav[0], "--expect-url"), ghIssue());
    assert.equal(flagOf(nav[0], "--worktree").toLowerCase(), `path:${wt(repo)}`);
    assert.equal(page("page-1").url, moved, "原页不得被覆盖");
    assert.equal(page("page-1").history, undefined);
  });

  test("保护参数不支持：停止并提示，不降级为无保护跳转", async () => {
    reset({ gotoUnsupported: true });
    const r = await orcaOpen([ghIssue()]);
    assert.equal(r.code, 1);
    assert.equal(r.json.error.code, "ORCA_CLI_FAILED");
    assert.equal(r.json.error.message, "当前 Orca 不支持受保护的页面跳转，已停止。");
    const nav = navigations();
    assert.equal(nav.length, 1);
    assert.ok(nav[0].args.includes("--expect-url"), "唯一一次导航须携带保护参数");
    assert.equal(page("page-1").url, ghIssue());
  });

  test("并发：同一工作树同一请求合并为一次交付，另一工作树的请求不丢失、不互相覆盖", async () => {
    stub.set({
      tabs: { [wt(repo)]: [{ ...notes, active: true }], [wt(repoGl)]: [{ ...notes, browserPageId: "page-5", active: true }] },
      current: "page-2",
    });
    stub.clearCalls();
    const hostA = fakeHost(repo);
    const hostB = fakeHost(repoGl);
    createWayfinderPlugin(hostA.api, { pluginDir: PLUGIN_DIR, env });
    createWayfinderPlugin(hostB.api, { pluginDir: PLUGIN_DIR, env });
    const openA = hostA.commands.get("wayfinder.openWorkspace");
    const openB = hostB.commands.get("wayfinder.openWorkspace");
    const [a1, a2, b1] = await Promise.all([openA(), openA(), openB()]);
    assert.equal(a1, "已打开 当前项目 · hello-world");
    assert.equal(a2, a1);
    assert.equal(b1, "已打开 当前项目 · app");
    const creates = stub.calls().filter((c) => c.key === "tab create");
    assert.equal(creates.length, 2, "每个工作树恰好交付一次");
    assert.deepEqual(new Set(creates.map((c) => flagOf(c, "--worktree").toLowerCase())), new Set([`path:${wt(repo)}`, `path:${wt(repoGl)}`]));
    const hub = `http://127.0.0.1:${world.hubPort()}`;
    const createdA = stub.tabs(repo).filter((t) => t.browserPageId !== "page-2");
    const createdB = stub.tabs(repoGl).filter((t) => t.browserPageId !== "page-5");
    assert.deepEqual(createdA.map((t) => t.url), [`${hub}/c/${world.ids["gh-alice"]}/?project=3001&view=graph`]);
    assert.deepEqual(createdB.map((t) => t.url), [`${hub}/c/${world.ids["gl-alice"]}/?project=2390&view=graph`]);
    assert.equal(stub.tabs(repo).find((t) => t.browserPageId === "page-2").url, notes.url);
    assert.equal(stub.tabs(repoGl).find((t) => t.browserPageId === "page-5").url, notes.url);
    const openingA = hostA.calls.filter((c) => c.method === "statusBar.update" && c.params.text === "✦ Wayfinder · 正在打开…");
    assert.equal(openingA.length, 1, "合并的请求只显示一次「正在打开…」");
    evidence.cases.push({ case: "concurrent-host", creates: creates.map((c) => c.args) });
  });
});
