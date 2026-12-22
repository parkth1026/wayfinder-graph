function reserve(bank, key, order = 0) {
    if (!bank.has(key))
        bank.set(key, []);
    const slot = { position: 0, order };
    bank.get(key).push(slot);
    return slot;
}
function routeRows(edges, positions, width, grid, height, lanes, captions) {
    const { cols, halfGap, groups, inset } = grid;
    const pitch = width / cols;
    const ports = new Map();
    const tracks = new Map();
    const gutters = new Map();
    function terminal(box, side, peer) {
        const y = box.y + side * box.h / 2;
        const gap = y + side * halfGap;
        const column = Math.floor((box.w > pitch ? peer.x : box.x) / pitch);
        if (!ports.has(gap))
            ports.set(gap, new Map());
        return { y, gap, port: reserve(ports.get(gap), column, peer.x) };
    }
    const firstRow = (edge) => Math.min(positions.get(edge.from).y, positions.get(edge.to).y);
    edges.sort((a, b) => firstRow(a) - firstRow(b) || a.from - b.from || a.to - b.to || a.kind.localeCompare(b.kind));
    const paths = edges.map(edge => {
        const a = positions.get(edge.from), b = positions.get(edge.to);
        const direction = Math.sign(b.y - a.y);
        const start = terminal(a, direction || 1, b);
        const end = terminal(b, -direction || 1, a);
        end.port.arrow = edge.kind === "blocks";
        const first = reserve(tracks, start.gap, start.y);
        if (start.gap === end.gap)
            return { edge, start, end, first };
        // Only the two outer gutters continue past a full-width goal or caption.
        const sameGroup = groups.get(edge.from) === groups.get(edge.to);
        const choices = sameGroup ? Array.from({ length: cols + 1 }, (_, i) => i) : [0, cols];
        const low = Math.min(start.gap, end.gap);
        let column = 0, best = Infinity;
        for (const col of choices) {
            const active = gutters.get(col)?.reduce((n, slot) => n + Number(slot.order >= low), 0) ?? 0;
            const cost = active * pitch + Math.abs(col * pitch - a.x) + Math.abs(col * pitch - b.x);
            if (cost < best) {
                best = cost;
                column = col;
            }
        }
        const via = gutters.get(column)?.find(slot => slot.order < low) ?? reserve(gutters, column);
        via.order = Math.max(start.gap, end.gap);
        const last = reserve(tracks, end.gap, end.y);
        return { edge, start, end, first, via, last };
    });
    function distribute(slots, center, span, spacing = 6) {
        slots.sort((a, b) => a.order - b.order);
        let total = 0;
        for (let i = 1; i < slots.length; i++) {
            const arrows = Number(!!slots[i - 1].arrow) + Number(!!slots[i].arrow);
            total += spacing + arrows * 3;
            slots[i].position = total;
        }
        const scale = Math.min(1, span / Math.max(1, total));
        for (const slot of slots)
            slot.position = center + (slot.position - total / 2) * scale;
    }
    const highlightedBlockWidth = 2.35;
    const margins = Array(cols + 1).fill(inset);
    for (const [col, slots] of gutters) {
        const outer = col === 0 || col === cols;
        const span = Math.ceil((slots.length - 1) * highlightedBlockWidth);
        const margin = Math.max(inset, Math.min(pitch / 4, outer ? span + 3 : span / 2 + 3));
        margins[col] = margin;
        const center = outer ? (col ? width - margin / 2 : margin / 2) : col * pitch;
        distribute(slots, center, outer ? margin - 3 : 2 * margin - 6);
    }
    for (const columns of ports.values()) {
        for (const [col, slots] of columns) {
            const left = col * pitch + margins[col], right = (col + 1) * pitch - margins[col + 1];
            const padding = slots.some(slot => slot.arrow) ? 5 : 10;
            distribute(slots, (left + right) / 2, right - left - 2 * padding, 3);
        }
    }
    const extra = new Map();
    for (const [gap, slots] of tracks) {
        const growth = Math.ceil((slots.length - 1) * highlightedBlockWidth) - 2 * (halfGap - 11);
        if (growth > 0)
            extra.set(gap, growth);
    }
    function shift(y) {
        let result = y;
        for (const [gap, growth] of extra)
            if (gap < y)
                result += growth;
        return result;
    }
    for (const [gap, slots] of tracks) {
        const growth = extra.get(gap) ?? 0;
        distribute(slots, shift(gap) + growth / 2, 2 * (halfGap - 11) + growth);
    }
    for (const box of positions.values()) {
        const col = Math.floor(box.x / pitch);
        const left = margins[box.w > pitch ? 0 : col] - inset;
        const right = margins[box.w > pitch ? cols : col + 1] - inset;
        box.x += (left - right) / 2;
        box.w -= left + right;
        box.y = shift(box.y);
    }
    for (const lane of lanes) {
        lane.h = shift(lane.y + lane.h) - shift(lane.y);
        lane.y = shift(lane.y);
    }
    for (const caption of captions)
        caption.y = shift(caption.y);
    const routes = new Map(paths.map(({ edge, start, end, first, via, last }) => {
        const detour = via && last ? ` H${via.position} V${last.position}` : "";
        return [edge, `M${start.port.position} ${shift(start.y)} V${first.position}${detour} H${end.port.position} V${shift(end.y)}`];
    }));
    return { w: width, h: shift(height), routes };
}
// Reserve separate ports and bypass tracks before drawing. In the phone
// layout the same routing problem is rotated by swapping x and y.
function routePath(edges, positions, bands, captions, vertical, width, height) {
    const boxes = new Map();
    const phone = { top: 0, bottom: width, pitch: 0 };
    for (const [id, box] of positions) {
        if (!vertical)
            boxes.set(id, box);
        else {
            const rotated = { x: box.y, y: box.x, w: box.h, h: box.w };
            boxes.set(id, rotated);
            bands.set(rotated, phone);
        }
    }
    const ports = new Map();
    const tracks = new Map();
    const bypass = new Map();
    const point = (x, y) => vertical ? y + " " + x : x + " " + y;
    const paths = new Map();
    for (const edge of edges) {
        const a = boxes.get(edge.from), b = boxes.get(edge.to);
        const from = bands.get(a), to = bands.get(b);
        const dx = b.x - a.x, dy = b.y - a.y;
        const down = Math.sign(dy);
        if (!dx && from === to && Math.abs(dy) - (a.h + b.h) / 2 <= 24) {
            const start = reserve(ports, edge.from + ":v" + down);
            const end = reserve(ports, edge.to + ":v" + -down);
            paths.set(edge, () => "M" + point(a.x + start.position, a.y + down * a.h / 2) +
                " L" + point(b.x + end.position, b.y - down * b.h / 2));
            continue;
        }
        const side = Math.sign(dx) || -1;
        const opposite = dx ? -side : side;
        const direct = dx && from === to && Math.abs(dx) - (a.w + b.w) / 2 <= 40;
        const start = reserve(ports, edge.from + ":h" + side, direct ? dy : Infinity);
        const end = reserve(ports, edge.to + ":h" + opposite, direct ? -dy : Infinity);
        const origin = () => point(a.x + side * a.w / 2, a.y + start.position);
        const target = () => point(b.x + opposite * b.w / 2, b.y + end.position);
        if (direct) {
            paths.set(edge, () => "M" + origin() + " L" + target());
            continue;
        }
        const gutter = (box, dir, band) => Math.round((box.x + dir * (band.pitch || box.w + 26) / 2) * 100) / 100;
        const x1 = gutter(a, side, from), x2 = gutter(b, opposite, to);
        const first = reserve(tracks, x1, -side);
        const last = x1 === x2 ? first : reserve(tracks, x2, -opposite);
        const cross = first === last ? null : reserve(bypass, from === to || down > 0 ? from.bottom : to.bottom);
        paths.set(edge, () => {
            const points = [origin(), point(first.position, a.y + start.position)];
            if (cross)
                points.push(point(first.position, cross.position), point(last.position, cross.position));
            points.push(point(last.position, b.y + end.position), target());
            return "M" + points.join(" L");
        });
    }
    for (const [key, slots] of ports) {
        const [id, axis] = key.split(":");
        const box = boxes.get(Number(id));
        const spacing = Math.min(16, ((axis.startsWith("v") ? box.w : box.h) - 12) / slots.length);
        slots.sort((a, b) => a.order - b.order);
        slots.forEach((s, i) => s.position = (i - (slots.length - 1) / 2) * spacing);
    }
    // Expand only saturated gutters. Track spacing also clears the 7px casing.
    const labels = captions.map(c => vertical ? { x: c.y, y: c.x } : c);
    function allocate(bank, axis) {
        const sites = [...boxes.values(), ...labels];
        sites.sort((a, b) => a[axis] - b[axis]);
        let extra = 0, cursor = 0;
        for (const [key, slots] of [...bank].sort(([a], [b]) => a - b)) {
            while (cursor < sites.length && sites[cursor][axis] < key)
                sites[cursor++][axis] += extra;
            slots.sort((a, b) => a.order - b.order);
            const growth = Math.max(0, slots.length - 2) * 8;
            slots.forEach((s, i) => s.position = key + extra + growth / 2 + (i - (slots.length - 1) / 2) * 8);
            extra += growth;
        }
        while (cursor < sites.length)
            sites[cursor++][axis] += extra;
        return extra;
    }
    const dx = allocate(tracks, "x"), dy = allocate(bypass, "y");
    if (vertical)
        captions.forEach((c, i) => { c.x = labels[i].y; c.y = labels[i].x; });
    if (vertical)
        for (const [id, box] of positions) {
            box.x = boxes.get(id).y;
            box.y = boxes.get(id).x;
        }
    return {
        routes: new Map([...paths].map(([edge, draw]) => [edge, draw()])),
        w: width + (vertical ? dy : dx),
        h: height + (vertical ? dx : dy),
    };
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
    return { hits, byId, edges, incident, path: data.path, owner, goals, groups, independent };
}
function pathRows(project, target) {
    const path = project.path;
    if (path?.iid !== target.iid)
        return null;
    const node = (id) => project.byId.get(id);
    const tiers = new Map(path.tiers.map(([depth, ids]) => [depth, ids.map(node)]));
    const parents = path.parents.map(node);
    const shown = new Set([...path.parents, ...path.tiers.flatMap(([, ids]) => ids)]);
    const members = (project.goals.get(target.iid)?.members ?? []).filter((n) => !shown.has(n.iid) && project.hits.has(n.iid));
    for (const n of members)
        shown.add(n.iid);
    return { ...path, tiers, parents, members, shown };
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
    const grid = { cols, halfGap: 22, inset: 13, groups: project.owner };
    // A non-virtual grid draws all relations at once, even at the minimum 0.86 zoom.
    if (mode === "issues" && project.byId.size <= 20) {
        grid.halfGap = Math.max(grid.halfGap, 11 + Math.ceil(project.edges.length * 0.6));
        grid.inset = Math.max(grid.inset, Math.min(26, Math.ceil(project.edges.length / (1.5 * cols))));
    }
    if (mode === "issues" && project.byId.size > 20) {
        grid.halfGap = 32;
        grid.inset = 24;
    }
    const { halfGap } = grid;
    const row = project.hits.size > 20 && (project.groups[0]?.members.length ?? 0) <= 4 * cols ? 94 : 86;
    const path = mode === "path" ? pathRows(project, focus) : null;
    let y = 0;
    let w = extent;
    const compact = (items, left, span) => {
        if (!items.length)
            return 0;
        const stride = path ? row : row - 22 + 2 * halfGap;
        const rows = Math.ceil(items.length / span);
        items.forEach((node, i) => {
            const column = i % span;
            const line = Math.floor(i / span);
            positions.set(node.iid, {
                x: (left + column + 0.5) * pitch,
                y: y + (line + 0.5) * stride,
                w: pitch - 2 * grid.inset,
                h: row - 22,
            });
        });
        return rows * stride;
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
        const step = Math.max(145, Math.min(285, extent / ordered.length));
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
            y += compact(path.members, 0, cols);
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
                x: extent / 2, y: y + halfGap + 18, w: extent - 2 * grid.inset, h: 36,
            });
            y += 36 + 2 * halfGap;
            y += compact(group.members, 0, cols);
            lanes.push({ x: 0, y: start + 2, w: extent, h: y - start - 4 });
        }
        if (project.independent.length) {
            if (project.groups.length) {
                captions.push({
                    x: extent / 2,
                    y: y + halfGap + 13,
                    text: "未归入目标 · " + project.independent.length,
                });
                y += 25 + 2 * halfGap;
            }
            y += compact(project.independent, 0, cols);
        }
        y += halfGap;
    }
    const positioned = project.edges.filter(edge => {
        const a = positions.get(edge.from), b = positions.get(edge.to);
        return a && b && a !== b && (!path || edge.kind === "blocks" || edge.from === focus.iid ||
            edge.to === focus.iid || a.h === 40 && b.h === 40);
    });
    if (mode === "issues" && positions.size > 20) {
        const lastBottom = y - 2 * halfGap;
        const onLastRow = (id) => {
            const box = positions.get(id);
            return box.y + box.h / 2 === lastBottom;
        };
        if (!positioned.some(e => onLastRow(e.from) && onLastRow(e.to)))
            y = lastBottom + 9;
    }
    const routes = path ? routePath(positioned, positions, bands, captions, vertical, w, y)
        : routeRows(positioned, positions, w, grid, y, lanes, captions);
    return { positions, tiles, lanes, captions, path, ...routes };
}
