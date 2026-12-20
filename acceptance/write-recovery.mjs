import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { join } from "node:path";
import { Backend } from "../server/lib/api.ts";
import { launchBrowser } from "./lib/browser.mjs";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

delete process.env.WAYFINDER_REMOTE_WRITES;
let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function showDiscussion(page) {
  await page.getByRole("tab", { name: /^讨论/ }).click();
}

function each(name, scenario, issueIds, { isolatedWriteTest = true } = {}) {
  for (const side of ["gh", "gl"]) test(side + " " + name, async t => {
    const workspace = await startReviewWorkspace({ isolatedWriteTest });
    const base = workspace[side + "Base"];
    let backend = workspace[side + "Backend"];
    const restart = async () => {
      await page.goto("about:blank");
      backend.stop();
      backend = new Backend({ isolatedWriteTest, dataDir: backend.dataDir, config: backend.config,
        webRoot: join(process.cwd(), "web"), portOverride: Number(new URL(base).port) });
      await backend.start();
      await backend.authReady;
    };
    const project = side === "gh" ? 1001 : 2390;
    const mock = workspace[side + "Mock"];
    const fixture = side === "gh" ? "recorded-github-parking-agents-20261129" :
      hasPrivateGitLab ? "recorded-gitlab-aes-agent-20261129" : "gitlab-unknown-blocks-incoming-open";
    const { issues } = loadIssueFixture(fixture);
    const item = issueIds && (side === "gh" || hasPrivateGitLab)
      ? issues.find(issue => issue.id === issueIds[side]) : issues[0];
    const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
    page.setDefaultTimeout(3500);
    const url = base + "/?project=" + project + "&view=billboard";
    const open = () => page.goto(url + "&show=" + item.id, { waitUntil: "domcontentloaded" });
    const posts = () => mock.calls.filter(c => c.method === "POST").length;
    const ledger = async () => (await fetch(base + "/api/v2/projects/" + project + "/operations")).json();
    try {
      assert.equal(new URL(base).hostname, "127.0.0.1");
      assert.equal(mock.address().address, "127.0.0.1");
      await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await scenario({ page, open, project, ledger, posts, item, url, mock, restart, rotate: generation => workspace.reset(generation), side, t });
    } finally {
      await page.close();
      if (backend !== workspace[side + "Backend"]) backend.stop();
      await workspace.close();
    }
  });
}

each("lost verified receipt followed by the offered retry never posts twice", async ({ page, open, item, posts, ledger, t }) => {
  const keys = [];
  const receipt = Promise.withResolvers();
  await page.route("**/commands", async route => {
    keys.push(route.request().postDataJSON().clientRequestId);
    if (keys.length > 1) return route.continue();
    const response = await route.fetch({ maxRedirects: 0 });
    receipt.resolve((await response.json()).operation);
    await route.abort();
  });
  await open();
  await showDiscussion(page);
  const submit = page.locator("[data-submit-comment]:enabled");
  const text = page.locator("#newCommentBody");
  const start = performance.now();
  await submit.click({ trial: true, timeout: 10000 });
  const prepared = performance.now();
  await text.fill(item.title);
  const click = performance.now();
  try {
    await submit.click();
  } finally {
    t.diagnostic(JSON.stringify({ name: t.name, prepareMs: prepared - start, clickMs: performance.now() - click, commandsAtClickReturn: keys.length }));
  }
  const first = await receipt.promise;
  assert.equal(first.verificationState, "verified");
  assert.equal(first.remoteOutcome, "succeeded");
  await page.waitForFunction(() => !document.querySelector("#newCommentBody")?.value ||
    /失败|重试/.test(document.querySelector("#readerStatus").innerText));
  await submit.waitFor();
  if (await text.inputValue() === item.title) {
    const reply = page.waitForResponse(r => r.url().endsWith("/commands"));
    await submit.click();
    await reply;
  }
  const { operations } = await ledger();
  assert.deepEqual({ posts: posts(), keys: new Set(keys).size, operations: operations.length },
    { posts: 1, keys: 1, operations: 1 });
  assert.equal(operations[0].operationId, first.operationId);
  assert.equal(operations[0].clientRequestId, keys[0]);
  assert.equal(await text.inputValue(), "");
  await page.locator(".p-comment").filter({ hasText: item.title }).first().waitFor();
}, { gh: 141, gl: 61 });

