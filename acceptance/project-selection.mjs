import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { test } from "node:test";
import { platformApi } from "../fixtures/index.mjs";
import { launchBrowser } from "./lib/browser.mjs";
import { addAndSync } from "./lib/harness.mjs";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";

async function setup(t) {
  mkdirSync("data/tmp", { recursive: true });
  const datasets = platformApi.generateDatasets();
  const mock = await startMockGitLab(datasets);
  t.after(() => mock.stop());
  const dataDir = mkdtempSync("data/tmp/selection-");
  let backend;
  t.after(async () => {
    await backend?.stop();
    rmSync(dataDir, { recursive: true });
  });
  backend = await startBackend({
    sourceBaseUrl: mock.baseUrl, token: "token-reviewer-fixed",
    dataDir, env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0" },
  });
  const alpha = await addAndSync(backend, mock, "team/alpha");
  const beta = await addAndSync(backend, mock, "team/beta");
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 760, height: 850 } });
  page.setDefaultTimeout(6000);
  await page.goto(backend.baseUrl + "/?project=" + alpha.id + "&view=billboard");
  await page.waitForSelector("body[data-app-ready] .record");
  return { page, mock, title: datasets.issues[beta.id][0].title, body: datasets.issues[beta.id][0].description };
}

async function select(page, project) {
  await page.locator("#repositoryOptions button").filter({ hasText: project }).click();
  await page.waitForSelector(".record");
}

test("late project detection preserves the selected project, history and open editor", async t => {
  const { page, mock, title, body } = await setup(t);
  mock.delays.push({ match: { path: "gamma" }, ms: 3400 });
  await page.click("#repository");
  await page.fill("#repositoryAddress", mock.baseUrl + "/team/gamma");
  const added = page.waitForResponse(r => r.url().endsWith("/api/projects") && r.request().method() === "POST");
  const listed = page.waitForResponse(r => r.url().endsWith("/api/projects") && r.request().method() === "GET");
  await page.click("#checkRepository");
  await select(page, "team/beta");
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", title);
  await page.fill("#createIssueBodyInput", body);
  const before = await page.evaluate(() => history.length);
  assert.equal(new URL(page.url()).searchParams.get("project"), "102");
  assert.equal((await added).status(), 200);
  await (await listed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).searchParams.get("project"), "102");
  assert.equal(await page.evaluate(() => history.length), before);
  assert.equal(await page.locator("#createIssueDialog").isVisible(), true);
  assert.equal(await page.inputValue("#createIssueTitleInput"), title);
  assert.equal(await page.inputValue("#createIssueBodyInput"), body);
  assert.match(await page.innerText("#createIssueTarget"), /team\/beta/);
  assert.equal(await page.isDisabled("#submitCreateIssue"), true);
  assert.equal(mock.entries.filter(e => e.method === "POST").length, 0);
});

test("switching and returning isolates unsaved input and local drafts by project", async t => {
  const { page, mock, title, body } = await setup(t);
  await page.click("#repository");
  await select(page, "team/beta");
  await page.click("#newIssueButton");
  await page.fill("#createIssueTitleInput", title);
  await page.fill("#createIssueBodyInput", body);
  await page.goBack();
  await page.waitForSelector(".record");
  await page.click("#newIssueButton");
  assert.match(await page.innerText("#createIssueTarget"), /team\/alpha/);
  assert.equal(await page.inputValue("#createIssueTitleInput"), "");
  assert.equal(await page.inputValue("#createIssueBodyInput"), "");
  await page.goForward();
  await page.waitForSelector(".record");
  await page.click("#newIssueButton");
  await page.waitForSelector("#saveCreateIssueDraft:enabled");
  assert.equal(await page.inputValue("#createIssueTitleInput"), title);
  assert.equal(await page.inputValue("#createIssueBodyInput"), body);
  const saved = page.waitForResponse("**/projects/102/commands");
  await page.click("#saveCreateIssueDraft");
  assert.equal((await saved).ok(), true);
  await page.locator("#createDraftList button").filter({ hasText: title }).waitFor();
  await page.goBack();
  await page.waitForSelector('body[data-project-id="101"] .record');
  await page.goForward();
  await page.waitForSelector('body[data-project-id="102"] .record');
  await page.click("#newIssueButton");
  await page.waitForSelector("#saveCreateIssueDraft:enabled");
  assert.equal(await page.innerText("#saveCreateIssueDraft"), "另存草稿");
  await page.reload();
  await page.waitForSelector(".record");
  await page.click("#newIssueButton");
  await page.locator("#createDraftList button").filter({ hasText: title }).click();
  assert.equal(await page.inputValue("#createIssueBodyInput"), body);
  await page.keyboard.press("Escape");
  await page.click("#repository");
  await select(page, "team/alpha");
  await page.click("#newIssueButton");
  await page.waitForSelector("#saveCreateIssueDraft:enabled");
  assert.equal(await page.innerText("#createDraftList"), "");
  assert.equal(mock.entries.filter(e => e.method === "POST").length, 0);
});

test("editing the address supersedes pending detection and leaves the new address usable", async t => {
  const { page, mock } = await setup(t);
  mock.delays.push({ match: { path: "gamma" }, ms: 600 });
  await page.click("#repository");
  await page.fill("#repositoryAddress", mock.baseUrl + "/team/gamma");
  const listed = page.waitForResponse(r => r.url().endsWith("/api/projects") && r.request().method() === "GET");
  await page.click("#checkRepository");
  await page.fill("#repositoryAddress", mock.baseUrl + "/team/beta");
  await (await listed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.isVisible("#repositoryDialog"), true);
  assert.equal(new URL(page.url()).searchParams.get("project"), "101");
  await page.click("#checkRepository");
  await page.waitForSelector('body[data-project-id="102"] .record');
});
