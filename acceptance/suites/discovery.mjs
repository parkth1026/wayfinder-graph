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
          path: "/?project=104&view=billboard",
        });
        await waitForProject(page, 104);
        await waitForRecords(page, { min: 100 });
        await page.locator("#toggleFlat").click();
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
        // 按编号全局排序，加载下一批后仍与完整数据集一致。
        const closedIids = fixtures.datasets.issues[104]
          .filter((i) => i.state === "closed")
          .map((i) => i.iid)
          .sort((a, b) => a - b);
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
        const rows = page.locator('.record[data-hit="true"]');
        const initial = await rows.count();
        if (initial >= closedCount) throw new Error("expected incremental rendering");
        await page.locator("#loadMoreRows").click();
        const loaded = await rows.evaluateAll(items => items.map(item => Number(item.dataset.iid)));
        if (loaded.length <= initial || loaded.some((id, index) => id !== closedIids[index]))
          throw new Error("unexpected order across batches");
        const last = closedIids.at(-1);
        if (loaded.includes(last)) throw new Error("search anchor must start off-screen");
        await page.locator("#query").fill("#" + last);
        await page.waitForFunction(iid =>
          document.querySelector("#resultSummary").textContent.includes("命中 1 /") &&
          document.querySelector(".record")?.dataset.iid === String(iid), last,
        );
        await page.locator("#query").fill(expect.mega.uniqueSearchWord);
        await page.waitForFunction(word => {
          const summary = document.querySelector("#resultSummary").textContent;
          return summary.includes("命中 1 /") && document.querySelector(".record .title")?.textContent.includes(word);
        }, expect.mega.uniqueSearchWord);
        const hitTitle = await page.locator(".record .title").first().textContent();
        if (!hitTitle.includes(expect.mega.uniqueSearchWord))
          throw new Error(`unique search hit wrong: ${hitTitle}`);
        await run.screenshot(page, "mega-unique-search.png");
        await context.close();
        return { closedCount, firstIid, initial, loaded: loaded.length, last, hitTitle };
      }),
    );

    cases.push(
      await caseWrap(run, "tag-and-or", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page);
        await applyFilterUI(page, { selects: { fState: "all" }, checkTags: ["tag-a", "tag-b"], tagMatch: "all" });
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 1 / 18"),
        );
        const andIids = await page.evaluate(() =>
          [...document.querySelectorAll('.record[data-hit="true"]')].map((r) => Number(r.dataset.iid)),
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
          [...document.querySelectorAll('.record[data-hit="true"]')].map((r) => Number(r.dataset.iid)),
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
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page);
        const before = await page.locator("#resultSummary").textContent();
        // 编辑草稿但不应用
        await page.locator("#filtersButton").click();
        await page.waitForSelector("#filtersDialog[open]");
        await page.locator("#fState").selectOption("closed");
        await page.waitForFunction((count) =>
          document.querySelector("#filterPreview").textContent ===
            `应用后命中 ${count} 条；当前主视图尚未改变。`, expect.alpha.closed.length,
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
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page);
        await page.locator("#toggleFlat").click();
        await applyFilterUI(page, { selects: { fState: "all", fSort: "id" } });
        await waitForRecords(page, { min: expect.alpha.total });
        await page.waitForFunction(
          (iid) => document.querySelector(".record")?.dataset.iid === iid,
          "10",
        );
        const idOrder = await page.evaluate(() =>
          [...document.querySelectorAll('.record[data-hit="true"]')].map((r) => Number(r.dataset.iid)),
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
        const titleOrder = await page.locator('.record[data-hit="true"]').evaluateAll(
          rows => rows.map(row => Number(row.dataset.iid)),
        );
        if (JSON.stringify(titleOrder) !== JSON.stringify(expectedTitleOrder.map(issue => issue.iid)))
          throw new Error("title sort mismatch: " + titleOrder);
        const summary = await page.locator("#resultSummary").textContent();
        if (!summary.includes("命中 18 / 18")) throw new Error(`count mismatch: ${summary}`);
        await context.close();
        return { titleFirst, titleOrder };
      }),
    );

    cases.push(
      await caseWrap(run, "tree-ancestor-context", async () => {
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page);
        if (await page.locator('.record[data-iid="12"]').count()) throw new Error("child expanded before search");
        await page.locator("#query").fill("主通道选型");
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 1 / 18"),
        );
        const heads = await page.evaluate(() =>
          [...document.querySelectorAll('.record[data-ancestor-context="true"]')].map((h) => h.textContent),
        );
        const hitMapHead = heads.find((h) => h.includes("#10"));
        if (!hitMapHead) throw new Error(`map ancestor missing: ${heads.join(" | ")}`);
        if (heads.length !== 1 || !hitMapHead.includes("上下文父项") ||
            !(await page.locator("#resultSummary").textContent()).includes("另有 1 个祖先"))
          throw new Error(`ancestor context hint missing: ${hitMapHead}`);
        const records = await page.evaluate(() =>
          [...document.querySelectorAll('.record[data-hit="true"]')].map((r) => Number(r.dataset.iid)),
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
          path: "/?project=101&view=billboard",
        });
        await waitForProject(page, 101);
        await waitForRecords(page);
        await applyFilterUI(page, { selects: { fState: "all", fOwner: "none", fMap: "none", fSort: "id" } });
        await page.waitForFunction(() =>
          document.querySelector("#resultSummary").textContent.includes("命中 3 / 18"),
        );
        const iids = await page.evaluate(() =>
          [...document.querySelectorAll('.record[data-hit="true"]')].map((r) => Number(r.dataset.iid)),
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
          path: "/?project=103&view=billboard",
        });
        await waitForProject(page, 103);
        await waitForRecords(page);
        if (!expect.gamma.noMaps) throw new Error("gamma fixture unexpectedly has maps");
        // 无 Map 项目应完整以根项展示，筛选无所属 Map 后仍保留全部 Issue。
        await applyFilterUI(page, { selects: { fState: "all", fMap: "none", fSort: "id" } });
        await waitForRecords(page, { min: expect.gamma.total });
        const heads = await page.locator('.record[data-hit="true"][data-depth="0"]').evaluateAll(
          rows => rows.filter(row => row.textContent.includes("无所属Map")).map(row => Number(row.dataset.iid)),
        );
        const all = fixtures.datasets.issues[103].map(i => i.iid).sort((a,b) => a-b);
        if (JSON.stringify(heads) !== JSON.stringify(all)) throw new Error("gamma roots: " + heads);
        // 从双方分别读取同一条平台关联，证明 #3 ↔ #5 无向，且没有被误判为阻塞。
        await page.locator('[data-row-open="3"]').click();
        for (const peer of [5, 3]) {
          await page.locator('#reader[open] [data-nav-group="relates"]').click();
          const row = page.locator('[data-nav-row="' + peer + '"]');
          await row.locator(".relation-source summary").click();
          const source = await row.locator(".relation-source").innerText();
          if (!source.includes("GitLab 原生关联") ||
              await page.locator('[data-nav-group="blockedBy"], [data-nav-group="blocks"]').count())
            throw new Error("native relation: " + source);
          if (peer === 5) {
            await run.screenshot(page, "gamma-relations.png");
            await row.locator('[data-nav-open="5"]').click();
            await page.locator('.reader-title-iid', { hasText: "#5" }).waitFor();
          }
        }
        await context.close();
        return { heads };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
