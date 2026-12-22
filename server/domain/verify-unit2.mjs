// U2 + U5 前端全链路确定性浏览器 E2E 门禁（AC-002 / AC-005）：
// 1) 启动绑定真实 fixtures/index.mjs 快照（GitHub 101 单 + GitLab 202 单 + 原生工作流/关系冲突/未知阻塞/写回合成项目）的 HTTP Backend；
// 2) 使用 Playwright Chromium 连续运行 3 次完全独立的 BrowserContext（每次零共享缓存/storage），任何 pageerror 立即失败；
// 3) 覆盖 1440×900 宽屏左右并排连续切换、760×850 桌面半屏模态抽屉与独立完整页、375×812 零横向溢出、
//    共享筛选栏（默认 open + OR、wayfinder:* 金色菱形 map 快捷标签、5 类分诊色卡、免费档隐藏工作流、Clear -> open 恢复手动折叠）、
//    Billboard 派生自动展开祖先路径、项目星图缩放平移点星多层跳转（#125 -> #128 -> #120）逐层退栈保持原缩放平移与静止光标防抢焦、
//    GitHub #100 -> #141 行内 blocked by #126 -> blocks #134 逐层 Esc / × 返回原焦点、
//    以及离线草稿人工提交、同字段并发冲突差异展示与 unknown 同目标写入屏障核验解除。
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startReviewWorkspace, hasPrivateGitLab, ghExpectedLease, glExpectedMapTaskOr, workflowConflictInput } from "../../acceptance/lib/review-workspace.mjs";
import { chromiumLaunchOptions } from "../../acceptance/lib/browser.mjs";

const { ghBackend, glBackend, ghBase, glBase, ghMock, glMock, reset, close } = await startReviewWorkspace();
let browser = null;

const receipt = {
  status: "PASS",
  unit: "U2",
  roundsCompleted: 0,
  assertions: 0,
  hasPrivateGitLab,
  roundSummaries: [],
};

function check(cond, msg) {
  assert.ok(cond, msg);
  receipt.assertions += 1;
}

