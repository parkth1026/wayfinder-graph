import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

async function graph(t, project, { width = 760, priority = false, githubFixture } = {}) {
  const review = await startReviewWorkspace({ isolatedWriteTest: false, githubFixture });
  t.after(() => review.close());
  const browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  const base = project === 2390 ? review.glBase : review.ghBase;
  await page.goto(base + "/?project=" + project + (priority ? "&view=billboard" : "&view=graph"));
  if (priority) {
    await page.locator(".project-overview > summary").click();
    await page.locator(".board-focus").first().click();
  }
  await page.getByRole("button", { name:"项目全景" }).click();
  await page.waitForSelector("#starSky");
  const shot = async name => {
    if (process.env.GRAPH_RESULTS) await page.screenshot({ path: join(process.env.GRAPH_RESULTS, name + ".png") });
  };
  return { page, shot };
}

async function focusPath(page, iid) {
  await page.locator(`.atlas-issue[data-iid="${iid}"]`).click({ modifiers: ["Shift"] });
  const start = page.locator('.star-map-shell[data-mode="path"] .atlas-issue.is-focus');
  await start.waitFor();
  assert.equal(await start.getAttribute("data-iid"), String(iid));
}

async function verifyReader(page, project, iid) {
  const reader = page.locator("#reader[open]");
  await reader.locator(".p-body-card").waitFor();
  assert.equal(await reader.locator("#readerProject").getAttribute("aria-label"), project);
  assert.equal(await reader.locator("#readerProject").textContent(), project.split("/").at(-1));
  assert.equal(await reader.locator(".reader-title-iid").innerText(), "#" + iid);
}

