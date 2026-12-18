// AC-003：Playwright 双视口逐次验证工作区主页、原页进入并后退、单连接未收录的确认与取消、
// 双账号归组、零连接登记后继续、清除目标与原生弹窗焦点（行为 1、2、7、8、9）。
// 地址全部来自正式 CLI 输出（--target print --json）；浏览器只消费地址并操作页面。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import {
  EVIDENCE_DIR,
  GH_IID,
  GL_IID,
  issueTitle,
  makeRepo,
  removeDir,
  saveEvidence,
  startWorld,
  tmpDir,
} from "./lib/desktop-open.mjs";
import { deleteTestCredential, writeTestCredential } from "../server/lib/credentials.ts";

const VIEWPORTS = [
  { name: "wide", width: 1440, height: 900 },
  { name: "narrow", width: 820, height: 1000 },
];

const MAIN_SPEC = {
  projects: {
    github: [
      { id: 3001, path: "octo-org/hello-world" },
      { id: 3002, path: "octo-org/side-repo" },
    ],
    gitlab: [
      { id: 2390, path: "team/sub/app" },
      { id: 2391, path: "team/other" },
      { id: 2392, path: "team/new-app" },
    ],
  },
  connections: [
    { key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] },
    { key: "gl-alice", platform: "gitlab", login: "alice", id: 6101, recorded: ["team/sub/app"] },
    { key: "gl-bob", platform: "gitlab", login: "bob-ops", id: 6102, recorded: ["team/other"] },
  ],
};

const READER_TIMEOUT = 30_000;
const evidence = { runs: [] };
let browser;

before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  saveEvidence("e2e.json", evidence);
  await browser?.close();
});

const paths = (list) => list.map((p) => p.path).sort();
const projectPosts = (requests) => requests.filter((r) => r.method === "POST" && /\/api\/projects$/.test(r.path));

async function newPage(vp) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const requests = [];
  context.on("request", (r) => requests.push({ method: r.method(), path: new URL(r.url()).pathname }));
  const page = await context.newPage();
  return { context, page, requests };
}

