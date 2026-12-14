import { safe as esc } from "./dom.js";
import { simulate } from "./graph-simulation.js";
export function mountAnalysis(root, ctx, source, showMap) {
    const repo = ctx.projects.find((item) => String(item.id) === String(ctx.state.projectId))?.path ?? "本项目";
    const context = source.analysis;
    const match = new Set(context?.matchingIids ?? source.matchingIids);
    const nodes = [...source.nodes, ...(source.contextNodes ?? []), ...(context?.nodes ?? [])];
    const partial = context?.partial ?? nodes.length < source.totalCount;
    const pool = nodes.map((n) => ({
        ...n,
        impact: n.impact ?? 0,
        unknown: n.unknownBlockers ?? [],
        conflicts: n.conflicts ?? [],
        edges: [],
        blockedBy: [],
    }));
    const index = new Map(pool.map((n) => [n.iid, n]));
    const get = (id) => index.get(id);
    for (const e of [...source.edges, ...(source.contextEdges ?? []), ...(context?.edges ?? [])]) {
        if (!index.has(e.from) || !index.has(e.to))
            continue;
        get(e.from).edges.push(e);
        get(e.to).edges.push(e);
        if (e.kind === "blocks")
            get(e.to).blockedBy.push(e.from);
    }
    const code = (k) => "#" + k;
    const ref = (k) => repo + " " + code(k);
    const title = (k) => esc(get(k).title);
    const compact = (k) => esc(get(k).title.replace(/^(?:[a-z][a-z-]+|执行验收|执行拆解|决策|原型)[:：]\s*/i, ""));
    const button = (attr, label, cls = "", hint = "") => `<button type="button" ${attr} class="${cls}" ${hint ? 'title="' + esc(hint) + '" aria-label="' + esc(hint) + '"' : ""}>${label}</button>`;
    const open = (k, label = code(k)) => button('data-open="' + k + '"', label, "wg-link", "查看原文 " + ref(k) + " " + get(k).title);
    const focus = (k, label = code(k)) => button('data-focus="' + k + '"', label, "wg-link", "聚焦 " + ref(k) + " " + (index.get(k)?.title ?? ""));
    const glyph = (name) => {
        const lines = {
            search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
            undo: "M4 10h10a6 6 0 0 1 0 12M10 4l-6 6 6 6",
            book: "M5 3h10l4 4v14H5ZM9 11h6M9 15h6",
        };
        return ('<svg aria-hidden="true" class="wg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
            lines[name] +
            '"/></svg>');
    };
    const items = pool.filter((n) => match.has(n.iid));
    const top = items.reduce((a, b) => (!a || b.impact > a.impact ? b : a), undefined);
    const many = items.reduce((a, b) => (!a || b.openBlockerIids.length > a.openBlockerIids.length ? b : a), undefined);
    const state = ctx.state;
    const initial = state.starFocusIid ?? context?.focusIid ?? state.activeStarIid;
    let key = initial && index.has(initial)
        ? initial
        : top?.impact
            ? top.iid
            : (items.find((x) => x.unknown.length)?.iid ?? items[0]?.iid);
    let selected = simulate(index, state.starSelection ?? []).selected;
    const previous = [];
    let proof = false, target = null, offset = 0, trial;
    const outside = (id) => !match.has(id);
    const shortcuts = partial || items.length > 500
        ? undefined
        : items
            .filter((x) => x.impact && !x.openBlockerIids.length)
            .map((x) => [x.iid, simulate(index, [x.iid]).ready.length])
            .sort((a, b) => b[1] - a[1])[0];
    function node(k) {
        const n = get(k), current = k === key;
        const freed = trial.freed.includes(k);
        const state = selected.includes(k)
            ? "假设已完成"
            : trial.ready.includes(k)
                ? "可开始"
                : freed
                    ? n.human
                        ? "已解除 · 待决策"
                        : trial.reasons.get(k).some((r) => r.includes("下级事项未完成"))
                            ? "已解除 · 仍有子项"
                            : "已解除 · 待核实"
                    : trial.still.includes(k)
                        ? "仍缺 " + (trial.remaining.get(k).length + n.unknown.length) + " 项"
                        : n.status === "closed"
                            ? "已关闭"
                            : n.unknown.length
                                ? "前置未知"
                                : n.openBlockerIids.length
                                    ? "受阻 · " + n.openBlockerIids.length + " 项"
                                    : n.human
                                        ? "待决策"
                                        : n.ready
                                            ? "可开始"
                                            : "未关闭";
        return `<div data-node="${k}" data-state="${state.startsWith("受阻") || state.startsWith("仍缺") ? "blocked" : state === "可开始" ? "ready" : "other"}" class="wg-node ${current ? "wg-active" : ""} ${outside(k) ? "wg-out" : ""} ${selected.includes(k) ? "wg-done" : trial.ready.includes(k) ? "wg-ready" : freed ? "wg-freed" : ""}">
        ${button('data-focus="' + k + '"', `<span class="wg-code"><b>${code(k)}</b><small>${outside(k) ? "筛选外 · " : ""}${state}</small></span><span class="wg-title">${compact(k)}</span>`, "wg-card", (current ? "查看原文 " : "聚焦 ") + ref(k) + " " + n.title)}
        <div class="wg-actions">${open(k, "原文")}${!current && n.status === "open" ? button('data-toggle="' + k + '" aria-pressed="' + selected.includes(k) + '"', selected.includes(k) ? "撤销推演" : "+ 推演", "wg-toggle", (selected.includes(k) ? "撤销推演 " : "加入推演 · 假如完成 ") + ref(k)) : ""}</div></div>`;
    }
    function edgesFor(n) {
        const facts = simulate(index, [n.iid]);
        const sim = {
            ...facts,
            edges: [n.iid, ...facts.downstream].flatMap((id) => get(id).edges.filter((e) => e.kind === "blocks" && e.from === id && get(e.to).status === "open")),
        };
        const example = sim.downstream.find((k) => !sim.direct.includes(k) && get(k).openBlockerIids.filter((a) => sim.direct.includes(a)).length > 1);
        routeTarget = target || example;
        paths = routeTarget ? pathsTo(routeTarget) : [];
        const route = paths[routeIndex];
        if (route)
            return {
                sim,
                groups: route.map((k, i) => [
                    !i ? "路径起点" : i === route.length - 1 ? "路径终点" : "第 " + i + " 步",
                    [k],
                ]),
                draw: route.slice(1).map((k, i) => [route[i], k]),
            };
        const page = (ids) => ids.slice(offset < ids.length ? offset : 0, (offset < ids.length ? offset : 0) + 3);
        const before = page(n.openBlockerIids.filter(id => index.has(id)));
        const after = page(n.openBlockingIids.filter(id => index.has(id))).filter((id) => !before.includes(id));
        const used = new Set([n.iid, ...n.openBlockerIids, ...n.openBlockingIids]);
        const edges = sim.edges.filter((e) => (e.from === key && after.includes(e.to)) ||
            (after.includes(e.from) && !used.has(e.to) && used.add(e.to)));
        const groups = [["当前事项", [key]]];
        if (before.length)
            groups.unshift(["直接前置", before]);
        if (after.length)
            groups.push(["直接影响", after]);
        const next = edges.filter((e) => e.from !== key).map((e) => e.to);
        if (next.length && groups.length < 3)
            groups.push(["间接影响", next.slice(0, 3)]);
        const shown = groups.flatMap((g) => g[1]);
        const draw = [
            ...before.map((k) => [k, key]),
            ...edges.filter((e) => shown.includes(e.to) && e.to !== key).map((e) => [e.from, e.to]),
        ];
        return { sim, groups, draw };
    }
    let draw = [];
    function wire() {
        const canvas = root.querySelector(".wg-flow");
        if (!canvas)
            return;
        const base = canvas.getBoundingClientRect(), vertical = getComputedStyle(canvas).flexDirection === "column";
        const box = (k) => root.querySelector('[data-node="' + k + '"]').getBoundingClientRect();
        const paths = draw
            .map(([a, b]) => {
            const source = box(a), dest = box(b);
            const siblings = draw.filter((e) => e[0] === a);
            const peers = draw.filter((e) => e[1] === b);
            const offset = (list, idx, span) => (idx - (list.length - 1) / 2) * Math.min(19, (span - 18) / list.length);
            const from = offset(siblings, siblings.findIndex((e) => e[1] === b), vertical ? source.width : source.height);
            const to = offset(peers, peers.findIndex((e) => e[0] === a), vertical ? dest.width : dest.height);
            const x = vertical ? source.left + source.width / 2 - base.left + from : source.right - base.left;
            const y = vertical ? source.bottom - base.top : source.top + source.height / 2 - base.top + from;
            const u = vertical ? dest.left + dest.width / 2 - base.left + to : dest.left - base.left - 2;
            const v = vertical ? dest.top - base.top - 2 : dest.top + dest.height / 2 - base.top + to;
            const mid = vertical ? (y + v) / 2 : (x + u) / 2;
            const path = vertical
                ? `M${x} ${y} C${x} ${mid} ${u} ${mid} ${u} ${v}`
                : `M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v}`;
            const satisfied = selected.includes(a) || selected.includes(b);
            const direct = routeIndex >= 0 || a === key || b === key;
            return `<path d="${path}" data-edge="${a}-${b}" data-satisfied="${satisfied}" marker-end="url(#wg-${satisfied ? "done" : "tip"})" stroke="${satisfied ? "var(--wg-ok)" : direct ? "var(--wg-main)" : "var(--wg-rail)"}" ${satisfied ? 'stroke-dasharray="5 3"' : ""} fill="none" stroke-width="${direct ? 2.2 : 1.65}"><title>${code(a)} ${satisfied ? "已不再阻塞" : "阻塞"} ${code(b)}</title></path>`;
        })
            .join("");
        canvas.querySelector("svg").innerHTML =
            '<defs><marker id="wg-tip" viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="10" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="var(--wg-rail)"/></marker><marker id="wg-done" viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="10" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="var(--wg-ok)"/></marker></defs>' +
                paths;
    }
    const observer = new ResizeObserver(wire);
    const toggle = (k) => button('data-toggle="' + k + '"', selected.includes(k) ? "撤销假设 " + code(k) : "假如完成 " + code(k), "wg-primary");
    function sourceNote(edges) {
        const first = edges[0];
        if (!first)
            return "";
        if (edges.every((e) => e.source === "native-dependencies" && e.to === first.to))
            return "GitHub 原生依赖 · " + edges.map((e) => code(e.from)).join("、") + " 阻塞 " + code(first.to);
        if (first.source === "body-blocked-by" &&
            edges.every((e) => e.source === first.source && e.to === first.to)) {
            const prefix = code(first.to) + " 正文";
            return [
                ...new Set(edges.map((e) => esc(e.evidence.startsWith(prefix) ? e.evidence : prefix + " · " + e.evidence))),
            ].join("　");
        }
        return "";
    }
    function decision(n, sim) {
        if (n.status === "closed")
            return "已关闭 · 仅显示历史关系";
        if (partial && n.impact > sim.downstream.length)
            return "影响 " + n.impact + " 项，当前仅显示已加载分支";
        if (trial.selected.includes(key)) {
            const unlocked = trial.freed.filter((k) => sim.downstream.includes(k));
            const ready = trial.ready.filter((k) => sim.downstream.includes(k));
            if (ready.length)
                return "推演后 · " + ready.map(code).join("、") + " 可开始";
            if (unlocked.length)
                return "推演后 · " + unlocked.map(code).join("、") + " 解除阻塞，暂无下游可开始";
            return "推演后 · " + code(key) + " 已完成，暂无新的下游可开始";
        }
        if (trial.ready.includes(key))
            return "推演后 · " + code(key) + " 现在可开始";
        if (trial.freed.includes(key))
            return ("推演后 · 已解除阻塞，" +
                (n.human
                    ? "仍待决策"
                    : trial.reasons
                        .get(key)
                        .join("，")
                        .replace(/(\d+) 个未关闭后代/g, "$1 个下级事项未完成")));
        if (trial.still.includes(key))
            return "推演后 · 仍有 " + (trial.remaining.get(key).length + n.unknown.length) + " 个前置未解决";
        if (n.unknown.length)
            return n.unknown.length + " 个前置状态未知，需核实原单";
        if (n.openBlockerIids.length)
            return "仍需完成 " + n.openBlockerIids.length + " 个前置";
        const after = "完成后，";
        if (sim.ready.length)
            return after + sim.ready.map(code).join("、") + " 可开始";
        if (sim.freed.length) {
            const first = sim.freed[0];
            const reason = get(first).human
                ? "仍待决策"
                : sim.reasons
                    .get(first)
                    .join("，")
                    .replace(/(\d+) 个未关闭后代/g, "$1 个下级事项未完成");
            return (after +
                sim.freed.map(code).join("、") +
                " 解除阻塞" +
                (reason ? "，" + (sim.freed.length > 1 ? code(first) + " " : "") + reason : ""));
        }
        if (sim.downstream.length)
            return after + "下游仍需其他前置";
        return n.ready ? "可开始，没有未关闭的下游" : n.human ? "待决策，没有未关闭的下游" : "没有未关闭的直接依赖";
    }
    function columnTitle(n, sim, label, list) {
        const all = label === "间接影响"
            ? sim.downstream.filter((k) => !sim.direct.includes(k))
            : label === "直接影响"
                ? sim.direct
                : label === "直接前置"
                    ? n.openBlockerIids
                    : list;
        const omitted = all.filter((k) => !list.includes(k));
        if (!omitted.length)
            return list.length === 1 && ["当前事项", "路径起点", "路径终点"].includes(label)
                ? label
                : label + ' <span class="wg-count">· ' + list.length + "</span>";
        return (label +
            ' <span class="wg-total">' +
            all.length +
            " · 已显示 " +
            list.length +
            '</span><span class="wg-ratio">' +
            list.length +
            " / " +
            all.length +
            "</span>" +
            (omitted.length === 1 ? " " + focus(omitted[0], "聚焦 " + code(omitted[0])) : ""));
    }
    function render() {
        observer.disconnect();
        if (!key) {
            root.innerHTML =
                '<div class="wg-empty">没有匹配的事项。' + button("data-clear", "清除筛选", "wg-link") + "</div>";
            return;
        }
        const n = get(key), graph = edgesFor(n), sim = graph.sim;
        trial = simulate(index, selected);
        draw = graph.draw;
        const hidden = sim.downstream.filter((k) => !graph.groups.some((g) => g[1].includes(k)));
        const extra = sim.edges.length - draw.filter((e) => e[1] !== key).length;
        const count = Math.max(n.openBlockerIids.filter(id => index.has(id)).length, n.openBlockingIids.filter(id => index.has(id)).length);
        const history = n.blockedBy.filter((k) => get(k).status === "closed");
        const inputs = n.edges.filter((e) => e.to === key && e.kind === "blocks" && n.openBlockerIids.includes(e.from));
        const links = inputs.length > 0 && inputs.length <= 3 && inputs.length === n.openBlockerIids.length
            ? sourceNote(inputs)
            : "";
        const sources = [
            ...new Map([...n.edges, ...sim.edges].map((e) => [e.kind + e.from + "-" + e.to, e])).values(),
        ];
        const best = shortcuts;
        const shortcut = code;
        const controls = [
            best?.[1] && best[0] !== key ? focus(best[0], shortcut(best[0]) + " 可推进 " + best[1] + " 项") : "",
            top?.impact && top.iid !== key ? focus(top.iid, shortcut(top.iid) + " 影响 " + top.impact + " 项") : "",
            many && many.openBlockerIids.length > 1 && many.iid !== key
                ? focus(many.iid, (n.map && n.map === many.map ? "同目标 " : "") +
                    shortcut(many.iid) +
                    " 等待 " +
                    many.openBlockerIids.length +
                    " 个前置")
                : "",
        ];
        const unknown = n.unknown
            .map((u) => `<div class="wg-warning">前置未收录 · ${u.reason === "cross-project" ? "跨仓 " + esc(u.projectLocator) : "本仓"} #${esc(u.displayNumber)} · 状态未知</div>`)
            .join("");
        root.innerHTML = `<div class="wg-head">
        <div class="wg-navigate">${previous.length ? button("data-back", "← 返回", "wg-link") : ""}<strong>依赖星图</strong>${button("data-map", "项目全景", "wg-link")}
        <div class="wg-find">${glyph("search")}<input type="text" placeholder="定位编号或标题" aria-label="在星图定位事项"><div class="wg-results" hidden></div></div></div>
        ${controls.some(Boolean) ? '<div class="wg-links"><span>切换焦点</span>' + controls.join("") + "</div>" : ""}
      </div>
      <div class="wg-deck"><div class="wg-report"><div class="wg-heading"><span>${esc(display(key))}${outside(key) ? " · 筛选外" : ""}</span>
      ${open(key, title(key))}</div>
      <div class="wg-bar"><div class="wg-decision"><span>${esc(decision(n, sim)).replaceAll("，", "，</span><span>")}</span></div>
      <div>${button("data-handoff", "交接", "wg-link")} ${n.status === "open" ? toggle(key) : ""}</div></div>
      ${links ? '<div class="wg-source">' + links + "</div>" : ""}
      ${unknown}${n.conflicts.map((c) => '<div class="wg-warning">' + esc(c.message) + "</div>").join("")}
      ${partial ? '<div class="wg-source">当前仅载入焦点附近的关系，推演只统计已载入事项。可输入编号切换焦点。</div>' : ""}
      ${analysis()}</div>
      <div class="wg-plane">
        <div class="wg-facts"><span>${trial.selected.length ? "原始关系　" : ""}<b>前置 ${n.openBlockerIids.length}</b>${n.unknown.length ? " · 未知 " + n.unknown.length : ""}　<b>影响 ${sim.downstream.length} 项</b>${sim.downstream.length ? "　直接 " + sim.direct.length + " · 间接 " + (sim.downstream.length - sim.direct.length) : ""}</span>
        <span class="wg-key"><i></i> 阻塞${draw.some(([a, b]) => selected.includes(a) || selected.includes(b)) ? '<i class="wg-ok"></i> 已满足' : ""}</span></div>
        ${count > 3 && routeIndex < 0 ? `<div class="wg-pager">${n.openBlockerIids.length > 3 ? "前置" : "直接影响"} · ${offset + 1}–${Math.min(offset + 3, count)} / ${count}　${button("data-page", "换一组 →", "wg-link")}</div>` : ""}
        <div class="wg-flow ${graph.groups.length > 3 ? "wg-long wg-size-" + graph.groups.length : ""}" style="--cols:${graph.groups.length}">
          <svg aria-label="箭头从前置指向受阻事项"></svg>
          ${graph.groups.map(([label, list]) => `<section class="wg-col"><div class="wg-label">${columnTitle(n, sim, label, list)}</div><div class="wg-stack">${list.map(node).join("")}</div></section>`).join("")}
        </div>
        <div class="wg-foot"><span>${extra > 0 ? (routeIndex >= 0 ? "所选路径 · " : "分支简图 · ") + extra + " 条依赖未画出" : ""}${hidden.length
            ? "　另 " +
                hidden.length +
                " 项 · " +
                hidden
                    .slice(0, 24)
                    .map((k) => focus(k, "聚焦 " + code(k)))
                    .join("、")
            : ""}${history.length ? (extra > 0 || hidden.length ? "　" : "") + "已关闭前置 " + history.map((k) => open(k)).join("、") : ""}</span>
          ${button("data-proof", proof ? "收起依据" : glyph("book") + "关系依据", "wg-link")}</div>
      </div></div>
      ${proof ? '<div class="wg-proof">' + sources.map((e) => `<div>${[e.from, e.to].some((k) => get(k).status === "closed") ? "历史 · " : ""}${open(e.from)} ${{ blocks: "→", parent: "包含", relates: "关联" }[e.kind]} ${open(e.to)}　${esc(e.evidence)}</div>`).join("") + "</div>" : ""}
      ${routes(sim)}${explore()}`;
        const canvas = root.querySelector(".wg-flow");
        observer.observe(canvas);
        wire();
    }
    const display = code;
    const undo = [];
    let routeIndex = -1, paths = [], routeTarget, detail = false;
    function pathsTo(k) {
        // Keep only branches which reach the destination. Bound work for cyclic or very dense snapshots.
        const reaches = new Set([k]);
        for (const id of reaches)
            for (const upstream of get(id).openBlockerIids)
                if (index.has(upstream))
                    reaches.add(upstream);
        const result = [], queue = [[key]];
        for (let i = 0; i < queue.length && result.length < 40; i++) {
            const path = queue[i], id = path.at(-1);
            if (id === k)
                result.push(path);
            else
                for (const next of get(id).openBlockingIids) {
                    if (queue.length >= 4096 || path.length >= 100)
                        break;
                    if (reaches.has(next) && !path.includes(next))
                        queue.push([...path, next]);
                }
        }
        return result;
    }
    function routes(sim) {
        if (!sim.downstream.length)
            return "";
        const targets = sim.downstream
            .slice(0, 60)
            .map((k) => button('data-target="' + k + '"', code(k), k === target ? "wg-on" : "", "追踪至 " + code(k) + " " + get(k).title))
            .join("");
        const via = paths.slice(0, 2).map((path) => path.at(-2));
        const sources = routeTarget
            ? sim.edges.filter((e) => e.to === routeTarget &&
                (routeIndex >= 0 ? paths[routeIndex].at(-2) === e.from : via.includes(e.from)))
            : [];
        const why = sourceNote(sources);
        return `<div class="wg-routes">
        ${routeTarget
            ? `<div class="wg-route-list"><strong>到 ${code(routeTarget)} 的 ${paths.length === 40 ? "前 " : ""}${paths.length} 条路径</strong>
          ${paths
                .slice(0, target ? undefined : 2)
                .map((path, i) => button('data-route="' + i + '" aria-pressed="' + (i === routeIndex) + '"', path.map(code).join(" → "), i === routeIndex ? "wg-on" : ""))
                .join("")}
          ${!target && paths.length > 2 ? button("data-expand", "全部 " + paths.length + " 条", "wg-link") : ""}
          ${target ? button("data-overview", "返回全貌", "wg-link") : ""}</div>
          ${why ? '<div class="wg-line">' + why + "</div>" : ""}`
            : ""}
        <div class="wg-chips"><strong>追踪至</strong> ${targets}${sim.downstream.length > 60 ? "（显示前 60 项，可在星图中搜索其余事项）" : ""}</div></div>`;
    }
    function analysis() {
        if (!selected.length)
            return "";
        const sim = trial;
        const previousSim = simulate(index, undo.at(-1) ?? []);
        const last = selected.at(-1);
        const undoLabel = undo.length ? "撤销上一步" : "撤销 " + code(last);
        const undoHint = undo.length ? "撤销上一步推演操作" : undoLabel + " · 移除最后一项 " + ref(last);
        const added = sim.freed.filter((k) => !previousSim.freed.includes(k));
        const result = (k) => {
            const remaining = sim.remaining.get(k) || [];
            const why = sim.reasons.get(k) ?? [];
            const missing = remaining.map((i) => !index.has(i) ? focus(i) : button('data-toggle="' + i + '"', code(i) + '<span aria-hidden="true">+</span>', "wg-add", "加入推演 · 假如完成 " + display(i) + " " + get(i).title));
            const reasons = [
                ...(missing.length ? ["仍受阻于 " + missing.join(" ")] : []),
                ...why.slice(missing.length ? 1 : 0).map(esc),
            ].join(" · ");
            return `<div class="wg-row">${focus(k, code(k))} ${sim.freed.includes(k) ? (undo.length && added.includes(k) ? "本次解除阻塞 · " : "解除阻塞 · ") : ""}${sim.ready.includes(k) ? "现在可开始" : reasons}</div>`;
        };
        const rows = Array.from(new Set([...sim.freed, ...sim.ready, ...sim.still]));
        return `<div class="wg-trial" aria-live="polite">
        <div class="wg-trialhead"><strong>${esc(repo.split("/").at(-1))} · 已选</strong>
          ${sim.selected.length ? sim.selected.map((k) => button('data-toggle="' + k + '"', code(k) + " ×", "wg-add", "移除 " + display(k))).join("") : "本仓未选"}
          <span>推演不改原单</span> <div class="wg-edit">${button("data-undo", glyph("undo") + undoLabel, "wg-link", undoHint)} ${button("data-reset", "重置全部", "wg-link", "重置全部推演")}</div></div>
        <div class="wg-summary"><b>解除阻塞 <em>${sim.freed.length}</em></b><b>现在可开始 <em>${sim.ready.length}</em></b><b>仍受阻 <em>${sim.still.length}</em></b>
          </div>
        <div class="wg-breakdown">${undo.length && added.length && added.some((k) => !rows.slice(0, 2).includes(k)) ? "<span>本次解除 " + added.map(code).join("、") + "</span>" : ""}${rows.length
            ? rows
                .slice(0, detail ? undefined : 2)
                .map(result)
                .join("")
            : sim.selected.length
                ? "未解除其他事项的阻塞"
                : ""}
        </div>
        ${rows.length > 2 ? button('data-detail aria-expanded="' + detail + '"', detail ? "收起明细" : "全部 " + rows.length + " 项及原因", "wg-link") : ""}
      </div>`;
    }
    function explore() {
        const roots = items.filter((x) => x.impact && !x.openBlockerIids.length);
        const chains = roots
            .filter((x) => x.iid !== key)
            .sort((a, b) => b.impact - a.impact)
            .slice(0, 12);
        return chains.length
            ? `<details class="wg-more"><summary>其他阻塞链路 · ${chains.length === 12 ? "按影响列出前 12 条" : chains.length + " 条"}</summary>
        ${chains.map((x) => focus(x.iid, display(x.iid) + " · 影响 " + x.impact + " 项　" + title(x.iid))).join("")}</details>`
            : "";
    }
    function search(input) {
        const q = input.value.trim().toLowerCase();
        const results = root.querySelector(".wg-results");
        const matches = (q
            ? pool.filter((n) => /^#?\d+$/.test(q) ? n.iid === +q.replace("#", "") : n.title.toLowerCase().includes(q))
            : items).slice(0, 24);
        const id = Number(q.replace(/^#/, ""));
        const elsewhere = partial && /^#?\d+$/.test(q) && Number.isSafeInteger(id) && id > 0;
        results.innerHTML =
            matches.map((n) => focus(n.iid, esc(display(n.iid)) + "　" + title(n.iid))).join("") ||
                (elsewhere ? focus(id, "查询 " + code(id)) : partial ? "请用顶部搜索框查找其他标题" : "没有匹配项");
        results.hidden = false;
    }
    root.oninput = (e) => {
        if (e.target instanceof HTMLInputElement)
            search(e.target);
    };
    root.addEventListener("focusin", (e) => {
        if (e.target instanceof HTMLInputElement)
            search(e.target);
    });
    root.addEventListener("focusout", (e) => {
        if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest(".wg-find")))
            root.querySelector(".wg-results")?.setAttribute("hidden", "");
    });
    root.onkeydown = (e) => {
        if (e.key === "Escape")
            root.querySelector(".wg-results")?.setAttribute("hidden", "");
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            e.stopPropagation();
            root.querySelector(".wg-results button")?.click();
        }
    };
    root.onclick = (e) => {
        const el = e.target instanceof Element ? e.target.closest("button") : null;
        if (!el)
            return;
        const d = el.dataset;
        if ("map" in d)
            return showMap();
        if (d.open)
            return ctx.openReader(Number(d.open));
        if ("handoff" in d)
            return ctx.openReader(key, { tab: "prompt" });
        if ("clear" in d)
            return document.getElementById("clearFiltersBtn")?.click();
        if (d.focus || "back" in d) {
            if (Number(d.focus) === key && el.classList.contains("wg-card"))
                return ctx.openReader(key);
            if (Number(d.focus) === key) {
                root.querySelector(".wg-heading button")?.focus();
                return;
            }
            if (partial && d.focus) {
                state.starFocusIid = state.activeStarIid = Number(d.focus);
                ctx.save();
                ctx.persistHistory();
                return void ctx.refreshWorkspace();
            }
            if (d.focus) {
                previous.push({ key, proof, target, routeIndex, offset });
                key = Number(d.focus);
                proof = false;
                target = null;
                routeIndex = -1;
                offset = 0;
            }
            else
                ({ key, proof, target, routeIndex, offset } = previous.pop());
            state.starFocusIid = state.activeStarIid = key;
        }
        else if ("proof" in d)
            proof = !proof;
        else if ("page" in d)
            offset =
                offset + 3 < Math.max(get(key).openBlockerIids.filter(id => index.has(id)).length, get(key).openBlockingIids.filter(id => index.has(id)).length)
                    ? offset + 3
                    : 0;
        else if ("detail" in d)
            detail = !detail;
        else if ("overview" in d) {
            target = null;
            routeIndex = -1;
        }
        else if (d.target) {
            target = Number(d.target);
            routeIndex = -1;
        }
        else if ("expand" in d)
            target = routeTarget ?? null;
        else if (d.route) {
            target = routeTarget ?? null;
            routeIndex = Number(d.route);
        }
        else if (d.toggle || "undo" in d || "reset" in d) {
            if ("undo" in d)
                selected = undo.pop() || selected.slice(0, -1);
            else {
                undo.push(selected);
                const id = Number(d.toggle);
                selected =
                    "reset" in d ? [] : selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id];
                if (!selected.length)
                    undo.length = 0;
            }
            state.starSelection = [...selected];
        }
        ctx.save();
        ctx.persistHistory();
        render();
        if (e.detail === 0) {
            const attr = el.getAttributeNames().find((a) => a.startsWith("data-"));
            const same = attr &&
                root.querySelector("[" + attr + '="' + CSS.escape(el.getAttribute(attr) ?? "") + '"]');
            const restored = d.focus || "back" in d ? root.querySelector(".wg-heading button") : same;
            (restored ||
                root.querySelector(".wg-bar [data-toggle]") ||
                root.querySelector(".wg-heading button"))?.focus();
        }
    };
    render();
    return () => observer.disconnect();
}