each("body is readable while operations are stalled, then only the form unlocks", async ({ page, open }) => {
  const hold = Promise.withResolvers();
  const entered = Promise.withResolvers();
  await page.route("**/operations", async route => {
    entered.resolve();
    await hold.promise;
    await route.continue();
  });
  try {
    await open();
    await entered.promise;
    await page.locator(".p-body-card").waitFor({ timeout: 1400 });
    assert.equal(await page.locator("[data-save-comment-draft]:enabled").count(), 0);
    const source = page.getByRole("tab", { name: "Markdown" });
    await source.click();
    assert.ok(await source.evaluate(e => e.getAttribute("aria-selected") === "true" && e === document.activeElement));
    await page.locator(".md-raw").waitFor();
    // The Markdown tab cancels the pending request. Discussion starts a fresh one.
    const operations = page.waitForRequest("**/operations");
    await showDiscussion(page);
    await operations;
    assert.equal(await page.locator("[data-submit-comment]:enabled").count(), 0);
    hold.resolve();
    await page.locator("[data-submit-comment]:enabled").waitFor();
    assert.ok(await page.getByRole("tab", { name: /^讨论/ })
      .evaluate(e => e.getAttribute("aria-selected") === "true" && e === document.activeElement));
  } finally {
    hold.resolve();
  }
});

for (const draft of [true, false]) {
  each((draft ? "saving" : "publishing") + " a comment survives lost response without duplicate", async ({ page, open, ledger, posts, item }) => {
    const submit = draft ? "[data-save-comment-draft]" : "[data-submit-comment]";
    const text = page.locator("#newCommentBody");
    const received = Promise.withResolvers();
    await page.route("**/commands", async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      received.resolve((await response.json()).operation);
      await route.abort();
    }, { times: 1 });
    await open();
    await showDiscussion(page);
    await text.fill(item.title);
    const recovered = page.waitForResponse(r => r.url().endsWith("/operations"));
    await page.click(submit);
    const first = await received.promise;
    await recovered;
    await page.locator(submit + ":enabled").waitFor();
    if (await text.inputValue()) {
      const reply = page.waitForResponse(r => r.url().endsWith("/commands"));
      await page.click(submit);
      await reply;
    }
    const state = await ledger();
    assert.deepEqual(state.operations.map(o => o.operationId), [first.operationId]);
    assert.equal(state.drafts.length, draft ? 1 : 0);
    assert.equal(posts(), draft ? 0 : 1);
    assert.equal(await text.inputValue(), "");
    await page.locator(draft ? "[data-draft-operation-id]" : ".p-comment").filter({ hasText: item.title }).first().waitFor();
  });
}

each("an interrupted intent survives closing and reopening the issue, then permits a new copy", async ({ page, ledger, item, url, posts }) => {
  const sent = [];
  await page.route("**/commands", async route => {
    sent.push(route.request().postDataJSON().clientRequestId);
    if (sent.length === 1) return route.abort();
    return route.continue();
  });
  await page.goto(url);
  const row = page.locator("[data-row-open]").first();
  await row.click();
  await showDiscussion(page);
  const input = page.locator("#newCommentBody");
  const save = page.locator("[data-save-comment-draft]");
  await input.fill(item.title);
  const recovered = page.waitForResponse(r => sent.length === 1 && r.url().endsWith("/operations"));
  await save.click();
  await recovered;
  await page.keyboard.press("Escape");
  await row.click();
  await showDiscussion(page);
  assert.equal(await input.inputValue(), item.title);
  await save.click();
  await page.locator("[data-draft-operation-id]").waitFor();
  assert.equal(sent[0], sent[1]);
  await input.fill(item.title);
  await save.click();
  await page.locator("[data-draft-operation-id]").nth(1).waitFor();
  assert.notEqual(sent[1], sent[2]);
  assert.equal((await ledger()).drafts.length, 2);
  assert.equal(posts(), 0);
});

