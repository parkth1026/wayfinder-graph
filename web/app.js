// Graph 前端：v5 锁定旅程的产品实现。
// 窗口状态（项目/查询/选中/阅读轨迹/视口）保存在本窗口 sessionStorage；同项目数据经后端共享。
// 迟到响应按 epoch 丢弃；30 秒可见增量检查、切回立即检查、隐藏停轮询；手动刷新合并到同一轮后端读取。
import { api, ApiError, basePath, connectionId } from "./api.js";
import { connectEvents, disconnectEvents } from "./events.js";
import { renderGraph } from "./graph.js";
import { openReader, readerBack, renderReader } from "./reader.js";
import { byId, createButton, errorText, labelPlatform, normalizeError, safe, shortDate, shortTime, } from "./dom.js";
// 窗口状态键按 connectionId 分键（A15 实现义务②）：反代形态互不串台；直连形态沿用旧键（老书签状态保留）。
const STORAGE_KEY = connectionId
    ? `graph-window-state-v1:${connectionId}`
    : "graph-window-state-v1";
const PAGE = 100;
const DISCOVERY_DEBOUNCE_MS = 250;
// 原型 live 模式的固定项目映射；无唯一映射时提示选择，不按编号猜同号 Issue。
const LIVE_LEGACY_PROJECT_PATH = "neon/TWE/aes-agent";
function defaultFilters() {
    return {
        state: "all",
        owner: "all",
        type: "all",
        map: "all",
        blocked: "all",
        tags: [],
        tagMatch: "all",
        sort: "updated",
    };
}
function defaultState() {
    return {
        projectId: null,
        view: "list",
        query: "",
        filters: defaultFilters(),
        selected: null,
        graphFocus: null,
        scale: 1,
        collapsed: [],
        scroll: {},
        reader: null,
        cameras: {},
        routeQuery: null,
    };
}
let state = defaultState();
const ctx = {
    state,
    api: api,
    projects: [],
    backendInfo: null,
    authError: null,
    networkError: null,
    syncedAt: null,
    offline: false,
    pendingChanges: null,
    syncing: false,
    detailCache: new Map(),
    listLimit: PAGE,
    epoch: 0,
    projectEpoch: 0,
    data: null,
    staleLinks: new Set(),
    staleLinksTruncated: false,
    linksBlocked: false,
    dom: { mainContent: null },
    save,
    persistHistory: persistHistorySnapshot,
    rememberPosition,
    navigate,
    openReader: (iid) => void openReader(ctx, iid),
    reportError,
};
let syncTimer = null; // 已退役：调度权移至后端（保留变量占位避免散点引用）
let queryDebounce = null;
let historyPersistTimer = null;
// 相机/状态变化后刷新当前历史条目快照（防抖），前进/返回才能恢复画布状态。
function persistHistorySnapshot() {
    if (historyPersistTimer)
        clearTimeout(historyPersistTimer);
    historyPersistTimer = setTimeout(() => {
        try {
            history.replaceState(snapshotState(), "");
        }
        catch {
            /* history 不可用时静默放弃快照 */
        }
    }, 250);
}
// ── 状态持久化（本窗口独立） ──
function save() {
    state.listLimit = ctx.listLimit;
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
    catch {
        /* 存储满时静默丢弃，不影响当前窗口 */
    }
}
function snapshotState() {
    return JSON.parse(JSON.stringify(state));
}
function restoreState() {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw)
            return;
        const saved = JSON.parse(raw);
        if (saved && typeof saved === "object") {
            const partial = saved;
            state = {
                ...defaultState(),
                ...partial,
                filters: { ...defaultFilters(), ...partial.filters },
            };
            ctx.state = state;
            ctx.listLimit = state.listLimit ?? PAGE;
        }
    }
    catch {
        state = defaultState();
        ctx.state = state;
    }
}
function findProjectByRef(ref) {
    return ctx.projects.find((p) => String(p.id) === String(ref) || p.path === ref) ?? null;
}
function currentProject() {
    return findProjectByRef(state.projectId);
}
// ── 历史/深链 ──
function historyPush(leavingSnapshot) {
    try {
        const url = new URL(location.href);
        url.search = "";
        if (state.projectId != null) {
            url.searchParams.set("project", String(currentProject()?.id ?? state.projectId));
            url.searchParams.set("view", state.view);
            const issueRef = state.view === "graph" ? state.graphFocus : state.reader?.id;
            if (issueRef != null)
                url.searchParams.set("issue", String(issueRef));
        }
        state.routeQuery = url.search;
        // 先刷新当前历史条目的快照（含滚动位置），返回时才能恢复离开前的状态。
        history.replaceState(leavingSnapshot ?? snapshotState(), "");
        history.pushState(snapshotState(), "", url);
    }
    catch {
        /* pushState 失败不影响导航 */
    }
    save();
}
function applyRoute() {
    const route = new URLSearchParams(location.search);
    if (state.routeQuery === location.search)
        return;
    state.routeQuery = location.search;
    if (route.get("dataset") === "live") {
        handleLegacyLive(route);
        return;
    }
    const projectRef = route.get("project");
    if (projectRef) {
        const project = findProjectByRef(projectRef);
        if (!project) {
            resetForProject(null);
            return;
        }
        if (String(project.id) !== String(state.projectId)) {
            resetForProject(project.id);
        }
    }
    const view = route.get("view");
    if (view === "list" || view === "tree" || view === "graph")
        state.view = view;
    const iid = Number(route.get("issue"));
    if (Number.isInteger(iid) && iid > 0) {
        state.selected = iid;
        if (state.view === "graph")
            state.graphFocus = iid;
        else
            state.pendingReaderOpen = iid;
    }
}
function handleLegacyLive(route) {
    const iid = Number(route.get("map") ?? route.get("issue"));
    const target = ctx.projects.find((p) => p.path === LIVE_LEGACY_PROJECT_PATH);
    if (target) {
        state.projectId = target.id;
        state.view = "graph";
        if (Number.isInteger(iid) && iid > 0)
            state.graphFocus = iid;
        return;
    }
    const body = byId("legacyBody");
    body.replaceChildren();
    const p = document.createElement("p");
    p.textContent = `该链接来自原型的 live 模式，指向 ${ctx.backendInfo?.source?.baseUrl ?? ""}/${LIVE_LEGACY_PROJECT_PATH}；当前后端尚未加入该项目。`;
    body.append(p);
    const add = document.createElement("button");
    add.className = "primary";
    add.textContent = "加入并打开";
    add.onclick = async () => {
        try {
            const base = ctx.backendInfo?.source.baseUrl.replace(/\/$/, "") ?? "";
            await api.addProject(`${base}/${LIVE_LEGACY_PROJECT_PATH}`);
            await loadProjects();
            const added = ctx.projects.find((proj) => proj.path === LIVE_LEGACY_PROJECT_PATH);
            byId("legacyDialog").close();
            if (added) {
                resetForProject(added.id);
                state.view = "graph";
                state.graphFocus = iid;
                render();
                refreshData();
            }
        }
        catch (error) {
            const fail = document.createElement("p");
            fail.className = "notice";
            fail.textContent = errorText(error);
            body.append(fail);
        }
    };
    body.append(add);
    const note = document.createElement("p");
    note.className = "small muted";
    note.textContent =
        "不会按编号猜测其他项目的同号 Issue；也可以从下面选择已加入的项目（仅切换项目，不套用编号）。";
    body.append(note);
    for (const project of ctx.projects) {
        const button = document.createElement("button");
        button.className = "repo-choice";
        button.textContent = `改为打开：${project.name}`;
        button.onclick = () => {
            byId("legacyDialog").close();
            switchProject(project.id);
        };
        body.append(button);
    }
    byId("legacyDialog").showModal();
}
// ── 数据刷新（epoch 守卫迟到响应） ──
function filterParams(filters = state.filters) {
    return {
        q: state.query,
        state: filters.state,
        owner: filters.owner,
        type: filters.type,
        map: filters.map,
        blocked: filters.blocked,
        tags: filters.tags.join(","),
        tagMatch: filters.tagMatch,
        sort: filters.sort,
    };
}
function filtersActive(filters = state.filters) {
    if (state.query.trim())
        return true;
    return Object.entries(filters).some(([key, value]) => key === "sort" ? false : Array.isArray(value) ? value.length > 0 : value !== "all");
}
async function refreshData() {
    if (!state.projectId) {
        renderNoProject();
        return;
    }
    const projectId = state.projectId;
    const myEpoch = ++ctx.epoch;
    try {
        if (state.view === "graph") {
            let focus = state.graphFocus ?? currentProject()?.firstIssue ?? null;
            if (focus == null) {
                const maps = await api.maps(projectId);
                if (myEpoch !== ctx.epoch)
                    return;
                focus = maps.maps[0]?.iid ?? null;
                state.graphFocus = focus;
            }
            const graphFocus = state.graphFocus;
            if (graphFocus == null) {
                renderEmptyData("该项目快照还没有可作焦点的 Issue；先完成一次同步。");
                return;
            }
            const [graphData, issuesResponse] = await Promise.all([
                api.graph(projectId, graphFocus),
                api.issues(projectId, { ...filterParams(), limit: 500 }),
            ]);
            if (myEpoch !== ctx.epoch)
                return;
            ctx.data = { graph: graphData, issues: issuesResponse };
            ctx.syncedAt = graphData.snapshot.lastSuccessAt;
            ctx.linksBlocked = false;
            // 快照优先（B1/B2）：图按本地快照即渲染；过期 links 节点虚化标注，补齐经 SSE 事件幂等 refetch。
            ctx.staleLinks = new Set(graphData.links?.staleIids ?? []);
            if (graphData.links?.truncated)
                ctx.staleLinksTruncated = true;
            else
                ctx.staleLinksTruncated = false;
            renderGraph(ctx, graphData, new Set(issuesResponse.matchingIids), filtersActive(), ctx.staleLinks);
        }
        else {
            const params = filterParams();
            const issuesResponse = await api.issues(projectId, {
                ...params,
                offset: 0,
                limit: Math.min(500, ctx.listLimit),
            });
            while (issuesResponse.items.length < Math.min(ctx.listLimit, issuesResponse.total)) {
                const next = await api.issues(projectId, {
                    ...params,
                    offset: issuesResponse.items.length,
                    limit: Math.min(500, ctx.listLimit - issuesResponse.items.length),
                });
                if (myEpoch !== ctx.epoch)
                    return;
                if (!next.items.length)
                    break;
                issuesResponse.items.push(...next.items);
            }
            let maps = null;
            if (state.view === "tree")
                maps = await api.maps(projectId);
            if (myEpoch !== ctx.epoch)
                return;
            ctx.data = { issues: issuesResponse, maps };
            ctx.syncedAt = issuesResponse.syncedAt ?? null;
            cacheData(issuesResponse);
            renderListOrTree();
        }
        renderSummary();
        renderSyncButton();
        if (state.pendingReaderOpen) {
            const iid = state.pendingReaderOpen;
            state.pendingReaderOpen = null;
            openReader(ctx, iid);
        }
    }
    catch (error) {
        if (myEpoch !== ctx.epoch)
            return;
        renderErrorState(normalizeError(error));
    }
}
// ── 渲染 ──
function render() {
    document.documentElement.style.setProperty("--scale", String(state.scale));
    document.body.dataset.projectId = state.projectId == null ? "" : String(state.projectId);
    document.body.dataset.view = state.view;
    document.body.dataset.appEpoch = String(ctx.epoch);
    const project = currentProject();
    byId("repository").textContent = project ? `${project.name} ▾` : "选择项目 ▾";
    const identity = byId("identity");
    identity.classList.remove("auth-error");
    if (ctx.networkError) {
        identity.textContent = "本机后端未运行";
        identity.classList.add("auth-error");
    }
    else if (ctx.authError) {
        identity.textContent = `${labelPlatform(ctx.backendInfo)} · ${ctx.backendInfo?.source?.host ?? ""} · 认证不可用（${ctx.authError.code}）`;
        identity.classList.add("auth-error");
    }
    else {
        identity.textContent = `${labelPlatform(ctx.backendInfo)} · ${ctx.backendInfo?.source?.host ?? ""} · ${ctx.backendInfo?.identity?.username ?? "?"}${connectionId != null ? "（经 hub）" : ""}`;
    }
    byId("query").value = state.query;
    document
        .querySelectorAll("[data-view]")
        .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    byId("pageTitle").textContent = state.view === "graph" ? "关系图" : "Issues";
    renderChips();
    renderUpdates();
    if (state.reader)
        renderReader(ctx);
}
function renderSummary() {
    const summary = byId("resultSummary");
    if (state.view === "graph") {
        summary.textContent = "焦点关系范围 · 筛选仅标示命中";
        return;
    }
    const issues = ctx.data?.issues;
    if (!issues) {
        summary.textContent = "";
        return;
    }
    const scopeText = state.view === "tree" ? "归属视图" : "当前仓库";
    const shown = issues.items.length;
    const paging = shown < issues.total ? ` · 已显示 ${shown} / ${issues.total}` : "";
    const stale = ctx.offline ? " · 离线快照" : "";
    summary.textContent = `命中 ${issues.total} / ${issues.knownTotal} 条 · ${scopeText}${paging}${stale}`;
}
function record(n, child = false) {
    const el = document.createElement("article");
    el.className =
        "record" + (state.selected === n.iid ? " selected" : "") + (child ? " tree-child" : "");
    el.dataset.iid = String(n.iid);
    const row = document.createElement("div");
    row.className = "row";
    row.append(createButton(`#${n.iid} ${n.title}`, () => ctx.openReader(n.iid), "title"));
    const status = document.createElement("span");
    status.className = `badge ${n.state === "opened" ? "open" : "closed"}`;
    status.textContent = n.state === "opened" ? "未关闭" : "已关闭";
    row.append(status);
    el.append(row);
    const meta = document.createElement("div");
    meta.className = "metadata";
    meta.textContent = `${n.type} · ${n.assignee || "未分配"} · ${n.mapIid ? `所属 #${n.mapIid}` : "无所属Map"} · ${shortDate(n.updatedAt)}`;
    el.append(meta);
    const tags = document.createElement("div");
    tags.className = "tags";
    const addTag = (t) => tags.append(createButton(t, () => {
        if (!state.filters.tags.includes(t))
            state.filters.tags.push(t);
        ctx.listLimit = PAGE;
        render();
        refreshData();
    }, "tag"));
    n.labels.slice(0, 2).forEach(addTag);
    if (n.labels.length > 2) {
        tags.append(createButton(`+${n.labels.length - 2}`, () => {
            tags.replaceChildren();
            n.labels.forEach(addTag);
        }, "quiet small"));
    }
    el.append(tags);
    const actions = document.createElement("div");
    actions.className = "record-actions";
    if (n.openBlockers > 0) {
        const badge = document.createElement("span");
        badge.className = "badge red";
        badge.textContent = `${n.openBlockers} 个开放 blocker`;
        actions.append(badge);
    }
    actions.append(createButton(n.isMap ? "查看 Map 图" : "查看关系", () => navigate("graph", n.iid), "quiet"));
    el.append(actions);
    return el;
}
function renderListOrTree() {
    const root = byId("mainContent");
    root.replaceChildren();
    const issues = ctx.data?.issues;
    if (!issues)
        return;
    if (!issues.items.length) {
        root.innerHTML =
            '<div class="empty">没有匹配的 Issue。<br>调整或清除筛选，不代表仓库没有数据。</div>';
        return;
    }
    if (state.view === "tree")
        renderTree(root, issues);
    else {
        issues.items.forEach((n) => root.append(record(n)));
    }
    if (issues.items.length < issues.total) {
        const more = createButton(`加载更多（已显示 ${issues.items.length} / ${issues.total}）`, () => {
            ctx.listLimit += PAGE;
            save();
            refreshData();
        }, "loadmore");
        root.append(more);
    }
    root.scrollTop = state.scroll[`${state.projectId}:${state.view}`] ?? 0;
}
function renderTree(root, issues) {
    const maps = [...(ctx.data?.maps?.maps ?? [])];
    for (const row of issues.items) {
        if (row.mapIid != null && !maps.some((map) => map.iid === row.mapIid))
            maps.push({ iid: row.mapIid, title: "归属引用不在当前快照（可能不可读或已删除）" });
    }
    const rows = issues.items;
    const hitIds = new Set(rows.map((r) => r.iid));
    for (const parent of [...maps, { iid: "none", title: "无所属 Map" }]) {
        const parentIid = parent.iid;
        const isNone = parentIid === "none";
        const children = rows.filter((n) => isNone ? !n.isMap && n.mapIid == null : n.mapIid === parentIid);
        const hit = !isNone && hitIds.has(parentIid);
        if (!children.length && !hit)
            continue;
        const header = document.createElement("div");
        header.className = "tree-head";
        const isCollapsed = state.collapsed.includes(parentIid);
        const toggle = createButton(`${isCollapsed ? "▸ " : "▾ "}${isNone ? parent.title : `#${parentIid} ${parent.title}`} · ${children.length} 项`, () => {
            state.collapsed = isCollapsed
                ? state.collapsed.filter((x) => x !== parentIid)
                : [...state.collapsed, parentIid];
            renderListOrTree();
            save();
        }, "quiet");
        toggle.setAttribute("aria-expanded", String(!isCollapsed));
        header.append(toggle);
        if (!isNone) {
            header.append(createButton("阅读 Map", () => ctx.openReader(parentIid), "quiet small"));
            if (!hit) {
                const hint = document.createElement("span");
                hint.className = "muted small";
                hint.textContent = "归属上下文 · 不计入命中";
                header.append(hint);
            }
        }
        root.append(header);
        if (!isCollapsed)
            children.forEach((n) => root.append(record(n, true)));
    }
    if (!root.children.length) {
        root.innerHTML = '<div class="empty">没有匹配的 Issue。</div>';
    }
}
function renderChips() {
    const target = byId("chips");
    target.replaceChildren();
    const labels = {
        state: { open: "未关闭", closed: "已关闭" },
        owner: { "@me": `负责人：我（${ctx.backendInfo?.identity?.username ?? ""}）`, none: "未分配" },
        type: {
            map: "类型：Map",
            task: "类型：Task",
            research: "类型：Research",
            prototype: "类型：Prototype",
            grilling: "类型：Grilling",
            issue: "普通Issue",
        },
        map: { none: "无所属Map" },
        blocked: { yes: "有开放blocker", no: "无开放blocker" },
    };
    const chipKeys = ["state", "owner", "type", "map", "blocked"];
    for (const key of chipKeys) {
        const value = state.filters[key];
        if (value !== "all") {
            target.append(createButton(`${labels[key][value] ?? `所属Map #${value}`} ×`, () => {
                state.filters[key] = "all";
                ctx.listLimit = PAGE;
                render();
                refreshData();
            }, "chip"));
        }
    }
    for (const tag of state.filters.tags) {
        target.append(createButton(`${tag} ×`, () => {
            state.filters.tags = state.filters.tags.filter((x) => x !== tag);
            ctx.listLimit = PAGE;
            render();
            refreshData();
        }, "chip"));
    }
    if (target.children.length) {
        target.append(createButton("清除筛选", () => {
            state.filters = defaultFilters();
            ctx.listLimit = PAGE;
            render();
            refreshData();
        }, "quiet small"));
    }
    byId("filtersButton").textContent =
        `筛选${target.children.length ? ` · ${target.children.length - 1}` : ""}`;
}
function renderNoProject() {
    const root = byId("mainContent");
    root.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.innerHTML = `尚未选择项目。<br>后端绑定一个 ${labelPlatform(ctx.backendInfo)} 身份；检索可访问的项目或粘贴项目地址加入（不需要 clone）。`;
    const pick = createButton("选择项目", () => openRepositoryDialog(), "primary");
    empty.append(document.createElement("br"), pick);
    root.append(empty);
    byId("resultSummary").textContent = "";
    byId("syncButton").textContent = "";
}
function renderEmptyData(message) {
    const root = byId("mainContent");
    root.innerHTML = `<div class="empty">${safe(message)}</div>`;
}
/** 已选项目但首个快照尚未落地时的占位：等待期明确告知在同步，避免残留上一个状态的文案。 */
function renderFirstSyncState(projectName) {
    const root = byId("mainContent");
    root.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = `正在同步 ${projectName} 的首个快照…大仓库会按请求预算分批拉取，可能需要一到两分钟；完成后列表会自动出现。`;
    root.append(empty);
}
function renderErrorState(error) {
    const root = byId("mainContent");
    root.replaceChildren();
    const panel = document.createElement("div");
    panel.className = "auth-panel";
    const title = document.createElement("h2");
    title.textContent = error.code === "NETWORK" ? "无法连接本机后端" : "读取失败";
    panel.append(title);
    const message = document.createElement("p");
    message.textContent = error.message ?? "";
    panel.append(message);
    if (error.action?.label) {
        const action = document.createElement("p");
        action.className = "notice";
        action.textContent = `处置：${error.action.label}`;
        panel.append(action);
    }
    if (error.action?.kind === "external-auth") {
        const code = document.createElement("code");
        code.textContent = `glab auth login --hostname ${ctx.backendInfo?.source?.host ?? ""}`;
        panel.append(code);
    }
    panel.append(createButton(error.retryable ? "重试" : "重新检测", async () => {
        if (error.code.startsWith("AUTH") || error.code === "IDENTITY_CHANGED") {
            await api.authCheck().catch(() => { });
            await loadBackendInfo();
        }
        render();
        refreshData();
    }, "primary"));
    root.append(panel);
    byId("resultSummary").textContent = `错误：${error.code}`;
}
function reportError(error) {
    byId("readerStatus").textContent = errorText(error);
}
// ── 同步调度：调度权在后端，本窗口只订阅（A3–A6）──
// 订阅生命周期即调度信号：可见时连接（新消费者触发必要时的立即补轮 A4），
// 隐藏/关闭时断开（消费者归零 → no-consumer idle A5）。手动刷新仍走 POST /sync（P5）。
let scheduleHint = "";
// ── 关系复验角标（B2/B6）：stale 集合与受阻态来自 graph 响应 links 段与 SSE 事件 ──
const appliedLinksRevision = new Map();
function updateLinksBadge() {
    const badge = document.getElementById("linksBadge");
    if (!badge)
        return;
    if (ctx.linksBlocked) {
        badge.textContent = "复验受阻 · 稍后重试";
        badge.className = "links-badge blocked";
        badge.classList.remove("hidden");
        return;
    }
    const remaining = ctx.staleLinks?.size ?? 0;
    const total = remaining + (ctx.staleLinksTruncated ? 1 : 0); // 截断时至少还有未列出的
    if (remaining > 0 || ctx.staleLinksTruncated) {
        badge.textContent = ctx.staleLinksTruncated
            ? "关系复验中 · 剩 64+ 条"
            : `关系复验中 · 剩 ${remaining} 条`;
        badge.className = "links-badge";
        badge.classList.remove("hidden");
    }
    else {
        badge.classList.add("hidden");
    }
}
function armSync() {
    if (document.visibilityState !== "visible" || !state.projectId || ctx.networkError) {
        disconnectEvents();
        return;
    }
    connectEvents(state.projectId, {
        revision: (info) => void onRevision(info),
        hello: () => {
            if (!ctx.backendDropped)
                return;
            // 断线重连成功：清掉断线态，补拉一次（断线期间可能错过 revision）；视口按 state.scroll 恢复。
            ctx.backendDropped = false;
            renderUpdates();
            void refreshData();
        },
        heartbeat: (info) => {
            // heartbeat = 本项目刚成功检查过一轮：上游失败态随之解除（不必等到有变化的 revision）。
            if (ctx.offline || ctx.backendDropped) {
                ctx.offline = false;
                ctx.backendDropped = false;
                ctx.lastSyncError = null;
                renderUpdates();
            }
            ctx.syncedAt = ctx.syncedAt ?? info.at;
            scheduleHint = info.conditionalHit
                ? `已检查 · 无变化（${info.lastRoundRequests ?? 1} 次请求）`
                : "已检查 · 无变化";
            renderSyncButton();
        },
        schedule: (info) => {
            scheduleHint =
                info.phase === "backoff" && info.nextSyncInMs
                    ? `下次自动检查约 ${Math.max(1, Math.round(info.nextSyncInMs / 1000))} 秒后`
                    : "";
            renderSyncButton();
        },
        "links-reconciled": (info) => {
            // 事件=通知（不含增量数据）；幂等 refetch 整图。revision 仅作 monotonic guard（补齐不递增 revision）。
            const applied = appliedLinksRevision.get(String(info.projectId)) ?? 0;
            if (info.revision < applied)
                return;
            appliedLinksRevision.set(String(info.projectId), info.revision);
            if (String(info.projectId) === String(state.projectId) && state.view === "graph") {
                void refreshData();
            }
        },
        "links-reconcile-blocked": (info) => {
            if (String(info.projectId) !== String(state.projectId))
                return;
            ctx.linksBlocked = true;
            updateLinksBadge();
        },
        error: (data) => {
            ctx.offline = true;
            ctx.lastSyncError = {
                code: data.error.code,
                message: data.error.message,
                retryable: data.error.retryable ?? true,
            };
            renderUpdates();
        },
        dropped: () => {
            ctx.backendDropped = true;
            renderUpdates();
        },
    });
}
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
        if (ctx.networkError)
            void retryBackend();
        armSync();
    }
    else {
        disconnectEvents();
    }
});
/** revision 事件（仅真有变化时发，P10）：拉 synclog 最新一轮拿完整变化清单，复用既有「待查看」流。 */
async function onRevision(info) {
    if (String(info.projectId) !== String(state.projectId))
        return;
    try {
        const log = await api.synclog(info.projectId);
        const newest = [...log.entries]
            .reverse()
            .find((e) => String(e.projectId) === String(info.projectId));
        const changes = newest?.changes;
        if (changes) {
            applyDetectedChanges({
                added: changes.added ?? [],
                updated: changes.updated ?? [],
                removed: changes.removed ?? [],
                stateChanges: [],
                linksAdded: [],
                linksRemoved: [],
            });
        }
        ctx.offline = false;
        ctx.backendDropped = false;
        ctx.syncedAt = info.at;
        renderUpdates();
    }
    catch {
        renderSyncButton();
    }
}
/** 轮次结果里的变化应用到本窗口：待查看条 + 阅读轨迹上的新版本标记（手动同步与 SSE revision 共用）。 */
function applyDetectedChanges(changes) {
    const changeCount = changes.added.length +
        changes.updated.length +
        changes.removed.length +
        changes.linksAdded.length +
        changes.linksRemoved.length;
    if (changeCount <= 0) {
        renderSyncButton();
        return;
    }
    ctx.pendingChanges = changes;
    const updatedIds = new Set(changes.updated);
    if (state.reader) {
        let touched = false;
        if (updatedIds.has(state.reader.id)) {
            state.reader.updatePending = true;
            touched = true;
        }
        for (const entry of state.reader.trail) {
            if (updatedIds.has(entry.id)) {
                entry.updatePending = true;
                touched = true;
            }
        }
        if (touched)
            renderReader(ctx);
    }
    renderUpdates();
}
async function syncNow(reason) {
    if (!state.projectId || ctx.syncing)
        return;
    const projectId = state.projectId;
    const projectEpoch = ctx.projectEpoch;
    ctx.syncing = true;
    renderSyncButton();
    try {
        const result = await api.sync(projectId, reason);
        if (projectEpoch !== ctx.projectEpoch || projectId !== state.projectId)
            return;
        ctx.offline = false;
        ctx.syncedAt = result.lastSuccessAt;
        applyDetectedChanges(result.changes);
        // 已选项目但视图还没有任何数据（首个快照刚落地）时立即补拉；已有数据仍走「变化待查看」，不自动重排。
        if (!ctx.data && state.projectId != null)
            refreshData();
    }
    catch (error) {
        const e = normalizeError(error);
        if (projectEpoch !== ctx.projectEpoch || projectId !== state.projectId)
            return;
        if (e.status === 401 || e.status === 403 || e.status === 404) {
            ctx.detailCache.clear();
            const readerDialog = byId("reader");
            if (readerDialog.open)
                readerDialog.close();
            renderErrorState(e);
            return;
        }
        ctx.offline = true;
        ctx.lastSyncError = e;
        renderUpdates();
    }
    finally {
        if (projectEpoch === ctx.projectEpoch && projectId === state.projectId) {
            ctx.syncing = false;
            renderSyncButton();
        }
    }
}
function renderSyncButton() {
    const b = byId("syncButton");
    if (ctx.syncing) {
        const total = ctx.data?.issues?.total;
        b.textContent = total != null ? `同步中 · 当前 ${total} 条…` : "同步中…";
        return;
    }
    const time = shortTime(ctx.syncedAt);
    b.title = "请后端调度器插入一轮同步；不改变它自己的退避节奏";
    if (ctx.offline || ctx.backendDropped || ctx.offlineSnapshot)
        b.textContent = `离线快照 · ${time || "--:--"}`;
    else if (ctx.syncedAt)
        b.textContent = `已同步 · ${time}${scheduleHint ? ` · ${scheduleHint}` : ""}`;
    else
        b.textContent = "尚未同步";
}
function renderUpdates() {
    const bar = byId("updateBar");
    const offlineLike = Boolean(ctx.offline || ctx.backendDropped || ctx.offlineSnapshot);
    bar.classList.toggle("offline", offlineLike);
    bar.classList.toggle("hidden", !offlineLike && !ctx.pendingChanges);
    bar.replaceChildren();
    bar.dataset.state = ctx.offlineSnapshot
        ? "offline-snapshot"
        : ctx.backendDropped
            ? "backend-dropped"
            : ctx.offline
                ? "sync-failed"
                : ctx.pendingChanges
                    ? "pending"
                    : "";
    if (ctx.offlineSnapshot) {
        bar.append(document.createTextNode(`离线数据 · ${shortTime(ctx.syncedAt) || "--:--"} 快照 · 正在连接本机后端，就绪后自动更新。`));
    }
    else if (ctx.backendDropped) {
        bar.append(document.createTextNode("本机后端连接中断 · 正在自动重连；保留当前快照与阅读位置。 "));
        bar.append(createButton("重新连接", () => location.reload(), "small"));
    }
    else if (ctx.offline &&
        connectionId != null &&
        ctx.lastSyncError?.code === "BACKEND_UNREACHABLE") {
        // A12：后端崩溃横幅（hub 存活所以界面仍在）——重启此连接走 hub spawn。
        bar.append(document.createTextNode("连接的后端已停止 · 数据与登记保留在本机 · "));
        bar.append(createButton("重启此连接", () => {
            void fetch("/api/hub/connections/start", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ connectionId }),
            }).then(() => location.reload());
        }, "small"));
    }
    else if (ctx.offline) {
        const code = ctx.lastSyncError?.code ?? "";
        const lead = code === "RATE_LIMITED"
            ? "更新已延后（上游限流）"
            : code === "NETWORK" && connectionId != null
                ? "hub 未运行。双击 WayfinderGraph.cmd 重启（数据不丢）"
                : code.startsWith("AUTH") || code === "IDENTITY_CHANGED"
                    ? `认证不可用（${code}）`
                    : "连接失败";
        bar.append(document.createTextNode(`${lead} · 保留最后同步的快照，阅读位置不变。 `));
        if (code !== "NETWORK" || connectionId == null)
            bar.append(createButton("重试", () => syncNow("manual"), "small"));
    }
    else if (ctx.pendingChanges) {
        const changes = ctx.pendingChanges;
        const count = changes.added.length +
            changes.updated.length +
            changes.removed.length +
            changes.linksAdded.length +
            changes.linksRemoved.length;
        bar.append(document.createTextNode(`${count} 项变化待查看 · 当前视图未重排 `));
        bar.append(createButton("查看变化", () => openChangesDialog(), "small"));
    }
    renderSyncButton();
}
function openChangesDialog() {
    const changes = ctx.pendingChanges;
    if (!changes)
        return;
    const body = byId("changesBody");
    body.replaceChildren();
    const addSection = (title, lines) => {
        if (!lines.length)
            return;
        const h = document.createElement("h3");
        h.textContent = title;
        body.append(h);
        for (const line of lines) {
            const p = document.createElement("p");
            p.textContent = line;
            body.append(p);
        }
    };
    addSection("新增", changes.added.map((iid) => `#${iid}`));
    addSection("更新", changes.updated.map((iid) => `#${iid}`));
    addSection("状态变化", changes.stateChanges.map((c) => `#${c.iid}：${c.from === "opened" ? "未关闭" : "已关闭"} → ${c.to === "opened" ? "未关闭" : "已关闭"}`));
    addSection("移除", changes.removed.map((iid) => `#${iid}`));
    addSection("关联变化", [
        ...(changes.linksAdded.length
            ? [
                `新增关联 ${changes.linksAdded.length} 条（如 #${changes.linksAdded[0]?.[0]} ↔ #${changes.linksAdded[0]?.[1]}）`,
            ]
            : []),
        ...(changes.linksRemoved.length ? [`移除关联 ${changes.linksRemoved.length} 条`] : []),
    ]);
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = "加载后更新数据，保持当前选择和视口；列表可显式重新排序。";
    body.append(notice);
    const load = document.createElement("button");
    load.className = "primary";
    load.textContent = "加载这批更新";
    load.onclick = async () => {
        const changesToApply = ctx.pendingChanges;
        ctx.pendingChanges = null;
        const readingTop = byId("readerScroll").scrollTop;
        rememberPosition();
        if (state.reader && changesToApply?.updated.includes(state.reader.id)) {
            state.reader.updatePending = true;
        }
        await refreshData();
        render();
        renderUpdates();
        if (state.reader) {
            renderReader(ctx);
            byId("readerScroll").scrollTop = readingTop;
        }
        byId("changesDialog").close();
    };
    body.append(load);
    byId("changesDialog").showModal();
}
// ── 导航 ──
function rememberPosition() {
    const content = byId("mainContent");
    if (content && state.projectId)
        state.scroll[`${state.projectId}:${state.view}`] = content.scrollTop;
    save();
}
function navigate(view, id) {
    rememberPosition();
    const leaving = snapshotState();
    state.view = view;
    if (id) {
        state.selected = id;
        state.graphFocus = id;
    }
    state.reader = null;
    historyPush(leaving);
    render();
    refreshData();
}
function resetForProject(projectId) {
    ctx.projectEpoch++;
    ctx.epoch++;
    ctx.syncing = false;
    if (queryDebounce)
        clearTimeout(queryDebounce);
    if (historyPersistTimer)
        clearTimeout(historyPersistTimer);
    state.projectId = projectId;
    state.view = "list";
    state.query = "";
    state.filters = defaultFilters();
    state.collapsed = [];
    state.selected = null;
    state.graphFocus = null;
    state.reader = null;
    state.pendingReaderOpen = null;
    ctx.offline = false;
    ctx.pendingChanges = null;
    ctx.detailCache.clear();
    ctx.listLimit = PAGE;
    state.listLimit = PAGE;
    ctx.data = null;
    ctx.syncedAt = null;
}
async function switchProject(projectId) {
    rememberPosition();
    const leaving = snapshotState();
    resetForProject(projectId);
    byId("repositoryDialog").close();
    historyPush(leaving);
    render();
    await ensureProjectSynced();
    refreshData();
    armSync();
}
async function ensureProjectSynced() {
    try {
        const list = await api.projects();
        ctx.projects = list.projects;
        const project = findProjectByRef(state.projectId);
        if (!project)
            return;
        if (!project.snapshot?.lastSuccessAt) {
            // 首个快照落地前先占位；首次同步可能持续数十秒，期间不能沿用上一个视图的残留文案。
            renderFirstSyncState(project.name);
            await syncNow("manual");
        }
        else {
            ctx.syncedAt = project.snapshot.lastSuccessAt;
        }
    }
    catch (error) {
        const e = normalizeError(error);
        if (e.code === "NETWORK")
            ctx.networkError = e;
        else if (e.code.startsWith("AUTH") ||
            e.code === "AUTH_ADAPTER_MISSING" ||
            e.code === "IDENTITY_CHANGED") {
            ctx.authError = e;
        }
    }
}
// ── 对话框 ──
let draftFilters = null;
function openFilters() {
    draftFilters = JSON.parse(JSON.stringify(state.filters));
    mountFilters();
    byId("filtersDialog").showModal();
}
function mountFilters() {
    const rows = ctx.data?.issues?.items ?? [];
    const mapping = {
        fState: "state",
        fOwner: "owner",
        fType: "type",
        fMap: "map",
        fBlocked: "blocked",
        fSort: "sort",
    };
    const maps = ctx.data?.maps?.maps ?? [];
    if (state.view !== "tree" && !maps.length && rows.length && state.projectId != null) {
        // 列表模式下也提供 Map 下拉；轻量补拉。
        api
            .maps(state.projectId)
            .then((response) => {
            if (draftFilters) {
                ctx.data = { ...ctx.data, maps: response };
                const select = byId("fMap");
                const current = select.value;
                fillMapOptions(select, response.maps);
                select.value = current || "all";
            }
        })
            .catch(() => { });
    }
    const ownerSelect = byId("fOwner");
    const me = ctx.backendInfo?.identity?.username;
    ownerSelect.innerHTML =
        '<option value="all">所有人</option>' +
            (me ? `<option value="@me">${me}（我）</option>` : "") +
            '<option value="none">未分配</option>' +
            (ctx.data?.issues?.facets?.owners ?? [])
                .filter((name) => name !== me)
                .map((name) => `<option value="${safe(name)}">${safe(name)}</option>`)
                .join("");
    fillMapOptions(byId("fMap"), maps);
    for (const [id, key] of Object.entries(mapping)) {
        const select = byId(id);
        select.value = draftFilters ? draftFilters[key] : state.filters[key];
        select.onchange = () => {
            if (!draftFilters)
                return;
            draftFilters[key] = select.value;
            previewFilters();
        };
    }
    const tagsContainer = byId("filterTags");
    tagsContainer.replaceChildren();
    for (const tag of ctx.data?.issues?.facets?.tags ?? []) {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = draftFilters?.tags.includes(tag) ?? false;
        box.onchange = () => {
            if (!draftFilters)
                return;
            draftFilters.tags = box.checked
                ? [...draftFilters.tags, tag]
                : draftFilters.tags.filter((t) => t !== tag);
            previewFilters();
        };
        label.append(box, document.createTextNode(` ${tag}`));
        tagsContainer.append(label);
    }
    document.querySelectorAll('[name="tagMatch"]').forEach((radio) => {
        radio.checked = radio.value === (draftFilters?.tagMatch ?? state.filters.tagMatch);
        radio.onchange = () => {
            if (!draftFilters)
                return;
            draftFilters.tagMatch = radio.value;
            previewFilters();
        };
    });
    previewFilters();
}
function fillMapOptions(select, maps) {
    select.innerHTML =
        '<option value="all">全部归属</option><option value="none">无所属 Map</option>' +
            maps.map((m) => `<option value="${m.iid}">#${m.iid} ${safe(m.title)}</option>`).join("");
}
let previewDebounce = null;
function previewFilters() {
    if (previewDebounce)
        clearTimeout(previewDebounce);
    previewDebounce = setTimeout(async () => {
        if (!draftFilters)
            return;
        if (state.projectId == null)
            return;
        try {
            const response = await api.issues(state.projectId, {
                ...filterParams(draftFilters),
                offset: 0,
                limit: 1,
            });
            if (draftFilters)
                byId("filterPreview").textContent =
                    `应用后命中 ${response.total} 条；当前主视图尚未改变。`;
        }
        catch {
            byId("filterPreview").textContent = "预览失败；应用后以实际结果为准。";
        }
    }, 200);
}
// ── 选择项目（发现 + 已加入 + 地址） ──
let discoverySeq = 0;
let discoveryTimer = null;
let discoveryBusy = false;
let latestDiscovery = null;
function platformScopeLine() {
    const platform = ctx.backendInfo?.platform ?? ctx.backendInfo?.source?.platform;
    return platform === "github"
        ? "当前凭据可访问的自有、协作、组织参与仓库"
        : "仅成员项目 · 名称与完整命名空间检索";
}
function openRepositoryDialog() {
    byId("repoScopeNote").textContent = platformScopeLine();
    const note = byId("repoBindingNote");
    note.textContent = ctx.authError
        ? `后端认证不可用（${ctx.authError.code}）；先完成外部处置再检测。`
        : `后端绑定 ${labelPlatform(ctx.backendInfo)} / ${ctx.backendInfo?.identity?.username ?? "?"}，仅切换项目，不切换身份。`;
    renderRepositoryOptions();
    resetDiscovery();
    byId("repositoryFeedback").textContent =
        "地址在绑定实例内且 Issue API 有权读取即可加入，不需要 clone。";
    byId("repositoryDialog").showModal();
}
function renderRepositoryOptions() {
    const options = byId("repositoryOptions");
    options.replaceChildren();
    for (const project of ctx.projects) {
        const choice = createButton("", () => {
            // 重复选择已加入项目：后端幂等，前端直接切换，不重复建。
            byId("repositoryDialog").close();
            switchProject(project.id);
        }, "repo-choice");
        const line = document.createElement("div");
        line.className = "row between";
        const name = document.createElement("strong");
        name.textContent = `${project.name}${String(project.id) === String(state.projectId) ? " · 当前" : ""}`;
        line.append(name);
        choice.append(line);
        const path = document.createElement("div");
        path.className = "repo-path";
        path.textContent = project.path;
        choice.append(path);
        options.append(choice);
    }
    if (!ctx.projects.length) {
        const p = document.createElement("p");
        p.className = "muted small";
        p.textContent = "常用仓库为空。";
        options.append(p);
    }
}
function discoveryHint(text) {
    byId("projectFeedback").textContent = text;
}
/** 错误条渲染进候选容器：展示 error.message 与重试按钮，与空结果区分。 */
function renderDiscoveryError(error) {
    const list = byId("projectDiscoveryResults");
    list.replaceChildren();
    const bar = document.createElement("div");
    bar.className = "discovery-error";
    const text = document.createElement("span");
    text.textContent = error.message ?? "项目检索失败";
    bar.append(text);
    bar.append(createButton("重试", () => {
        void runDiscovery(false);
    }, "discovery-retry"));
    list.append(bar);
    discoveryHint(error.action?.label ? `处置：${error.action.label}` : "");
}
function discoveryAccessBadge(access) {
    if (access === "readable")
        return { label: "可读", className: "green" };
    if (access === "disabled")
        return { label: "Issue 功能禁用", className: "red" };
    return { label: "未检测", className: "neutral" };
}
function discoveryItemButton(item) {
    const button = document.createElement("button");
    button.className = "project-option";
    button.dataset.projectId = String(item.id);
    button.dataset.path = item.pathWithNamespace;
    const head = document.createElement("div");
    head.className = "row between";
    const name = document.createElement("strong");
    name.textContent = item.name;
    head.append(name);
    const badge = document.createElement("span");
    const access = discoveryAccessBadge(item.issueAccess);
    badge.className = `badge ${access.className} project-access`;
    badge.textContent = access.label;
    head.append(badge);
    button.append(head);
    const path = document.createElement("div");
    path.className = "repo-path";
    path.textContent = item.pathWithNamespace;
    button.append(path);
    button.onclick = () => {
        void selectDiscoveryItem(item);
    };
    return button;
}
function renderDiscoveryItems(items, newIds = new Set()) {
    const list = byId("projectDiscoveryResults");
    list.replaceChildren();
    if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "discovery-empty";
        empty.textContent = "没有匹配项目";
        list.append(empty);
        discoveryHint("");
        return;
    }
    for (const item of items) {
        const button = discoveryItemButton(item);
        if (newIds.has(String(item.id))) {
            // mock ⑩：复验新增项追加在末尾并高亮，已有条目位置不动。
            button.classList.add("new-hit");
            const badge = document.createElement("span");
            badge.className = "badge green";
            badge.textContent = "复验新增";
            button.querySelector(".row")?.append(badge);
        }
        list.append(button);
    }
    discoveryHint(`命中 ${items.length} 个项目`);
}
function resetDiscovery() {
    // 递增序号使所有在途响应迟到即弃。
    discoverySeq += 1;
    if (discoveryTimer)
        clearTimeout(discoveryTimer);
    discoveryTimer = null;
    discoveryBusy = false;
    latestDiscovery = null;
    byId("projectQuery").value = "";
    byId("projectDiscoveryResults").replaceChildren();
    discoveryHint("输入关键词检索当前身份可访问的项目；回车选择第一项。");
}
function scheduleDiscovery() {
    if (discoveryTimer)
        clearTimeout(discoveryTimer);
    discoveryTimer = setTimeout(() => {
        discoveryTimer = null;
        void runDiscovery(false);
    }, DISCOVERY_DEBOUNCE_MS);
}
/** 检索可访问项目；请求带序号，迟到响应（seq 落后）直接丢弃，不覆盖新查询的列表。
 * 冷态（mock ⑧）轮询扫描进度；热态缓存过期（⑨）先交旧列表，后台复验完成（⑩）新增项追加在末尾。 */
