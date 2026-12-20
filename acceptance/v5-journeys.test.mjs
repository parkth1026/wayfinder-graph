import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { launchBrowser } from "./lib/browser.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

const gh = loadIssueFixture("recorded-github-parking-agents-20261129");
const gl = loadIssueFixture(hasPrivateGitLab
  ? "recorded-gitlab-aes-agent-20261129"
  : "gitlab-unknown-blocks-incoming-open");
const issue = (id, data = gh) => data.issues.find(item => item.id === id);
const output = "data/v5-product/audit";
let browser, workspace, evidence;

before(async () => {
  mkdirSync(output, { recursive: true });
  evidence = mkdtempSync(join(output, "journeys-"));
  console.log("V5 evidence", evidence);
  console.log("V5 scope", hasPrivateGitLab ? "FULL" : "PUBLIC_ONLY");
  browser = await launchBrowser();
  workspace = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
});

after(async () => {
  await browser?.close();
  await workspace?.close();
});

const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" }).first();
const reader = page => page.getByRole("dialog").last();
const viewport = width => ({ width, height: 850 });

async function snapshot(page, name) {
  await page.screenshot({ path: join(evidence, name + ".png") });
  writeFileSync(join(evidence, name + ".txt"), await page.locator("body").ariaSnapshot());
}

async function visit(t, name, { project = 1001, route = "", width = 760, hub = false, onRequest } = {}) {
  const origin = hub ? workspace.hubBase : project === 2390 ? workspace.glBase : workspace.ghBase;
  if (hub) assert.ok(workspace.ghEntry && workspace.glEntry, "missing isolated Hub connections");
  const context = await browser.newContext({ viewport: viewport(width), serviceWorkers: "block" });
  const violations = [];
  await context.addInitScript(() => {
    const copies = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text) { copies.push(text); },
        async readText() { return copies.at(-1); },
        get count() { return copies.length; },
      },
    });
  });
  await context.route("**/*", route => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && request.method() === "GET") return route.continue();
    violations.push(request.method() + " " + request.url());
    return route.abort();
  });
  const page = await context.newPage();
  if (onRequest) page.on("request", onRequest);
  page.on("pageerror", error => violations.push(error.message));
  t.after(async () => {
    try {
      await snapshot(page, name);
      assert.deepEqual(violations, [], "reading must stay on the selected local backend");
    } finally {
      await context.close();
    }
  });
  page.setDefaultTimeout(3500);
  await page.goto(hub ? (project === 2390 ? workspace.glEntry : workspace.ghEntry) : origin + "/?project=" + project + route,
    { waitUntil: "domcontentloaded" });
  return page;
}

async function measure(element) {
  return element.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    const visible = node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && x >= 0 && x + width <= innerWidth + 1 && y >= 0 && y + height <= innerHeight;
    return { x, y, width, height, visible };
  });
}

