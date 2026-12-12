// AC-004 图与画布（ADR-0001 项目级星图契约）：
// 1. 项目星图与 Billboard 同级并共享筛选条件（默认 open、切换 all 显式包含 closed 前置）；
// 2. wayfinder:map 渲染为独占金色菱形（diamond），归属不画阻塞箭头，普通 relates 无向虚线无箭头，blocks 有向实线带箭头；
// 3. 跨 Map 阻塞（#21 -> #15）与外部/未收录阻塞源（#9999 -> 状态未知）均显式保留，绝不静默当成已解除；
// 4. 鼠标锚点滚轮缩放、拖拽平移、适配重置、视图切换与节点预览关闭后精确恢复相机与焦点；
// 5. 旧单焦点 /api/projects/:id/graph 路由已彻底退役。
import { caseWrap, setupSuite, addAndSync, openApp, control } from "../lib/harness.mjs";
import { newWindow, waitForProject, waitForGraphNodes } from "../lib/browser.mjs";

async function verifyPathGeometry(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".atlas-issue")].map((button) => ({
      id: button.dataset.iid,
      box: button.getBoundingClientRect(),
    }));
    const edges = [...document.querySelectorAll(".star-edge")];
    if (!edges.length) throw new Error("Expected visible connectors");
    for (const edge of edges) {
      const { from, to } = edge.dataset;
      const others = nodes.filter(({ id }) => id !== from && id !== to);
      const transform = edge.getScreenCTM();
      const length = edge.getTotalLength();
      for (let i = 0; i <= length; i++) {
        const { x, y } = edge.getPointAtLength(i).matrixTransform(transform);
        for (const { id, box } of others) {
          if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
            throw new Error(`#${from} → #${to} crosses #${id} at ${x},${y}`);
        }
      }
    }
    return edges.map((edge) => edge.dataset.from + "→" + edge.dataset.to);
  });
}

