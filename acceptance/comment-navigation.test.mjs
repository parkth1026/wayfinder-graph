import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

const sample = loadIssueFixture("recorded-github-parking-agents-20261129").issues.find(i => i.id === 171).title;

async function setup(t, hub = false) {
  const w = await startReviewWorkspace({ hub, isolatedWriteTest: true });
  t.after(() => w.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  for (const base of [w.ghBase, w.glBase]) assert.equal(new URL(base).hostname, "127.0.0.1");
  await page.route("**/*", route => [w.ghBase, w.glBase, w.hubBase].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const posts = () => w.ghMock.calls.filter(c => c.method === "POST").length;
  let commands = 0;
  page.on("request", request => {
    if (request.url().endsWith("/commands")) commands++;
  });
  const box = page.locator("#newCommentBody");
  const discuss = async () => {
    await page.getByRole("tab", { name: /^讨论/ }).click();
    await box.waitFor();
  };
  const open = async (name = "workflow-lab") => {
    await page.locator('[data-row-open="171"]').click();
    await page.locator("#readerProject").filter({ hasText: name }).waitFor();
    await discuss();
  };
  const check = async action => {
    const state = await box.evaluate(el => ({ length: el.value.length, focus: el === document.activeElement }));
    console.log({ action, project: new URL(page.url()).searchParams.get("project"), ...state, commands, posts: posts() });
    const dir = process.env.COMMENT_EVIDENCE;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, action + ".aria.yml"), await page.locator("body").ariaSnapshot());
      await page.screenshot({ path: join(dir, action + ".png") });
    }
    return { ...state, commands };
  };
  const close = () => page.click("#readerReturnList");
  await page.goto(w.ghEntry + "?project=1002&view=billboard");
  await open();
  return { page, box, open, close, discuss, check, posts, w };
}

test("unsaved comments survive reopening and switching projects with the same issue number", async t => {
  const { page, box, open, close, check, posts } = await setup(t);
  await box.fill(sample);
  await close();
  await open();
  await check("reopen");
  assert.equal(await box.inputValue(), sample);
  for (const name of ["parking-agents", "workflow-lab"]) {
    await close();
    await page.click("#repository");
    await page.locator("#repositoryOptions .repo-choice").filter({ hasText: name }).click();
    await open(name);
    assert.equal((await check(name)).commands, 0);
    assert.equal(await box.inputValue(), name === "parking-agents" ? "" : sample);
    if (name === "parking-agents") await box.fill(sample.slice(1));
  }
  assert.equal(posts(), 0);
});

test("refreshing discussion preserves the active comment", async t => {
  const { page, box, check } = await setup(t);
  const held = page.waitForRequest("**/*171*");
  const gate = Promise.withResolvers();
  await page.route("**/*171*", async r => { await gate.promise; await r.continue(); }, { times: 1 });
  await page.click("[data-refresh-comments]");
  await held;
  await box.fill(sample);
  await box.press("ArrowLeft");
  const old = await box.elementHandle();
  gate.resolve();
  await old.waitForElementState("hidden");
  await box.waitFor();
  const state = await check("refresh-discussion");
  assert.equal(await box.inputValue(), sample);
  assert.equal(state.focus, true);
  assert.equal(await box.evaluate(el => el.selectionStart), sample.length - 1);
});

test("history restores the correct edit and discarding affects only the current issue", async t => {
  const { page, box, open, close, check, posts } = await setup(t);
  await box.fill(sample);
  await page.getByText(/未保存的评论只保留在当前页面/).waitFor();
  await close();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
  await open("parking-agents");
  await box.fill(sample.slice(1));
  await close();
  await page.goBack();
  await open();
  await check("history-back");
  assert.equal(await box.inputValue(), sample);
  await page.getByRole("button", { name: "放弃本次编辑" }).click();
  assert.equal(await box.inputValue(), "");
  await close();
  await page.goForward();
  await open("parking-agents");
  await check("history-forward");
  assert.equal(await box.inputValue(), sample.slice(1));
  await close();
  await page.goBack();
  await open();
  assert.equal(await box.inputValue(), "");
  assert.equal(posts(), 0);
});

