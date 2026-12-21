import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

let browser;
before(async () => { browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions }); });
after(async () => { await browser?.close(); });

function fixtureFor(side) {
  return side === "gh" ? "recorded-github-parking-agents-20261129" :
    hasPrivateGitLab ? "recorded-gitlab-aes-agent-20261129" : "gitlab-unknown-blocks-incoming-open";
}

async function open(t, side) {
  const workspace = await startReviewWorkspace({ isolatedWriteTest: false });
  const base = workspace[side + "Base"];
  const mock = workspace[side + "Mock"];
  const project = side === "gh" ? 1001 : 2390;
  const { issues } = loadIssueFixture(fixtureFor(side));
  const item = side === "gl" && !hasPrivateGitLab ? issues[0] : issues.find(row => row.id === 141);
  const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  t.after(async () => {
    await page.close();
    await workspace.close();
    assert.equal(mock.calls.filter(call => call.method === "POST").length, 0, "unexpected upstream mutation");
  });
  page.setDefaultTimeout(6000);
  await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base + "/?project=" + project + "&show=" + item.id);
  const read = async () => {
    await page.waitForSelector("body[data-app-ready] #reader[open] .p-body-card");
    assert.equal(new URL(page.url()).searchParams.get("project"), String(project));
    const title = await page.innerText("#readerTitle");
    assert.ok(title.includes("#" + item.id) && title.includes(item.title), "wrong issue");
    const link = await page.getAttribute("#gitlabOriginal", "href");
    if (item.url) assert.ok(link === item.url || (side === "gl" &&
      link === item.url.replace("/-/work_items/", "/-/issues/")), "wrong repository");
    return page.innerText(".p-body-card");
  };
  const reconnect = async () => {
    await page.context().setOffline(true);
    await page.waitForSelector('#updateBar[data-state="browser-offline"]', { state: "attached" });
    assert.match(await page.innerText(".resource-state-strip"), /离线快照/);
    assert.match(await page.innerText("#readerConnectivity"), /离线快照.*过期.*暂停远端写入.*核对/);
    const sync = page.waitForResponse(base + "/api/projects/" + project + "/sync");
    await page.context().setOffline(false);
    return sync;
  };
  return { base, page, mock, project, item, issues, read, reconnect };
}

for (const side of ["gh", "gl"]) {
  test(side + " member can continue reading the same issue after reconnect and reload", async t => {
    const { page, issues, read, reconnect } = await open(t, side);
    const body = await read();
    const response = await reconnect();
    assert.equal(response.status(), 200);
    const { summary } = await response.json();
    assert.equal(summary.total, issues.length);
    assert.equal(summary.changeCount, 0);
    await page.locator("#syncButton").filter({ hasText: "已同步" }).waitFor();
    assert.doesNotMatch(await page.innerText(".resource-state-strip"), /离线快照/);
    assert.ok(await read() === body, "body changed after reconnect");
    await page.reload();
    assert.ok(await read() === body, "body changed after reload");
  });

  test(side + " repeated reconnects preserve the archive across a full sync", async t => {
    const { base, project, page, issues, read, reconnect } = await open(t, side);
    const archive = async () => {
      const res = await fetch(base + "/api/v2/projects/" + project + "/star-map?status=all");
      assert.equal(res.status, 200);
      const { matchingIids, nodes, edges } = (await res.json()).data;
      assert.deepEqual(matchingIids.sort((a, b) => a - b), ids);
      return JSON.stringify({ nodes, edges });
    };
    const ids = issues.map(row => row.id).sort((a, b) => a - b);
    const archiveBefore = await archive();
    const body = await read();
    let reconciled = 0;
    for (let round = 1; round <= 20; round++) {
      const response = await reconnect();
      assert.equal(response.status(), 200);
      const { full, summary, requests } = await response.json();
      await page.locator("#syncButton").filter({ hasText: "已同步" }).waitFor();
      assert.equal(summary.total, ids.length);
      assert.equal(summary.changeCount, 0);
      assert.ok(await read() === body, "body changed after reconnect");
      if (full) {
        reconciled++;
        t.diagnostic(JSON.stringify({ round, total: summary.total, pages: requests.list }));
        assert.equal(requests.list, Math.ceil(ids.length / 100));
        assert.ok(await archive() === archiveBefore, "issue metadata or relations changed after full sync");
      }
    }
    assert.ok(reconciled >= 2, "expected two full syncs in twenty reconnects");
    await page.reload();
    assert.ok(await read() === body, "body changed after full sync");
  });

  for (const [fault, code] of [["revokedProject", "PROJECT_NOT_MEMBER"], ["deniedProject", "PERMISSION_DENIED"]]) {
    test(side + " " + fault + " blocks reading on reconnect and reload", async t => {
      const { base, page, mock, project, item, read, reconnect } = await open(t, side);
      await read();
      assert.equal((await reconnect()).status(), 200);
      await page.locator("#syncButton").filter({ hasText: "已同步" }).waitFor();
      mock[fault] = project;
      const sync = await reconnect();
      assert.equal(sync.status(), 403);
      assert.equal((await sync.json()).error.code, code);
      await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
      const stale = page.locator(".record, #reader[open], .p-body-card");
      assert.equal(await stale.count(), 0);
      for (const path of ["billboard", "issues/" + item.id]) {
        const res = await fetch(base + "/api/v2/projects/" + project + "/" + path);
        assert.equal(res.status, 403);
      }
      await page.reload();
      await page.waitForSelector("body[data-app-ready]");
      assert.equal(await stale.count(), 0);
    });
  }
}

