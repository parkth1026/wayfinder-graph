import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./lib/browser.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "./lib/review-workspace.mjs";

test("同号交接保持锁定，双向切换需要指定仓库，失去授权后不得代抄", { skip: !hasPrivateGitLab }, async (t) => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(() => ws.close());
  const browser = await chromium.launch({ channel: "chrome", ...chromiumLaunchOptions });
  t.after(() => browser.close());
  const dir = resolve("data/v5-product/reader", "lock-" + Date.now());
  mkdirSync(dir, { recursive: true });
  console.log(dir);
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, serviceWorkers: "block" });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    }),
  );
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === ws.hubBase && route.request().method() === "GET"
      ? route.continue()
      : route.abort(),
  );
  page.setDefaultTimeout(4500);
  const snap = async (name) => page.screenshot({ path: resolve(dir, name + ".png") });
  const button = (name, root = page) => root.getByRole("button", { name }).first();
  const reader = page.locator("#reader[open]");
  const copy = reader.locator("#readerCopy");
  const lock = reader.locator("#readerLock");
  const open = async (repo) => {
    await button(new RegExp("^#142 .*" + repo)).click();
    await reader.locator(".p-reader-copy").first().waitFor();
    assert.equal(await reader.locator("#readerProject").textContent(), repo);
  };
  const check = async (repo) => {
    await page.evaluate(() => (window.copied = null));
    await copy.click();
    await page.waitForFunction(() => window.copied);
    const payload = await page.evaluate(() => window.copied);
    assert.ok(payload.includes("项目：" + repo + "\n目标：#142 "));
    assert.ok(
      !(await page.evaluate(() => sessionStorage.getItem("wayfinder:reader:handoff") ?? "")).includes(
        "## 正文",
      ),
    );
  };
  const gh = "parkth1026/parking-agents",
    gl = "neon/TWE/aes-agent";
  try {
    await page.goto(ws.ghEntry);
    await button("管理仓库范围").click();
    await button(/加入 gitlab/i).click();
    await button("aes-agent").waitFor();
    if (await page.getByRole("dialog").count()) await page.keyboard.press("Escape");
    await page.getByRole("searchbox").first().fill("#142");
    await button(/^#142 .*aes-agent/).waitFor();
    await open("parking-agents");
    await check(gh);
    await button("关闭阅读", reader).click();
    await open("aes-agent");
    assert.match(await lock.innerText(), /parking-agents #142/);
    await snap("gh-lock");
    await check(gh);
    await button(/切换至 .*aes-agent #142/, lock).click();
    await check(gl);
    await button("关闭阅读", reader).click();
    await open("parking-agents");
    assert.match(await lock.innerText(), /aes-agent #142/);
    await snap("gl-lock");
    await check(gl);
    await page.goto(ws.ghEntry + "?project=1001&issue=142");
    await reader.locator(".p-reader-copy").first().waitFor();
    await lock.waitFor();
    if (await copy.isEnabled()) await check(gl);
    else assert.match(await lock.innerText(), /复制已暂停/);
    await button(/切换至 .*parking-agents #142/, lock).click();
    await check(gh);
    await page.goto(ws.glEntry + "?project=2390&issue=142");
    await reader.locator(".p-reader-copy").first().waitFor();
    assert.ok(await copy.isDisabled());
    assert.match(await lock.innerText(), /复制已暂停/);
    await snap("blocked");
  } catch (e) {
    await snap("failed");
    console.log(
      (await page.locator("body").ariaSnapshot())
        .split("\n")
        .filter((s) => /142|锁定|复制|加入|切换/.test(s))
        .slice(0, 14),
    );
    throw e;
  }
});