test("cancel reload and connection switch without losing a hidden edit", async t => {
  const { page, box, close, open, check, posts } = await setup(t, true);
  await box.fill(sample);
  const cancel = async action => {
    const dialog = page.waitForEvent("dialog");
    const navigation = action().catch(error => {
      if (!error.message.includes("ERR_ABORTED")) throw error;
    });
    const prompt = await dialog;
    assert.equal(prompt.type(), "beforeunload");
    await prompt.dismiss();
    await navigation;
  };
  await cancel(() => page.evaluate(() => location.reload()));
  await check("reload-cancel");
  assert.equal(await box.inputValue(), sample);
  await close();
  await page.click("#connectionButton");
  await cancel(() => page.getByRole("button", { name: "切换", exact: true }).click());
  assert.ok(await page.getByRole("button", { name: "切换", exact: true }).isEnabled());
  await page.click('[data-close="connectionDialog"]');
  await open();
  await check("connection-cancel");
  assert.equal(await box.inputValue(), sample);
  assert.equal(posts(), 0);
});

test("a late draft receipt preserves newer text and reload restores only the saved draft", async t => {
  const { page, box, open, close, check, posts, discuss } = await setup(t);
  const gate = Promise.withResolvers();
  const sent = page.waitForRequest("**/commands");
  await page.route("**/commands", async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await box.fill(sample);
  await page.click("[data-save-comment-draft]");
  await sent;
  await close();
  await open();
  assert.equal(await box.inputValue(), sample);
  await box.fill(sample.slice(1));
  const ack = page.waitForResponse("**/commands");
  gate.resolve();
  assert.equal((await ack).status(), 200);
  await close();
  await open();
  const saved = page.locator(".draft-content").filter({ hasText: sample });
  await saved.waitFor();
  assert.equal((await check("late-receipt")).commands, 1);
  assert.equal(await box.inputValue(), sample.slice(1));
  await page.getByRole("button", { name: "放弃本次编辑" }).click();
  await page.reload();
  await discuss();
  await saved.waitFor();
  assert.equal(await box.inputValue(), "");
  assert.equal(posts(), 0);
});

for (const [status, code] of [[409, "IDENTITY_CHANGED"], [409, "AUTH_GENERATION_CHANGED"], [401, "IDENTITY_CHANGED"], [403, "ISSUE_ACCESS_DENIED"]]) {
  test(code + " removes the unsubmitted edit", async t => {
    const { page, box, open, close, posts } = await setup(t);
    await box.fill(sample);
    await close();
    await page.route("**/operations", route => route.fulfill({ status, json: { error: {
      code, message: "失权", retryable: false,
    } } }), { times: 1 });
    const denied = page.waitForResponse(r => r.status() === status);
    await page.click('[data-row-open="171"]');
    await denied;
    await page.locator("#reader[open]").waitFor({ state: "detached" });
    assert.equal(await page.locator("#newCommentBody").count(), 0);
    const prompt = [];
    page.on("dialog", async d => { prompt.push(d.type()); await d.accept(); });
    await page.reload();
    assert.deepEqual(prompt, []);
    await open();
    assert.equal(await box.inputValue(), "");
    assert.equal(posts(), 0);
  });
}

test("another tab losing project access clears that project's hidden edit", async t => {
  const { page, box, close, open, check, w } = await setup(t);
  await box.fill(sample);
  await close();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
  await open("parking-agents");
  await box.fill(sample.slice(1));
  const second = await page.context().newPage();
  second.setDefaultTimeout(6000);
  await second.route("**/*", r => new URL(r.request().url()).origin === w.ghBase ? r.continue() : r.abort());
  await second.route("**/operations", r => r.fulfill({ status: 403, json: { error: {
    code: "ISSUE_ACCESS_DENIED", message: "失权", retryable: false,
  } } }));
  const denied = second.waitForResponse(r => r.status() === 403);
  await second.goto(w.ghEntry + "?project=1002&view=billboard&show=171");
  await denied;
  await second.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  await second.close();
  assert.equal(await box.inputValue(), sample.slice(1));
  await close();
  await page.goBack();
  await open();
  await check("inactive-revoked");
  assert.equal(await box.inputValue(), "");
});

test("a delayed backend recovery does not auto-reload over a new comment", async t => {
  const { page, box, close, open, check, posts } = await setup(t);
  await close();
  const gate = Promise.withResolvers();
  let probes = 0;
  await page.route("**/api/backend", async route => {
    probes++;
    if (probes === 1) return route.abort();
    if (probes === 3) await gate.promise;
    await route.continue();
  });
  const failed = page.waitForEvent("requestfailed", r => r.url().endsWith("/api/backend"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await failed;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    resolve();
  })));
  await open();
  await box.fill(sample);
  const prompts = [];
  page.on("dialog", async d => { prompts.push(d.type()); await d.dismiss(); });
  const recovered = page.waitForResponse(r => r.url().endsWith("/api/backend") && probes === 3);
  gate.resolve();
  assert.equal((await recovered).status(), 200);
  await close();
  await open();
  await check("backend-recovered");
  assert.deepEqual(prompts, []);
  assert.equal(await box.inputValue(), sample);
  assert.equal(posts(), 0);
});