async function runDiscovery(autoSelect, revalidation) {
    const input = byId("projectQuery");
    const query = input.value.trim();
    const list = byId("projectDiscoveryResults");
    const feedback = byId("projectFeedback");
    if (discoveryTimer) {
        clearTimeout(discoveryTimer);
        discoveryTimer = null;
    }
    if (!query) {
        discoverySeq += 1;
        latestDiscovery = null;
        list.replaceChildren();
        discoveryHint("输入关键词检索当前身份可访问的项目；回车选择第一项。");
        return;
    }
    const seq = revalidation ? discoverySeq : ++discoverySeq;
    const started = performance.now();
    let progressTimer = null;
    if (!revalidation) {
        list.replaceChildren();
        discoveryHint("正在检索项目…（冷加载：完整枚举成员项目，大实例首次约需数秒）");
        progressTimer = setInterval(() => {
            void api
                .discoveryProgress()
                .then((p) => {
                if (seq !== discoverySeq || !p.progress || !progressTimer)
                    return;
                const pr = p.progress;
                const used = ((Date.now() - pr.startedAt) / 1000).toFixed(1);
                discoveryHint(`正在扫描成员项目 · 第 ${pr.pagesDone} / ${pr.totalPages ?? "?"} 页 · 已发现 ${pr.found} 个 · 已用 ${used}s · 上限 ${(p.budgetMs / 1000).toFixed(1)}s`);
                feedback.dataset.progress = `${pr.pagesDone}/${pr.totalPages ?? "?"}`;
            })
                .catch(() => { });
        }, 150);
    }
    try {
        const response = await api.projectDiscovery(query);
        if (seq !== discoverySeq)
            return;
        let items = response.items;
        const added = new Set();
        if (revalidation) {
            const before = new Set(revalidation.previous.map((i) => String(i.id)));
            const now = new Set(items.map((i) => String(i.id)));
            const kept = revalidation.previous.filter((i) => now.has(String(i.id)));
            const fresh = items.filter((i) => !before.has(String(i.id)));
            for (const item of fresh)
                added.add(String(item.id));
            items = [...kept, ...fresh];
        }
        latestDiscovery = { query, items };
        renderDiscoveryItems(items, added);
        const cache = response.cache;
        const took = Math.round(performance.now() - started);
        if (cache?.state === "stale") {
            discoveryHint(`命中 ${items.length} 个项目 · 快照 ${shortTime(cache.fetchedAt) || "--:--"}（后台复验中，稍后自动刷新）· 缓存命中 ${took}ms`);
            const attempt = (revalidation?.attempt ?? 0) + 1;
            if (attempt <= 15)
                setTimeout(() => {
                    if (seq === discoverySeq && latestDiscovery?.query === query)
                        void runDiscovery(false, { previous: items, attempt });
                }, 800);
        }
        else if (revalidation) {
            discoveryHint(`命中 ${items.length} 个项目 · 快照 ${shortTime(cache?.fetchedAt) || "--:--"} · 后台复验完成：新增 ${added.size} 个（追加在末尾），已有条目位置不变`);
            feedback.dataset.revalidated = "1";
        }
        else if (cache?.state === "fresh" && cache.fetchedAt) {
            discoveryHint(`命中 ${items.length} 个项目 · 快照 ${shortTime(cache.fetchedAt)} · ${took}ms`);
        }
        if (autoSelect && items.length)
            void selectDiscoveryItem(items[0]);
    }
    catch (error) {
        if (seq !== discoverySeq)
            return;
        latestDiscovery = null;
        renderDiscoveryError(normalizeError(error));
    }
    finally {
        if (progressTimer)
            clearInterval(progressTimer);
        progressTimer = null;
    }
}
/** 选择发现结果：已加入项目直接切换；新项目按完整路径加入并完成选择核验后切换。 */
async function selectDiscoveryItem(item) {
    if (discoveryBusy)
        return;
    const existing = findProjectByRef(item.id);
    if (existing) {
        byId("repositoryDialog").close();
        switchProject(existing.id);
        return;
    }
    discoveryBusy = true;
    discoveryHint("正在核验并加入所选项目…");
    try {
        // 新项目先按完整路径加入（成员与 Issue 权限核验），再走选择核验；错误统一呈现且弹窗保留。
        const added = await api.addProject(item.pathWithNamespace);
        await api.projectSelection(added.project.id);
        await loadProjects();
        byId("repositoryDialog").close();
        switchProject(added.project.id);
    }
    catch (error) {
        renderDiscoveryError(normalizeError(error));
        discoveryHint("");
    }
    finally {
        discoveryBusy = false;
    }
}
function mountConnectionInfo() {
    const info = byId("connectionInfo");
    const backend = ctx.backendInfo;
    info.textContent = backend
        ? `${labelPlatform(backend)} · ${backend.source?.host ?? ""} · ${backend.identity?.username ?? "?"}（${backend.backendId}）`
        : "未连接";
}
/** 切换连接（mock ④⑤）：直连形态保持 v1.2.0 原样（K6）；反代形态经 hub 端点——
 * 未运行连接「启动并切换」（异步先进入）、在跑连接经 /c/{id}/ 切换、直连模式卡跳其端口、底部添加入口。 */
