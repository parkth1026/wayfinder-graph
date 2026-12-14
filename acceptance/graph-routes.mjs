import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

async function open(t, project, fixture) {
  const githubFixture = fixture && loadIssueFixture(fixture);
  const review = await startReviewWorkspace({ isolatedWriteTest: false, githubFixture });
  t.after(() => review.close());
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  await page.goto((project === 2390 ? review.glBase : review.ghBase) + "/?project=" + project + "&view=billboard");
  await page.waitForSelector("body[data-app-ready]");
  return page;
}

function inspect() {
  const cards = new Map([...document.querySelectorAll(".atlas-issue")].map(n => [n.dataset.iid, n.getBoundingClientRect()]));
  const lines = [...document.querySelectorAll(".star-edge")];
  const tracks = new Map(), counts = new Map(), errors = new Set();
  const inside = (p, r, gap) => p.x >= r.left + gap && p.x <= r.right - gap &&
    p.y >= r.top + gap && p.y <= r.bottom - gap;
  for (const line of lines) {
    const { from, to } = line.dataset;
    const id = line.classList[1] + " " + from + "→" + to;
    const matrix = line.getScreenCTM(), length = line.getTotalLength();
    const screen = d => line.getPointAtLength(d).matrixTransform(matrix);
    if (!inside(screen(0), cards.get(from), -1) || !inside(screen(length), cards.get(to), -1))
      errors.add("endpoint " + id);
    if (line.classList.contains("star-edge-blocks") && !getComputedStyle(line).markerEnd.includes("starArrowBlocks"))
      errors.add("direction " + id);
    let prev = screen(0);
    for (let i = 1; i <= length; i++) {
      const p = screen(i);
      for (const [peer, rect] of cards) {
        if (peer !== from && peer !== to && inside(p, rect, 0.1)) errors.add(id + " through " + peer);
      }
      const dx = p.x - prev.x, dy = p.y - prev.y;
      const bin = Math.round(p.x) + "," + Math.round(p.y);
      const other = tracks.get(bin);
      if (other && other.id !== id && Math.abs(dx * other.dy - dy * other.dx) < 0.001) {
        const key = other.id + " / " + id;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (counts.get(key) >= 5) errors.add(key);
      }
      tracks.set(bin, { id, dx, dy });
      prev = p;
    }
  }
  return { edges: lines.length, errors: [...errors] };
}

for (const [project, iid, expected, fixture] of [
  [1001, 142, 5],
  [1001, 1, 5, "github-dependency-cycle"],
  [1001, 6, 67, "github-dense-dag"],
  ...hasPrivateGitLab ? [[2390, 115, 17], [2390, 124, 27]] : [],
]) {
  test("Path #" + iid + " separates shared tracks, arrows and cards at seven widths", async t => {
    const page = await open(t, project, fixture);
    if (fixture || iid === 124) {
      await page.getByRole("button", { name:"星图", exact:true }).click();
      await page.getByRole("button", { name:"项目全景" }).click();
      await page.fill("#query", "#" + iid);
    } else {
      await page.locator(".project-overview > summary").click();
      await page.locator(".board-focus").first().click();
      await page.getByRole("button", { name:"项目全景" }).click();
    }
    await page.waitForSelector('.atlas-issue.is-focus[data-iid="' + iid + '"]');
    const failures = [];
    for (const width of [375, 480, 640, 760, 820, 999, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.click('[data-star-zoom="reset"]');
      const all = page.getByRole("button", { name: "完整关系" });
      if (expected > 20) {
        const selection = await page.evaluate(inspect);
        assert.equal(selection.edges, iid === 124 ? 4 : 12);
        assert.deepEqual(selection.errors, []);
        await all.click();
      }
      const result = await page.evaluate(inspect);
      if (expected > 20) await page.getByRole("button", { name: "只看一跳" }).click();
      if (result.edges !== expected || result.errors.length)
        failures.push({ width, edges: result.edges, errors: result.errors.slice(0, 4) });
    }
    assert.deepEqual(failures, []);
  });
}

test("At 375px, locate and compare the full titles on a branch without changing path", { skip: !hasPrivateGitLab }, async t => {
  const page = await open(t, 2390);
  const input = loadIssueFixture("recorded-gitlab-aes-agent-20261129");
  await page.getByRole("button", { name:"星图", exact:true }).click();
  await page.getByRole("button", { name:"项目全景" }).click();
  await page.fill("#query", "#124");
  await page.waitForSelector('.atlas-issue.is-focus[data-iid="124"]');
  await page.getByRole("button", { name: "定位 #115", exact: true }).press("Enter");
  const compare = page.getByRole("button", { name: /对比.*13 项/ });
  assert.equal(await compare.isVisible(), true, "missing title comparison and full path size");
  await compare.press("Enter");
  const dialog = page.getByRole("dialog", { name: "关系依据" });
  const titles = await dialog.innerText();
  assert.match(titles, /当前选中 #115/);
  assert.match(titles, /路径起点 #124.*间接前置.*3 层/);
  const first = dialog.getByRole("button", { name: "定位 #115", exact: true });
  const next = dialog.getByRole("button", { name: "定位 #119", exact: true });
  assert.equal((await first.boundingBox()).x, (await next.boundingBox()).x, "peer buttons align under heading");
  for (const id of [115, 119, 128]) {
    const title = input.issues.find(i => i.id === id).title;
    assert.ok(titles.includes(title));
    const item = dialog.getByText(title, { exact: true });
    assert.ok(await item.evaluate(el => {
      const r = el.getBoundingClientRect(), d = el.closest("dialog").getBoundingClientRect();
      return r.top >= d.top && r.bottom <= d.bottom && r.left >= d.left && r.right <= d.right &&
        parseFloat(getComputedStyle(el).fontSize) >= 13 && el.scrollHeight <= el.clientHeight;
    }), "full title in view for #" + id);
  }
  if (process.env.GRAPH_RESULTS) await page.screenshot({ path: process.env.GRAPH_RESULTS + "/compare-124.png" });
  await dialog.getByRole("button", { name: "定位 #128", exact: true }).press("Enter");
  await page.waitForSelector('.atlas-issue[data-iid="128"]:focus');
  assert.match(await page.innerText(".star-guide"), /路径起点 #124/);
  assert.match(await page.innerText(".star-hud"), /当前查看 #128/);
});