test("confirming reload drops plain edits without recovering or sending an intent", async t => {
  const { page, box, discuss, check, posts } = await setup(t);
  await box.fill(sample);
  const prompts = [];
  page.on("dialog", async d => { prompts.push(d.type()); await d.accept(); });
  await page.reload();
  await discuss();
  assert.deepEqual(prompts, ["beforeunload"]);
  assert.equal((await check("reload-confirm")).commands, 0);
  assert.equal(await box.inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "丢弃暂存" }).count(), 0);
  assert.equal(await page.locator(".draft-content").count(), 0);
  assert.equal(posts(), 0);
});

test("160ms polling keeps accepting keys while operations are stalled", async t => {
  const { page, box } = await setup(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route("**/issues/171?refresh=notes", async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.subResources.comments.refreshState = "refreshing";
    await route.fulfill({ response, json });
  });
  const first = page.waitForResponse("**/operations");
  const poll = page.waitForRequest("**/issues/171");
  await page.click("[data-refresh-comments]");
  await first;
  await box.fill(sample);
  await box.press("ArrowLeft");
  const stalled = page.waitForRequest("**/operations");
  await page.route("**/operations", async route => {
    await gate.promise;
    await route.continue().catch(() => {});
  }, { times: 1 });
  await poll;
  await stalled;
  await page.keyboard.insertText(sample);
  assert.equal(await page.evaluate(() => document.activeElement.id), "newCommentBody");
  const old = await box.elementHandle();
  gate.resolve();
  await old.waitForElementState("hidden");
  await page.locator("[data-save-comment-draft]:enabled").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), "newCommentBody");
  assert.equal(await box.inputValue(), sample.slice(0, -1) + sample + sample.slice(-1));
});

for (const create of [false, true]) test("definite refusal preserves " + (create ? "issue" : "comment") + " input and reason", async t => {
  const { page, box, close, posts } = await setup(t);
  if (create) {
    await close();
    await page.click("#newIssueButton");
  }
  const input = create ? page.locator("#createIssueTitleInput") : box;
  const status = page.locator(create ? "#createIssueFeedback" : "#readerStatus");
  if (create) await page.locator("#submitCreateIssue:enabled").waitFor();
  await input.fill(sample);
  await page.route("**/commands", route => route.fulfill({ status: 403, json: {
    error: { code: "CAPABILITY_FORBIDDEN", message: "拒绝本次写入", retryable: false },
  } }));
  const rechecked = page.waitForResponse("**/operations");
  await page.click(create ? "#submitCreateIssue" : "[data-submit-comment]");
  await rechecked;
  await page.locator(create ? "#submitCreateIssue:enabled" : "#reader[open] #newCommentBody:enabled").waitFor();
  assert.equal(await input.inputValue(), sample);
  assert.equal(await page.getByText("丢弃暂存").count(), 0);
  assert.match(await status.innerText(), /拒绝本次写入/);
  assert.equal(posts(), 0);
});

