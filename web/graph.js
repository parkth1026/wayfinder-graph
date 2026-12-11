// 项目级关系星图（Graph，ADR-0001）：与 Billboard 同级共享筛选集合，默认显示未关闭 Issue。
// wayfinder:map 固定渲染为亮金色菱形（◆），支持缩放、平移、点星预览原文，以及逐层关闭后精确恢复缩放/平移/高亮焦点。
import { classifyTagVisual, createTagBadge, safe } from "./dom.js";
function clampZoom(z) {
    return Math.max(0.25, Math.min(3.5, Math.round(z * 10000) / 10000));
}
/** 零依赖确定性星座布局：连通分量聚类 + 有向层级偏置 + 固定迭代弹簧排斥，同输入永远同坐标。 */
export function computeConstellationLayout(nodes, edges) {
    const positions = new Map();
    if (nodes.length === 0) {
        return { positions, bounds: { minX: -200, minY: -150, maxX: 200, maxY: 150 } };
    }
    const sortedNodes = [...nodes].sort((a, b) => a.iid - b.iid);
    const idSet = new Set(sortedNodes.map((n) => n.iid));
    const adj = new Map();
    const inDegree = new Map();
    for (const n of sortedNodes) {
        adj.set(n.iid, []);
        inDegree.set(n.iid, 0);
    }
    const validEdges = edges.filter((e) => idSet.has(e.from) && idSet.has(e.to) && e.from !== e.to);
    for (const e of validEdges) {
        adj.get(e.from).push(e.to);
        adj.get(e.to).push(e.from);
        if (e.directional) {
            inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
        }
    }
    // 提取连通分量（大簇优先，同规模按最小 iid 排序）
    const visited = new Set();
    const connectedComponents = [];
    const isolated = [];
    for (const n of sortedNodes) {
        if (visited.has(n.iid))
            continue;
        const neighbors = adj.get(n.iid);
        if (neighbors.length === 0) {
            visited.add(n.iid);
            isolated.push(n.iid);
            continue;
        }
        const comp = [];
        const queue = [n.iid];
        visited.add(n.iid);
        while (queue.length > 0) {
            const cur = queue.shift();
            comp.push(cur);
            const nexts = [...(adj.get(cur) ?? [])].sort((a, b) => a - b);
            for (const nx of nexts) {
                if (!visited.has(nx)) {
                    visited.add(nx);
                    queue.push(nx);
                }
            }
        }
        comp.sort((a, b) => a - b);
        connectedComponents.push(comp);
    }
    connectedComponents.sort((a, b) => b.length - a.length || a[0] - b[0]);
    const nodeById = new Map(sortedNodes.map((n) => [n.iid, n]));
    let cursorX = 0;
    let cursorY = 0;
    let rowHeight = 0;
    const maxRowWidth = Math.max(760, Math.ceil(Math.sqrt(sortedNodes.length)) * 165);
    // 为每个连通星团做确定性局部力导排布
    for (const comp of connectedComponents) {
        const count = comp.length;
        const radius = Math.max(95, Math.sqrt(count) * 62);
        const boxSize = radius * 2 + 120;
        if (cursorX > 0 && cursorX + boxSize > maxRowWidth) {
            cursorX = 0;
            cursorY += rowHeight + 80;
            rowHeight = 0;
        }
        const centerX = cursorX + boxSize / 2;
        const centerY = cursorY + boxSize / 2;
        const local = new Map();
        // 初始位置：Map 菱形或零入度枢纽靠近星团中心，其余按黄金角螺旋展开
        const goldenAngle = 2.399963229728653;
        const ranked = [...comp].sort((a, b) => {
            const na = nodeById.get(a);
            const nb = nodeById.get(b);
            if (na.isMapDiamond !== nb.isMapDiamond)
                return na.isMapDiamond ? -1 : 1;
            return (inDegree.get(a) ?? 0) - (inDegree.get(b) ?? 0) || a - b;
        });
        for (let i = 0; i < ranked.length; i += 1) {
            const id = ranked[i];
            if (i === 0 && count > 1) {
                local.set(id, { x: 0, y: 0 });
            }
            else {
                const r = Math.min(radius, 46 * Math.sqrt(i + 1));
                const theta = i * goldenAngle;
                local.set(id, {
                    x: Math.cos(theta) * r,
                    y: Math.sin(theta) * r,
                });
            }
        }
        const compSet = new Set(comp);
        const compEdges = validEdges.filter((e) => compSet.has(e.from) && compSet.has(e.to));
        // 固定 28 轮确定性弹簧松弛（防止节点重叠）
        const iterations = count <= 90 ? 28 : 14;
        for (let step = 0; step < iterations; step += 1) {
            const disp = new Map();
            for (const id of comp)
                disp.set(id, { x: 0, y: 0 });
            for (let i = 0; i < comp.length; i += 1) {
                const a = comp[i];
                const pa = local.get(a);
                const da = disp.get(a);
                for (let j = i + 1; j < comp.length; j += 1) {
                    const b = comp[j];
                    const pb = local.get(b);
                    const db = disp.get(b);
                    let dx = pa.x - pb.x;
                    let dy = pa.y - pb.y;
                    const distSq = dx * dx + dy * dy;
                    if (distSq < 1) {
                        dx = 1;
                        dy = ((a + b) % 2 === 0 ? 1 : -1) * 1;
                    }
                    const dist = Math.sqrt(Math.max(1, distSq));
                    if (dist < 130) {
                        const force = ((130 - dist) / dist) * 0.34;
                        const fx = dx * force;
                        const fy = dy * force;
                        da.x += fx;
                        da.y += fy;
                        db.x -= fx;
                        db.y -= fy;
                    }
                }
            }
            for (const e of compEdges) {
                const pa = local.get(e.from);
                const pb = local.get(e.to);
                const dx = pb.x - pa.x;
                const dy = pb.y - pa.y;
                const dist = Math.max(1, Math.hypot(dx, dy));
                const ideal = e.kind === "parent" ? 86 : 104;
                const pull = ((dist - ideal) / dist) * 0.12;
                const fx = dx * pull;
                const fy = dy * pull;
                disp.get(e.from).x += fx;
                disp.get(e.from).y += fy;
                disp.get(e.to).x -= fx;
                disp.get(e.to).y -= fy;
            }
            for (const id of comp) {
                const p = local.get(id);
                const d = disp.get(id);
                p.x = Math.max(-radius - 40, Math.min(radius + 40, p.x + Math.max(-18, Math.min(18, d.x))));
                p.y = Math.max(-radius - 40, Math.min(radius + 40, p.y + Math.max(-18, Math.min(18, d.y))));
            }
        }
        for (const id of comp) {
            const p = local.get(id);
            positions.set(id, {
                x: Math.round((centerX + p.x) * 10) / 10,
                y: Math.round((centerY + p.y) * 10) / 10,
            });
        }
        cursorX += boxSize + 64;
        rowHeight = Math.max(rowHeight, boxSize);
    }
    // 独立无连线星点排在底部星带
    if (isolated.length > 0) {
        const beltStartY = connectedComponents.length > 0 ? cursorY + rowHeight + 90 : 60;
        const cols = Math.max(4, Math.floor(maxRowWidth / 108));
        for (let i = 0; i < isolated.length; i += 1) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            positions.set(isolated[i], {
                x: 64 + col * 108 + (row % 2 === 1 ? 24 : 0),
                y: beltStartY + row * 68,
            });
        }
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of positions.values()) {
        if (p.x < minX)
            minX = p.x;
        if (p.y < minY)
            minY = p.y;
        if (p.x > maxX)
            maxX = p.x;
        if (p.y > maxY)
            maxY = p.y;
    }
    return {
        positions,
        bounds: {
            minX: minX - 70,
            minY: minY - 60,
            maxX: maxX + 70,
            maxY: maxY + 60,
        },
    };
}
function fitStarMapCamera(bounds, viewportWidth, viewportHeight) {
    const contentW = Math.max(240, bounds.maxX - bounds.minX);
    const contentH = Math.max(200, bounds.maxY - bounds.minY);
    const vw = Math.max(180, viewportWidth - 84);
    const vh = Math.max(140, viewportHeight - 84);
    const z = clampZoom(Math.min(1.25, Math.min(vw / contentW, vh / contentH)));
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    return {
        x: Math.round((viewportWidth / 2 - cx * z) * 100) / 100,
        y: Math.round((viewportHeight / 2 - cy * z) * 100) / 100,
        z,
    };
}
function resolveStarAccent(node) {
    if (node.isMapDiamond || node.wayfinderKind === "map")
        return "#d97706";
    if (node.wayfinderKind) {
        return classifyTagVisual(`wayfinder:${node.wayfinderKind}`).accentHex;
    }
    if (node.triageLabels.length > 0) {
        return classifyTagVisual(node.triageLabels[0]).accentHex;
    }
    return node.status === "closed" ? "#6e7781" : "#0969da";
}
export function renderProjectStarMap(ctx, data) {
    const root = ctx.dom.mainContent;
    if (!root)
        return;
    root.replaceChildren();
    const shell = document.createElement("div");
    shell.className = "star-map-shell";
    shell.dataset.testid = "project-star-map";
    if (data.nodes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "当前筛选条件下没有匹配的星图节点。";
        shell.append(empty);
        root.append(shell);
        return;
    }
    const layout = computeConstellationLayout(data.nodes, data.edges);
    const camKey = `${ctx.state.projectId ?? "default"}:starmap`;
    const toolbar = document.createElement("div");
    toolbar.className = "star-toolbar";
    const mapCount = data.nodes.filter((n) => n.isMapDiamond).length;
    const stats = document.createElement("span");
    stats.className = "star-stats small muted";
    stats.textContent = `星图 · ${data.nodes.length} 张单${mapCount ? `（◆ ${mapCount} Map）` : ""} · ${data.edges.length} 条关系`;
    const controls = document.createElement("div");
    controls.className = "star-controls";
    const zoomLabel = document.createElement("span");
    zoomLabel.id = "starZoomLabel";
    zoomLabel.className = "star-zoom-readout small";
    zoomLabel.dataset.testid = "star-zoom-label";
    const zoomOutBtn = document.createElement("button");
    zoomOutBtn.type = "button";
    zoomOutBtn.dataset.slot = "button";
    zoomOutBtn.dataset.starZoom = "out";
    zoomOutBtn.setAttribute("aria-label", "缩小星图");
    zoomOutBtn.textContent = "−";
    const zoomInBtn = document.createElement("button");
    zoomInBtn.type = "button";
    zoomInBtn.dataset.slot = "button";
    zoomInBtn.dataset.starZoom = "in";
    zoomInBtn.setAttribute("aria-label", "放大星图");
    zoomInBtn.textContent = "+";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.dataset.slot = "button";
    resetBtn.dataset.starZoom = "reset";
    resetBtn.textContent = "适配视图";
    controls.append(zoomOutBtn, zoomLabel, zoomInBtn, resetBtn);
    toolbar.append(stats, controls);
    const sky = document.createElement("div");
    sky.id = "starSky";
    sky.className = "star-sky graph-scroll";
    sky.tabIndex = 0;
    sky.setAttribute("role", "region");
    sky.setAttribute("aria-label", "项目关系星图");
    const stage = document.createElement("div");
    stage.id = "starStage";
    stage.className = "star-stage";
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "star-edges");
    svg.setAttribute("width", "4000");
    svg.setAttribute("height", "4000");
    svg.setAttribute("viewBox", "0 0 4000 4000");
    const defs = document.createElementNS(ns, "defs");
    const marker = document.createElementNS(ns, "marker");
    marker.setAttribute("id", "starArrowBlocks");
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "9");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto-start-reverse");
    const arrowPath = document.createElementNS(ns, "path");
    arrowPath.setAttribute("d", "M 0 1 L 10 5 L 0 9 z");
    arrowPath.setAttribute("fill", "currentColor");
    marker.append(arrowPath);
    defs.append(marker);
    svg.append(defs);
    const edgeElements = [];
    for (const edge of data.edges) {
        const pFrom = layout.positions.get(edge.from);
        const pTo = layout.positions.get(edge.to);
        if (!pFrom || !pTo)
            continue;
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", String(pFrom.x));
        line.setAttribute("y1", String(pFrom.y));
        line.setAttribute("x2", String(pTo.x));
        line.setAttribute("y2", String(pTo.y));
        line.setAttribute("class", `star-edge star-edge-${edge.kind}`);
        if (edge.kind === "blocks") {
            line.setAttribute("marker-end", "url(#starArrowBlocks)");
        }
        svg.append(line);
        edgeElements.push({ edge, line });
    }
    const nodesLayer = document.createElement("div");
    nodesLayer.className = "star-nodes";
    const hud = document.createElement("div");
    hud.id = "starHud";
    hud.className = "star-hud";
    hud.dataset.testid = "star-hud";
    const nodeById = new Map(data.nodes.map((n) => [n.iid, n]));
    const nodeButtons = new Map();
    let activeIid = ctx.state.activeStarIid != null && nodeById.has(ctx.state.activeStarIid)
        ? ctx.state.activeStarIid
        : ctx.state.selected != null && nodeById.has(ctx.state.selected)
            ? ctx.state.selected
            : data.nodes.find((n) => n.isMapDiamond)?.iid ?? data.nodes[0]?.iid ?? null;
    const updateHudAndHighlight = (targetIid) => {
        activeIid = targetIid;
        ctx.state.activeStarIid = targetIid;
        for (const [iid, btn] of nodeButtons) {
            const isActive = iid === targetIid;
            btn.dataset.active = isActive ? "true" : "false";
            btn.classList.toggle("is-active", isActive);
        }
        for (const { edge, line } of edgeElements) {
            const incident = targetIid != null && (edge.from === targetIid || edge.to === targetIid);
            line.classList.toggle("is-incident", incident);
        }
        if (targetIid == null || !nodeById.has(targetIid)) {
            hud.innerHTML = `<span class="small muted">点击任一星点预览 Issue 原文；滚轮或按钮缩放，拖拽平移画布。</span>`;
            return;
        }
        const node = nodeById.get(targetIid);
        hud.replaceChildren();
        const head = document.createElement("div");
        head.className = "star-hud-head";
        const numBtn = document.createElement("button");
        numBtn.type = "button";
        numBtn.dataset.slot = "button";
        numBtn.className = "star-hud-open";
        numBtn.dataset.hudOpen = String(node.iid);
        numBtn.textContent = `${node.isMapDiamond ? "◆ " : ""}#${node.iid} ${node.title}`;
        numBtn.onclick = () => {
            ctx.state.activeStarIid = node.iid;
            ctx.state.selected = node.iid;
            ctx.pointerMovedSinceStarLock = false;
            ctx.save();
            ctx.openReader(node.iid, {
                mode: "preview",
                returnFocusSelector: `.star-node[data-iid="${node.iid}"]`,
            });
        };
        head.append(numBtn);
        const meta = document.createElement("div");
        meta.className = "star-hud-meta";
        const st = document.createElement("span");
        st.className = `wf-status-pill is-${node.status}`;
        st.textContent = node.status === "closed" ? "closed" : "open";
        meta.append(st);
        if (node.openBlockerIids.length > 0) {
            const blk = document.createElement("span");
            blk.className = "wf-blocker-inline";
            blk.textContent = `blocked by ${node.openBlockerIids.map((id) => `#${id}`).join(", ")}`;
            meta.append(blk);
        }
        if (node.unknownBlockerCount > 0) {
            const unk = document.createElement("span");
            unk.className = "wf-blocker-unknown";
            unk.textContent = `blocked by 未收录/状态未知 ×${node.unknownBlockerCount}`;
            meta.append(unk);
        }
        if (node.openBlockingIids.length > 0) {
            const out = document.createElement("span");
            out.className = "wf-blocks-inline";
            out.textContent = `blocks ${node.openBlockingIids.map((id) => `#${id}`).join(", ")}`;
            meta.append(out);
        }
        for (const tag of node.tags) {
            meta.append(createTagBadge(tag));
        }
        hud.append(head, meta);
    };
    for (const node of data.nodes) {
        const pos = layout.positions.get(node.iid);
        if (!pos)
            continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.slot = "button";
        btn.className = `star-node graph-node${node.isMapDiamond ? " is-map-diamond" : ""}${node.status === "closed" ? " is-closed" : ""}`;
        btn.dataset.iid = String(node.iid);
        btn.dataset.status = node.status;
        btn.dataset.wayfinderKind = node.wayfinderKind ?? "none";
        btn.dataset.shape = node.isMapDiamond ? "diamond" : "star";
        btn.style.left = `${pos.x}px`;
        btn.style.top = `${pos.y}px`;
        btn.style.setProperty("--star-accent", resolveStarAccent(node));
        btn.setAttribute("aria-label", `${node.isMapDiamond ? "Map " : ""}#${node.iid} ${node.title} (${node.status})`);
        btn.innerHTML = `<span class="star-glyph" aria-hidden="true">${node.isMapDiamond ? "◆" : "●"}</span><span class="star-iid">#${safe(node.iid)}</span>`;
        btn.addEventListener("pointerenter", () => {
            // 关闭浮窗返回星图后，在用户真正移动鼠标前忽略静止光标下其他节点的抢焦
            if (!ctx.pointerMovedSinceStarLock)
                return;
            updateHudAndHighlight(node.iid);
        });
        btn.addEventListener("focus", () => {
            updateHudAndHighlight(node.iid);
        });
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            ctx.state.activeStarIid = node.iid;
            ctx.state.selected = node.iid;
            ctx.pointerMovedSinceStarLock = false;
            updateHudAndHighlight(node.iid);
            ctx.save();
            ctx.openReader(node.iid, {
                mode: "preview",
                returnFocusSelector: `.star-node[data-iid="${node.iid}"]`,
            });
        });
        nodeButtons.set(node.iid, btn);
        nodesLayer.append(btn);
    }
    stage.append(svg, nodesLayer);
    sky.append(stage);
    shell.append(toolbar, sky, hud);
    root.append(shell);
    let lastPointerOrigin = null;
    sky.addEventListener("pointermove", (ev) => {
        if (!ctx.pointerMovedSinceStarLock) {
            if (!lastPointerOrigin) {
                lastPointerOrigin = { x: ev.clientX, y: ev.clientY };
            }
            else if (Math.hypot(ev.clientX - lastPointerOrigin.x, ev.clientY - lastPointerOrigin.y) > 3) {
                ctx.pointerMovedSinceStarLock = true;
                lastPointerOrigin = null;
            }
        }
    });
    updateHudAndHighlight(activeIid);
    const rect = sky.getBoundingClientRect();
    const vw = rect.width || root.clientWidth || 760;
    const vh = rect.height || Math.max(420, window.innerHeight - 250);
    let camera = ctx.state.cameras[camKey]
        ? { ...ctx.state.cameras[camKey] }
        : fitStarMapCamera(layout.bounds, vw, vh);
    const applyCamera = (persist = true) => {
        camera.z = clampZoom(camera.z);
        camera.x = Math.round(camera.x * 100) / 100;
        camera.y = Math.round(camera.y * 100) / 100;
        stage.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
        const pct = (camera.z * 100).toFixed(2).replace(/\.00$/, "");
        zoomLabel.textContent = `${pct}%`;
        sky.dataset.zoom = String(camera.z);
        sky.dataset.panX = String(camera.x);
        sky.dataset.panY = String(camera.y);
        if (persist) {
            ctx.state.cameras[camKey] = { ...camera };
            ctx.save();
            ctx.persistHistory();
        }
    };
    const zoomAround = (factor, cx, cy) => {
        const nextZ = clampZoom(camera.z * factor);
        const ratio = nextZ / camera.z;
        camera.x = cx - (cx - camera.x) * ratio;
        camera.y = cy - (cy - camera.y) * ratio;
        camera.z = nextZ;
        applyCamera(true);
    };
    zoomInBtn.onclick = () => {
        const r = sky.getBoundingClientRect();
        zoomAround(1.35, r.width / 2, r.height / 2);
    };
    zoomOutBtn.onclick = () => {
        const r = sky.getBoundingClientRect();
        zoomAround(1 / 1.35, r.width / 2, r.height / 2);
    };
    resetBtn.onclick = () => {
        delete ctx.state.cameras[camKey];
        const r = sky.getBoundingClientRect();
        camera = fitStarMapCamera(layout.bounds, r.width || vw, r.height || vh);
        applyCamera(false);
        ctx.save();
        ctx.persistHistory();
    };
    sky.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        const r = sky.getBoundingClientRect();
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        zoomAround(factor, ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });
    let dragState = null;
    sky.addEventListener("pointerdown", (ev) => {
        if (ev.target?.closest("button.star-node"))
            return;
        if (ev.button !== 0)
            return;
        dragState = {
            id: ev.pointerId,
            startX: ev.clientX,
            startY: ev.clientY,
            camX: camera.x,
            camY: camera.y,
        };
        sky.classList.add("is-dragging");
        try {
            sky.setPointerCapture(ev.pointerId);
        }
        catch { }
    });
    sky.addEventListener("pointermove", (ev) => {
        if (!dragState || ev.pointerId !== dragState.id)
            return;
        camera.x = dragState.camX + (ev.clientX - dragState.startX);
        camera.y = dragState.camY + (ev.clientY - dragState.startY);
        applyCamera(false);
    });
    const endDrag = (ev) => {
        if (!dragState || ev.pointerId !== dragState.id)
            return;
        dragState = null;
        sky.classList.remove("is-dragging");
        applyCamera(true);
    };
    sky.addEventListener("pointerup", endDrag);
    sky.addEventListener("pointercancel", endDrag);
    applyCamera(false);
}
