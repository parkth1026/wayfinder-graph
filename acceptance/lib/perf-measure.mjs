// 交互时延测量原语：热切换 / 筛选 / 图可交互三项的真实浏览器计时，与输入活性检查。
// performance 与 ux-performance 两个 suite 共用同一套测量，断言各自下沉（预算不同源时也不同判）。

/** 冻结路径 p95：20 样本取 sorted[18]（verification-spec 三重互锁的形态，不可改）。 */
export function p95Frozen(values) {
  return [...values].sort((a, b) => a - b)[18];
}

/** 新路径 p95：样本量 ≥100，取 ceil(0.95n)-1 位（标准最近秩）。 */
export function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 热项目切换计时：点击仓库菜单 → 选项 → 等待项目 id、记录数、汇总行与无残留同时就绪。 */
export function switchMeasure(
  page,
  { targetId, excludeText, megaLabel = "Mega", baseLabel = "Alpha" },
) {
  return page.evaluate(
    ({ targetId, excludeText, megaLabel, baseLabel }) =>
      new Promise((resolve, reject) => {
        const t0 = performance.now();
        document.querySelector("#repository").click();
        const option = [...document.querySelectorAll(".repo-choice")].find((b) =>
          b.textContent.includes(targetId === 104 ? megaLabel : baseLabel),
        );
        if (!option) {
          reject(new Error("project option missing"));
          return;
        }
        option.click();
        let ticks = 0;
        const check = () => {
          ticks += 1;
          const projectId = document.body.dataset.projectId;
          const records = document.querySelectorAll(".record").length;
          const summary = document.querySelector("#resultSummary").textContent;
          const leaked = [...document.querySelectorAll(".record .title")].some((t) =>
            t.textContent.includes(excludeText),
          );
          const ok =
            projectId === String(targetId) &&
            records > 0 &&
            summary.includes(` / ${targetId === 104 ? 10000 : 18} 条`);
          if (ok && !leaked) resolve(performance.now() - t0);
          else setTimeout(check, 5);
          window.__hsDebug = { ticks, projectId, records, summary, leaked, ok };
        };
        setTimeout(check, 5);
        setTimeout(
          () => reject(new Error("switch timeout: " + JSON.stringify(window.__hsDebug))),
          30000,
        );
      }),
    { targetId, excludeText, megaLabel, baseLabel },
  );
}

/** 列表筛选计时：打开筛选对话框 → 设状态与负责人 → 应用 → 等待汇总行命中数与首屏记录。 */
export function filterMeasure(page, { stateValue, expectedCount }) {
  return page.evaluate(
    ({ stateValue, expectedCount }) =>
      new Promise((resolve, reject) => {
        document.querySelector("#filtersButton").click();
        const select = document.querySelector("#fState");
        select.value = stateValue;
        select.dispatchEvent(new Event("change"));
        const owner = document.querySelector("#fOwner");
        owner.value = "none";
        owner.dispatchEvent(new Event("change"));
        const previous = document.querySelector("#resultSummary").textContent;
        const t0 = performance.now();
        document.querySelector("#applyFilters").click();
        const check = () => {
          const summary = document.querySelector("#resultSummary").textContent;
          const records = document.querySelectorAll(".record").length;
          const dialogOpen = document.querySelector("#filtersDialog").open;
          if (
            !dialogOpen &&
            summary !== previous &&
            summary.includes("命中 " + expectedCount + " / 10000") &&
            records >= 100
          ) {
            resolve(performance.now() - t0);
          } else setTimeout(check, 5);
        };
        setTimeout(check, 5);
        setTimeout(() => reject(new Error("filter measurement timeout")), 30000);
      }),
    { stateValue, expectedCount },
  );
}

/** 500 节点图可交互计时：列表 → 图切换，等待全部节点定位与画布缩放标签出现。 */
export function graphMeasure(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        document.querySelector('[data-view="list"]').click();
        const checkList = () => {
          if (document.querySelectorAll(".record").length > 0) {
            const t0 = performance.now();
            document.querySelector('[data-view="graph"]').click();
            const checkGraph = () => {
              const nodes = document.querySelectorAll(".graph-node").length;
              const positioned = [...document.querySelectorAll(".graph-node")].every(
                (n) => n.style.left,
              );
              const zoomLabel = document.querySelector("#graphZoom");
              if (
                nodes >= 500 &&
                positioned &&
                zoomLabel &&
                zoomLabel.textContent.includes("画布")
              ) {
                resolve(performance.now() - t0);
              } else setTimeout(checkGraph, 5);
            };
            setTimeout(checkGraph, 5);
          } else setTimeout(checkList, 5);
        };
        setTimeout(checkList, 5);
        setTimeout(() => reject(new Error("graph measurement timeout")), 60000);
      }),
  );
}

/** 真实输入活性检查（不计入时延样本）：滚轮改画布 + 键盘复位。 */
export async function inputCheck(page) {
  const label = page.locator("#graphZoom");
  const scroll = page.locator(".graph-scroll");
  const box = await scroll.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // 高频采样可能停在缩放地板/天花板：两个方向都试，任一改变画布即接受输入；轮询 2s 容忍重渲染延迟
  const tryWheel = async (delta) => {
    const before = await label.textContent();
    await page.mouse.wheel(0, delta);
    for (let i = 0; i < 40; i += 1) {
      await page.waitForTimeout(50);
      if ((await label.textContent()) !== before) return true;
    }
    return false;
  };
  const accepted = (await tryWheel(-120)) || (await tryWheel(120));
  if (!accepted) throw new Error("canvas wheel not accepted after interactive");
  await page.keyboard.press("0");
  await page.waitForTimeout(150);
}

/** 契约锁定的三条交互预算（2026-09-11 产品化契约：实测 p95 45/17/62ms 的 2-3 倍余量）。 */
export const BUDGETS = { "hot-switch": 120, "filter-result": 50, "graph-interactive": 180 };