for (const create of [false, true]) test("a refused retry retains the original pending key for " + (create ? "issue" : "comment"), async t => {
  const { page, box, close, posts } = await setup(t);
  if (create) {
    await close();
    await page.click("#newIssueButton");
  }
  const input = create ? page.locator("#createIssueTitleInput") : box;
  const submit = page.locator(create ? "#saveCreateIssueDraft" : "[data-save-comment-draft]");
  const status = page.locator(create ? "#createIssueFeedback" : "#readerStatus");
  const keys = [];
  await page.route("**/commands", route => {
    keys.push(route.request().postDataJSON().clientRequestId);
    if (keys.length === 1) return route.fulfill({ status: 500, json: { error: { code: "UNKNOWN", message: "结果未知" } } });
    if (keys.length === 2) return route.fulfill({ status: 409, json: { error: {
      code: "TARGET_WRITE_BARRIER_UNKNOWN", message: "请先核验原操作",
    } } });
    return route.continue();
  });
  await input.fill(sample);
  await submit.click();
  const discard = page.getByText("丢弃暂存");
  await discard.waitFor();
  await submit.click();
  await status.filter({ hasText: /请先核验原操作/ }).waitFor();
  await discard.waitFor();
  assert.equal(await input.inputValue(), sample);
  await submit.click();
  await page.locator(create ? "#createDraftList button" : ".draft-content").filter({ hasText: sample }).waitFor();
  assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
  assert.equal(posts(), 0);
});

test("identity revocation with no selected project drops hidden comment and new issue", async t => {
  const { page, box, close } = await setup(t);
  await box.fill(sample);
  await close();
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", sample);
  await page.click('[data-close="createIssueDialog"]');
  await page.evaluate(() => {
    history.pushState({ ...history.state, projectId: null, reader: null, allProjects: false }, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  });
  await page.locator("#emptyState").waitFor();
  await page.evaluate(() => {
    const key = "wayfinder-graph-offline-v2";
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  const prompts = [];
  page.on("dialog", async d => { prompts.push(d.type()); await d.accept(); });
  await page.reload();
  assert.deepEqual(prompts, []);
});

test("recovery prompts instead of replacing hidden comment and new issue input", async t => {
  const { page, box, open, close, w, posts } = await setup(t);
  const projects = await (await page.request.get(w.ghBase + "/api/projects")).json();
  const project = projects.projects.find(p => String(p.id) === "1002");
  await box.fill(sample);
  await close();
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", sample.slice(1));
  await page.click('[data-close="createIssueDialog"]');
  await page.route("**/api/projects", route => route.request().method() === "POST"
    ? route.fulfill({ json: { project } }) : route.abort(), { times: 2 });
  await page.click("#repository");
  await page.fill("#repositoryAddress", project.path);
  const failed = page.waitForEvent("requestfailed", r => r.url().endsWith("/api/projects"));
  await page.click("#checkRepository");
  await failed;
  await page.click('[data-close="repositoryDialog"]');
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator("#bootBar").filter({ hasText: /连接已恢复/ }).waitFor();
  await page.locator("#bootBar button").filter({ hasText: "重新加载" }).waitFor();
  await page.click("#newIssueButton");
  assert.equal(await page.inputValue("#createIssueTitleInput"), sample.slice(1));
  await page.click('[data-close="createIssueDialog"]');
  await open();
  assert.equal(await box.inputValue(), sample);
  assert.equal(posts(), 0);
});

test("a late issue receipt cannot replace newer input", async t => {
  const { page, close, posts } = await setup(t);
  await close();
  await page.click("#newIssueButton");
  const title = page.locator("#createIssueTitleInput");
  await title.fill(sample);
  await page.route("**/commands", async route => {
    await route.fetch();
    await page.route("**/operations", r => r.abort(), { times: 1 });
    await route.abort();
  }, { times: 1 });
  await page.click("#saveCreateIssueDraft");
  const retry = page.getByRole("button", { name: "重新核对" });
  await retry.waitFor();
  await title.fill(sample.slice(1));
  await retry.click();
  await page.locator("#createDraftList button").filter({ hasText: sample }).waitFor();
  assert.equal(await title.inputValue(), sample.slice(1));
  assert.equal(posts(), 0);
});

for (const code of ["IDENTITY_CHANGED", "AUTH_GENERATION_CHANGED"]) test("command 409 clears reader for " + code, async t => {
  const { page, box, posts } = await setup(t);
  await box.fill(sample);
  await page.route("**/commands", route => route.fulfill({ status: 409,
    json: { error: { code, message: "授权已变化", retryable: false } } }));
  await page.click("[data-submit-comment]");
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  assert.equal(await page.locator("#reader[open], #newCommentBody").count(), 0);
  assert.equal(posts(), 0);
});

function overrideUser(mock, status, id) {
  const [serve] = mock.listeners("request");
  mock.removeListener("request", serve);
  mock.on("request", (req, res) => {
    if (!req.url.endsWith("/user")) return serve.call(mock, req, res);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id }));
  });
}