export async function run({ run, fixtures }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  const starWindow = async (path = "/?project=101&view=graph", viewport) => {
    const win = await openApp(browser, backend, {
      path,
      ...(viewport ? { viewport } : {}),
    });
    await waitForProject(win.page, 101);
    await waitForGraphNodes(win.page, { min: 1 });
    return win;
  };

  try {
    await addAndSync(backend, mock, "team/alpha");

    cases.push(
      await caseWrap(run, "legacy-single-focus-route-retired", async () => {
        const res = await backend.api("/api/projects/101/graph?focus=15");
        if (res.status !== 404) {
          throw new Error(`legacy /api/projects/101/graph must return 404, got ${res.status}`);
        }
        return { retiredStatus: res.status };
      }),
    );

    cases.push(
      await caseWrap(run, "shared-filter-open-default-and-closed-prereqs", async () => {
        const win = await starWindow();
        const page = win.page;

        const openIids = await page
          .locator(".star-node")
          .evaluateAll((els) => els.map((e) => Number(e.dataset.iid)).sort((a, b) => a - b));
        if (openIids.includes(11) || openIids.includes(16)) {
          throw new Error(`default status=open must hide closed issues: ${openIids}`);
        }
        if (!openIids.includes(10) || !openIids.includes(15) || !openIids.includes(21)) {
          throw new Error(`open map #10, #15 and cross-map blocker #21 must appear: ${openIids}`);
        }

        // wayfinder:map (#10, #20) 独占金色菱形
        const map10Shape = await page.locator('.star-node[data-iid="10"]').getAttribute("data-shape");
        const map10Diamond = await page
          .locator('.star-node[data-iid="10"]')
          .evaluate((el) => el.classList.contains("is-map-diamond"));
        if (map10Shape !== "diamond" || !map10Diamond) {
          throw new Error(`wayfinder:map #10 must be golden diamond, got shape=${map10Shape}`);
        }

        // 切换到「全部」后，closed 前置 #11 与 #16 出现在星图，且与切去 Billboard 的集合逐一相等
        await page.locator('[data-filter-status="all"]').click();
        await page.waitForSelector('.star-node[data-iid="11"]');
        const allStarIids = await page
          .locator(".star-node")
          .evaluateAll((els) => els.map((e) => Number(e.dataset.iid)).sort((a, b) => a - b));
        for (const closedId of [11, 16]) {
          if (!allStarIids.includes(closedId)) {
            throw new Error(`status=all must include closed prerequisite #${closedId}`);
          }
        }

        await page.locator('[data-view="billboard"]').click();
        await page.waitForSelector(".record");
        await page.getByRole("button", { name: "全部展开", exact: true }).click();
        const allBillboardIids = await page
          .locator(".record")
          .evaluateAll((els) => els.map((e) => Number(e.dataset.iid)).sort((a, b) => a - b));
        if (JSON.stringify(allStarIids) !== JSON.stringify(allBillboardIids)) {
          throw new Error(
            `Star-Map (${allStarIids}) and Billboard (${allBillboardIids}) must share exact filter domain`,
          );
        }

        await run.screenshot(page, "star-map-shared-filter.png");
        await win.context.close();
        return { openCount: openIids.length, allCount: allStarIids.length };
      }),
    );

    cases.push(
      await caseWrap(run, "exact-search-keeps-upstream-and-provenance", async () => {
        const win = await starWindow();
        const { page } = win;
        await page.fill("#query", "#15");
        await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="15"]');
        const hits = await page.locator(".star-node").evaluateAll(nodes => nodes.map(n => n.dataset.iid));
        if (hits.join() !== "15") throw new Error("Context must not inflate search count: " + hits);
        for (const id of [12, 21]) {
          await page.waitForSelector(`.context-node[data-iid="${id}"][data-context="outside"]`);
          await page.waitForSelector(`.star-edge-blocks[data-from="${id}"][data-to="15"]`, { state: "attached" });
        }
        await page.getByRole("button", { name: "关系依据" }).click();
        const evidence = await page.locator(".star-proof").innerText();
        if (!evidence.includes("#21 blocks #15") || !/正文|平台原生/.test(evidence)) {
          throw new Error("Missing cross-map blocker or origin: " + evidence);
        }
        await page.keyboard.press("Escape");
        await page.locator('.context-node[data-iid="12"]').click();
        await page.waitForSelector("#reader[open]");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.dataset.iid === "12");
        if ((await page.inputValue("#query")) !== "#15") throw new Error("Preview reset the search");
        await run.screenshot(page, "dependency-path-context.png");
        await win.context.close();
        return { hits, evidence };
      }),
    );

    cases.push(
      await caseWrap(run, "directed-blocks-undirected-relates-and-unknown-blocker", async () => {
        // 先打开一次 #13 / #15 以触发其原生 relates links 后台拉取落库，确保无向 relates 边已在快照中
        await backend.api("/api/v2/projects/101/issues/13");
        await backend.api("/api/v2/projects/101/issues/15");
        await new Promise((r) => setTimeout(r, 120));

        // 为 #30 注入一条未收录阻塞源 Blocked by: #9999，验证未收录阻塞源显式呈现为「状态未知」
        await control(mock, "updateIssue", {
          project: 101,
          iid: 30,
          patch: { description: "Blocked by: #9999\n\n本 Issue 含未收录外部阻塞源。" },
        });
        await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });

        const win = await starWindow();
        const page = win.page;
        await page.locator('[data-filter-status="all"]').click();
        await page.waitForSelector('.star-node[data-iid="11"]');

        const edgeStats = await page.evaluate(() => {
          const blocksLines = [...document.querySelectorAll("svg .star-edge-blocks")];
          const relatesLines = [...document.querySelectorAll("svg .star-edge-relates")];
          return {
            blocksCount: blocksLines.length,
            blocksAllHaveArrow: blocksLines.every((l) =>
              (l.getAttribute("marker-end") || "").includes("starArrowBlocks"),
            ),
            relatesCount: relatesLines.length,
            relatesAnyArrow: relatesLines.some((l) => Boolean(l.getAttribute("marker-end"))),
          };
        });
        if (edgeStats.blocksCount < 4 || !edgeStats.blocksAllHaveArrow) {
          throw new Error(`directed blocks edges missing arrow markers: ${JSON.stringify(edgeStats)}`);
        }
        if (edgeStats.relatesCount < 1 || edgeStats.relatesAnyArrow) {
          throw new Error(
            `undirected relates edges (expected from ${JSON.stringify(expect.alpha.relatesPairs)}) must have zero arrowheads: ${JSON.stringify(edgeStats)}`,
          );
        }

        // #30 有未收录 blocker (#9999)：聚焦 #30 时星图 HUD 与阅读预览均须显式标注「状态未知」而非静默消除
        await page.locator('.star-node[data-iid="30"]').focus();
        const hudText = await page.locator("#starHud").textContent();
        if (!hudText.includes("#30") || !hudText.includes("未收录/状态未知")) {
          throw new Error(`unresolved blocker must appear in star-map HUD: ${hudText}`);
        }
        await page.locator('.star-node[data-iid="30"]').click();
        await page.waitForSelector("#reader[open]");
        const metaText = await page.locator("#readerMeta").textContent();
        if (
          !metaText.includes("blocked by") ||
          !metaText.includes("#9999") ||
          !metaText.includes("未收录 / 状态未知")
        ) {
          throw new Error(`unresolved blocker #9999 missing in reader header: ${metaText}`);
        }

        await win.context.close();
        return edgeStats;
      }),
    );

    cases.push(
      await caseWrap(run, "cursor-anchored-wheel-zoom-pan-and-preview-return", async () => {
        const win = await starWindow("/?project=101&view=graph", { width: 760, height: 850 });
        const page = win.page;

        const initialFitZoom = await page.locator("#starZoomLabel").textContent();
        const targetNode = page.locator('.star-node[data-iid="13"]');
        const beforeBox = await targetNode.boundingBox();
        const anchorX = beforeBox.x + beforeBox.width / 2;
        const anchorY = beforeBox.y + beforeBox.height / 2;

        await page.mouse.move(anchorX, anchorY);
        await page.mouse.wheel(0, -240);

        const zoomLabelAfterWheel = await page.locator("#starZoomLabel").textContent();
        if (zoomLabelAfterWheel === initialFitZoom) {
          throw new Error(`wheel zoom did not change scale: ${zoomLabelAfterWheel}`);
        }
        const afterWheelBox = await targetNode.boundingBox();
        const driftX = Math.abs(afterWheelBox.x + afterWheelBox.width / 2 - anchorX);
        const driftY = Math.abs(afterWheelBox.y + afterWheelBox.height / 2 - anchorY);
        if (driftX > 4 || driftY > 4) {
          throw new Error(`cursor-anchored zoom drifted (${driftX.toFixed(2)}, ${driftY.toFixed(2)})`);
        }

        // 画布空白拖拽平移
        const skyBox = await page.locator("#starSky").boundingBox();
        await page.mouse.move(skyBox.x + 24, skyBox.y + 24);
        await page.mouse.down();
        await page.mouse.move(skyBox.x + 115, skyBox.y + 85, { steps: 5 });
        await page.mouse.up();

        const cameraBeforePreview = await page.locator("#starStage").getAttribute("style");
        const skyBeforePreview = await page.locator("#starSky").boundingBox();
        const node15BoxBefore = await page.locator('.star-node[data-iid="15"]').boundingBox();
        const node15Before = {
          x: node15BoxBefore.x - skyBeforePreview.x,
          y: node15BoxBefore.y - skyBeforePreview.y,
        };

        // 点击 #15 打开右侧预览（URL 不变）-> 沿 blocked by #12 深入一层 -> 逐层按 Esc / × 返回 -> 相机与高亮完整保留
        const urlBefore = page.url();
        await page.locator('.star-node[data-iid="15"]').click();
        await page.waitForSelector("#reader[open]");
        if (page.url() !== urlBefore) {
          throw new Error(`preview from star-map mutated URL: ${urlBefore} -> ${page.url()}`);
        }
        await page.locator('[data-header-blocker="12"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#12"),
        );

        await page.keyboard.press("Escape");
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#15"),
        );
        await page.locator("#readerClose").click();
        await page.waitForSelector("#reader:not([open])", { state: "attached" });
        await page.waitForFunction(
          () => document.activeElement?.getAttribute("data-iid") === "15",
        );

        const cameraAfterPreview = await page.locator("#starStage").getAttribute("style");
        const skyAfterPreview = await page.locator("#starSky").boundingBox();
        const node15BoxAfter = await page.locator('.star-node[data-iid="15"]').boundingBox();
        const node15After = {
          x: node15BoxAfter.x - skyAfterPreview.x,
          y: node15BoxAfter.y - skyAfterPreview.y,
        };
        if (cameraAfterPreview !== cameraBeforePreview) {
          throw new Error(
            `star-map camera mutated across preview: ${cameraBeforePreview} != ${cameraAfterPreview}`,
          );
        }
        if (
          Math.abs(node15After.x - node15Before.x) > 1 ||
          Math.abs(node15After.y - node15Before.y) > 1
        ) {
          throw new Error(
            `star-map node #15 position shifted: (${node15Before.x},${node15Before.y}) -> (${node15After.x},${node15After.y})`,
          );
        }

        // 切换到 Billboard 再切回 Graph：相机依然保持；点击「适配视图」恢复初始适配缩放
        await page.locator('[data-view="billboard"]').click();
        await page.waitForSelector(".record");
        await page.locator('[data-view="graph"]').click();
        await waitForGraphNodes(page, { min: 1 });
        const cameraAfterViewSwitch = await page.locator("#starStage").getAttribute("style");
        if (cameraAfterViewSwitch !== cameraBeforePreview) {
          throw new Error(`camera lost across Billboard/Graph view switch: ${cameraAfterViewSwitch}`);
        }

        await page.locator('[data-star-zoom="reset"]').click();
        const resetZoom = await page.locator("#starZoomLabel").textContent();
        if (
          Math.abs(parseFloat(resetZoom) - parseFloat(initialFitZoom)) > 1 ||
          resetZoom === zoomLabelAfterWheel
        ) {
          throw new Error(`reset did not restore fit zoom (${initialFitZoom}): got ${resetZoom}`);
        }

        await run.screenshot(page, "star-map-760-halfscreen.png");
        await win.context.close();
        return { initialFitZoom, zoomLabelAfterWheel, driftX, driftY, resetZoom };
      }),
    );
    cases.push(
      await caseWrap(run, "path-routing-focus-and-uncertainty", async () => {
        const { startReviewWorkspace, hasPrivateGitLab } = await import("../lib/review-workspace.mjs");
        const workspace = await startReviewWorkspace();
        const viewport = { width: 760, height: 850 };
        const windows = [];
        const openPath = async (base, project, id, size = viewport) => {
          const win = await newWindow(browser, base + "/?project=" + project + "&view=graph", { viewport: size });
          windows.push(win.context);
          await waitForProject(win.page, project);
          await win.page.fill("#query", "#" + id);
          await win.page.waitForSelector(`.star-map-shell[data-mode="path"] .star-node[data-iid="${id}"]`);
          return win.page;
        };
        try {
          const page = await openPath(workspace.ghBase, 1001, 141);
          await page.mouse.move(12, 12);
          await page.locator('.context-node[data-iid="100"]').hover();
          await page.waitForSelector(".star-popover:not([hidden])");
          await page.getByRole("button", { name: "关系依据" }).click();
          const title = await page.locator(".star-proof header").innerText();
          if (!title.includes("#141")) throw new Error("Hover changed path focus: " + title);
          await page.keyboard.press("Escape");
          await page.fill("#query", "#19");
          await page.waitForSelector('.star-node[data-iid="19"]');
          const guide = await page.locator(".star-guide").innerText();
          if (!guide.includes("来源冲突") || guide.includes("未发现")) throw new Error(guide);
          const unknown = await openPath(workspace.ghBase, 1002, 171);
          const stats = await unknown.locator(".star-stats").innerText();
          if (!stats.includes("已知前置 0") || !stats.includes("未知前置 2")) throw new Error(stats);
          await run.screenshot(unknown, "unknown-prerequisites.png");
          const narrow = await openPath(workspace.ghBase, 1001, 141, { width: 375, height: 850 });
          const chain = await verifyPathGeometry(narrow);
          const clipped = await narrow.locator(".atlas-issue .star-iid").evaluateAll((ids) =>
            ids.some((id) => id.getBoundingClientRect().right > id.parentElement.getBoundingClientRect().right),
          );
          if (clipped) throw new Error("Issue number or filter context clipped at 375px");
          await run.screenshot(narrow, "path-375.png");
          let peers = null;
          if (hasPrivateGitLab) {
            const gl = await openPath(workspace.glBase, 2390, 61);
            peers = await verifyPathGeometry(gl);
            if (!peers.includes("58→60") || peers.includes("59→60") || !peers.includes("59→61"))
              throw new Error("Incorrect direct dependency: " + peers);
            await run.screenshot(gl, "same-tier-routing.png");
          }
          return { title, guide, stats, chain, peers, hasPrivateGitLab };
        } finally {
          await Promise.all(windows.map((ctx) => ctx.close()));
          await workspace.close();
        }
      }),
    );
    cases.push(
      await caseWrap(run, "ten-thousand-project-to-direct-blockers", async () => {
        const { sync } = await addAndSync(backend, mock, "scale/mega");
        if (sync.json.summary.total !== 10000) throw new Error("Missing capacity sample");
        const win = await openApp(browser, backend, {
          path: "/?project=104&view=graph", viewport: {width:760,height:850},
        });
        const {page} = win;
        await waitForProject(page,104);
        await page.waitForSelector('.star-card[data-goal="1"]');
        const start = Date.now();
        await page.fill("#query", "#100");
        await page.waitForSelector('.star-map-shell[data-mode="path"] .star-node[data-iid="100"]');
        for (const id of [99,494]) await page.waitForSelector(`.context-node[data-iid="${id}"]`);
        const elapsedMs = Date.now()-start;
        if (elapsedMs > 5000) throw new Error("Dependency lookup exceeded 5s: "+elapsedMs);
        await run.screenshot(page, "capacity-blockers.png");
        await win.context.close();
        return {items:sync.json.summary.total,elapsedMs};
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
