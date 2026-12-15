import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";

test("首页示例使用两个本机模拟仓库，推演后仍按原单交接", async t => {
  const demo = spawn(process.execPath, ["scripts/demo.mjs"], {
    env: { ...process.env, WAYFINDER_REMOTE_WRITES: "1", WAYFINDER_CLI_READS: "1" },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const exited = once(demo, "exit");
  let entry, browser;
  t.after(async () => {
    const timeout = setTimeout(() => demo.kill(), 5000);
    try {
      await browser?.close();
      if (entry) await fetch(entry + "api/backend/shutdown", { method: "POST" });
      else if (demo.exitCode == null) demo.kill();
      const [code] = await exited;
      assert.equal(code, 0);
    } finally {
      clearTimeout(timeout);
    }
  });

  const lines = createInterface({ input: demo.stdout });
  const [line] = await once(lines, "line", { signal: AbortSignal.timeout(20000) });
  entry = line.match(/http:\/\/127\.0\.0\.1:\d+\/c\/demo-github\//)?.[0];
  assert.ok(entry, line);
  const origin = new URL(entry).origin;
  for (const platform of ["github", "gitlab"]) {
    const response = await fetch(`${origin}/c/demo-${platform}/api/backend`);
    const info = await response.json();
    assert.equal(info.platform, platform);
    assert.equal(new URL(info.source.apiBase).hostname, "127.0.0.1");
    assert.equal(info.identityUsername, "demo");
    assert.equal(info.capabilities.write, false);
  }
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) errors.push(request.url());
  });
  const button = name => page.getByRole("button", { name });
  await page.goto(entry);
  await button("管理仓库范围").click();
  await button(/加入 gitlab/i).click();
  await button("未关闭 10 / 10").waitFor();
  await button("受阻 6").waitFor();
  const comparison = page.getByRole("table", { name: "完成后的影响对比" });
  const api = comparison.getByRole("row").filter({ hasText: "storefront #2" });
  const billing = comparison.getByRole("row").filter({ hasText: "billing #12" });
  for (const [row, ready] of [[api, "2"], [billing, "1"]]) {
    const cells = row.getByRole("cell");
    assert.equal(await cells.nth(1).innerText(), ready);
    assert.equal(await cells.nth(2).innerText(), "3");
  }
  await api.getByRole("button", { name: "明细" }).click();
  assert.match(await page.getByRole("dialog").innerText(), /仍受阻于 #4/);
  await button("在星图中推演").click();
  await page.getByText("推演后 · #3、#4 可开始").waitFor();
  await button(/加入推演 .*storefront #4/).click();
  await page.getByText("推演后 · #3、#5 可开始").waitFor();
  await button("撤销上一步推演操作").click();
  await page.getByText("推演后 · #3、#4 可开始").waitFor();
  await button(/查看原文 demo\/storefront #4/).click();
  await button("交接预览").click();
  await button("复制交接 storefront #4").click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes("#4 blocks #5"));
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /https:\/\/github\.example\.com\/demo\/storefront\/issues\/4/);
  assert.match(copied, /blocked by #2 Define the search API \(open\)/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "事项", exact: true }).click();
  await page.getByRole("searchbox").fill("#2");
  const original = page.locator(".record").filter({ hasText: "Define the search API" });
  assert.match(await original.innerText(), /未关闭/);
  assert.deepEqual(errors, []);
});