for (const side of ["gh", "gl"]) {
  for (const mode of ["changed", "unavailable", "malformed", "forbidden", "expired"]) {
    test(side + " write preflight " + mode, async t => {
      const w = await startReviewWorkspace({ isolatedWriteTest: true });
      t.after(() => w.close());
      const mock = w[side + "Mock"];
      assert.equal(mock.address().address, "127.0.0.1");
      const base = w[side + "Base"] + "/api/v2/projects/";
      const path = base + (side === "gh" ? 1002 : 2390);
      const other = base + (side === "gh" ? 1001 : 2390);
      const read = () => fetch(other + "/operations", { redirect: "error" });
      const access = (await (await read()).json()).accessContext;
      if (mode === "forbidden") mock.rejectWrite = true;
      else if (mode === "malformed") mock.identityMismatch = true;
      else overrideUser(mock, mode === "expired" ? 401 : mode === "unavailable" ? 503 : 200, Number(access.principalId) + 1);
      const response = await fetch(path + "/commands", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedAccess: access, clientRequestId: mode, action: "create-issue", payload: { title: sample, body: "" } }),
      });
      const code = (await response.json()).error?.code;
      const after = await read();
      const posts = mock.calls.filter(c => c.method === "POST").length;
      console.log({ side, mode, code, status: response.status, read: after.status, posts });
      assert.equal(posts, mode === "forbidden" ? 1 : 0);
      const revoked = mode === "changed" || mode === "expired";
      assert.equal(after.status, revoked ? response.status : 200);
      if (revoked) assert.equal((await after.json()).error.code, code);
      else assert.deepEqual((await after.json()).accessContext, access);
      assert.equal(response.status, mode === "expired" ? 401 : 403);
      assert.equal(code, mode === "expired" ? "AUTH_EXPIRED" : mode === "changed" ? "IDENTITY_MISMATCH" :
        mode === "forbidden" ? "WRITE_FORBIDDEN" : "WRITE_REJECTED");
    });
  }
}

test("write preflight account change clears the reader and hidden edits", async t => {
  const { page, box, close, open, posts, w } = await setup(t);
  await box.fill(sample);
  await close();
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", sample);
  await page.click('[data-close="createIssueDialog"]');
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
  await open("parking-agents");
  await box.fill(sample.slice(1));
  await page.evaluate(async ({ access, sample }) => {
    const { intentSlot } = await import("/write-intent.js");
    const next = { ...access, authGeneration: access.authGeneration + 1 };
    window.slots = [intentSlot(access, 1001, 171), intentSlot(access, 1002), intentSlot(next, 1002)];
    for (const slot of window.slots.slice(1)) {
      await slot.save({ clientRequestId: "saved", body: sample, draft: true });
    }
  }, { access: w.ghBackend.currentAccessContext(), sample });
  overrideUser(w.ghMock, 200, Number(w.ghBackend.identity.id) + 1);
  const response = page.waitForResponse("**/commands");
  await page.click("[data-submit-comment]");
  assert.equal((await (await response).json()).error.code, "IDENTITY_MISMATCH");
  assert.equal(posts(), 0);
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  assert.equal(await page.locator("#reader[open], #newCommentBody").count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("wayfinder-graph-offline-v2")), null);
  assert.deepEqual(await page.evaluate(async () => {
    const result = [];
    for (const slot of window.slots) result.push((await slot.load())?.body ?? null);
    return result;
  }), [null, null, sample]);
  const prompts = [];
  page.on("dialog", async d => { prompts.push(d.type()); await d.accept(); });
  await page.reload();
  assert.deepEqual(prompts, []);
});