async function openConnectionDialog() {
    const list = byId("connectionList");
    list.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "small muted";
    loading.textContent = "正在读取本机连接…";
    list.append(loading);
    byId("connectionDialog").showModal();
    try {
        if (connectionId != null) {
            const response = await fetch("/api/hub/connections").then((r) => r.json());
            list.replaceChildren();
            for (const connection of response.connections)
                list.append(hubConnectionCard(connection));
            const addRow = document.createElement("div");
            addRow.className = "connection-card";
            addRow.innerHTML =
                '<p class="small muted">添加新实例：粘贴实例地址走本地凭据检测（hub 零上游）。缓存按平台+实例+身份分目录，切换不清空。</p>';
            const addButton = document.createElement("button");
            addButton.className = "small";
            addButton.textContent = "去连接首页添加…";
            addButton.onclick = () => location.assign("/?add=1");
            addRow.append(addButton);
            list.append(addRow);
        }
        else {
            const response = await api.connections();
            list.replaceChildren();
            for (const connection of response.connections)
                list.append(connectionCard(connection));
        }
    }
    catch (error) {
        loading.textContent = `读取失败：${errorText(error)}`;
    }
}
/** 反代形态的连接卡（mock ⑤）：启动并切换 / 新窗口打开 / 直连模式卡（K13：hub 不代理不重启）。 */
function hubConnectionCard(connection) {
    const card = document.createElement("div");
    card.className = `connection-card${connection.connectionId === connectionId ? " selected" : ""}`;
    card.setAttribute("role", "listitem");
    card.dataset.backendId = connection.connectionId;
    const text = document.createElement("div");
    text.className = "grow";
    const name = document.createElement("strong");
    name.textContent = `${connection.identityUsername || "?"} @ ${connection.host}`;
    const meta = document.createElement("p");
    const platform = connection.platform === "github" ? "GitHub" : "GitLab";
    const status = connection.starting ? "启动中…" : connection.running ? "运行中" : "未运行";
    meta.textContent = `${platform} · ${status} · v${connection.productVersion ?? "?"}${connection.directOnly ? " · 直连模式（非 hub 启动）" : ""}`;
    text.append(name, meta);
    card.append(text);
    if (connection.directOnly) {
        const hint = document.createElement("span");
        hint.className = "small muted";
        hint.textContent = "非 hub 启动的后端";
        card.append(hint);
        card.append(createButton("直连打开 ↗", () => {
            if (connection.entry)
                window.open(connection.entry, "_blank", "noopener");
        }, "small"));
        return card;
    }
    if (connection.connectionId === connectionId) {
        const badge = document.createElement("span");
        badge.className = "badge green";
        badge.textContent = "使用中";
        card.append(badge);
        card.append(createButton("新窗口打开", () => window.open(location.href, "_blank", "noopener"), "small"));
        return card;
    }
    card.append(createButton(connection.running ? "本窗口切换" : "启动并切换", () => {
        void (async () => {
            try {
                // 异步先进入（A-3/A4）：start 立即返回 entry，就绪状态由 /c/{id}/ 转场壳回填。
                const result = await fetch("/api/hub/connections/start", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ connectionId: connection.connectionId }),
                }).then((r) => r.json());
                if (result?.entry)
                    location.assign(result.entry);
                else
                    alert(`无法进入连接：${result?.error?.message ?? "未知错误"}`);
            }
            catch {
                alert("无法进入连接：hub 不可达");
            }
        })();
    }, "small"));
    card.append(createButton("新窗口打开", () => {
        window.open(`/c/${encodeURIComponent(connection.connectionId)}/`, "_blank", "noopener");
    }, "small"));
    return card;
}
function connectionCard(connection) {
    const card = document.createElement("div");
    card.className = `connection-card${connection.current ? " selected" : ""}`;
    card.setAttribute("role", "listitem");
    card.dataset.backendId = connection.backendId;
    const text = document.createElement("div");
    text.className = "grow";
    const name = document.createElement("strong");
    name.textContent = `${connection.identityUsername || "?"} @ ${connection.host}`;
    const meta = document.createElement("p");
    const platform = connection.platform === "github" ? "GitHub" : "GitLab";
    const status = connection.current ? "当前连接" : connection.running ? "运行中" : "未运行";
    meta.textContent = `${platform} · ${status} · 端口 ${connection.port || "?"} · 版本 ${connection.productVersion ?? "?"}`;
    text.append(name, meta);
    card.append(text);
    const url = `http://127.0.0.1:${connection.port}/`;
    if (connection.current) {
        const badge = document.createElement("span");
        badge.className = "badge green";
        badge.textContent = "使用中";
        card.append(badge);
        card.append(createButton("新窗口打开", () => window.open(location.href, "_blank", "noopener"), "small"));
    }
    else if (connection.running) {
        card.append(createButton("本窗口切换", () => location.assign(url), "small"));
        card.append(createButton("新窗口打开", () => window.open(url, "_blank", "noopener"), "small"));
    }
    else {
        const hint = document.createElement("span");
        hint.className = "small muted";
        hint.textContent = "未运行 · 运行 WayfinderGraph.cmd --pick 选择该身份启动";
        card.append(hint);
    }
    return card;
}
function formatBytes(bytes) {
    const n = Number(bytes ?? 0);
    if (!Number.isFinite(n) || n <= 0)
        return "0 KB";
    return n >= 1024 * 1024
        ? `${(n / 1024 / 1024).toFixed(1)} MB`
        : `${Math.max(1, Math.round(n / 1024))} KB`;
}
/** mock ⑪⑫⑬：诊断入口与字段；生成后显示 zip 路径、大小与自报脱敏计数。 */
async function mountDiagnostics() {
    const info = byId("diagInfo");
    const fields = byId("diagFields");
    const result = byId("diagResult");
    const button = byId("diagButton");
    fields.replaceChildren();
    try {
        const diag = await api.diagnostics();
        info.textContent = `版本 ${String(diag.productVersion ?? "?")} · Node ${String(diag.nodeVersion ?? "?")} · 端口 ${String(diag.port ?? "?")} · 身份 ${String(diag.identityUsername ?? "?")} · 日志 ${String(diag.logFile ?? "（未启用）")}`;
        const io = (diag.io ?? {});
        const rate = (diag.rateLimit ?? {});
        const upstream = (diag.upstream ?? {});
        const rows = [
            ["产品与版本", `${String(diag.product ?? "?")} ${String(diag.productVersion ?? "?")}`],
            ["数据目录", String(diag.dataRoot ?? diag.dataDir ?? "?")],
            ["后端", `127.0.0.1:${String(diag.port ?? "?")} · Node ${String(diag.nodeVersion ?? "?")}`],
            ["单轮写入", `${formatBytes(io.lastRoundWriteBytes)} · ${io.lastRoundWriteCount ?? 0} 次`],
            [
                "限流器剩余配额",
                `${rate.available ?? "?"} / ${rate.capacity ?? "?"}${rate.retryAfterUntil ? ` · 限流至 ${new Date(rate.retryAfterUntil).toLocaleTimeString()}` : ""}`,
            ],
            [
                "本小时上游请求",
                `${upstream.lastHourRequests ?? 0} 次（每项目上限 ${upstream.steadyBudgetPerHour ?? 60}）`,
            ],
            ["日志文件", String(diag.logFile ?? "（未启用）")],
        ];
        for (const [label, value] of rows) {
            const row = document.createElement("div");
            row.className = "status-item";
            row.dataset.field = label;
            const key = document.createElement("span");
            key.className = "muted";
            key.textContent = label;
            const val = document.createElement("span");
            val.textContent = value;
            row.append(key, val);
            fields.append(row);
        }
    }
    catch {
        info.textContent = "诊断信息不可用（后端未连接）";
    }
    button.onclick = async () => {
        button.disabled = true;
        result.textContent = "正在生成诊断包…";
        try {
            const payload = await api.diagnosticsPackage();
            result.textContent = `诊断包已生成 · ${formatBytes(payload.zipBytes)}：${payload.zipPath}（脱敏 ${payload.redactionCount ?? 0} 处；不含 token，可直接发送）`;
        }
        catch (error) {
            result.textContent = `生成失败：${errorText(error)}`;
        }
        finally {
            button.disabled = false;
        }
    };
}
function mountScaleOptions() {
    const target = byId("scaleOptions");
    target.replaceChildren();
    for (const scale of [0.75, 0.85, 1, 1.1, 1.25]) {
        target.append(createButton(`${Math.round(scale * 100)}%`, () => {
            state.scale = scale;
            document.documentElement.style.setProperty("--scale", String(scale));
            save();
            mountScaleOptions();
        }, state.scale === scale ? "primary" : ""));
    }
}
// ── 事件接线 ──
function wireEvents() {
    document
        .querySelectorAll("[data-close]")
        .forEach((b) => (b.onclick = () => byId(b.dataset.close ?? "").close()));
    document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => {
        const view = b.dataset.view === "tree" || b.dataset.view === "graph" ? b.dataset.view : "list";
        navigate(view, view === "graph" ? (state.selected ?? state.graphFocus ?? undefined) : undefined);
    }));
    document.querySelectorAll("[data-reader-tab]").forEach((b) => (b.onclick = async () => {
        if (!state.reader)
            return;
        state.reader.tabScroll ??= {};
        state.reader.tabScroll[state.reader.tab] = byId("readerScroll").scrollTop;
        const next = b.dataset.readerTab;
        if (next !== "body" && next !== "relations" && next !== "comments" && next !== "prompt")
            return;
        state.reader.tab = next;
        await renderReader(ctx);
        byId("readerScroll").scrollTop = state.reader.tabScroll?.[next] ?? 0;
    }));
    byId("readerBack").onclick = () => readerBack(ctx);
    byId("readerGraph").onclick = () => {
        const id = state.reader?.id;
        byId("reader").close();
        if (id != null)
            navigate("graph", id);
    };
    byId("copyLink").onclick = async () => {
        const id = state.reader?.id;
        if (id == null)
            return;
        const url = new URL(location.href);
        url.search = "";
        url.searchParams.set("project", String(currentProject()?.id ?? state.projectId));
        url.searchParams.set("view", "list");
        url.searchParams.set("issue", String(id));
        try {
            await navigator.clipboard.writeText(url.href);
            byId("readerStatus").textContent = "链接已复制";
        }
        catch {
            byId("readerStatus").textContent = "浏览器未允许剪贴板写入";
        }
    };
    byId("reader").addEventListener("close", () => {
        state.reader = null;
        save();
        render();
        refreshData();
    });
    byId("readerScroll").addEventListener("scroll", () => {
        if (!state.reader)
            return;
        state.reader.tabScroll ??= {};
        state.reader.tabScroll[state.reader.tab] = byId("readerScroll").scrollTop;
        save();
    }, { passive: true });
    byId("query").addEventListener("input", () => {
        state.query = byId("query").value;
        state.scroll[`${state.projectId}:${state.view}`] = 0;
        ctx.listLimit = PAGE;
        if (queryDebounce)
            clearTimeout(queryDebounce);
        queryDebounce = setTimeout(() => {
            render();
            refreshData();
        }, 200);
        save();
    });
    byId("filtersButton").onclick = openFilters;
    byId("applyFilters").onclick = () => {
        if (!draftFilters)
            return;
        state.filters = JSON.parse(JSON.stringify(draftFilters));
        state.collapsed = [];
        state.scroll[`${state.projectId}:${state.view}`] = 0;
        ctx.listLimit = PAGE;
        byId("filtersDialog").close();
        render();
        refreshData();
    };
    byId("resetDraftFilters").onclick = () => {
        draftFilters = defaultFilters();
        mountFilters();
    };
    byId("repository").onclick = openRepositoryDialog;
    const discoveryInput = byId("projectQuery");
    discoveryInput.addEventListener("input", () => scheduleDiscovery());
    discoveryInput.addEventListener("keydown", (event) => {
        if (event.key !== "Enter")
            return;
        event.preventDefault();
        const value = discoveryInput.value.trim();
        if (!value)
            return;
        // 已有当前关键词的最新结果：直接选第一项；空结果时空态已呈现，弹窗保留。
        if (latestDiscovery && latestDiscovery.query === value) {
            if (latestDiscovery.items.length)
                void selectDiscoveryItem(latestDiscovery.items[0]);
            return;
        }
        // 立即按最新输入查询，响应回来后自动选择第一项（无匹配则显示空态）。
        void runDiscovery(true);
    });
    byId("checkRepository").onclick = async () => {
        const address = byId("repositoryAddress").value.trim();
        const feedback = byId("repositoryFeedback");
        if (!address) {
            feedback.textContent = "请先填写项目地址。";
            return;
        }
        feedback.textContent = "检测中…";
        try {
            const result = await api.addProject(address);
            feedback.textContent = "检测通过，已加入常用仓库。";
            await loadProjects();
            byId("repositoryDialog").close();
            switchProject(result.project.id);
        }
        catch (error) {
            const e = normalizeError(error);
            feedback.textContent = e.disposition ? e.disposition() : errorText(error);
            if (e.action?.kind === "external-auth") {
                const code = document.createElement("code");
                code.textContent = `glab auth login --hostname ${ctx.backendInfo?.source?.host ?? ""}`;
                feedback.append(document.createElement("br"), code);
            }
        }
    };
    byId("settingsButton").onclick = () => {
        mountConnectionInfo();
        void mountDiagnostics();
        mountScaleOptions();
        byId("displayDialog").showModal();
    };
    byId("connectionButton").onclick = () => void openConnectionDialog();
    byId("syncButton").onclick = () => syncNow("manual");
    window.addEventListener("popstate", (event) => {
        if (historyPersistTimer)
            clearTimeout(historyPersistTimer);
        if (event.state && typeof event.state === "object") {
            ctx.projectEpoch++;
            ctx.epoch++;
            ctx.syncing = false;
            ctx.offline = false;
            ctx.pendingChanges = null;
            ctx.detailCache.clear();
            ctx.listLimit = PAGE;
            const restored = event.state;
            state = {
                ...defaultState(),
                ...restored,
                filters: { ...defaultFilters(), ...restored.filters },
            };
            ctx.state = state;
            ctx.listLimit = state.listLimit ?? PAGE;
            render();
            refreshData();
            armSync();
            if (state.reader) {
                renderReader(ctx);
                byId("reader").showModal();
            }
        }
    });
    window.addEventListener("pagehide", () => {
        rememberPosition();
        save();
    });
    byId("mainContent").addEventListener("scroll", () => {
        if (state.projectId)
            state.scroll[`${state.projectId}:${state.view}`] =
                byId("mainContent").scrollTop;
    }, { passive: true });
}
async function loadBackendInfo() {
    try {
        ctx.networkError = null;
        ctx.backendInfo = await api.backend();
        ctx.authError =
            ctx.backendInfo.auth?.status === "error" && ctx.backendInfo.auth.error
                ? { ...ctx.backendInfo.auth.error }
                : null;
        writeOffline(() => { });
    }
    catch (error) {
        ctx.networkError = normalizeError(error);
    }
}
// ── 冷启动状态条（mock ①②）与 G' 2×2 首屏 ──
const BOOT_BUDGET_MS = 2500;
const BOOT_GIVE_UP_MS = 15000;
/** 离线快照：按身份（backendId）保存首屏所需的最少数据，跨窗口共享（数据，不是窗口私有状态 K6）。 */
// 离线快照键同样按 connectionId 分键（A15 实现义务②）；直连形态沿用旧键。
const OFFLINE_KEY = connectionId
    ? `wayfinder-graph-offline-v1:${connectionId}`
    : "wayfinder-graph-offline-v1";
