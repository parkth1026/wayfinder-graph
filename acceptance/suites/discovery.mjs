// AC-003 查找与筛选：组合筛选作用于完整结果集；标签 AND/OR；草稿/应用/取消；排序计数；树只表达归属；普通 GitLab 可用。
import { caseWrap, setupSuite, addAndSync, openApp } from "../lib/harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";

async function applyFilterUI(page, sets) {
  await page.locator("#filtersButton").click();
  await page.waitForSelector("#filtersDialog[open]");
  for (const [id, value] of Object.entries(sets.selects ?? {})) {
    await page.locator(`#${id}`).selectOption(value);
  }
  for (const tag of sets.checkTags ?? []) {
    await page.locator("#filterTags label", { hasText: tag }).locator("input").check();
  }
  if (sets.tagMatch) {
    await page.locator(`[name=tagMatch][value="${sets.tagMatch}"]`).check();
  }
  await page.locator("#applyFilters").click();
  await page.waitForSelector("#filtersDialog[open]", { state: "detached" });
}

export async function run({ run, fixtures }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  try {
    await addAndSync(backend, mock, "team/alpha");
    await addAndSync(backend, mock, "team/gamma");

    cases.push(
      await caseWrap(run, "full-result-filtering", async () => {
        const mega = await addAndSync(backend, mock, "scale/mega");
        if (mega.sync.json.summary.total !== 10000)
          throw new Error(`mega total ${mega.sync.json.summary.total}`);
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=104&view=list",
        });
        await waitForProject(page, 104);
        await waitForRecords(page, { min: 100 });
        // 关闭态筛选作用于完整 10000 条，而非当前页
        await applyFilterUI(page, { selects: { fState: "closed" } });
        await page.waitForFunction(
          (n) => document.querySelector("#resultSummary").textContent.includes(`命中 ${n} / 10000`),
          String(expect.mega.closed),
        );
        const summary = await page.locator("#resultSummary").textContent();
        const closedCount = Number(summary.match(/命中 (\d+) \/ 10000/)?.[1] ?? -1);
        if (closedCount !== expect.mega.closed)
          throw new Error(`closed over full set: ${closedCount} != ${expect.mega.closed}`);
        // 编号排序下第一条是最小关闭号；#7000 远超首页仍可查到
        const closedIids = fixtures.datasets.issues[104]
          .filter((i) => i.state === "closed")
          .map((i) => i.iid);
        const minClosed = Math.min(...closedIids);
        await applyFilterUI(page, { selects: { fState: "closed", fSort: "id" } });
        await page.waitForFunction(
          (iid) => document.querySelector(".record")?.dataset.iid === iid,
          String(minClosed),
        );
        const firstIid = Number(
          (await page.locator(".record .title").first().textContent()).match(/^#(\d+)/)?.[1],
        );
        if (firstIid !== minClosed) throw new Error(`sort id first: ${firstIid} != ${minClosed}`);
        await page.locator("#query").fill(expect.mega.uniqueSearchWord);
        await page.waitForFunction((word) => {
          const summary = document.querySelector("#resultSummary").textContent;
          return summary.includes("命中 1 /");
        }, expect.mega.uniqueSearchWord);
        const hitTitle = await page.locator(".record .title").first().textContent();
        if (!hitTitle.includes(expect.mega.uniqueSearchWord))
          throw new Error(`unique search hit wrong: ${hitTitle}`);
        await run.screenshot(page, "mega-unique-search.png");
        await context.close();
        return { closedCount, firstIid, hitTitle };
      }),
    );

    cases.push(
      await caseWrap(run, "tag-and-or", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 15 });
        await applyFilterUI(page, { checkTags: ["tag-a", "tag-b"], tagMatch: "all" });
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 1 / 18"),
        );
        const andIids = await page.evaluate(() =>
          [...document.querySelectorAll(".record")].map((r) => Number(r.dataset.iid)),
        );
        if (
          JSON.stringify([...andIids].sort((a, b) => a - b)) !== JSON.stringify(expect.alpha.tagAnd)
        )
          throw new Error(`AND: ${andIids} != ${expect.alpha.tagAnd}`);
        await applyFilterUI(page, { checkTags: ["tag-a", "tag-b"], tagMatch: "any" });
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 3 / 18"),
        );
        const orIids = await page.evaluate(() =>
          [...document.querySelectorAll(".record")].map((r) => Number(r.dataset.iid)),
        );
        if (
          JSON.stringify([...orIids].sort((a, b) => a - b)) !== JSON.stringify(expect.alpha.tagOr)
        )
          throw new Error(`OR: ${orIids} != ${expect.alpha.tagOr}`);
        await run.screenshot(page, "tag-or.png");
        await context.close();
        return { andIids, orIids };
      }),
    );

    cases.push(
      await caseWrap(run, "filter-apply-cancel", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 15 });
        const before = await page.locator("#resultSummary").textContent();
        // 编辑草稿但不应用
        await page.locator("#filtersButton").click();
        await page.waitForSelector("#filtersDialog[open]");
        await page.locator("#fState").selectOption("closed");
        await page.waitForFunction(() =>
          /应用后命中 \d+ 条；当前主视图尚未改变。/.test(
            document.querySelector("#filterPreview").textContent,
          ),
        );
        await page.locator('[data-close="filtersDialog"]').click();
        await page.waitForSelector("#filtersDialog[open]", { state: "detached" });
        const afterCancel = await page.locator("#resultSummary").textContent();
        if (afterCancel !== before)
          throw new Error(`cancel changed results: ${before} -> ${afterCancel}`);
        // 应用一次更新
        await page.locator("#filtersButton").click();
        await page.locator("#fState").selectOption("closed");
        await page.locator("#applyFilters").click();
        await page.waitForFunction(
          (n) => document.querySelector("#resultSummary").textContent.includes(`命中 ${n} / 18`),
          String(expect.alpha.closed.length),
        );
        const summary = await page.locator("#resultSummary").textContent();
        await run.screenshot(page, "filter-applied.png");
        await context.close();
        return { before, afterCancel, summary };
      }),
    );

    cases.push(
      await caseWrap(run, "sort-and-count", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list&sort=id",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 15 });
        await applyFilterUI(page, { selects: { fSort: "id" } });
        await page.waitForFunction(
          (iid) => document.querySelector(".record")?.dataset.iid === iid,
          "10",
        );
        const idOrder = await page.evaluate(() =>
          [...document.querySelectorAll(".record")].map((r) => Number(r.dataset.iid)),
        );
        const expected = [...fixtures.datasets.issues[101]].map((i) => i.iid).sort((a, b) => a - b);
        if (JSON.stringify(idOrder) !== JSON.stringify(expected))
          throw new Error(`sort id: ${idOrder} != ${expected}`);
        const expectedTitleOrder = [...fixtures.datasets.issues[101]].sort(
          (a, b) => a.title.localeCompare(b.title, "zh-Hans-CN") || a.iid - b.iid,
        );
        await applyFilterUI(page, { selects: { fSort: "title" } });
        await page.waitForFunction(
          (iid) => document.querySelector(".record")?.dataset.iid === iid,
          String(expectedTitleOrder[0].iid),
        );
        const titleFirst = await page.locator(".record .title").first().textContent();
        if (!titleFirst.startsWith(`#${expectedTitleOrder[0].iid} `))
          throw new Error(`sort title first: ${titleFirst} vs #${expectedTitleOrder[0].iid}`);
        const summary = await page.locator("#resultSummary").textContent();
        if (!summary.includes("命中 18 / 18")) throw new Error(`count mismatch: ${summary}`);
        await context.close();
        return { titleFirst };
      }),
    );

    cases.push(
      await caseWrap(run, "tree-ancestor-context", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=tree",
        });
        await waitForProject(page, 101);
        await page.waitForSelector(".tree-head");
        await page.locator("#query").fill("主通道选型");
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 1 / 18"),
        );
        const heads = await page.evaluate(() =>
          [...document.querySelectorAll(".tree-head")].map((h) => h.textContent),
        );
        const hitMapHead = heads.find((h) => h.includes("#10"));
        if (!hitMapHead) throw new Error(`map ancestor missing: ${heads.join(" | ")}`);
        if (!hitMapHead.includes("归属上下文 · 不计入命中"))
          throw new Error(`ancestor context hint missing: ${hitMapHead}`);
        const records = await page.evaluate(() =>
          [...document.querySelectorAll(".record")].map((r) => Number(r.dataset.iid)),
        );
        if (JSON.stringify(records) !== JSON.stringify(expect.alpha.treeChild12Only))
          throw new Error(`tree hit: ${records}`);
        await run.screenshot(page, "tree-ancestor-context.png");
        await context.close();
        return { heads };
      }),
    );

    cases.push(
      await caseWrap(run, "unassigned-no-map", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 15 });
        await applyFilterUI(page, { selects: { fOwner: "none", fMap: "none" } });
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 3 / 18"),
        );
        const iids = await page.evaluate(() =>
          [...document.querySelectorAll(".record")].map((r) => Number(r.dataset.iid)),
        );
        const expected = expect.alpha.unassigned.filter((iid) =>
          expect.alpha.mapNone.includes(iid),
        );
        if (JSON.stringify(iids) !== JSON.stringify(expected))
          throw new Error(`unassigned+nomap: ${iids} != ${expected}`);
        const meta = await page.locator(".record .metadata").first().textContent();
        if (!meta.includes("未分配") || !meta.includes("无所属Map"))
          throw new Error(`meta wrong: ${meta}`);
        await context.close();
        return { iids, meta };
      }),
    );

    cases.push(
      await caseWrap(run, "ordinary-gitlab", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=103&view=list",
        });
        await waitForProject(page, 103);
        await waitForRecords(page, { min: 10 });
        if (!expect.gamma.noMaps) throw new Error("gamma fixture unexpectedly has maps");
        // 归属树：无 Wayfinder 项目全部落在“无所属 Map”组
        await page.locator('[data-view="tree"]').click();
        await page.waitForSelector(".tree-head");
        const heads = await page.evaluate(() =>
          [...document.querySelectorAll(".tree-head")].map((h) => h.textContent),
        );
        if (heads.length !== 1 || !heads[0].includes("无所属 Map"))
          throw new Error(`gamma tree groups: ${heads.join(" | ")}`);
        // 图：普通 issue 无阻塞闭包 → 单节点 + 原生关联在关系页签
        await page.locator('[data-view="list"]').click();
        await waitForRecords(page, { min: 10 });
        await page.locator(".record .title", { hasText: "#3" }).first().click();
        await page.waitForSelector("#reader[open]");
        await page.locator('[data-reader-tab="relations"]').click();
        const relationsText = await page.locator("#readerBody").textContent();
        if (!relationsText.includes("普通关联") || !relationsText.includes("#5"))
          throw new Error(`native relation missing: ${relationsText.slice(0, 200)}`);
        if (!relationsText.includes("无向")) throw new Error("undirected evidence missing");
        await run.screenshot(page, "gamma-relations.png");
        await context.close();
        return { heads };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