async function settle(page) {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

const title = (page, id, dataset = gh) =>
  reader(page).getByRole("heading", { name: issue(id, dataset).title }).first();
const tab = (page, name) => button(reader(page), name);
const search = page => page.getByRole("searchbox").first();
const markdown = item => item.body.replaceAll("\r", "");

async function clipboard(page) {
  const count = await page.evaluate(() => navigator.clipboard.count);
  await tab(page, /^复制交接/).click();
  await page.waitForFunction(n => navigator.clipboard.count > n, count);
  return (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r", "");
}

function verifyHandoff(text, data, id, count) {
  const item = issue(id, data);
  assert.ok(text.includes(item.url));
  assert.ok(text.includes(markdown(item).trim()));
  const open = new Set(data.issues.filter(row => row.status === "open").map(row => row.id));
  const seen = new Set([id]);
  const downstream = [];
  for (const from of seen) {
    for (const edge of data.edges.filter(e => e.kind === "blocks" && e.from === from && open.has(e.to))) {
      seen.add(edge.to);
      downstream.push(`#${from} blocks #${edge.to}`);
    }
  }
  assert.equal(downstream.length, count);
  for (const edge of downstream) assert.ok(text.includes(edge), "missing edge: " + edge);
}

test("V5 01–02: the project entry shows the selected repository and goal progress", async t => {
  const page = await visit(t, "overview");
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  await button(page, "parking-agents").waitFor();
  await button(page, "目标 11").waitFor();
  await page.getByRole("row", { name: /#100 .*5\s*\/\s*25/ }).first().waitFor();
});

test("V5 14: a legacy preview link opens the archived issue with its inline dependency", async t => {
  const page = await visit(t, "preview-142", { route: "&show=142" });
  const dialog = reader(page);
  await dialog.getByRole("heading", { name: issue(142).title, exact: false }).first().waitFor();
  await dialog.getByRole("navigation", { name: "事项关系" }).getByRole("button", { name: /^阻塞 #126 / }).waitFor();
  assert.match(await dialog.getByRole("article").innerText(), /master\.mjs close/);
});

test("V5 10–12, 47: explicit billboard keeps the project and intersects labels", async t => {
  const page = await visit(t, "labels", { route: "&view=billboard" });
  const total = count => page.getByText(new RegExp(`^\\s*${count}\\s*/\\s*101 项`)).first().waitFor();
  await total(47);
  await button(page, "wayfinder:task").click();
  await total(22);
  await page.locator("#tagPopoverSummary").click();
  await page.getByRole("checkbox", { name: "ready-for-agent" }).check();
  await button(page, "满足全部标签 (AND)").click();
  await page.locator("#tagPopoverSummary").click();
  await total(3);
  for (const id of [120, 126, 142]) await button(page, new RegExp("^#" + id + " ")).waitFor();
  await snapshot(page, "labels-intersected");
  await button(page, "清除筛选").click();
  await total(47);
});

test("V5 14–15, 19–22: keep the table through focus, resizing, following a link and returning", async t => {
  const page = await visit(t, "back-to-list");
  await search(page).fill("#142");
  const result = button(page, /^#142 aes-worktree-board/);
  await result.click();
  await title(page, 142).waitFor();
  await snapshot(page, "half-screen");
  const story = reader(page).getByRole("article");
  const table = story.getByRole("table").first();
  await table.scrollIntoViewIfNeeded();
  await settle(page);
  assert.match(await table.innerText(), /裁定\s+出处[\s\S]*outboxWarning/);
  const initial = await measure(table);
  assert.ok(initial.visible);
  await snapshot(page, "table");
  await tab(page, "专注阅读").click();
  await tab(page, "退出专注").waitFor();
  for (const [index, width] of [760, 960, 1440, 760].entries()) {
    await page.setViewportSize(viewport(width));
    await settle(page);
    const box = await measure(table);
    t.diagnostic(JSON.stringify({ width, initial, box }));
    assert.ok(box.visible && Math.abs(box.y - initial.y) < 3, "lost reading position");
    assert.ok(box.width >= initial.width - 1, "wider window narrowed the article");
    await snapshot(page, "focus-" + index + "-" + width);
  }
  await tab(page, "退出专注").click();
  await tab(page, "专注阅读").waitFor();
  await settle(page);
  const links = await story.getByRole("button", { name: "#126", exact: true }).all();
  const link = (await Promise.all(links.map(measure))).findIndex(box => box.visible);
  assert.notEqual(link, -1, "#126 must be readable at the table");
  await links[link].click();
  await title(page, 126).waitFor();
  await tab(page, "返回 #142").click();
  await title(page, 142).waitFor();
  await settle(page);
  assert.ok(Math.abs((await measure(table)).y - initial.y) < 3);
  await tab(page, "专注阅读").click();
  const last = story.getByText(/同族但不同层/).filter({ visible: true }).last();
  await last.scrollIntoViewIfNeeded();
  assert.ok((await measure(last)).visible);
  assert.ok((await measure(tab(page, "返回列表"))).visible);
  await tab(page, "返回列表").click();
  await result.waitFor();
  assert.equal(await search(page).inputValue(), "#142");
  assert.ok((await measure(result)).visible);
});

test("V5 19–20: a full-page deep link allows one-click overview from the end", async t => {
  const page = await visit(t, "home", { route: "&issue=142", width: 1440 });
  await title(page, 142).waitFor();
  const navigation = reader(page).getByRole("navigation", { name: "事项关系" });
  await navigation.getByRole("button", { name: /^阻塞 #126 / }).waitFor();
  await tab(page, "专注阅读").click();
  await tab(page, "退出专注").waitFor();
  assert.equal(await navigation.isVisible(), false);
  await reader(page).getByRole("article").getByText(/同族但不同层/).filter({ visible: true }).last().scrollIntoViewIfNeeded();
  const home = tab(page, "概览");
  assert.ok((await measure(home)).visible);
  await snapshot(page, "deep-1440");
  await home.click();
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  assert.equal(await reader(page).count(), 0);
});

test("V5 17: hide non-code HTML comments in rendered prose while preserving source bytes", async t => {
  const page = await visit(t, "comment-source", { route: "&show=100" });
  const source = markdown(issue(100));
  const comments = source.match(/<!--[\s\S]*?-->/g);
  assert.equal(comments.length, 3);
  const article = reader(page).getByRole("article");
  await article.getByText(/重建票/).first().waitFor();
  const text = await article.innerText();
  assert.doesNotMatch(text, /<!--/);
  for (const block of comments) assert.ok(!text.includes(block.slice(4, -3).trim().slice(0, 14)));
  await snapshot(page, "comment-rendered");
  await reader(page).getByRole("tab", { name: "Markdown" }).click();
  const raw = reader(page).locator("pre");
  await raw.first().waitFor();
  assert.ok((await raw.allTextContents()).some(value => value.replaceAll("\r", "") === source));
});

test("V5 23–24: narrow copy feedback identifies the locked issue after following #126", async t => {
  const page = await visit(t, "locked", { route: "&show=142", width: 375 });
  await title(page, 142).waitFor();
  verifyHandoff(await clipboard(page), gh, 142, 4);
  const feedback = page.getByRole("status").filter({ hasText: /已复制交接/ }).last();
  await feedback.waitFor();
  assert.match(await feedback.innerText(), /parking-agents\s*#142/);
  assert.ok((await measure(feedback)).visible);
  await snapshot(page, "feedback-375");
  await page.setViewportSize(viewport(760));
  await tab(page, /^阻塞 #126 /).click();
  await title(page, 126).waitFor();
  assert.match(await reader(page).innerText(), /交接已锁定\s*(?:GitHub parkth1026\/)?parking-agents #142/);
  verifyHandoff(await clipboard(page), gh, 142, 4);
  await tab(page, /^切换至 .*#126/).click();
  await tab(page, /^复制交接 .*#126/).waitFor();
  const next = await clipboard(page);
  assert.ok(next.includes(issue(126).url) && next.includes(markdown(issue(126)).trim()));
});

for (const [project, data, id] of [[1001, gh, 142], [2390, gl, hasPrivateGitLab ? 115 : gl.issues[0].id]]) {
  test("V5 25, 34: verify the archived origin for " + data.platform + " without leaving the app", async t => {
    const item = issue(id, data);
    const page = await visit(t, "source-" + project, { project, route: "&show=" + id });
    await title(page, id, data).waitFor();
    if (item.url) {
      verifyHandoff(await clipboard(page), data, id, project === 1001 ? 4 : 16);
    } else {
      assert.ok(!hasPrivateGitLab && project === 2390, "recorded issues must include an original URL");
    }
    // The public synthetic GitLab issue has no archive URL. The local project supplies the fallback.
    const expected = item.url || `http://git.51vr.local/neon/TWE/aes-agent/-/issues/${id}`;
    await tab(page, /^查看原链接 /).click();
    assert.equal(await reader(page).getByRole("link").getAttribute("href"), expected);
    assert.equal(page.context().pages().length, 1);
  });
}

test("V5 13, 30: keyboard opens the matching issue, Escape retains the query", async t => {
  const page = await visit(t, "keyboard");
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  await page.keyboard.press("/");
  await page.keyboard.type("#141");
  const row = button(page, /^#141 /);
  await row.waitFor();
  await page.keyboard.press("Enter");
  await title(page, 141).waitFor();
  await page.keyboard.press("Escape");
  await row.waitFor();
  assert.equal(await search(page).inputValue(), "#141");
  await search(page).fill("#131");
  await button(page, /^#131 .*已关闭/).waitFor();
});

for (const [project, width, control, other] of [
  [1001, 1440, "管理仓库范围", "gitlab"],
  [2390, 375, "工作空间导航", "github"],
]) test("V5 36: first navigation survives startup at " + width, async t => {
  const foreign = project === 1001 ? workspace.glEntry : workspace.ghEntry;
  const requests = [];
  const page = await visit(t, "first-navigation-" + width, {
    project, width, hub: true,
    onRequest(request) {
      if (request.url().startsWith(foreign)) requests.push(request.url());
    },
  });
  await button(page, control).click();
  const join = button(page, new RegExp("^加入 " + other, "i"));
  await join.waitFor();
  await page.getByRole("heading", { name: "工作概览", includeHidden: true }).waitFor({ state: "attached" });
  assert.ok(await join.isVisible());
  assert.deepEqual(requests, []);

  const gate = Promise.withResolvers();
  await page.route("**/api/projects", async route => {
    await gate.promise;
    await route.fallback();
  });
  try {
    const pending = page.waitForRequest("**/api/projects");
    await page.reload({ waitUntil: "domcontentloaded" });
    await pending;
    assert.equal(await button(page, control).isVisible(), false);
    assert.equal(await search(page).isVisible(), false);
    assert.equal(await button(page, "星图").isVisible(), false);
  } finally {
    gate.resolve();
  }
  await button(page, control).click();
  await join.waitFor();
  assert.deepEqual(requests, []);
});

test("V5 36: Hub requires explicit selection before exposing a second account's matches", async t => {
  const secondConnection = [];
  const page = await visit(t, "hub", {
    hub: true, width: 1440,
    onRequest(req) {
      if (new URL(req.url()).pathname.startsWith(new URL(workspace.glEntry).pathname)) {
        secondConnection.push(req.url());
      }
    },
  });
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  assert.doesNotMatch(await page.locator("main").innerText(), /aes-agent/);
  assert.deepEqual(secondConnection, []);
  await snapshot(page, "hub-initial");
  await button(page, "管理仓库范围").click();
  const joinGitLab = button(page, /^加入 gitlab/i);
  await joinGitLab.waitFor();
  assert.deepEqual(secondConnection, []);
  await joinGitLab.click();
  await button(page, "aes-agent").waitFor();
  const target = hasPrivateGitLab ? issue(115, gl) : gl.issues[0];
  await search(page).fill("#" + target.id);
  const gitlab = button(page, new RegExp("^#" + target.id + " .*aes-agent"));
  await gitlab.waitFor();
  await snapshot(page, "hub-results");
  await gitlab.click();
  await title(page, target.id, gl).waitFor();
  if (hasPrivateGitLab) {
    verifyHandoff(await clipboard(page), gl, 115, 16);
    await tab(page, "关闭阅读").click();
    await button(page, /^#115 .*parking-agents/).click();
    await title(page, 115).waitFor();
    const handoff = await clipboard(page);
    assert.ok(handoff.includes(target.url) && !handoff.includes(issue(115).url));
    await tab(page, /切换至 .*parking-agents #115/).click();
    const switched = await clipboard(page);
    assert.ok(switched.includes(issue(115).url) && !switched.includes(target.url));
  }
});

if (hasPrivateGitLab) test("V5 24, 36: opening the other account's #142 must not silently replace the copy target", async t => {
  const page = await visit(t, "hub-142", { hub: true, width: 1440 });
  await button(page, "管理仓库范围").click();
  await button(page, /^加入 gitlab/i).click();
  await button(page, "aes-agent").waitFor();
  await search(page).fill("#142");
  const github = button(page, /^#142 .*parking-agents/);
  const gitlab = button(page, /^#142 .*aes-agent/);
  await github.waitFor();
  await gitlab.waitFor();
  await settle(page);
  const initial = await measure(github);
  const results = page.getByRole("navigation", { name: "阅读结果" });
  async function previewPosition(name) {
    await settle(page);
    await snapshot(page, name);
    const first = button(results, /^parking-agents #142 /);
    const second = button(results, /^aes-agent #142 /);
    const positions = await Promise.all([measure(first), measure(second)]);
    t.diagnostic(JSON.stringify({ name, positions }));
    assert.ok(positions.every(box => box.visible));
    assert.match(await results.innerText(), /2\s*项\s*#142\s+parking-agents/);
    return positions;
  }
  await github.click();
  await title(page, 142).waitFor();
  const before = await previewPosition("hub-left-github");
  verifyHandoff(await clipboard(page), gh, 142, 4);
  await tab(page, "关闭阅读").click();
  await gitlab.click();
  await title(page, 142, gl).waitFor();
  const after = await previewPosition("hub-left-gitlab");
  assert.ok(after.every((box, i) => Math.abs(box.y - before[i].y) < 3), JSON.stringify({ before, after }));
  assert.match(await reader(page).innerText(), /交接已锁定\s*(?:GitHub parkth1026\/)?parking-agents #142/);
  verifyHandoff(await clipboard(page), gh, 142, 4);
  await tab(page, /切换至 .*aes-agent #142/).click();
  const switched = await clipboard(page);
  assert.ok(switched.includes(issue(142, gl).url) && !switched.includes(issue(142).url));
  await tab(page, "关闭阅读").click();
  await github.waitFor();
  await gitlab.waitFor();
  await settle(page);
  await snapshot(page, "hub-return");
  assert.equal(await search(page).inputValue(), "#142");
  const returned = await measure(github);
  assert.ok(returned.visible && Math.abs(initial.y - returned.y) < 3, JSON.stringify({ initial, returned }));
  await gitlab.click();
  await title(page, 142, gl).waitFor();
  await tab(page, "概览").click();
  await page.getByRole("heading", { name: "工作概览" }).waitFor();
  const scope = page.getByRole("complementary", { name: "工作空间" });
  await button(scope, "parking-agents").waitFor();
  await button(scope, "aes-agent").waitFor();
  assert.match(await button(scope, "全部仓库").innerText(), /115\b/);
});
