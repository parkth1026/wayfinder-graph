// AC-005 阅读与交接：正文/讨论完整可读、来源可追溯、A→B→返回A、关闭恢复、
// prompt 目标稳定/显式改目标/来源与讨论开关/真实剪贴板一致。
import { caseWrap, setupSuite, addAndSync, openApp, control } from "../lib/harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";

export async function run({ run, fixtures }) {
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  const openReader = async (iid, tab = "body") => {
    const win = await openApp(browser, backend, { path: `/?project=101&view=list&issue=${iid}` });
    await waitForProject(win.page, 101);
    await win.page.waitForSelector("#reader[open]", { timeout: 20000 });
    return win;
  };

  try {
    await addAndSync(backend, mock, "team/alpha");

    cases.push(
      await caseWrap(run, "full-body-and-discussion", async () => {
        const win = await openReader(13);
        const page = win.page;
        const fixture = fixtures.datasets.issues[101].find((i) => i.iid === 13);
        const bodyText = await page.locator("#readerBody").textContent();
        for (const marker of ["检查绑定实例", "不在产品中登录或录入 token"]) {
          if (!bodyText.includes(marker)) throw new Error(`body part missing: ${marker}`);
        }
        if (!bodyText.includes("Part of #10"))
          throw new Error("body not from source (header lines dropped)");
        await page.locator('[data-reader-tab="comments"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#readerBody").textContent.includes("讨论 · 4"),
        );
        const commentsText = await page.locator("#readerBody").textContent();
        for (const note of fixtures.datasets.notes["101:13"]) {
          if (!commentsText.includes(note.body)) throw new Error(`note missing: ${note.body}`);
          if (!commentsText.includes(note.author))
            throw new Error(`note author missing: ${note.author}`);
        }
        const sourceLine = await page.evaluate(
          () => document.querySelector("#readerBody").textContent,
        );
        await page.locator('[data-reader-tab="body"]').click();
        const originHref = await page.locator("#gitlabOriginal").getAttribute("href");
        if (!originHref.includes("/team/alpha/-/issues/13"))
          throw new Error(`origin link wrong: ${originHref}`);
        await run.screenshot(page, "reader-discussion.png");
        await win.context.close();
        return { notes: 4, originHref };
      }),
    );

    cases.push(
      await caseWrap(run, "a-b-a-scroll-restore", async () => {
        const win = await openApp(browser, backend, {
          path: "/?project=101&view=list&issue=11",
          clock: true,
        });
        await waitForProject(win.page, 101);
        await win.page.waitForSelector("#reader[open]", { timeout: 20000 });
        const page = win.page;
        await page.waitForFunction(() => document.querySelectorAll("#readerBody p").length > 10);
        await page.evaluate(() => {
          document.querySelector("#readerScroll").scrollTop = 600;
        });
        // 跟随关系到 #12（#11 的关系页签：阻塞此项）
        await page.locator('[data-reader-tab="relations"]').click();
        await page.locator("#readerBody button", { hasText: "阻塞此项 #12" }).click();
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle").textContent.includes("#12"),
        );
        // 阅读期间外部更新了 #11 正文；调度已归后端，直接触发一轮（受控刷新）并等 SSE revision 推到页面
        await control(mock, "updateIssue", {
          project: 101,
          iid: 11,
          patch: { description: "Part of #10\n\n外部更新后的新正文版本：用于验证正文版本提示。" },
        });
        await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        await page.waitForTimeout(1200);
        await page.locator("#readerBack").click();
        // 返回 #11：恢复滚动位置与打开时的正文快照，并提示新版本
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle").textContent.includes("#11"),
        );
        // 返回恢复离开时的页签（关系）；切回正文后阅读位置应恢复
        await page.locator('[data-reader-tab="body"]').click();
        await page.waitForTimeout(300);
        const state = await page.evaluate(() => ({
          scrollTop: Math.round(document.querySelector("#readerScroll").scrollTop),
          updateNotice: !document.querySelector("#readerUpdate").classList.contains("hidden"),
          body: document.querySelector("#readerBody").textContent,
        }));
        if (Math.abs(state.scrollTop - 600) > 80)
          throw new Error(`scroll not restored: ${state.scrollTop}`);
        if (!state.updateNotice) throw new Error("new version notice missing");
        if (!state.body.includes("协议调研")) throw new Error("opened-time body snapshot lost");
        // 查看新版本
        await page.locator("#readerUpdate button", { hasText: "查看新版本" }).click();
        await page.waitForFunction(() =>
          document.querySelector("#readerBody").textContent.includes("外部更新后的新正文版本"),
        );
        await run.screenshot(page, "reader-new-version.png");
        await win.context.close();
        return { scrollTop: state.scrollTop, updateNotice: state.updateNotice };
      }),
    );

    cases.push(
      await caseWrap(run, "reader-close-restores-origin", async () => {
        // 从列表打开 → 关闭 → 恢复列表滚动与选中
        const list = await openApp(browser, backend, { path: "/?project=101&view=list" });
        await waitForProject(list.page, 101);
        await waitForRecords(list.page, { min: 10 });
        await list.page.evaluate(() => {
          document.querySelector("#mainContent").scrollTop = 150;
        });
        await list.page.locator(".record .title", { hasText: "#12" }).click();
        await list.page.waitForSelector("#reader[open]");
        await list.page.locator('[data-close="reader"]').click();
        await list.page.waitForSelector("#reader[open]", { state: "detached" });
        await list.page.waitForTimeout(200);
        const listState = await list.page.evaluate(() => ({
          scrollTop: document.querySelector("#mainContent").scrollTop,
          selected: document.querySelector(".record.selected")?.dataset.iid,
        }));
        if (listState.selected !== "12")
          throw new Error(`selection lost: ${JSON.stringify(listState)}`);
        if (Math.abs(listState.scrollTop - 150) > 40)
          throw new Error(`list scroll lost: ${listState.scrollTop}`);
        // 从图打开节点 → 关闭 → 相机不变
        const g = await openApp(browser, backend, { path: "/?project=101&view=graph&issue=15" });
        await waitForProject(g.page, 101);
        await g.page.waitForSelector(".graph-node");
        const before = await g.page.evaluate(
          () => document.querySelector(".graph-inner").style.transform,
        );
        await g.page.locator(".graph-node[data-iid='12']").click();
        await g.page.waitForSelector("#reader[open]");
        await g.page.locator('[data-close="reader"]').click();
        await g.page.waitForSelector("#reader[open]", { state: "detached" });
        await g.page.waitForTimeout(200);
        const after = await g.page.evaluate(
          () => document.querySelector(".graph-inner").style.transform,
        );
        if (before !== after) throw new Error(`camera changed by reader: ${before} -> ${after}`);
        await list.context.close();
        await g.context.close();
        return { listState };
      }),
    );

    cases.push(
      await caseWrap(run, "prompt-target-stable", async () => {
        const win = await openReader(13);
        const page = win.page;
        await page.locator('[data-reader-tab="relations"]').click();
        await page
          .locator("#readerBody button", { hasText: "所属 Map" })
          .first()
          .click()
          .catch(async () => {
            await page.locator("#readerBody button", { hasText: "被其阻塞 #12" }).click();
          });
        await page.waitForFunction(
          () => !document.querySelector("#readerTitle").textContent.includes("#13"),
        );
        await page.locator('[data-reader-tab="prompt"]').click();
        const heading = await page.locator("#readerBody h3").first().textContent();
        if (!heading.includes("交接目标：#13")) throw new Error(`target drifted: ${heading}`);
        const text = await page.locator(".prompt-text").inputValue();
        if (!text.includes("目标：#13")) throw new Error("payload target drifted");
        const notice = await page.locator("#readerBody .notice").first().textContent();
        if (!notice.includes("复制目标仍为 #13"))
          throw new Error(`stability notice missing: ${notice}`);
        await win.context.close();
        return { heading };
      }),
    );

    cases.push(
      await caseWrap(run, "prompt-explicit-retarget", async () => {
        const win = await openReader(13);
        const page = win.page;
        await page.locator('[data-reader-tab="relations"]').click();
        await page.locator("#readerBody button", { hasText: "被其阻塞 #12" }).first().click();
        await page.waitForFunction(() =>
          document.querySelector("#readerTitle").textContent.includes("#12"),
        );
        await page.locator('[data-reader-tab="prompt"]').click();
        await page.locator("#readerBody button", { hasText: "改为当前 Issue #12" }).click();
        await page.waitForFunction(() =>
          document.querySelector(".prompt-text").value.includes("目标：#12"),
        );
        const text = await page.locator(".prompt-text").inputValue();
        if (!text.includes("目标：#12 主通道选型与边界裁决"))
          throw new Error(`retarget payload wrong: ${text.split("\n")[1]}`);
        if (!text.includes("team/alpha")) throw new Error("project identity missing in payload");
        await run.screenshot(page, "prompt-retarget.png");
        await win.context.close();
        return { firstLines: text.split("\n").slice(0, 4) };
      }),
    );

    cases.push(
      await caseWrap(run, "prompt-sources-and-comments", async () => {
        const win = await openReader(15);
        const page = win.page;
        await page.locator('[data-reader-tab="prompt"]').click();
        let text = await page.locator(".prompt-text").inputValue();
        for (const part of [
          "来源：",
          "/team/alpha/-/issues/15",
          "同步时间：",
          "## 正文",
          "## 直接关系",
          "所属Map：#10",
          "被以下Issue阻塞：#11",
          "被以下Issue阻塞：#12",
          "被以下Issue阻塞：#21",
          "关系来源：阻塞来自 Issue 正文 Blocked by 或 GitLab 原生阻塞；普通关联来自原生 links（无向，不等于阻塞）。",
        ]) {
          if (!text.includes(part)) throw new Error(`prompt part missing: ${part}`);
        }
        if (text.includes("## 当前Issue讨论")) throw new Error("discussion must be opt-in");
        const checkbox = page.locator('#readerBody input[type="checkbox"]');
        await checkbox.check();
        await page.waitForTimeout(200);
        text = await page.locator(".prompt-text").inputValue();
        if (!text.includes("## 当前Issue讨论") || !text.includes("正式包不依赖主仓源码"))
          throw new Error("discussion toggle not reflected");
        await checkbox.uncheck();
        await page.waitForTimeout(200);
        text = await page.locator(".prompt-text").inputValue();
        if (text.includes("## 当前Issue讨论"))
          throw new Error("discussion not removed after uncheck");
        await win.context.close();
        return { length: text.length };
      }),
    );

    cases.push(
      await caseWrap(run, "clipboard-payload", async () => {
        const win = await openReader(13);
        const page = win.page;
        await page.locator('[data-reader-tab="prompt"]').click();
        const expected = await page.locator(".prompt-text").inputValue();
        await page.locator("#readerBody button", { hasText: "复制 prompt" }).click();
        await page.waitForFunction(() =>
          document.querySelector("#readerStatus").textContent.includes("已复制"),
        );
        const clipboard = await page.evaluate(() => navigator.clipboard.readText());
        // Windows 系统剪贴板会把部分换行规范为 CRLF；按规范化换行比较内容一致。
        const normalize = (t) => t.split("\r\n").join("\n");
        if (normalize(clipboard) !== normalize(expected)) {
          run.addText(
            "clipboard-mismatch.txt",
            `CLIPBOARD:
${clipboard}

EXPECTED:
${expected}`,
          );
          throw new Error(
            `clipboard payload mismatch (${clipboard.length} vs ${expected.length} chars)`,
          );
        }
        // 复制链接
        await page.locator("#copyLink").click();
        await page.waitForFunction(() =>
          document.querySelector("#readerStatus").textContent.includes("链接已复制"),
        );
        const link = await page.evaluate(() => navigator.clipboard.readText());
        const parsed = new URL(link);
        if (
          parsed.searchParams.get("project") !== "101" ||
          parsed.searchParams.get("issue") !== "13"
        )
          throw new Error(`share link wrong: ${link}`);
        run.addJson("clipboard-sample.json", {
          payloadHead: expected.split("\n").slice(0, 8),
          link,
        });
        await win.context.close();
        return { link, payloadChars: expected.length };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