each("recovered issue draft is published in place, even if both responses are lost", async ({ page, ledger, item, url, posts }) => {
  await page.goto(url);
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", item.title);
  const lost = async route => {
    await route.fetch({ maxRedirects: 0 });
    await route.abort();
  };
  await page.route("**/commands", lost, { times: 1 });
  await page.click("#saveCreateIssueDraft");
  await page.locator("#createDraftList button").waitFor();
  const saved = (await ledger()).drafts[0];
  await page.route("**/operations/*/submit", lost, { times: 1 });
  await page.click("#submitCreateIssue");
  await page.locator("#reader[open] .p-body-card").waitFor();
  const { drafts, operations } = await ledger();
  assert.equal(drafts.length, 0);
  assert.deepEqual(operations.map(op => op.operationId), [saved.operationId]);
  assert.equal(operations[0].verificationState, "verified");
  assert.equal(posts(), 1);
});

each("browser binds command, draft submission and verification to the checked identity", async ({ page, ledger, open, mock, item, posts }) => {
  const { accessContext } = await ledger();
  const submitted = [];
  page.on("request", request => {
    if (/\/(commands|submit|verify)$/.test(request.url())) submitted.push(request.postDataJSON().expectedAccess);
  });
  await open();
  await showDiscussion(page);
  await page.fill("#newCommentBody", item.title);
  await page.click("[data-save-comment-draft]");
  mock.failReadback = true;
  await page.click("[data-submit-draft]");
  await page.locator("[data-verify-unknown]").waitFor();
  assert.ok(await page.locator("[data-submit-comment]").isDisabled());
  mock.failReadback = false;
  await page.click("[data-verify-unknown]");
  await page.locator("[data-submit-comment]:enabled").waitFor();
  assert.equal(posts(), 1);
  assert.deepEqual(submitted, [accessContext, accessContext, accessContext]);
});

each("a denied comment stays recoverable without advertising posting permission", async ({ page, open, ledger, mock, item, posts }) => {
  await open();
  await showDiscussion(page);
  mock.rejectWrite = true;
  await page.fill("#newCommentBody", item.title);
  await page.click("[data-submit-comment]");
  await page.locator("[data-draft-operation-id]").waitFor();
  assert.ok(await page.locator("[data-submit-comment]").isDisabled());
  assert.ok(await page.locator("[data-submit-draft]").isDisabled());
  assert.ok(await page.locator("[data-save-comment-draft]").isEnabled());
  assert.equal((await ledger()).drafts.length, 1);
  assert.equal(posts(), 1);
});

each("failed operations unlock only after explicit retry", async ({ page, open, posts }) => {
  let failing = true;
  await page.route("**/operations", route => failing ? route.abort() : route.continue());
  await open();
  await showDiscussion(page);
  const retry = page.getByRole("button", { name: "重试核对操作记录" });
  await retry.waitFor();
  assert.equal(await page.locator(".p-body-card").count(), 1);
  assert.equal(await page.locator("[data-submit-comment]:enabled").count(), 0);
  failing = false;
  await retry.click();
  await page.locator("[data-submit-comment]:enabled").waitFor();
  assert.equal(posts(), 0);
});

function interrupt(page, delivered) {
  const interrupted = Promise.withResolvers();
  const keys = [];
  const setup = async () => {
    await page.route("**/commands", async route => {
      keys.push(route.request().postDataJSON().clientRequestId);
      if (keys.length > 1) return route.continue();
      if (delivered) await route.fetch({ maxRedirects: 0 });
      await page.route("**/operations", r => r.abort(), { times: 1 });
      await route.abort();
      interrupted.resolve();
    });
  };
  return { setup, keys, interrupted: interrupted.promise };
}

each("undelivered comment recovers after backend restart with original key", async ({ page, open, item, restart, posts, ledger }) => {
  const fault = interrupt(page, false);
  await fault.setup();
  await open();
  await showDiscussion(page);
  const text = page.locator("#newCommentBody");
  const body = item.title + "\n" + item.title;
  await text.fill(body);
  await page.click("[data-submit-comment]");
  await fault.interrupted;
  await page.getByRole("button", { name: "重试核对操作记录" }).waitFor();
  await restart();
  await open();
  await showDiscussion(page);
  assert.ok(await text.inputValue() === body, "submitted input must survive restart");
  assert.match(await page.innerText("#readerStatus"), /恢复/);
  assert.equal(posts(), 0);
  assert.equal(await page.evaluate(value => [localStorage, sessionStorage, history.state]
    .some(store => JSON.stringify(store).includes(JSON.stringify(value).slice(1, -1))), body), false);
  await page.click("[data-submit-comment]");
  await page.locator(".p-comment").filter({ hasText: item.title }).first().waitFor();
  assert.deepEqual(fault.keys, [fault.keys[0], fault.keys[0]]);
  assert.equal(posts(), 1);
  assert.equal((await ledger()).operations.length, 1);
  await page.reload();
  assert.equal(await text.inputValue(), "");
});