/** 平台原页由受控路由返回（不访问外网），只用于进入与后退。 */
async function routeOriginal(page, url, title) {
  const bare = url.split("#")[0];
  await page.route(bare, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><title>${title}</title><h1 id="orig">${title}</h1><p id="note_9">note</p>` }),
  );
}

async function appReady(page) {
  await page.waitForSelector("body[data-app-ready='1']", { timeout: READER_TIMEOUT });
}

async function readerShows(page, title) {
  await page.waitForFunction(
    (expected) => document.querySelector("#reader")?.hasAttribute("open") && document.querySelector("#readerTitle")?.textContent?.includes(expected),
    title,
    { timeout: READER_TIMEOUT },
  );
}

async function noHorizontalScroll(page, label) {
  const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  assert.ok(m.scroll <= m.client, `${label} 出现横向滚动：${m.scroll} > ${m.client}`);
}

async function shot(page, vp, name) {
  await page.screenshot({ path: join(EVIDENCE_DIR, `e2e-${vp.name}-${name}.png`) });
}

async function identityText(page) {
  return (await page.locator("#identity").textContent()) ?? "";
}

async function joinDialogState(page) {
  return page.evaluate(() => {
    const d = document.querySelector("#joinDialog");
    return {
      open: Boolean(d?.open),
      modal: Boolean(d?.matches(":modal")),
      focus: document.activeElement?.id ?? null,
      title: document.querySelector("#joinTitle")?.textContent ?? "",
      detail: document.querySelector("#joinDetail")?.textContent ?? "",
      search: location.search,
    };
  });
}

async function waitJoinDialog(page) {
  await page.waitForFunction(() => document.querySelector("#joinDialog")?.open === true, null, { timeout: READER_TIMEOUT });
  return joinDialogState(page);
}

for (const vp of VIEWPORTS) {
  describe(`视口 ${vp.name} ${vp.width}×${vp.height}`, () => {
    describe("已登记连接：主页、原页、确认与归组", () => {
      let world;
      let repoDir;
      const run = { viewport: vp.name, cases: [] };

      before(async () => {
        world = await startWorld(MAIN_SPEC);
      });
      after(async () => {
        evidence.runs.push(run);
        await world?.close();
        if (repoDir) removeDir(repoDir);
      });

      test("工作区主页（GitHub）：地址仅含 project 与 view，阅读器关闭", async () => {
        repoDir = tmpDir("wf-e2e-repo-");
        makeRepo(repoDir, { origin: world.remoteUrl("github", "octo-org/hello-world") });
        const cli = await world.open(["--cwd", repoDir, "--target", "print", "--json"]);
        assert.equal(cli.code, 0, cli.stderr);
        assert.equal(cli.json.resolution, "direct");
        assert.equal(cli.json.target.kind, "project");
        const url = new URL(cli.json.destinationUrl);
        assert.equal(url.pathname, `/c/${world.ids["gh-alice"]}/`);
        assert.deepEqual([...url.searchParams], [["project", "3001"], ["view", "graph"]]);
        const { context, page } = await newPage(vp);
        try {
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          await appReady(page);
          await page.waitForSelector("button[data-view='graph'][aria-pressed='true']", { state: "attached", timeout: READER_TIMEOUT });
          assert.equal(await page.locator("#reader").evaluate((d) => d.open), false, "项目主页不得打开阅读器");
          assert.match(await page.title(), /Wayfinder Graph/);
          assert.match((await page.locator("#repository").textContent()) ?? "", /octo-org\/hello-world/);
          assert.match(await identityText(page), /alice-gh/);
          assert.equal(new URL(page.url()).searchParams.get("issue"), null);
          await noHorizontalScroll(page, "工作区主页");
          await shot(page, vp, "workspace-home");
          run.cases.push({ case: "workspace-home", url: page.url() });
        } finally {
          await context.close();
        }
      });

      for (const platform of ["github", "gitlab"]) {
        test(`原页进入并后退（${platform}）：同标签进入目标事项，后退回含锚点的原页`, async () => {
          const path = platform === "github" ? "octo-org/hello-world" : "team/sub/app";
          const iid = platform === "github" ? GH_IID : GL_IID;
          const key = platform === "github" ? "gh-alice" : "gl-alice";
          const original = world.issueUrl(platform, path, iid) + "#note_9";
          const cli = await world.open([original, "--target", "print", "--json"]);
          assert.equal(cli.code, 0, cli.stderr);
          assert.equal(cli.json.resolution, "direct", "全部候选清单可信且唯一命中");
          assert.equal(cli.json.connection.connectionId, world.ids[key]);
          assert.equal(cli.json.target.iid, iid);
          const { context, page } = await newPage(vp);
          try {
            await routeOriginal(page, original, `原页 ${platform}`);
            await page.goto(original, { waitUntil: "domcontentloaded" });
            await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
            await readerShows(page, issueTitle(platform, path, iid));
            const dest = new URL(page.url());
            assert.equal(dest.searchParams.get("project"), String(world.projectId(platform, path)));
            assert.equal(dest.searchParams.get("issue"), String(iid));
            assert.equal(dest.searchParams.get("view"), "graph");
            assert.match(await identityText(page), platform === "github" ? /alice-gh/ : /alice/);
            await noHorizontalScroll(page, `原页进入 ${platform}`);
            await shot(page, vp, `enter-${platform}`);
            await page.goBack({ waitUntil: "domcontentloaded" });
            assert.equal(page.url(), original, "后退须回到含锚点的原页");
            assert.equal(await page.locator("#orig").textContent(), `原页 ${platform}`);
            run.cases.push({ case: `enter-back-${platform}`, destination: cli.json.destinationUrl, back: page.url() });
          } finally {
            await context.close();
          }
        });
      }

      test("单连接未收录（GitHub）：原生弹窗聚焦暂不加入；取消与 Esc 零写入，确认一次后打开原事项", async () => {
        const path = "octo-org/side-repo";
        const before = paths(world.localProjects("gh-alice"));
        const cli = await world.open([world.issueUrl("github", path, GH_IID), "--target", "print", "--json"]);
        assert.equal(cli.code, 0, cli.stderr);
        assert.equal(cli.json.resolution, "confirm-add-project");
        const dest = new URL(cli.json.destinationUrl);
        assert.equal(dest.pathname, `/c/${world.ids["gh-alice"]}/`);
        assert.deepEqual([...dest.searchParams], [["project", path], ["view", "graph"], ["issue", String(GH_IID)]]);
        const { context, page, requests } = await newPage(vp);
        try {
          // 取消按钮
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          let dialog = await waitJoinDialog(page);
          assert.equal(dialog.modal, true, "须为原生模态弹窗");
          assert.equal(dialog.focus, "joinCancel", "默认焦点须在「暂不加入」");
          assert.equal(dialog.title, "加入项目并打开事项");
          assert.ok(dialog.detail.includes(`${path} #${GH_IID}`), dialog.detail);
          assert.ok(dialog.detail.includes("@alice-gh"), dialog.detail);
          await noHorizontalScroll(page, "加入确认");
          await shot(page, vp, "join-dialog");
          await page.locator("#joinCancel").click();
          await page.waitForFunction(() => !document.querySelector("#joinDialog")?.open && location.search === "");
          dialog = await joinDialogState(page);
          assert.equal(dialog.open, false);
          assert.equal(dialog.search, "", "取消须清除本次路由");
          assert.equal(projectPosts(requests).length, 0, "取消不得 POST /api/projects");
          assert.deepEqual(paths(world.localProjects("gh-alice")), before, "取消不得新增本地项目");
          // Esc
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          dialog = await waitJoinDialog(page);
          assert.equal(dialog.focus, "joinCancel");
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => !document.querySelector("#joinDialog")?.open && location.search === "");
          dialog = await joinDialogState(page);
          assert.equal(dialog.search, "", "Esc 须清除本次路由");
          assert.equal(projectPosts(requests).length, 0, "Esc 不得 POST /api/projects");
          assert.deepEqual(paths(world.localProjects("gh-alice")), before);
          // 确认
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          await waitJoinDialog(page);
          await page.locator("#joinConfirm").click();
          await readerShows(page, issueTitle("github", path, GH_IID));
          const opened = new URL(page.url());
          assert.equal(opened.searchParams.get("project"), "3002", "加入后须转为数字 ID");
          assert.equal(opened.searchParams.get("issue"), String(GH_IID));
          assert.equal(opened.searchParams.get("view"), "graph");
          assert.equal(projectPosts(requests).length, 1, "确认一次只 POST 一次");
          assert.deepEqual(paths(world.localProjects("gh-alice")), [...before, path].sort());
          assert.match(await identityText(page), /alice-gh/);
          await noHorizontalScroll(page, "加入后阅读器");
          await shot(page, vp, "join-confirmed");
          run.cases.push({ case: "join-cancel-esc-confirm", posts: projectPosts(requests).length, final: page.url() });
        } finally {
          await context.close();
        }
      });

      test("双账号归组（GitLab）：只列目标实例，清除目标不自动进入；选 @bob-ops 后加入并打开原事项", async () => {
        const path = "team/new-app";
        const aliceBefore = paths(world.localProjects("gl-alice"));
        const bobBefore = paths(world.localProjects("gl-bob"));
        const cli = await world.open([world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"]);
        assert.equal(cli.code, 0, cli.stderr);
        assert.equal(cli.json.resolution, "pick-connection");
        assert.equal(cli.json.connection, null);
        const pickUrl = new URL(cli.json.destinationUrl);
        assert.equal(pickUrl.pathname, "/");
        assert.equal(pickUrl.searchParams.get("openHost"), world.hostOf("gitlab"));
        assert.equal(pickUrl.searchParams.get("openProject"), path);
        assert.equal(pickUrl.searchParams.get("openIssue"), String(GL_IID));
        const host = world.hostOf("gitlab");
        const ctxA = await newPage(vp);
        try {
          const page = ctxA.page;
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          await page.waitForSelector("#cards [data-act='pick']", { timeout: READER_TIMEOUT });
          assert.equal(await page.locator("#targetBanner").isVisible(), true);
          assert.equal(await page.locator("#targetHost").textContent(), `待打开目标 · ${host}`);
          assert.equal(await page.locator("#targetRef").textContent(), `${path} #${GL_IID}`);
          assert.equal(await page.locator("#pickHeading").isVisible(), true);
          const labels = (await page.locator("#cards [data-act='pick']").allTextContents()).sort();
          assert.deepEqual(labels, [`用 @alice 打开 #${GL_IID}`, `用 @bob-ops 打开 #${GL_IID}`]);
          assert.equal(await page.locator("#cards .recorded").count(), 0, "两账号均未收录");
          assert.equal(await page.locator("#otherSummary").textContent(), "其他实例连接 · 1", "GitHub 连接只列入其他实例");
          assert.equal(new URL(page.url()).pathname, "/", "有目标时不得自动进入");
          await noHorizontalScroll(page, "选择账号");
          await shot(page, vp, "pick");
          await page.locator("#clearTarget").click();
          await page.waitForFunction(() => document.querySelector("#targetBanner")?.classList.contains("hidden"));
          assert.equal(await page.evaluate(() => location.search), "");
          await page.waitForSelector("#cards [data-act='start']", { timeout: READER_TIMEOUT });
          assert.equal(await page.locator("#cards [data-act='pick']").count(), 0);
          assert.equal(await page.locator("#cards [data-card]").count(), 3, "清除后列出全部连接");
          assert.equal(new URL(page.url()).pathname, "/", "清除目标后当次不自动进入");
          assert.equal(ctxA.requests.filter((r) => r.path === "/api/hub/connections/start").length, 0);
        } finally {
          await ctxA.context.close();
        }
        const ctxB = await newPage(vp);
        try {
          const page = ctxB.page;
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          await page.locator("#cards [data-act='pick']", { hasText: "@bob-ops" }).click();
          const dialog = await waitJoinDialog(page);
          assert.equal(new URL(page.url()).pathname, `/c/${world.ids["gl-bob"]}/`);
          assert.equal(dialog.focus, "joinCancel");
          assert.ok(dialog.detail.includes(`${host}`) && dialog.detail.includes(`${path} #${GL_IID}`), dialog.detail);
          assert.ok(dialog.detail.includes("@bob-ops"), dialog.detail);
          assert.equal(projectPosts(ctxB.requests).length, 0);
          await page.locator("#joinConfirm").click();
          await readerShows(page, issueTitle("gitlab", path, GL_IID));
          const opened = new URL(page.url());
          assert.equal(opened.searchParams.get("project"), "2392");
          assert.equal(opened.searchParams.get("issue"), String(GL_IID));
          assert.match(await identityText(page), /bob-ops/);
          assert.doesNotMatch(await identityText(page), /· alice/);
          assert.deepEqual(paths(world.localProjects("gl-bob")), [...bobBefore, path].sort());
          assert.deepEqual(paths(world.localProjects("gl-alice")), aliceBefore, "Alice 清单不得变化");
          await noHorizontalScroll(page, "Bob 加入后");
          await shot(page, vp, "pick-bob-joined");
          run.cases.push({ case: "pick-clear-bob-join", final: page.url() });
        } finally {
          await ctxB.context.close();
        }
      });
    });

    describe("零连接：预填实例、检测登记后继续原目标", () => {
      let world;
      let cred;
      const token = `tok-chen-${randomBytes(6).toString("hex")}`;
      const run = { viewport: vp.name, cases: [] };

      before(async () => {
        world = await startWorld({
          projects: { github: [{ id: 3001, path: "octo-org/hello-world" }], gitlab: [{ id: 2390, path: "team/sub/app" }] },
          connections: [{ key: "gh-alice", platform: "github", login: "alice-gh", id: 5101, recorded: ["octo-org/hello-world"] }],
          extraAccounts: [{ platform: "gitlab", login: "chen", id: 6301, token }],
        });
        cred = `glab:${world.hostOf("gitlab")}:token:chen${randomBytes(3).toString("hex")}`;
        await writeTestCredential(cred, token, "");
      });
      after(async () => {
        evidence.runs.push(run);
        if (cred) await deleteTestCredential(cred).catch(() => {});
        await world?.close();
      });

      test("预填实例并聚焦检测，取消不登记；登记 @chen 后进入加入确认并打开原事项", async () => {
        const path = "team/sub/app";
        const host = world.hostOf("gitlab");
        const cli = await world.open([world.issueUrl("gitlab", path, GL_IID), "--target", "print", "--json"]);
        assert.equal(cli.code, 0, cli.stderr);
        assert.equal(cli.json.resolution, "add-connection");
        const addUrl = new URL(cli.json.destinationUrl);
        assert.equal(addUrl.searchParams.get("add"), "1");
        assert.equal(addUrl.searchParams.get("openHost"), host);
        const hubBase = `${addUrl.protocol}//${addUrl.host}`;
        const countConnections = async () => (await (await fetch(`${hubBase}/api/hub/connections`)).json()).connections.length;
        const { context, page, requests } = await newPage(vp);
        try {
          await page.goto(cli.json.destinationUrl, { waitUntil: "domcontentloaded" });
          await page.waitForFunction(() => document.querySelector("#addTitle")?.textContent === "添加第一个连接", null, { timeout: READER_TIMEOUT });
          assert.equal(await page.locator("#targetRef").textContent(), `${path} #${GL_IID}`);
          assert.equal(await page.locator("#originInput").inputValue(), `http://${host}`, "须预填目标实例");
          assert.equal(await page.evaluate(() => document.activeElement?.id), "detectBtn", "须聚焦检测");
          assert.equal(await page.locator("#detectBtn").textContent(), "检测账号");
          assert.equal(await page.locator("#otherSummary").textContent(), "其他实例连接 · 1", "其他域名连接不得承接目标");
          assert.equal(await page.locator("#cards [data-act='pick']").count(), 0);
          await noHorizontalScroll(page, "添加连接");
          await shot(page, vp, "add-first");
          assert.equal(await countConnections(), 1, "未登记前不得新增连接");
          await page.locator("#detectBtn").click();
          const register = page.locator(`#detectResult [data-act='register'][data-slot='${cred}']`);
          await register.waitFor({ timeout: READER_TIMEOUT });
          assert.equal(await register.textContent(), "添加此连接并启动");
          assert.equal(await register.getAttribute("data-origin"), `http://${host}`);
          assert.equal(await countConnections(), 1, "检测不得登记");
          await register.click();
          const dialog = await waitJoinDialog(page);
          assert.equal(dialog.focus, "joinCancel");
          assert.ok(dialog.detail.includes(`${path} #${GL_IID}`) && dialog.detail.includes("@chen"), dialog.detail);
          assert.equal(await countConnections(), 2);
          assert.equal(requests.filter((r) => r.method === "POST" && r.path === "/api/hub/connections").length, 1);
          await page.locator("#joinConfirm").click();
          await readerShows(page, issueTitle("gitlab", path, GL_IID));
          const opened = new URL(page.url());
          assert.match(opened.pathname, /^\/c\/[^/]+\/$/);
          assert.equal(opened.searchParams.get("project"), "2390");
          assert.equal(opened.searchParams.get("issue"), String(GL_IID));
          assert.match(await identityText(page), /chen/);
          assert.equal(projectPosts(requests).length, 1);
          await noHorizontalScroll(page, "登记后阅读器");
          await shot(page, vp, "register-joined");
          run.cases.push({ case: "register-continue", final: page.url() });
        } finally {
          await context.close();
        }
      });
    });
  });
}
