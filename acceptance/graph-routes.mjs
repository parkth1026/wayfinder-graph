import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

async function open(t, project, fixture) {
  const githubFixture = typeof fixture === "string" ? loadIssueFixture(fixture) : fixture;
  const review = await startReviewWorkspace({ isolatedWriteTest: false, githubFixture });
  t.after(() => review.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  await page.goto((project === 2390 ? review.glBase : review.ghBase) + "/?project=" + project + "&view=billboard");
  await page.waitForSelector("body[data-app-ready]");
  return page;
}

function checkSpacing() {
  const sky = document.querySelector("#starSky").getBoundingClientRect();
  const segments = [], arrows = [];
  const visible = new Set();
  let closest = null;
  for (const line of document.querySelectorAll(".star-edge")) {
    const matrix = line.getScreenCTM(), style = getComputedStyle(line);
    const width = parseFloat(style.strokeWidth) * matrix.a;
    if (line.classList.contains("star-edge-blocks")) {
      const tip = line.getPointAtLength(line.getTotalLength()).matrixTransform(matrix);
      const size = document.querySelector("#starArrowBlocks").markerWidth.baseVal.value * matrix.a;
      if (tip.x >= sky.left && tip.x <= sky.right && tip.y >= sky.top && tip.y <= sky.bottom) {
        for (const arrow of arrows) {
          const gap = Math.abs(arrow.x - tip.x);
          if (Math.abs(arrow.y - tip.y) < 1 && gap + 0.001 < size)
            closest = { arrow: true, gap, required: size };
        }
        arrows.push(tip);
      }
    }
    const [move, ...steps] = line.getAttribute("d").split(/\s+(?=[HV])/);
    let [x, y] = move.slice(1).split(" ").map(Number);
    for (const step of steps) {
      const horizontal = step[0] === "H";
      const a = new DOMPoint(x, y).matrixTransform(matrix);
      if (horizontal) x = Number(step.slice(1));
      else y = Number(step.slice(1));
      const b = new DOMPoint(x, y).matrixTransform(matrix);
      const axis = horizontal ? a.y : a.x;
      const start = horizontal ? a.x : a.y, end = horizontal ? b.x : b.y;
      const lo = Math.max(Math.min(start, end), horizontal ? sky.left : sky.top);
      const hi = Math.min(Math.max(start, end), horizontal ? sky.right : sky.bottom);
      if (lo >= hi || axis < (horizontal ? sky.top : sky.left) || axis > (horizontal ? sky.bottom : sky.right)) continue;
      visible.add([line.classList[1], line.dataset.from, line.dataset.to].join("/"));
      for (const other of segments) {
        if (other.line === line || other.horizontal !== horizontal) continue;
        const overlap = Math.min(hi, other.hi) - Math.max(lo, other.lo);
        const gap = Math.abs(axis - other.axis), required = (width + other.width) / 2;
        if (overlap > 0 && gap + 0.001 < required && (!closest || gap - required < closest.gap - closest.required))
          closest = { horizontal, gap, required, overlap };
      }
      segments.push({ line, horizontal, axis, lo, hi, width });
    }
  }
  return { problem: closest, visible: [...visible] };
}

function inspect() {
  const cards = new Map([...document.querySelectorAll(".atlas-issue")].map(n => [n.dataset.iid, n.getBoundingClientRect()]));
  const lines = [...document.querySelectorAll(".star-edge")];
  const captions = [...document.querySelectorAll('.star-map-shell[data-mode="issues"] .star-caption')].map(el => el.getBoundingClientRect());
  const grid = document.querySelector('.star-map-shell[data-mode="issues"]');
  const paged = grid?.querySelector(".star-guide-pages");
  const bounds = document.querySelector("#starSky").getBoundingClientRect();
  const drawn = [], paths = {};
  const tracks = new Map(), counts = new Map(), errors = new Set();
  const inside = (p, r, gap) => p.x >= r.left + gap && p.x <= r.right - gap &&
    p.y >= r.top + gap && p.y <= r.bottom - gap;
  for (const line of lines) {
    const { from, to } = line.dataset;
    const id = line.classList[1] + " " + from + "→" + to;
    const matrix = line.getScreenCTM(), length = line.getTotalLength();
    const screen = d => line.getPointAtLength(d).matrixTransform(matrix);
    if ((cards.has(from) && !inside(screen(0), cards.get(from), -1)) ||
        (cards.has(to) && !inside(screen(length), cards.get(to), -1)) ||
        (!paged && (!cards.has(from) || !cards.has(to))))
      errors.add("endpoint " + id);
    if (line.classList.contains("star-edge-blocks") && !getComputedStyle(line).markerEnd.includes("starArrowBlocks"))
      errors.add("direction " + id);
    let prev = screen(0), pixels = 0;
    paths[id] = line.getAttribute("d");
    for (let i = 1; i <= length; i++) {
      const p = screen(i);
      if (inside(p, bounds, 1)) pixels++;
      for (const [peer, rect] of cards) {
        if (peer !== from && peer !== to && inside(p, rect, 0.1)) errors.add(id + " through " + peer);
      }
      if (captions.some(rect => inside(p, rect, 0))) errors.add("caption " + id);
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
    if (pixels >= 5) drawn.push(id);
  }
  if (grid) {
    const segments = new Map(), arrows = [];
    const frame = document.querySelector("#starSky");
    const canvas = document.querySelector(".star-edges");
    const limit = Math.max(320, frame.clientWidth - 24);
    for (const line of lines) {
      const id = line.classList[1] + " " + line.dataset.from + "→" + line.dataset.to;
      const [move, ...steps] = line.getAttribute("d").split(/\s+(?=[HV])/);
      const box = line.getBBox();
      if (box.x < 0 || box.y < 0 || box.x + box.width > canvas.clientWidth || box.y + box.height > canvas.clientHeight)
        errors.add("outside canvas " + id);
      if (!steps.length) errors.add("missing segments " + id);
      let [x, y] = move.slice(1).split(" ").map(Number);
      const style = getComputedStyle(line);
      if (!line.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
          style.stroke === "none" || style.stroke.endsWith(", 0)") || !parseFloat(style.strokeWidth) || !Number(style.strokeOpacity))
        errors.add("hidden " + id);
      if (line.classList.contains("star-edge-relates") !== (style.strokeDasharray !== "none"))
        errors.add("dash " + id);
      if (!line.classList.contains("star-edge-blocks") && style.markerEnd !== "none") errors.add("unexpected arrow " + id);
      for (const step of steps) {
        const h = step[0] === "H", next = Number(step.slice(1)), prev = h ? x : y;
        const axis = h ? "H" + y : "V" + x;
        const lo = Math.min(next, prev), hi = Math.max(next, prev);
        if (!segments.has(axis)) segments.set(axis, []);
        for (const other of segments.get(axis))
          if (Math.max(lo, other.lo) < Math.min(hi, other.hi)) errors.add("overlap " + id + " / " + other.id);
        segments.get(axis).push({ lo, hi, id });
        if (h) x = next;
        else y = next;
        if (!(x >= 0 && x <= limit && y >= 0)) errors.add("bounds " + id);
      }
      if (line.classList.contains("star-edge-blocks")) {
        const tip = line.getPointAtLength(line.getTotalLength());
        const base = line.getPointAtLength(line.getTotalLength() - 8);
        if (Math.abs(tip.y - base.y) < 7.99) errors.add("short arrow " + id);
        for (const other of arrows)
          if (Math.abs(tip.y - other.y) < 1 && Math.abs(tip.x - other.x) < 8) errors.add("arrow overlap " + id);
        arrows.push(tip);
      }
    }
  }
  const visible = [...cards].filter(([, r]) => r.top >= bounds.top && r.bottom <= bounds.bottom &&
    r.left >= bounds.left && r.right <= bounds.right).map(([id]) => Number(id));
  const origin = document.querySelector(".star-stage").getBoundingClientRect().top;
  const rows = [...cards].map(([id, r]) => [Number(id), (r.top + r.bottom) / 2 - origin]);
  return { top: bounds.top - origin, bottom: bounds.bottom - origin, rows, drawn, paths,
    edges: lines.length, visible, errors: [...errors], nodes: [...cards.keys()].map(Number),
    ids: lines.map(line => line.classList[1] + " " + line.dataset.from + "→" + line.dataset.to).sort() };
}

const widths = [375, 480, 640, 760, 820, 999, 1440];

async function resize(page, width) {
  await page.setViewportSize({ width, height: 850 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.click('[data-star-zoom="reset"]');
}

async function projectMap(page) {
  await page.getByRole("button", { name: "星图", exact: true }).click();
  await page.getByRole("button", { name: "项目全景" }).click();
  await page.click('[data-star-mode="issues"]');
  await page.waitForSelector(".atlas-issue");
}

test("Project map separates reciprocal blocks and a dashed link on the same pair", async t => {
  const input = loadIssueFixture("github-dependency-cycle");
  const first = input.edges[0];
  input.edges.push({ ...first, from: first.to, to: first.from, evidence: "反向阻塞" },
    { ...first, kind: "relates", evidence: "同端点关联" });
  const page = await open(t, 1001, input);
  await projectMap(page);
  for (const width of widths) {
    await resize(page, width);
    const result = await page.evaluate(inspect);
    for (const id of ["star-edge-blocks 1→2", "star-edge-blocks 2→1", "star-edge-relates 1→2"])
      assert.ok(result.ids.includes(id), JSON.stringify(result));
    assert.deepEqual(result.errors, []);
  }
});

test("Project map keeps all dense dependencies and their arrowheads", async t => {
  const page = await open(t, 1001, "github-dense-dag");
  await projectMap(page);
  const failures = [];
  for (const width of widths) {
    await resize(page, width);
    const result = await page.evaluate(inspect);
    assert.equal(result.edges, 77);
    const { problem } = await page.evaluate(checkSpacing);
    if (problem) failures.push({ width, ...problem });
    assert.equal(result.ids.filter(id => id.startsWith("star-edge-blocks")).length, 66);
    if (result.errors.length) failures.push({ width, errors: result.errors.slice(0, 3) });
  }
  assert.deepEqual(failures, []);
});

if (hasPrivateGitLab) for (const status of ["open", "all"]) {
  test("Project map separates visible strokes across pages: " + status, async t => {
    const page = await open(t, 2390);
    if (status === "all") await page.click('[data-filter-status="all"]');
    await projectMap(page);
    const button = name => page.getByRole("button", { name, exact: true });
    const failures = [];
    for (const width of widths) {
      await resize(page, width);
      if (await button("完整关系").isVisible()) await button("完整关系").click();
      await button("只看一跳").waitFor();
      const drawn = new Set();
      for (let screen = 1; ; screen++) {
        assert.ok(screen <= 202, "pagination must progress");
        const { problem, visible } = await page.evaluate(checkSpacing);
        visible.forEach(id => drawn.add(id));
        if (problem) failures.push({ width, screen, ...problem });
        if (await button("下一屏").isDisabled()) break;
        await button("下一屏").press("Enter");
      }
      assert.equal(drawn.size, status === "all" ? 336 : 104);
    }
    assert.deepEqual(failures, []);
  });
}

for (const status of ["open", "all"]) {
  test("Project map draws every positioned relation on every screen: " + status, async t => {
    const page = await open(t, 1001);
    const response = await page.request.get(new URL("/api/v2/projects/1001/star-map?status=" + status, page.url()).href);
    const { data } = await response.json();
    const positioned = new Set(data.matchingIids);
    for (const node of [...data.nodes, ...(data.contextNodes ?? [])]) {
      if (positioned.has(node.iid) && node.map != null) positioned.add(node.map);
      if (node.isMapDiamond && data.groups?.[node.iid]) positioned.add(node.iid);
    }
    const edges = [...data.edges, ...(data.contextEdges ?? [])].filter(e =>
      e.from !== e.to && positioned.has(e.from) && positioned.has(e.to));
    const key = e => "star-edge-" + e.kind + " " + e.from + "→" + e.to;
    const eligible = edges.map(key).sort();
    assert.equal(edges.length, status === "all" ? 110 : 41);
    if (status === "all") await page.click('[data-filter-status="all"]');
    await projectMap(page);
    const failures = [];
    const button = name => page.getByRole("button", { name, exact: true });
    for (const width of widths) {
      await resize(page, width);
      if (await button("完整关系").isVisible()) await button("完整关系").click();
      await button("只看一跳").waitFor();
      const active = page.locator(".atlas-issue").first();
      await active.focus();
      const assertHighlight = async target => {
        assert.equal(await target.getAttribute("data-active"), "true");
        const mismatch = await page.evaluate(() => {
          const current = document.querySelector(".atlas-issue.is-active").dataset.iid;
          return [...document.querySelectorAll(".star-edge")].some(line =>
            line.classList.contains("is-incident") !== [line.dataset.from, line.dataset.to].includes(current));
        });
        assert.equal(mismatch, false);
      };
      await assertHighlight(active);
      const hovered = page.locator(".atlas-issue").nth(1);
      await hovered.hover();
      await assertHighlight(hovered);
      const full = await page.evaluate(inspect);
      assert.deepEqual(full.errors, []);
      const iid = Number(await hovered.getAttribute("data-iid"));
      await button("只看一跳").press("Enter");
      assert.equal(await page.locator(".star-edge:not(.is-incident)").count(), 0);
      const single = await page.evaluate(inspect);
      const incident = edges.filter(e => e.from === iid || e.to === iid).map(key).sort();
      assert.deepEqual(single.ids, incident);
      assert.deepEqual(single.errors, []);
      await button("完整关系").click();
      await page.click('[data-star-zoom="reset"]');
      const drawn = new Set(), seen = new Set(), routes = new Map();
      const screens = [];
      let checked35 = false;
      for (let screen = 1; ; screen++) {
        assert.ok(screen <= data.nodes.length, "pagination must progress");
        const result = await page.evaluate(inspect);
        assert.equal((await page.evaluate(checkSpacing)).problem, null);
        if (screen > 1 && result.visible.every(id => seen.has(id)))
          t.diagnostic(JSON.stringify({ status, width, screen, repeatedCards: result.visible }));
        screens.push(result);
        result.visible.forEach(id => seen.add(id));
        result.drawn.forEach(id => drawn.add(id));
        for (const [id, path] of Object.entries(result.paths)) {
          if (routes.has(id)) assert.equal(path, routes.get(id), id);
          routes.set(id, path);
        }
        t.diagnostic(JSON.stringify({ status, width, screen, mounted: result.nodes.length, visible: result.visible.length,
          edges: result.edges, drawn: result.drawn.length, errors: result.errors.length }));
        if (result.errors.length) failures.push({ width, screen, errors: result.errors.slice(0, 3) });
        if (status === "all" && !checked35 && result.visible.includes(35)) {
          await page.locator('.atlas-issue[data-iid="35"]').focus();
          await button("只看一跳").press("Enter");
          const selected = await page.evaluate(inspect);
          assert.deepEqual(selected.ids, edges.filter(e => e.from === 35 || e.to === 35).map(key).sort());
          assert.ok(selected.drawn.includes("star-edge-blocks 27→35"));
          assert.equal(await page.locator(".star-edge:not(.is-incident)").count(), 0);
          assert.deepEqual(selected.errors, []);
          for (const id of selected.ids) assert.equal(selected.paths[id], result.paths[id]);
          t.diagnostic(JSON.stringify({ width, screen, selected: 35, visible: selected.drawn }));
          await button("完整关系").press("Enter");
          checked35 = true;
        }
        if (await button("下一屏").isDisabled()) break;
        await button("下一屏").press("Enter");
      }
      assert.deepEqual(data.matchingIids.filter(id => !seen.has(id)), []);
      if (status === "all") assert.ok(checked35);
      assert.deepEqual([...seen].sort(), [...positioned].sort());
      assert.ok(screens.every(s => s.nodes.length < positioned.size));
      const rows = new Map(screens.flatMap(s => s.rows));
      for (const result of screens) {
        const ys = result.rows.map(([, y]) => y);
        const low = Math.min(...ys), high = Math.max(...ys);
        const expected = edges.filter(e => Math.max(rows.get(e.from), rows.get(e.to)) >= low &&
          Math.min(rows.get(e.from), rows.get(e.to)) <= high).map(key).sort();
        assert.deepEqual(result.ids, expected);
        const required = edges.filter(e => result.visible.includes(e.from) || result.visible.includes(e.to) ||
          (Math.min(rows.get(e.from), rows.get(e.to)) < result.top &&
           Math.max(rows.get(e.from), rows.get(e.to)) > result.bottom)).map(key);
        assert.deepEqual(required.filter(id => !result.drawn.includes(id)), []);
      }
      t.diagnostic("UNION " + JSON.stringify({ status, width, eligible: eligible.length, drawn: drawn.size }));
      assert.deepEqual([...drawn].sort(), eligible);
    }
    assert.deepEqual(failures, []);
  });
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
    for (const width of widths) {
      await resize(page, width);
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
