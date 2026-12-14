import { test } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

const widths = [375, 480, 640, 760, 820, 999, 1440];

async function setup(t) {
  const env = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => env.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
  return { page, ...env };
}

test("Billboard aligns hit totals with the other project counts on each line", async t => {
  const { page, ghBase, glBase } = await setup(t);
  for (const url of [ghBase + "/?project=1001&view=billboard", glBase + "/?project=2390&view=billboard"]) {
    await page.goto(url);
    await page.waitForSelector(".project-overview > summary");
    await page.waitForSelector("#resultSummary");
    await page.click(".project-overview > summary");
    for (const width of widths) {
      await page.setViewportSize({ width, height: 850 });
      const counts = await page.locator(".project-overview > summary > span, .board-action, #resultSummary").evaluateAll(items =>
        items.filter(item => item.getClientRects().length).map(item => {
          const range = new Range();
          range.selectNodeContents(item);
          const { x, y, bottom } = range.getBoundingClientRect();
          return { x, y, bottom, text: item.innerText };
        }));
      assert.ok(counts.some(c => /^\d+ \/ \d+ 项$/.test(c.text)));
      assert.ok(counts.some(c => c.text.includes("受阻")));
      for (const [i, c] of counts.entries()) {
        if (i && c.x > counts[i - 1].x && c.y < counts[i - 1].bottom) {
          assert.ok(Math.abs(c.y - counts[i - 1].y) < 1, JSON.stringify({ width, counts }));
        }
      }
    }
  }
});

function luminance(rgb) {
  const [r, g, b] = rgb.match(/\d+/g).map(value => {
    const c = Number(value) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("Graph distinguishes context from matches by a dashed border with at least 3:1 contrast", async t => {
  const { page, ghBase, glBase } = await setup(t);
  const projects = [[ghBase, 1001, 141, 126]];
  if (hasPrivateGitLab) projects.unshift([glBase, 2390, 124, 115]);
  for (const [base, project, hit, focus] of projects) {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto(base + "/?view=billboard&project=" + project);
      await page.waitForSelector("body[data-app-ready] .record");
      await page.fill("#query", "#" + hit);
      await page.waitForSelector("#clearFiltersBtn:enabled");
      await page.getByRole("button", { name: "在星图中定位 #" + hit, exact: true }).click();
      const panorama = page.getByRole("button", { name: "项目全景" });
      await panorama.or(page.locator(".star-map-shell")).waitFor();
      if (await panorama.isVisible()) await panorama.click();
      const peer = page.locator(`.atlas-issue[data-iid="${focus}"]`);
      await peer.press("Tab");
      await page.keyboard.press("Shift+Tab");
      assert.ok(await peer.evaluate(e => e.matches(":focus")));
      let minContrast = Infinity;
      for (const hover of [false, true]) {
        if (hover) await peer.hover();
        const cards = await page.locator(".atlas-issue").evaluateAll(nodes => nodes.map(node => {
          const { borderTopStyle, borderTopColor, backgroundColor } = getComputedStyle(node);
          return { id: Number(node.dataset.iid), borderTopStyle, borderTopColor, backgroundColor };
        }));
        assert.ok(cards.some(card => card.id === hit));
        assert.ok(cards.some(card => card.id === focus));
        if (project === 2390) assert.ok(cards.some(card => card.id === 119));
        for (const card of cards) {
          if (card.id === hit) {
            assert.equal(card.borderTopStyle, "solid");
            continue;
          }
          assert.equal(card.borderTopStyle, "dashed");
          const ratio = (luminance(card.borderTopColor) + .05) / (luminance(card.backgroundColor) + .05);
          minContrast = Math.min(minContrast, ratio);
          assert.ok(ratio >= 3, JSON.stringify({ project, width, hover, card, ratio }));
        }
      }
      t.diagnostic(JSON.stringify({ project, width, minContrast }));
    }
  }
});

test("Reader keeps the entire comment field visible when tabbing and typing", async t => {
  const { page, ghBase } = await setup(t);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(ghBase + "/?project=1002&view=billboard");
    await page.waitForSelector("body[data-app-ready] .record");
    const expand = page.getByRole("button", { name: /展开 #171/ });
    if (await expand.isVisible()) await expand.click();
    await page.click('[data-row-open="161"]');
    await page.getByRole("tab", { name: /^讨论/ }).click();
    const field = page.getByRole("textbox", { name: "给 #161 写评论" });
    await field.waitFor();
    await page.focus("#readerReturnList");
    let tabs = 0;
    while (tabs < 25 && !await field.evaluate(el => el.matches(":focus"))) {
      await page.keyboard.press("Tab");
      ++tabs;
    }
    for (const typing of [false, true]) {
      if (typing) await page.keyboard.type("abc");
      const bounds = await field.evaluate(el => {
        const r = el.getBoundingClientRect();
        const frame = document.querySelector("#readerScroll").getBoundingClientRect();
        return {
          focused: el.matches(":focus-visible"),
          top: r.top, bottom: r.bottom, start: frame.top, end: frame.bottom,
          visible: [r.top + 2, r.bottom - 2].every(y => document.elementFromPoint(r.x + r.width / 2, y) === el),
        };
      });
      if (typing) t.diagnostic(JSON.stringify({ width, tabs, bounds }));
      assert.ok(bounds.focused && bounds.visible && bounds.top - 3 >= bounds.start && bounds.bottom + 3 <= bounds.end,
        JSON.stringify({ width, tabs, typing, bounds }));
    }
    await page.keyboard.press("Escape");
  }
});