async function fullSync(base, project) {
  const response = await fetch(base + "/api/projects/" + project + "/sync", {
    method: "POST", body: JSON.stringify({ reason: "full" }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.full, true);
  assert.ok(result.requests.links > 0);
  return result;
}

async function starMap(base, project) {
  const response = await fetch(base + "/api/v2/projects/" + project + "/star-map?status=all");
  assert.equal(response.status, 200);
  return (await response.json()).data;
}

test("gh full sync retains uncollected and cross-repository blockers", async t => {
  const workspace = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => workspace.close());
  const before = await starMap(workspace.ghBase, 1002);
  assert.equal(before.unknownEndpoints.length, 2);
  const result = await fullSync(workspace.ghBase, 1002);
  assert.deepEqual((await starMap(workspace.ghBase, 1002)).unknownEndpoints, before.unknownEndpoints);
  assert.equal(result.summary.changeCount, 0);
});

for (const side of ["gh", "gl"]) {
  test(side + " full sync observes a native link added and removed without editing issues", async t => {
    const github = side === "gh";
    const project = github ? 1001 : 2390;
    const archive = loadIssueFixture(fixtureFor(side));
    const workspace = await startReviewWorkspace({ isolatedWriteTest: false, upstream: { [project]: archive } });
    t.after(() => workspace.close());
    const base = workspace[side + "Base"];
    const [from, to] = github ? [16, 17] : [1, 2];
    const kind = github ? "blocks" : "relates";
    const edge = async () => (await starMap(base, project)).edges
      .find(e => e.kind === kind && e.from === from && e.to === to);
    assert.equal(await edge(), undefined);
    archive.edges.push({ kind, from, to });
    const added = await fullSync(base, project);
    assert.equal((await edge())?.source, github ? "native-dependencies" : "native-links");
    if (github) assert.deepEqual(added.changes.updated, [from, to]);
    else assert.deepEqual(added.changes.linksAdded, [[from, to]]);

    archive.edges.pop();
    const removed = [];
    for (let checked = 0; checked < archive.issues.length;) {
      const { requests, changes } = await fullSync(base, project);
      checked += requests.links;
      removed.push(...(github ? changes.updated : changes.linksRemoved));
    }
    assert.deepEqual(removed, github ? [from, to] : [[from, to]]);
    assert.equal(await edge(), undefined);
  });
}