for (const [count, start] of [[7, 5], [12, 10]]) {
  test(`At half screen #${start} exposes its priority #1 without dragging or changing path`, async t => {
    const input = loadIssueFixture("github-dense-dag");
    input.issues = input.issues.slice(0, count);
    input.edges = input.edges.filter(({ from, to }) =>
      to <= count && (to === from + 1 || (from === 1 && to === 3) || (from === 2 && to === 4)));
    const { page, shot } = await graph(t, 1001, { githubFixture: input });
    await focusPath(page, start);
    await page.getByRole("button", { name: "适配视图" }).click();
    await shot("fit-" + count);
    assert.match(await page.innerText(".star-guide"), /优先核查.*#1/);
    const zoom = await page.innerText("#starZoomLabel");
    const visibleIds = () => page.locator(".atlas-issue").evaluateAll(nodes => {
      const frame = document.querySelector("#starSky").getBoundingClientRect();
      return nodes.filter(node => {
        const r = node.getBoundingClientRect();
        return r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom;
      }).map(node => Number(node.dataset.iid)).sort((a,b) => a - b);
    });
    if (count === 7) {
      assert.deepEqual(await visibleIds(), [1, 2, 3, 4, 5, 6, 7]);
      const shape = await geometry(page);
      assert.deepEqual(shape.crossed, []);
      assert.deepEqual(shape.reversed, []);
    } else {
      const jump = page.getByRole("button", {name: /定位.*#1$/});
      assert.ok(await jump.isVisible(), "the suggested #1 is offscreen without a locator");
      await jump.click();
      await shot("located-" + count);
      assert.match(await page.innerText("#starHud"), /当前查看 #1\b/);
      assert.ok((await visibleIds()).includes(1));
    }
    assert.equal(await page.innerText("#starZoomLabel"), zoom);
    assert.ok((await page.innerText(".star-guide")).includes("路径起点 #" + start));
  });
}

test("Relationship evidence names unresolved blockers and opens only the issue to verify", async t => {
  const { page, shot } = await graph(t, 1002);
  await focusPath(page, 171);
  await page.getByRole("button", { name: "关系依据" }).click();
  await shot("proof-unknown");
  const proof = page.getByRole("dialog", { name: "关系依据" });
  const text = await proof.innerText();
  assert.match(text, /未收录.*状态未知/);
  for (const locator of ["parkth1026/workflow-lab#99", "parkth1026/external-core#9999"])
    assert.ok(text.includes("blocked by " + locator), text);
  assert.equal(await proof.locator("a,button").filter({hasText: /#99/}).count(), 0);
  await proof.getByText("blocked by parkth1026/external-core#9999", {exact: true}).click();
  assert.match(await proof.innerText(), /GitHub 跨仓库阻塞 parkth1026\/external-core#9999/);
  await proof.getByRole("button", {name: /核实.*#171/}).click();
  await verifyReader(page, "GitHub · parkth1026/workflow-lab", 171);
  await shot("proof-source");
  assert.match(await page.innerText("#reader"), /#171[\s\S]*external-core#9999/);
});

test("An indirect unknown belongs to its immediate dependent, not the path start", async t => {
  const input = loadIssueFixture("github-two-hop");
  input.issues = input.issues.filter(issue => issue.id !== 12);
  const { page, shot } = await graph(t, 1001, { githubFixture: input });
  await focusPath(page, 2);
  assert.match(await page.innerText(".star-stats"), /未知前置 1/);
  await page.getByRole("button", { name: "关系依据" }).click();
  await shot("proof-indirect");
  const proof = page.getByRole("dialog", { name: "关系依据" });
  assert.match(await proof.innerText(), /#11 的前置未收录[\s\S]*blocked by parkth1026\/parking-agents#12/);
  await proof.getByRole("button", {name: /核实.*#11/}).click();
  await verifyReader(page, "GitHub · parkth1026/parking-agents", 11);
  assert.match(await page.innerText("#reader"), /#11[\s\S]*parking-agents#12/);
});

async function geometry(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".atlas-issue")].map(el => ({
      id: el.dataset.iid, rect: el.getBoundingClientRect(),
    }));
    const crossed = new Set(), reversed = new Set(), edges = [];
    const directions = new Map();
    for (const edge of document.querySelectorAll(".star-edge")) {
      const { from, to } = edge.dataset;
      const key = from + "→" + to;
      edges.push(key);
      const transform = edge.getScreenCTM();
      const length = edge.getTotalLength();
      const others = nodes.filter(n => ![from, to].includes(n.id));
      let prev = edge.getPointAtLength(0).matrixTransform(transform);
      for (let i = 1; i < length; i++) {
        const p = edge.getPointAtLength(i).matrixTransform(transform);
        if (others.some(({ rect: r }) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom))
          crossed.add(key);
        const dx = p.x - prev.x, dy = p.y - prev.y;
        const bin = Math.round(p.x) + "," + Math.round(p.y);
        const other = directions.get(bin);
        if (other && dx * other.dx + dy * other.dy < -0.9999)
          reversed.add(other.key + " / " + key);
        directions.set(bin, { dx, dy, key });
        prev = p;
      }
    }
    return { edges, crossed: [...crossed], reversed: [...reversed] };
  });
}

test("A long return into #125 stays distinct from its outgoing arrow to #126", { skip: !hasPrivateGitLab }, async t => {
  const { page, shot } = await graph(t, 2390, { priority: true });
  await shot("path-115");
  const shape = await geometry(page);
  t.diagnostic(JSON.stringify(shape));
  assert.ok(shape.edges.includes("124→125") && shape.edges.includes("125→126"));
  assert.deepEqual(shape.reversed, []);
  assert.deepEqual(shape.crossed, []);
});

test("Fit keeps multi-branch paths and their numbers inside a 375px screen", async t => {
  for (const project of hasPrivateGitLab ? [1001, 2390] : [1001]) {
    const { page, shot } = await graph(t, project, { priority: true, width: 375 });
    await page.click('[data-star-zoom="reset"]');
    await shot("phone-" + project);
    const clipped = await page.locator(".atlas-issue").evaluateAll(nodes => {
      const frame = document.querySelector("#starSky").getBoundingClientRect();
      return nodes.filter(node => {
        const r = node.getBoundingClientRect(), code = node.querySelector(".star-iid").getBoundingClientRect();
        return r.left < frame.left || r.right > frame.right || r.top < frame.top ||
          r.bottom > frame.bottom || code.left < r.left || code.right > r.right;
      }).map(node => node.dataset.iid);
    });
    assert.deepEqual(clipped, []);
    const shape = await geometry(page);
    assert.deepEqual(shape.reversed, []);
    assert.deepEqual(shape.crossed, []);
  }
});

test("The path start, selected node and blocker status remain distinct after preview", { skip: !hasPrivateGitLab }, async t => {
  const { page, shot } = await graph(t, 2390, { priority: true });
  await page.click('.atlas-issue[data-iid="126"]');
  await verifyReader(page, "GitLab · neon/TWE/aes-agent", 126);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#reader[open]", { state: "hidden" });
  await shot("selected-126");
  assert.match(await page.innerText(".star-guide"), /路径起点 #115/);
  assert.match(await page.innerText("#starHud"), /当前查看 #126.*blocked by #125/s);
  const legend = await page.innerText(".star-legend");
  for (const word of ["目标","未关闭","已关闭","未知","受阻","归属","关联","阻塞"]) assert.ok(legend.includes(word), word);
  const title = await page.innerText('.atlas-issue[data-iid="122"] .star-title');
  assert.ok(title.startsWith("Windows"), "repeated category should not hide the topic");
});

test("Project nodes identify issues by title and every drawn edge avoids unrelated nodes", async t => {
  for (const project of hasPrivateGitLab ? [1001, 2390] : [1001]) {
    const { page, shot } = await graph(t, project);
    await shot("project-" + project);
    const shape = await geometry(page);
    t.diagnostic(JSON.stringify(shape));
    assert.deepEqual(shape.crossed, []);
    assert.deepEqual(shape.reversed, []);
    assert.ok(await page.locator(".star-node").count() > 5);
    assert.equal(await page.locator(".star-node .star-title:not(:visible)").count(), 0);
    await page.getByRole("button", {name:"完整关系"}).click();
    const all = await geometry(page);
    assert.ok(all.edges.length > shape.edges.length);
    assert.deepEqual(all.crossed, []);
    await shot("project-all-" + project);
  }
});

test("Zoomed-out project keeps every hit reachable by keyboard with visible focus", async t => {
  const { page, shot } = await graph(t, 1001, {width:375});
  await page.getByRole("button", {name:"展开共享筛选"}).click();
  await page.click('[data-filter-status="all"]');
  await page.waitForSelector(".star-card");
  await page.click('[data-star-mode="issues"]');
  await page.waitForSelector(".atlas-issue");
  await page.locator("#starSky").hover();
  await page.mouse.wheel(0, 240);
  await page.waitForFunction(() => parseInt(document.querySelector("#starZoomLabel").textContent) < 100);
  await page.mouse.wheel(0, 240);
  await shot("all-375");
  await page.focus("#starSky");
  const seen = new Set();
  for (let i = 0; i < 101; i++) {
    await page.keyboard.press("Tab");
    const node = await page.evaluate(() => {
      const el = document.activeElement;
      const r = el.getBoundingClientRect();
      const f = document.querySelector("#starSky").getBoundingClientRect();
      return {id:el.dataset.iid, min: Math.min(r.width,r.height), inside:r.left>=f.left && r.right<=f.right &&
        r.top>=f.top && r.bottom<=f.bottom && el.matches(":focus-visible"),
        font: +getComputedStyle(el.querySelector(".star-iid") ?? el).fontSize.slice(0,-2) * r.width/el.offsetWidth };
    });
    if (!node.inside || node.font < 10) await shot("tab-" + i);
    assert.ok(node.id && node.inside && node.min >= 24 && node.font >= 10, JSON.stringify(node));
    seen.add(node.id);
  }
  assert.equal(seen.size,101);
});

test("Dense view starts at the project priority with its own edges and pages through every hit", async t => {
  for (const [project, focus, count] of hasPrivateGitLab ? [[1001,142,47],[2390,115,65]] : [[1001,142,47]]) {
    const { page, shot } = await graph(t, project);
    assert.equal(await page.locator(".star-node.is-active").getAttribute("data-iid"), String(focus));
    const shape = await geometry(page);
    assert.ok(shape.edges.length > 0 && shape.edges.every(pair => pair.split("→").includes(String(focus))));
    const seen = new Set();
    const next = page.getByRole("button", { name: "下一屏" });
    for (let i = 0; i < 25; ++i) {
      for (const id of await page.locator(".star-node").evaluateAll(nodes => {
        const frame = document.querySelector("#starSky").getBoundingClientRect();
        return nodes.filter(node => {
          const r=node.getBoundingClientRect();
          return r.left>=frame.left && r.right<=frame.right && r.top>=frame.top && r.bottom<=frame.bottom;
        }).map(node => node.dataset.iid);
      })) seen.add(id);
      if (await next.isDisabled()) break;
      await next.click();
    }
    await shot("last-" + project);
    assert.equal(seen.size, count);
  }
});

test("Hover isolates incident arrows while preserving the path start and evidence", { skip: !hasPrivateGitLab }, async t => {
  const { page, shot } = await graph(t, 2390, { priority: true });
  await page.mouse.move(12,12);
  await page.hover('.atlas-issue[data-iid="125"]');
  await shot("hover-125");
  const contrast = await page.locator(".star-edge-blocks").evaluateAll(lines => {
    const width = edge => parseFloat(getComputedStyle(edge).strokeWidth);
    const incident = edge => [edge.dataset.from,edge.dataset.to].includes("125");
    return Math.min(...lines.filter(incident).map(width)) - Math.max(...lines.filter(edge => !incident(edge)).map(width));
  });
  assert.ok(contrast > 0);
  await page.getByRole("button", { name: "关系依据" }).click();
  assert.match(await page.innerText(".star-proof"), /关系依据 · #115[\s\S]*#124 blocks #125[\s\S]*#125 blocks #126/);
});

test("At half screen, project opens at full type size without cropped rows", async t => {
  for (const project of hasPrivateGitLab ? [1001,2390] : [1001]) {
    const { page, shot } = await graph(t, project);
    await shot("fit-" + project);
    assert.equal(await page.innerText("#starZoomLabel"), "100%");
    const clips = await page.locator(".atlas-issue").evaluateAll(nodes => {
      const f = document.querySelector("#starSky").getBoundingClientRect();
      return nodes.filter(node => {
        const r = node.getBoundingClientRect();
        return r.bottom > f.top && r.top < f.bottom && (r.top < f.top || r.bottom > f.bottom);
      }).map(el => el.dataset.iid);
    });
    assert.deepEqual(clips, []);
  }
});

test("Seven widths keep the project and priority routes legible", async t => {
  const failures = [];
  for (const project of hasPrivateGitLab ? [1001, 2390] : [1001]) {
    for (const priority of [true, false]) {
      const { page, shot } = await graph(t, project, {priority});
      for (const width of [375, 480, 640, 760, 820, 999, 1440]) {
        await page.setViewportSize({width, height:850});
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.click('[data-star-zoom="reset"]');
        const name = (priority ? "path-" : "grid-") + project + "-" + width;
        await shot(name);
        const shape = await geometry(page);
        const clips = await page.evaluate(isPath => {
          const frame = document.querySelector("#starSky").getBoundingClientRect();
          const errors = [];
          for (const item of document.querySelectorAll(".atlas-issue, .star-toolbar button, .star-legend span")) {
            const r = item.getBoundingClientRect();
            if (r.left < 0 || r.right > innerWidth ||
              (isPath && item.dataset.iid && (r.top < frame.top || r.bottom > frame.bottom)))
              errors.push(item.dataset.iid || item.innerText);
          }
          return errors;
        }, priority);
        if (clips.length || shape.reversed.length || shape.crossed.length) failures.push({name, clips, ...shape});
      }
    }
  }
  assert.deepEqual(failures, []);
});