for (const forbidden of [true, false]) test("write preflight keeps draft for " + (forbidden ? "write refusal" : "unavailable identity"), async t => {
  const { page, box, w, posts } = await setup(t);
  await box.fill(sample);
  if (forbidden) w.ghMock.rejectWrite = true;
  else overrideUser(w.ghMock, 503);
  const response = page.waitForResponse("**/commands");
  await page.click("[data-submit-comment]");
  const result = await response;
  assert.equal(result.status(), 403);
  assert.equal((await result.json()).error.code, forbidden ? "WRITE_FORBIDDEN" : "WRITE_REJECTED");
  const draft = page.locator("#reader[open] .draft-content").filter({ hasText: sample });
  await draft.waitFor();
  assert.match(await draft.innerText(), forbidden ? /平台拒绝写入/ : /无法确认原平台身份/);
  assert.equal(posts(), forbidden ? 1 : 0);
});

test("late mismatch revokes the same identity after a project switch", async t => {
  const { page, box, close, open, posts } = await setup(t);
  const gate = Promise.withResolvers();
  await page.route("**/commands", async route => {
    await gate.promise;
    await route.fulfill({ status: 403, json: { error: { code: "IDENTITY_MISMATCH", message: "身份已变化" } } });
  });
  await box.fill(sample);
  const sent = page.waitForRequest("**/commands");
  await page.click("[data-submit-comment]");
  await sent;
  await close();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
  await open("parking-agents");
  await box.fill(sample.slice(1));
  gate.resolve();
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  assert.equal(await page.locator("#reader[open]").count(), 0);
  assert.equal(posts(), 0);
});

test("late mismatch cannot revoke a new authorization generation", async t => {
  const { page, w, posts } = await setup(t);
  await page.route("**/commands", route => route.fulfill({
    status: 403, json: { error: { code: "IDENTITY_MISMATCH", message: "身份已变化" } },
  }));
  const result = await page.evaluate(async ({ access, sample }) => {
    const { createApi } = await import("/api.js");
    let revoked = false;
    const api = createApi(() => ({ epoch: 1, access }), () => { revoked = true; });
    const sent = api.submitCommand(1002, {
      clientRequestId: "stale", action: "create-comment", payload: { iid: 171, body: sample },
    });
    access = { ...access, authGeneration: access.authGeneration + 1 };
    return { code: await sent.catch(error => error.code), revoked };
  }, { access: w.ghBackend.currentAccessContext(), sample });
  assert.deepEqual(result, { code: "IDENTITY_MISMATCH", revoked: false });
  assert.equal(posts(), 0);
});

for (const side of ["gh", "gl"]) {
  for (const phase of ["post", "late-post", "readback"]) {
    test(side + " 401 during " + phase + " never repeats a write", async t => {
      const w = await startReviewWorkspace({ isolatedWriteTest: true });
      t.after(() => w.close());
      const mock = w[side + "Mock"];
      const backend = w[side + "Backend"];
      const path = w[side + "Base"] + "/api/v2/projects/" + (side === "gh" ? 1002 : 2390);
      const access = backend.currentAccessContext();
      const [serve] = mock.listeners("request");
      mock.removeListener("request", serve);
      let posts = 0, failures = 0;
      mock.on("request", (req, res) => {
        if (req.method === "POST") posts++;
        const intercept = phase === "readback" ? posts && req.method === "GET" && /\/issues\/\d+$/.test(req.url)
          : req.method === "POST";
        if (!intercept) return serve.call(mock, req, res);
        if (phase === "late-post") backend.authGeneration++;
        failures++;
        req.resume();
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end("{}");
      });
      const send = () => fetch(path + "/commands", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedAccess: access, clientRequestId: phase, action: "create-issue", payload: { title: sample, body: "" } }),
      });
      const first = await send();
      const { operation, error } = await first.json();
      const replay = await send();
      const read = await fetch(path + "/operations", { redirect: "error" });
      assert.equal(posts, 1);
      assert.equal(failures, 1);
      if (phase === "readback") {
        assert.equal(operation.remoteOutcome, "unknown");
        assert.equal(operation.blocksTargetWrites, true);
        assert.match(operation.target.stableId, /^\d+$/);
        assert.deepEqual((await replay.json()).operation, operation);
      } else if (phase === "late-post") {
        assert.equal(error.code, "AUTH_GENERATION_CHANGED");
        assert.equal(read.status, 200);
        assert.equal((await read.json()).accessContext.authGeneration, access.authGeneration + 1);
      } else {
        assert.equal(first.status, 401);
        assert.equal(error.code, "AUTH_EXPIRED");
        assert.equal(replay.status, 401);
        assert.equal(read.status, 401);
        assert.equal((await read.json()).error.code, "AUTH_EXPIRED");
      }
    });
  }
}

