import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

delete process.env.WAYFINDER_REMOTE_WRITES;
let browser;
before(async () => { browser = await chromium.launch({ channel: "chrome" }); });
after(async () => { await browser?.close(); });

function each(name, scenario) {
  for (const side of ["gh", "gl"]) test(side + " " + name, async () => {
    const workspace = await startReviewWorkspace({ isolatedWriteTest: true });
    const base = workspace[side + "Base"];
    const project = side === "gh" ? 1001 : 2390;
    const mock = workspace[side + "Mock"];
    const fixture = side === "gh" ? "recorded-github-parking-agents-20261129" :
      hasPrivateGitLab ? "recorded-gitlab-aes-agent-20261129" : "gitlab-unknown-blocks-incoming-open";
    const item = loadIssueFixture(fixture).issues[0];
    const page = await browser.newPage({ viewport: { width: 760, height: 850 }, serviceWorkers: "block" });
    page.setDefaultTimeout(3500);
    const url = base + "/?project=" + project;
    const open = () => page.goto(url + "&show=" + item.id, { waitUntil: "domcontentloaded" });
    const posts = () => mock.calls.filter(c => c.method === "POST").length;
    const ledger = async () => (await fetch(base + "/api/v2/projects/" + project + "/operations")).json();
    try {
      assert.equal(new URL(base).hostname, "127.0.0.1");
      assert.equal(mock.address().address, "127.0.0.1");
      await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await scenario({ page, open, ledger, posts, item, url, mock });
    } finally {
      await page.close();
      await workspace.close();
    }
  });
}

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
    const source = page.locator(".p-body-source summary");
    await source.click();
    hold.resolve();
    await page.locator("[data-submit-comment]:enabled").waitFor();
    assert.ok(await source.evaluate(e => e.parentElement.open && e === document.activeElement));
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
  const input = page.locator("#newCommentBody");
  const save = page.locator("[data-save-comment-draft]");
  await input.fill(item.title);
  const recovered = page.waitForResponse(r => sent.length === 1 && r.url().endsWith("/operations"));
  await save.click();
  await recovered;
  await page.keyboard.press("Escape");
  await row.click();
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
  const retry = page.getByRole("button", { name: "重试核对操作记录" });
  await retry.waitFor();
  assert.equal(await page.locator(".p-body-card").count(), 1);
  assert.equal(await page.locator("[data-submit-comment]:enabled").count(), 0);
  failing = false;
  await retry.click();
  await page.locator("[data-submit-comment]:enabled").waitFor();
  assert.equal(posts(), 0);
});
