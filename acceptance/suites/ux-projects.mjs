// ux-projects（M1 AC-002）：GitLab 成员与 GitHub 参与集合完整分页检索、各入口一致、
// Issue 访问独立核验、同名消歧、立即回车、迟到响应、非成员 URL/深链、空/错误区分。
import { caseWrap } from "../lib/harness.mjs";
import { startBackend } from "../lib/product.mjs";
import { join } from "node:path";
import { setupUxSuite, control, requestCounts, resetCounts, openApp } from "../lib/ux-harness.mjs";
import { waitForProject, waitForRecords } from "../lib/browser.mjs";

async function openProjectDialog(page) {
  await page.locator("#repository").click();
  await page.waitForSelector("#repositoryDialog[open]", { timeout: 10000 });
}

async function typeQuery(page, text) {
  const input = page.locator("#projectQuery");
  await input.fill("");
  if (text) await input.type(text, { delay: 30 });
}

async function waitCandidates(page, { min = 1, timeout = 15000 } = {}) {
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll("#projectDiscoveryResults .project-option").length >= count,
    min,
    { timeout },
  );
}

export async function run({ run, fixtures, rootDir }) {
  const { mockGitLab, mockGitHub, gitlab, github, browser, cleanup } = await setupUxSuite(
    run,
    fixtures,
  );
  const cases = [];
  let gitlabAddedAlpha = false;
  try {
    cases.push(
      await caseWrap(run, "gitlab-membership-all-entries", async () => {
        await resetCounts(mockGitLab);
        await control(mockGitLab, "setMembership", {
          project: 121,
          user: "reviewer",
          member: false,
        }); // team/p15 公开可见但非成员
        const { page, context } = await openApp(browser, gitlab, { path: "/" });
        await openProjectDialog(page);
        const scopeNote = await page.locator("#repoScopeNote").textContent();
        run.assert("gitlab-membership-all-entries", "平台说明为成员范围", /成员/.test(scopeNote));
        await typeQuery(page, "team/");
        await waitCandidates(page, { min: 10 });
        const paths = await page.$$eval("#projectDiscoveryResults .project-option", (nodes) =>
          nodes.map((n) => n.dataset.path),
        );
        run.assert(
          "gitlab-membership-all-entries",
          "候选来自成员范围（公开非成员项目不出现）",
          !paths.includes("team/p15") &&
            paths.includes("team/alpha") &&
            paths.includes("team/beta"),
        );
        // 入口一致：URL/路径加入同样被成员范围约束
        const nonMemberAdd = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/p15` }),
        });
        run.assert(
          "gitlab-membership-all-entries",
          "URL 加入公开非成员项目被拒（PROJECT_NOT_MEMBER）",
          nonMemberAdd.status === 403 && nonMemberAdd.json?.error?.code === "PROJECT_NOT_MEMBER",
        );
        const memberAdd = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/alpha` }),
        });
        run.assert(
          "gitlab-membership-all-entries",
          "成员项目 URL 加入成功且带权限状态",
          memberAdd.status === 200 &&
            memberAdd.json.project?.membership === true &&
            memberAdd.json.project?.issueAccess === "readable",
        );
        gitlabAddedAlpha = true;
        // 重复加入不重复建
        const again = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/alpha` }),
        });
        run.assert("gitlab-membership-all-entries", "重复加入幂等", again.status === 200);
        const list = (await gitlab.api("/api/projects")).json.projects;
        run.assert(
          "gitlab-membership-all-entries",
          "项目列表无重复记录",
          list.filter((p) => p.path === "team/alpha").length === 1,
        );
        // 上游请求全部 membership=true
        const counts = await requestCounts(mockGitLab);
        const projectsEntries = counts.entries.filter((e) => e.kind === "projects-list");
        run.assert(
          "gitlab-membership-all-entries",
          "上游检索全部带 membership=true",
          projectsEntries.length >= 1 &&
            projectsEntries.every((e) => e.path.includes("membership=true")),
        );
        await run.screenshot(page, "gitlab-discovery.png");
        await context.close();
        await control(mockGitLab, "setMembership", {
          project: 121,
          user: "reviewer",
          member: true,
        });
        return {
          excluded: "team/p15",
          included: paths.length,
          upstreamChecks: projectsEntries.length,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "github-affiliation-pagination", async () => {
        await resetCounts(mockGitHub);
        const discovery = await github.api("/api/project-discovery?q=mixed");
        run.assert(
          "github-affiliation-pagination",
          "参与集合检索返回 mixed 仓库",
          discovery.status === 200 &&
            discovery.json.items?.some((i) => i.pathWithNamespace === "chen/mixed-prs"),
        );
        run.assert(
          "github-affiliation-pagination",
          "发现语义为参与仓库（非全网搜索）",
          discovery.json.scope === "participating-repositories",
        );
        const counts = await requestCounts(mockGitHub);
        const reposEntries = counts.entries.filter((e) => e.kind === "repos-list");
        run.assert(
          "github-affiliation-pagination",
          "参与集合分页完整（>1 页请求）",
          reposEntries.length >= 2,
          JSON.stringify(reposEntries.map((e) => e.path)),
        );
        run.assert(
          "github-affiliation-pagination",
          "affiliation 参数为 owner,collaborator,organization_member",
          reposEntries.every(
            (e) =>
              e.path.includes("affiliation=owner%2Ccollaborator%2Corganization_member") ||
              e.path.includes("affiliation=owner,collaborator,organization_member"),
          ),
        );
        // 同名检索：两个 owner 的 agent-tools 都在候选
        const sameName = await github.api("/api/project-discovery?q=agent-tools");
        run.assert(
          "github-affiliation-pagination",
          "同名仓库以完整路径区分（两个候选）",
          sameName.json.items?.length === 2 &&
            new Set(sameName.json.items.map((i) => i.pathWithNamespace)).size === 2,
        );
        return {
          pages: reposEntries.length,
          sameName: sameName.json.items.map((i) => i.pathWithNamespace),
        };
      }),
    );

    cases.push(
      await caseWrap(run, "same-name-qualified", async () => {
        const { page, context } = await openApp(browser, github, { path: "/" });
        await openProjectDialog(page);
        await typeQuery(page, "agent-tools");
        await waitCandidates(page, { min: 2 });
        const paths = await page.$$eval("#projectDiscoveryResults .project-option", (nodes) =>
          nodes.map((n) => n.dataset.path),
        );
        run.assert(
          "same-name-qualified",
          "两个同名仓库完整路径并列",
          paths.includes("studio/agent-tools") && paths.includes("research/agent-tools"),
        );
        // 选择 research/agent-tools（第 2 个）
        await page
          .locator('#projectDiscoveryResults .project-option[data-path="research/agent-tools"]')
          .click();
        await waitForProject(page, 902, { timeout: 30000 });
        const bodyProject = await page.evaluate(() => document.body.dataset.projectId);
        run.assert(
          "same-name-qualified",
          "选择的是 research/agent-tools（id=902）",
          bodyProject === "902",
        );
        await waitForRecords(page, { min: 2 });
        await run.screenshot(page, "github-same-name-selected.png");
        await context.close();
        return { selected: "research/agent-tools", projectId: bodyProject };
      }),
    );

    cases.push(
      await caseWrap(run, "immediate-enter-latest-query", async () => {
        const { page, context } = await openApp(browser, gitlab, { path: "/" });
        await openProjectDialog(page);
        await typeQuery(page, "beta");
        await waitCandidates(page, { min: 1 });
        // 换关键词后立即回车：使用当前关键词的候选，不用旧结果
        await typeQuery(page, "alpha");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(1200);
        const dialogStillOpen = await page.evaluate(
          () => document.querySelector("#repositoryDialog")?.open === true,
        );
        const listPaths = await page
          .$$eval("#projectDiscoveryResults .project-option", (nodes) =>
            nodes.map((n) => n.dataset.path),
          )
          .catch(() => []);
        run.assert(
          "immediate-enter-latest-query",
          "候选跟随最新关键词（alpha）",
          listPaths.includes("team/alpha") && !listPaths.some((p) => p.includes("beta")),
        );
        if (dialogStillOpen) {
          await waitCandidates(page, { min: 1 });
          await page.keyboard.press("Enter");
        }
        await waitForProject(page, 101, { timeout: 30000 });
        const selected = await page.evaluate(() => document.body.dataset.projectId);
        run.assert(
          "immediate-enter-latest-query",
          "回车进入最新查询的首个候选（team/alpha=101）",
          selected === "101",
        );
        await run.screenshot(page, "immediate-enter-selected.png");
        await context.close();
        return { selected };
      }),
    );

    cases.push(
      await caseWrap(run, "late-response-ignored", async () => {
        // 旧查询请求先锁定 1500ms 延迟，新查询无延迟先返回；旧响应迟到后不得覆盖新结果
        await control(mockGitLab, "delay", { match: { path: "/api/v4/projects" }, ms: 1500 });
        const { page, context } = await openApp(browser, gitlab, { path: "/" });
        await openProjectDialog(page);
        await typeQuery(page, "beta");
        await page.waitForTimeout(700); // beta 请求已被 mock 收到并锁定延迟
        await control(mockGitLab, "clearFailures"); // 之后的新请求不再延迟
        await typeQuery(page, "gamma");
        await waitCandidates(page, { min: 1 });
        await page.waitForTimeout(2000); // 让 beta 的迟到响应到达
        const paths = await page.$$eval("#projectDiscoveryResults .project-option", (nodes) =>
          nodes.map((n) => n.dataset.path),
        );
        run.assert(
          "late-response-ignored",
          "迟到旧响应未覆盖新查询结果",
          paths.length > 0 &&
            paths.every((p) => p.includes("gamma")) &&
            !paths.some((p) => p.includes("beta")),
        );
        await run.screenshot(page, "late-response-ignored.png");
        await context.close();
        return { final: paths };
      }),
    );

    cases.push(
      await caseWrap(run, "issue-access-independent", async () => {
        // 成员身份 ≠ Issue 读取：denyIssues 后 add 报 ISSUE_ACCESS_DENIED；恢复后 selection 通过
        await control(mockGitLab, "denyIssues", { project: 102 });
        const denied = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/beta` }),
        });
        run.assert(
          "issue-access-independent",
          "成员但 Issue 读取被拒 → ISSUE_ACCESS_DENIED（不当空项目）",
          denied.status === 403 && denied.json?.error?.code === "ISSUE_ACCESS_DENIED",
        );
        const emptyCheck = (await gitlab.api("/api/projects")).json.projects;
        run.assert(
          "issue-access-independent",
          "失败不产生空项目记录",
          !emptyCheck.some((p) => p.path === "team/beta"),
        );
        await control(mockGitLab, "denyIssues", { project: 102, mode: "off" });
        const ok = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/beta` }),
        });
        run.assert(
          "issue-access-independent",
          "权限恢复后可加入且独立核验通过",
          ok.status === 200 && ok.json.project?.issueAccess === "readable",
        );
        const selection = await gitlab.api("/api/project-selection", {
          method: "POST",
          body: JSON.stringify({ projectId: String(ok.json.project.id) }),
        });
        run.assert(
          "issue-access-independent",
          "selection 独立核验返回 readable",
          selection.json?.issueAccess === "readable" && selection.json?.membership === true,
        );
        // Issues 功能禁用是第三种状态（非权限失败、非成员失败）
        await control(mockGitLab, "denyIssues", { project: 106 });
        const disabledAdd = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/disabled` }),
        });
        run.assert(
          "issue-access-independent",
          "Issue 功能禁用 → ISSUES_DISABLED（区别于权限拒绝）",
          disabledAdd.status === 403 && disabledAdd.json?.error?.code === "ISSUES_DISABLED",
        );
        return {
          denied: "ISSUE_ACCESS_DENIED",
          recovered: "readable",
          disabled: "ISSUES_DISABLED",
        };
      }),
    );

    cases.push(
      await caseWrap(run, "nonmember-url-deeplink", async () => {
        // 旧常用记录路径：先以成员身份加入，再被移出成员范围 → 记录保留但读取被统一限制
        const add = await gitlab.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/p15` }),
        });
        run.assert(
          "nonmember-url-deeplink",
          "先以成员身份加入 team/p15",
          add.status === 200,
          JSON.stringify(add.json).slice(0, 260),
        );
        const syncOk = await gitlab.api("/api/projects/121/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        run.assert("nonmember-url-deeplink", "成员期同步成功", syncOk.status === 200);
        await control(mockGitLab, "setMembership", {
          project: 121,
          user: "reviewer",
          member: false,
        });
        // 失权后第一次同步被拒并把记录标记为非成员（保留不删除）
        const syncDenied = await gitlab.api("/api/projects/121/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        run.assert(
          "nonmember-url-deeplink",
          "同步被限制（PROJECT_NOT_MEMBER）",
          syncDenied.status === 403 && syncDenied.json?.error?.code === "PROJECT_NOT_MEMBER",
        );
        // 深链：/ ?project=121 → 记录保留、读取被统一限制（不当空项目）
        const { page, context } = await openApp(browser, gitlab, { path: "/?project=121" });
        await page.waitForTimeout(2500);
        const body = await page.evaluate(() => document.body.textContent ?? "");
        const recordsAfter = (await gitlab.api("/api/projects")).json.projects;
        run.assert(
          "nonmember-url-deeplink",
          "非成员旧记录未被删除（标记 membership=false）",
          recordsAfter.some((p) => String(p.id) === "121" && p.membership === false),
        );
        const issuesDenied = await gitlab.api("/api/projects/121/issues");
        run.assert(
          "nonmember-url-deeplink",
          "旧快照读取同样被限制（PROJECT_NOT_MEMBER）",
          issuesDenied.status === 403 && issuesDenied.json?.error?.code === "PROJECT_NOT_MEMBER",
        );
        const selection = await gitlab.api("/api/project-selection", {
          method: "POST",
          body: JSON.stringify({ projectId: "121" }),
        });
        run.assert(
          "nonmember-url-deeplink",
          "选择非成员旧记录被限制（PROJECT_NOT_MEMBER）",
          selection.status === 403 && selection.json?.error?.code === "PROJECT_NOT_MEMBER",
        );
        run.assert(
          "nonmember-url-deeplink",
          "UI 不把非成员项目当作空项目（有范围/权限提示）",
          /范围|权限|成员/.test(body),
        );
        await run.screenshot(page, "nonmember-deeplink.png");
        await context.close();
        // 还原成员状态（记录保留为非成员标记，符合“不删除”语义）
        await control(mockGitLab, "setMembership", {
          project: 121,
          user: "reviewer",
          member: true,
        });
        return { record: "kept+flagged", sync: "PROJECT_NOT_MEMBER" };
      }),
    );

    cases.push(
      await caseWrap(run, "empty-error-distinct", async () => {
        const { page, context } = await openApp(browser, gitlab, { path: "/" });
        await openProjectDialog(page);
        // ① 空结果（热缓存本地过滤同样呈现空态）
        await typeQuery(page, "zzz-no-match-word");
        await page.waitForSelector("#projectDiscoveryResults .discovery-empty", { timeout: 15000 });
        const emptyText = await page
          .locator("#projectDiscoveryResults .discovery-empty")
          .textContent();
        run.assert(
          "empty-error-distinct",
          "空结果显示「没有匹配项目」",
          /没有匹配项目/.test(emptyText),
        );
        await context.close();
        // ②③ 错误与恢复需要冷发现缓存：缓存命中时按契约（B2/B3）不再打上游，错误无从发生。
        //    用独立数据目录的第二个后端保证冷态。
        const coldGitlab = await startBackend({
          sourceBaseUrl: mockGitLab.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: join(rootDir, `${run.suite}-cold-discovery`),
          backendId: `${run.suite}-cold`,
          auditBatchSize: 50,
          fullEvery: 1000,
        });
        const cold = await openApp(browser, coldGitlab, { path: "/" });
        const coldPage = cold.page;
        try {
          await openProjectDialog(coldPage);
          await control(mockGitLab, "fail", {
            mode: "network",
            match: { path: "/api/v4/projects" },
            times: 3,
          });
          await typeQuery(coldPage, "alpha");
          await coldPage.waitForSelector("#projectDiscoveryResults .discovery-error", {
            timeout: 15000,
          });
          const errorText = await coldPage
            .locator("#projectDiscoveryResults .discovery-error")
            .textContent();
          run.assert(
            "empty-error-distinct",
            "网络失败显示错误（不与空结果混淆）",
            !/没有匹配项目/.test(errorText) && errorText.trim().length > 0,
          );
          await control(mockGitLab, "clearFailures");
          // ③ 恢复后重试可用
          await typeQuery(coldPage, "gamma");
          await waitCandidates(coldPage, { min: 1 });
          const recovered = await coldPage.$$eval(
            "#projectDiscoveryResults .project-option",
            (nodes) => nodes.map((n) => n.dataset.path),
          );
          run.assert(
            "empty-error-distinct",
            "恢复后检索可用",
            recovered.some((p) => p.includes("gamma")),
          );
          await run.screenshot(coldPage, "empty-vs-error.png");
          await cold.context.close();
          return { empty: "没有匹配项目", error: "discovery-error", recovered: recovered.length };
        } finally {
          await coldGitlab.stop();
        }
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
