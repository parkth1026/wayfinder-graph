import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { GL_IID, projectData, startWorld, STANDARD_SPEC } from "./lib/desktop-open.mjs";

for (const { platform, path, iid, id } of [
  { platform: "github", path: "parkth1026/parking-agents", iid: 15, id: 3001 },
  { platform: "gitlab", path: "team/sub/app", iid: GL_IID, id: 2390 },
]) {
  const issue = projectData(platform, path).issues.find(i => i.id === iid);
  const alice = STANDARD_SPEC.connections.find(c => c.platform === platform);
  const pick = platform === "gitlab";
  const account = pick ? { key: "gl-bob", platform, login: "bob-ops", id: 6102 } : alice;
  for (const recorded of [true, false]) {
    test(`wayfinder open → ${platform} ${pick ? "选择 Bob" : "直接进入"} → ${recorded ? "已收录" : "确认加入"} → 交接原单 #${iid}`, async t => {
      const projects = recorded ? [path] : [];
      const world = await startWorld({
        projects: { [platform]: [{ id, path }] },
        connections: (pick ? [alice, account] : [account]).map(c => ({ ...c, recorded: projects })),
      });
      t.after(() => world.close());
      const input = world.issueUrl(platform, path, iid);
      if (issue.url) assert.equal(input, issue.url);
      const cli = await world.open([input, "--target", "print", "--json"]);
      assert.equal(cli.code, 0, cli.stderr);
      assert.equal(cli.json.resolution, pick ? "pick-connection" : recorded ? "direct" : "confirm-add-project");
      assert.equal(cli.json.target.projectPath, path);
      assert.equal(cli.json.target.iid, iid);
      assert.equal(cli.json.target.host, world.hostOf(platform));
      const url = new URL(cli.json.destinationUrl);
      const connectionPath = `/c/${world.ids[account.key]}/`;
      assert.equal(url.origin, `http://127.0.0.1:${world.hubPort()}`);
      if (pick) {
        assert.equal(cli.json.connection, null);
        assert.equal(url.pathname, "/");
      } else {
        assert.equal(cli.json.connection.connectionId, world.ids[account.key]);
        assert.equal(url.pathname, connectionPath);
        assert.deepEqual([...url.searchParams], [["project", recorded ? String(id) : path], ["view", "graph"], ["issue", String(iid)]]);
      }
      const browser = await launchBrowser();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 820, height: 1000 } });
      page.setDefaultTimeout(10000);
      const joins = [];
      page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (request.method() === "POST" && pathname.endsWith("/api/projects")) joins.push(pathname);
      });
      await page.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
      await page.goto(url.href, { waitUntil: "domcontentloaded" });
      if (pick) {
        const choices = page.locator("#cards [data-act=pick]");
        await choices.first().waitFor();
        assert.equal(await choices.count(), 2);
        assert.equal(await page.locator("#targetRef").textContent(), `${path} #${iid}`);
        await choices.filter({ hasText: "@" + account.login }).click();
      }
      if (!recorded) {
        await page.locator("#joinDialog[open]").waitFor();
        const detail = await page.locator("#joinDetail").innerText();
        assert.ok(detail.includes(`${path} #${iid}`) && detail.includes("@" + account.login), detail);
        assert.deepEqual(joins, []);
        await page.locator("#joinConfirm").click();
      }
      const reader = page.locator("#reader[open]");
      await reader.locator("#readerTitle").filter({ hasText: issue.title }).waitFor();
      const opened = new URL(page.url());
      assert.equal(opened.pathname, connectionPath);
      assert.equal(opened.searchParams.get("project"), String(id));
      assert.equal(opened.searchParams.get("issue"), String(iid));
      assert.equal(opened.searchParams.get("view"), "graph");
      assert.ok((await page.locator("#identity").textContent()).includes(account.login));
      assert.ok((await page.locator("#repository").textContent()).includes(path));
      const original = platform === "github" && !recorded
        ? world.mocks.github.origin + "/" + path + "/issues/" + iid : input;
      assert.equal(await reader.locator("#gitlabOriginal").getAttribute("href"), original);
      await page.locator("#readerClose").click();
      await page.locator('[data-node] [data-open]:focus, .wg-heading button:focus').waitFor();
      const focused = await page.locator(":focus").getAttribute("data-open");
      const selected = await page.locator(".wg-active").evaluateAll(nodes => nodes.map(n => n.dataset.node));
      await page.locator("[data-handoff]").click();
      const payload = await reader.locator(".prompt-text").inputValue();
      const headers = payload.split("\n").slice(0, 7).filter(line => /^(项目|目标|来源)：/.test(line));
      t.diagnostic(JSON.stringify({ destination: url.href, opened: opened.href, focused, selected, headers, joins }));
      assert.deepEqual(headers, ["项目：" + path, `目标：#${iid} ${issue.title}`, "来源：" + original]);
      assert.equal(focused, String(iid));
      assert.deepEqual(selected, [String(iid)]);
      const body = issue.body || "Part of #" + issue.parent;
      assert.ok(payload.includes("## 正文\n" + body), "交接须含模拟平台的原单正文");
      assert.deepEqual(joins, recorded ? [] : [connectionPath + "api/projects"]);
      if (pick) assert.deepEqual(world.localProjects(alice.key).map(p => p.path), projects);
    });
  }
}
