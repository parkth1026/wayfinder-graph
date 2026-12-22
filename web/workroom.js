import { accessKey, connectionId } from "./api.js";
import { asElement, byId, createButton, errorText, normalizeError, textSpan } from "./dom.js";
import { simulate } from "./graph-simulation.js";
import { joinPortfolioConnection, listPortfolioConnections, loadPortfolio } from "./portfolio.js";
import { mountNavigation, mountOverview, mountPreviewIndex, unmount } from "./studio.js";
const metrics = {
    goals: (i) => i.wayfinderKind === "map",
    human: (i) => i.human,
    blocked: (i) => !!i.openBlockerIids.length,
    ai: (i) => i.decision?.ready && i.tags.includes("ready-for-agent"),
    risk: (i) => i.wayfinderKind === "map" && !!i.progress?.blocked,
};
function dashboard(projects, scope, snapshot) {
    const all = projects.flatMap(repo => [...repo.nodes.values()]);
    const o = all.filter(i => i.status === "open");
    const goals = o.filter(metrics.goals).sort((a, b) => (b.progress?.blocked ?? 0) - (a.progress?.blocked ?? 0));
    const joins = [], choices = [];
    let total = 0, open = 0, blocked = 0, human = 0, targets = 0, ai = 0, risk = 0;
    for (const repo of projects) {
        const data = repo.data;
        if (!data?.available)
            continue;
        total += data.totalCount;
        open += data.overview.open;
        targets += data.overview.targets;
        blocked += data.overview.actions.blocked;
        human += data.overview.actions.human;
        ai += data.aiReady;
        risk += data.atRisk;
        const merge = [...repo.nodes.values()].filter(i => i.status === "open" && i.openBlockerIids.length > 1)
            .sort((a, b) => b.openBlockerIids.length - a.openBlockerIids.length || b.impact - a.impact)[0];
        if (merge)
            joins.push(merge);
        if (data.truncated || repo.nodes.size !== data.totalCount)
            continue;
        for (const i of repo.nodes.values()) {
            if (!i.decision?.ready || !i.openBlockingIids.length || i.decision.relationsIncomplete)
                continue;
            i.scenario ??= simulate(repo.nodes, [i.iid]);
            choices.push(i);
        }
    }
    const coverage = (i) => i.scenario.downstream.length;
    const gain = (i) => i.scenario.ready.length;
    const best = choices.sort((a, b) => gain(b) - gain(a) || coverage(b) - coverage(a))[0];
    const reach = choices.filter(i => i !== best).sort((a, b) => coverage(b) - coverage(a) || gain(b) - gain(a))[0];
    const pair = [best, reach].filter(Boolean);
    return { scope, snapshot, projects, o, all, goals, pair, joins, metrics,
        counts: { total, open, blocked, human, goals: targets, ai, risk },
        limited: projects.some(p => !p.data?.available || p.data.truncated || p.data.totalCount !== p.nodes.size ||
            p.data.nodes.some(n => n.decision?.relationsIncomplete)) };
}
export class Workroom {
    ctx;
    actions;
    repos = [];
    scopeRequest;
    overviewHost;
    recentKeys = [];
    positions = {};
    access = "";
    joined = [];
    origin;
    sequence = [];
    verifiedScope = [];
    sourceLabel = "";
    graphFromAll = false;
    dialog = byId("workDialog");
    constructor(ctx, actions) {
        this.ctx = ctx;
        this.actions = actions;
        const refreshIndex = new MutationObserver(() => this.preview());
        refreshIndex.observe(document.body, { attributes: true, attributeFilter: ["class"] });
        refreshIndex.observe(byId("readerTitle"), { childList: true });
        document.addEventListener("click", e => {
            const target = asElement(e.target)?.closest(".atlas [data-do]") ?? null;
            if (!target || this.ctx.offlineSnapshot)
                return;
            const [action, id] = target.dataset.do.split(":");
            if (action === "queue")
                return;
            if (action === "collapse") {
                document.body.classList.toggle("compact");
                return;
            }
            if (action === "settings")
                return byId("settingsButton").click();
            if (action === "menu" || action === "scope")
                return void this.showScope(action === "menu" ||
                    (this.ctx.state.section === "project" && matchMedia("(min-width:716px) and (max-width:1080px)").matches));
            if (action === "repo")
                return this.actions.navigate(this.navigation().view, this.navigation().projects.find(p => p.key === id));
            if (action === "all")
                return this.actions.navigate("all");
            if (action === "view" || action === "filter")
                return this.actions.navigate(id);
            const card = this.find(id);
            if (!card)
                return;
            if (action === "proof" || action === "impact")
                return this.showDetails(card, action === "proof");
            this.actions.navigate(target.closest(".recents") ? "resume" : action, card.repo, card.iid);
        });
        this.dialog.addEventListener("close", () => this.scopeRequest?.abort());
    }
    store() {
        if (!this.access)
            return;
        try {
            sessionStorage.setItem(this.access, JSON.stringify({ joined: this.joined, recent: this.recentKeys, positions: this.positions }));
        }
        catch { }
    }
    bind() {
        const key = accessKey(this.ctx.backendInfo?.accessContext);
        if (!key || this.access === "workroom:" + key)
            return;
        this.access = "workroom:" + key;
        this.joined = [];
        this.recentKeys = [];
        this.positions = {};
        try {
            const saved = JSON.parse(sessionStorage.getItem(this.access) || "{}");
            if (Array.isArray(saved.joined))
                this.joined = saved.joined.filter((a) => accessKey(a));
            if (Array.isArray(saved.recent))
                this.recentKeys = saved.recent.filter((k) => typeof k === "string").slice(0, 30);
            if (saved.positions && typeof saved.positions === "object")
                this.positions = saved.positions;
        }
        catch { }
    }
    compactKey(repo, iid) {
        return [accessKey(repo.data?.accessContext), String(repo.projectId), iid];
    }
    get orderedCards() {
        if (this.ctx.state.returnToSearch)
            return this.sequence;
        return [...byId("mainContent").querySelectorAll(".record[data-hit=true][data-repository]")]
            .map(el => this.repos.find(p => p.key === el.dataset.repository)?.nodes.get(Number(el.dataset.iid)))
            .filter((i) => !!i);
    }
    ref(p, id) {
        return JSON.stringify([p.data?.connectionId ?? this.ctx.backendInfo?.accessContext.bindingId, String(p.projectId), id]);
    }
    find(key) {
        const [repo, id] = key?.split("/") ?? [];
        return this.repos.find(p => p.key === repo)?.nodes.get(Number(id));
    }
    get selected() {
        return this.repos.find(p => !p.foreign && String(p.projectId) === String(this.ctx.state.projectId));
    }
    prepareReturn(url, target) {
        if (!target.data)
            return;
        const { state } = this.ctx;
        const origin = state.returnToSearch && this.origin ? this.origin : {
            owner: this.access, position: state.accessKey, depth: history.length, allProjects: state.allProjects,
            projects: this.repos.filter(p => p.data?.available).map(p => ({ access: p.data.accessContext, project: String(p.projectId) })),
            order: this.orderedCards.map(i => this.compactKey(i.repo, i.iid))
        };
        const dest = accessKey(target.data.accessContext);
        try {
            sessionStorage.setItem("wayfinder:return", JSON.stringify({ url: url.href, dest, origin }));
        }
        catch { }
    }
    get ownerWindow() {
        return this.origin?.owner === this.access;
    }
    rememberGraphScope(all) {
        this.graphFromAll = all;
    }
    clearOrigin() {
        this.origin = undefined;
        this.sequence = [];
        this.verifiedScope = [];
        this.sourceLabel = "";
        this.graphFromAll = false;
    }
    get overviewEntry() {
        if (this.graphFromAll)
            return "all";
        if (!this.origin?.allProjects)
            return;
        const owner = this.verifiedScope.find(p => "workroom:" + accessKey(p.data?.accessContext) === this.origin.owner);
        return owner?.foreign ? owner.baseUrl : owner ? "all" : undefined;
    }
    consumeReturn() {
        this.bind();
        const access = accessKey(this.ctx.backendInfo?.accessContext);
        if (!access)
            return false;
        try {
            const slot = "wayfinder:origin:" + access;
            const session = JSON.parse(sessionStorage.getItem("wayfinder:return") ?? "null");
            if (session?.url === location.href && session.dest === access) {
                sessionStorage.removeItem("wayfinder:return");
                sessionStorage.setItem(slot, JSON.stringify(session.origin));
                this.ctx.state.returnDepth = session.origin.depth;
            }
            else if (!this.ctx.state.returnToSearch)
                return false;
            const origin = JSON.parse(sessionStorage.getItem(slot) ?? "null");
            if (!Array.isArray(origin?.projects) || !Array.isArray(origin.order))
                return false;
            this.origin = origin;
            return new URLSearchParams(location.search).get("view") !== "graph";
        }
        catch {
            return false;
        }
    }
    async restoreSequence(signal) {
        this.sequence = [];
        this.verifiedScope = [];
        this.sourceLabel = "";
        const origin = this.origin;
        if (!origin)
            return;
        const owner = JSON.parse(sessionStorage.getItem(origin.owner) ?? "null");
        if (!owner || !Array.isArray(owner.joined))
            return;
        const allowed = new Set([origin.owner, ...owner.joined.map((a) => "workroom:" + accessKey(a))]);
        const projects = origin.projects.filter(p => allowed.has("workroom:" + accessKey(p.access)));
        const access = this.ctx.backendInfo.accessContext;
        if (!projects.some(p => accessKey(p.access) === accessKey(access)))
            return;
        const data = await loadPortfolio({ access, connections: projects.map(p => p.access), signal });
        if (signal.aborted || origin !== this.origin)
            return;
        this.verifiedScope = this.repositories(data.projects.filter(p => p.available && projects.some(s => accessKey(s.access) === accessKey(p.accessContext) && s.project === p.projectId)));
        const source = this.verifiedScope.find(p => "workroom:" + accessKey(p.data?.accessContext) === origin.owner);
        if (!source)
            return;
        if (origin.position && origin.order.length) {
            try {
                const [, , key] = JSON.parse(origin.position);
                if (key === accessKey(source.data?.accessContext)) {
                    const previous = JSON.parse(sessionStorage.getItem(origin.position) ?? "null");
                    if (previous?.accessKey === origin.position && Array.isArray(previous.filters?.tags)) {
                        this.sourceLabel = [previous.query, ...previous.filters.tags].filter(Boolean).join(" · ");
                    }
                }
            }
            catch { }
        }
        const items = new Map(this.verifiedScope.flatMap(repo => [...repo.nodes.values()].map(i => [JSON.stringify(this.compactKey(repo, i.iid)), i])));
        this.sequence = origin.order.map(ref => items.get(JSON.stringify(ref))).filter((i) => !!i);
    }
    isJoined(key, projectId) {
        if (key === accessKey(this.ctx.backendInfo?.accessContext)) {
            return this.ctx.projects.some(p => p.membership && String(p.id) === projectId);
        }
        if (this.ctx.state.returnToSearch && this.verifiedScope.some(p => accessKey(p.data?.accessContext) === key && String(p.projectId) === projectId))
            return true;
        return this.joined.some(a => accessKey(a) === key) &&
            this.repos.some(p => p.data?.available && accessKey(p.data.accessContext) === key && String(p.projectId) === projectId);
    }
    get visible() {
        return this.ctx.state.allProjects ? this.repos : this.selected ? [this.selected] : [];
    }
    get multiple() {
        return !!this.ctx.state.allProjects && (this.repos.length > 1 || !this.selected || this.joined.length > 0);
    }
    get recents() {
        const byKey = new Map(this.repos.flatMap(p => [...p.nodes.values()].map(i => [this.ref(p, i.iid), i])));
        return this.recentKeys.map(key => byKey.get(key)).filter((i) => !!i);
    }
    resume(repository, id) {
        return this.positions[this.ref(repository, id)];
    }
    record(iid) {
        if (!this.ctx.backendInfo || this.ctx.offlineSnapshot)
            return;
        this.bind();
        const selected = this.selected ?? this.navigation().selected;
        if (!selected)
            return;
        const ref = this.ref(selected, iid);
        const reader = this.ctx.state.reader;
        if (reader?.tab === "body" && (reader.anchor || reader.scrollTop > 0)) {
            const { block, offset, ratio } = reader.anchor ?? {};
            const anchor = block != null && offset != null && ratio != null ? { block, offset, ratio } : undefined;
            this.positions[ref] = { anchor, scrollTop: reader.scrollTop };
        }
        this.recentKeys = [ref, ...this.recentKeys.filter(k => k !== ref)].slice(0, 30);
        for (const key of Object.keys(this.positions))
            if (!this.recentKeys.includes(key))
                delete this.positions[key];
        this.store();
        if (this.origin && this.origin.owner !== this.access &&
            this.verifiedScope.some(p => !p.foreign && String(p.projectId) === String(selected.projectId))) {
            try {
                const owner = JSON.parse(sessionStorage.getItem(this.origin.owner) ?? "null");
                if (!owner || !Array.isArray(owner.recent))
                    return;
                owner.recent = [ref, ...owner.recent.filter((k) => k !== ref)].slice(0, 30);
                sessionStorage.setItem(this.origin.owner, JSON.stringify(owner));
            }
            catch { }
        }
    }
    resultRows() {
        const { state, data } = this.ctx;
        const reader = state.reader;
        const rows = [];
        if (!reader || reader.originView !== "billboard" || state.section === "home")
            return rows;
        const active = reader.trail[0]?.id ?? reader.id;
        if (state.returnToSearch) {
            return this.sequence.map(card => ({
                platform: card.repo.platform, repository: card.repo.name, iid: card.iid, title: card.title, closed: card.status === "closed",
                selected: !card.repo.foreign && String(card.repo.projectId) === String(state.projectId) && card.iid === active,
                open: () => card.repo.foreign || String(card.repo.projectId) !== String(state.projectId)
                    ? this.actions.navigate("item", card.repo, card.iid) : this.ctx.openReader(card.iid)
            }));
        }
        const bill = data?.billboard?.data;
        const project = this.ctx.projects.find(p => String(p.id) === String(state.projectId));
        const items = new Map(bill?.nodes.map(n => [n.iid, n]));
        for (const el of byId("mainContent").querySelectorAll(".record[data-hit=true]")) {
            const iid = Number(el.dataset.iid);
            const n = items.get(iid);
            if (n && project) {
                rows.push({ platform: project.platform, repository: project.name, iid, title: n.title, closed: n.status === "closed",
                    selected: iid === active, open: () => this.ctx.openReader(iid) });
            }
            else {
                const repo = this.repos.find(p => p.key === el.dataset.repository);
                const card = repo?.nodes.get(iid);
                if (repo && card)
                    rows.push({ platform: repo.platform, repository: repo.name, iid, title: card.title, closed: card.status === "closed",
                        selected: iid === active && repo === this.selected, open: () => this.actions.navigate("item", repo, iid) });
            }
        }
        return rows;
    }
    readSequence() {
        const rows = this.resultRows();
        const index = rows.findIndex(r => r.selected);
        return { index, total: rows.length, move: (delta) => rows[index + delta]?.open() };
    }
    preview() {
        const index = byId("readIndex");
        const { state } = this.ctx;
        const rows = document.body.classList.contains("has-preview-split") ? this.resultRows() : [];
        if (rows.length > 1)
            mountPreviewIndex(index, rows, state.returnToSearch ? this.sourceLabel : [state.query, ...state.filters.tags].filter(Boolean).join(" · "));
        else
            unmount(index);
    }
    clear(revoked = false) {
        this.unmount();
        this.scopeRequest?.abort();
        this.dialog.close();
        this.dialog.replaceChildren();
        if (revoked) {
            this.joined = [];
            this.repos = [];
            this.recentKeys = [];
            this.positions = {};
            this.clearOrigin();
            this.store();
        }
    }
    unmount() {
        if (this.overviewHost)
            unmount(this.overviewHost);
        this.overviewHost = undefined;
    }
    get currentQuery() {
        const { data, state } = this.ctx;
        return state.view === "graph" ? data?.starMap : data?.billboard;
    }
    get displayedAt() {
        const { offlineSnapshot, syncedAt, state } = this.ctx;
        if (offlineSnapshot)
            return syncedAt;
        const query = this.currentQuery;
        if (query && query.data.projectId === String(state.projectId) &&
            accessKey(query.accessContext) === accessKey(this.ctx.backendInfo?.accessContext))
            return query.resourceState.lastCheckedAt;
        const repo = this.selected;
        if (!repo)
            return syncedAt;
        return repo.data?.available ? repo.syncedAt : null;
    }
    navigation() {
        const { state, projects } = this.ctx;
        const entries = [...this.repos];
        for (const p of projects) {
            if (!p.membership || entries.some(r => !r.foreign && String(r.projectId) === String(p.id)))
                continue;
            entries.push({ name: p.name, path: p.path, platform: p.platform, projectId: p.id, key: "p" + entries.length, foreign: false,
                baseUrl: "", syncedAt: p.snapshot?.lastSuccessAt ?? null, nodes: new Map() });
        }
        const visible = state.allProjects ? entries : entries.filter(r => !r.foreign && String(r.projectId) === String(state.projectId));
        const dates = (state.allProjects ? visible.map(p => p.syncedAt) : [this.displayedAt]).filter((d) => !!d).sort();
        const snapshot = dates.length ? (dates.at(-1).slice(0, 10) !== dates[0].slice(0, 10) ? "最早同步 " : "同步于 ") + dates[0].slice(0, 10) : "尚未同步";
        return { projects: entries, selected: state.allProjects ? undefined : visible[0],
            view: state.section === "home" || state.section === "recent" ? state.section : state.view === "graph" ? "graph" : "list",
            recents: this.recents, snapshot };
    }
    renderNavigation() {
        mountNavigation(this.navigation());
    }
    async previewCount(filters) {
        const { projects } = await loadPortfolio({ access: this.ctx.backendInfo.accessContext, connections: this.joined,
            filters: { ...filters, risk: this.ctx.state.risk } });
        return projects.filter(p => this.visible.some(repo => p.connectionId === repo.data?.connectionId && String(p.projectId) === String(repo.projectId)))
            .reduce((n, p) => n + p.matchingIids.length, 0);
    }
    async load(signal, filters) {
        this.bind();
        const access = this.ctx.backendInfo.accessContext;
        const data = await loadPortfolio({ access, connections: this.joined, filters, signal });
        if (signal.aborted)
            return;
        if (data.unavailable.length) {
            this.joined = this.joined.filter(a => !data.unavailable.includes(a.bindingId));
            this.store();
            this.actions.report("部分连接已失效，已移出当前仓库范围。");
        }
        this.repos = this.repositories(data.projects);
        this.renderNavigation();
    }
    repositories(projects) {
        const access = this.ctx.backendInfo.accessContext;
        return projects.map((p, index) => {
            const repo = { key: String(index), foreign: p.connectionId !== access.bindingId, name: p.name, path: p.path,
                projectId: p.projectId, platform: p.platform, baseUrl: p.baseUrl, syncedAt: p.syncedAt, nodes: new Map(), open: p.available ? p.overview?.open : undefined, data: p };
            if (projects.some(other => other !== p && other.name === p.name)) {
                repo.name = projects.some(other => other !== p && other.path === p.path) ? p.path + " · " + p.accessContext.principalId : p.path;
            }
            for (const n of p.nodes) {
                const d = n.decision;
                repo.nodes.set(n.iid, { ...n, key: repo.key + "/" + n.iid, repo, impact: d?.impact ?? 0, human: !!d?.human, progress: d?.progress ?? null });
            }
            for (const n of repo.nodes.values())
                if (n.decision?.map)
                    n.map = repo.nodes.get(n.decision.map);
            return repo;
        });
    }
    renderHome(root) {
        this.unmount();
        this.overviewHost = document.createElement("div");
        this.overviewHost.className = "atlas";
        root.replaceChildren(this.overviewHost);
        const projects = this.visible;
        const scope = this.ctx.state.allProjects ? projects.length + " 个仓库" : this.selected?.name ?? "";
        mountOverview(this.overviewHost, dashboard(projects, scope, this.navigation().snapshot));
    }
    panel(title) {
        const head = document.createElement("div");
        head.className = "sectionHead";
        const heading = document.createElement("h2");
        heading.id = "workDialogTitle";
        heading.textContent = title;
        const close = createButton("关闭", () => this.dialog.close());
        head.append(heading, close);
        this.dialog.replaceChildren(head);
        if (!this.dialog.open)
            this.dialog.showModal();
        return this.dialog;
    }
    itemButton(item) {
        return createButton(item.repo.name + " #" + item.iid + " " + item.title, () => {
            this.dialog.close();
            this.actions.navigate("item", item.repo, item.iid);
        }, "workOption");
    }
    renderResults(root, recent) {
        const { state } = this.ctx;
        const projects = this.visible;
        const results = document.createElement("div");
        results.className = "billboard-list";
        const renderRow = (i, depth, branch, expanded) => {
            const row = document.createElement("article");
            row.className = "record multiRecord" + (i.isAncestorContext ? " is-ancestor-context" : "");
            row.dataset.iid = String(i.iid);
            row.dataset.repo = i.repo.path;
            row.dataset.repository = i.repo.key;
            row.style.paddingLeft = Math.min(60, depth * 16) + "px";
            const indent = document.createElement("div");
            indent.className = "record-indent";
            if (branch) {
                const toggle = createButton(expanded ? "▾" : "▸", () => {
                    state.filterExpandOverrides[i.key] = !expanded;
                    const top = root.scrollTop;
                    this.renderResults(root, recent);
                    root.scrollTop = top;
                    root.querySelector('[data-branch="' + i.key + '"]')?.focus({ preventScroll: true });
                    this.ctx.save();
                }, "record-expand-btn");
                toggle.dataset.branch = i.key;
                toggle.setAttribute("aria-label", (expanded ? "折叠" : "展开") + " #" + i.iid + " 子项");
                toggle.setAttribute("aria-expanded", String(expanded));
                indent.append(toggle);
            }
            const closed = i.status === "closed";
            const dot = textSpan(closed ? "✓" : "○", "record-status-dot" + (closed ? " is-closed" : ""));
            dot.title = closed ? "已关闭" : "未关闭";
            const main = document.createElement("div");
            main.className = "record-main";
            const head = document.createElement("div");
            head.className = "record-head";
            row.dataset.hit = String(i.isHit || recent);
            const open = () => this.actions.navigate(recent ? "resume" : "item", i.repo, i.iid);
            const title = createButton("", open, "record-open-btn title");
            title.dataset.rowOpen = String(i.iid);
            title.setAttribute("aria-label", "#" + i.iid + " " + i.title + " · " + i.repo.path);
            title.append(textSpan("#" + i.iid, "record-iid"), " ", textSpan(i.title, "record-title-copy"));
            head.append(title);
            const meta = document.createElement("div");
            meta.className = "record-meta";
            meta.append(textSpan((i.repo.platform === "github" ? "GitHub" : "GitLab") + " · " + i.repo.name, "board-owner"), textSpan(dot.title));
            if (i.isAncestorContext && !recent)
                meta.append(textSpan("上下文父项", "ancestor-pill"));
            const link = (label, id) => meta.append(createButton(label + " #" + id, () => this.actions.navigate("item", i.repo, id), "board-link"));
            for (const id of i.openBlockerIids)
                link("受阻于", id);
            for (const id of i.openBlockingIids)
                link("阻塞", id);
            if (i.parentIid)
                link("父项", i.parentIid);
            if (i.human)
                meta.append(textSpan("待决策", "board-note"));
            if (i.decision?.uncertain)
                meta.append(textSpan("关系待核实", "board-note"));
            if (i.owner)
                meta.append(textSpan(i.owner, "board-owner"));
            if (i.tags.length)
                meta.append(textSpan(i.tags.join(" · "), "board-owner"));
            main.append(head, meta);
            if (i.match?.excerpt && !["标题", "编号"].includes(i.match.source))
                main.append(textSpan(i.match.source + "命中 · " + i.match.excerpt, "board-excerpt"));
            row.append(indent, dot, main, createButton("查看路径", () => this.actions.navigate("graph", i.repo, i.iid), "board-locate"));
            row.onclick = e => { if (!asElement(e.target)?.closest("button"))
                open(); };
            results.append(row);
        };
        if (recent) {
            const title = document.createElement("h2");
            title.textContent = "最近阅读";
            results.append(title);
            for (const i of this.recents.filter(i => projects.includes(i.repo)))
                renderRow(i, 0, false, false);
        }
        else
            for (const repo of projects) {
                const data = repo.data;
                if (!data)
                    continue;
                const shown = new Set();
                const walk = (iid, depth) => {
                    const i = repo.nodes.get(iid);
                    if (!i || shown.has(iid))
                        return;
                    shown.add(iid);
                    const children = i.childIids.filter(id => repo.nodes.has(id));
                    const expanded = state.filterExpandOverrides[i.key] ?? i.autoExpanded;
                    renderRow(i, depth, !!children.length, expanded);
                    if (expanded)
                        for (const child of children)
                            walk(child, depth + 1);
                };
                if (/^(#?\d+$|https?:\/\/)/i.test(state.query.trim())) {
                    for (const id of data.matchingIids) {
                        const match = repo.nodes.get(id);
                        if (match)
                            renderRow(match, 0, false, false);
                    }
                }
                else
                    for (const id of data.rootIids)
                        walk(id, 0);
                if (data.truncated || !data.available)
                    results.append(createButton(repo.name + (data.truncated ? " · 进入单仓查看全部" : " · 进入单仓同步"), () => this.actions.navigate("list", repo), "workOption"));
            }
        if (!results.querySelector("article"))
            results.append(textSpan(recent ? "暂无阅读记录" : "没有匹配的事项", "empty"));
        byId("resultSummary").textContent = (state.risk ? "有风险的目标 · " : "") + "命中 " + projects.reduce((n, p) => n + (p.data?.matchingIids.length ?? 0), 0) + " / " + projects.reduce((n, p) => n + (p.data?.totalCount ?? 0), 0) + " 条";
        root.replaceChildren(results);
    }
    showDetails(i, proof) {
        const dialog = this.panel(i.repo.name + " #" + i.iid + (proof ? " · 前置依据" : " · 假设完成"));
        const section = (label, ids) => {
            const h = document.createElement("h3");
            h.textContent = label + " " + ids.length;
            dialog.append(h);
            for (const id of ids) {
                const target = i.repo.nodes.get(id);
                if (target)
                    dialog.append(this.itemButton(target));
                else
                    dialog.append(textSpan("#" + id));
                const reason = i.scenario?.reasons.get(id)?.join(" · ");
                if (!proof && reason)
                    dialog.append(textSpan(reason, "workReason"));
            }
        };
        if (proof)
            section("受阻于", i.openBlockerIids);
        else if (i.scenario) {
            section("新增可开工", i.scenario.ready);
            section("解除已知前置，尚不能开工", i.scenario.freed.filter(k => !i.scenario.ready.includes(k)));
            section("仍受阻", i.scenario.still);
        }
        const actions = document.createElement("div");
        actions.className = "actions";
        for (const [action, label] of [["item", "查看原单"], [proof ? "graph" : "sim", proof ? "查看路径" : "在星图中推演"]]) {
            actions.append(createButton(label, () => { this.dialog.close(); this.actions.navigate(action, i.repo, i.iid); }));
        }
        dialog.append(actions);
    }
    async showScope(menu = false, destination) {
        this.scopeRequest?.abort();
        const controller = this.scopeRequest = new AbortController();
        const dialog = this.panel(menu ? "工作空间导航" : destination === "graph" ? "选择一个仓库查看星图" : "仓库范围");
        const option = (label, run) => dialog.append(createButton(label, () => { dialog.close(); run(); }, "workOption"));
        if (menu)
            for (const [key, label] of [["home", "概览"], ["list", "事项"], ["graph", "星图"], ["recent", "最近阅读"]]) {
                option(label, () => this.actions.navigate(key));
            }
        if (!destination)
            option("全部仓库", () => this.actions.navigate("all"));
        for (const p of this.navigation().projects) {
            option(p.platform + " · " + p.path + (p.syncedAt ? " · " + p.syncedAt.slice(0, 10) : ""), () => this.actions.navigate(destination ?? this.navigation().view, p));
        }
        option("选择或添加项目", () => byId("repository").click());
        if (!connectionId)
            return;
        const feedback = textSpan("正在读取已运行的连接…", "workReason");
        dialog.append(feedback);
        try {
            const cards = await listPortfolioConnections(controller.signal);
            if (controller.signal.aborted)
                return;
            feedback.textContent = cards.length ? "仅在此窗口加入已授权的连接。" : "当前没有其他可加入的运行中连接。";
            for (const card of cards) {
                const existing = this.joined.find(a => a.bindingId === card.connectionId);
                const label = (existing ? "移出 " : "加入 ") + card.platform + " · " + card.host + " · " + card.identityUsername;
                const button = createButton(label, async () => {
                    button.disabled = true;
                    try {
                        const access = existing || await joinPortfolioConnection(card, controller.signal);
                        if (controller.signal.aborted)
                            return;
                        if (existing)
                            this.joined = this.joined.filter(a => a !== existing);
                        else
                            this.joined.push(access);
                        this.store();
                        dialog.close();
                        this.actions.navigate("all");
                    }
                    catch (error) {
                        if (!controller.signal.aborted)
                            feedback.textContent = errorText(normalizeError(error));
                        button.disabled = false;
                    }
                }, "workOption");
                dialog.append(button);
            }
        }
        catch (error) {
            if (!controller.signal.aborted)
                feedback.textContent = errorText(normalizeError(error));
        }
    }
}
