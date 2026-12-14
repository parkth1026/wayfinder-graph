import assert from "node:assert/strict";

export const budgets = {
  open101: { twoFrames: 2000 },
  find141: { hint: 100, hintFrames: 100, twoFrames: 500 },
  locate141: { hint: 100, hintFrames: 100, twoFrames: 500 },
  read141: { hint: 100, hintFrames: 100, twoFrames: 500 },
  esc141: { hint: 100, hintFrames: 100, twoFrames: 500 },
  open10k: { twoFrames: 2000 },
  find10k: { hint: 100, hintFrames: 100, twoFrames: 1000 },
  zoom10k: { hint: 100, hintFrames: 100 },
  fit10k: { hint: 100, hintFrames: 100 },
  clear10k: { hint: 100, hintFrames: 100, twoFrames: 1000 },
};

export function summarize(name, samples) {
  assert(Object.hasOwn(budgets, name));
  const sorted = [...samples].sort((a, b) => a.round - b.round);
  assert.deepEqual(sorted.map(s => s.round), Array.from({ length: 20 }, (_, i) => i + 1), name);
  for (const { round, hint, hintFrames, dom, twoFrames } of samples)
    assert(hint <= dom && dom <= twoFrames && hint <= hintFrames && hintFrames <= twoFrames,
      name + ": invalid timeline in round " + round);
  const summary = { n: samples.length, budgets: budgets[name], pass: true };
  for (const key of ["hint", "hintFrames", "dom", "twoFrames", "bytes", "longest"]) {
    const values = samples.map(s => s[key]).sort((a, b) => a - b);
    assert(values.every(v => Number.isFinite(v) && v >= 0), name + "." + key);
    summary[key] = { median: values[9], p95: values[18], max: values[19] };
    if (key in budgets[name] && values[18] > budgets[name][key]) summary.pass = false;
  }
  return summary;
}

// Executed inside Chrome, before application scripts on each navigation.
export function installClock(open) {
  const tasks = [];
  new PerformanceObserver(list => tasks.push(...list.getEntries())).observe({ type: "longtask" });
  performance.setResourceTimingBufferSize(3000);
  const one = selector => document.querySelector(selector);
  const visible = node => {
    if (!node?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const { x, y, width, height } = node.getBoundingClientRect();
    return width > 0 && height > 0 && node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  };
  const enabled = selector => {
    const node = one(selector);
    return visible(node) && !node.closest("[inert], :disabled, [aria-disabled=true]");
  };
  const edge = (from, to) => one('.star-edge-blocks[data-from="' + from + '"][data-to="' + to + '"]');
  const path = id => one('.star-map-shell[data-mode="path"]') &&
    one(".star-guide")?.textContent.includes("路径起点 #" + id + " ") &&
    enabled('.star-node[data-iid="' + id + '"]');
  const goals = () => enabled('.star-map-shell[data-mode="goals"] .star-card[data-goal="1"]');
  const size = () => one('.star-node[data-iid="100"]')?.getBoundingClientRect().width;
  let fitted;
  const ready = {
    open101: () => enabled('body[data-app-ready] [data-row-open="171"]') &&
      /47\s*\/\s*101/.test(one("#resultSummary").innerText) && enabled("#query"),
    find141: () => enabled('.record[data-hit="true"] [data-row-open="141"]') &&
      enabled('[data-locate="141"]') && /^1\s*\/\s*101 项 · 另有 1 个祖先$/.test(one("#resultSummary").innerText),
    locate141: () => path(141) && edge(142, 126) && edge(126, 141) && one('.context-node[data-iid="142"]'),
    read141: () => enabled('#reader[open] .wf-reader-graph [data-issue="126"][aria-label^="前置 #126 "]') &&
      one("#readerTitle .reader-title-iid")?.innerText === "#141" && one("#reader .p-reader-copy"),
    esc141: () => !one("#reader[open]") && ready.locate141(),
    open10k: () => one("body[data-app-ready]") && goals(),
    find10k: () => path(100) && edge(99, 100) && edge(494, 100) &&
      one('.context-node[data-iid="494"]') && one('.context-node[data-iid="99"]'),
    zoom10k: () => size() > fitted * 1.1,
    fit10k: () => Math.abs(size() - fitted) < 1 && ready.find10k(),
    clear10k: () => goals() && one("#query").value === "",
  };

  window.arm = (name, event) => {
    if (name === "zoom10k") fitted = size();
    if (event && ready[name]()) throw Error("Already ready before " + name);
    window.sample = new Promise(resolve => {
      let start, hint, hintFrames, dom, feedback, stale = false;
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => finish({ error: "Timeout", hint, hintFrames, dom, stale }), 8000);
      function finish(result) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(result);
      }
      function busyMessage() {
        // The dependency view now precedes the panorama. Keep counting until the path is ready.
        if (name === "locate141" && enabled(".wfgraph [data-map]") &&
          enabled('.wfgraph [aria-label^="查看原文 parkth1026/parking-agents #141 "]')) return "依赖星图 #141";
        if (name === "open10k" && enabled(".wfgraph [data-map]")) return "依赖星图";
        const status = name === "read141" ? one("#readerTitle") : one("#resultSummary");
        return /^(正在查询|正在读取)…/.test(status?.innerText) && visible(status) ? status.innerText : null;
      }
      function check() {
        const complete = ready[name]();
        const busy = busyMessage();
        const now = performance.now() - start;
        if (hint == null && (busy || complete)) {
          hint = now;
          feedback = busy || "result";
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (!busyMessage() && !ready[name]()) return finish({ error: "Transient feedback", hint });
            hintFrames = performance.now() - start;
          }));
        }
        if (complete && dom == null) {
          dom = now;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (!ready[name]()) return finish({ error: "Unstable result", dom, hint, hintFrames });
            const twoFrames = performance.now() - start;
            const reqs = performance.getEntriesByType("resource")
              .filter(r => r.startTime >= start && r.name.includes("/api/v2/"))
              .map(r => ({ path: new URL(r.name).pathname, ms: r.duration, bytes: r.decodedBodySize }));
            const longest = Math.max(0, ...tasks.filter(t => t.startTime >= start).map(t => t.duration));
            const result = {
              summary: one("#resultSummary").innerText,
              issue: one("#reader[open] .reader-title-iid")?.innerText,
              hits: [...document.querySelectorAll('.record[data-hit="true"]')].map(el => el.dataset.iid),
              edges: [...document.querySelectorAll(".star-edge-blocks")].map(el => [el.dataset.from, el.dataset.to]),
              zoom: one("#starZoomLabel")?.innerText,
            };
            finish({ hint, feedback, hintFrames, dom, twoFrames, result, reqs, stale, longest,
              bytes: reqs.reduce((sum, r) => sum + r.bytes, 0) });
          }));
        }
      }
      function begin() {
        start = event ? performance.now() : 0;
        observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
        if (event === "input") {
          requestAnimationFrame(() => {
            stale = !ready[name]() && !!document.querySelector(
              ':is([data-row-open],[data-locate],.board-focus,.star-card):enabled:not([inert] *)'
            );
          });
        }
        queueMicrotask(check);
      }
      if (event) window.addEventListener(event, begin, { capture: true, once: true });
      else begin();
    });
  };
  window.arm(open);
}