test("late GET checks authorization independently of the project", async t => {
  const { page, w } = await setup(t);
  const result = await page.evaluate(async access => {
    const { createApi } = await import("/api.js");
    const original = globalThis.fetch;
    const run = async (status, epoch, next) => {
      const state = { epoch: 1, access };
      let denied = 0;
      const api = createApi(() => state, () => denied++);
      const gate = Promise.withResolvers();
      globalThis.fetch = (url, options) => String(url).includes("1002/operations") ? gate.promise : original(url, options);
      const pending = api.operations(1002).then(() => "accepted", error => error.name);
      state.epoch = epoch;
      state.access = next;
      gate.resolve(Response.json(status === 200 ? {
        projectId: "1002", backendId: access.bindingId, identityId: access.principalId,
        platform: access.platform, accessContext: access, operations: [],
      } : { error: { code: status === 401 ? "AUTH_EXPIRED" : "ISSUE_ACCESS_DENIED" } }, { status }));
      return [await pending, denied];
    };
    try {
      const next = { ...access, authGeneration: access.authGeneration + 1 };
      return {
        same: (await run(401, 2, access))[1],
        project: (await run(403, 2, access))[1],
        changed: (await run(401, 1, next))[1],
        account: (await run(401, 1, { ...access, principalId: access.principalId + "1" }))[1],
        stale: await run(200, 1, next),
        valid: await run(200, 1, access),
      };
    } finally {
      globalThis.fetch = original;
    }
  }, w.ghBackend.currentAccessContext());
  assert.deepEqual(result, { same: 1, project: 0, changed: 0, account: 0, stale: ["AbortError", 0], valid: ["accepted", 0] });
});

for (const action of ["sync", "projects"]) {
  for (const status of [401, 403]) test("late " + action + " " + status + " after project switch", async t => {
    const { page, w, close, open, box, check, posts } = await setup(t);
    const { errors } = await import("../server/lib/errors.ts");
    const error = status === 401 ? errors.authExpired("github.com") :
      action === "sync" ? errors.projectNotMember() : errors.permissionDenied();
    let commands = 0;
    page.on("request", request => {
      if (request.url().endsWith("/commands")) commands++;
    });
    const path = action === "sync" ? "/api/projects/1002/sync" : "/api/projects";
    const gate = Promise.withResolvers();
    let calls = 0;
    await page.route("**" + path, async route => {
      if (route.request().method() === "POST" && action === "projects") return route.continue();
      calls++;
      await gate.promise;
      await route.fulfill({ status: error.status, json: error.payload(w.ghBackend.backendId) });
    });
    await box.fill(sample);
    await close();
    const started = page.waitForRequest(r => r.url().endsWith(path) && r.method() === (action === "sync" ? "POST" : "GET"));
    if (action === "sync") await page.click("#syncButton");
    await page.click("#repository");
    if (action === "projects") {
      await page.fill("#repositoryAddress", "parkth1026/workflow-lab");
      await page.click("#checkRepository");
    }
    await started;
    await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
    await open("parking-agents");
    await box.fill(sample.slice(1));
    await page.evaluate(({ path, status }) => {
      const read = Response.prototype.text;
      window.consumed = new Promise(resolve => {
        Response.prototype.text = async function () {
          const body = await read.call(this);
          if (this.url.endsWith(path) && this.status === status) {
            Response.prototype.text = read;
            requestAnimationFrame(() => resolve(true));
          }
          return body;
        };
      });
    }, { path, status });
    const finished = page.waitForResponse(r => r.url().endsWith(path) && r.status() === status);
    gate.resolve();
    await (await finished).finished();
    await page.waitForFunction(() => window.consumed);
    const reader = await page.locator("#reader[open]").count();
    const summary = await page.textContent("#resultSummary");
    console.log({ action, status, calls, reader, summary, posts: posts() });
    assert.equal(calls, 1);
    assert.equal(posts(), 0);
    if (status === 401) {
      assert.equal(summary, "项目不可读取");
      assert.equal(reader, 0);
      assert.equal(await page.locator("#newIssueButton").isDisabled(), true);
      assert.equal(await page.evaluate(() => window.dispatchEvent(
        new Event("beforeunload", { cancelable: true }),
      )), true);
    } else {
      assert.equal(reader, 1);
      assert.equal(await box.inputValue(), sample.slice(1));
      assert.equal((await check(action + "-403")).commands, 0);
    }
    assert.equal(commands, 0);
  });
}


