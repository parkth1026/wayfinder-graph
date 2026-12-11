// 浏览器 harness：Playwright Chromium（真实浏览器输入链路），剪贴板权限，受控时钟。
import { chromium } from "playwright";

export async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    for (const channel of ["chrome", "msedge"]) {
      try {
        return await chromium.launch({ headless: true, channel });
      } catch {}
    }
    throw new Error("No Playwright Chromium, Chrome, or Edge binary available");
  }
}

export async function newWindow(
  browser,
  url,
  { viewport = { width: 930, height: 1066 }, clock = false, visibilityShim = false } = {},
) {
  const context = await browser.newContext({
    viewport,
    permissions: ["clipboard-read", "clipboard-write"],
    deviceScaleFactor: 1,
  });
  if (visibilityShim) {
    // 受控可见性：自动化环境的 Chromium 不产生真实 tab 可见性变化，
    // 以受控 getter + 真实 visibilitychange 事件驱动产品的标准调度路径（与受控时钟同类）。
    await context.addInitScript(() => {
      let visibilityState = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibilityState,
      });
      window.__setVisibility = (next) => {
        visibilityState = next;
        document.dispatchEvent(new Event("visibilitychange"));
      };
    });
  }
  const page = await context.newPage();
  if (clock) await page.clock.install();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-app-ready='1']", { timeout: 20000 });
  return { context, page };
}

export async function waitForProject(page, projectId, { timeout = 20000 } = {}) {
  await page.waitForFunction((id) => document.body.dataset.projectId === String(id), projectId, {
    timeout,
  });
}

export async function waitForRecords(page, { min = 1, timeout = 20000 } = {}) {
  await page.waitForFunction((count) => document.querySelectorAll(".record").length >= count, min, {
    timeout,
  });
}

export async function waitForGraphNodes(page, { min = 1, timeout = 30000 } = {}) {
  await page.waitForFunction(
    (count) => document.querySelectorAll(".star-node, .graph-node").length >= count,
    min,
    { timeout },
  );
}

export async function waitHidden(page, selector, { timeout = 10000 } = {}) {
  await page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel);
      return !el || el.classList.contains("hidden") || getComputedStyle(el).display === "none";
    },
    selector,
    { timeout },
  );
}
