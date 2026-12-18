// AC-006 目标一致性（行为 1–3、7–9、16）。路径转 ID、选 Bob（已收录）、选 Bob 后加入、首次登记后加入、取消后重新发起。
// 逐跳核对：工作树、实例、实际身份回执、项目全路径、ID 映射、地址、视图、阅读器编号与正文。
// GitHub #171 不得变成 GitLab #2，Bob 不得变成 Alice；项目主页阅读器关闭。地址全部来自正式 CLI 输出。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import {
  GH_IID,
  GL_IID,
  cleanEnv,
  issueTitle,
  makeRepo,
  orcaStub,
  projectData,
  removeDir,
  runCli,
  saveEvidence,
  startWorld,
  tmpDir,
} from "./lib/desktop-open.mjs";
import { deleteTestCredential, writeTestCredential } from "../server/lib/credentials.ts";

const VIEWPORT = { width: 1440, height: 900 };
const TIMEOUT = 30_000;
const GH_EXCERPT = "在消费仓 aes-agent";
const evidence = { hops: [] };
let browser;

const SPEC = {
  projects: {
    github: [
      { id: 3001, path: "octo-org/hello-world" },
      { id: 3002, path: "octo-org/side-repo" },
    ],
    gitlab: [
      { id: 2390, path: "team/sub/app" },
      { id: 2391, path: "team/other" },
      { id: 2392, path: "team/new-app" },
      { id: 2393, path: "team/shared" },
    ],
  },
  connections: [
    { key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] },
    { key: "gl-alice", platform: "gitlab", login: "alice", id: 6101, recorded: ["team/sub/app", "team/shared"] },
    { key: "gl-bob", platform: "gitlab", login: "bob-ops", id: 6102, recorded: ["team/other", "team/shared"] },
  ],
};
const LOGIN = Object.fromEntries(SPEC.connections.map((c) => [c.key, c]));

before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  saveEvidence("target-consistency.json", evidence);
  await browser?.close();
});

const paths = (list) => list.map((p) => p.path).sort();
const projectPosts = (requests) => requests.filter((r) => r.method === "POST" && /\/api\/projects$/.test(r.path));

async function newPage() {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const requests = [];
  context.on("request", (r) => requests.push({ method: r.method(), path: new URL(r.url()).pathname }));
  return { context, page: await context.newPage(), requests };
}

async function waitJoinDialog(page) {
  await page.waitForFunction(() => document.querySelector("#joinDialog")?.open === true, null, { timeout: TIMEOUT });
  return page.evaluate(() => ({
    focus: document.activeElement?.id ?? null,
    detail: document.querySelector("#joinDetail")?.textContent ?? "",
    path: location.pathname,
  }));
}

/**
 * 一跳的完整核对。expect: { connectionId, identityId, login, platform, host, path, projectId, iid|null }。
 * iid 为 null 表示项目主页：阅读器须关闭、地址不含 issue。
 */