each("explicitly discard undelivered input without publishing", async ({ page, open, item, posts }) => {
  const fault = interrupt(page, false);
  await fault.setup();
  await open();
  await showDiscussion(page);
  await page.fill("#newCommentBody", item.title);
  await page.click("[data-save-comment-draft]");
  await fault.interrupted;
  await page.getByRole("button", { name: "重试核对操作记录" }).waitFor();
  await page.reload();
  await showDiscussion(page);
  await page.getByRole("button", { name: "丢弃暂存" }).click();
  await page.getByText("已清除本机暂存。").waitFor();
  assert.equal(await page.inputValue("#newCommentBody"), "");
  await page.reload();
  assert.equal(await page.inputValue("#newCommentBody"), "");
  assert.equal(posts(), 0);
});

for (const outcome of ["succeeded", "unknown", "failed"]) {
  for (const edited of [true, false]) {
    each("late issue receipt " + outcome + " edited=" + edited, async ({ page, item, url, posts, ledger, mock, project, side, t }) => {
      const fault = interrupt(page, true);
      await fault.setup();
      await page.goto(url);
      await page.click("#newIssueButton");
      const title = page.locator("#createIssueTitleInput");
      const body = page.locator("#createIssueBodyInput");
      const publish = page.locator("#submitCreateIssue");
      await title.fill(item.title);
      await body.fill(item.title);
      mock.failReadback = outcome === "unknown";
      mock.rejectWrite = outcome === "failed";
      await publish.click();
      await fault.interrupted;
      const retry = page.getByRole("button", { name: "重新核对" });
      await retry.waitFor();
      if (edited) {
        await title.fill(item.title.slice(1));
        await body.fill(item.title + "\n" + item.title);
      }
      await retry.click();
      if (!edited && outcome === "succeeded") {
        await page.locator("#reader[open] .p-body-card").waitFor();
      } else {
        await page.locator("#saveCreateIssueDraft:enabled").waitFor();
        assert.ok(await page.isVisible("#createIssueDialog"));
        assert.equal(await page.locator("#reader[open]").count(), 0);
        assert.equal(await title.inputValue(), edited ? item.title.slice(1) : item.title);
        assert.equal(await body.inputValue(), edited ? item.title + "\n" + item.title : item.title);
      }
      const { operations } = await ledger();
      const [op] = operations;
      const feedback = await page.innerText("#createIssueFeedback");
      t.diagnostic(JSON.stringify({ feedback, posts: posts(), outcome: op.remoteOutcome, target: op.target,
        verification: op.verificationState, projection: op.projectionState }));
      assert.equal(fault.keys.length, 1);
      assert.deepEqual(operations.map(o => o.clientRequestId), fault.keys);
      assert.equal(posts(), 1);
      assert.equal(mock.calls.find(c => c.method === "POST").path,
        (side === "gh" ? "/repositories/" : "/projects/") + project + "/issues");
      assert.equal(op.remoteOutcome, outcome);
      if (outcome === "succeeded") {
        assert.equal(op.verificationState, "verified");
        assert.equal(op.projectionState, "applied");
        assert.equal(op.target.kind, "issue");
        assert.ok(op.target.displayNumber);
        if (edited) {
          assert.equal(feedback, `上次提交已确认创建 #${op.target.displayNumber}，请勿重复提交。当前编辑尚未提交。`);
          assert.ok(await page.isVisible("#createIssueFeedback"));
        }
      } else {
        assert.doesNotMatch(feedback, /已确认创建|已创建|#\d+/);
        assert.ok(await publish.isDisabled());
        if (outcome === "unknown") await page.getByRole("button", { name: "核验创建结果" }).waitFor();
      }
    });
  }
}

each("late issue receipt stays with the original authorization", async ({ page, url, item, rotate, posts, ledger }) => {
  const fault = interrupt(page, true);
  await fault.setup();
  await page.goto(url);
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", item.title);
  await page.click("#submitCreateIssue");
  await fault.interrupted;
  await page.getByRole("button", { name: "重新核对" }).waitFor();
  const [op] = (await ledger()).operations;
  assert.equal(op.remoteOutcome, "succeeded");
  rotate(2);
  await page.reload();
  await page.click("#newIssueButton");
  await page.locator("#saveCreateIssueDraft:enabled").waitFor();
  assert.equal(await page.inputValue("#createIssueTitleInput"), "");
  assert.equal(await page.innerText("#createIssueFeedback"), "");
  assert.equal(await page.locator("#reader[open]").count(), 0);
  assert.equal(posts(), 1);
  assert.equal(fault.keys.length, 1);
});

for (const delivered of [false, true]) {
  each("issue recovery after refresh with delivery " + delivered, async ({ page, item, url, posts, ledger }) => {
    const fault = interrupt(page, delivered);
    await fault.setup();
    await page.goto(url);
    await page.click("#newIssueButton");
    await page.fill("#createIssueTitleInput", item.title);
    await page.fill("#createIssueBodyInput", item.title);
    await page.click("#submitCreateIssue");
    await fault.interrupted;
    await page.getByRole("button", { name: "重新核对" }).waitFor();
    await page.reload();
    await page.click("#newIssueButton");
    if (!delivered) {
      await page.locator("#submitCreateIssue:enabled").waitFor();
      assert.ok(await page.inputValue("#createIssueTitleInput") === item.title);
      assert.ok(await page.inputValue("#createIssueBodyInput") === item.title);
      assert.equal(posts(), 0);
      await page.click("#submitCreateIssue");
    }
    await page.locator("#reader[open] .p-body-card").waitFor();
    if (!delivered) assert.equal(fault.keys[0], fault.keys[1]);
    const { operations } = await ledger();
    assert.deepEqual(operations.map(op => op.clientRequestId), [fault.keys[0]]);
    assert.equal(posts(), 1);
  });
}

for (const mode of ["rotation", "revocation"]) {
  each("authorization " + mode + " removes stale recovery data", async ({ page, open, item, rotate, posts, side, url }) => {
    const fault = interrupt(page, false);
    await fault.setup();
    await open();
    await showDiscussion(page);
    const text = page.locator("#newCommentBody");
    await text.fill(item.title);
    await page.click("[data-save-comment-draft]");
    await fault.interrupted;
    await page.getByRole("button", { name: "重试核对操作记录" }).waitFor();
    if (side === "gh") {
      await page.goto(url.replace("1001", "1002") + "&show=" + item.id);
      assert.equal(await text.inputValue(), "");
    }
    if (mode === "rotation") {
      rotate(2);
      await open();
      assert.equal(await text.inputValue(), "");
      rotate(1);
    } else {
      await page.route("**/operations", r => r.fulfill({ status: 403, json: { error: {
        code: "ISSUE_ACCESS_DENIED", message: "失权", retryable: false,
      } } }), { times: 1 });
      const denied = page.waitForResponse(r => r.status() === 403);
      await open();
      await denied;
      await page.locator("#reader[open]").waitFor({ state: "detached" });
    }
    await open();
    assert.ok(await text.inputValue() === "", "the invalidated intent must stay cleared");
    assert.equal(posts(), 0);
  });
}

for (const mode of ["draft", "published", "unknown"]) {
  each("reload reconciles lost " + mode + " receipt without replay", async ({ page, open, item, mock, posts, ledger }) => {
    const fault = interrupt(page, true);
    await fault.setup();
    await open();
    await showDiscussion(page);
    mock.failReadback = mode === "unknown";
    await page.fill("#newCommentBody", item.title);
    await page.click(mode === "draft" ? "[data-save-comment-draft]" : "[data-submit-comment]");
    await fault.interrupted;
    await page.getByRole("button", { name: "重试核对操作记录" }).waitFor();
    await page.reload();
    await showDiscussion(page);
    await page.locator("#newCommentBody").waitFor();
    if (mode === "unknown") {
      await page.locator("[data-verify-unknown]").waitFor();
      assert.ok(await page.locator("[data-submit-comment]").isDisabled());
      mock.failReadback = false;
      await page.click("[data-verify-unknown]");
      await page.locator("[data-submit-comment]:enabled").waitFor();
    }
    assert.equal(await page.inputValue("#newCommentBody"), "");
    assert.match(await page.innerText("#readerStatus"), mode === "draft" ? /本地草稿/ : /平台回读/);
    const { operations } = await ledger();
    assert.deepEqual(operations.map(op => op.clientRequestId), fault.keys);
    assert.equal(fault.keys.length, 1);
    assert.equal(posts(), mode === "draft" ? 0 : 1);
  });
}

async function writePrompts({ page, open, url }, disabled) {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(url);
  await page.click("#newIssueButton");
  await page.locator("#saveCreateIssueDraft:enabled").waitFor();
  assert.equal(await page.isDisabled("#submitCreateIssue"), disabled);
  const policy = await page.innerText("#createIssuePolicy");
  const drafts = await page.innerText("#createDraftList");
  assert.ok(await page.locator("#createIssueDialog .dialog-body").evaluate(e => e.scrollWidth <= e.clientWidth));
  await open();
  await showDiscussion(page);
  await page.locator("[data-submit-comment]").waitFor();
  assert.equal(await page.isDisabled("[data-submit-comment]"), disabled);
  assert.ok(await page.locator(".reader-writeback").evaluate(e => e.scrollWidth <= e.clientWidth));
  const hint = await page.innerText(".comment-actions");
  await page.keyboard.press("Escape");
  await page.locator("#reader[open]").waitFor({ state: "detached" });
  return { policy, drafts, hint };
}

each("write prompts explain the default remote lock", async ctx => {
  const { policy, hint } = await writePrompts(ctx, true);
  for (const text of [policy, hint]) assert.match(text, /远端写入默认关闭/);
  assert.equal(ctx.posts(), 0);
}, undefined, { isolatedWriteTest: false });

each("issue and comment explain pending authorization after role recovery", async ctx => {
  const { page, item, mock, url, ledger, posts, project } = ctx;
  const command = async (id, status) => {
    for (const [action, payload] of [
      ["create-issue", { title: item.title, body: item.body ?? "" }],
      ["create-comment", { iid: item.id, body: item.title }],
    ]) {
      const reply = await page.request.post(new URL("/api/v2/projects/" + project + "/commands", url).href, {
        data: { action, clientRequestId: action + id, payload },
      });
      assert.equal(reply.status(), status);
    }
  };
  // D3：首次提示从仅列字段限制改为说明提交时校验权限。项目角色不能证明平台已授权。
  const initial = await writePrompts(ctx, false);
  const fieldHelp = "仅创建标题与正文。请在平台原页设置标签与父单。";
  assert.equal(initial.policy, "提交时由平台检查写入权限。 " + fieldHelp);
  assert.ok(initial.hint.includes("发布到 #" + item.id));
  assert.match(initial.hint, /提交时由平台检查写入权限。/);
  assert.doesNotMatch(initial.hint, /项目角色|已授权/);
  mock.rejectWrite = true;
  await command("refused", 403);
  const denied = await writePrompts(ctx, true);
  for (const text of [denied.policy, denied.hint]) assert.match(text, /平台已拒绝.*手动刷新项目.*草稿不会自动提交/);
  mock.rejectWrite = false;
  const sync = await page.request.post(new URL("/api/projects/" + project + "/sync", url).href, { data: { reason: "manual" } });
  assert.equal(sync.status(), 200);
  const { capabilities, drafts } = await ledger();
  assert.equal(drafts.length, 2);
  assert.equal(capabilities.createIssue.authorized, "unknown");
  assert.equal(capabilities.createComment.authorized, "unknown");
  const restored = await writePrompts(ctx, false);
  assert.ok(restored.policy.includes(fieldHelp));
  assert.ok(restored.hint.includes("发布到 #" + item.id));
  for (const text of [restored.policy, restored.hint]) {
    assert.match(text, /已核实项目角色。提交时由平台检查写入权限。/);
    assert.doesNotMatch(text, /已授权|已发布|已创建|自动重试/);
  }
  assert.equal(posts(), 2);
  mock.failReadback = true;
  await command("unverified", 200);
  const blocked = await writePrompts(ctx, true);
  assert.match(blocked.drafts, /创建结果未知/);
  assert.match(blocked.hint, /暂停写入/);
  assert.doesNotMatch(blocked.policy + blocked.hint, /提交时由平台检查写入权限/);
  assert.equal(posts(), 4);
});