const OFFLINE_PROJECT_LIMIT = 6;
function readOffline() {
    try {
        const raw = localStorage.getItem(OFFLINE_KEY);
        return raw ? JSON.parse(raw) : null;
    }
    catch {
        return null;
    }
}
/** 写离线快照；后端身份变了（同端口换了身份）先整份丢弃，不让离线视图混用两个身份的数据。 */
function writeOffline(patch) {
    const info = ctx.backendInfo;
    if (!info || ctx.offlineSnapshot)
        return;
    try {
        let cache = readOffline();
        if (!cache || cache.backendId !== info.backendId)
            cache = { backendId: info.backendId, backendInfo: info, projects: [], data: {} };
        cache.backendInfo = info;
        patch(cache);
        const keys = Object.keys(cache.data).sort((a, b) => (cache.data[a].cachedAt ?? "").localeCompare(cache.data[b].cachedAt ?? ""));
        for (const key of keys.slice(0, Math.max(0, keys.length - OFFLINE_PROJECT_LIMIT)))
            delete cache.data[key];
        localStorage.setItem(OFFLINE_KEY, JSON.stringify(cache));
    }
    catch {
        /* 存储满或被禁用时静默放弃：离线快照是加分项，不影响在线使用 */
    }
}
function cacheData(data) {
    // 只缓存无筛选的首屏：离线时显示的是「这个项目的快照」，不是某次筛选的命中。
    if (state.projectId == null || filtersActive())
        return;
    const projectId = String(state.projectId);
    writeOffline((cache) => {
        cache.data[projectId] = {
            projectId,
            total: data.total,
            knownTotal: data.knownTotal,
            items: data.items.slice(0, 100),
            syncedAt: data.syncedAt ?? ctx.syncedAt,
            cachedAt: new Date().toISOString(),
        };
    });
}
function hideBootBar() {
    const bar = byId("bootBar");
    bar.classList.add("hidden");
    bar.dataset.kind = "";
}
/** mock ⑥：首屏骨架（壳已在，数据未到）。 */
function renderSkeleton() {
    const root = byId("mainContent");
    root.replaceChildren();
    const wrap = document.createElement("div");
    wrap.dataset.skeleton = "1";
    wrap.setAttribute("aria-busy", "true");
    wrap.setAttribute("aria-label", "正在载入");
    for (let i = 0; i < 6; i += 1) {
        const row = document.createElement("div");
        row.className = "skeleton-row";
        const title = document.createElement("span");
        title.className = "skel";
        title.style.width = `${62 - i * 6}%`;
        const meta = document.createElement("span");
        meta.className = "skel";
        meta.style.width = "120px";
        meta.style.height = "9px";
        row.append(title, meta);
        wrap.append(row);
    }
    root.append(wrap);
}
/** G'3：后端没跑（或还没答上来）但本身份有快照 → 先显示快照并标注「离线数据 · 正在连接」，不空屏、不假装在同步。 */
function renderOfflineSnapshot() {
    const cache = readOffline();
    // 新打开的窗口还没有本窗口状态：项目取自地址栏（后端未答时 applyRoute 还没跑）。
    const projectId = state.projectId != null
        ? String(state.projectId)
        : new URLSearchParams(location.search).get("project");
    const cached = cache && projectId ? cache.data[projectId] : undefined;
    if (!cache || !cached)
        return false;
    state.projectId = projectId;
    ctx.backendInfo = cache.backendInfo;
    ctx.projects = cache.projects;
    ctx.offlineSnapshot = true;
    ctx.syncedAt = cached.syncedAt;
    document.body.dataset.offlineSnapshot = "1";
    render();
    byId("identity").textContent =
        `${labelPlatform(cache.backendInfo)} · ${cache.backendInfo.source?.host ?? ""} · ${cache.backendInfo.identity?.username ?? "?"}（上次身份，正在校验…）`;
    const root = byId("mainContent");
    root.replaceChildren();
    for (const row of cached.items)
        root.append(record(row));
    byId("resultSummary").textContent =
        `离线数据 · ${cached.total} / ${cached.knownTotal} 条 · 快照 ${shortTime(cached.syncedAt) || "--:--"}`;
    renderUpdates();
    return true;
}
function renderBootBar(kind, elapsedMs) {
    const bar = byId("bootBar");
    bar.classList.remove("hidden", "warn", "error", "reuse");
    bar.dataset.kind = kind;
    bar.replaceChildren();
    const info = ctx.backendInfo;
    const host = info?.source?.host ?? "本机后端";
    const line = () => {
        const el = document.createElement("div");
        el.className = "line";
        bar.append(el);
        return el;
    };
    if (kind === "connecting") {
        bar.textContent = `正在连接 ${host}…（已等待 ${(elapsedMs / 1000).toFixed(1)}s / 预算 ${BOOT_BUDGET_MS / 1000}s）就绪后本条自行消失。`;
    }
    else if (kind === "timeout") {
        bar.classList.add("warn");
        bar.textContent = `后端还没就绪 · 已等待 ${(elapsedMs / 1000).toFixed(1)}s，超过 ${BOOT_BUDGET_MS / 1000}s 预算。常见原因：后端启动中、端口被占用、安全软件拦截；界面保持可用，继续等待。`;
    }
    else if (kind === "reuse") {
        bar.classList.add("reuse");
        bar.textContent = `已接上本机运行中的后端 · ${info?.identity?.username ?? "?"} @ ${host} · 本窗口 ${(elapsedMs / 1000).toFixed(1)}s 进入就绪 · 没有再演一遍首次同步`;
    }
    else {
        bar.classList.add("error");
        const first = line();
        const strong = document.createElement("strong");
        strong.textContent = "无法连接本机后端（进程可能已退出）· 仍在后台重试";
        first.append(strong, createButton("重试连接", () => location.reload(), "small"));
        const second = line();
        second.append(document.createTextNode("日志："));
        const logs = document.createElement("code");
        logs.textContent = "%LOCALAPPDATA%\\AES\\wayfinder-graph\\logs\\";
        second.append(logs);
        const third = line();
        third.append(document.createTextNode("生成诊断包（不需要后端在跑，不含 token）："));
        const command = document.createElement("code");
        command.textContent = "WayfinderGraph.cmd --diagnose";
        third.append(command);
    }
}
function registerOfflineShell() {
    try {
        if ("serviceWorker" in navigator)
            void navigator.serviceWorker.register("./sw.js").catch(() => { });
    }
    catch {
        /* 不支持 Service Worker 的环境没有离线壳，其余不受影响 */
    }
}
/** 后端不可达时的重试循环：先出离线快照（若有），后台每 2s 重试，恢复后整页重载进正常流程。 */
async function retryBackend() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
            await api.backend();
            location.reload();
            return;
        }
        catch {
            /* 继续重试 */
        }
    }
}
async function loadProjects() {
    try {
        const list = await api.projects();
        ctx.projects = list.projects;
        writeOffline((cache) => {
            cache.projects = list.projects;
        });
    }
    catch (error) {
        const e = normalizeError(error);
        if (e.code === "NETWORK")
            ctx.networkError = e;
        else
            ctx.authError = e;
    }
}
// ── 启动（G' 2×2：后端在不在跑 × 本身份有无快照 决定首屏）──
async function boot() {
    ctx.dom.mainContent = byId("mainContent");
    restoreState();
    wireEvents();
    // 后端可能没跑或仍在启动（G1：浏览器先于后端就绪打开；离线壳由 Service Worker 提供）。
    // 壳立刻出骨架（⑥）；300ms 内后端没答上来且本身份有快照 → 先出离线快照（G'3）；
    // 状态条按已等待时长走 连接中 → 超时 → 失败（①），失败后仍在后台重试，就绪即整页进入正常流程。
    const bootStarted = Date.now();
    renderSkeleton();
    let answered = false;
    let snapshotShown = false;
    const showSnapshot = () => {
        if (!answered && !snapshotShown)
            snapshotShown = renderOfflineSnapshot();
    };
    const earlyTimer = setTimeout(showSnapshot, 300);
    const ticker = setInterval(() => {
        if (answered)
            return;
        const elapsed = Date.now() - bootStarted;
        renderBootBar(elapsed > BOOT_BUDGET_MS ? "timeout" : "connecting", elapsed);
    }, 250);
    const stopWaiting = () => {
        answered = true;
        clearTimeout(earlyTimer);
        clearInterval(ticker);
    };
    for (;;) {
        await loadBackendInfo();
        if (!ctx.networkError)
            break;
        showSnapshot();
        const elapsed = Date.now() - bootStarted;
        if (elapsed >= BOOT_GIVE_UP_MS) {
            stopWaiting();
            renderBootBar("fail", elapsed);
            // G'3：没跑但有快照 → 快照保持显示并标注离线；没快照 → 完整失败态（G'4）。
            if (!snapshotShown)
                renderErrorState(ctx.networkError);
            void retryBackend();
            return;
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    stopWaiting();
    if (snapshotShown) {
        ctx.offlineSnapshot = false;
        delete document.body.dataset.offlineSnapshot;
    }
    hideBootBar();
    registerOfflineShell();
    await loadProjects();
    applyRoute();
    const project = currentProject();
    if (!project && ctx.projects.length && state.projectId == null) {
        // 无选择：保持空态，由用户选择项目。
    }
    try {
        history.replaceState(snapshotState(), "");
    }
    catch {
        /* ignore */
    }
    render();
    if (ctx.networkError) {
        renderErrorState(ctx.networkError);
        return;
    }
    if (ctx.authError) {
        renderErrorState(new ApiError(401, { error: ctx.authError }));
        return;
    }
    if (state.projectId) {
        const hadSnapshot = Boolean(currentProject()?.snapshot?.lastSuccessAt);
        await ensureProjectSynced();
        render();
        await refreshData();
        if (state.reader) {
            renderReader(ctx);
            byId("reader").showModal();
        }
        // mock ②：接上的是早已在跑的后端且本身份有快照 → 直接就绪，并明确告知没有重演首次同步。
        if (hadSnapshot && !snapshotShown && (ctx.backendInfo?.uptimeMs ?? 0) > 5000) {
            renderBootBar("reuse", Date.now() - bootStarted);
            setTimeout(() => {
                if (byId("bootBar").dataset.kind === "reuse")
                    hideBootBar();
            }, 3000);
        }
    }
    else {
        renderNoProject();
    }
    renderUpdates();
    armSync();
}
void boot().finally(() => {
    document.body.dataset.appReady = "1";
});
