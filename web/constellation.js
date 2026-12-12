// Rows share an empty horizontal track. A dependency that skips rows
// uses the outside track instead of crossing the intervening titles.
export function rowConnector(a, b, width) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const sign = Math.sign(dy) || -Math.sign(dx);
    if (!dy && Math.abs(dx) < (a.w + b.w) / 2 + 40) {
        const direction = Math.sign(dx);
        const y = a.y + direction * 4;
        return `M${a.x + direction * a.w / 2} ${y} H${b.x - direction * b.w / 2}`;
    }
    const fan = 0.34 * dx / (Math.abs(dx) + 90);
    const x1 = a.x + a.w * fan + sign * 5;
    const x2 = b.x - b.w * fan + sign * 5;
    const y1 = a.y + sign * a.h / 2;
    const y2 = b.y + (dy ? -sign : sign) * b.h / 2;
    if (dy && Math.abs(y2 - y1) < 38) {
        const mid = (y1 + y2) / 2;
        return `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
    }
    const track = y1 + sign * (dy ? 8 : 12);
    const bypass = dy ? ` H${width + sign * 4} V${y2 - sign * 9}` : "";
    return `M${x1} ${y1} V${track}${bypass} H${x2} V${y2}`;
}
// Within each band, columns have a clear vertical gutter on either side.
// Between bands, horizontal gutters run the full width of the stage.
export function pathConnector(a, b, bands) {
    const from = bands.get(a);
    const to = bands.get(b);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const side = Math.sign(dx) || -1;
    const down = Math.sign(dy);
    const ax = a.x + side * a.w / 2;
    const bx = b.x - side * b.w / 2;
    if (from === to && !dx) {
        const gap = Math.abs(dy) - (a.h + b.h) / 2;
        if (gap >= 12 && gap <= 24)
            return `M${a.x} ${a.y + down * a.h / 2} V${b.y - down * b.h / 2}`;
        // Offset both ports away from the incoming dependency arrows.
        const y1 = a.y - down * a.h / 4;
        const y2 = b.y + down * b.h / 4;
        return `M${ax} ${y1} H${a.x - from.pitch / 2} V${y2} H${ax}`;
    }
    if (from === to && Math.abs(dx) <= from.pitch + 0.01) {
        const tilt = 0.4 * dy / (Math.abs(dy) + 50);
        return `M${ax} ${a.y + tilt * a.h} L${bx} ${b.y - tilt * b.h}`;
    }
    if (!dx && from.pitch === to.pitch) {
        return `M${a.x + a.w / 2} ${a.y + down * a.h / 4} H${a.x + from.pitch / 2} V${b.y - down * b.h / 4} H${b.x + b.w / 2}`;
    }
    // Keep the return route below forward dependencies at both terminals.
    const offset = from === to && dx < 0 ? Math.min(a.h, b.h) * 0.31 : 0;
    const start = a.x + side * from.pitch / 2;
    const end = b.x - side * to.pitch / 2;
    const y1 = from === to || down > 0 ? from.bottom : from.top;
    const y2 = from === to || down < 0 ? to.bottom : to.top;
    const bypass = y1 === y2 ? "" : ` H-4 V${y2}`;
    return `M${ax} ${a.y + offset} H${start} V${y1}${bypass} H${end} V${b.y + offset} H${bx}`;
}
export function indexProject(data) {
    const hits = new Set(data.matchingIids);
    const byId = new Map([...data.nodes, ...(data.contextNodes ?? [])].map((n) => [n.iid, n]));
    const edges = [...data.edges, ...(data.contextEdges ?? [])];
    const incident = new Map();
    for (const edge of edges) {
        for (const id of [edge.from, edge.to]) {
            if (!incident.has(id))
                incident.set(id, []);
            incident.get(id).push(edge);
        }
    }
    const ancestry = (node) => {
        const chain = [];
        const seen = new Set([node.iid]);
        let parent = node.parentIid;
        while (parent && !seen.has(parent)) {
            const candidate = byId.get(parent);
            if (!candidate)
                break;
            seen.add(parent);
            chain.push(candidate);
            parent = candidate.parentIid;
        }
        return chain;
    };
    // Use the nearest goal even when a filter excludes the goal itself.
    const owner = new Map();
    const goals = new Map();
    const independent = [];
    for (const node of byId.values()) {
        const goal = node.isMapDiamond ? node : node.map == null ? undefined : byId.get(node.map);
        if (!goal) {
            if (hits.has(node.iid))
                independent.push(node);
            continue;
        }
        owner.set(node.iid, goal.iid);
        if (!goals.has(goal.iid))
            goals.set(goal.iid, { root: goal, members: [] });
        if (goal !== node)
            goals.get(goal.iid).members.push(node);
    }
    const groups = [...goals.values()]
        .map(({ root, members }) => ({
        root,
        members: members.filter((n) => hits.has(n.iid)),
    }))
        .filter((g) => data.groups?.[g.root.iid] || g.members.length || hits.has(g.root.iid))
        .sort((a, b) => (data.groups?.[b.root.iid]?.hits ?? b.members.length) -
        (data.groups?.[a.root.iid]?.hits ?? a.members.length) || a.root.iid - b.root.iid);
    const priority = data.overview?.topBlocker;
    if (priority && hits.has(priority.iid)) {
        const order = new Map([priority.iid, ...priority.direct, ...priority.indirect].map((id, i) => [id, i]));
        const rank = (n) => order.get(n.iid) ?? order.size;
        const goal = groups.find(g => g.root.iid === priority.goal);
        const peers = goal?.members ?? independent;
        peers.sort((a, b) => rank(a) - rank(b));
        if (goal)
            groups.unshift(...groups.splice(groups.indexOf(goal), 1));
    }
    return { hits, byId, edges, incident, ancestry, owner, goals, groups, independent };
}
export function dependencyPath(project, target) {
    const visit = (key) => {
        const distance = new Map([[target.iid, 0]]);
        const queue = [target];
        for (const node of queue) {
            for (const id of node[key]) {
                const next = project.byId.get(id);
                if (next && !distance.has(id)) {
                    distance.set(id, distance.get(node.iid) + 1);
                    queue.push(next);
                }
            }
        }
        distance.delete(target.iid);
        return distance;
    };
    const before = visit("openBlockerIids");
    const after = visit("openBlockingIids");
    const cycle = [...before.keys()].some((id) => after.has(id));
    const tiers = new Map([[0, [target]]]);
    const group = (id, depth) => {
        if (!tiers.has(depth))
            tiers.set(depth, []);
        tiers.get(depth).push(project.byId.get(id));
    };
    for (const [id, depth] of before)
        group(id, -depth);
    for (const [id, depth] of after)
        if (!before.has(id))
            group(id, depth);
    const chain = project.ancestry(target).reverse();
    const parents = chain.filter((n) => !before.has(n.iid) && !after.has(n.iid));
    const shown = new Set([
        target.iid,
        ...before.keys(),
        ...after.keys(),
        ...parents.map((n) => n.iid),
    ]);
    const members = (project.goals.get(target.iid)?.members ?? []).filter((n) => !shown.has(n.iid) && project.hits.has(n.iid));
    for (const n of members)
        shown.add(n.iid);
    return { before, after, cycle, tiers, parents, members, shown };
}
export function arrangeStars(project, width, mode, focus) {
    const positions = new Map();
    const bands = new Map();
    const tiles = [];
    const lanes = [];
    const captions = [];
    const extent = Math.max(320, width - 24);
    const cols = Math.max(2, Math.floor(extent / 152));
    const pitch = extent / cols;
    const row = project.hits.size > 20 && (project.groups[0]?.members.length ?? 0) <= 4 * cols ? 94 : 86;
    const path = mode === "path" ? dependencyPath(project, focus) : null;
    let y = 0;
    let w = extent;
    const compact = (items, left, span) => {
        if (!items.length)
            return 0;
        const rows = Math.ceil(items.length / span);
        items.forEach((node, i) => {
            const column = i % span;
            const line = Math.floor(i / span);
            positions.set(node.iid, {
                x: (left + column + 0.5) * pitch,
                y: y + (line + 0.5) * row,
                w: pitch - 26,
                h: row - 22,
            });
        });
        return rows;
    };
    const vertical = !!path && width < 560;
    if (path && vertical) {
        const tiers = [...path.tiers].sort(([a], [b]) => a - b);
        const rows = path.parents.map(n => ["归属", [n], 40]);
        for (const [level, items] of tiers) {
            const name = level < 0 ? "前置" : "影响";
            const text = !level ? "起点" : Math.abs(level) === 1 ? "直接" + name : name + " " + Math.abs(level) + " 层";
            rows.push([text, items, 68]);
        }
        if (path.members.length)
            rows.push(["目标内", path.members, 68]);
        for (const [text, items, h] of rows) {
            const columns = Math.min(items.length, Math.max(1, Math.floor((extent - 58) / 94)));
            const cell = (extent - 58) / columns;
            captions.push({ text, x: 27, y: y + h / 2 });
            items.forEach((node, i) => {
                positions.set(node.iid, {
                    x: 58 + (i % columns + 0.5) * cell,
                    y: y + Math.floor(i / columns) * (h + 26) + h / 2,
                    w: cell - 18, h,
                });
            });
            y += Math.ceil(items.length / columns) * (h + 26);
        }
        y -= 20;
    }
    else if (path) {
        const ordered = [...path.tiers.keys()].sort((a, b) => a - b);
        const step = Math.max(145, Math.min(285, extent / Math.min(4, ordered.length)));
        const stride = (count) => (count > 5 ? 58 : 100);
        const height = Math.max(...[...path.tiers.values()].map((items) => items.length * stride(items.length)));
        w = Math.max(extent, ordered.length * step);
        const left = (w - ordered.length * step) / 2;
        const center = left + (ordered.indexOf(0) + 0.5) * step;
        const ancestors = { top: 0, bottom: path.parents.length * 61 - 8, pitch: step };
        for (const p of path.parents) {
            positions.set(p.iid, { x: center, y: y + 22, w: Math.min(264, step - 24), h: 40 });
            bands.set(positions.get(p.iid), ancestors);
            y += 61;
        }
        const main = { top: ancestors.bottom, bottom: y + height + 40, pitch: step };
        ordered.forEach((level, i) => {
            const x = left + (i + 0.5) * step;
            const label = level === 0
                ? "当前事项"
                : Math.abs(level) === 1
                    ? level < 0
                        ? "直接前置"
                        : "直接影响"
                    : (level < 0 ? "间接前置" : "间接影响") + " · " + Math.abs(level) + " 层";
            const nodes = path.tiers.get(level);
            captions.push({ x, y: y + 14, text: level ? label + "  ·  " + nodes.length + " 项" : "路径起点" });
            const pitchY = stride(nodes.length);
            nodes.forEach((n, r) => {
                positions.set(n.iid, {
                    x,
                    y: y + 32 + (height - nodes.length * pitchY) / 2 + (r + 0.5) * pitchY,
                    w: step - (step < 165 ? 22 : 36),
                    h: pitchY > 60 ? 80 : 36,
                });
                bands.set(positions.get(n.iid), main);
            });
        });
        y = main.bottom + 4;
        if (path.members.length) {
            captions.push({ x: extent / 2, y: y + 10, text: `目标内命中 · ${path.members.length} 项` });
            y += 30;
            y += compact(path.members, 0, cols) * row;
            const members = { top: main.bottom, bottom: y, pitch };
            for (const n of path.members)
                bands.set(positions.get(n.iid), members);
        }
    }
    else if (mode === "goals") {
        const columns = Math.max(1, Math.floor(extent / 220));
        const cards = [...project.groups];
        if (project.independent.length)
            cards.push({ members: project.independent });
        cards.forEach((group, i) => {
            const box = {
                x: (((i % columns) + 0.5) * extent) / columns,
                y: Math.floor(i / columns) * 140 + 70,
                w: extent / columns - 16,
                h: 116,
            };
            tiles.push({ group, box });
        });
        y = Math.ceil(cards.length / columns) * 140;
    }
    else {
        for (const group of project.groups) {
            const start = y;
            positions.set(group.root.iid, {
                x: extent / 2, y: y + 29, w: extent - 26, h: 36,
            });
            y += 58;
            y += compact(group.members, 0, cols) * row;
            lanes.push({ x: 0, y: start + 2, w: extent, h: y - start - 4 });
        }
        if (project.independent.length) {
            if (project.groups.length) {
                captions.push({
                    x: extent / 2,
                    y: y + 13,
                    text: "未归入目标 · " + project.independent.length,
                });
                y += 25;
            }
            y += compact(project.independent, 0, cols) * row;
        }
    }
    return { positions, tiles, lanes, captions, w, h: y, path, bands, vertical };
}
