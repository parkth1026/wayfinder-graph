import { mountAnalysis } from "./graph-analysis.js";
import { safe } from "./dom.js";
import { arrangeStars, indexProject } from "./constellation.js";
const origin = {
    "native-sub-issues": "平台原生父子",
    "native-dependencies": "平台原生依赖",
    "native-links": "平台原生关联",
    "body-part-of": "正文 Part of",
    "body-blocked-by": "正文 Blocked by",
    "fixture-canonical": "快照关系",
};
const edgeVerb = { blocks: "blocks", parent: "包含", relates: "关联" };
const label = (n) => `#${n.iid} ${n.title}`;
const pretty = (ids) => ids.map((id) => "#" + id).join("、");
const zoom = (z) => Math.max(0.86, Math.min(3.5, +z.toFixed(4)));
function button(text, onClick, name) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.dataset.slot = "button";
    if (name)
        b.className = name;
    b.onclick = onClick;
    return b;
}
function place(element, box) {
    Object.assign(element.style, {
        left: box.x + "px",
        top: box.y + "px",
        width: box.w + "px",
        height: box.h + "px",
    });
}
function drawEdges(edges, layout) {
    const { positions, path, routes } = layout;
    const marker = path ? 'markerWidth="5" markerHeight="5"' : 'markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8"';
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "star-edges");
    if (!path) {
        svg.style.width = layout.w + "px";
        svg.style.height = layout.h + "px";
    }
    svg.innerHTML =
        '<defs><marker id="starArrowBlocks" viewBox="0 0 10 10" refX="10" refY="5" ' + marker + ' orient="auto"><path d="M0 0L10 5L0 10Z" fill="#ff987f"/></marker></defs>';
    const lines = new Map();
    const overpasses = document.createDocumentFragment();
    for (const edge of edges) {
        const a = positions.get(edge.from), b = positions.get(edge.to);
        if (!a || !b || a === b)
            continue;
        const route = routes.get(edge);
        if (!route)
            continue;
        const line = document.createElementNS(ns, "path");
        line.setAttribute("d", route);
        line.setAttribute("class", "star-edge star-edge-" + edge.kind);
        line.dataset.from = String(edge.from);
        line.dataset.to = String(edge.to);
        if (edge.kind === "blocks")
            line.setAttribute("marker-end", "url(#starArrowBlocks)");
        const title = document.createElementNS(ns, "title");
        title.textContent = `#${edge.from} ${edgeVerb[edge.kind]} #${edge.to} · ${origin[edge.source]} · ${edge.evidence}`;
        line.append(title);
        lines.set(edge, line);
        if (path && a.x === b.x && edge.kind === "blocks") {
            const casing = document.createElementNS(ns, "path");
            casing.setAttribute("d", line.getAttribute("d"));
            casing.setAttribute("class", "star-casing");
            overpasses.append(casing, line);
        }
        else
            svg.append(line);
    }
    svg.append(overpasses);
    return { svg, lines };
}
let pointerMovedSinceStarLock = true;
function preservePosition(action) {
    const sky = document.getElementById("starSky");
    if (sky)
        sky.dataset.restoringFocus = "true";
    try {
        action();
    }
    finally {
        if (sky)
            delete sky.dataset.restoringFocus;
    }
}
export const graph = {
    render: renderGraph,
    preservePosition,
    locate(state, iid) {
        state.selected = state.activeStarIid = state.starFocusIid = iid;
        state.starMode = "path";
        state.starAnalysis ??= true;
    },
    focusFirst(root) {
        root.querySelector(".wfgraph input,.star-node, .star-card")?.focus();
    },
    restoreFocus(root, { kind, iid }) {
        const graph = root.querySelector(".wfgraph");
        if (graph) {
            (graph.querySelector(`[data-node="${iid}"] [data-open]`) ?? graph.querySelector(".wg-heading button"))?.focus({ preventScroll: true });
            return;
        }
        pointerMovedSinceStarLock = false;
        const sky = root.querySelector("#starSky");
        const target = kind === "history"
            ? sky?.querySelector(".is-active, .star-card") ?? sky
            : sky?.querySelector(`.atlas-issue[data-iid="${iid}"]`) ??
                root.querySelector(`[data-hud-open="${iid}"]`);
        if (target && sky?.contains(target)) {
            const viewport = sky.getBoundingClientRect();
            const box = target.getBoundingClientRect();
            if (Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left) < 16 ||
                Math.min(box.bottom, viewport.bottom) - Math.max(box.top, viewport.top) < 16) {
                return sky.focus({ preventScroll: true });
            }
        }
        preservePosition(() => (target ?? root).focus({ preventScroll: true }));
    },
};
let discardAnalysis;
function renderGraph(ctx, data) {
    discardAnalysis?.();
    discardAnalysis = undefined;
    if (ctx.state.starAnalysis === false)
        return renderProjectStarMap(ctx, data);
    const host = ctx.dom.mainContent;
    if (!host || ctx.state.projectId == null)
        return;
    const root = document.createElement("div");
    root.className = "wfgraph";
    root.dataset.testid = "project-star-map";
    host.replaceChildren(root);
    discardAnalysis = mountAnalysis(root, ctx, data, () => {
        host.focus({ preventScroll: true });
        ctx.state.starAnalysis = false;
        const request = ctx.state.starFocusIid && data.path?.iid !== ctx.state.starFocusIid;
        if (request)
            ctx.state.starMode = "path";
        ctx.save();
        ctx.persistHistory();
        if (request)
            void ctx.refreshWorkspace();
        else
            renderGraph(ctx, data);
    });
}
function renderProjectStarMap(ctx, data) {
    const root = ctx.dom.mainContent;
    if (!root)
        return;
    const project = indexProject(data);
    const { hits, byId, groups, incident } = project;
    const state = ctx.state;
    const requested = byId.get(state.starFocusIid ?? -1);
    const active = byId.get(state.activeStarIid ?? -1);
    const priority = data.overview?.topBlocker?.iid;
    const first = requested ??
        (active && hits.has(active.iid) ? active : undefined) ??
        (priority && hits.has(priority) ? byId.get(priority) : undefined) ??
        groups.find((g) => hits.has(g.root.iid))?.root ??
        data.nodes[0] ?? groups[0]?.root;
    const shell = document.createElement("div");
    shell.className = "star-map-shell";
    shell.dataset.testid = "project-star-map";
    const priorFocus = root.querySelector(".atlas-issue:focus")?.dataset.iid;
    root.replaceChildren(shell);
    if (!first) {
        shell.innerHTML =
            '<div class="empty">没有符合条件的事项。清除条件可查看项目中的未关闭事项。</div>';
        return;
    }
    const mode = state.starMode === "goals" || state.starMode === "issues"
        ? state.starMode : data.path?.iid === first.iid ? "path" : data.matchingCount > 90 ? "goals" : "issues";
    shell.dataset.mode = mode;
    let selected = first;
    const focus = first.iid;
    // Keep pan and zoom independent between a filtered path and the whole project.
    const key = JSON.stringify([
        state.projectId,
        mode,
        mode === "path" ? focus : null,
        window.innerWidth,
        data.filters,
    ]);
    const change = (next, id = selected.iid) => {
        root.focus({ preventScroll: true });
        state.starMode = next;
        state.starFocusIid = next === "path" ? id : null;
        state.activeStarIid = id;
        state.selected = id;
        pointerMovedSinceStarLock = false;
        ctx.save();
        ctx.persistHistory();
        if ((data.groups && next !== "goals") || (data.focusIid !== null && state.starFocusIid !== data.focusIid) ||
            (next === "path" && data.path?.iid !== id)) {
            shell.replaceChildren("正在查询关系…");
            void ctx.refreshWorkspace();
            return;
        }
        renderProjectStarMap(ctx, data);
    };
    shell.innerHTML = `
    <div class="star-toolbar">
      <div class="star-modes" role="group" aria-label="星图层级"></div>
      <div class="star-controls">
        <button type="button" aria-label="缩小星图" data-star-zoom="out">−</button>
        <span id="starZoomLabel" class="star-zoom-readout" data-testid="star-zoom-label"></span>
        <button type="button" aria-label="放大星图" data-star-zoom="in">+</button>
        <button type="button" data-star-zoom="reset" title="重置缩放与平移">适配视图</button>
      </div>
    </div>
    <div class="star-key">
      <span class="star-stats"></span>
      <span class="star-legend">
        <span><b>◆</b> 目标</span><span>○ 未关闭</span><span>✓ 已关闭</span>
        <span class="star-unknown">? 前置未知</span><span class="star-alert">! 受阻</span>
        <span class="star-alert">→ 阻塞</span><span>┄ 关联</span><span>─ 归属</span>
      </span>
    </div>
    <div id="starSky" class="star-sky graph-scroll" tabindex="0" role="region" aria-label="项目星图，方向键平移，空格聚焦，回车预览">
      <div id="starStage" class="star-stage"></div>
    </div>
    <div class="star-guide"></div>
    <div id="starHud" class="star-hud" data-testid="star-hud"></div>
    <dialog class="star-proof" aria-label="关系依据"></dialog>`;
    const el = (selector) => shell.querySelector(selector);
    const sky = el("#starSky"), stage = el("#starStage"), hud = el("#starHud"), stats = el(".star-stats");
    const proof = el(".star-proof");
    const buttons = new Map();
    el(".star-modes").append(button("依赖推演", () => {
        state.starAnalysis = true;
        state.starFocusIid = selected.iid;
        ctx.save();
        ctx.persistHistory();
        renderGraph(ctx, data);
    }));
    for (const [id, title] of [
        ["goals", "目标概览"],
        ["issues", "项目星图"],
        ["path", "依赖路径"],
    ]) {
        const b = button(title, () => change(id));
        b.dataset.starMode = id;
        b.setAttribute("aria-pressed", String(mode === id));
        el(".star-modes").append(b);
    }
    const width = sky.clientWidth || 760;
    const layout = arrangeStars(project, width, mode, first);
    const { positions, lanes, captions, tiles, path } = layout;
    const outside = [...positions.keys()].filter((id) => !hits.has(id));
    const outsideCount = outside.length ? " · 筛选外 " + outside.length : "";
    const guide = el(".star-guide");
    const unknown = path?.unknown ?? [];
    if (path) {
        const { actionable, beforeCount, disputed, incomplete, unknownCount } = path;
        const count = unknownCount
            ? `已知前置 ${beforeCount} · 未知前置 ${unknownCount}`
            : `前置 ${beforeCount}`;
        stats.textContent = `#${focus} · ${count} · 影响 ${path.impact}${outsideCount}${path.cycle ? " · 依赖环" : ""}`;
        const notes = [];
        const brief = (ids) => pretty(ids.slice(0, 4)) + (ids.length > 4 ? " 等 " + ids.length + " 项" : "");
        if (path.historical)
            notes.push("已关闭，历史依赖见关系依据");
        if (disputed.length)
            notes.push(brief(disputed) + " 来源冲突，请先核实关系依据");
        if (incomplete.length)
            notes.push(brief(incomplete) + " 关系待核实");
        if (path.cycle)
            notes.push("存在循环阻塞，请先检查关系依据");
        else if (path.upstreamCycles.length)
            notes.push(brief(path.upstreamCycles) + " 存在循环阻塞，请先检查关系依据");
        if (unknown.length)
            notes.push(brief(unknown) + " 有未收录前置，见关系依据");
        if (path.noOpenPrerequisite)
            notes.push("未发现未关闭的直接前置");
        if (outside.length)
            notes.push("虚线边框为筛选外事项");
        guide.append(`路径起点 #${focus} · `);
        if (actionable.length) {
            guide.append("优先核查 ");
            for (const id of actionable.slice(0, 4))
                guide.append(button("定位 #" + id, () => focusNode(id)));
            if (actionable.length > 4)
                guide.append(" 等 " + actionable.length + " 项");
            if (notes.length)
                guide.append("　·　");
        }
        guide.append(notes.join("　·　"));
        if (positions.size > 1)
            guide.append("　", button("对比标题 · " + positions.size + " 项", () => showProof(selected, true)));
    }
    else {
        stats.textContent = `${data.matchingCount} 项命中 · ${groups.length} 个目标${outsideCount}`;
        guide.textContent =
            mode === "goals"
                ? "点击目标查看依赖与子项　·　进度按全部已收录子项计算"
                : "点击预览　·　Shift + 点击或空格聚焦　·　拖动平移　·　滚轮缩放";
    }
    for (const box of lanes) {
        const lane = document.createElement("div");
        lane.className = "star-lane";
        place(lane, box);
        stage.append(lane);
    }
    for (const { x, y, text } of captions) {
        const caption = document.createElement("div");
        caption.className = "star-caption";
        caption.textContent = text;
        caption.style.left = x + "px";
        caption.style.top = y + "px";
        stage.append(caption);
    }
    const dense = mode === "issues" && positions.size > 20;
    const busyPath = !!path && layout.routes.size > 20;
    let allEdges = !dense && !busyPath;
    let { svg, lines } = drawEdges([], layout);
    function refreshEdges(center = selected.iid) {
        let topRow = Infinity, bottomRow = -Infinity;
        if (dense && allEdges) {
            for (const id of buttons.keys()) {
                const y = positions.get(id).y;
                topRow = Math.min(topRow, y);
                bottomRow = Math.max(bottomRow, y);
            }
        }
        const candidates = allEdges ? layout.routes.keys() : incident.get(center) ?? [];
        const visible = [];
        for (const edge of candidates) {
            if (!allEdges && !layout.routes.has(edge))
                continue;
            if (path && (!buttons.has(edge.from) || !buttons.has(edge.to)))
                continue;
            if (dense && allEdges) {
                const a = positions.get(edge.from), b = positions.get(edge.to);
                if (Math.max(a.y, b.y) < topRow || Math.min(a.y, b.y) > bottomRow)
                    continue;
            }
            visible.push(edge);
        }
        const next = drawEdges(visible, layout);
        for (const edge of incident.get(center) ?? [])
            next.lines.get(edge)?.classList.add("is-incident");
        svg.replaceWith(next.svg);
        ({ svg, lines } = next);
    }
    const prev = button("上一屏", () => turn(-1));
    const next = button("下一屏", () => turn(1));
    const range = document.createElement("span");
    if (dense || busyPath) {
        const toggle = button("完整关系", () => {
            allEdges = !allEdges;
            toggle.textContent = allEdges ? "只看一跳" : "完整关系";
            refreshEdges();
        });
        if (busyPath)
            guide.append(" ", toggle);
        else {
            guide.classList.add("star-guide-pages");
            guide.replaceChildren(toggle, range, prev, next);
        }
    }
    stage.append(svg);
    const preview = (n) => {
        state.activeStarIid = n.iid;
        state.selected = n.iid;
        pointerMovedSinceStarLock = false;
        ctx.save();
        ctx.openReader(n.iid);
    };
    function showProof(n, compare = false) {
        const edges = path
            ? project.edges.filter((e) => (path.shown.has(e.from) && path.shown.has(e.to)) || e.from === n.iid || e.to === n.iid)
            : (incident.get(n.iid) ?? []);
        proof.replaceChildren();
        const header = document.createElement("header");
        header.append(compare ? `标题对比 · 当前选中 #${n.iid}` : `关系依据 · #${n.iid}`, button("关闭", () => proof.close()));
        proof.append(header);
        if (compare && path) {
            const sections = [];
            for (const [depth, items] of path.tiers) {
                const direction = depth < 0 ? "前置" : "影响";
                const heading = !depth ? "起点" : Math.abs(depth) === 1 ? "直接" + direction :
                    "间接" + direction + " · " + Math.abs(depth) + " 层";
                sections.push([heading, items]);
            }
            if (path.parents.length)
                sections.push(["归属", path.parents]);
            if (path.members.length)
                sections.push(["目标内命中", path.members]);
            const current = sections.findIndex(([, items]) => items.includes(n));
            if (current > 0)
                sections.unshift(...sections.splice(current, 1));
            for (const [heading, items] of sections) {
                const section = document.createElement("div");
                const group = document.createElement("strong");
                group.textContent = `路径起点 #${focus} · ${heading} · ${items.length} 项`;
                section.append(group, document.createElement("br"));
                for (const item of items) {
                    const title = document.createElement("p");
                    title.textContent = item.title;
                    section.append(button("定位 #" + item.iid, () => {
                        proof.close();
                        focusNode(item.iid);
                    }), item === n ? "　当前选中" : "", hits.has(item.iid) ? "" : "　筛选外", title);
                }
                proof.append(section);
            }
            proof.append("关系依据");
        }
        for (const id of new Set([n.iid, ...unknown])) {
            const dependent = byId.get(id);
            if (!dependent.unknownBlockerCount)
                continue;
            const row = document.createElement("div");
            row.className = "star-unknown";
            row.append(`#${id} 的前置未收录/状态未知 ×${dependent.unknownBlockerCount}　`, button("核实 #" + id + " 原文", () => {
                proof.close();
                preview(dependent);
            }));
            for (const blocker of dependent.unknownBlockers ?? []) {
                const line = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = `blocked by ${blocker.projectLocator}#${blocker.displayNumber}`;
                line.append(summary, blocker.evidence);
                row.append(line);
            }
            proof.append(row);
        }
        const diagnostics = data.diagnostics.filter((d) => d.issueIid === n.iid);
        for (const d of diagnostics)
            proof.append("来源冲突 · " + d.message);
        if (!edges.length)
            proof.append("当前快照未检索到已收录的关系。");
        for (const edge of [...edges].sort((a, b) => Number(b.kind === "blocks") - Number(a.kind === "blocks"))) {
            const row = document.createElement("div");
            const makePeer = (id) => {
                const peer = byId.get(id);
                const b = button("#" + id + (peer.status === "closed" ? " 已关闭" : ""), () => {
                    proof.close();
                    change("path", id);
                });
                b.title = peer.title;
                return b;
            };
            row.append(makePeer(edge.from), (edge.kind === "blocks" && (byId.get(edge.from)?.status === "closed" ||
                byId.get(edge.to)?.status === "closed") ? " 历史 " : " ") + edgeVerb[edge.kind] + " ", makePeer(edge.to), " · " + origin[edge.source]);
            const text = document.createElement("p");
            text.textContent = edge.evidence;
            row.append(text);
            proof.append(row);
        }
        proof.showModal();
        proof.scrollTop = 0;
    }
    function highlight(id) {
        for (const [edge, line] of lines) {
            line.classList.toggle("is-incident", edge.from === id || edge.to === id);
        }
    }
    let last;
    function select(n) {
        if (n === last)
            return;
        const flag = (issue, on) => {
            const b = buttons.get(issue.iid);
            if (b) {
                b.classList.toggle("is-active", on);
                b.dataset.active = String(on);
            }
            for (const e of incident.get(issue.iid) ?? []) {
                buttons.get(e.from === issue.iid ? e.to : e.from)?.classList.toggle("is-neighbor", on);
            }
        };
        if (last)
            flag(last, false);
        selected = n;
        state.activeStarIid = n.iid;
        last = n;
        if (allEdges)
            highlight(n.iid);
        else
            refreshEdges();
        flag(n, true);
        showDetails(n);
    }
    function showDetails(n, inspecting = false) {
        hud.classList.toggle("star-popover", inspecting);
        const head = document.createElement("div");
        head.className = "star-hud-head";
        const open = button((inspecting ? "指向 " : "当前查看 ") + label(n), () => preview(n), "star-hud-open");
        open.dataset.hudOpen = String(n.iid);
        open.title = n.title;
        head.append(open);
        if (!path || selected.iid !== focus)
            head.append(button("聚焦路径", () => change("path", selected.iid), "star-pin"));
        if (!data.groups)
            head.append(button("关系依据", () => showProof(selected)));
        const meta = document.createElement("div");
        meta.className = "star-hud-meta";
        const info = (str, cls = "") => {
            const span = document.createElement("span");
            span.textContent = str;
            span.className = cls;
            meta.append(span);
        };
        info(n.status === "closed" ? "✓ 已关闭" : "○ 未关闭");
        if (!hits.has(n.iid))
            info("筛选外", "star-outside");
        if (n.unknownBlockerCount)
            info("未收录/状态未知 ×" + n.unknownBlockerCount, "star-unknown");
        if (n.relationsIncomplete)
            info("关系待核实", "star-alert");
        if (n.openBlockerIids.length)
            info("blocked by " + pretty(n.openBlockerIids), "star-alert");
        if (n.openBlockingIids.length)
            info("blocks " + pretty(n.openBlockingIids), "star-info");
        if (n.parentIid)
            info("父单 #" + n.parentIid);
        if (data.diagnostics.some((d) => d.issueIid === n.iid))
            info("来源冲突", "star-alert");
        hud.replaceChildren(head, meta);
    }
    for (const { group, box } of tiles) {
        const goal = group.root;
        const members = group.members;
        const summary = data.groups?.[goal?.iid ?? 0];
        const { total, blocked, closed, unknown } = goal?.progress ?? (summary ? { ...summary, total: goal ? 0 : summary.hits } : {
            total: members.length,
            blocked: members.filter((n) => n.status === "open" && n.openBlockerIids.length).length,
            closed: members.filter((n) => n.status === "closed").length,
            unknown: members.filter((n) => n.status === "open" && n.unknownBlockerCount).length,
        });
        const card = button("", () => (goal ? change("path", goal.iid) : change("issues", group.members[0].iid)), "star-card");
        const progress = total
            ? `${goal ? "子项 " : "命中 "}${closed}/${total} 已关闭 · ${blocked} 受阻${unknown ? " · " + unknown + " 未知" : ""}`
            : "暂无子项";
        const external = new Set(summary?.external ?? members.flatMap((n) => n.openBlockerIids).filter((id) => project.owner.get(id) !== goal?.iid));
        card.innerHTML = `<strong>${goal ? "◆ #" + goal.iid : "独立事项"} <small>${summary?.hits ?? group.members.length + (goal && hits.has(goal.iid) ? 1 : 0)} 命中</small></strong>
      <span>${goal ? safe(goal.title) : "未归入目标的事项"}</span>
      <small>${progress}</small>`;
        if (external.size) {
            const note = document.createElement("small");
            note.className = "star-cross";
            note.textContent = `跨目标前置 · ${pretty([...external].slice(0, 2))}${external.size > 2 ? " 等 " + external.size + " 项" : ""}`;
            card.append(note);
        }
        if (goal) {
            card.title = goal.title;
            card.onfocus = () => select(goal);
            card.dataset.goal = String(goal.iid);
        }
        place(card, box);
        stage.append(card);
    }
    function endInspection() {
        if (!hud.classList.contains("star-popover"))
            return;
        if (busyPath && !allEdges)
            refreshEdges();
        else
            highlight(selected.iid);
        showDetails(selected);
    }
    const prefixes = new Map();
    const prefixOf = (title) => title.match(/^[^:：]{2,28}(?:：|:\s+)\s*(?=.{5})/u)?.[0];
    for (const id of positions.keys()) {
        const prefix = prefixOf(byId.get(id).title);
        if (prefix)
            prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
    }
    function mount(id, box) {
        const n = byId.get(id);
        const outside = !hits.has(id);
        const b = button("", () => preview(n), (outside ? "context-node" : "star-node graph-node") + " atlas-issue");
        b.onclick = (ev) => {
            select(n);
            if (ev.shiftKey)
                change("path", id);
            else
                preview(n);
        };
        buttons.set(id, b);
        b.dataset.iid = String(id);
        b.dataset.shape = n.isMapDiamond ? "diamond" : "star";
        b.dataset.status = n.status;
        b.dataset.wayfinderKind = n.wayfinderKind ?? "none";
        b.classList.toggle("is-map-diamond", n.isMapDiamond);
        b.classList.toggle("is-closed", n.status === "closed");
        b.classList.toggle("is-focus", !!path && id === focus);
        b.classList.toggle("is-blocked", n.openBlockerIids.length > 0);
        b.classList.toggle("is-active", selected.iid === id);
        b.dataset.active = String(selected.iid === id);
        b.classList.toggle("is-neighbor", (incident.get(id) ?? []).some(e => e.from === selected.iid || e.to === selected.iid));
        if (outside)
            b.dataset.context = "outside";
        const glyph = (n.isMapDiamond ? "◆ " : "") + (n.status === "closed" ? "✓" : "○") +
            (n.unknownBlockerCount ? " ?" : "") +
            (n.status === "open" && n.openBlockerIids.length ? " !" : "");
        b.classList.toggle("is-unknown", !!n.unknownBlockerCount);
        const note = outside
            ? "筛选外"
            : n.status === "closed"
                ? "已关闭"
                : n.isMapDiamond
                    ? "目标"
                    : "";
        b.setAttribute("aria-label", label(n) + " · " + n.status + (outside ? " · 筛选外" : ""));
        const kind = box.h > 45 ? "detail" : "heading";
        b.dataset.kind = kind;
        const prefix = prefixOf(n.title);
        const topic = !n.isMapDiamond && prefix && prefixes.get(prefix) > 1 ? n.title.slice(prefix.length) : n.title;
        b.innerHTML = `<span class="star-iid"><i>${glyph}</i> #${id}${kind === "detail" && box.w > 130 && note ? " · " + note : ""}</span><span class="star-title">${safe(topic)}</span>`;
        if (mode === "issues" && n.isMapDiamond) {
            const count = document.createElement("span");
            count.className = "star-group-count";
            count.textContent = (groups.find(g => g.root?.iid === id)?.members.length ?? 0) + " 项";
            b.append(count);
        }
        place(b, box);
        const inspect = () => {
            if (sky.classList.contains("is-dragging") || hud.contains(document.activeElement))
                return;
            if (!path)
                select(n);
            else if (allEdges)
                highlight(id);
            else
                refreshEdges(id);
            showDetails(n, true);
        };
        b.onpointerenter = () => {
            if (pointerMovedSinceStarLock)
                inspect();
        };
        b.onpointermove = ev => {
            if (!pointerMovedSinceStarLock && (ev.movementX || ev.movementY))
                inspect();
        };
        b.onpointerleave = endInspection;
        b.addEventListener("focus", () => {
            endInspection();
            select(n);
        });
        b.addEventListener("pointerdown", () => select(n));
        b.addEventListener("keydown", (event) => {
            if (event.key === " ") {
                event.preventDefault();
                change("path", n.iid);
            }
        });
        stage.append(b);
    }
    select(first);
    const height = sky.clientHeight || 440;
    function fit() {
        const z = dense ? 1 : zoom(Math.min(1, (height - 10) / layout.h, (width - 10) / layout.w));
        const a = positions.get(focus);
        const xy = (size, extent, pos) => extent * z <= size
            ? (size - extent * z) / 2
            : Math.min(6, Math.max(size - extent * z - 6, size / 2 - pos * z));
        let y = xy(height, layout.h, path ? (a?.y ?? 0) : 0);
        if (dense && y === 6) {
            for (const box of positions.values()) {
                const top = box.y - box.h / 2;
                if (top + y < height && top + box.h + y > height) {
                    y = height - top + 1;
                    break;
                }
            }
        }
        return {
            x: xy(width, layout.w, a?.x ?? 0),
            y,
            z,
        };
    }
    let camera = { ...(state.cameras[key] ?? fit()) };
    function pageOffset(target) {
        const clearance = 9 * camera.z;
        for (const box of positions.values()) {
            const top = target + (box.y - box.h / 2) * camera.z;
            const bottom = top + box.h * camera.z;
            if (top >= 0 && top < clearance)
                target += clearance - top;
            if (bottom <= height && bottom > height - clearance)
                target -= bottom - (height - clearance);
        }
        return target;
    }
    let lastPage = 0, pageZoom = 0;
    function turn(direction) {
        const step = Math.max(70, height - 92 * camera.z);
        camera.y = Math.min(6, Math.max(lastPage, pageOffset(camera.y - direction * step)));
        apply(true);
    }
    const virtual = positions.size > 20;
    function updateNodes() {
        const margin = dense ? 88 + height / (3 * camera.z) : 88;
        let changed = false;
        const top = -camera.y / camera.z - margin;
        const bottom = (height - camera.y) / camera.z + margin;
        const left = -camera.x / camera.z - margin;
        const right = (width - camera.x) / camera.z + margin;
        for (const [id, box] of positions) {
            const mounted = buttons.get(id);
            const visible = !virtual || (box.y + box.h / 2 >= top && box.y - box.h / 2 <= bottom &&
                box.x + box.w / 2 >= left && box.x - box.w / 2 <= right);
            if (visible && !mounted) {
                mount(id, box);
                changed = true;
            }
            if (!visible && mounted && mounted !== document.activeElement) {
                buttons.delete(id);
                mounted.remove();
                changed = true;
            }
        }
        if (changed && (allEdges || path))
            refreshEdges();
    }
    updateNodes();
    function apply(save = false) {
        endInspection();
        if (virtual)
            updateNodes();
        stage.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
        el("#starZoomLabel").textContent = Math.round(camera.z * 100) + "%";
        sky.dataset.zoom = String(camera.z);
        sky.dataset.panX = String(camera.x);
        sky.dataset.panY = String(camera.y);
        if (dense) {
            if (camera.z !== pageZoom) {
                pageZoom = camera.z;
                lastPage = pageOffset(height - layout.h * camera.z - 6);
            }
            prev.disabled = camera.y >= 6;
            next.disabled = camera.y <= lastPage + 1;
            const visible = [...buttons.keys()].filter(id => {
                const box = positions.get(id);
                const y = camera.y + camera.z * box.y;
                const x = camera.x + camera.z * box.x;
                return hits.has(id) && y > 0 && y < height && x > 0 && x < width;
            });
            range.textContent = (allEdges ? "全部关系" : "当前一跳") + " · 屏内 " + visible.length + " 项";
        }
        el('[data-star-zoom="out"]').disabled = camera.z <= zoom(0);
        el('[data-star-zoom="in"]').disabled = camera.z >= zoom(4);
        if (save) {
            state.cameras[key] = { ...camera };
            const keys = Object.keys(state.cameras);
            if (keys.length > 24)
                delete state.cameras[keys[0]];
            ctx.persistHistory();
            ctx.save();
        }
    }
    function zoomAt(factor, x = sky.clientWidth / 2, y = sky.clientHeight / 2) {
        const z = zoom(camera.z * factor);
        camera.x = x - ((x - camera.x) * z) / camera.z;
        camera.y = y - ((y - camera.y) * z) / camera.z;
        camera.z = z;
        apply(true);
    }
    el('[data-star-zoom="in"]').onclick = () => zoomAt(1.35);
    el('[data-star-zoom="out"]').onclick = () => zoomAt(1 / 1.35);
    el('[data-star-zoom="reset"]').onclick = () => {
        camera = fit();
        apply(true);
    };
    sky.onwheel = (ev) => {
        ev.preventDefault();
        const r = sky.getBoundingClientRect();
        zoomAt(ev.deltaY < 0 ? 1.15 : 1 / 1.15, ev.clientX - r.left, ev.clientY - r.top);
    };
    sky.onkeydown = (ev) => {
        pointerMovedSinceStarLock = true;
        const step = 70;
        if (ev.key === "ArrowLeft")
            camera.x += step;
        else if (ev.key === "ArrowRight")
            camera.x -= step;
        else if (ev.key === "ArrowUp")
            camera.y += step;
        else if (ev.key === "ArrowDown")
            camera.y -= step;
        else if (ev.key === "+" || ev.key === "=")
            return zoomAt(1.35);
        else if (ev.key === "-")
            return zoomAt(1 / 1.35);
        else
            return;
        ev.preventDefault();
        apply(true);
    };
    let drag = null;
    sky.onpointerdown = (ev) => {
        if (ev.button !== 0)
            return;
        endInspection();
        drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, originX: camera.x, originY: camera.y };
    };
    sky.onpointermove = (ev) => {
        if (ev.movementX || ev.movementY)
            pointerMovedSinceStarLock = true;
        if (!drag || ev.pointerId !== drag.id)
            return;
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        if (Math.hypot(dx, dy) < 4 && !sky.hasPointerCapture(ev.pointerId))
            return;
        sky.setPointerCapture(ev.pointerId);
        sky.classList.add("is-dragging");
        camera.x = drag.originX + dx;
        camera.y = drag.originY + dy;
        apply();
    };
    sky.onpointerup = sky.onpointercancel = (ev) => {
        if (drag?.id !== ev.pointerId)
            return;
        drag = null;
        sky.classList.remove("is-dragging");
        apply(true);
    };
    sky.addEventListener("focusin", (ev) => {
        if (sky.dataset.restoringFocus === "true")
            return;
        const target = ev.target instanceof HTMLElement ? ev.target : null;
        if (!target ||
            !sky.matches(":focus-within") ||
            (!target.matches(":focus-visible") && pointerMovedSinceStarLock) ||
            target === sky)
            return;
        const rect = target.getBoundingClientRect();
        const frame = sky.getBoundingClientRect();
        if (rect.left < frame.left + 4 ||
            rect.right > frame.right - 4 ||
            rect.top < frame.top + 4 ||
            rect.bottom > frame.bottom - 4) {
            const x = (rect.left + rect.width / 2 - frame.left - camera.x) / camera.z;
            const y = (rect.top + rect.height / 2 - frame.top - camera.y) / camera.z;
            camera.z = zoom(camera.z * Math.min(1, (frame.width - 10) / rect.width, (frame.height - 10) / rect.height));
            camera.x = frame.width / 2 - x * camera.z;
            camera.y = frame.height / 2 - y * camera.z;
            apply(true);
        }
    });
    function focusNode(id) {
        pointerMovedSinceStarLock = false;
        const box = positions.get(id);
        if (box && !buttons.has(id)) {
            camera.x = sky.clientWidth / 2 - box.x * camera.z;
            camera.y = sky.clientHeight / 2 - box.y * camera.z;
            apply(true);
        }
        const target = buttons.get(id) ?? shell.querySelector(`[data-goal="${project.owner.get(id) ?? id}"]`) ?? shell.querySelector(".star-card");
        (target ?? sky).focus({ preventScroll: true });
    }
    apply();
    if (document.activeElement === root)
        focusNode(focus);
    else if (priorFocus && positions.has(Number(priorFocus)))
        focusNode(Number(priorFocus));
    const observer = new ResizeObserver(() => {
        if (!shell.isConnected) {
            observer.disconnect();
            return;
        }
        if (!ctx.state.reader &&
            ctx.state.view === "graph" &&
            sky.clientWidth > 0 &&
            sky.clientWidth !== width) {
            observer.disconnect();
            renderProjectStarMap(ctx, data);
        }
    });
    observer.observe(sky);
}
