// AC-001 认证与项目访问：固定后端身份、同号不串、免 clone、缺适配器/失效/不可见/禁用/身份变化的真实处置。
import { caseWrap, setupSuite, addAndSync, control, openApp } from "../lib/harness.mjs";
import { waitForProject } from "../lib/browser.mjs";
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import assert from "node:assert/strict";
import { accessContextDirName } from "../../server/lib/registry.ts";

export async function run({ run, fixtures }) {
  const expect = fixtures.expectations;
  const { mock, backend, browser, cleanup } = await setupSuite(run);
  const cases = [];

  try {
    await addAndSync(backend, mock, "team/alpha");
    cases.push(
      await caseWrap(run, "explicit-backend-identity", async () => {
        const info = (await backend.api("/api/backend")).json;
        if (info.source.platform !== "gitlab") throw new Error("platform mismatch");
        if (info.identity.username !== "reviewer" || String(info.identity.id) !== "1")
          throw new Error("identity mismatch");
        if (info.capabilities.write !== false) throw new Error("write capability must be false");
        if (info.listen.host !== "127.0.0.1") throw new Error("must listen on 127.0.0.1");
        const issues = await backend.api("/api/projects/101/issues?limit=5");
        if (issues.json.backendId !== info.backendId) throw new Error("backendId not echoed");
        if (issues.json.projectId !== "101" || issues.json.identityId !== "1")
          throw new Error("project/identity echo missing");
        const { page, context } = await openApp(browser, backend, {
          path: "/?project=101&view=list",
        });
        await waitForProject(page, 101);
        const identityText = await page.locator("#identity").textContent();
        if (!identityText.includes("reviewer"))
          throw new Error(`identity not shown: ${identityText}`);
        await run.screenshot(page, "identity-sourcebar.png");
        await context.close();
        return { identity: info.identity.username, backendId: info.backendId, identityText };
      }),
    );

    cases.push(
      await caseWrap(run, "two-projects-same-iid", async () => {
        await addAndSync(backend, mock, "team/alpha");
        await addAndSync(backend, mock, "team/beta");
        const a = await openApp(browser, backend, { path: "/?project=101&view=list&issue=10" });
        await waitForProject(a.page, 101);
        await a.page.waitForSelector("#reader[open]");
        const titleA = await a.page.locator("#readerTitle").textContent();
        const metaA = await a.page.locator("#readerMeta").textContent();
        const b = await openApp(browser, backend, { path: "/?project=102&view=list&issue=10" });
        await waitForProject(b.page, 102);
        await b.page.waitForSelector("#reader[open]");
        const titleB = await b.page.locator("#readerTitle").textContent();
        const metaB = await b.page.locator("#readerMeta").textContent();
        if (!titleA.includes("ZCode 接入与验证")) throw new Error(`alpha #10 wrong: ${titleA}`);
        if (!titleB.includes(expect.beta.iid10Title.slice(0, 12)))
          throw new Error(`beta #10 wrong: ${titleB}`);
        if (metaA.includes("Beta") || metaB.includes("Alpha"))
          throw new Error("cross-project leak in reader meta");
        // prompt 载荷包含项目身份
        await a.page.locator('[data-reader-tab="prompt"]').click();
        const promptA = await a.page.locator(".prompt-text").inputValue();
        await b.page.locator('[data-reader-tab="prompt"]').click();
        const promptB = await b.page.locator(".prompt-text").inputValue();
        if (!promptA.includes("team/alpha") || promptA.includes("team/beta"))
          throw new Error("prompt identity leak A");
        if (!promptB.includes("team/beta") || promptB.includes("team/alpha"))
          throw new Error("prompt identity leak B");
        const { accessContext } = (await backend.api("/api/backend")).json;
        const projects = join(backend.dataDir, "partitions", accessContextDirName(accessContext), "projects");
        const snapshots = ["101", "102"].map((id) => {
          const manifest = JSON.parse(readFileSync(join(projects, id, "manifest.json"), "utf8"));
          assert.deepEqual(manifest.accessContext, accessContext);
          assert.equal(manifest.projectId, id);
          const file = manifest.resources.snapshot.payloadFile;
          const snapshot = JSON.parse(readFileSync(join(projects, id, file), "utf8"));
          const title = fixtures.datasets.issues[id].find((issue) => issue.iid === 10).title;
          assert.equal(snapshot.issues[10].title, title);
          return { id, file };
        });
        await run.screenshot(a.page, "same-iid-alpha.png");
        await run.screenshot(b.page, "same-iid-beta.png");
        await a.context.close();
        await b.context.close();
        return { snapshots, titleA, titleB };
      }),
    );

    cases.push(
      await caseWrap(run, "no-clone-required", async () => {
        // 产品源码不含 git 调用；添加项目走 URL 检测即可读。
        const gitUsage = [];
        for (const dir of ["server", "web"]) {
          for (const name of readdirSync(join(PRODUCT_ROOT, dir))) {
            if (!name.endsWith(".mjs") && !name.endsWith(".js")) continue;
            const text = readFileSync(join(PRODUCT_ROOT, dir, name), "utf8");
            if (/spawn\(["']git["']|git\s+clone|simple-git|isomorphic-git/.test(text))
              gitUsage.push(`${dir}/${name}`);
          }
        }
        if (gitUsage.length) throw new Error(`git usage found: ${gitUsage}`);
        const add = await addAndSync(backend, mock, "team/gamma");
        if (!add.sync.json.summary.total) throw new Error("no issues readable without clone");
        return { gitUsage, gammaIssues: add.sync.json.summary.total };
      }),
    );

    cases.push(
      await caseWrap(run, "missing-adapter", async () => {
        const nodeDir = dirname(process.execPath);
        const stripped = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "",
          adapter: "glab",
          dataDir: join(run.rootDir, "access-env", "backend-glab-missing"),
          env: { ...process.env, PATH: nodeDir },
        });
        try {
          const info = (await stripped.api("/api/backend")).json;
          if (info.auth.status !== "error" || info.auth.error.code !== "AUTH_ADAPTER_MISSING") {
            throw new Error(`adapter missing not classified: ${JSON.stringify(info.auth)}`);
          }
          if (!info.auth.error.action.label.includes("glab"))
            throw new Error("no install disposition");
          const business = await stripped.api("/api/projects");
          if (business.status === 200 || business.json.error?.code !== "AUTH_ADAPTER_MISSING") {
            throw new Error(`business request should fail: ${JSON.stringify(business.json)}`);
          }
          const { page, context } = await openApp(browser, stripped, { path: "/" });
          const text = await page.locator("#mainContent").textContent();
          if (!text.includes("适配器") && !text.includes("glab"))
            throw new Error(`UI disposition missing: ${text.slice(0, 200)}`);
          await run.screenshot(page, "missing-adapter.png");
          await context.close();
          return { code: info.auth.error.code, action: info.auth.error.action.label };
        } finally {
          await stripped.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "auth-expired", async () => {
        await control(mock, "expireToken", { token: "token-reviewer-fixed" });
        const sync = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        if (sync.status !== 401 || sync.json.error?.code !== "AUTH_EXPIRED")
          throw new Error(`expiry not surfaced: ${JSON.stringify(sync.json)}`);
        if (
          !sync.json.error.action.label.includes("重新登录") &&
          !sync.json.error.action.label.includes("登录")
        )
          throw new Error("no external re-login disposition");
        const info = (await backend.api("/api/backend")).json;
        if (info.auth.status !== "error") throw new Error("backend auth status not error");
        // 恢复后可重新检测
        await control(mock, "reset");
        const check = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
        if (check.json.auth.status !== "ready") throw new Error("recheck did not recover");
        const sync2 = await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "manual" }),
        });
        if (sync2.status !== 200) throw new Error("sync did not recover after recheck");
        return { code: sync.json.error.code, recovered: check.json.auth.status };
      }),
    );

    cases.push(
      await caseWrap(run, "project-unavailable", async () => {
        const add = await backend.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/nothing-here` }),
        });
        if (add.status !== 404 || add.json.error?.code !== "PROJECT_UNAVAILABLE")
          throw new Error(`not classified: ${JSON.stringify(add.json)}`);
        if (
          !add.json.error.message.includes("不存在") ||
          !add.json.error.message.includes("无权")
        ) {
          throw new Error("404 must keep both possibilities in copy");
        }
        // developer 身份看不到 hidden 项目：同样 PROJECT_UNAVAILABLE，不猜空结果
        const devBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-developer-fixed",
          dataDir: join(run.rootDir, "access-env", "backend-dev"),
          auditBatchSize: 50,
          fullEvery: 1000,
        });
        try {
          const hidden = await devBackend.api("/api/projects", {
            method: "POST",
            body: JSON.stringify({ address: `${mock.baseUrl}/team/hidden` }),
          });
          if (hidden.status !== 404 || hidden.json.error?.code !== "PROJECT_UNAVAILABLE")
            throw new Error(`hidden not classified: ${JSON.stringify(hidden.json)}`);
          return { message: add.json.error.message };
        } finally {
          await devBackend.stop();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "issues-disabled", async () => {
        const add = await backend.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/disabled` }),
        });
        if (add.status !== 403 || add.json.error?.code !== "ISSUES_DISABLED")
          throw new Error(`not classified: ${JSON.stringify(add.json)}`);
        if (add.json.error.message.includes("0") && add.json.error.message.includes("个 Issue"))
          throw new Error("must not read as zero issues");
        const { page, context } = await openApp(browser, backend, { path: "/" });
        await page.locator("#repository").click();
        await page.locator("#repositoryAddress").fill(`${mock.baseUrl}/team/disabled`);
        await page.locator("#checkRepository").click();
        await page.waitForFunction(() =>
          document.querySelector("#repositoryFeedback").textContent.includes("禁用"),
        );
        const feedback = await page.locator("#repositoryFeedback").textContent();
        await run.screenshot(page, "issues-disabled-feedback.png");
        await context.close();
        return { feedback };
      }),
    );

    cases.push(
      await caseWrap(run, "identity-change-no-fallback", async () => {
        // 后端已绑定 reviewer(id=1)；token 突然映射到 developer(id=2)
        await control(mock, "switchTokenUser", { token: "token-reviewer-fixed", userId: 2 });
        try {
          const check = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
          if (!check.json.error || check.json.error.code !== "IDENTITY_CHANGED")
            throw new Error(`identity change not detected: ${JSON.stringify(check.json)}`);
          const issues = await backend.api("/api/projects/101/issues?limit=5");
          if (issues.status === 200)
            throw new Error("data served under new identity (silent fallback)");
          if (issues.json.error?.code !== "IDENTITY_CHANGED")
            throw new Error(`business error wrong: ${JSON.stringify(issues.json)}`);
          if (
            !issues.json.error.message.includes("reviewer") ||
            !issues.json.error.message.includes("developer")
          )
            throw new Error("message must name both identities");
          const { page, context } = await openApp(browser, backend, {
            path: "/?project=101&view=list",
          });
          await page.waitForFunction(
            () =>
              document.body.textContent.includes("身份") ||
              document.body.textContent.includes("IDENTITY"),
          );
          await run.screenshot(page, "identity-changed.png");
          await context.close();
          return { code: check.json.error.code };
        } finally {
          await control(mock, "reset");
          await backend.api("/api/auth/check", { method: "POST", body: "{}" });
        }
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
