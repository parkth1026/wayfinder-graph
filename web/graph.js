import { safe } from "./dom.js";
const NODE_W = 184;
const NODE_H = 100;
const SLOT_W = NODE_W + 36;
const LANE_PITCH = NODE_H + 40;
const PADDING = 24;
export function zoomCamera(camera, nextZoom, point) {
    const z = Math.max(0.25, Math.min(3, nextZoom));
    const ratio = z / camera.z;
    return {
        x: point.x - (point.x - camera.x) * ratio,
        y: point.y - (point.y - camera.y) * ratio,
        z,
    };
}
export function fitCamera(width, height, viewportWidth, viewportHeight) {
    const z = Math.max(0.25, Math.min(1, (viewportWidth - 40) / width, (viewportHeight - 40) / height));
    return { x: (viewportWidth - width * z) / 2, y: (viewportHeight - height * z) / 2, z };
}
/** 分层：blocks 深度松弛（环安全）。返回 iid → layer。 */
function layeredDepth(nodes, edges) {
    const depth = new Map(nodes.map((n) => [n.iid, 0]));
    const blockersOf = new Map();
    for (const edge of edges) {
        if (edge.kind !== "blocks")
            continue;
        if (!blockersOf.has(edge.to))
            blockersOf.set(edge.to, []);
        blockersOf.get(edge.to)?.push(edge.from);
    }
    for (let round = 0; round < 64; round += 1) {
        let changed = false;
        for (const node of nodes) {
            for (const blocker of blockersOf.get(node.iid) ?? []) {
                if (!depth.has(blocker))
                    continue;
                const next = (depth.get(blocker) ?? 0) + 1;
                if (next > (depth.get(node.iid) ?? 0) && next <= nodes.length) {
                    depth.set(node.iid, next);
                    changed = true;
                }
            }
        }
        if (!changed)
            break;
    }
    return depth;
}
function layout(nodes, edges, isMap) {
    const depth = layeredDepth(nodes, edges);
    const lanes = [];
    const put = (node, lane) => {
        const index = Math.max(0, lane);
        (lanes[index] ??= []).push(node);
    };
    for (const node of nodes) {
        if (isMap && node.external) {
            // 外部 blocker：放到被阻塞子项的上一层，卡片带“外部依赖”标签。
            const blockedLanes = edges
                .filter((e) => e.kind === "blocks" && e.from === node.iid)
                .map((e) => depth.get(e.to) ?? 0);
            const lane = Math.max(0, Math.min(...blockedLanes, Number.MAX_SAFE_INTEGER) - 1);
            put(node, Number.isFinite(lane) ? lane : 0);
        }
        else {
            put(node, depth.get(node.iid) ?? 0);
        }
    }
    const compact = lanes
        .map((lane) => lane ?? [])
        .filter((lane) => Boolean(lane));
    if (!compact.length)
        compact.push([]);
    const maxCount = Math.max(1, ...compact.map((lane) => lane.length));
    const width = Math.max(640, maxCount * SLOT_W + PADDING * 2);
    const height = PADDING + compact.length * LANE_PITCH + PADDING;
    const positions = new Map();
    compact.forEach((lane, laneIndex) => {
        const ordered = [...lane].sort((a, b) => a.iid - b.iid);
        ordered.forEach((node, slot) => {
            const laneWidth = ordered.length * SLOT_W;
            const origin = Math.max(PADDING, (width - laneWidth) / 2);
            positions.set(node.iid, { x: origin + slot * SLOT_W, y: PADDING + laneIndex * LANE_PITCH });
        });
    });
    return { width, height, positions };
}
/** staleIids：关系尚未后台复验的节点（B2 节点级标注——「还没验」≠「这条边不存在」，虚化区分）。 */
export function renderGraph(ctx, graphData, matchIds, filtersActive, staleIids = new Set()) {
    const { state } = ctx;
    const root = ctx.dom.mainContent;
    if (!root)
        return;
    const focus = graphData.focus;
    const nodes = graphData.nodes;
    const edges = graphData.edges;
    const hitIds = filtersActive ? matchIds : null;
    const contextCount = hitIds ? nodes.filter((n) => !hitIds.has(n.iid)).length : 0;
    const area = document.createElement("div");
    area.className = "graph-area";
    const heading = document.createElement("div");
    heading.className = "graph-heading row between";
    heading.innerHTML =
        `<span><b>#${safe(focus.iid)} ${safe(focus.title)}</b><br><span class="muted">${nodes.length} 个关系节点` +
            `${hitIds ? ` · ${contextCount} 个补充上下文` : ""} · 未因筛选删掉依赖</span></span>`;
    const readButton = document.createElement("button");
    readButton.className = "quiet small";
    readButton.textContent = "阅读焦点";
    readButton.onclick = () => ctx.openReader(focus.iid);
    // 关系复验角标（B2/B6，mock ⑥）：stale 计数来自响应 links 段；受阻态来自 SSE links-reconcile-blocked。
    const links = graphData.links;
    if (links && (links.staleCount > 0 || ctx.linksBlocked)) {
        const badge = document.createElement("span");
        badge.id = "linksBadge";
        if (ctx.linksBlocked) {
            badge.className = "links-badge blocked";
            badge.textContent = "复验受阻 · 稍后重试";
        }
        else {
            badge.className = "links-badge";
            badge.textContent = links.truncated
                ? `关系复验中 · 剩 64+ 条`
                : `关系复验中 · 剩 ${links.staleCount} 条`;
        }
        badge.title = "图按本地快照即时渲染；过期关系由后台复验（虚化节点=尚未验证，缺边≠无边）";
        heading.append(badge);
    }
    heading.append(readButton);
    area.append(heading);
    if (!graphData.scope?.complete) {
        const warning = document.createElement("div");
        warning.className = "notice small";
        warning.textContent = `范围尚未完整：${(graphData.scope?.unresolved ?? []).map((x) => `#${x.iid} ${x.reason}`).join("；")} ${(graphData.scope?.externalRelations ?? []).map((x) => `跨项目 ${x.projectId} #${x.iid} ${x.title ?? ""}（来源见阅读器）`).join("；")}`;
        area.append(warning);
    }
    const scroll = document.createElement("div");
    scroll.className = "graph-scroll";
    const frame = document.createElement("div");
    frame.className = "graph-frame";
    const inner = document.createElement("div");
    inner.className = "graph-inner";
    frame.append(inner);
    scroll.append(frame);
    area.append(scroll);
    const legend = document.createElement("div");
    legend.className = "legend hidden";
    legend.id = "graphLegend";
    legend.innerHTML =
        "<span>红色箭头：阻塞 → 被阻塞</span><span>绿色虚线：无向关联</span><span>虚线卡片：查询外的关系上下文</span><span>虚化卡片：关系尚未复验（缺边≠无边）</span><span>归属见卡片Map标签</span>";
    area.append(legend);
    const tools = document.createElement("div");
    tools.className = "graph-tools row between";
    const returnButton = document.createElement("button");
    returnButton.textContent = "返回列表";
    returnButton.onclick = () => ctx.navigate("list");
    const toolRight = document.createElement("div");
    toolRight.className = "row";
    const legendButton = document.createElement("button");
    legendButton.textContent = "图例";
    legendButton.onclick = () => legend.classList.toggle("hidden");
    const fitButton = document.createElement("button");
    fitButton.textContent = "适配全图";
    const minusButton = document.createElement("button");
    minusButton.id = "graphMinus";
    minusButton.setAttribute("aria-label", "缩小图");
    minusButton.textContent = "−";
    const zoomLabel = document.createElement("span");
    zoomLabel.id = "graphZoom";
    const plusButton = document.createElement("button");
    plusButton.id = "graphPlus";
    plusButton.setAttribute("aria-label", "放大图");
    plusButton.textContent = "＋";
    const resetButton = document.createElement("button");
    resetButton.className = "small";
    resetButton.title = "画布恢复100%并居中，不改变整体界面缩放";
    resetButton.textContent = "100%";
    toolRight.append(legendButton, fitButton, minusButton, zoomLabel, plusButton, resetButton);
    tools.append(returnButton, toolRight);
    const note = document.createElement("div");
    note.className = "small muted";
    note.textContent = "滚轮缩放 · 空白拖动平移 · 空格/中键拖动 · 0适配";
    tools.append(note);
    area.append(tools);
    root.replaceChildren(area);
    if (!nodes.length) {
        inner.innerHTML = '<p class="muted">这个焦点尚无已知关系节点。</p>';
        return;
    }
    const board = layout(nodes, edges, focus.isMap);
    inner.style.width = `${board.width}px`;
    inner.style.height = `${board.height}px`;
    let svg = `<svg aria-hidden="true" style="position:absolute;inset:0" width="${board.width}" height="${board.height}">` +
        '<defs><marker id="gArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8" fill="#ffa3ad"/></marker></defs>';
    for (const edge of edges) {
        const s = board.positions.get(edge.from);
        const t = board.positions.get(edge.to);
        if (!s || !t)
            continue;
        if (edge.kind === "relates") {
            svg += `<line x1="${s.x + NODE_W / 2}" y1="${s.y + NODE_H / 2}" x2="${t.x + NODE_W / 2}" y2="${t.y + NODE_H / 2}" stroke="#8edaba" stroke-dasharray="5 5"/>`;
        }
        else {
            const sx = s.x + NODE_W / 2;
            const sy = s.y + NODE_H;
            const tx = t.x + NODE_W / 2;
            const ty = t.y;
            const mid = sy <= ty ? (sy + ty) / 2 : Math.max(sy, ty) + LANE_PITCH / 2;
            svg += `<path d="M${sx} ${sy}V${mid}H${tx}V${ty}" stroke="#ffa3ad" fill="none" stroke-width="2" marker-end="url(#gArrow)"/>`;
        }
    }
    inner.innerHTML = svg + "</svg>";
    for (const node of nodes) {
        const position = board.positions.get(node.iid);
        if (!position)
            continue;
        const card = document.createElement("button");
        card.dataset.iid = String(node.iid);
        card.dataset.external = String(node.external ?? false);
        card.className =
            "graph-node" +
                (node.iid === state.selected ? " focus" : "") +
                (hitIds ? (hitIds.has(node.iid) ? " hit" : " context") : "") +
                (staleIids.has(node.iid) ? " stale-link" : "");
        if (staleIids.has(node.iid))
            card.title = "关系尚未复验（后台补齐中；缺边≠无边）";
        card.style.left = `${position.x}px`;
        card.style.top = `${position.y}px`;
        card.innerHTML =
            `<span class="small muted">#${node.iid} · ${node.state === "closed" ? "已关闭" : "未关闭"}</span>` +
                `<strong>${safe(node.title)}</strong>` +
                `<span class="small muted">${node.mapIid ? `Map #${node.mapIid}` : "无所属Map"}` +
                (focus.isMap && node.external ? " · 外部依赖" : "") +
                `</span>`;
        card.onclick = () => ctx.openReader(node.iid);
        inner.append(card);
    }
    mountCamera(ctx, {
        scroll,
        inner,
        fitButton,
        minusButton,
        plusButton,
        resetButton,
        zoomLabel,
        width: board.width,
        height: board.height,
        key: `${state.projectId}:${focus.iid}`,
    });
}
function mountCamera(ctx, refs) {
    const { scroll, inner, fitButton, minusButton, plusButton, resetButton, zoomLabel, width, height, key, } = refs;
    const { state } = ctx;
    scroll.classList.add("camera");
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "group");
    scroll.setAttribute("aria-label", "关系画布：滚轮缩放，拖动空白平移；空格加拖动或中键平移；加减缩放，0适配");
    state.cameras ??= {};
    let camera = state.cameras[key] || fitCamera(width, height, scroll.clientWidth, scroll.clientHeight);
    let drag = null;
    let space = false;
    let suppressClick = false;
    const center = () => ({ x: scroll.clientWidth / 2, y: scroll.clientHeight / 2 });
    const point = (event) => {
        const rect = scroll.getBoundingClientRect();
        return {
            x: ((event.clientX - rect.left) * scroll.clientWidth) / rect.width,
            y: ((event.clientY - rect.top) * scroll.clientHeight) / rect.height,
        };
    };
    const paint = () => {
        inner.style.transform = `translate(${camera.x}px,${camera.y}px) scale(${camera.z})`;
        zoomLabel.textContent = `画布 ${Math.round(camera.z * 100)}%`;
        state.cameras[key] = { ...camera };
        ctx.save();
        ctx.persistHistory();
    };
    const zoom = (value, p = center()) => {
        camera = zoomCamera(camera, value, p);
        paint();
    };
    const fit = () => {
        camera = fitCamera(width, height, scroll.clientWidth, scroll.clientHeight);
        paint();
    };
    fitButton.onclick = fit;
    minusButton.onclick = () => zoom(camera.z / 1.2);
    plusButton.onclick = () => zoom(camera.z * 1.2);
    resetButton.onclick = () => {
        camera = { x: (scroll.clientWidth - width) / 2, y: (scroll.clientHeight - height) / 2, z: 1 };
        paint();
    };
    scroll.addEventListener("wheel", (event) => {
        event.preventDefault();
        if (event.shiftKey) {
            camera.x -= event.deltaX || event.deltaY;
            paint();
            return;
        }
        const pixels = event.deltaY *
            (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1);
        zoom(camera.z * Math.exp(-Math.max(-240, Math.min(240, pixels)) * 0.0025), point(event));
    }, { passive: false });
    scroll.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 && event.button !== 1)
            return;
        const target = event.target instanceof Element ? event.target : null;
        if (event.button === 0 && !space && target?.closest("button,a,input"))
            return;
        event.preventDefault();
        scroll.focus({ preventScroll: true });
        drag = { id: event.pointerId, start: point(event), origin: { ...camera }, moved: false };
        scroll.setPointerCapture(event.pointerId);
        scroll.classList.add("dragging");
    }, true);
    scroll.addEventListener("pointermove", (event) => {
        if (!drag || drag.id !== event.pointerId)
            return;
        const p = point(event);
        const dx = p.x - drag.start.x;
        const dy = p.y - drag.start.y;
        drag.moved ||= Math.hypot(dx, dy) > 3;
        camera = { ...camera, x: drag.origin.x + dx, y: drag.origin.y + dy };
        paint();
    });
    const stop = (event) => {
        if (!drag || drag.id !== event.pointerId)
            return;
        suppressClick = drag.moved;
        drag = null;
        scroll.classList.remove("dragging");
        if (scroll.hasPointerCapture(event.pointerId))
            scroll.releasePointerCapture(event.pointerId);
        setTimeout(() => (suppressClick = false), 0);
    };
    scroll.addEventListener("pointerup", stop);
    scroll.addEventListener("pointercancel", stop);
    scroll.addEventListener("lostpointercapture", () => {
        drag = null;
        scroll.classList.remove("dragging");
    });
    scroll.addEventListener("click", (event) => {
        if (suppressClick) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);
    scroll.addEventListener("auxclick", (event) => {
        if (event.button === 1)
            event.preventDefault();
    });
    scroll.addEventListener("keydown", (event) => {
        if (event.code === "Space") {
            space = true;
            event.preventDefault();
            return;
        }
        if (event.target !== scroll)
            return;
        if (["+", "=", "-", "0", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            if (event.key === "0")
                fit();
            else if (event.key === "+" || event.key === "=")
                zoom(camera.z * 1.2);
            else if (event.key === "-")
                zoom(camera.z / 1.2);
            else {
                camera.x += event.key === "ArrowLeft" ? 40 : event.key === "ArrowRight" ? -40 : 0;
                camera.y += event.key === "ArrowUp" ? 40 : event.key === "ArrowDown" ? -40 : 0;
                paint();
            }
        }
    });
    scroll.addEventListener("keyup", (event) => {
        if (event.code === "Space") {
            space = false;
            event.preventDefault();
        }
    });
    scroll.addEventListener("blur", () => (space = false));
    paint();
    requestAnimationFrame(() => {
        camera = state.cameras[key] || camera;
        paint();
    });
}
