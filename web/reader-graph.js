import { safe } from "./dom.js";
const icon = (path) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const topology = icon('<circle cx="5" cy="12" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="19" cy="19" r="3"/><path d="m8 11 8-5m-8 7 8 5"/>');
const disclosure = icon('<path d="m6 9 6 6 6-6"/>');
const origin = icon('<path d="M6 5v9a4 4 0 0 0 4 4h9m-5-5 5 5-5 5"/>');
function item(n, role, subtitle = "") {
    if ("projectLocator" in n) {
        const address = safe(n.projectLocator + "#" + n.displayNumber);
        return `<div class="rg-item rg-external"><span class="rg-title" title="${address}">${address}</span><span class="rg-state">未收录</span></div>`;
    }
    const status = n.status === "closed"
        ? "已关闭"
        : n.unknownBlockerCount
            ? "前置未知"
            : n.openBlockerIids.length
                ? "受阻"
                : n.uncertain
                    ? "待核实"
                    : n.human
                        ? "待决策"
                        : n.ready
                            ? "可开始"
                            : "未关闭";
    const hint = safe(`${role} #${n.iid} ${n.title} · ${status}`);
    const label = n.title.replace(/^(?:[a-z][a-z-]+|执行验收|执行拆解|决策|原型)[:：]\s*/i, "");
    return `<button type="button" data-issue="${safe(n.iid)}" aria-label="${hint}" title="${hint}" class="rg-item">
    ${subtitle ? '<span class="rg-role">' + (subtitle.startsWith("父项") ? origin : "") + safe(subtitle) + "</span>" : ""}
    <b>#${safe(n.iid)}</b><span class="rg-title">${safe(label || n.title)}</span><span class="rg-state" data-state="${status}">${status}</span>
  </button>`;
}
function draw(box) {
    const bounds = box.getBoundingClientRect();
    const center = box.querySelector(".rg-current").getBoundingClientRect();
    const arrow = ["blocks", "missing", "history"].includes(box.dataset.mode ?? "");
    let lines = "";
    for (const stack of box.querySelectorAll(".rg-nodes")) {
        const before = stack.getBoundingClientRect().left < center.left;
        const nodes = Array.from(stack.children);
        nodes.forEach((node, i) => {
            const r = node.getBoundingClientRect();
            const fromX = (before ? r.right : center.right) - bounds.x + 1;
            const toX = (before ? center.left : r.left) - bounds.x - 1;
            const mid = (fromX + toX) / 2;
            const fan = center.top + center.height / 2 - bounds.y + (i - (nodes.length - 1) / 2) * 10;
            const row = r.top + r.height / 2 - bounds.y;
            const y1 = before ? row : fan, y2 = before ? fan : row;
            const dashed = box.dataset.mode === "history" || (box.dataset.mode === "missing" && before);
            lines += `<path d="M${fromX} ${y1} C${mid} ${y1} ${mid} ${y2} ${toX - 6} ${y2} h6" ${arrow ? (dashed ? 'stroke-dasharray="4 3" ' : "") + 'marker-end="url(#readerArrow)"' : 'stroke-dasharray="4 3"'}/>`;
        });
    }
    box.querySelector("g").innerHTML = lines;
}
function diagram(data, expanded, narrow) {
    const { issue, navigation: nav } = data;
    const all = (g) => [...g.open, ...g.closed];
    const parent = nav.parent;
    const children = all(nav.children);
    const family = new Set([parent?.iid, ...children.map((n) => n.iid)]);
    const alsoRelated = new Set(all(nav.relates).map((n) => n.iid));
    const related = all(nav.relates).filter((n) => !family.has(n.iid));
    const live = issue.status === "open";
    const before = live ? nav.blockedBy.open : [];
    const after = live ? nav.blocks.open : [];
    const prior = live ? nav.blockedBy.closed : all(nav.blockedBy);
    const later = live ? nav.blocks.closed : all(nav.blocks);
    const missing = nav.blockedBy.unknown, unknownChildren = nav.children.unknown;
    let mode = "blocks", a = before, b = after;
    if (!before.length && missing.length) {
        mode = "missing";
        a = missing;
    }
    else if (!before.length && !after.length) {
        if (unknownChildren.length) {
            mode = "missingChildren";
            b = unknownChildren;
        }
        else if (children.length) {
            mode = "children";
            b = children;
        }
        else if (related.length) {
            mode = "relates";
            b = related;
        }
        else if (prior.length || later.length) {
            mode = "history";
            a = prior;
            b = later;
        }
        else if (parent) {
            mode = "parent";
            a = [parent];
        }
    }
    const rightLimit = narrow && a.length ? 0 : 3;
    const extras = [
        ["未收录前置", missing.slice(mode === "missing" ? 3 : 0)],
        ["未收录子项", unknownChildren.slice(mode === "missingChildren" ? 3 : 0)],
        ["未收录父项", nav.unknownParent ? [nav.unknownParent] : []],
        ["未收录下游", nav.blocks.unknown],
        ["未收录关联", nav.relates.unknown],
        ["仍需等待", before.slice(3)],
        ["当前阻塞", after.slice(rightLimit)],
        ["子项", children.slice(mode === "children" ? 3 : 0)],
        ["关联", related.slice(mode === "relates" ? 3 : 0)],
        ["历史前置", prior.slice(mode === "history" ? 3 : 0)],
        ["历史下游", later.slice(mode === "history" ? rightLimit : 0)],
    ];
    const more = extras.filter(([, entries]) => entries.length);
    const detail = [
        ["父项", Number(!!parent) + Number(!!nav.unknownParent)],
        ["子项", children.length + unknownChildren.length],
        ["等待", before.length],
        ["阻塞", after.length],
        ["历史前置", prior.length],
        ["历史下游", later.length],
        ["未收录前置", missing.length],
        ["未收录下游", nav.blocks.unknown.length],
        ["关联", alsoRelated.size + nav.relates.unknown.length],
    ];
    const total = detail.reduce((sum, [, num]) => sum + num, 0);
    const hint = detail
        .filter(([, num]) => num)
        .map(([type, num]) => type + " " + num)
        .join(" · ");
    const peer = (n, role) => {
        const dual = (role === "父项" || role === "子项") && "iid" in n && alsoRelated.has(n.iid);
        return item(n, role + (dual ? " · 关联" : ""), role === "父项" ? (dual ? "父项 · 关联" : "父项") : dual ? "关联" : "");
    };
    const lead = parent && mode !== "parent"
        ? peer(parent, "父项")
        : !total
            ? '<span class="rg-muted">暂无直接关系</span>'
            : "";
    const toggle = more.length
        ? `<button type="button" class="rg-more" title="${hint}" aria-expanded="${expanded}">${expanded ? "收起" : "全部关系 " + total}${disclosure}</button>`
        : "";
    const tail = expanded
        ? more
            .map(([title, entries]) => `<div class="rg-list"><div>${title} · ${entries.length}</div>${entries.map((x) => peer(x, title)).join("")}</div>`)
            .join("")
        : "";
    const left = mode === "parent"
        ? "子项"
        : mode === "missing"
            ? "前置未知"
            : (mode === "history" ? "历史前置" : "等待") + " " + a.length + " 项";
    const right = mode === "children"
        ? "子项"
        : mode === "relates"
            ? "关联"
            : mode === "history"
                ? "历史下游"
                : mode === "missingChildren"
                    ? "未收录子项"
                    : "阻塞";
    const rows = (arr, role) => arr.length ? `<div class="rg-nodes">${arr.map((x) => peer(x, role)).join("")}</div>` : "";
    const band = `<div class="rg-band" data-mode="${mode}">
    <svg aria-hidden="true"><defs><marker id="readerArrow" markerUnits="userSpaceOnUse" orient="auto" markerWidth="7" markerHeight="8" refX="7" refY="4"><path d="M0 0 L7 4 L0 8 Z" fill="currentColor"/></marker></defs><g fill="none" stroke="currentColor" stroke-width="1.5"></g></svg>
    ${rows(a.slice(0, 3), mode === "parent" ? "父项" : mode === "history" ? "历史前置" : "前置")}
    <div class="rg-current">${a.length ? "<span>" + left + "</span>" : ""}<strong>#${safe(issue.iid)}</strong>
      ${b.length ? "<span>" + right + " " + b.length + " 项</span>" : ""}</div>
    ${rows(b.slice(0, rightLimit), right)}</div>`;
    return `<div class="rg-head">${lead}<div class="rg-controls">${toggle}<button type="button" class="rg-graph" id="readerLocateGraph">${topology}完整星图</button></div></div>
    ${a.length || b.length ? band : ""}${tail}`;
}
export function mountNeighbors(root, data, options) {
    let narrow;
    let expanded = options.expanded;
    function layout() {
        const next = root.clientWidth < 590;
        if (narrow !== next) {
            narrow = next;
            const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
                ? document.activeElement
                : null;
            root.innerHTML = diagram(data, expanded, narrow);
            if (focused) {
                const selector = focused.dataset.issue
                    ? '[data-issue="' + CSS.escape(focused.dataset.issue) + '"]'
                    : focused.matches(".rg-graph")
                        ? ".rg-graph"
                        : ".rg-more";
                (root.querySelector(selector) ?? root.querySelector(".rg-more"))?.focus({
                    preventScroll: true,
                });
            }
        }
        const box = root.querySelector(".rg-band");
        if (box)
            draw(box);
    }
    root.onclick = (e) => {
        const button = e.target instanceof Element ? e.target.closest("button") : null;
        if (button?.dataset.issue)
            options.open(Number(button.dataset.issue));
        if (button?.matches(".rg-graph"))
            options.locate();
        if (button?.matches(".rg-more")) {
            expanded = !expanded;
            options.expand(expanded);
            narrow = undefined;
            layout();
        }
    };
    const observer = new ResizeObserver(layout);
    observer.observe(root);
    layout();
    return () => {
        observer.disconnect();
        root.onclick = null;
        root.replaceChildren();
    };
}
