// AC-004 图与画布：closed 前置保留、外部 blocker 可见、relates 无向、归属不画阻塞箭头、
// 鼠标锚点滚轮、平移/适配/100%、整体界面缩放与画布状态独立。真实浏览器输入链路 + 截图/尺寸记录。
import { caseWrap, setupSuite, addAndSync, openApp } from "../lib/harness.mjs";
import { waitForProject } from "../lib/browser.mjs";

async function openGraph(page, backend, focus, project = 101) {
  await openApp(page.browser ? page : page, backend, {});
}

export async function run({ run, fixtures }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  const graphWindow = async (focus, project = 101, viewport) => {
    const win = await openApp(browser, backend, {
      path: `/?project=${project}&view=graph&issue=${focus}`,
      viewport,
    });
    await waitForProject(win.page, project);
    await win.page.waitForSelector(".graph-node", { timeout: 30000 });
    return win;
  };

  const blankPoint = (page) =>
    page.evaluate(() => {
      const scroll = document.querySelector(".graph-scroll");
      const rect = scroll.getBoundingClientRect();
      for (let y = rect.top + 20; y < rect.bottom - 20; y += 20) {
        for (let x = rect.left + 20; x < rect.right - 20; x += 20) {
          if (document.elementFromPoint(x, y) === scroll) return { x, y };
        }
      }
      return null;
    });

  try {
    await addAndSync(backend, mock, "team/alpha");

    cases.push(
      await caseWrap(run, "closed-prerequisite-retained", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        const nodes = await page.evaluate(() =>
          [...document.querySelectorAll(".graph-node")].map((n) => ({
            iid: Number(n.dataset.iid),
            state: n.querySelector(".small.muted").textContent.includes("已关闭")
              ? "closed"
              : "open",
          })),
        );
        const byIid = Object.fromEntries(nodes.map((n) => [n.iid, n.state]));
        if (nodes.length !== expect.alpha.graphMap10Nodes.length)
          throw new Error(`node count ${nodes.length} != ${expect.alpha.graphMap10Nodes.length}`);
        if (byIid[11] !== "closed")
          throw new Error("closed prerequisite #11 dropped or mislabeled");
        if (byIid[16] !== "closed")
          throw new Error("closed prerequisite #16 dropped or mislabeled");
        // issue 焦点图同样保留 closed blocker
        const w2 = await graphWindow(15);
        const n2 = await w2.page.evaluate(() =>
          [...document.querySelectorAll(".graph-node")].map((n) => n.dataset.iid),
        );
        if (!n2.includes("11")) throw new Error(`closure dropped closed blocker #11: ${n2}`);
        await run.screenshot(page, "map10-closed-retained.png");
        await win.context.close();
        await w2.context.close();
        return { nodes, closure: n2 };
      }),
    );

    cases.push(
      await caseWrap(run, "external-blocker-visible", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        const external = await page.evaluate(() =>
          [...document.querySelectorAll(".graph-node[data-external='true']")].map((n) => ({
            iid: Number(n.dataset.iid),
            label: n.textContent,
          })),
        );
        if (
          JSON.stringify(external.map((e) => e.iid)) !==
          JSON.stringify(expect.alpha.graphMap10External)
        ) {
          throw new Error(
            `externals ${JSON.stringify(external)} != ${JSON.stringify(expect.alpha.graphMap10External)}`,
          );
        }
        if (!external[0]?.label.includes("外部依赖"))
          throw new Error(`external label missing: ${external[0]?.label}`);
        const heading = await page.locator(".graph-heading").textContent();
        if (!heading.includes("未因筛选删掉依赖"))
          throw new Error(`scope honesty line missing: ${heading}`);
        // 关系页签给出外部依赖与来源
        await page.locator(".graph-node[data-iid='15']").click();
        await page.waitForSelector("#reader[open]");
        await page.locator('[data-reader-tab="relations"]').click();
        const text = await page.locator("#readerBody").textContent();
        if (!text.includes("#21") || !text.includes("外部依赖"))
          throw new Error(`external blocker evidence missing: ${text.slice(0, 300)}`);
        await run.screenshot(page, "external-blocker.png");
        await win.context.close();
        return { external: external.map((e) => e.iid) };
      }),
    );

    cases.push(
      await caseWrap(run, "relates-undirected", async () => {
        const win = await graphWindow(15);
        const page = win.page;
        const edgeInfo = await page.evaluate(() => {
          const svg = document.querySelector(".graph-inner svg");
          const lines = [...svg.querySelectorAll("line")].map((l) => ({
            stroke: l.getAttribute("stroke"),
            dash: l.getAttribute("stroke-dasharray"),
          }));
          const arrowPaths = [...svg.querySelectorAll("path[marker-end]")].length;
          return { lines, arrowPaths };
        });
        const greenDash = edgeInfo.lines.filter((l) => l.stroke === "#8edaba" && l.dash);
        if (!greenDash.length) throw new Error("no undirected dashed green edge");
        if (greenDash.some(() => false)) throw new Error("unreachable");
        const totalRelates = expect.alpha.relatesPairs.filter(
          ([a, b]) =>
            expect.alpha.graphIssue15Nodes.includes(a) &&
            expect.alpha.graphIssue15Nodes.includes(b),
        );
        if (greenDash.length !== totalRelates.length)
          throw new Error(`relates edges ${greenDash.length} != ${totalRelates.length}`);
        // 无向：line 无 marker-end；阻塞箭头只在 path 上
        const lineHasArrow = await page.evaluate(() =>
          [...document.querySelectorAll(".graph-inner svg line")].some((l) =>
            l.getAttribute("marker-end"),
          ),
        );
        if (lineHasArrow) throw new Error("relates line must not carry direction marker");
        await page.locator(".graph-node[data-iid='13']").click();
        await page.waitForSelector("#reader[open]");
        await page.locator('[data-reader-tab="relations"]').click();
        const text = await page.locator("#readerBody").textContent();
        if (!text.includes("无向") || !text.includes("#15"))
          throw new Error("undirected evidence missing in relations tab");
        await win.context.close();
        return { greenDash: greenDash.length, arrowPaths: edgeInfo.arrowPaths };
      }),
    );

    cases.push(
      await caseWrap(run, "membership-not-blocking", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        const iids = await page.evaluate(() =>
          [...document.querySelectorAll(".graph-node")].map((n) => Number(n.dataset.iid)),
        );
        if (iids.includes(10))
          throw new Error("map node rendered as graph node (membership must be label, not arrow)");
        const membershipLabels = await page.evaluate(() =>
          [...document.querySelectorAll(".graph-node")]
            .filter((n) => n.textContent.includes("Map #10"))
            .map((n) => Number(n.dataset.iid)),
        );
        const children = expect.alpha.graphMap10Nodes.filter(
          (iid) => !expect.alpha.graphMap10External.includes(iid),
        );
        if (
          JSON.stringify([...membershipLabels].sort((a, b) => a - b)) !== JSON.stringify(children)
        ) {
          throw new Error(`membership labels ${membershipLabels} != children ${children}`);
        }
        // 阻塞箭头数量与期望 blocker 边一致（不含归属边）
        const arrows = await page.evaluate(
          () => document.querySelectorAll(".graph-inner svg path[marker-end]").length,
        );
        const expectedArrows = (() => {
          const scope = new Set(expect.alpha.graphMap10Nodes);
          const blockersOf = (issue) => {
            const m = (issue.description ?? "").match(/^Blocked by:?\s*(.+)$/m);
            return m ? [...m[1].matchAll(/#(\d+)/g)].map((h) => Number(h[1])) : [];
          };
          let count = 0;
          for (const issue of fixtures.datasets.issues[101]) {
            if (!scope.has(issue.iid)) continue;
            for (const b of blockersOf(issue)) if (scope.has(b)) count += 1;
          }
          return count;
        })();
        if (arrows !== expectedArrows)
          throw new Error(`block arrows ${arrows} != ${expectedArrows}`);
        await run.screenshot(page, "membership-labels.png");
        await win.context.close();
        return { iids, arrows, expectedArrows };
      }),
    );

    cases.push(
      await caseWrap(run, "wheel-cursor-anchor", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        await page.evaluate(() => document.querySelector(".graph-scroll").focus());
        const node = page.locator(".graph-node[data-iid='13']");
        await node.scrollIntoViewIfNeeded();
        const center = await node.boundingBox();
        const point = { x: center.x + center.width / 2, y: center.y + center.height / 2 };
        const before = await node.boundingBox();
        await page.mouse.move(point.x, point.y);
        await page.mouse.wheel(0, -200);
        await page.waitForTimeout(250);
        const after = await node.boundingBox();
        const label = await page.locator("#graphZoom").textContent();
        if (label === "画布 100%") throw new Error("wheel did not zoom");
        const dx = Math.abs(before.x + before.width / 2 - (after.x + after.width / 2));
        const dy = Math.abs(before.y + before.height / 2 - (after.y + after.height / 2));
        if (dx > 2 || dy > 2)
          throw new Error(`cursor anchor broken: node center moved (${dx}, ${dy})`);
        await run.screenshot(page, "wheel-anchor.png");
        // 尺寸记录
        run.addJson("wheel-anchor-sizes.json", { before, after, point, label });
        await win.context.close();
        return { label, dx, dy };
      }),
    );

    cases.push(
      await caseWrap(run, "pan-and-reset", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        const readTransform = () =>
          page.evaluate(() => document.querySelector(".graph-inner").style.transform);
        // 空白左键拖动
        const p1 = await blankPoint(page);
        const beforeDrag = await readTransform();
        await page.mouse.move(p1.x, p1.y);
        await page.mouse.down();
        await page.mouse.move(p1.x + 90, p1.y + 60, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(150);
        const afterDrag = await readTransform();
        if (beforeDrag === afterDrag) throw new Error("left button pan did nothing");
        // 中键拖动
        const p2 = await blankPoint(page);
        await page.mouse.move(p2.x, p2.y);
        await page.mouse.down({ button: "middle" });
        await page.mouse.move(p2.x - 50, p2.y - 30, { steps: 4 });
        await page.mouse.up({ button: "middle" });
        await page.waitForTimeout(150);
        const afterMiddle = await readTransform();
        if (afterMiddle === afterDrag) throw new Error("middle-button pan did nothing");
        // 空格 + 左键拖动
        await page.keyboard.down("Space");
        const p3 = await blankPoint(page);
        await page.mouse.move(p3.x, p3.y);
        await page.mouse.down();
        await page.mouse.move(p3.x + 40, p3.y + 40, { steps: 3 });
        await page.mouse.up();
        await page.keyboard.up("Space");
        await page.waitForTimeout(150);
        const afterSpace = await readTransform();
        if (afterSpace === afterMiddle) throw new Error("space+drag pan did nothing");
        // 键盘箭头平移
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(150);
        const afterArrows = await readTransform();
        if (afterArrows === afterSpace) throw new Error("arrow pan did nothing");
        // 0 适配
        await page.keyboard.press("0");
        await page.waitForTimeout(150);
        const fitLabel = await page.locator("#graphZoom").textContent();
        const fitTransform = await readTransform();
        // 100% 重置
        await page.locator("#graphPlus").click();
        await page.waitForTimeout(120);
        const resetButton = page.locator(".graph-tools button", { hasText: "100%" });
        await resetButton.click();
        await page.waitForTimeout(150);
        const resetLabel = await page.locator("#graphZoom").textContent();
        if (resetLabel !== "画布 100%") throw new Error(`reset label: ${resetLabel}`);
        const centered = await page.evaluate(() => {
          const outer = document.querySelector(".graph-scroll").getBoundingClientRect();
          const inner = document.querySelector(".graph-inner").getBoundingClientRect();
          return {
            dx: Math.abs(outer.x + outer.width / 2 - inner.x - inner.width / 2),
            dy: Math.abs(outer.y + outer.height / 2 - inner.y - inner.height / 2),
          };
        });
        if (centered.dx > 2 || centered.dy > 2)
          throw new Error(`reset not centered: ${JSON.stringify(centered)}`);
        // 切走再切回，相机保持
        await page.locator('[data-view="list"]').click();
        await page.waitForSelector(".record");
        await page.locator('[data-view="graph"]').click();
        await page.waitForSelector(".graph-node");
        await page.waitForTimeout(400);
        const restoredLabel = await page.locator("#graphZoom").textContent();
        if (restoredLabel !== resetLabel)
          throw new Error(`camera not preserved: ${restoredLabel} != ${resetLabel}`);
        run.addJson("pan-transforms.json", {
          afterDrag,
          afterMiddle,
          afterSpace,
          afterArrows,
          fitLabel,
          fitTransform,
          resetLabel,
        });
        await run.screenshot(page, "pan-reset.png");
        await win.context.close();
        return { afterDrag, fitLabel, resetLabel };
      }),
    );

    cases.push(
      await caseWrap(run, "ui-scale-independent", async () => {
        const win = await graphWindow(10);
        const page = win.page;
        const canvasBefore = await page.locator("#graphZoom").textContent();
        await page.locator("#settingsButton").click();
        await page.waitForSelector("#displayDialog[open]");
        await page.locator("#scaleOptions button", { hasText: "125%" }).click();
        await page.waitForFunction(
          () => getComputedStyle(document.querySelector(".app")).zoom === "1.25",
        );
        await page.locator('[data-close="displayDialog"]').click();
        await page.waitForSelector("#displayDialog[open]", { state: "detached" });
        await page.waitForTimeout(200);
        const canvasAfterScale = await page.locator("#graphZoom").textContent();
        if (canvasAfterScale !== canvasBefore)
          throw new Error(`UI scale changed canvas zoom: ${canvasBefore} -> ${canvasAfterScale}`);
        // 界面缩放下画布输入仍有效；画布缩放不改变界面比例
        const p = await blankPoint(page);
        await page.mouse.move(p.x, p.y);
        await page.mouse.wheel(0, -200);
        await page.waitForTimeout(250);
        const canvasZoomed = await page.locator("#graphZoom").textContent();
        if (canvasZoomed === canvasBefore)
          throw new Error("canvas wheel ignored under 125% UI scale");
        const appZoom = await page.evaluate(
          () => getComputedStyle(document.querySelector(".app")).zoom,
        );
        if (appZoom !== "1.25") throw new Error(`canvas zoom leaked into UI scale: ${appZoom}`);
        await run.screenshot(page, "ui-125-canvas-zoomed.png");
        await win.context.close();
        return { canvasBefore, canvasZoomed, appZoom };
      }),
    );

    cases.push(
      await caseWrap(run, "viewport-layout-sweep", async () => {
        const dimensions = [];
        for (const viewport of [
          { width: 480, height: 900 },
          { width: 640, height: 900 },
          { width: 930, height: 1066 },
        ]) {
          for (const scale of [100, 85, 125]) {
            const win = await graphWindow(10, 101, viewport);
            const page = win.page;
            if (scale !== 100) {
              await page.locator("#settingsButton").click();
              await page.locator("#scaleOptions button", { hasText: scale + "%" }).click();
              await page.locator('[data-close="displayDialog"]').click();
            }
            const prefix = "visual-" + viewport.width + "x" + viewport.height + "-" + scale;
            for (const view of ["graph", "list", "reader"]) {
              if (view === "list") {
                await page.locator('[data-view="list"]').click();
                await page.waitForSelector(".record");
              }
              if (view === "reader") {
                await page.locator(".record .title").first().click();
                await page.waitForSelector("#reader[open]");
                await page.waitForFunction(
                  () => document.querySelector("#readerBody").textContent.length > 10,
                );
              }
              const sizes = await page.evaluate((view) => {
                const el = document.querySelector(
                  view === "reader"
                    ? "#reader"
                    : view === "graph"
                      ? ".graph-scroll"
                      : "#mainContent",
                );
                const box = el.getBoundingClientRect();
                return {
                  x: box.x,
                  y: box.y,
                  width: box.width,
                  height: box.height,
                  viewportWidth: innerWidth,
                  viewportHeight: innerHeight,
                };
              }, view);
              if (
                sizes.x < -1 ||
                sizes.y < -1 ||
                sizes.x + sizes.width > viewport.width + 1 ||
                sizes.y + sizes.height > viewport.height + 1 ||
                sizes.height < 100
              )
                throw new Error("content inaccessible: " + JSON.stringify({ view, scale, sizes }));
              if (view === "reader" && Math.abs(sizes.x + sizes.width / 2 - viewport.width / 2) > 2)
                throw new Error("reader not centered");
              dimensions.push({ view, scale, ...sizes });
              await run.screenshot(page, prefix + "-" + view + ".png");
            }
            await win.context.close();
          }
        }
        run.addJson("viewport-dimensions.json", dimensions);
        return { states: dimensions.length };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
