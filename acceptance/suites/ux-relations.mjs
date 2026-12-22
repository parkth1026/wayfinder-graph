// ux-relations（M1 AC-003）：双平台复合身份与同号隔离、PR 排除（多页）、原生父子与正文 Map 冲突并存、
// 阻塞方向与 relates 无向、跨仓库未知、关系分页与删除对账、普通无归属 Issue。
import { caseWrap } from "../lib/harness.mjs";
import { setupUxSuite, control, requestCounts, resetCounts, openApp } from "../lib/ux-harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";

async function addAndSync(backend, address, projectId, reason = "manual") {
  const add = await backend.api("/api/projects", {
    method: "POST",
    body: JSON.stringify({ address }),
  });
  if (add.status !== 200) throw new Error(`add ${address} failed: ${JSON.stringify(add.json)}`);
  const sync = await backend.api(`/api/projects/${projectId}/sync`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
  if (sync.status !== 200)
    throw new Error(`sync ${projectId} failed: ${JSON.stringify(sync.json)}`);
  return sync.json;
}

async function issueDetail(backend, projectId, iid, { refresh = false } = {}) {
  const path = `/api/projects/${projectId}/issues/${iid}${refresh ? "?refresh=relations" : ""}`;
  const { status, json } = await backend.api(path);
  if (status !== 200 || json?.projectId !== String(projectId) || json.issue?.iid !== iid ||
      !json.issue.title || !Array.isArray(json.issue.relations))
    throw new Error(`${path}: HTTP ${status}, invalid detail for #${iid}`);
  return json;
}

async function projectItems(backend, projectId) {
  const { status, json } = await backend.api(`/api/projects/${projectId}/issues?limit=500`);
  if (status !== 200 || json?.projectId !== String(projectId) || !json.complete ||
      !Array.isArray(json.items) || !json.items.length || json.items.length !== json.total ||
      !json.items.every((row) => Number.isInteger(row?.iid) && row.title))
    throw new Error(`project ${projectId}: HTTP ${status}, incomplete issue list`);
  return json.items;
}

async function showFlatList(page) {
  await page.locator('#toggleFlat[aria-pressed="false"]').click();
  await page.locator('#toggleFlat[aria-pressed="true"]').waitFor();
}

export async function run({ run, fixtures, rootDir }) {
  const { mockGitLab, mockGitHub, gitlab, github, browser, cleanup } = await setupUxSuite(
    run,
    fixtures,
  );
  const cases = [];

  try {
    // 公共准备：gitlab team/alpha + github studio/agent-tools
    await addAndSync(gitlab, `${mockGitLab.baseUrl}/team/alpha`, 101);
    await addAndSync(github, "studio/agent-tools", 901);

    cases.push(
      await caseWrap(run, "platform-host-repo-iid-isolation", async () => {
        // 同号 #10：GitLab alpha vs GitHub studio/agent-tools
        const gl = await issueDetail(gitlab, 101, 10);
        const gh = await issueDetail(github, 901, 10);
        run.assert(
          "platform-host-repo-iid-isolation",
          "两平台同号 #10 同时可读且内容不同",
          gl.issue?.iid === 10 && gh.issue?.iid === 10 && gl.issue.title !== gh.issue.title,
        );
        run.assert(
          "platform-host-repo-iid-isolation",
          "响应身份回显平台（不串）",
          gl.platform === "gitlab" && gh.platform === "github" && gl.backendId && gh.backendId && gl.backendId !== gh.backendId,
        );
        // 双窗口并行同号不串
        const winGl = await openApp(browser, gitlab, { path: "/?project=101&view=list" });
        const winGh = await openApp(browser, github, { path: "/?project=901&view=list" });
        await waitForProject(winGl.page, 101);
        await waitForProject(winGh.page, 901);
        await showFlatList(winGl.page);
        await showFlatList(winGh.page);
        await waitForRecords(winGl.page, { min: 5 });
        await waitForRecords(winGh.page, { min: 5 });
        const titleGl = await winGl.page.evaluate(
          () => document.querySelector(".record")?.textContent ?? "",
        );
        const titleGh = await winGh.page.evaluate(
          () => document.querySelector(".record")?.textContent ?? "",
        );
        run.assert(
          "platform-host-repo-iid-isolation",
          "两窗口首条记录不同（数据未串）",
          titleGl && titleGh && titleGl !== titleGh,
        );
        await run.screenshot(winGl.page, "isolation-gitlab.png");
        await run.screenshot(winGh.page, "isolation-github.png");
        await winGl.context.close();
        await winGh.context.close();
        return { gitlab: gl.issue.title.slice(0, 16), github: gh.issue.title.slice(0, 16) };
      }),
    );

    cases.push(
      await caseWrap(run, "github-pr-excluded-all-pages", async () => {
        await resetCounts(mockGitHub);
        const sync = await addAndSync(github, "chen/mixed-prs", 906);
        run.assert(
          "github-pr-excluded-all-pages",
          "195 条混合列表只留 130 个 Issue（PR 全页排除）",
          sync.summary?.total === 130,
          `total=${sync.summary?.total}`,
        );
        const counts = await requestCounts(mockGitHub);
        const pages = counts.entries.filter(
          (e) =>
            e.kind === "issues-list" && e.path.includes("/906/") && e.path.includes("per_page=100"),
        ).length;
        run.assert(
          "github-pr-excluded-all-pages",
          "列表跨多页读取（≥2 页）",
          pages >= 2,
          `pages=${pages}`,
        );
        const list = await projectItems(github, 906);
        run.assert(
          "github-pr-excluded-all-pages",
          "检索结果无 PR 混入",
          list.length === 130 && list.every((r) => !/PR #/.test(r.title ?? "")),
        );
        return { total: sync.summary.total, pages };
      }),
    );

    cases.push(
      await caseWrap(run, "native-parent-map-conflict", async () => {
        const detail = await issueDetail(github, 901, 16, { refresh: true });
        const kinds = (detail.issue?.relations ?? []).map((r) => `${r.kind}#${r.iid}`);
        run.assert(
          "native-parent-map-conflict",
          "原生父 #10 与正文 Map #20 同时保留（不互相覆盖）",
          kinds.includes("native-parent#10") && kinds.includes("map#20"),
          JSON.stringify(kinds),
        );
        const parent = detail.issue.relations.find((r) => r.kind === "native-parent" && r.iid === 10);
        const map = detail.issue.relations.find((r) => r.kind === "map" && r.iid === 20);
        run.assert(
          "native-parent-map-conflict",
          "两种关系来源分别标注",
          /原生父|sub-issues/.test(parent.evidence) && /Part of/.test(map.evidence),
        );
        // 阅读器 UI：关系页签两条来源并列
        const { page, context } = await openApp(browser, github, {
          path: "/?project=901&view=list",
        });
        const pageErrors = [];
        page.on("pageerror", (e) => pageErrors.push(String(e)));
        page.on("console", (m) => {
          if (m.type() === "error") pageErrors.push(m.text());
        });
        await showFlatList(page);
        await waitForRecords(page, { min: 3 });
        await page.locator('.record [data-row-open="16"]').click();
        try {
          await page.waitForSelector("#reader[open]", { timeout: 10000 });
        } catch (error) {
          await run.screenshot(page, "native-parent-reader-timeout.png");
          throw new Error(
            `reader did not open: pageErrors=${JSON.stringify(pageErrors.slice(0, 4))} body=${await page.evaluate(() => (document.body.textContent ?? "").slice(0, 200))}`,
            { cause: error },
          );
        }
        await page.locator('[data-reader-tab="relations"]').click();
        const relText = await page.locator("#readerBody .issue-nav-parent-bar").innerText();
        run.assert(
          "native-parent-map-conflict",
          "阅读器同时展示原生父与 Map 归属",
          /平台父子/.test(relText) && /平台 #10，正文 #20/.test(relText),
          relText,
        );
        await run.screenshot(page, "native-parent-map-conflict.png");
        await context.close();
        return { kinds };
      }),
    );

    cases.push(
      await caseWrap(run, "blocks-direction-relates-undirected", async () => {
        // GitHub 原生依赖方向：#12 blocked_by #11；#11 blocking #12
        const d12 = await issueDetail(github, 901, 12, { refresh: true });
        const d11 = await issueDetail(github, 901, 11, { refresh: true });
        run.assert(
          "blocks-direction-relates-undirected",
          "#12 被 #11 阻塞（方向保留）",
          (d12.issue.relations ?? []).some((r) => r.kind === "blocked-by" && r.iid === 11),
        );
        run.assert(
          "blocks-direction-relates-undirected",
          "#11 阻塞 #12（反向视角）",
          (d11.issue.relations ?? []).some((r) => r.kind === "blocks" && r.iid === 12),
        );
        run.assert(
          "blocks-direction-relates-undirected",
          "依赖来源标注为 GitHub 原生 dependencies",
          (d12.issue.relations ?? []).some(
            (r) => r.kind === "blocked-by" && r.iid === 11 && /dependencies/.test(r.evidence),
          ),
        );
        // GitLab relates 无向：#12 ↔ #14；relates 不进入阻塞闭包
        const g12 = await issueDetail(gitlab, 101, 12, { refresh: true });
        const g14 = await issueDetail(gitlab, 101, 14, { refresh: true });
        run.assert(
          "blocks-direction-relates-undirected",
          "GitLab relates 无向（两侧都能看到）",
          (g12.issue.relations ?? []).some((r) => r.kind === "relates" && r.iid === 14) &&
            (g14.issue.relations ?? []).some((r) => r.kind === "relates" && r.iid === 12),
        );
        run.assert(
          "blocks-direction-relates-undirected",
          "relates 明示无向且不等于阻塞",
          (g12.issue.relations ?? []).some(
            (r) => r.kind === "relates" && r.iid === 14 && /无向/.test(r.evidence ?? ""),
          ) &&
            !(g12.issue.relations ?? []).some((r) => r.kind === "relates" && r.evidence === "阻塞"),
        );
        const pair = await issueDetail(gitlab, 101, 33, { refresh: true });
        run.assert(
          "blocks-direction-relates-undirected",
          "#33 与 #34 有直接无向关系",
          pair.issue.relations.some((r) => r.kind === "relates" && r.iid === 34),
        );
        const nodes = {};
        for (const focus of [33, 13]) {
          const { status, json } = await gitlab.api(`/api/v2/projects/101/star-map?focus=${focus}`);
          const data = json?.data;
          run.assert(
            "blocks-direction-relates-undirected",
            `星图成功返回焦点 #${focus} 与有效节点`,
            status === 200 && json?.projectId === "101" && data?.focusIid === focus &&
              Array.isArray(data.nodes) && data.nodes.every((n) => Number.isInteger(n?.iid)) &&
              data.nodes.some((n) => n.iid === focus),
            `HTTP ${status}, focus=${data?.focusIid}`,
          );
          nodes[focus] = data.nodes.map((n) => n.iid);
        }
        run.assert(
          "blocks-direction-relates-undirected",
          "relates 一跳展示（#34 在 #33 范围）",
          nodes[33].includes(34),
          JSON.stringify(nodes[33]),
        );
        run.assert(
          "blocks-direction-relates-undirected",
          "relates 不把无关阻塞分量拉入闭包（#33/#34 不在 #13 范围）",
          !nodes[13].includes(33) && !nodes[13].includes(34),
          JSON.stringify(nodes[13]),
        );
        return { blockedBy: "#12←#11", relates: "12↔14、33↔34", nodes };
      }),
    );

    cases.push(
      await caseWrap(run, "cross-repo-unknown", async () => {
        const d14 = await issueDetail(github, 901, 14, { refresh: true });
        const external = (d14.issue?.relations ?? []).filter((r) => r.external);
        run.assert("cross-repo-unknown", "跨仓库依赖以 external 呈现", external.length >= 1);
        const dep = external.find((r) => r.kind === "blocked-by" && r.iid === 5);
        run.assert(
          "cross-repo-unknown",
          "外部目标 #5 来自 external/dep-target",
          dep?.title === "外部仓库被依赖的 Issue",
        );
        run.assert(
          "cross-repo-unknown",
          "外部关系带来源与原文链接",
          /跨仓库/.test(dep.evidence) &&
            typeof dep.sourceUrl === "string" &&
            dep.sourceUrl.includes("dep-target"),
        );
        // 外部 issue 不被虚构为本仓库对象
        const items = await projectItems(github, 901);
        run.assert(
          "cross-repo-unknown",
          "外部仓库 Issue 不混入本仓库检索",
          !items.some((r) => r.iid === 5 && /外部仓库/.test(r.title ?? "")),
        );
        return { external: external.map((r) => `${r.kind}#${r.iid}@external`) };
      }),
    );

    cases.push(
      await caseWrap(run, "relation-pagination-deletion", async () => {
        await addAndSync(github, "chen/wide-family", 904);
        const d1 = await issueDetail(github, 904, 1, { refresh: true });
        run.assert(
          "relation-pagination-deletion",
          "130 个原生子 Issue 全量分页读取",
          d1.issue.nativeChildren?.length === 130 && d1.issue.nativeChildren.includes(5),
          `children=${(d1.issue?.nativeChildren ?? []).length}`,
        );
        const counts = await requestCounts(mockGitHub);
        const subPages = new Set(
          counts.entries
            .filter((e) => e.kind === "issue-sub-issues" && e.path.includes("/904/issues/1/"))
            .map((e) => new URL(e.path, mockGitHub.baseUrl).searchParams.get("page") ?? "1"),
        ).size;
        run.assert(
          "relation-pagination-deletion",
          "sub_issues 分页请求 ≥2 页",
          subPages >= 2,
          `pages=${subPages}`,
        );
        // 删除一个子项（上游 updated_at 变化 → 增量对账移除）
        const removed = await control(mockGitHub, "removeSubIssue", { repo: 904, parent: 1, number: 5 });
        run.assert("relation-pagination-deletion", "模拟平台已接受移除 #5", removed?.ok === true);
        const sync = await github.api("/api/projects/904/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        run.assert("relation-pagination-deletion", "增量同步完成", sync.status === 200);
        const d1b = await issueDetail(github, 904, 1, { refresh: true });
        run.assert(
          "relation-pagination-deletion",
          "删除后对账为 129（不残留）",
          d1b.issue.nativeChildren?.length === 129 && !d1b.issue.nativeChildren.includes(5),
          `children=${(d1b.issue?.nativeChildren ?? []).length}`,
        );
        // 子项侧：#5 的原生父被移除
        const d5 = await issueDetail(github, 904, 5, { refresh: true });
        run.assert(
          "relation-pagination-deletion",
          "被删子项的原生父同步移除",
          d5.issue.relations.every((r) => r.kind !== "native-parent"),
          JSON.stringify((d5.issue?.relations ?? []).map((r) => r.kind)),
        );
        return { before: d1.issue.nativeChildren.length, after: d1b.issue.nativeChildren.length, subPages };
      }),
    );

    cases.push(
      await caseWrap(run, "ordinary-issue-without-map", async () => {
        const gh = await issueDetail(github, 901, 14, { refresh: true });
        run.assert(
          "ordinary-issue-without-map",
          "GitHub 普通无归属 Issue 正常读取",
          gh.issue?.iid === 14 &&
            gh.issue?.type === "issue" &&
            !gh.issue.relations.some((r) => r.kind === "map"),
        );
        await addAndSync(gitlab, `${mockGitLab.baseUrl}/team/gamma`, 103);
        const gl = await issueDetail(gitlab, 103, 1, { refresh: true });
        run.assert(
          "ordinary-issue-without-map",
          "GitLab 普通项目（无 Wayfinder）正常读取",
          gl.issue?.iid === 1 && gl.issue?.mapIid === null,
        );
        const { page, context } = await openApp(browser, gitlab, {
          path: "/?project=103&view=list",
        });
        await waitForRecords(page, { min: 5 });
        const text = await page.evaluate(() => document.body.textContent ?? "");
        run.assert(
          "ordinary-issue-without-map",
          "普通项目 UI 不造 Map",
          !/归属树.*wayfinder:map/.test(text),
        );
        await run.screenshot(page, "ordinary-issue.png");
        await context.close();
        return { github: "#14 type=issue", gitlab: "gamma #1" };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