try {
  browser = await (async () => {
    try {
      return await chromium.launch({ headless: true });
    } catch {
      for (const channel of ["chrome", "msedge"]) {
        try {
          return await chromium.launch({ headless: true, channel, ...chromiumLaunchOptions });
        } catch {}
      }
      throw new Error("No Chromium, Chrome, or Edge executable available for Playwright");
    }
  })();

  // ── 连续 3 次完全独立的 BrowserContext 端到端实跑 ──
  for (let round = 1; round <= 3; round += 1) {
    // 每轮重置快照与写回分区，保证 3 轮各自独立可重复、无跨轮状态污染
    if (round > 1) reset(round);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    await context.route("**/*", route => {
      const { origin } = new URL(route.request().url());
      if (origin === ghBase || origin === glBase) return route.continue();
      pageErrors.push("阻止外部请求 " + origin);
      return route.abort();
    });

    try {
      const page = await context.newPage();
      page.on("pageerror", (err) => {
        pageErrors.push(String(err?.stack || err));
      });

      // 1. 1440×900 宽屏：验证一级双视图、默认 open+OR、左右并排连续预览不改网址、手动折叠与搜索祖先展开及 Clear -> open
      await page.goto(`${ghBase}/?project=1001&view=billboard`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.dataset.appReady === "1");
      await page.waitForSelector('.record[data-iid="100"]');

      const primaryViews = await page
        .locator("#worknav [data-view]")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-view")));
      assert.deepEqual(primaryViews, ["home", "billboard", "graph", "recent"], "ADR-0003 workspace navigation");
      check(
        (await page.locator('[data-filter-status="open"]').getAttribute("aria-pressed")) === "true",
        "default status filter must be open",
      );
      check(
        (await page.locator('[data-tag-match="any"]').getAttribute("aria-pressed")) === "true",
        "default tagMatch must be any (OR)",
      );
      check(
        await page.locator("#workflowFilterWrap").evaluate((el) => el.hidden),
        "workflow filter must be hidden when snapshot has no native workflow",
      );

      // 宽屏点击 #100 -> 右侧并排预览，且网址不变；继续点击左侧另一行立即切换预览
      const root = page.locator('[data-toggle-expand="100"]');
      check(await root.getAttribute("aria-expanded") === "false", "start with folded project roots");
      await root.click();
      await page.locator('[data-row-open="119"]').waitFor();
      const listUrlBefore = page.url();
      await page.locator('.record[data-iid="100"] [data-row-open="100"]').click();
      await page.waitForSelector("#reader[open]");
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#100"),
      );
      check(page.url() === listUrlBefore, "clicking Issue must open preview without mutating URL");
      check(
        await page.evaluate(() => document.body.classList.contains("has-preview-split")),
        "1440px preview must use side-by-side split layout",
      );
      check(
        (await page.locator("#readerTitle").textContent()).includes("#100"),
        "preview shows #100",
      );

      // 宽屏下左侧列表仍可直接点击切换单据
      await page.locator("#readIndex button").filter({ hasText: /#119\b/ }).click();
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#119"),
      );
      check(page.url() === listUrlBefore, "switching rows in wide preview keeps list URL intact");
      await page.locator("#readerClose").click();
      await page.waitForSelector("#reader[open]", { state: "hidden" });

      // 手动折叠 #100 -> 搜索 lease 派生自动展开 #100 并仅命中 #119 -> 清除条件复位 status="open" 且恢复 #100 折叠态
      await page.locator('[data-toggle-expand="100"]').click();
      check(
        (await page.locator('[data-toggle-expand="100"]').getAttribute("aria-expanded")) === "false",
        "manual collapse #100",
      );
      check((await page.locator('.record[data-iid="119"]').count()) === 0, "#119 hidden when #100 collapsed");

      // 先验证纯祖先上下文保留：勾选 ready-for-agent 标签（Map #100 无此标签，作为 data-ancestor-context="true" 自动展开带出 #141/#142）
      await page.locator("#tagPopoverSummary").click();
      await page.locator('#inlineTagList input[value="ready-for-agent"]').check();
      await page.locator("#tagPopoverSummary").click();
      await page.waitForFunction(
        () =>
          Boolean(document.querySelector('.record[data-iid="141"]')) &&
          document.querySelector('.record[data-iid="100"]')?.getAttribute("data-ancestor-context") ===
            "true",
      );
      check(
        (await page.locator('.record[data-iid="100"] .ancestor-pill').textContent()) === "上下文父项",
        "unmatched parent Map #100 must carry ancestor context pill",
      );
      await page.locator("#clearFiltersBtn").click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-toggle-expand="100"]')?.getAttribute("aria-expanded") ===
          "false",
      );

      // 再切到 status=all 后搜 lease，验证折叠父项自动展开出 #119，且 Clear 必定复位到 status=open（而非 all）并恢复 #100 折叠态
      await page.locator('[data-filter-status="all"]').click();
      await page.locator("#query").fill("lease");
      await page.waitForFunction(
        (expectedCount) =>
          Boolean(document.querySelector('.record[data-iid="119"]')) &&
          document.querySelector('[data-toggle-expand="100"]')?.getAttribute("aria-expanded") ===
            "true" &&
          document.querySelectorAll(".record").length === expectedCount,
        ghExpectedLease.visibleIids.length,
      );
      const leaseVisibleIids = await page
        .locator(".record")
        .evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-iid"))));
      check(
        leaseVisibleIids.includes(100) && leaseVisibleIids.includes(119),
        `lease search must auto-expand ancestor #100 -> #119 (got ${leaseVisibleIids.join(",")})`,
      );
      await page.locator("#clearFiltersBtn").click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-filter-status="open"]')?.getAttribute("aria-pressed") ===
            "true" &&
          document.querySelector('[data-toggle-expand="100"]')?.getAttribute("aria-expanded") ===
            "false",
      );
      check(
        (await page.locator('.record[data-iid="119"]').count()) === 0,
        "Clear -> open must restore manual collapsed state of #100",
      );
      // 恢复展开 #100 供后续半屏测试
      await page.locator('[data-toggle-expand="100"]').click();

      // 2. 760×850 ChatGPT Desktop 右半屏：测试 #100 -> #141 行内 blocked by #126 -> blocks #134 多层跳读与逐层返回 + 独立完整页
      await page.setViewportSize({ width: 760, height: 850 });
      await page.locator('.record[data-iid="100"] [data-row-open="100"]').click();
      await page.waitForSelector("#reader[open]");
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#100"),
      );
      check(
        await page.evaluate(() => document.querySelector("#reader")?.matches(":modal") === true),
        "760px half-screen preview must open as top-layer modal drawer",
      );

      // Issue 导航按 ready-for-agent 筛选：验证作用域计数 9/25（7 开启 + 2 已关闭）
      await page.locator(".wf-reader-graph .rg-current").filter({ hasText: "#100" }).waitFor();
      await page.locator('[data-reader-tab="relations"]').click();
      await page.locator("[data-nav-tag-select]").selectOption("ready-for-agent");
      await page.waitForFunction(() =>
        document.querySelector('[data-nav-group="children"]')?.textContent?.includes("9/25"),
      );
      check(
        (await page.locator('[data-nav-status="open"]').textContent()).includes("7") &&
          (await page.locator('[data-nav-status="closed"]').textContent()).includes("2"),
        "#100 ready-for-agent children partition must be 7 open + 2 closed",
      );

      // 点 #141 行内的 blocked by #126（而非误开 #141），验证直达 #126 且首屏展示 blocks #114, #134, #141
      const halfScreenUrl = page.url();
      await page.locator('[data-nav-row="141"] [data-nav-blocker="126"]').click();
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#126"),
      );
      check(
        (await page.locator('.rg-band[data-mode="blocks"] [data-issue="134"]').innerText()).includes("#134"),
        "#126 header must show blocks #134",
      );
      await page.locator('[data-reader-tab="relations"]').click();
      check(
        (await page.locator('[data-nav-group="blocks"]').getAttribute("aria-selected")) === "true",
        "#126 Issue Navigation must auto-select blocks group when entered via blocked by",
      );

      // 再顺着 blocks 点进 #134 -> Esc 退回 #126（焦点在 #134）-> 点 × 退回 #100（焦点在 #141 行的 #126 且保留 ready-for-agent）
      await page.locator('.rg-band [data-issue="134"]').click();
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#134"),
      );
      await page.keyboard.press("Escape");
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#126"),
      );
      check(
        await page.evaluate(
          () => document.activeElement?.getAttribute("data-issue") === "134",
        ),
        "Esc from #134 must restore focus to blocks #134 pill on #126",
      );

      await page.locator("#readerClose").click();
      await page.waitForFunction(() =>
        document.querySelector("#readerTitle")?.textContent?.includes("#100"),
      );
      check(
        (await page.locator('[data-nav-group="children"]').textContent()).includes("9/25"),
        "returning to #100 must preserve ready-for-agent tag filter",
      );
      check(
        await page.evaluate(
          () =>
            document.activeElement?.getAttribute("data-nav-blocker") === "126" &&
            Boolean(document.activeElement?.closest('[data-nav-row="141"]')),
        ),
        "closing #126 must restore focus to blocked by #126 on row #141",
      );
      check(page.url() === halfScreenUrl, "multi-layer preview stack must never mutate list URL");

      // 操作页保留折叠属性。专注阅读使用 ?issue=100 独立地址。
      await page.locator('[data-reader-tab="actions"]').click();
      await page.locator("#readerFullPage").click();
      await page.waitForFunction(() => document.body.classList.contains("mode-fullpage"));
      check(page.url().includes("issue=100"), "full page mode updates URL with issue=100");
      check(
        await page.locator("details.p-meta-disclosure").evaluate((el) => el.open === false),
        "760px full page must collapse attributes into closed details disclosure",
      );
      await page.locator("#readerReturnList").click();
      await page.waitForFunction(() => !document.body.classList.contains("mode-fullpage"));
      check(!page.url().includes("issue=100"), "returning to Issue list clears issue=100 param");

      // 3. GitLab 760×850 半屏：免费档隐藏工作流、Billboard 与 Graph 共享 OR 并集、星图缩放平移后 #125 -> #128 -> #120 逐层返回防抢焦
      await page.goto(`${glBase}/?project=2390&view=billboard`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.dataset.appReady === "1");
      await page.waitForSelector(".record");

      check(
        await page.locator("#workflowFilterWrap").evaluate((el) => el.hidden),
        "GitLab Free tier must hide native workflow filter",
      );

      // 同时点选 wayfinder:map 与 wayfinder:task，验证默认 OR 并集在 Billboard 与 Graph 命中完全一致
      await page.locator('[data-preset-tag="wayfinder:task"]').click();
      await page.locator('[data-preset-tag="wayfinder:map"]').click();
      await page.waitForFunction(
        (expectedLen) =>
          document.querySelectorAll('.record[data-hit="true"]').length === expectedLen,
        glExpectedMapTaskOr.matchingIids.length,
      );
      const glBillboardHitIds = await page
        .locator('.record[data-hit="true"]')
        .evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-iid"))).sort((a, b) => a - b));
      assert.deepEqual(
        glBillboardHitIds,
        [...glExpectedMapTaskOr.matchingIids].sort((a, b) => a - b),
        "Billboard OR union must match domain kernel",
      );

      await page.locator('[data-view="graph"]:visible').click();
      await page.locator(".wfgraph [data-map]").click();
      await page.waitForSelector('[data-testid="project-star-map"]');
      const glStarIds = await page
        .locator(".star-node")
        .evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-iid"))).sort((a, b) => a - b));
      assert.deepEqual(
        glStarIds,
        glBillboardHitIds,
        "Project Star-Map Graph and Billboard must render identical matching Issue IDs",
      );
      check(
        (await page.locator('.star-node.is-map-diamond[data-shape="diamond"]').count()) > 0,
        "wayfinder:map nodes must render as golden diamonds in Project Star-Map",
      );

      await page.locator("#clearFiltersBtn").click();
      await page.waitForFunction(
        () => document.querySelector('[data-preset-tag="wayfinder:map"]')?.getAttribute("aria-pressed") === "false",
      );

      if (hasPrivateGitLab) {
        // 完整 GitLab 202 单快照：先放大星图并拖动位置，记录 #125 的缩放、平移与屏幕坐标，再走 #125 -> (+8 展开) #128 -> #120 -> 逐层关回星图
        await page.locator('[data-star-zoom="in"]').click();
        await page.locator('[data-star-zoom="in"]').click();
        const sky = page.locator("#starSky");
        const skyBox = await sky.boundingBox();
        const initialPan = await sky.evaluate(node => [Number(node.dataset.panX), Number(node.dataset.panY)]);
        const star = page.locator('.star-node[data-iid="125"]');
        const box = await star.boundingBox();
        // 把节点拖入画布并偏离中心。若返回时强制居中，原坐标断言必须失败。
        const dx = skyBox.x + skyBox.width * 0.45 - (box.x + box.width / 2);
        const dy = skyBox.y + skyBox.height * 0.55 - (box.y + box.height / 2);
        const cx = skyBox.x + skyBox.width / 2;
        const cy = skyBox.y + skyBox.height / 2;
        await page.mouse.move(cx - dx / 2, cy - dy / 2);
        await page.mouse.down();
        await page.mouse.move(cx + dx / 2, cy + dy / 2, { steps: 5 });
        await page.mouse.up();

        const readStar = () => star.evaluate((node) => {
          const sky = document.querySelector("#starSky");
          const frame = sky.getBoundingClientRect();
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {
            zoomText: document.querySelector("#starZoomLabel").textContent,
            zoom: sky.dataset.zoom,
            panX: sky.dataset.panX,
            panY: sky.dataset.panY,
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            visible: rect.left >= frame.left && rect.right <= frame.right &&
              rect.top >= frame.top && rect.bottom <= frame.bottom && node.contains(hit),
            active125: node.dataset.active === "true",
            hudText: document.querySelector("#starHud")?.textContent ?? "",
            focusedIid: document.activeElement?.getAttribute("data-iid"),
            focusVisible: node.matches(":focus-visible"),
          };
        });

        // 鼠标点开后用 Esc 逐层返回；再从恢复的键盘焦点按 Enter 打开，逐层点击关闭。
        for (const openBy of ["mouse", "keyboard"]) {
          const beforeStar = await readStar();
          check(beforeStar.visible, "#125 must be visible and clickable before preview");
          check(Number(beforeStar.zoom) > 1, "start at a zoomed-in view");
          check(Math.abs(Number(beforeStar.panX) - initialPan[0]) > 1 &&
            Math.abs(Number(beforeStar.panY) - initialPan[1]) > 1, "drag must change both pan coordinates");
          const back = () => openBy === "mouse" ? page.keyboard.press("Escape") : page.locator("#readerClose").click();
          if (openBy === "mouse") await star.click();
          else await page.keyboard.press("Enter");
          await page.waitForFunction(() =>
            document.querySelector("#readerTitle")?.textContent?.includes("#125"),
          );

          // 展开 #125 的全部关系，点 #128，再点 blocks #120
          await page.locator(".wf-reader-graph .rg-more").click();
          await page.locator('.wf-reader-graph [data-issue="128"]').click();
          await page.waitForFunction(() =>
            document.querySelector("#readerTitle")?.textContent?.includes("#128"),
          );
          await page.locator('.wf-reader-graph [data-issue="120"]').click();
          await page.waitForFunction(() =>
            document.querySelector("#readerTitle")?.textContent?.includes("#120"),
          );

          // 第 1 层退栈：#120 -> #128
          await back();
          await page.waitForFunction(() =>
            document.querySelector("#readerTitle")?.textContent?.includes("#128"),
          );
          check(
            await page.evaluate(
              () => document.activeElement?.getAttribute("data-issue") === "120",
            ),
            "closing #120 returns focus to blocks #120 on #128",
          );

          // 第 2 层退栈：#128 -> #125（10 个上游单号保持展开，焦点回到 #128）
          await back();
          await page.waitForFunction(() =>
            document.querySelector("#readerTitle")?.textContent?.includes("#125"),
          );
          check(
            (await page.locator('.wf-reader-graph [data-issue="128"]').count()) === 1 &&
              (await page.evaluate(
                () => document.activeElement?.getAttribute("data-issue") === "128",
              )),
            "closing #128 keeps #125 blocked by expanded and focuses #128",
          );

          // 第 3 层退栈：#125 -> 项目星图（精确恢复缩放、平移、#125 屏幕坐标与锁定高亮）
          await back();
          await page.waitForSelector("#reader[open]", { state: "hidden" });

          const afterStar = await readStar();
          assert.equal(afterStar.zoomText, beforeStar.zoomText, "star-map zoom readout preserved");
          assert.equal(afterStar.zoom, beforeStar.zoom, "star-map zoom factor preserved");
          assert.equal(afterStar.panX, beforeStar.panX, "star-map panX preserved");
          assert.equal(afterStar.panY, beforeStar.panY, "star-map panY preserved");
          assert.equal(afterStar.x, beforeStar.x, "#125 screen X preserved");
          assert.equal(afterStar.y, beforeStar.y, "#125 screen Y preserved");
          check(afterStar.active125 && afterStar.hudText.includes("#125"), "#125 remains active in star-map HUD");
          check(afterStar.focusedIid === "125", "#125 star node regains keyboard focus");
          check(afterStar.visible, "#125 remains visible and clickable after return");
          if (openBy === "mouse") check(afterStar.focusVisible, "Escape restores visible keyboard focus on #125");
        }
      }

      // 4. 原生工作流可见性、5 类分诊色卡区分度、冲突诊断、未收录阻塞、以及 U5 草稿/unknown 写入屏障 E2E
      await page.goto(`${ghBase}/?project=1002&view=billboard`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.dataset.appReady === "1");
      await page.waitForSelector(".record");

      check(
        !(await page.locator("#workflowFilterWrap").evaluate((el) => el.hidden)),
        "workflow filter must be visible when snapshot has native workflowStatus",
      );

      // 校验 wayfinder:map 与 5 类 Matt 分诊标签计算样式底色互不相同
      const firstIid = workflowConflictInput.issues[0].iid;
      const secondIid = workflowConflictInput.issues[1].iid;
      const paletteColors = await page
        .locator(`.record[data-iid="${firstIid}"] .wf-badge`)
        .evaluateAll((els) =>
          els.map((el) => ({
            tag: el.getAttribute("data-tag"),
            bg: getComputedStyle(el).backgroundColor,
            fg: getComputedStyle(el).color,
          })),
        );
      const uniqueBgs = new Set(paletteColors.map((p) => p.bg));
      check(
        uniqueBgs.size === paletteColors.length && paletteColors.length >= 6,
        `expected distinct colors for wayfinder:map + 5 triage tags, got ${JSON.stringify(paletteColors)}`,
      );

      const firstRow = page.locator(`.record[data-iid="${firstIid}"]`);
      const unknownLabels = await firstRow.locator(".rel-iid-unknown").allTextContents();
      check(
        unknownLabels.includes("前置待核实 parkth1026/external-core#9999（未收录 / 状态未知）") &&
          !/受阻于\s*(?:parkth1026\/external-core)?#9999(?!\d)/.test(await firstRow.textContent()),
        "parkth1026/external-core#9999 must appear as an unverified prerequisite, never a confirmed blocker",
      );

      // 打开存在原生 vs 正文父项冲突的 secondIid，验证冲突提示与四维 ResourceState、草稿保存/人工提交及 unknown 屏障
      if (!await page.locator(`.record[data-iid="${secondIid}"]`).count()) {
        await page.locator(`[data-toggle-expand="${firstIid}"]`).click();
      }
      await page.locator(`.record[data-iid="${secondIid}"] [data-row-open="${secondIid}"]`).click();
      await page.waitForSelector("#reader[open]");
      await page.waitForFunction(
        (iid) => document.querySelector("#readerTitle")?.textContent?.includes(`#${iid}`),
        secondIid,
      );
      check(
        (await page.locator('[data-testid="resource-state-strip"]').textContent()).includes("正文:"),
        "4D ResourceState strip must render immediately",
      );
      check(
        (await page.locator(".issue-nav-conflict").count()) >= 1,
        "native vs body parent conflict diagnostic must be visible in Issue Navigation",
      );

      // 存为草稿 -> 不会直接变成已发布评论 -> 点击「人工提交草稿」后写入隔离上游并回读。未实现的删除不可操作。
      await page.locator('[data-reader-tab="comments"]').click();
      await page.locator("#newCommentBody").fill(`Round ${round} offline draft comment`);
      await page.locator("[data-save-comment-draft]").click();
      await page.waitForSelector('[data-testid="saved-drafts-panel"]');
      check(
        !(await page.locator('[data-testid="issue-comments"]').textContent()).includes(
          `Round ${round} offline draft comment`,
        ),
        "saved draft must not auto-publish before explicit user submission",
      );
      const beforeSubmit = ghMock.calls.length;
      await page.locator("[data-submit-draft]").first().click();
      await page.waitForFunction(
        (expected) =>
          document.querySelector('[data-testid="issue-comments"]')?.textContent?.includes(expected),
        `Round ${round} offline draft comment`,
      );
      check(
        (await page.locator(".p-comment", { hasText: "legacy-unmapped" }).locator("[data-delete-comment]").count()) ===
          0,
        "legacy-unmapped comments must never expose delete/edit button",
      );
      check(
        (await page
          .locator(".p-comment", { hasText: `Round ${round} offline draft comment` })
          .locator("[data-delete-comment]")
          .count()) === 0,
        "delete must be disabled until the remote delete path is verified",
      );

      const sent = ghMock.calls.slice(beforeSubmit);
      check(sent.some(c => c.method === "POST" && c.path.endsWith("/comments")), "comment POST reached upstream");
      check(sent.some(c => c.method === "GET" && /\/comments\/\d+$/.test(c.path)), "new comment was read back by ID");
      ghMock.failReadback = true;
      await page.locator("#newCommentBody").fill("Trigger uncertain timeout");
      await page.locator("[data-submit-comment]").click();
      await page.waitForSelector('[data-testid="unknown-write-barrier"]');
      check(
        await page.locator("#newCommentBody").isDisabled(),
        "unknown write barrier must disable conflicting writes on affected target",
      );

      // 切去无关单 firstIid：验证无关目标不受屏障阻塞
      check(!/评论已提交|发表成功/.test(await page.locator("#readerStatus").innerText()), "unknown must never display success");
      ghMock.failReadback = false;
      await page.locator("#readerClose").click();
      await page.waitForSelector("#reader[open]", { state: "hidden" });
      await page.locator(`.record[data-iid="${firstIid}"] [data-row-open="${firstIid}"]`).click();
      await page.waitForSelector("#reader[open]");
      await page.waitForFunction(
        (iid) => document.querySelector("#readerTitle")?.textContent?.includes(`#${iid}`),
        firstIid,
      );
      await page.locator('[data-reader-tab="comments"]').click();
      check(
        !(await page.locator("#newCommentBody").isDisabled()),
        "unrelated Issue must remain writable while another Issue has an unknown barrier",
      );

      // 回到 secondIid 点击「核验远端状态并解除屏障」
      await page.locator("#readerClose").click();
      await page.waitForSelector("#reader[open]", { state: "hidden" });
      await page.locator(`.record[data-iid="${secondIid}"] [data-row-open="${secondIid}"]`).click();
      await page.locator('[data-reader-tab="comments"]').click();
      await page.waitForSelector('[data-testid="unknown-write-barrier"]');
      await page.locator("[data-verify-unknown]").click();
      await page.waitForSelector('[data-testid="unknown-write-barrier"]', { state: "detached" });
      check(
        !(await page.locator("#newCommentBody").isDisabled()),
        "verifying unknown operation must lift target write barrier",
      );

      // 5. 375×812 窄屏零横向撑破检查
      await page.locator("#readerClose").click();
      await page.waitForSelector("#reader[open]", { state: "hidden" });
      await page.setViewportSize({ width: 375, height: 812 });
      const overflow375 = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      check(overflow375 <= 1, `expected zero horizontal overflow at 375px, got +${overflow375}px`);

      assert.equal(
        pageErrors.length,
        0,
        `Round ${round} encountered pageerror(s): ${pageErrors.join("\n")}`,
      );
      receipt.roundsCompleted += 1;
      receipt.roundSummaries.push({ round, pageErrors: 0, status: "PASS" });
    } finally {
      await context.close();
    }
  }
} finally {
  if (browser) await browser.close();
  await close();
}

console.log(JSON.stringify(receipt, null, 2));