async function checkHop(page, label, expect) {
  if (expect.iid != null) {
    const title = issueTitle(expect.platform, expect.path, expect.iid);
    await page.waitForFunction(
      (t) => document.querySelector("#reader")?.hasAttribute("open") && document.querySelector("#readerTitle")?.textContent?.includes(t),
      title,
      { timeout: TIMEOUT },
    );
  } else {
    await page.waitForSelector("body[data-app-ready='1']", { timeout: TIMEOUT });
    await page.waitForSelector("button[data-view='graph'][aria-pressed='true']", { state: "attached", timeout: TIMEOUT });
  }
  await page.waitForFunction((p) => document.querySelector("#repository")?.textContent === `${p} ▾`, expect.path, { timeout: TIMEOUT });
  const url = new URL(page.url());
  assert.equal(url.pathname, `/c/${expect.connectionId}/`, `${label}：连接`);
  const expectedParams = [["project", String(expect.projectId)], ["view", "graph"]];
  if (expect.iid != null) expectedParams.push(["issue", String(expect.iid)]);
  assert.deepEqual([...url.searchParams].sort(), expectedParams.sort(), `${label}：地址参数`);

  const receipt = await (await fetch(`${url.origin}/c/${expect.connectionId}/api/backend`)).json();
  assert.equal(String(receipt.identityId), String(expect.identityId), `${label}：身份回执 ID`);
  assert.equal(receipt.identity?.username, expect.login, `${label}：身份回执账号`);
  assert.equal(receipt.platform, expect.platform, `${label}：平台`);
  assert.equal(receipt.source.host, expect.host, `${label}：实例`);
  assert.equal(receipt.auth.status, "ready");

  const identity = (await page.locator("#identity").textContent()) ?? "";
  assert.ok(identity.includes(` · ${expect.host} · `), `${label}：页头实例 ${identity}`);
  assert.ok(identity.endsWith(` · ${expect.login}（经 hub）`), `${label}：页头账号 ${identity}`);

  const reader = await page.evaluate(() => ({
    open: document.querySelector("#reader")?.hasAttribute("open") ?? false,
    title: document.querySelector("#readerTitle")?.textContent ?? "",
    meta: document.querySelector("#readerMeta")?.textContent ?? "",
    body: document.querySelector("#readerBody")?.textContent ?? "",
  }));
  if (expect.iid == null) {
    assert.equal(reader.open, false, `${label}：项目主页阅读器须关闭`);
  } else {
    assert.ok(reader.title.includes(`〔${expect.path}〕`), `${label}：阅读器标题须属于 ${expect.path}：${reader.title}`);
    assert.ok(reader.meta.includes(`#${expect.iid}`) || reader.title.includes(`#${expect.iid}`), `${label}：阅读器编号 ${reader.meta}`);
    if (expect.platform === "github") assert.ok(reader.body.includes(GH_EXCERPT), `${label}：正文摘录`);
  }
  evidence.hops.push({ label, url: page.url(), identity, receipt: { identityId: receipt.identityId, username: receipt.identity?.username, host: receipt.source.host } });
}

const hop = (world, key, path, iid, projectId) => ({
  connectionId: world.ids[key],
  identityId: LOGIN[key].id,
  login: LOGIN[key].login,
  platform: LOGIN[key].platform,
  host: world.hostOf(LOGIN[key].platform),
  path,
  iid,
  projectId: projectId ?? world.projectId(LOGIN[key].platform, path),
});