test("late sync and projects cannot return data or errors to another authorization", async t => {
  const { page, w, posts } = await setup(t);
  const result = await page.evaluate(async ({ access, other }) => {
    const { createApi } = await import("/api.js");
    const original = globalThis.fetch;
    const outcomes = [];
    let revoked = 0;
    try {
      for (const next of [{ ...access, authGeneration: access.authGeneration + 1 }, other]) {
        for (const action of ["sync", "projects"]) {
          for (const status of [200, 401, 403]) {
            const state = { epoch: 1, access };
            const api = createApi(() => state, () => revoked++);
            const gate = Promise.withResolvers();
            globalThis.fetch = (url, options) => String(url).endsWith(action === "sync" ? "/sync" : "/api/projects")
              ? gate.promise : original(url, options);
            const pending = action === "sync" ? api.sync(1002, "manual") : api.projects();
            state.access = next;
            gate.resolve(Response.json(status === 200 ? (action === "sync" ? { changes: [] } : { projects: [] })
              : { error: { code: status === 401 ? "AUTH_EXPIRED" : "PROJECT_NOT_MEMBER" } }, { status }));
            outcomes.push(await pending.then(() => "accepted", error => error.name));
          }
        }
      }
    } finally {
      globalThis.fetch = original;
    }
    return { outcomes, revoked };
  }, { access: w.ghBackend.currentAccessContext(), other: w.glBackend.currentAccessContext() });
  assert.deepEqual(result, { outcomes: Array(12).fill("AbortError"), revoked: 0 });
  assert.equal(posts(), 0);
});

test("late GitLab sync 401 revokes access after reselecting the project", async t => {
  const { page, w } = await setup(t);
  const { errors } = await import("../server/lib/errors.ts");
  await page.goto(w.glEntry + "?project=2390&view=billboard");
  await page.locator("#syncButton").filter({ hasText: "已同步" }).waitFor();
  const gate = Promise.withResolvers();
  let calls = 0;
  await page.route("**/api/projects/2390/sync", async route => {
    calls++;
    await gate.promise;
    const error = errors.authExpired("git.51vr.local");
    await route.fulfill({ status: error.status, json: error.payload(w.glBackend.backendId) });
  });
  const started = page.waitForRequest("**/api/projects/2390/sync");
  await page.click("#syncButton");
  await started;
  await page.click("#repository");
  await page.click("#repositoryOptions .repo-choice");
  await page.locator("#syncButton").filter({ hasText: "已同步" }).waitFor();
  gate.resolve();
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  assert.equal(await page.locator("#newIssueButton").isDisabled(), true);
  assert.equal(calls, 1);
  assert.equal(w.glMock.calls.filter(c => c.method === "POST").length, 0);
});

test("sync 403 revokes only the selected project and preserves the other comment", async t => {
  const { page, w, box, open, close, check, posts } = await setup(t);
  const { errors } = await import("../server/lib/errors.ts");
  await box.fill(sample);
  await close();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "parking-agents" }).click();
  await open("parking-agents");
  await box.fill(sample.slice(1));
  await close();
  let calls = 0;
  await page.route("**/api/projects/1001/sync", route => {
    calls++;
    const error = errors.projectNotMember();
    return route.fulfill({ status: error.status, json: error.payload(w.ghBackend.backendId) });
  });
  await page.click("#syncButton");
  await page.locator("#resultSummary").filter({ hasText: "项目不可读取" }).waitFor();
  await page.click("#repository");
  await page.locator("#repositoryOptions .repo-choice").filter({ hasText: "workflow-lab" }).click();
  await page.getByRole("button", { name: "事项", exact: true }).click();
  await open();
  assert.equal(await box.inputValue(), sample);
  assert.equal((await check("sync-other-project")).commands, 0);
  assert.equal(calls, 1);
  assert.equal(posts(), 0);
});
