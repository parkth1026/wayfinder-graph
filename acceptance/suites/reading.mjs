// AC-005 阅读与交接（ADR-0001 统一阅读器 + 顶部 Issue 导航契约）：
// 1. 正文与讨论在同一连续视图完整可读，外部新版本不强行打断当前阅读滚动条；
// 2. 顶部 Issue 导航承载子单 / blocked by / blocks / 普通关联，支持多跳 A -> B -> 返回 A 焦点与滚动精确恢复；
// 3. 从列表或项目星图打开预览，关闭后精确恢复列表滚动与星图相机；「完整页面」支持独立 URL 刷新与后退；
// 4. Agent 交接 prompt 目标在关系跳转中保持稳定，支持显式改目标、讨论可选开关与真实剪贴板写入。
import { caseWrap, setupSuite, addAndSync, openApp, control } from "../lib/harness.mjs";
import { waitForProject, waitForRecords, waitForGraphNodes } from "../lib/browser.mjs";

export async function run({ run }) {
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  const openFullReader = async (iid) => {
    const win = await openApp(browser, backend, { path: `/?project=101&issue=${iid}` });
    await waitForProject(win.page, 101);
    await win.page.waitForSelector("#reader[open]", { timeout: 20000 });
    return win;
  };

  try {
    await addAndSync(backend, mock, "team/alpha");

    cases.push(
      await caseWrap(run, "unified-body-discussion-and-non-disruptive-update", async () => {
        const win = await openFullReader(13);
        const page = win.page;
        // 等待后台非阻塞讨论补齐完成并无损刷入同一连续视图
        await page.waitForFunction(
          () => document.querySelector("#readerBody")?.textContent?.includes("已有 clone 不是 API 权限证明。"),
          null,
          { timeout: 10000 },
        );
        const bodyText = await page.locator("#readerBody").textContent();
        for (const marker of [
          "检查绑定实例",
          "不在产品中登录或录入 token",
          "讨论 · 4",
          "已有 clone 不是 API 权限证明。",
          "检测入口需要可重试。",
        ]) {
          if (!bodyText.includes(marker)) {
            throw new Error(`unified reader missing expected body/comment marker: ${marker}`);
          }
        }

        // 外部更新已打开的 #11 时，保留正在阅读的旧正文快照与滚动条，显式点击「查看新版本」才切换
        const win11 = await openFullReader(11);
        await win11.page.waitForFunction(
          () => document.querySelector("#readerBody")?.textContent?.includes("协议调研"),
          null,
          { timeout: 10000 },
        );
        const bodyTopBefore = await win11.page.evaluate(() => {
          window.scrollTo(0, 180);
          document.querySelector("#readerScroll").scrollTop = 180;
          return document.querySelector(".p-body-card").getBoundingClientRect().top;
        });
        await control(mock, "updateIssue", {
          project: 101,
          iid: 11,
          patch: { description: "Part of #10\n\n外部同步后的新正文段落。" },
        });
        await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        await win11.page.waitForSelector("#readerUpdate:not(.hidden)", { timeout: 15000 });
        const midText = await win11.page.locator("#readerBody").textContent();
        const { midScroll, bodyTopAfter } = await win11.page.evaluate(() => ({
          midScroll: Math.max(window.scrollY, document.querySelector("#readerScroll").scrollTop),
          bodyTopAfter: document.querySelector(".p-body-card").getBoundingClientRect().top,
        }));
        if (midText.includes("外部同步后的新正文段落。")) {
          throw new Error("external update yanked active reader body before user consent");
        }
        if (midScroll < 150 || Math.abs(bodyTopAfter - bodyTopBefore) > 45) {
          throw new Error(
            `external update disrupted reading viewport: scroll=${midScroll}, topDelta=${bodyTopAfter - bodyTopBefore}`,
          );
        }
        await win11.page.locator("#readerUpdate button", { hasText: "查看新版本" }).click();
        await win11.page.waitForFunction(() =>
          document.querySelector("#readerBody")?.textContent?.includes("外部同步后的新正文段落。"),
        );

        await win11.context.close();
        await win.context.close();
        return { midScroll };
      }),
    );

    cases.push(
      await caseWrap(run, "issue-navigation-trail-and-origin-restore", async () => {
        // 1. 从 Billboard 滚动后点开 #15 预览（网址不变）-> 顶部 Issue 导航点 blocked by #12 -> 返回 #15 -> 关闭回列表原行
        const list = await openApp(browser, backend, {
          path: "/?project=101",
          viewport: { width: 760, height: 850 },
        });
        await waitForProject(list.page, 101);
        await list.page.locator("#expandBoard").click();
        await waitForRecords(list.page, { min: 10 });
        const listUrl = list.page.url();
        await list.page.evaluate(() => {
          document.querySelector("#mainContent").scrollTop = 140;
        });

        await list.page.locator('.record[data-iid="15"] [data-row-open="15"]').click();
        await list.page.waitForSelector("#reader[open]");
        if (list.page.url() !== listUrl) {
          throw new Error(`preview mutated list URL: ${listUrl} -> ${list.page.url()}`);
        }

        // #15 首屏展示 blocked by #12, #21，且顶部 Issue 导航存在（无单票局部图）
        const hasLocalGraph = await list.page.locator("#readerGraph").count();
        if (hasLocalGraph !== 0) {
          throw new Error("retired single-issue #readerGraph must not exist");
        }
        await list.page.locator('[data-header-blocker="12"]').click();
        await list.page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#12"),
        );
        const trailText = await list.page.locator("#trail").textContent();
        if (!trailText.includes("#15") || !trailText.includes("#12")) {
          throw new Error(`unexpected reading trail: ${trailText}`);
        }
        // #12 首屏反向展示 blocks #13, #15
        const meta12 = await list.page.locator("#readerMeta").textContent();
        if (!meta12.includes("blocks") || !meta12.includes("#15")) {
          throw new Error(`#12 must surface reverse blocks #15: ${meta12}`);
        }

        // 返回 #15，焦点回到刚点过的 [data-header-blocker="12"]
        await list.page.locator("#readerBack").click();
        await list.page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#15"),
        );
        const backFocusAttr = await list.page.evaluate(
          () => document.activeElement?.getAttribute("data-header-blocker") ?? null,
        );
        if (backFocusAttr !== "12") {
          throw new Error(`back from #12 did not restore focus to #12 pill (got ${backFocusAttr})`);
        }

        // 关闭预览回到列表原滚动位置与 #15 行
        await list.page.locator('[data-close="reader"]').click();
        await list.page.waitForSelector("#reader:not([open])", { state: "attached" });
        const listAfter = await list.page.evaluate(() => ({
          scrollTop: document.querySelector("#mainContent").scrollTop,
          focusedRow: document.activeElement?.getAttribute("data-row-open") ?? null,
        }));
        if (listAfter.focusedRow !== "15" || Math.abs(listAfter.scrollTop - 140) > 40) {
          throw new Error(`list origin restore mismatch: ${JSON.stringify(listAfter)}`);
        }
        await list.context.close();

        // 2. 从项目星图打开节点预览 -> 关闭 -> 星图相机不变
        const g = await openApp(browser, backend, { path: "/?project=101&view=graph" });
        await waitForProject(g.page, 101);
        await waitForGraphNodes(g.page, { min: 10 });
        const camBefore = await g.page.locator("#starStage").getAttribute("style");
        await g.page.locator('.star-node[data-iid="13"]').click();
        await g.page.waitForSelector("#reader[open]");
        await g.page.locator('[data-close="reader"]').click();
        await g.page.waitForSelector("#reader:not([open])", { state: "attached" });
        const camAfter = await g.page.locator("#starStage").getAttribute("style");
        if (camBefore !== camAfter) {
          throw new Error(`star-map camera shifted after preview close: ${camBefore} != ${camAfter}`);
        }
        await g.context.close();
        return { trailText, listAfter };
      }),
    );

    cases.push(
      await caseWrap(run, "five-level-reader-evidence-and-return", async () => {
        const win = await openApp(browser, backend, {
          path: "/?project=101&show=20",
          viewport: { width: 760, height: 850 },
        });
        try {
          const { page } = win;
          const url = page.url();
          const steps = [
            [20, '[data-nav-open="21"]', 21],
            [21, '[data-header-blocks="15"]', 15],
            [15, '[data-header-blocker="12"]', 12],
            [12, '[data-header-blocks="13"]', 13],
            [13, '[data-nav-parent="10"]', 10],
          ];
          for (const [source, trigger, target] of steps) {
            await page.locator(trigger).click();
            await page.waitForSelector(`#readerBody[data-content-key$=":${target}"] .reader-insight`);
            if (page.url() !== url) throw new Error(`Preview #${source} → #${target} changed URL`);
          }
          for (const [source, trigger] of steps.reverse()) {
            await page.keyboard.press("Escape");
            await page.waitForFunction(
              ([iid, selector]) => document.querySelector("#readerTitle .reader-title-iid")?.textContent === "#" + iid &&
                document.activeElement?.matches(selector),
              [source, trigger],
            );
          }
          const evidence = page.locator('[data-nav-row="21"] .relation-source');
          await evidence.locator("summary").click();
          if (!(await evidence.locator("div").innerText()).includes("#20")) {
            throw new Error("Child #21 missing parent evidence");
          }
          await page.locator("#readerLocateGraph").click();
          await page.waitForSelector("#reader:not([open])", { state: "attached" });
          await page.waitForSelector('.star-node[data-iid="20"]');
          return { depth: steps.length, origin: 20 };
        } finally {
          await win.context.close();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "prompt-target-stable-until-retargeted-and-clipboard", async () => {
        const win = await openFullReader(15);
        const page = win.page;

        // 沿阻塞关系跳到 #12 -> 再点下游 blocks #13：交接目标仍锁定为 #15，直到显式点击「改为当前 Issue #13」
        await page.locator('[data-header-blocker="12"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#12"),
        );
        await page.locator('[data-header-blocks="13"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle")?.textContent?.includes("#13"),
        );
        await page.waitForFunction(() =>
          document.querySelector("#readerBody")?.textContent?.includes("已有 clone 不是 API 权限证明。"),
        );

        await page.locator('[data-reader-tab="prompt"]').click();
        const promptBefore = await page.locator(".prompt-text").inputValue();
        if (!promptBefore.includes("目标：#15 ")) {
          throw new Error(`handoff target drifted during relation browse: ${promptBefore}`);
        }
        if (promptBefore.includes("## 当前Issue讨论")) {
          throw new Error("comments must be excluded from prompt by default");
        }
        if (!promptBefore.includes("已关闭前置：#11") || !promptBefore.includes("正文 Blocked by")) {
          throw new Error("handoff must separate closed prerequisites and show source");
        }
        await page.locator("#promptIncludeEvidence").uncheck();
        await page.waitForFunction(() => {
          const text = document.querySelector(".prompt-text")?.value;
          return text?.includes("目标：#15 ") && !text.includes("正文 Blocked by");
        });

        await page.locator("#readerBody button", { hasText: "改为当前 Issue #13" }).click();
        await page.waitForFunction(() =>
          document.querySelector(".prompt-text")?.value?.includes("目标：#13 "),
        );

        await page.locator("#promptIncludeComments").check();
        await page.waitForFunction(() =>
          document.querySelector(".prompt-text")?.value?.includes("已有 clone 不是 API 权限证明。"),
        );

        await page.locator("#readerBody button", { hasText: "复制 prompt" }).click();
        await page.waitForFunction(() =>
          document.querySelector("#readerStatus")?.textContent?.includes("prompt 已复制"),
        );
        const expectedPayload = await page.locator(".prompt-text").inputValue();
        const clipPrompt = await page.evaluate(() => navigator.clipboard.readText());
        if (clipPrompt.replace(/\r\n/g, "\n") !== expectedPayload.replace(/\r\n/g, "\n")) {
          throw new Error(`clipboard prompt mismatch (${clipPrompt.length} vs ${expectedPayload.length})`);
        }

        await page.locator("#copyLink").click();
        await page.waitForFunction(() =>
          document.querySelector("#readerStatus")?.textContent?.includes("链接已复制"),
        );
        const link = await page.evaluate(() => navigator.clipboard.readText());
        const parsed = new URL(link);
        if (
          parsed.searchParams.get("project") !== "101" ||
          parsed.searchParams.get("issue") !== "13"
        ) {
          throw new Error(`copied deep link mismatch: ${link}`);
        }

        await run.screenshot(page, "reader-handoff-prompt.png");
        await win.context.close();
        return { link, promptChars: expectedPayload.length };
      }),
    );
    cases.push(
      await caseWrap(run, "handoff-indirect-edge-sources", async () => {
        await addAndSync(backend, mock, "team/beta");
        for (const [target, path] of [[15, [13, 14, 15]], [12, [12, 13, 14]]]) {
          const win = await openApp(browser, backend, { path: `/?project=102&show=${target}` });
          try {
            const { page } = win;
            await page.locator('[data-reader-tab="prompt"]').click();
            const prompt = await page.locator(".prompt-text").inputValue();
            const chain = path.map(iid => "#" + iid).join(" → ");
            if (!prompt.includes(chain)) throw new Error(`Missing path ${chain}`);
            for (const [i, from] of path.slice(0, -1).entries()) {
              const to = path[i + 1];
              const line = prompt.split("\n").find(text => text.startsWith(`#${from} → #${to} · `));
              if (!line?.includes(`#${to} 正文 Blocked by #${from}`)) {
                throw new Error(`Missing edge evidence for #${from} → #${to}: ${line}`);
              }
            }
            await page.locator("#promptIncludeEvidence").uncheck();
            await page.waitForFunction(iid => {
              const text = document.querySelector(".prompt-text")?.value;
              return text?.includes(`目标：#${iid} `) && !text.includes("间接路径") && !text.includes("正文 Blocked by");
            }, target);
          } finally {
            await win.context.close();
          }
        }
        return { project: 102, targets: [15, 12] };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