for (const action of ["改选 Bob", "清除目标", "改选 Bob 后 Alice 报错"]) {
  test(`Alice 启动回执迟到：${action}，不得进入 Alice`, { timeout: TIMEOUT }, async (t) => {
    const world = await startWorld(SPEC);
    t.after(() => world.close());
    const path = "team/shared";
    const cli = await world.open([world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"]);
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "pick-connection");
    const { context, page, requests } = await newPage();
    const starts = [];
    const navigations = [];
    const alerts = [];
    page.on("dialog", async (dialog) => {
      alerts.push(dialog.message());
      await dialog.dismiss();
    });
    page.on("request", (request) => {
      if (request.isNavigationRequest()) navigations.push(new URL(request.url()).pathname);
    });
    const endpoint = "**/api/hub/connections/start";
    await page.route("**/api/hub/connections", async (route) => {
      const data = await (await route.fetch()).json();
      const bob = data.connections.find((c) => c.connectionId === world.ids["gl-bob"]);
      bob.localProjects.find((p) => p.path === path).id = world.projectId("gitlab", "team/other");
      await route.fulfill({ json: data });
    });
    const pending = new Map();
    await page.route(endpoint, async (route) => {
      const request = pending.get(route.request().postDataJSON().connectionId);
      request.arrived.resolve(route);
      await request.released.promise;
      await route.fulfill(request.reply);
    });
    async function pick(key) {
      const request = { arrived: Promise.withResolvers(), released: Promise.withResolvers() };
      pending.set(world.ids[key], request);
      await page.locator("#cards [data-act=pick]", { hasText: "@" + LOGIN[key].login }).click();
      const route = await request.arrived.promise;
      const id = route.request().postDataJSON().connectionId;
      assert.equal(id, world.ids[key]);
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      starts.push(id);
      request.reply = key === "gl-alice" && action.endsWith("报错")
        ? { status: 503, json: { error: { message: "启动失败" } } }
        : { response };
      return request.released.resolve;
    }
    try {
      await page.goto(cli.json.destinationUrl);
      const releaseAlice = await pick("gl-alice");
      if (action === "改选 Bob") {
        const alice = page.locator(`[data-card="${world.ids["gl-alice"]}"]`);
        await alice.locator("p").filter({ hasText: /运行中|启动中/ }).waitFor();
        assert.ok(await alice.locator("[data-act=pick]").isDisabled(), "轮询后 Alice 的启动请求仍未返回，不可重复发起");
        assert.ok(await page.locator("[data-act=pick]", { hasText: "@bob-ops" }).isEnabled());
      }
      const releaseBob = action.startsWith("改选 Bob") ? await pick("gl-bob") : null;
      if (!releaseBob) await page.locator("#clearTarget").click();
      const received = page.waitForResponse(endpoint);
      await releaseAlice();
      await (await received).finished();
      await page.waitForFunction((id) =>
        location.pathname !== "/" || !document.querySelector(`[data-act="pick"][data-id="${id}"]:disabled`), world.ids["gl-alice"]);
      assert.deepEqual(navigations, ["/"], "旧回执触发了跳转");
      assert.equal(new URL(page.url()).pathname, "/", "旧回执覆盖了最新选择");
      if (releaseBob) {
        assert.equal(await page.locator("#startingCard").isVisible(), true);
        await releaseBob();
        await checkHop(page, action, hop(world, "gl-bob", path, GL_IID));
      } else {
        assert.equal(await page.locator("#startingCard").isVisible(), false, "清除后仍在进入连接");
        await page.waitForSelector("#cards [data-act=start]");
        assert.equal(page.url(), new URL("/", cli.json.destinationUrl).href);
        assert.equal(await page.locator("#targetBanner").isVisible(), false);
        assert.equal(await page.locator("#originInput").inputValue(), "");
        assert.equal(await page.locator("#detectResult").isVisible(), false);
        assert.equal(await page.locator("#cards [data-act=pick]").count(), 0);
      }
      assert.ok(!navigations.includes(`/c/${world.ids["gl-alice"]}/`), JSON.stringify(navigations));
      assert.deepEqual(alerts, []);
      assert.equal(projectPosts(requests).length, 0);
      evidence.hops.push({ action, starts, navigations, final: page.url() });
    } finally {
      await context.close();
    }
  });
}

describe("已登记连接：路径转 ID、选 Bob、选 Bob 后加入、取消后重新发起", () => {
  let la;
  let world;
  let stub;
  let env;
  let repo;
  before(async () => {
    la = tmpDir("wf-tc-la-");
    world = await startWorld(SPEC, { dataRoot: join(la, "AES", "wayfinder-graph") });
    stub = orcaStub(tmpDir("wf-tc-stub-"));
    env = cleanEnv({ ...stub.env }, la);
    repo = makeRepo(tmpDir("wf-tc-repo-"), { origin: world.remoteUrl("github", "octo-org/hello-world") });
  });
  after(async () => {
    saveEvidence("target-consistency-host-calls.json", stub?.calls() ?? []);
    await world?.close();
    if (repo) removeDir(repo);
    if (la) removeDir(la);
    if (stub) removeDir(stub.dir);
  });

  test("路径转 ID：GitHub #171 与 GitLab #2 并发直达，各自身份与项目不交叉；工作区主页阅读器关闭", async () => {
    const ghUrl = world.issueUrl("github", "octo-org/hello-world", GH_IID);
    const glUrl = world.issueUrl("gitlab", "team/sub/app", GL_IID);
    const [gh, gl] = await Promise.all([ghUrl, glUrl].map((u) => runCli(["open", u, "--target", "print", "--json"], { env })));
    for (const r of [gh, gl]) {
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.json.resolution, "direct");
    }
    assert.deepEqual(
      { platform: gh.json.target.platform, host: gh.json.target.host, path: gh.json.target.projectPath, id: gh.json.target.projectId, iid: gh.json.target.iid },
      { platform: "github", host: "github.com", path: "octo-org/hello-world", id: 3001, iid: GH_IID },
    );
    assert.deepEqual(
      { platform: gl.json.target.platform, host: gl.json.target.host, path: gl.json.target.projectPath, id: gl.json.target.projectId, iid: gl.json.target.iid },
      { platform: "gitlab", host: world.hostOf("gitlab"), path: "team/sub/app", id: 2390, iid: GL_IID },
    );
    assert.equal(gh.json.connection.connectionId, world.ids["gh-alice"]);
    assert.equal(gl.json.connection.connectionId, world.ids["gl-alice"]);
    assert.equal(gh.json.hub.port, gl.json.hub.port, "同数据根同一 Hub");

    for (const [r, expect, label] of [
      [gh, hop(world, "gh-alice", "octo-org/hello-world", GH_IID), "GitHub #171"],
      [gl, hop(world, "gl-alice", "team/sub/app", GL_IID), "GitLab #2"],
    ]) {
      const { context, page } = await newPage();
      try {
        await page.goto(r.json.destinationUrl, { waitUntil: "domcontentloaded" });
        await checkHop(page, label, expect);
      } finally {
        await context.close();
      }
    }
    assert.notEqual(issueTitle("github", "octo-org/hello-world", GH_IID), issueTitle("gitlab", "team/sub/app", GL_IID));

    stub.set({ tabs: {}, current: null });
    stub.clearCalls();
    const home = await runCli(["open", "--cwd", repo, "--target", "orca", "--json"], { env });
    assert.equal(home.code, 0, home.stderr);
    assert.equal(home.json.target.kind, "project");
    assert.equal(home.json.delivery.action, "created-orca-tab");
    const creates = stub.calls().filter((c) => c.key === "tab create");
    assert.equal(creates.length, 1);
    const flag = (c, n) => c.args[c.args.indexOf(n) + 1];
    assert.equal(flag(creates[0], "--worktree").toLowerCase(), `path:${repo.toLowerCase()}`, "交付到发起工作树");
    assert.equal(flag(creates[0], "--url"), home.json.destinationUrl);
    const { context, page } = await newPage();
    try {
      await page.goto(home.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await checkHop(page, "工作区主页", hop(world, "gh-alice", "octo-org/hello-world", null));
    } finally {
      await context.close();
    }
  });

  test("选 Bob（已收录）：两账号均收录进选择页，选 Bob 直达 Bob 的项目 ID，不加入、不变成 Alice", async () => {
    const path = "team/shared";
    const before = { alice: paths(world.localProjects("gl-alice")), bob: paths(world.localProjects("gl-bob")) };
    const cli = await runCli(["open", world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"], { env });
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "pick-connection");
    assert.equal(cli.json.connection, null);
    const { context, page, requests } = await newPage();
    try {
      await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cards [data-act='pick']", { timeout: TIMEOUT });
      assert.equal(await page.locator("#targetRef").textContent(), `${path} #${GL_IID}`);
      assert.equal(await page.locator("#cards [data-act='pick']").count(), 2);
      await page.locator("#cards [data-act='pick']", { hasText: "@bob-ops" }).click();
      await checkHop(page, "选 Bob 已收录", hop(world, "gl-bob", path, GL_IID));
      assert.equal(projectPosts(requests).length, 0, "已收录项目不得加入");
      assert.equal(await page.locator("#joinDialog").evaluate((d) => d.open), false);
    } finally {
      await context.close();
    }
    assert.deepEqual(paths(world.localProjects("gl-alice")), before.alice);
    assert.deepEqual(paths(world.localProjects("gl-bob")), before.bob);
  });

  test("选 Bob 后加入：未收录项目进选择页，选 Bob 后确认加入，ID 来自 Bob 的连接，Alice 清单不变", async () => {
    const path = "team/new-app";
    const aliceBefore = paths(world.localProjects("gl-alice"));
    const bobBefore = paths(world.localProjects("gl-bob"));
    const cli = await runCli(["open", world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"], { env });
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "pick-connection");
    const { context, page, requests } = await newPage();
    try {
      await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await page.locator("#cards [data-act='pick']", { hasText: "@bob-ops" }).click();
      const dialog = await waitJoinDialog(page);
      assert.equal(dialog.path, `/c/${world.ids["gl-bob"]}/`);
      assert.equal(dialog.focus, "joinCancel");
      assert.ok(dialog.detail.includes(`${path} #${GL_IID}`) && dialog.detail.includes("@bob-ops"), dialog.detail);
      assert.ok(!dialog.detail.includes("@alice"), dialog.detail);
      await page.locator("#joinConfirm").click();
      await checkHop(page, "选 Bob 后加入", hop(world, "gl-bob", path, GL_IID, 2392));
      assert.equal(projectPosts(requests).length, 1);
      assert.ok(projectPosts(requests).every((r) => r.path.startsWith(`/c/${world.ids["gl-bob"]}/`)), "加入请求只发往 Bob 的连接");
    } finally {
      await context.close();
    }
    assert.deepEqual(paths(world.localProjects("gl-bob")), [...bobBefore, path].sort());
    assert.deepEqual(paths(world.localProjects("gl-alice")), aliceBefore);
  });

  test("取消后重新发起：取消零写入；再次发起得到相同目标，确认后路径转为 ID 3002 并打开原事项", async () => {
    const path = "octo-org/side-repo";
    const before = paths(world.localProjects("gh-alice"));
    const args = ["open", world.issueUrl("github", path, GH_IID), "--target", "print", "--json"];
    const first = await runCli(args, { env });
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.json.resolution, "confirm-add-project");
    assert.deepEqual([...new URL(first.json.destinationUrl).searchParams], [["project", path], ["view", "graph"], ["issue", String(GH_IID)]]);
    const { context, page, requests } = await newPage();
    try {
      await page.goto(first.json.destinationUrl, { waitUntil: "domcontentloaded" });
      let dialog = await waitJoinDialog(page);
      assert.ok(dialog.detail.includes(`${path} #${GH_IID}`) && dialog.detail.includes("@alice-gh"), dialog.detail);
      await page.locator("#joinCancel").click();
      await page.waitForFunction(() => !document.querySelector("#joinDialog")?.open && location.search === "");
      assert.equal(projectPosts(requests).length, 0);
      assert.deepEqual(paths(world.localProjects("gh-alice")), before);

      const again = await runCli(args, { env });
      assert.equal(again.code, 0, again.stderr);
      assert.equal(again.json.resolution, "confirm-add-project");
      assert.equal(again.json.destinationUrl, first.json.destinationUrl, "重新发起须得到相同目标");
      await page.goto(again.json.destinationUrl, { waitUntil: "domcontentloaded" });
      dialog = await waitJoinDialog(page);
      assert.equal(dialog.focus, "joinCancel");
      await page.locator("#joinConfirm").click();
      await checkHop(page, "取消后重新发起", hop(world, "gh-alice", path, GH_IID, 3002));
      assert.equal(projectPosts(requests).length, 1, "确认一次只加入一次");
    } finally {
      await context.close();
    }
    assert.deepEqual(paths(world.localProjects("gh-alice")), [...before, path].sort());
  });
});

describe("首次登记后加入：零 GitLab 连接，登记 @chen 后继续原目标", () => {
  let world;
  let cred;
  const token = `tok-chen-${randomBytes(6).toString("hex")}`;

  before(async () => {
    world = await startWorld({
      projects: { github: [{ id: 3001, path: "octo-org/hello-world" }], gitlab: [{ id: 2390, path: "team/sub/app" }, { id: 2391, path: "team/other" }] },
      connections: [{ key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] }],
      extraAccounts: [{ platform: "gitlab", login: "chen", id: 6301, token }],
    });
    cred = `glab:${world.hostOf("gitlab")}:token:chen${randomBytes(3).toString("hex")}`;
    await writeTestCredential(cred, token, "");
  });
  after(async () => {
    if (cred) await deleteTestCredential(cred).catch(() => {});
    await world?.close();
  });

  for (const operation of ["检测", "登记"]) {
    test(`清除目标后忽略迟到的${operation}回执`, { timeout: TIMEOUT }, async () => {
      const cli = await world.open([world.issueUrl("gitlab", "team/sub/app", GL_IID), "--target", "print", "--json"]);
      assert.equal(cli.json.resolution, "add-connection");
      const { context, page, requests } = await newPage();
      try {
        await page.goto(cli.json.destinationUrl);
        const detecting = operation === "检测";
        const endpoint = "**/api/hub/connections" + (detecting ? "/detect" : "");
        const arrived = Promise.withResolvers();
        const released = Promise.withResolvers();
        await page.route(endpoint, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const connectionId = world.ids["gh-alice"];
          const reply = detecting ? { response: await route.fetch() }
            : { json: { connectionId, entry: `/c/${connectionId}/`, status: "starting" } };
          arrived.resolve();
          await released.promise;
          await route.fulfill(reply);
        });
        await page.locator("#detectBtn").click();
        if (!detecting) await page.locator(`[data-act=register][data-slot='${cred}']`).click();
        await arrived.promise;
        await page.locator("#clearTarget").click();
        const received = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(endpoint.slice(2)));
        released.resolve();
        await (await received).finished();
        assert.equal(await page.locator("#originInput").inputValue(), "");
        assert.equal(await page.locator("#detectResult").innerHTML(), "");
        assert.equal(await page.locator("#startingCard").isVisible(), false);
        assert.equal(page.url(), new URL("/", cli.json.destinationUrl).href);
        assert.equal(requests.some((r) => /^\/c\//.test(r.path)), false);
        assert.equal(projectPosts(requests).length, 0);
      } finally {
        await context.close();
      }
    });
  }

  test("登记后加入：目标保持 team/sub/app #2，ID 2390 来自 @chen 的连接", async () => {
    const path = "team/sub/app";
    const host = world.hostOf("gitlab");
    const cli = await world.open([world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"]);
    assert.equal(cli.code, 0, cli.stderr);
    assert.equal(cli.json.resolution, "add-connection");
    const { context, page, requests } = await newPage();
    try {
      await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.querySelector("#addTitle")?.textContent === "添加第一个连接", null, { timeout: TIMEOUT });
      assert.equal(await page.locator("#targetRef").textContent(), `${path} #${GL_IID}`);
      await page.locator("#detectBtn").click();
      const register = page.locator(`#detectResult [data-act='register'][data-slot='${cred}']`);
      await register.waitFor({ timeout: TIMEOUT });
      await register.click();
      const dialog = await waitJoinDialog(page);
      assert.ok(dialog.detail.includes(`${path} #${GL_IID}`) && dialog.detail.includes("@chen"), dialog.detail);
      const connectionId = dialog.path.split("/")[2];
      assert.ok(connectionId && connectionId !== world.ids["gh-alice"], dialog.path);
      await page.locator("#joinConfirm").click();
      await checkHop(page, "首次登记后加入", {
        connectionId,
        identityId: 6301,
        login: "chen",
        platform: "gitlab",
        host,
        path,
        iid: GL_IID,
        projectId: 2390,
      });
      assert.equal(projectPosts(requests).length, 1);
    } finally {
      await context.close();
    }
  });
});

test("夹具正文摘录存在于 GitHub 目标事项", () => {
  assert.ok(projectData("github", "x").issues.find((i) => i.id === GH_IID).body.includes(GH_EXCERPT));
});
