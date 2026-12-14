import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import { startReviewWorkspace } from "./lib/review-workspace.mjs";

const evidence = "data/v5-product/hub";

async function openHub(t) {
  const workspace = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(workspace.close);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 760, height: 850 }, serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const issues = [];
  page.on("pageerror", error => issues.push(error.message));
  await page.route("**/*", route => {
    const { origin } = new URL(route.request().url());
    if (origin === workspace.hubBase) return route.continue();
    issues.push("Unexpected request to " + origin);
    return route.abort();
  });
  t.after(() => assert.deepEqual(issues, []));
  return { page, workspace, home: workspace.hubBase + "/", list: workspace.hubBase + "/api/hub/connections" };
}

async function checkView(page, state) {
  const mark = page.locator('svg[viewBox="0 0 36 36"][aria-hidden="true"]');
  assert.ok(await mark.isVisible(), state + " must display the Wayfinder compass");
  assert.equal(await mark.locator("circle").first().evaluate(e => getComputedStyle(e).fill), "rgb(15, 77, 68)");
  assert.match(await page.locator("body").evaluate(e => getComputedStyle(e).fontFamily), /Segoe UI Variable Text/);
  for (const width of [375, 480, 640, 760, 820, 999, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    const clipped = await page.evaluate(() => {
      const errors = document.documentElement.scrollWidth > innerWidth ? ["document"] : [];
      for (const item of document.querySelectorAll("button, input, h1, strong, code, label")) {
        const box = item.getBoundingClientRect();
        if (!box.width) continue;
        if (box.left < 0 || box.right > innerWidth + 1 ||
            (item.matches("button, input") && Math.min(box.width, box.height) < 24))
          errors.push(item.id || item.textContent);
      }
      return errors;
    });
    assert.deepEqual(clipped, [], state + " at " + width);
    if (process.env.V5_HUB_CAPTURE && [375, 760, 1440].includes(width)) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: evidence + "/" + state + "-" + width + ".png", fullPage: true });
    }
  }
}

test("Hub shows both connected accounts and supports adding the first instance from the keyboard", async t => {
  const { page, home, list } = await openHub(t);
  await page.goto(home);
  await page.locator("[data-card]").nth(1).waitFor();
  for (const platform of ["GitHub", "GitLab"]) assert.match(await page.innerText("#cards"), new RegExp(platform));
  await checkView(page, "connections");
  await page.route(list, async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, connections: [] } });
  });
  await page.goto(home + "?add=1");
  await page.getByRole("heading", { name: "从第一个连接开始" }).waitFor();
  const input = page.getByRole("textbox", { name: "实例地址" });
  assert.ok(await input.evaluate(e => e === document.activeElement));
  await checkView(page, "empty");
  await page.locator("#githubOrigin").press("Enter");
  assert.equal(await input.inputValue(), "https://github.com");
  const detect = page.locator("#detectBtn");
  assert.ok(await detect.evaluate(e => e === document.activeElement && parseFloat(getComputedStyle(e).outlineWidth) >= 2));
  await page.keyboard.press("Enter");
  await page.getByText(/检测失败/).waitFor();
  assert.equal(await page.locator("#detectResult").getAttribute("aria-live"), "polite");
});

test("Hub keeps the connection status readable through stopping, restart, failed authentication and recovery", async t => {
  const { page, workspace, home, list } = await openHub(t);
  const id = workspace.ghBackend.backendId;
  workspace.ghBackend.stop();
  let status = "stopping";
  await page.route(list + "/" + id + "/status", route => route.fulfill({
    json: { connectionId: id, status, error: { message: "请核对本机登录状态。" } },
  }));
  await page.route(list + "/start", route => route.fulfill({ json: { connectionId: id, status: "starting" } }));
  await page.goto(workspace.ghEntry);
  await page.getByRole("heading", { name: "后端正在停止" }).waitFor();
  assert.ok(await page.locator("#restartBtn").isHidden());
  await checkView(page, "stopping");
  assert.equal(await page.locator("#title").getAttribute("aria-live"), "polite");
  status = "stopped";
  await page.getByRole("button", { name: "重启此连接" }).waitFor();
  status = "starting";
  await page.locator("#restartBtn").click();
  await page.getByRole("heading", { name: /正在重启连接|连接就绪中/ }).waitFor();
  await checkView(page, "starting");
  status = "auth-failed";
  await page.getByRole("heading", { name: "身份验证未通过" }).waitFor();
  assert.ok(await page.getByRole("button", { name: "重试" }).isVisible());
  await checkView(page, "retry");
  await page.getByRole("button", { name: "返回连接首页" }).click();
  await page.waitForURL(home);
  await page.locator("#originInput").waitFor();
});

test("Hub announces a failed initial connection list and recovers on reload", async t => {
  const { page, home, list } = await openHub(t);
  await page.route(list, route => route.abort("failed"), { times: 1 });
  await page.goto(home);
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
  await checkView(page, "offline");
  await page.reload();
  await page.getByRole("heading", { name: "选择连接" }).waitFor();
  assert.ok(await page.locator("#offlineBanner").isHidden());
});
