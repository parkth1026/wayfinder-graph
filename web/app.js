// Wayfinder Graph 正式前端主控制器（ADR-0001 / ADR-0002 / U2 + U5）：
// 1) 项目一级视图仅保留 Billboard 与项目关系星图 Graph，共用默认 status="open" + tagMatch="any"（OR）筛选栏；
// 2) Billboard 具备纯函数派生自动展开（深度筛选展开命中祖先路径，清除筛选复位 status="open" 并恢复手动折叠态）；
// 3) 点击 Issue 默认打开右侧预览（不篡改列表网址），点「完整页面」进入可复制刷新的 GitHub 风格独立完整页；
// 4) 保持多窗口独立 sessionStorage、Hub 连接切换、SWR 项目发现、SSE 增量提醒、离线壳与脱敏诊断包全部工程契约。
import { accessKey, basePath, createApi, connectionId, hubConnections, hubStart, isAuthFailure } from "./api.js";
import { PAGE, actionLabels, flatList, defaultFilters, defaultState, normalizeView, restoreWorkspace, buildSharedFilterParams, hasAnyNonDefaultFilter, updateFilter, } from "./workspace.js";
import { clearWriteIntents } from "./write-intent.js";
import { wireCreate } from "./create.js";
import { wireQuickActions } from "./shell.js";
import { Workroom } from "./workroom.js";
import { connectEvents, disconnectEvents } from "./events.js";
import { billboard as listView } from "./billboard.js";
import { graph as graphView } from "./graph.js";
import { clearCommentEdits, hasCommentEdits, openReader, popOrCloseReader, renderReader, refreshReaderStatus, returnToWorkspaceFromReader, syncReaderDialogPresentation, upgradePreviewToFullPage, watchWorkspaceIntent, workspaceIntent, } from "./reader.js";
import { asElement, asNode, byId, classifyTagVisual, createButton, createTagBadge, errorText, isPlainObject, labelPlatform, maybeById, normalizeError, shortTime, textSpan, } from "./dom.js";
const STORAGE_KEY = connectionId
    ? `graph-window-state-v2:${connectionId}`
    : "graph-window-state-v2";
const DISCOVERY_DEBOUNCE_MS = 250;
let state = defaultState();
const api = createApi(() => ({ epoch: ctx.projectEpoch, access: ctx.backendInfo?.accessContext }), revokeProject);
const ctx = {
    get state() { return state; },
    api,
    projects: [],
    backendInfo: null,
    authError: null,
    networkError: null,
    syncedAt: null,
    offline: false,
    pendingChanges: null,
    syncing: false,
    detailCache: new Map(),
    readerEnvelopeCache: new Map(),
    knownIids: new Set(),
    get view() { return state.view === "graph" ? graphView : listView; },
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
    goHome: () => workspaceAction("home"),
    selectedProject: (key, projectId) => !ctx.offlineSnapshot && !ctx.offline && work.isJoined(key, projectId),
    scopeOrder: () => work.selected?.data?.matchingIids ?? [],
    readSequence: () => work.readSequence(),
    goList: () => {
        if (state.returnToSearch) {
            const depth = state.returnDepth;
            return history.go(depth && depth < history.length ? depth - history.length : -1);
        }
        returnToWorkspaceFromReader(ctx);
        if (state.section !== "project" || state.view === "graph")
            workspaceAction("list");
    },
    openReader: (iid, options) => void openReader(ctx, iid, options),
    refreshWorkspace: () => refreshData(),
    restoreOriginFocus,
    reportError,
};
const work = new Workroom(ctx, {
    navigate: workspaceAction,
    report: message => { byId("scopeNotice").textContent = message; },
});
function workspaceAction(action, repo, iid) {
    if (ctx.offlineSnapshot)
        return;
    if (action === "home" && !repo) {
        const source = work.overviewEntry;
        if (source === "all")
            action = "all";
        else if (source)
            return location.assign(source);
    }
    if (action === "all" || (repo && !iid))
        work.clearOrigin();
    const resume = action === "resume" && repo && iid ? work.resume(repo, iid) : undefined;
    if (action === "resume")
        action = "item";
    if (repo?.foreign || (repo && action === "item" && state.returnToSearch && String(repo.projectId) !== String(state.projectId))) {
        rememberPosition();
        if (state.reader && !state.returnToSearch)
            history.replaceState({ ...state, reader: null }, "");
        else
            persistHistorySnapshot();
        const url = new URL(repo.baseUrl, location.origin);
        url.searchParams.set("project", String(repo.projectId));
        if (action === "item" && iid) {
            url.searchParams.set("issue", String(iid));
            work.prepareReturn(url, repo);
        }
        else if (action === "graph" || action === "sim") {
            url.searchParams.set("view", "graph");
            if (iid)
                url.searchParams.set(action === "sim" ? "simulate" : "focus", String(iid));
            if (iid && state.allProjects)
                work.prepareReturn(url, repo);
        }
        else if (action === "list")
            url.searchParams.set("view", "billboard");
        location.assign(url);
        return;
    }
    if (action === "graph" && !repo && (work.multiple || !state.projectId))
        return void work.showScope(false, "graph");
    if ((action === "list" || action === "graph") && !repo && !state.reader && state.section === "project") {
        const target = action === "graph" ? "graph" : "billboard";
        if (state.view !== target)
            navigate(target);
        return;
    }
    rememberPosition();
    const leaving = snapshotState();
    const previousAll = state.allProjects;
    const target = repo?.projectId ?? (action === "all" ? ctx.projects.find(p => p.membership)?.id ?? null : state.projectId);
    const changed = String(target) !== String(state.projectId);
    if (changed)
        resetForProject(target);
    if (state.reader) {
        state.reader = null;
        syncReaderDialogPresentation(ctx);
    }
    const isCard = action === "item";
    if (isCard && changed && previousAll) {
        state.filters = leaving.filters;
        state.query = leaving.query;
        state.scroll = leaving.scroll;
        state.section = leaving.section;
    }
    state.allProjects = action === "all" || (isCard || !repo ? previousAll : false);
    if (action === "graph" || action === "sim") {
        work.rememberGraphScope(!!iid && !!previousAll);
        state.allProjects = false;
    }
    state.returnToSearch = false;
    if (!isCard) {
        state.section = action === "home" || action === "all" ? "home" : action === "recent" ? "recent" : "project";
        state.view = action === "graph" || action === "sim" ? "graph" : "billboard";
        state.query = "";
        state.filters = defaultFilters();
        state.flat = undefined;
        state.risk = action === "risk";
        state.listLimit = PAGE;
        state.starSelection = action === "sim" && iid ? [iid] : [];
        state.starAnalysis = true;
        if (iid && state.view === "graph")
            graphView.locate(state, iid);
        if (action === "goals" || state.risk)
            state.filters.type = "map";
        if (action === "blocked" || action === "human")
            state.filters.action = action;
        if (action === "ai") {
            state.filters.action = "ready";
            state.filters.tags = ["ready-for-agent"];
        }
    }
    if (isCard && iid && !changed) {
        const mode = state.section === "project" ? "preview" : "full";
        if (mode === "full")
            historyPush(leaving);
        ctx.openReader(iid, { mode, resume });
        if (mode === "full") {
            const url = new URL(location.href);
            url.searchParams.set("project", String(state.projectId));
            url.searchParams.set("issue", String(iid));
            history.replaceState(snapshotState(), "", url);
        }
        return;
    }
    if (isCard && iid) {
        state.pendingReaderOpen = iid;
        state.pendingReaderMode = previousAll && state.section === "project" ? "preview" : "full";
    }
    historyPush(leaving);
    render();
    const epoch = ctx.projectEpoch;
    void (async () => {
        if ((changed || previousAll) && !state.allProjects)
            await ensureProjectSynced();
        if (epoch !== ctx.projectEpoch)
            return;
        await refreshData();
        if (changed && epoch === ctx.projectEpoch)
            armSync();
    })();
}
function persistHistorySnapshot() {
    try {
        history.replaceState(state, "");
    }
    catch { }
}
function positionKey(info) {
    if (!info?.identityId || info.auth.status !== "ready")
        return null;
    const key = accessKey(info.accessContext);
    if (!key || info.accessContext.bindingId !== info.backendId ||
        info.accessContext.principalId !== info.identityId ||
        info.accessContext.platform !== info.platform ||
        info.accessContext.host !== new URL(info.source.baseUrl).host)
        return null;
    return JSON.stringify([STORAGE_KEY, info.source.host, key]);
}
function save() {
    try {
        const key = positionKey(ctx.backendInfo);
        if (!key || ctx.offlineSnapshot)
            return;
        if (state.reader)
            work.record(state.reader.id);
        const position = JSON.stringify(state, (name, value) => name === "bodySnapshot" ? null : value);
        sessionStorage.setItem(STORAGE_KEY, key);
        sessionStorage.setItem(key, position);
        localStorage.setItem(key, position);
    }
    catch { }
}
function snapshotState() {
    return structuredClone(state);
}
function restoreState() {
    try {
        const key = positionKey(ctx.backendInfo);
        if (!key)
            return;
        const navEntry = performance.getEntriesByType("navigation")[0];
        const isBackForward = navEntry instanceof PerformanceNavigationTiming && navEntry.type === "back_forward";
        const hist = history.state;
        if (isBackForward && isPlainObject(hist) && hist.accessKey === key) {
            state = restoreWorkspace(hist);
            return;
        }
        const raw = sessionStorage.getItem(key) ??
            (!location.search ? localStorage.getItem(key) : null);
        if (!raw)
            return;
        const parsed = JSON.parse(raw);
        state = restoreWorkspace(parsed);
    }
    catch {
        state = defaultState();
    }
}
function findProjectByRef(ref) {
    if (ref == null)
        return null;
    return ctx.projects.find((p) => String(p.id) === String(ref) || p.path === ref) ?? null;
}
function currentProject() {
    return findProjectByRef(state.projectId);
}
function restoreOriginFocus(iid, trigger) {
    const mainEl = maybeById("mainContent");
    if (mainEl && state.projectId != null) {
        const savedScroll = state.scroll[`${state.projectId}:${state.view}`];
        if (typeof savedScroll === "number") {
            mainEl.scrollTop = savedScroll;
        }
    }
    queueMicrotask(() => {
        if (mainEl)
            ctx.view.restoreFocus(mainEl, { kind: "reader", iid, trigger });
    });
}
// ── 历史与显式深链优先（显式 ?view=graph / ?issue=N / ?show=N 优先于旧缓存阅读态）──
function historyPush(leavingSnapshot, trigger) {
    try {
        const url = new URL(location.href);
        url.search = "";
        if (state.projectId != null && !state.allProjects) {
            url.searchParams.set("project", String(currentProject()?.id ?? state.projectId));
            if (state.view === "graph") {
                url.searchParams.set("view", "graph");
            }
            if (state.reader?.mode === "full") {
                url.searchParams.set("issue", String(state.reader.id));
            }
        }
        if (state.section === "project")
            url.searchParams.set("view", state.view);
        if (state.section === "recent")
            url.searchParams.set("view", "recent");
        state.routeQuery = url.search;
        const source = trigger && document.querySelector(`[data-history-trigger="${CSS.escape(trigger)}"]`);
        const triggerTop = source ? source.getBoundingClientRect().top : undefined;
        history.replaceState({ ...(leavingSnapshot ?? snapshotState()), trigger, triggerTop }, "");
        history.pushState(snapshotState(), "", url);
    }
    catch { }
    save();
}
function applyRoute() {
    const route = new URLSearchParams(location.search);
    if (route.get("dataset") === "live") {
        state.routeQuery = location.search;
        handleLegacyLive(route);
        return;
    }
    const projectRef = route.get("project");
    joinTarget = null;
    routeIssueCheck = null;
    if (projectRef) {
        const project = findProjectByRef(projectRef);
        if (!project) {
            resetForProject(null);
            joinTarget = parseJoinTarget(projectRef, route);
            return;
        }
        if (String(project.id) !== String(state.projectId)) {
            resetForProject(project.id);
        }
        if (projectRef === project.path && project.membership && !ctx.offlineSnapshot) {
            const url = new URL(location.href);
            url.searchParams.set("project", String(project.id));
            history.replaceState(history.state, "", url);
        }
    }
    else if (state.projectId == null && ctx.projects.length) {
        // 单项目后端默认直接打开唯一项目，减少无谓空白点击
        resetForProject(ctx.projects[0].id);
    }
    state.routeQuery = location.search;
    const explicitView = route.get("view");
    const sort = route.get("sort");
    const navigation = performance.getEntriesByType("navigation")[0];
    const resume = navigation?.type === "reload" || navigation?.type === "back_forward";
    if (!resume || !state.section) {
        state.allProjects = !projectRef;
        state.section = explicitView === "recent" ? "recent" : explicitView || sort || route.has("show") || route.has("issue") ? "project" : "home";
        state.reader = null;
        state.returnToSearch = false;
        if (state.section === "home") {
            state.view = "billboard";
            state.query = "";
            state.filters = defaultFilters();
        }
    }
    if (work.consumeReturn()) {
        state.returnToSearch = true;
        state.section = "project";
        state.view = "billboard";
        state.allProjects = false;
        state.risk = false;
        if (!work.ownerWindow) {
            state.query = "";
            state.filters = defaultFilters();
        }
    }
    if (sort)
        updateFilter(state.filters, "sort", sort);
    const fullIssueIid = Number(route.get("issue"));
    const restoringReader = resume && state.reader?.mode === "full" && state.reader.id === fullIssueIid;
    if (explicitView) {
        state.view = normalizeView(explicitView);
        // 恢复阅读时，地址中的单号只标识正在读的事项。保留原星图和推演。
        const focus = Number(route.get("focus") || route.get("simulate") || (restoringReader ? 0 : fullIssueIid));
        if (state.view === "graph" && Number.isSafeInteger(focus) && focus > 0) {
            graphView.locate(state, focus);
            state.starSelection = route.has("simulate") ? [focus] : [];
            state.starAnalysis = true;
        }
        const restorePreview = navigation?.type === "reload" && state.reader?.mode === "preview";
        if (!restorePreview && !route.has("issue") && !route.has("show")) {
            state.reader = null;
        }
    }
    const previewShowIid = Number(route.get("show"));
    if (Number.isInteger(fullIssueIid) && fullIssueIid > 0) {
        state.selected = fullIssueIid;
        if (state.view === "graph")
            routeIssueCheck = fullIssueIid;
        if (navigation?.type === "reload" && restoringReader)
            return;
        state.pendingReaderOpen = fullIssueIid;
        state.pendingReaderMode = state.returnToSearch && route.get("reading") !== "focus" ? "preview" : "full";
    }
    else if (Number.isInteger(previewShowIid) && previewShowIid > 0) {
        state.selected = previewShowIid;
        state.pendingReaderOpen = previewShowIid;
        state.pendingReaderMode = "preview";
    }
}
let joinTarget = null;
let routeIssueCheck = null;
let joinReturnFocus = null;
function parseJoinTarget(ref, route) {
    const parts = ref.split("/");
    if (parts.length < 2 || parts.some((p) => !/^[A-Za-z0-9_.~-]+$/.test(p) || p === "." || p === ".."))
        return null;
    const raw = route.get("issue");
    const issue = raw != null && /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= 2147483647 ? Number(raw) : null;
    return { path: ref, issue };
}
function joinRef(t) {
    return t.path + (t.issue != null ? " #" + t.issue : "");
}
function targetFocus(t) {
    const box = document.createElement("div");
    box.className = "join-target";
    const host = document.createElement("small");
    host.textContent = "待打开目标 · " + (ctx.backendInfo?.source?.host ?? "");
    const ref = document.createElement("b");
    ref.textContent = joinRef(t);
    box.append(host, ref);
    return box;
}
function openJoinDialog(t) {
    const dialog = byId("joinDialog");
    const account = ctx.backendInfo?.identity?.username ?? ctx.backendInfo?.identityUsername ?? "?";
    byId("joinTitle").textContent = t.issue != null ? "加入项目并打开事项" : "加入并打开项目星图";
    const note = document.createElement("p");
    note.append(`使用 ${ctx.backendInfo?.source?.host ?? ""} 的 `);
    const who = document.createElement("b");
    who.textContent = "@" + account;
    note.append(who, " 核验访问权限。通过后保存至该账号的本地项目列表，并同步项目。");
    byId("joinDetail").replaceChildren(targetFocus(t), note);
    byId("joinFeedback").hidden = true;
    const confirm = byId("joinConfirm");
    confirm.textContent = "加入并打开" + (t.issue != null ? " #" + t.issue : "星图");
    confirm.disabled = false;
    byId("joinCancel").disabled = false;
    joinReturnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement : null;
    dialog.returnValue = "";
    if (!dialog.open)
        dialog.showModal();
    byId("joinCancel").focus();
}
function wireJoinDialog() {
    const dialog = byId("joinDialog");
    byId("joinCancel").addEventListener("click", () => dialog.close("cancel"));
    byId("joinConfirm").addEventListener("click", () => void confirmJoin());
    dialog.addEventListener("close", () => {
        if (dialog.returnValue === "confirm")
            return;
        // 暂不加入 / Esc：零写入，清除路由回到项目列表，不重复弹出。
        if (!joinTarget)
            return;
        joinTarget = null;
        const url = new URL(location.href);
        url.search = "";
        history.replaceState(snapshotState(), "", url);
        state.routeQuery = "";
        renderNoProject();
        (joinReturnFocus?.isConnected ? joinReturnFocus : byId("mainContent")).focus({ preventScroll: true });
    });
}
async function confirmJoin() {
    const t = joinTarget;
    if (!t)
        return;
    const confirm = byId("joinConfirm");
    confirm.disabled = true;
    byId("joinCancel").disabled = true;
    confirm.textContent = "正在核验…";
    let projectId;
    try {
        // 只传项目路径：由该连接按自身绑定实例解析，不依赖页面拼接实例地址。
        const added = await api.addProject(t.path);
        if (joinTarget !== t)
            return;
        if (added.project.path.toLowerCase() !== t.path.toLowerCase())
            throw new Error("服务返回的项目与目标不一致");
        projectId = added.project.id;
    }
    catch (error) {
        if (joinTarget !== t)
            return;
        const e = normalizeError(error);
        if (isAuthFailure(e) || isAccessDenied(e)) {
            byId("joinDialog").close("confirm");
            if (isAuthFailure(e))
                revokeProject(e);
            renderJoinProblem(t, isAuthFailure(e) ? "auth" : "deny");
            return;
        }
        const feedback = byId("joinFeedback");
        feedback.textContent = errorText(error);
        feedback.hidden = false;
        confirm.disabled = false;
        byId("joinCancel").disabled = false;
        confirm.textContent = "加入并打开" + (t.issue != null ? " #" + t.issue : "星图");
        confirm.focus();
        return;
    }
    byId("joinDialog").close("confirm");
    joinTarget = null;
    await loadProjects();
    if (!ctx.networkError && !ctx.authError)
        await openJoinedProject(projectId, t);
}
async function openJoinedProject(projectId, t) {
    const url = new URL(location.href);
    url.search = "?" + new URLSearchParams({ project: String(projectId), view: "graph", ...(t.issue != null ? { issue: String(t.issue) } : {}) });
    resetForProject(projectId);
    state.section = "project";
    state.view = "graph";
    state.allProjects = false;
    state.routeQuery = url.search;
    if (t.issue != null) {
        graphView.locate(state, t.issue);
        state.pendingReaderOpen = t.issue;
        state.pendingReaderMode = "full";
        routeIssueCheck = t.issue;
    }
    history.replaceState(snapshotState(), "", url);
    render();
    const epoch = ctx.projectEpoch;
    await ensureProjectSynced();
    if (epoch !== ctx.projectEpoch)
        return;
    if (!currentProject()?.snapshot?.lastSuccessAt && !ctx.syncedAt) {
        renderJoinProblem(t, "sync", projectId);
        return;
    }
    await refreshData();
    if (epoch === ctx.projectEpoch)
        armSync();
}
function renderJoinProblem(t, kind, projectId) {
    clearListActions();
    const root = byId("mainContent");
    const box = document.createElement("section");
    box.className = "empty join-problem";
    box.setAttribute("role", "alert");
    const title = document.createElement("h2");
    const note = document.createElement("p");
    const actions = document.createElement("div");
    actions.className = "row";
    if (kind === "deny") {
        title.textContent = "没有项目访问权限";
        note.textContent = "项目未加入。请在原账号取得权限后重试。";
        actions.append(createButton("重新确认", () => { joinTarget = t; openJoinDialog(t); }, "primary"));
    }
    else if (kind === "auth") {
        title.textContent = "凭据已失效";
        note.textContent = "请在原账号恢复凭据。重试将继续打开同一事项。";
        actions.append(createButton("恢复后重试", () => { joinTarget = t; openJoinDialog(t); }, "primary"));
    }
    else {
        title.textContent = "首次同步失败";
        note.textContent = "项目已加入。重试只同步数据。";
        actions.append(createButton("重试同步", () => void (async () => {
            if (projectId == null || String(state.projectId) !== String(projectId))
                return;
            const epoch = ctx.projectEpoch;
            ctx.lastSyncError = null;
            await syncNow("manual", true);
            if (epoch !== ctx.projectEpoch)
                return;
            if (ctx.lastSyncError)
                return renderJoinProblem(t, "sync", projectId);
            await refreshData();
            if (epoch === ctx.projectEpoch)
                armSync();
        })(), "primary"));
    }
    actions.append(createButton("返回原页", () => history.back()));
    box.append(targetFocus(t), title, note, actions);
    root.replaceChildren(box);
    byId("resultSummary").textContent = title.textContent;
    actions.firstElementChild?.focus({ preventScroll: true });
}
function renderMissingIssue(iid) {
    const root = byId("mainContent");
    root.querySelector(".missing-issue")?.remove();
    const box = document.createElement("section");
    box.className = "wf-alert missing-issue";
    box.setAttribute("role", "alert");
    const title = document.createElement("h2");
    title.textContent = "未找到事项 #" + iid;
    const note = document.createElement("p");
    note.textContent = "已保留项目星图。未打开其他事项。";
    const actions = document.createElement("div");
    actions.className = "row";
    const stay = createButton("留在星图", () => {
        box.remove();
        root.focus({ preventScroll: true });
    }, "primary small");
    actions.append(stay, createButton("返回原页", () => history.back(), "small"));
    box.append(title, note, actions);
    root.prepend(box);
    const url = new URL(location.href);
    url.searchParams.delete("issue");
    state.selected = null;
    if (state.starFocusIid === iid) {
        state.starFocusIid = state.activeStarIid = null;
        state.starMode = undefined;
    }
    state.routeQuery = url.search;
    history.replaceState(snapshotState(), "", url);
    stay.focus({ preventScroll: true });
}
/** 仅针对深链事项：编号不在当前快照时明示缺失，保留星图，不打开阅读器、不吊销项目。 */
async function routeIssueMissing(projectId, iid, signal) {
    if (routeIssueCheck !== iid)
        return false;
    routeIssueCheck = null;
    if (ctx.knownIids.has(iid))
        return false;
    try {
        await api.issueReader(projectId, iid, { signal });
        return false;
    }
    catch (error) {
        const e = normalizeError(error);
        return e.status === 404 && e.code === "NOT_FOUND";
    }
}
function handleLegacyLive(route) {
    const iid = Number(route.get("map") ?? route.get("issue"));
    const requestedPath = route.get("repo") ?? route.get("projectPath") ?? "";
    const target = requestedPath
        ? ctx.projects.find((p) => p.path === requestedPath)
        : ctx.projects.length === 1
            ? ctx.projects[0]
            : undefined;
    if (target) {
        state.projectId = target.id;
        state.view = "graph";
        if (Number.isInteger(iid) && iid > 0) {
            state.activeStarIid = iid;
            state.selected = iid;
        }
        return;
    }
    const body = byId("legacyBody");
    body.replaceChildren();
    const p = document.createElement("p");
    p.textContent = requestedPath
        ? `该旧版链接指向 ${ctx.backendInfo?.source?.baseUrl ?? ""}/${requestedPath}；当前后端尚未加入该项目。`
        : "该旧版原型 live 链接未指定仓库路径；请选择或添加目标项目后继续查看。";
    body.append(p);
    const add = document.createElement("button");
    add.type = "button";
    add.className = "primary";
    add.textContent = requestedPath ? "加入并打开" : "选择或添加项目";
    add.onclick = async () => {
        if (!requestedPath) {
            byId("legacyDialog").close();
            openRepositoryDialog();
            return;
        }
        try {
            const base = ctx.backendInfo?.source.baseUrl.replace(/\/$/, "") ?? "";
            await api.addProject(`${base}/${requestedPath}`);
            await loadProjects();
            const added = ctx.projects.find((proj) => proj.path === requestedPath);
            byId("legacyDialog").close();
            if (added) {
                resetForProject(added.id);
                state.view = "graph";
                if (Number.isInteger(iid) && iid > 0)
                    state.activeStarIid = iid;
                render();
                void refreshData();
            }
        }
        catch (error) {
            const fail = document.createElement("p");
            fail.className = "wf-alert wf-alert-danger";
            fail.textContent = errorText(error);
            body.append(fail);
        }
    };
    body.append(add);
    for (const project of ctx.projects) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "repo-choice";
        button.textContent = `改为打开：${project.name}`;
        button.onclick = () => {
            byId("legacyDialog").close();
            void switchProject(project.id);
        };
        body.append(button);
    }
    byId("legacyDialog").showModal();
}
// ── 共享筛选输入与清除复位（Clear -> status="open" + tagMatch="any" + 恢复手动折叠态）──
/** Clear -> open（锁定决议）：复位全部筛选条件至默认 open + OR，并清除筛选期临时展开覆盖，恢复原手动折叠态。 */
function clearAllSharedFilters() {
    if (!hasAnyNonDefaultFilter(state) && !state.flat && !state.query)
        return;
    state.query = "";
    state.flat = undefined;
    state.risk = false;
    state.filters = defaultFilters();
    onFilterMutated();
}
let enterResults = false;
function focusResult() {
    if (!enterResults || document.activeElement !== byId("query"))
        return;
    ctx.view.focusFirst(byId("mainContent"));
}
let queryDebounce;
let queryController;
function invalidateQuery() {
    clearTimeout(queryDebounce);
    ++ctx.epoch;
    queryController?.abort();
    queryController = undefined;
}
function clearListActions() {
    document.querySelector(".result-line").prepend(byId("resultSummary"));
    byId("boardIntro").replaceChildren();
    byId("boardTools").replaceChildren();
}
function showPendingQuery() {
    work.unmount();
    clearListActions();
    byId("resultSummary").textContent = "正在查询…";
    byId("mainContent").replaceChildren();
}
function onFilterMutated(debounce = false) {
    if (state.filters.type !== "map")
        state.risk = false;
    if (state.section !== "project") {
        state.section = "project";
        state.view = "billboard";
        const url = new URL(location.href);
        url.searchParams.set("view", "billboard");
        history.replaceState(state, "", url);
    }
    invalidateQuery();
    if (state.projectId != null)
        showPendingQuery();
    state.filterExpandOverrides = {};
    state.starFocusIid = null;
    state.starMode = undefined;
    if (state.projectId != null) {
        state.scroll[scrollKey()] = 0;
    }
    state.listLimit = PAGE;
    persistHistorySnapshot();
    save();
    render();
    if (debounce)
        queryDebounce = window.setTimeout(() => void refreshData(), 80);
    else
        void refreshData();
}
// ── 数据刷新（缓存优先 v2 接口 + epoch 守卫）──
function sameSnapshot(a, b) {
    return a.revision === b.revision && a.serviceEpoch === b.serviceEpoch && a.commitSerial === b.commitSerial &&
        a.resourceState.lastCheckedAt === b.resourceState.lastCheckedAt && accessKey(a.accessContext) === accessKey(b.accessContext);
}
function filterKey(filters = state.filters) {
    return JSON.stringify([accessKey(ctx.backendInfo?.accessContext), state.projectId, buildSharedFilterParams(state, filters)]);
}
async function refreshData(reason = "refresh", historyReturn = false) {
    if (!state.projectId && !state.allProjects) {
        renderNoProject();
        return;
    }
    const projectId = state.projectId;
    invalidateQuery();
    const myEpoch = ctx.epoch;
    const intent = workspaceIntent;
    const savedTop = state.scroll[scrollKey()];
    queryController = new AbortController();
    const { signal } = queryController;
    try {
        const sharedParams = buildSharedFilterParams(state);
        work.unmount();
        if (state.section === "home" || state.section === "recent" || ((state.risk || work.multiple) && state.view === "billboard")) {
            const listing = state.section === "project";
            clearListActions();
            ctx.data = null;
            await work.load(signal, listing ? { ...sharedParams, risk: state.risk } : undefined);
            if (signal.aborted)
                return;
            const root = byId("mainContent");
            if (!work.visible.length && !ctx.projects.length)
                return renderNoProject();
            if (state.section === "home")
                work.renderHome(root);
            else {
                const tags = [...new Set(work.visible.flatMap(p => p.data?.availableTags ?? []))].sort();
                const workflows = [...new Set(work.visible.flatMap(p => p.data?.availableWorkflows ?? []))];
                mountDynamicFilterControls({ availableTags: tags, availableWorkflows: workflows, hasNativeWorkflow: !!workflows.length,
                    presetWayfinderTags: tags.filter(t => t.startsWith("wayfinder:")) });
                work.renderResults(root, state.section === "recent");
            }
            render();
            renderSyncButton();
            root.scrollTop = state.scroll[scrollKey()] ?? 0;
            focusResult();
            if (state.pendingReaderOpen) {
                const iid = state.pendingReaderOpen;
                state.pendingReaderOpen = null;
                await openReader(ctx, iid, { mode: state.pendingReaderMode ?? "full" });
            }
            else if (state.reader && reason === "restore")
                await renderReader(ctx);
            return;
        }
        if (projectId == null)
            return renderNoProject();
        const queryKey = filterKey();
        const reusable = reason === "navigate" && ctx.data?.queryKey === queryKey && !ctx.pendingChanges
            ? ctx.data : null;
        const focus = state.starFocusIid ?? undefined;
        const graph = state.view === "graph";
        let starMap = reusable?.starMap;
        let billboard = reusable?.billboard;
        if (graph && (!starMap || starMap.data.focusIid !== (focus ?? null))) {
            // 服务端会优先返回已找到的焦点路径。深链编号缺失时保留紧凑概览。
            const compact = state.starMode !== "issues" && (state.starMode !== "path" || focus === routeIssueCheck);
            [starMap] = await Promise.all([
                api.starMap(projectId, { ...sharedParams, focus, compact, analysis: true }, signal),
                work.restoreSequence(signal)
            ]);
        }
        else if (!graph && !billboard) {
            const flat = flatList(state);
            [billboard] = await Promise.all([
                api.billboard(projectId, { ...sharedParams, rows: flat ? "flat" : "first" }, signal),
                state.returnToSearch ? work.restoreSequence(signal) : undefined
            ]);
        }
        if (myEpoch !== ctx.epoch)
            return;
        if (billboard && starMap && !sameSnapshot(billboard, starMap)) {
            if (graph)
                billboard = undefined;
            else
                starMap = undefined;
        }
        const current = graph ? starMap : billboard;
        if (!reusable ||
            (reusable.billboard && !billboard) || (reusable.starMap && !starMap))
            ctx.readerEnvelopeCache.clear();
        ctx.data = { queryKey, billboard, starMap };
        ctx.syncedAt = current.resourceState.lastCheckedAt ?? ctx.syncedAt;
        if (billboard)
            for (const iid of billboard.data.visibleIids)
                ctx.knownIids.add(iid);
        for (const n of current.data.nodes)
            ctx.knownIids.add(n.iid);
        for (const n of starMap?.data.contextNodes ?? [])
            ctx.knownIids.add(n.iid);
        if (billboard && !billboard.data.hasDeepFilter)
            state.filterExpandOverrides = {};
        mountDynamicFilterControls(current.data);
        render();
        renderSummary();
        renderSyncButton();
        if (graph) {
            clearListActions();
            graphView.render(ctx, starMap.data);
        }
        else if (billboard) {
            if (billboard !== reusable?.billboard)
                cacheOfflineBillboard(billboard.data);
            await listView.render(billboardHost, billboard.data, false);
            if (myEpoch !== ctx.epoch || projectId !== state.projectId || state.view !== "billboard" ||
                queryKey !== filterKey())
                return;
            if ((!historyReturn || state.reader) && intent === workspaceIntent && typeof savedTop === "number") {
                byId("mainContent").scrollTop = savedTop;
            }
        }
        focusResult();
        if (state.pendingReaderOpen) {
            const targetIid = state.pendingReaderOpen;
            const targetMode = state.pendingReaderMode ?? "preview";
            state.pendingReaderOpen = null;
            state.pendingReaderMode = null;
            if (graph && await routeIssueMissing(projectId, targetIid, signal)) {
                if (myEpoch === ctx.epoch)
                    renderMissingIssue(targetIid);
                return;
            }
            if (myEpoch !== ctx.epoch)
                return;
            await openReader(ctx, targetIid, { mode: targetMode });
        }
        else if (state.reader && reason === "restore") {
            const reader = state.reader;
            await renderReader(ctx, { autoSelectInitialGroup: false });
            if (state.reader === reader && reader.mode === "full")
                window.scrollTo(0, reader.scrollTop);
        }
    }
    catch (error) {
        if (myEpoch !== ctx.epoch)
            return;
        const e = normalizeError(error);
        if (isAccessDenied(e))
            return revokeProject(e);
        byId("resultSummary").textContent = "查询失败";
        renderErrorState(e);
    }
}
// ── 动态共享筛选栏挂载（预置 Wayfinder 标签、标签下拉面板、原生工作流条件显隐）──
function mountDynamicFilterControls(data) {
    // 1. Wayfinder 快捷标签（map 固定排第一且独占金色菱形）
    const previous = document.activeElement;
    const presetRoot = byId("presetTags");
    presetRoot.replaceChildren();
    const lead = document.createElement("span");
    lead.className = "project-presets-label";
    lead.textContent = "快捷";
    presetRoot.append(lead);
    const presets = [...new Set(["wayfinder:map", "wayfinder:task", "wayfinder:grilling", "ready-for-agent", "ready-for-human",
            ...state.filters.tags])].filter(tag => data.availableTags.includes(tag));
    for (const tag of presets) {
        const spec = classifyTagVisual(tag, true);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.slot = "button";
        btn.dataset.presetTag = tag;
        const active = state.filters.tags.includes(tag);
        btn.setAttribute("aria-pressed", String(active));
        btn.className = spec.className;
        if (spec.className.includes("wf-kind-custom")) {
            btn.style.setProperty("--wf-custom-color", spec.accentHex);
        }
        btn.textContent = tag;
        btn.onclick = () => {
            if (state.filters.tags.includes(tag)) {
                state.filters.tags = state.filters.tags.filter((t) => t !== tag);
            }
            else {
                state.filters.tags = [...state.filters.tags, tag];
                state.filters.untagged = false;
            }
            onFilterMutated();
        };
        presetRoot.append(btn);
    }
    const matchAll = state.filters.tagMatch === "all";
    const toggle = createButton(matchAll ? "满足全部" : "满足任一", () => {
        state.filters.tagMatch = matchAll ? "any" : "all";
        onFilterMutated();
    });
    toggle.title = matchAll ? "切换为满足任一所选标签" : "切换为满足全部所选标签";
    toggle.setAttribute("aria-label", toggle.title);
    presetRoot.append(toggle);
    // 2. 内联标签下拉面板（包含 OR/AND 切换与 5 类分诊标签色卡）
    const inlineList = byId("inlineTagList");
    inlineList.replaceChildren();
    for (const tag of data.availableTags) {
        const labelEl = document.createElement("label");
        labelEl.className = "inline-tag-option";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = tag;
        cb.checked = state.filters.tags.includes(tag);
        cb.onchange = () => {
            if (cb.checked) {
                if (!state.filters.tags.includes(tag))
                    state.filters.tags.push(tag);
                state.filters.untagged = false;
            }
            else {
                state.filters.tags = state.filters.tags.filter((t) => t !== tag);
            }
            onFilterMutated();
        };
        labelEl.append(cb, createTagBadge(tag));
        inlineList.append(labelEl);
    }
    if (previous instanceof HTMLInputElement && previous.type === "checkbox" && !previous.isConnected) {
        inlineList.querySelector(`input[value="${CSS.escape(previous.value)}"]`)?.focus({ preventScroll: true });
    }
    else if (previous instanceof HTMLButtonElement && previous.dataset.presetTag) {
        presetRoot.querySelector(`[data-preset-tag="${CSS.escape(previous.dataset.presetTag)}"]`)?.focus();
    }
    const tagSummary = byId("tagPopoverSummary");
    tagSummary.textContent =
        state.filters.tags.length > 0
            ? `标签 (${state.filters.tags.length} · ${state.filters.tagMatch === "all" ? "AND" : "OR"}) ▾`
            : "标签 ▾";
    // 3. 原生工作流状态筛选：仅在快照真实存在原生 workflowStatus 时显示，免费档 GitLab 严格隐藏
    const wfWrap = byId("workflowFilterWrap");
    const wfSelect = byId("workflowSelect");
    wfWrap.hidden = !data.hasNativeWorkflow;
    if (data.hasNativeWorkflow) {
        wfSelect.replaceChildren();
        const allOpt = document.createElement("option");
        allOpt.value = "all";
        allOpt.textContent = "工作流：全部";
        wfSelect.append(allOpt);
        for (const wf of data.availableWorkflows) {
            const opt = document.createElement("option");
            opt.value = wf;
            opt.textContent = `工作流：${wf}`;
            if (state.filters.workflow === wf)
                opt.selected = true;
            wfSelect.append(opt);
        }
    }
    else if (state.filters.workflow !== "all") {
        state.filters.workflow = "all";
    }
}
const billboardHost = {
    get state() { return state; },
    get checkedAt() { return work.displayedAt; },
    get projectPath() { return currentProject()?.path; },
    dom: ctx.dom,
    openReader: ctx.openReader,
    navigate,
    save,
    rememberPosition,
    persistHistory: persistHistorySnapshot,
    isCurrent: data => ctx.data?.billboard?.data === data,
    loadRange: loadBoardRange,
    clearListActions,
    renderSummary,
    filtersChanged: onFilterMutated,
    clearFilters: clearAllSharedFilters,
    pickProject: openRepositoryDialog,
};
async function loadBoardRange(ids) {
    const previous = ctx.data?.billboard;
    if (state.projectId == null || !previous || ctx.offlineSnapshot)
        return;
    const epoch = ctx.epoch;
    byId("resultSummary").textContent = "正在读取列表…";
    try {
        const result = await api.billboard(state.projectId, { ...buildSharedFilterParams(state), rows: ids }, queryController?.signal);
        if (epoch !== ctx.epoch || previous !== ctx.data?.billboard)
            return;
        if (!sameSnapshot(result, previous) ||
            ids.some(id => !result.data.nodes.some(node => node.iid === id))) {
            showPendingQuery();
            void refreshData();
            return;
        }
        renderSummary();
        return result.data.nodes;
    }
    catch (error) {
        if (epoch !== ctx.epoch)
            return;
        const e = normalizeError(error);
        if (isAccessDenied(e)) {
            revokeProject(e);
            return;
        }
        byId("resultSummary").textContent = "列表范围已变化或读取失败";
        renderErrorState({ ...e, retryable: true });
    }
}
// ── 头部、摘要与芯片渲染 ──
function render() {
    work.renderNavigation();
    document.body.dataset.section = state.section ?? "project";
    byId("sectionTitle").textContent = state.view === "graph" ? "星图" : "事项";
    document.documentElement.style.setProperty("--scale", String(state.scale));
    document.body.dataset.projectId = state.projectId == null ? "" : String(state.projectId);
    document.body.dataset.view = state.view;
    document.body.dataset.appEpoch = String(ctx.epoch);
    const project = currentProject();
    const repository = byId("repository");
    repository.textContent = project ? `${project.path} ▾` : "选择项目 ▾";
    repository.title = project ? `${project.path} · 切换项目` : "选择项目";
    const identity = byId("identity");
    identity.classList.remove("auth-error");
    if (ctx.networkError) {
        identity.textContent = navigator.onLine ? "连接未确认" : "浏览器已离线";
        identity.classList.add("auth-error");
    }
    else if (ctx.authError) {
        identity.textContent = `${labelPlatform(ctx.backendInfo)} · ${ctx.backendInfo?.source?.host ?? ""} · 认证不可用（${ctx.authError.code}）`;
        identity.classList.add("auth-error");
    }
    else {
        const username = ctx.backendInfo?.identity?.username ?? ctx.backendInfo?.identityUsername ?? "?";
        identity.textContent = `${labelPlatform(ctx.backendInfo)} · ${ctx.backendInfo?.source?.host ?? ""} · ${username}${connectionId != null ? "（经 hub）" : ""}`;
    }
    const queryInput = byId("query");
    queryInput.placeholder = state.view === "graph" ? "筛选事项 · 标题、正文或标签" : "标题、正文、编号或链接";
    if (queryInput.value !== state.query)
        queryInput.value = state.query;
    document.querySelectorAll("button[data-view]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.view === (state.section === "project" ? state.view : state.section)));
    });
    document.querySelectorAll("[data-filter-status]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.filterStatus === state.filters.state));
    });
    document.querySelectorAll("[data-tag-match]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.tagMatch === state.filters.tagMatch));
    });
    const untaggedBtn = byId("untaggedToggle");
    untaggedBtn.setAttribute("aria-pressed", String(state.filters.untagged));
    byId("pageTitle").textContent =
        state.view === "graph" ? "Project Graph" : "Issues";
    const clearBtn = byId("clearFiltersBtn");
    clearBtn.disabled = !hasAnyNonDefaultFilter(state);
    renderChips();
    renderUpdates();
}
function renderSummary() {
    const summary = byId("resultSummary");
    const graph = ctx.data?.starMap?.data;
    if (state.view === "graph" && graph) {
        summary.textContent = `命中 ${graph.matchingCount} / ${graph.totalCount} 条${ctx.offline ? " · 离线快照" : ""}`;
        return;
    }
    const bb = ctx.data?.billboard?.data;
    if (!bb) {
        summary.textContent = "";
        return;
    }
    const hitCount = bb.matchingIids.length;
    const contextExtra = bb.visibleIids.length - hitCount;
    const flat = flatList(state);
    const ctxNote = state.view === "billboard" && contextExtra > 0 && !flat ? ` · 另有 ${contextExtra} 个祖先` : "";
    const stale = ctx.offline ? " · 离线快照" : "";
    summary.textContent = `${hitCount} / ${bb.totalCount} 项${ctxNote}${stale}`;
}
function renderChips() {
    const target = byId("chips");
    target.replaceChildren();
    const f = state.filters;
    if (f.action && f.action !== "all") {
        target.append(createButton(`${actionLabels[f.action]} ×`, () => {
            f.action = "all";
            onFilterMutated();
        }, "chip"));
    }
    const advanced = [
        ["type", "fType", "类型"], ["blocked", "fBlocked", "阻塞"],
        ["map", "fMap", "所属"], ["sort", "fSort", "排序"],
    ];
    for (const [key, id, label] of advanced) {
        const val = f[key];
        if (val === "all" || val === "updated")
            continue;
        const option = [...byId(id).options].find(o => o.value === val);
        const text = key === "map" ? val === "none" ? "无所属 Map" : "#" + val : option?.text ?? val;
        target.append(createButton(`${label} · ${text} ×`, () => {
            Object.assign(f, { [key]: defaultFilters()[key] });
            onFilterMutated();
        }, "chip"));
    }
    if (f.scope === "title")
        target.append(createButton("只看标题 ×", () => {
            f.scope = "all";
            onFilterMutated();
        }, "chip"));
    if (state.filters.state !== "open" && state.view === "graph") {
        const label = state.filters.state === "closed" ? "状态：已关闭" : "状态：全部";
        target.append(createButton(`${label} ×`, () => {
            state.filters.state = "open";
            onFilterMutated();
        }, "chip"));
    }
    if (state.filters.untagged) {
        target.append(createButton("无标签 ×", () => {
            state.filters.untagged = false;
            onFilterMutated();
        }, "chip"));
    }
    if (state.filters.workflow !== "all") {
        target.append(createButton(`工作流：${state.filters.workflow} ×`, () => {
            state.filters.workflow = "all";
            onFilterMutated();
        }, "chip"));
    }
    if (state.filters.owner !== "all") {
        target.append(createButton(`负责人：${state.filters.owner === "none" ? "未分配" : state.filters.owner} ×`, () => {
            state.filters.owner = "all";
            onFilterMutated();
        }, "chip"));
    }
    for (const tag of state.filters.tags) {
        target.append(createButton(`${tag} ×`, () => {
            state.filters.tags = state.filters.tags.filter((x) => x !== tag);
            onFilterMutated();
        }, "chip"));
    }
}
function renderNoProject() {
    const root = byId("mainContent");
    root.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.id = "emptyState";
    const title = document.createElement("h2");
    title.textContent = ctx.projects.length ? "选择一个项目开始阅读" : "添加第一个项目";
    const note = document.createElement("p");
    note.textContent = ctx.projects.length
        ? "打开项目后，可从列表查找事项，或切换到星图追踪依赖。"
        : "粘贴当前账号有权读取的 GitHub 或 GitLab 项目地址，无需下载仓库。";
    empty.append(title, note);
    for (const project of ctx.projects.slice(0, 6)) {
        const shortcut = createButton(project.path, () => void switchProject(project.id), "repo-choice");
        empty.append(shortcut);
    }
    const pick = createButton("选择或添加项目…", () => openRepositoryDialog(), "primary");
    empty.append(pick);
    root.append(empty);
}
function renderFirstSyncState(projectName) {
    const root = byId("mainContent");
    root.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = `正在为 ${projectName} 拉取首个本地快照…`;
    root.append(empty);
}
function renderErrorState(error) {
    clearListActions();
    const root = byId("mainContent");
    root.replaceChildren();
    const box = document.createElement("div");
    box.className = "empty";
    const msg = document.createElement("p");
    msg.textContent = error.disposition ? error.disposition() : (error.message ?? "读取失败");
    box.append(msg);
    if (error.retryable !== false) {
        box.append(createButton("重试", () => void refreshData(), "primary small"));
    }
    else {
        box.append(createButton("选择其他项目", openRepositoryDialog, "small"));
    }
    root.append(box);
}
function reportError(error) {
    const statusEl = maybeById("readerStatus");
    if (statusEl)
        statusEl.textContent = errorText(error);
}
// ── SSE 增量调度订阅 ──
let scheduleHint = "";
const appliedLinksRevision = new Map();
function armSync() {
    if (document.visibilityState !== "visible" || !currentProject()?.membership || ctx.networkError) {
        disconnectEvents();
        return;
    }
    connectEvents(state.projectId, {
        revision: (info) => void onRevision(info),
        hello: () => {
            if (!ctx.backendDropped)
                return;
            ctx.backendDropped = false;
            renderUpdates();
            void refreshData();
        },
        heartbeat: (info) => {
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
            const applied = appliedLinksRevision.get(String(info.projectId)) ?? 0;
            if (info.revision < applied)
                return;
            appliedLinksRevision.set(String(info.projectId), info.revision);
            if (String(info.projectId) === String(state.projectId)) {
                void refreshData();
            }
        },
        "links-reconcile-blocked": (info) => {
            if (String(info.projectId) !== String(state.projectId))
                return;
            ctx.linksBlocked = true;
        },
        error: (data) => {
            if (isAccessDenied(data.error))
                return revokeProject(data.error);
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
        if (ctx.networkError?.code === "NETWORK" && navigator.onLine)
            void retryBackend();
        if (shellState === "ready")
            armSync();
    }
    else {
        disconnectEvents();
    }
});
async function onRevision(info) {
    if (String(info.projectId) !== String(state.projectId))
        return;
    const epoch = ctx.projectEpoch;
    try {
        const log = await api.synclog(info.projectId);
        if (epoch !== ctx.projectEpoch)
            return;
        const newest = [...log.entries].reverse().find((entry) => {
            if (!entry || typeof entry !== "object" || !("projectId" in entry))
                return false;
            return String(entry.projectId) === String(info.projectId);
        });
        const rawChanges = newest && typeof newest === "object" && "changes" in newest ? newest.changes : null;
        const changes = rawChanges &&
            typeof rawChanges === "object" &&
            "added" in rawChanges &&
            "updated" in rawChanges &&
            "removed" in rawChanges &&
            Array.isArray(rawChanges.added) &&
            Array.isArray(rawChanges.updated) &&
            Array.isArray(rawChanges.removed)
            ? {
                added: rawChanges.added,
                updated: rawChanges.updated,
                removed: rawChanges.removed,
            }
            : null;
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
        else if (state.reader) {
            // 详情后台子资源补齐（评论 / 单点关系）完成后自动无损刷新当前阅读器
            ctx.readerEnvelopeCache.delete(`${state.projectId}:${state.reader.id}`);
            void renderReader(ctx, { autoSelectInitialGroup: false });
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
    for (const id of updatedIds) {
        ctx.readerEnvelopeCache.delete(`${state.projectId}:${id}`);
    }
    if (state.reader) {
        for (const item of state.reader.trail) {
            if (updatedIds.has(item.id)) {
                item.updatePending = true;
                ctx.readerEnvelopeCache.delete(`${state.projectId}:${item.id}`);
            }
        }
        if (updatedIds.has(state.reader.id)) {
            state.reader.updatePending = true;
            ctx.readerEnvelopeCache.delete(`${state.projectId}:${state.reader.id}`);
            void renderReader(ctx, { autoSelectInitialGroup: false });
        }
    }
    renderUpdates();
}
function isAccessDenied(e) {
    return isAuthFailure(e) || e.status === 403 || e.status === 404 ||
        ["PROJECT_NOT_MEMBER", "PROJECT_UNAVAILABLE", "PERMISSION_DENIED", "ISSUE_ACCESS_DENIED"].includes(e.code);
}
function revokeProject(error, publish = true) {
    if (ctx.offlineSnapshot)
        setShell("pending");
    work.clear(true);
    const project = currentProject();
    const identityRevoked = isAuthFailure(error);
    if (!project && !identityRevoked)
        return;
    if (ctx.backendInfo) {
        void clearWriteIntents(ctx.backendInfo.accessContext, identityRevoked ? undefined : project?.id).catch(() => { });
    }
    if (identityRevoked) {
        for (const record of ctx.projects)
            record.membership = false;
    }
    else if (project)
        project.membership = false;
    if (publish) {
        if (identityRevoked) {
            try {
                if (positionKey(readOffline()?.backendInfo ?? null) === positionKey(ctx.backendInfo)) {
                    localStorage.removeItem(OFFLINE_KEY);
                }
            }
            catch { }
        }
        else if (project) {
            writeOffline(cache => {
                const revoked = cache.projects.find(p => String(p.id) === String(project.id));
                if (revoked)
                    revoked.membership = false;
                delete cache.billboards[String(project.id)];
            });
        }
    }
    resetForProject(project?.id ?? null, identityRevoked ? "identity" : "project");
    persistHistorySnapshot();
    save();
    render();
    byId("resultSummary").textContent = "项目不可读取";
    byId("newIssueButton").disabled = true;
    renderErrorState(error);
}
async function syncNow(reason, initial = false) {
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
        if (!initial && !ctx.data && state.projectId != null)
            void refreshData();
    }
    catch (error) {
        if (error instanceof DOMException && error.name === "AbortError")
            return;
        const e = normalizeError(error);
        if (projectEpoch !== ctx.projectEpoch || projectId !== state.projectId)
            return;
        if (isAccessDenied(e))
            return revokeProject(e);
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
    if (ctx.syncing && navigator.onLine) {
        b.textContent = "同步中…";
        return;
    }
    const offline = !navigator.onLine || ctx.offline || ctx.backendDropped || ctx.offlineSnapshot;
    const at = offline ? work.displayedAt : ctx.syncedAt;
    const time = at
        ? new Date(at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        : "";
    if (offline) {
        b.title = "当前仓库快照（本地时间）" + (at ? new Date(at).toLocaleString() : "未知");
        b.textContent = `离线快照 · ${time || "--:--"}`;
    }
    else if (ctx.syncedAt) {
        b.textContent = `已同步 · ${time}`;
        b.title = ["本地时间 " + new Date(ctx.syncedAt).toLocaleString(), scheduleHint, "点击立即同步"].filter(Boolean).join(" · ");
    }
    else {
        b.textContent = "同步";
    }
    const scope = currentProject()?.path;
    if (scope) {
        b.title = scope + " · " + (b.title || "手动同步");
        b.setAttribute("aria-label", scope + " · " + b.textContent);
    }
}
function renderUpdates() {
    if (state.reader)
        refreshReaderStatus(ctx);
    const bar = byId("updateBar");
    const offlineLike = Boolean(!navigator.onLine || ctx.offline || ctx.backendDropped || ctx.offlineSnapshot);
    bar.classList.toggle("error", offlineLike);
    bar.classList.toggle("hidden", !offlineLike && !ctx.pendingChanges);
    bar.replaceChildren();
    bar.dataset.state = ctx.offlineSnapshot
        ? "offline-snapshot"
        : !navigator.onLine
            ? "browser-offline"
            : ctx.backendDropped
                ? "backend-dropped"
                : ctx.offline
                    ? "sync-failed"
                    : ctx.pendingChanges
                        ? "pending"
                        : "";
    if (ctx.offlineSnapshot) {
        bar.textContent = `离线数据 · 本地时间 ${shortTime(ctx.syncedAt) || "--:--"} 快照 · 正在连接本机后端…`;
    }
    else if (!navigator.onLine) {
        bar.textContent = "浏览器已离线 · 当前仓库快照（本地时间）" +
            (work.displayedAt ? new Date(work.displayedAt).toLocaleString() : "未知") +
            " · 当前内容可能过期，恢复网络后请核对更新。";
    }
    else if (ctx.backendDropped) {
        bar.append(document.createTextNode("本机后端连接中断 · 正在自动重连；保留当前快照与阅读位置。 "), createButton("重新连接", () => location.reload(), "small"));
    }
    else if (ctx.offline) {
        const code = ctx.lastSyncError?.code ?? "";
        bar.append(document.createTextNode(`连接失败${code ? `（${code}）` : ""} · 保留最后同步的快照，阅读位置不变；草稿不会自动提交。 `), createButton("重试同步", () => void syncNow("manual"), "small"));
    }
    else if (ctx.pendingChanges) {
        const changes = ctx.pendingChanges;
        const count = changes.added.length +
            changes.updated.length +
            changes.removed.length +
            changes.linksAdded.length +
            changes.linksRemoved.length;
        bar.append(document.createTextNode(`${count} 项外部更新待应用 `), createButton("刷新视图", () => {
            ctx.pendingChanges = null;
            renderUpdates();
            void refreshData();
        }, "small primary"), createButton("查看明细", () => openChangesDialog(), "small"));
    }
    renderSyncButton();
}
function openChangesDialog() {
    const changes = ctx.pendingChanges;
    if (!changes)
        return;
    const body = byId("changesBody");
    body.replaceChildren();
    const summary = document.createElement("p");
    summary.textContent = `新增 ${changes.added.length} · 更新 ${changes.updated.length} · 移除 ${changes.removed.length}`;
    body.append(summary);
    const applyBtn = createButton("立即更新当前视图", () => {
        ctx.pendingChanges = null;
        byId("changesDialog").close();
        renderUpdates();
        void refreshData();
    }, "primary");
    body.append(applyBtn);
    byId("changesDialog").showModal();
}
// ── 一级视图导航与项目切换 ──
function scrollKey() {
    return [state.allProjects ? "all" : state.projectId, state.section === "project" ? state.view : state.section].join(":");
}
function rememberPosition() {
    const content = maybeById("mainContent");
    if (content && state.projectId != null) {
        state.scroll[scrollKey()] = content.scrollTop;
    }
    save();
}
function navigate(view, id, trigger) {
    rememberPosition();
    const leaving = snapshotState();
    state.view = view;
    state.section = "project";
    if (view === "graph")
        state.allProjects = false;
    if (view === "graph" && id != null)
        graphView.locate(state, id);
    if (state.reader?.mode === "full" || (view === "graph" && id != null)) {
        state.reader = null;
    }
    syncReaderDialogPresentation(ctx);
    historyPush(leaving, trigger);
    render();
    if (state.projectId)
        showPendingQuery();
    if (view === "graph" && state.projectId)
        ctx.dom.mainContent?.focus({ preventScroll: true });
    void refreshData("navigate");
}
let createForm;
function resetForProject(projectId, revoked) {
    work.clear(!!revoked);
    createForm.leave(revoked);
    if (revoked)
        clearCommentEdits(revoked === "identity" ? undefined : String(projectId));
    clearListActions();
    ctx.projectEpoch += 1;
    invalidateQuery();
    ctx.syncing = false;
    disconnectEvents();
    draftFilters = null;
    ++previewEpoch;
    resetDiscovery();
    for (const dialog of document.querySelectorAll("dialog[open]"))
        dialog.close();
    state = { ...defaultState(), projectId, scale: state.scale, accessKey: positionKey(ctx.backendInfo) };
    ctx.backendDropped = false;
    ctx.lastSyncError = null;
    ctx.staleLinks.clear();
    ctx.linksBlocked = ctx.staleLinksTruncated = false;
    scheduleHint = "";
    for (const id of ["trail", "readerProject", "mainContent", "presetTags", "inlineTagList", "workflowSelect", "readerBody", "readerMeta", "readerTitle", "readerTabs"]) {
        byId(id).replaceChildren();
    }
    byId("newIssueButton").disabled = false;
    byId("workflowFilterWrap").hidden = true;
    byId("tagPopoverDetails").open = false;
    byId("tagPopoverSummary").textContent = "标签 ▾";
    byId("resultSummary").textContent = projectId == null ? "" : "正在读取项目…";
    ctx.offline = false;
    ctx.pendingChanges = null;
    ctx.detailCache.clear();
    ctx.readerEnvelopeCache.clear();
    ctx.knownIids.clear();
    ctx.data = null;
    ctx.syncedAt = null;
    syncReaderDialogPresentation(ctx);
}
async function switchProject(projectId) {
    rememberPosition();
    const leaving = snapshotState();
    work.clearOrigin();
    resetForProject(projectId);
    state.section = leaving.section ?? "home";
    state.view = leaving.view;
    const epoch = ctx.projectEpoch;
    historyPush(leaving);
    render();
    await ensureProjectSynced();
    if (epoch !== ctx.projectEpoch)
        return;
    await refreshData();
    if (epoch === ctx.projectEpoch)
        armSync();
}
async function ensureProjectSynced() {
    const project = currentProject();
    if (!project || !project.membership)
        return;
    if (project.snapshot?.lastSuccessAt) {
        ctx.syncedAt = project.snapshot.lastSuccessAt;
        return;
    }
    renderFirstSyncState(project.name);
    await syncNow("manual", true);
}
// ── 高级筛选对话框（与顶栏双向同步）──
let draftFilters = null;
function openFilters() {
    draftFilters = structuredClone(state.filters);
    mountFiltersModal();
    byId("filtersDialog").showModal();
}
let previewEpoch = 0;
async function previewFilters() {
    const request = ++previewEpoch;
    const preview = byId("filterPreview");
    if (!draftFilters || !state.projectId || ctx.offline) {
        preview.textContent = "当前没有可查询的项目。";
        return;
    }
    if (!ctx.pendingChanges && ctx.data?.queryKey === filterKey(draftFilters)) {
        const count = ctx.data.billboard?.data.matchingIids.length ?? ctx.data.starMap?.data.matchingCount;
        if (count != null) {
            preview.textContent = `应用后命中 ${count} 条；当前主视图尚未改变。`;
            return;
        }
    }
    preview.textContent = "正在核对命中…";
    try {
        if (work.multiple || state.risk) {
            const count = await work.previewCount(buildSharedFilterParams(state, draftFilters));
            if (request === previewEpoch)
                preview.textContent = "应用后命中 " + count + " 条；当前主视图尚未改变。";
            return;
        }
        const { data } = await api.billboard(state.projectId, { ...buildSharedFilterParams(state, draftFilters), rows: "first" });
        if (request === previewEpoch) {
            preview.textContent = `应用后命中 ${data.matchingIids.length} 条；当前主视图尚未改变。`;
        }
    }
    catch {
        if (request === previewEpoch)
            preview.textContent = "暂时无法预览筛选结果。";
    }
}
function mountFiltersModal() {
    if (!draftFilters)
        return;
    const bb = ctx.data?.billboard?.data ?? ctx.data?.starMap?.data;
    const owners = bb?.overview?.owners ?? [...new Set(work.visible.flatMap(p => p.data?.overview.owners ?? []))];
    const mapSelect = byId("fMap");
    mapSelect.replaceChildren(new Option("全部目标", "all"), new Option("无所属 Map", "none"));
    for (const map of bb?.overview?.maps ?? [])
        mapSelect.add(new Option(`#${map.iid} ${map.title}`, String(map.iid)));
    const ownerSelect = byId("fOwner");
    ownerSelect.replaceChildren();
    const allOwner = document.createElement("option");
    allOwner.value = "all";
    allOwner.textContent = "全部负责人";
    ownerSelect.append(allOwner, new Option("未分配", "none"));
    for (const owner of owners) {
        if (owner === "none")
            continue;
        const opt = document.createElement("option");
        opt.value = owner;
        opt.textContent = owner;
        ownerSelect.append(opt);
    }
    const mapping = {
        fState: "state",
        fOwner: "owner",
        fType: "type",
        fMap: "map",
        fBlocked: "blocked",
        fSort: "sort",
    };
    for (const [id, key] of Object.entries(mapping)) {
        const sel = maybeById(id);
        if (!sel)
            continue;
        sel.value = String(draftFilters[key] ?? "all");
        sel.onchange = () => {
            if (!draftFilters)
                return;
            updateFilter(draftFilters, key, sel.value);
            void previewFilters();
        };
    }
    document.querySelectorAll('input[name="tagMatch"]').forEach((radio) => {
        radio.checked = radio.value === draftFilters?.tagMatch;
        radio.onchange = () => {
            if (draftFilters && (radio.value === "any" || radio.value === "all")) {
                draftFilters.tagMatch = radio.value;
                void previewFilters();
            }
        };
    });
    const tagBox = byId("filterTags");
    tagBox.replaceChildren();
    for (const tag of bb?.availableTags ?? []) {
        const lbl = document.createElement("label");
        lbl.className = "inline-tag-option";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = tag;
        cb.checked = draftFilters.tags.includes(tag);
        cb.onchange = () => {
            if (!draftFilters)
                return;
            if (cb.checked) {
                draftFilters.untagged = false;
                if (!draftFilters.tags.includes(tag))
                    draftFilters.tags.push(tag);
            }
            else {
                draftFilters.tags = draftFilters.tags.filter((t) => t !== tag);
            }
            void previewFilters();
        };
        lbl.append(cb, createTagBadge(tag));
        tagBox.append(lbl);
    }
    void previewFilters();
}
// ── 项目发现与切换连接、诊断包 ──
let discoverySeq = 0;
let discoveryTimer;
let selectionSequence = 0;
function openRepositoryDialog() {
    byId("repoScopeNote").textContent =
        ctx.backendInfo?.scope === "participating-repositories"
            ? "范围：当前 GitHub 账号参与的仓库"
            : "范围：当前 GitLab 身份有成员权限的项目";
    byId("repoBindingNote").textContent =
        `实例：${ctx.backendInfo?.source?.baseUrl ?? ""}`;
    renderRepositoryOptions();
    resetDiscovery();
    byId("repositoryDialog").showModal();
    void runDiscovery(false);
}
function renderRepositoryOptions() {
    const box = byId("repositoryOptions");
    box.replaceChildren();
    if (!ctx.projects.length) {
        box.innerHTML = '<p class="small muted">尚未加入任何项目。</p>';
        return;
    }
    for (const p of ctx.projects) {
        const btn = createButton(`${p.name} (${p.path})`, () => void switchProject(p.id), `repo-choice${String(p.id) === String(state.projectId) ? " primary" : ""}`);
        box.append(btn);
    }
}
function resetDiscovery() {
    selectionSequence += 1;
    discoverySeq += 1;
    byId("repositoryFeedback").textContent = "";
    clearTimeout(discoveryTimer);
    byId("projectQuery").value = "";
    byId("projectFeedback").textContent = "";
    byId("projectDiscoveryResults").replaceChildren();
}
function scheduleDiscovery() {
    clearTimeout(discoveryTimer);
    discoveryTimer = window.setTimeout(() => void runDiscovery(false), DISCOVERY_DEBOUNCE_MS);
}
async function runDiscovery(autoSelect) {
    const mySeq = ++discoverySeq;
    const query = byId("projectQuery").value.trim();
    const feedback = byId("projectFeedback");
    const container = byId("projectDiscoveryResults");
    feedback.textContent = "正在检索项目…";
    try {
        const res = await api.projectDiscovery(query);
        if (mySeq !== discoverySeq)
            return;
        container.replaceChildren();
        feedback.textContent = res.items.length ? `找到 ${res.items.length} 个项目` : "没有匹配的项目";
        for (const item of res.items) {
            const btn = createButton(`${item.name} · ${item.pathWithNamespace}`, () => void selectDiscoveryItem(item), "discovery-item");
            container.append(btn);
        }
        if (autoSelect && res.items.length > 0) {
            await selectDiscoveryItem(res.items[0]);
        }
    }
    catch (err) {
        if (mySeq !== discoverySeq)
            return;
        feedback.textContent = errorText(err);
    }
}
async function selectDiscoveryItem(item) {
    const existing = findProjectByRef(item.id) ?? findProjectByRef(item.pathWithNamespace);
    if (existing)
        return switchProject(existing.id);
    await addAndSelectProject(item.pathWithNamespace, byId("projectFeedback"));
}
async function addAndSelectProject(address, feedback) {
    const request = ++selectionSequence;
    const epoch = ctx.projectEpoch;
    const current = () => epoch === ctx.projectEpoch && request === selectionSequence &&
        byId("repositoryDialog").open;
    feedback.textContent = "检测中…";
    try {
        const added = await api.addProject(address);
        await loadProjects();
        if (current() && !ctx.networkError && !ctx.authError)
            await switchProject(added.project.id);
    }
    catch (error) {
        if (current() && isAuthFailure(normalizeError(error)))
            revokeProject(normalizeError(error));
        else if (current())
            feedback.textContent = errorText(error);
    }
}
function mountConnectionInfo() {
    const info = byId("connectionInfo");
    const backend = ctx.backendInfo;
    const username = backend?.identity?.username ?? backend?.identityUsername ?? "?";
    info.textContent = backend
        ? `${labelPlatform(backend)} · ${backend.source?.host ?? ""} · ${username}（${backend.backendId}）`
        : "未连接";
}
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
            const response = await hubConnections();
            list.replaceChildren();
            for (const connection of response.connections)
                list.append(hubConnectionCard(connection));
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
function hubConnectionCard(connection) {
    const card = document.createElement("div");
    card.className = "connection-card row between";
    card.setAttribute("role", "listitem");
    card.dataset.backendId = connection.connectionId;
    const text = document.createElement("span");
    text.textContent = `${connection.identityUsername || "?"} @ ${connection.host} (${connection.platform})`;
    card.append(text);
    if (connection.directOnly) {
        const entry = connection.entry;
        if (connection.running && entry && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(entry)) {
            card.append(createButton("直连打开 ↗", () => {
                window.open(entry, "_blank", "noopener,noreferrer");
            }, "small"));
        }
        else {
            card.append(textSpan("直连后端未运行，请先从本机启动。"));
        }
        return card;
    }
    if (connection.connectionId !== connectionId) {
        const status = textSpan("");
        status.setAttribute("role", "status");
        const action = createButton(connection.running ? "切换" : "启动并切换", async () => {
            action.disabled = true;
            status.textContent = "正在连接…";
            try {
                const result = await hubStart(connection.connectionId);
                if (card.isConnected && card.closest("dialog[open]")) {
                    location.assign(result.entry);
                    status.textContent = "";
                    action.disabled = false;
                }
            }
            catch (error) {
                status.textContent = errorText(error) + "。请重新打开连接列表。";
                action.disabled = false;
            }
        }, "small");
        card.append(action, status);
    }
    return card;
}
function connectionCard(connection) {
    const card = document.createElement("div");
    card.className = "connection-card row between";
    card.setAttribute("role", "listitem");
    card.dataset.backendId = connection.backendId;
    const text = document.createElement("span");
    text.textContent = `${connection.identityUsername || "?"} @ ${connection.host} :${connection.port || "?"}`;
    card.append(text);
    if (!connection.current && connection.running && connection.port) {
        card.append(createButton("切换", () => location.assign(`http://127.0.0.1:${connection.port}/`), "small"));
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
async function mountDiagnostics() {
    const info = byId("diagInfo");
    const result = byId("diagResult");
    const button = byId("diagButton");
    try {
        const diag = await api.diagnostics();
        info.textContent = `版本 ${String(diag.productVersion ?? "?")} · 端口 ${String(diag.port ?? "?")}`;
    }
    catch {
        info.textContent = "诊断信息不可用";
    }
    button.onclick = async () => {
        button.disabled = true;
        result.textContent = "正在生成诊断包…";
        try {
            const payload = await api.diagnosticsPackage();
            result.textContent = `已生成 ${formatBytes(payload.zipBytes)}：${payload.zipPath}`;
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
    for (const scale of [0.85, 1, 1.1, 1.25]) {
        target.append(createButton(`${Math.round(scale * 100)}%`, () => {
            state.scale = scale;
            document.documentElement.style.setProperty("--scale", String(scale));
            save();
            mountScaleOptions();
        }, state.scale === scale ? "primary small" : "small"));
    }
}
// ── 事件接线 ──
function wireEvents() {
    watchWorkspaceIntent();
    window.addEventListener("beforeunload", event => {
        if (!hasCommentEdits() && !createForm.hasInput())
            return;
        event.preventDefault();
        event.returnValue = true;
    });
    window.addEventListener("storage", event => {
        if (!ctx.backendInfo || (event.key !== OFFLINE_KEY &&
            !(ctx.offlineSnapshot && event.key === null && event.storageArea === localStorage)))
            return;
        const cache = readOffline();
        if (!cache || positionKey(cache.backendInfo) !== positionKey(ctx.backendInfo)) {
            revokeProject({ code: "IDENTITY_CHANGED", message: "授权已变化，请重新加载页面核对身份。", retryable: false }, false);
            return;
        }
        invalidateMissingProjects(cache.projects);
    });
    window.addEventListener("offline", renderUpdates);
    window.addEventListener("online", () => {
        if (ctx.networkError?.code === "NETWORK") {
            void retryBackend(true);
            return;
        }
        if (shellState !== "ready")
            return;
        renderUpdates();
        if (state.projectId != null && !ctx.backendDropped)
            void syncNow("manual");
    });
    document.querySelectorAll("[data-close]").forEach((b) => {
        b.onclick = () => byId(b.dataset.close ?? "").close();
    });
    document.querySelectorAll("[data-filter-status]").forEach((b) => {
        b.onclick = () => {
            const next = b.dataset.filterStatus;
            if (next !== state.filters.state && (next === "open" || next === "closed" || next === "all")) {
                state.filters.state = next;
                onFilterMutated();
            }
        };
    });
    document.querySelectorAll("[data-tag-match]").forEach((b) => {
        b.onclick = () => {
            const next = b.dataset.tagMatch;
            if (next !== state.filters.tagMatch && (next === "any" || next === "all")) {
                state.filters.tagMatch = next;
                onFilterMutated();
            }
        };
    });
    byId("untaggedToggle").onclick = () => {
        state.filters.untagged = !state.filters.untagged;
        if (state.filters.untagged) {
            state.filters.tags = [];
        }
        onFilterMutated();
    };
    byId("workflowSelect").onchange = () => {
        state.filters.workflow = byId("workflowSelect").value || "all";
        onFilterMutated();
    };
    byId("clearFiltersBtn").onclick = () => {
        clearAllSharedFilters();
    };
    const shared = byId("graphFilters");
    shared.onclick = () => {
        const open = shared.getAttribute("aria-expanded") !== "true";
        shared.setAttribute("aria-expanded", String(open));
        shared.textContent = open ? "收起共享筛选" : "展开共享筛选";
    };
    const popover = byId("tagPopoverDetails", HTMLDetailsElement);
    document.addEventListener("pointerdown", event => {
        const target = asNode(event.target);
        if (popover.open && (!target || !popover.contains(target)))
            popover.open = false;
    });
    document.addEventListener("focusin", event => {
        const target = asNode(event.target);
        if (popover.open && (!target || !popover.contains(target)))
            popover.open = false;
    });
    const search = byId("query", HTMLInputElement);
    search.addEventListener("keydown", event => {
        if (!event.isComposing && event.key === "Enter") {
            event.preventDefault();
            const result = byId("mainContent").querySelector(".record:not(.is-ancestor-context) [data-row-open]");
            if (result)
                result.click();
            else if (state.query.trim()) {
                const query = state.query;
                void refreshData().then(() => {
                    if (query === state.query && document.activeElement === search && !state.reader) {
                        byId("mainContent").querySelector(".record:not(.is-ancestor-context) [data-row-open]")?.click();
                    }
                });
            }
            return;
        }
        if (event.isComposing || event.key !== "ArrowDown")
            return;
        event.preventDefault();
        enterResults = true;
        focusResult();
    });
    search.onblur = () => { enterResults = false; };
    search.addEventListener("input", () => {
        enterResults = false;
        const changed = state.query.trim() !== search.value.trim();
        state.query = search.value;
        if (state.filters.state === "open" && /^(?:#?\d+$|https?:\/\/)/i.test(state.query.trim()))
            state.filters.state = "all";
        if (changed)
            onFilterMutated(true);
    });
    // 阅读器返回栈、完整页面升级与 Esc 单层退栈控制
    byId("readerBack").onclick = () => void popOrCloseReader(ctx);
    byId("readerClose").onclick = () => void popOrCloseReader(ctx);
    byId("readerReturnList").onclick = ctx.goList;
    byId("readerFullPage").onclick = () => void upgradePreviewToFullPage(ctx);
    const readerDialog = byId("reader");
    new ResizeObserver(([entry]) => {
        readerDialog.style.setProperty("--header-height", entry.borderBoxSize[0].blockSize + "px");
    }).observe(readerDialog.querySelector(".reader-header"));
    readerDialog.addEventListener("cancel", (ev) => {
        // 拦截浏览器默认一次性关掉整个 modal dialog 的行为，改为严格逐层弹出阅读栈
        ev.preventDefault();
        void popOrCloseReader(ctx);
    });
    readerDialog.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
            asElement(event.target)?.closest("input,select,textarea,[contenteditable]"))
            return;
        if (event.key.toLowerCase() === "h") {
            event.preventDefault();
            readerDialog.querySelector('[data-reader-tab="prompt"]')?.click();
        }
    });
    document.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape" || ev.isComposing || ev.defaultPrevented)
            return;
        if (document.querySelector("dialog[open]:not(#reader)"))
            return;
        // 点击外部关闭标签下拉
        if (popover.open) {
            popover.open = false;
            byId("tagPopoverSummary").focus();
            ev.preventDefault();
            return;
        }
        // Repeated native cancel events can become non-cancelable. Consume Esc before dialog dismissal.
        if (state.reader && (state.reader.mode === "full" || readerDialog.open)) {
            ev.preventDefault();
            void popOrCloseReader(ctx);
        }
    });
    window.addEventListener("resize", () => {
        if (state.reader) {
            syncReaderDialogPresentation(ctx);
        }
    });
    byId("copyLink").onclick = async () => {
        const id = state.reader?.id;
        if (id == null)
            return;
        const url = new URL(location.href);
        url.search = "";
        url.searchParams.set("project", String(currentProject()?.id ?? state.projectId));
        url.searchParams.set("issue", String(id));
        try {
            await navigator.clipboard.writeText(url.href);
            byId("readerStatus").textContent = "独立页面链接已复制";
        }
        catch {
            byId("readerStatus").textContent = url.href;
        }
    };
    byId("readerScroll").addEventListener("scroll", () => {
        if (!state.reader)
            return;
        state.reader.scrollTop = byId("readerScroll").scrollTop;
        save();
    }, { passive: true });
    const rememberReader = () => {
        const reader = state.reader;
        if (reader?.tab === "body")
            requestAnimationFrame(() => { if (reader === state.reader)
                work.record(reader.id); });
    };
    byId("readerScroll").addEventListener("scroll", rememberReader, { passive: true });
    window.addEventListener("scroll", rememberReader, { passive: true });
    createForm = wireCreate(ctx, openRepositoryDialog, currentProject);
    byId("filtersButton").onclick = openFilters;
    byId("applyFilters").onclick = () => {
        if (!draftFilters)
            return;
        byId("filtersDialog").close();
        if (filterKey() === filterKey(draftFilters))
            return;
        state.filters = structuredClone(draftFilters);
        onFilterMutated();
    };
    byId("resetDraftFilters").onclick = () => {
        draftFilters = defaultFilters();
        mountFiltersModal();
    };
    byId("repository").onclick = openRepositoryDialog;
    byId("projectQuery").addEventListener("input", () => {
        selectionSequence++;
        scheduleDiscovery();
    });
    byId("repositoryAddress").addEventListener("input", () => {
        selectionSequence++;
        byId("repositoryFeedback").textContent = "";
    });
    byId("checkRepository").onclick = async () => {
        const address = byId("repositoryAddress").value.trim();
        const feedback = byId("repositoryFeedback");
        if (!address) {
            feedback.textContent = "请先填写项目地址。";
            return;
        }
        await addAndSelectProject(address, feedback);
    };
    byId("settingsButton").onclick = () => {
        mountConnectionInfo();
        void mountDiagnostics();
        mountScaleOptions();
        byId("displayDialog").showModal();
    };
    byId("connectionButton").onclick = () => void openConnectionDialog();
    byId("syncButton").onclick = () => void syncNow("manual");
    window.addEventListener("popstate", (event) => {
        if (shellState !== "ready")
            return;
        const rawState = event.state;
        let trigger;
        resetForProject(null);
        const candidateRef = isPlainObject(rawState) &&
            (typeof rawState.projectId === "string" || typeof rawState.projectId === "number")
            ? rawState.projectId
            : null;
        if (isPlainObject(rawState) &&
            rawState.accessKey === positionKey(ctx.backendInfo) &&
            (rawState.projectId == null || findProjectByRef(candidateRef))) {
            trigger = typeof rawState.trigger === "string" ? rawState.trigger : undefined;
            state = restoreWorkspace(rawState);
            state.projectId = currentProject()?.id ?? null;
        }
        else {
            applyRoute();
        }
        render();
        save();
        const intent = workspaceIntent;
        const { projectId, view, section } = state;
        const savedTop = state.scroll[scrollKey()];
        const key = filterKey();
        const pending = refreshData("restore", true);
        const { epoch, projectEpoch } = ctx;
        void pending.then(() => {
            if (epoch !== ctx.epoch || projectEpoch !== ctx.projectEpoch || state.reader ||
                intent !== workspaceIntent || projectId !== state.projectId || view !== state.view ||
                section !== state.section || key !== filterKey())
                return;
            const root = byId("mainContent");
            if (view === "billboard" && ctx.data?.billboard) {
                const source = trigger && document.querySelector(`[data-history-trigger="${CSS.escape(trigger)}"]`);
                if (source && root.contains(source) && isPlainObject(rawState) && typeof rawState.triggerTop === "number") {
                    root.scrollTop += source.getBoundingClientRect().top - rawState.triggerTop;
                }
                else if (typeof savedTop === "number")
                    root.scrollTop = savedTop;
            }
            ctx.view.restoreFocus(root, { kind: "history", iid: state.selected, trigger });
        });
        armSync();
    });
    window.addEventListener("pagehide", () => {
        invalidateQuery();
        if (state.reader?.mode === "full")
            state.reader.scrollTop = window.scrollY;
        rememberPosition();
    });
    byId("mainContent").addEventListener("scroll", () => {
        if (state.projectId != null) {
            state.scroll[scrollKey()] =
                byId("mainContent").scrollTop;
        }
    }, { passive: true });
}
// ── 冷启动与离线快照 ──
const BOOT_BUDGET_MS = 2500;
const BOOT_GIVE_UP_MS = 15000;
const OFFLINE_KEY = connectionId
    ? `wayfinder-graph-offline-v2:${connectionId}`
    : "wayfinder-graph-offline-v2";
function isOfflineCache(value) {
    if (!isPlainObject(value) ||
        typeof value.backendId !== "string" ||
        !Array.isArray(value.projects) ||
        !isPlainObject(value.billboards)) {
        return false;
    }
    const info = value.backendInfo;
    if (!isPlainObject(info) ||
        typeof info.backendId !== "string" ||
        (info.platform !== "gitlab" && info.platform !== "github") ||
        (info.identityId !== null && typeof info.identityId !== "string") ||
        !isPlainObject(info.auth) ||
        typeof info.auth.status !== "string" ||
        !isPlainObject(info.source) ||
        typeof info.source.host !== "string" ||
        typeof info.source.baseUrl !== "string" ||
        !isPlainObject(info.accessContext)) {
        return false;
    }
    for (const project of value.projects) {
        if (!isPlainObject(project) ||
            (typeof project.id !== "string" &&
                (typeof project.id !== "number" || !Number.isFinite(project.id))) ||
            typeof project.name !== "string" ||
            typeof project.path !== "string" ||
            (project.platform !== "gitlab" && project.platform !== "github") ||
            typeof project.membership !== "boolean") {
            return false;
        }
    }
    for (const entry of Object.values(value.billboards)) {
        if (!isPlainObject(entry) ||
            (entry.syncedAt !== null && typeof entry.syncedAt !== "string") ||
            typeof entry.cachedAt !== "string" ||
            !isPlainObject(entry.data) ||
            !Array.isArray(entry.data.nodes) ||
            !Array.isArray(entry.data.availableTags) ||
            !Array.isArray(entry.data.availableWorkflows) ||
            !Array.isArray(entry.data.matchingIids) ||
            !Array.isArray(entry.data.visibleIids) ||
            !Array.isArray(entry.data.rootIids) ||
            typeof entry.data.totalCount !== "number" ||
            !Number.isFinite(entry.data.totalCount)) {
            return false;
        }
    }
    return true;
}
function readOffline() {
    try {
        const raw = localStorage.getItem(OFFLINE_KEY);
        if (!raw)
            return null;
        const parsed = JSON.parse(raw);
        return isOfflineCache(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
function writeOffline(patch, bind = false) {
    const info = ctx.backendInfo;
    const key = positionKey(info);
    if (!info || !key || ctx.offlineSnapshot)
        return;
    try {
        let cache = readOffline();
        if (!cache || positionKey(cache.backendInfo) !== key) {
            if (!bind)
                return;
            cache = { backendId: info.backendId, backendInfo: info, projects: [], billboards: {} };
        }
        cache.backendInfo = info;
        patch(cache);
        localStorage.setItem(OFFLINE_KEY, JSON.stringify(cache));
    }
    catch { }
}
function cacheOfflineBillboard(data) {
    if (state.projectId == null || !currentProject()?.membership || hasAnyNonDefaultFilter(state))
        return;
    const projectId = String(state.projectId);
    writeOffline((cache) => {
        if (!cache.projects.some(p => String(p.id) === projectId && p.membership))
            return;
        cache.billboards[projectId] = {
            data,
            syncedAt: work.displayedAt,
            cachedAt: new Date().toISOString(),
        };
    });
}
async function hubConnectionReady(id) {
    try {
        const response = await fetch(`/api/hub/connections/${encodeURIComponent(id)}/status`, {
            cache: "no-store", signal: AbortSignal.timeout(2500),
        });
        if (!response.ok)
            return false;
        const result = await response.json();
        return result.connectionId === id && result.status === "ready" && result.identityVerified === true;
    }
    catch {
        return false;
    }
}
async function loadBackendInfo() {
    try {
        ctx.networkError = null;
        ctx.backendInfo = await api.backend();
        ctx.authError =
            ctx.backendInfo.auth?.status === "error" && ctx.backendInfo.auth.error
                ? { ...ctx.backendInfo.auth.error }
                : null;
        if (ctx.authError || !positionKey(ctx.backendInfo)) {
            try {
                localStorage.removeItem(OFFLINE_KEY);
            }
            catch { }
        }
        else {
            writeOffline(() => { }, true);
        }
    }
    catch (error) {
        ctx.networkError = normalizeError(error);
    }
}
function invalidateMissingProjects(projects) {
    const current = currentProject();
    for (const project of ctx.projects) {
        if (!project.membership || projects.some(p => p.membership && String(p.id) === String(project.id) &&
            p.path === project.path))
            continue;
        if (project === current) {
            revokeProject({ code: "PROJECT_NOT_MEMBER", message: "项目访问权限已变化，请重新核对。", retryable: false }, false);
        }
        else {
            project.membership = false;
            clearCommentEdits(String(project.id));
            createForm.forgetProject(project.id);
            if (ctx.backendInfo)
                void clearWriteIntents(ctx.backendInfo.accessContext, project.id).catch(() => { });
        }
    }
}
async function loadProjects() {
    const epoch = ctx.projectEpoch;
    try {
        const list = await api.projects();
        if (ctx.projectEpoch !== epoch)
            return;
        if (ctx.networkError)
            hideBootBar();
        ctx.networkError = null;
        invalidateMissingProjects(list.projects);
        ctx.projects = list.projects;
        writeOffline((cache) => {
            for (const id of Object.keys(cache.billboards)) {
                const prior = cache.projects.find(p => String(p.id) === id);
                if (!list.projects.some(p => String(p.id) === id && p.membership && p.path === prior?.path)) {
                    delete cache.billboards[id];
                }
            }
            cache.projects = list.projects;
        });
    }
    catch (error) {
        if (error instanceof DOMException && error.name === "AbortError")
            return;
        if (ctx.projectEpoch !== epoch)
            return;
        const e = normalizeError(error);
        if (e.code === "NETWORK") {
            ctx.networkError = e;
            renderBootBar("fail", 0);
            if (navigator.onLine)
                void retryBackend();
        }
        else {
            ctx.authError = e;
            if (isAuthFailure(e))
                revokeProject(e);
        }
    }
}
function hideBootBar() {
    const bar = byId("bootBar");
    bar.classList.add("hidden");
    bar.dataset.kind = "";
}
function renderBootBar(kind, elapsedMs, starting = false) {
    const bar = byId("bootBar");
    bar.classList.remove("hidden", "error");
    bar.dataset.kind = kind;
    if (kind === "connecting") {
        bar.textContent = `正在连接本机后端…（${(elapsedMs / 1000).toFixed(1)}s）`;
    }
    else if (kind === "timeout") {
        const label = starting ? "本机服务启动中，正在核对身份" : "仍在等待本机服务响应";
        bar.textContent = `${label}…（已等待 ${(elapsedMs / 1000).toFixed(1)}s）`;
    }
    else {
        bar.classList.add("error");
        const error = ctx.networkError;
        bar.textContent = error && error.code !== "NETWORK" ? errorText(error)
            : !navigator.onLine ? "浏览器已离线。恢复网络后将重新连接。"
                : "本机服务未响应。请检查 logs 目录，或运行 WayfinderGraph.cmd --diagnose 生成诊断包。";
        bar.append(createButton("重新连接", () => location.reload(), "small"));
    }
}
let shellState = "pending";
function setShell(next) {
    shellState = next;
    for (const id of ["worknav", "workhead", "projectFilters", "footer"]) {
        const control = byId(id);
        control.style.visibility = next === "pending" ? "hidden" : "";
        control.inert = next !== "ready";
    }
}
function renderOfflineSnapshot() {
    const cache = readOffline();
    try {
        if (!cache || !positionKey(cache.backendInfo) ||
            sessionStorage.getItem(STORAGE_KEY) !== positionKey(cache.backendInfo))
            return false;
    }
    catch {
        return false;
    }
    const projectId = new URLSearchParams(location.search).get("project") ??
        (state.projectId != null ? String(state.projectId) : null);
    const record = cache.projects.find(p => p.membership && (String(p.id) === projectId || p.path === projectId));
    const cached = record ? cache.billboards[String(record.id)] : undefined;
    if (!record || !cached ||
        !cache.backendInfo.identityId ||
        cache.backendInfo.auth.status !== "ready")
        return false;
    state.projectId = record.id;
    ctx.backendInfo = cache.backendInfo;
    ctx.projects = cache.projects;
    ctx.offlineSnapshot = true;
    ctx.syncedAt = cached.syncedAt;
    document.body.dataset.offlineSnapshot = "1";
    mountDynamicFilterControls(cached.data);
    render();
    listView.render(billboardHost, cached.data);
    // Only the unfiltered open list is cached. No network-backed action can target a stale identity.
    setShell("snapshot");
    byId("syncButton").disabled = true;
    byId("mainContent").inert = true;
    byId("newIssueButton").disabled = true;
    byId("updateBar").textContent =
        `离线数据 · 缓存于本地时间 ${new Date(cached.cachedAt).toLocaleString()} · 仅显示上次未关闭事项，连接恢复后可继续操作`;
    return true;
}
let recoverySequence = 0;
async function retryBackend(immediate = false) {
    const sequence = ++recoverySequence;
    for (let attempt = 0; attempt < 40; attempt += 1) {
        if (!immediate || attempt)
            await new Promise((r) => setTimeout(r, 2000));
        if (sequence !== recoverySequence)
            return;
        try {
            const info = await api.backend();
            if (sequence !== recoverySequence || !ctx.networkError)
                return;
            if (ctx.backendInfo && positionKey(info) !== positionKey(ctx.backendInfo)) {
                revokeProject({ code: "IDENTITY_CHANGED", message: "授权已变化，请重新加载页面。", retryable: false });
            }
            if (!info.auth.error) {
                const list = await api.projects();
                if (sequence !== recoverySequence || !ctx.networkError)
                    return;
                invalidateMissingProjects(list.projects);
            }
            if (!hasCommentEdits() && !createForm.hasInput())
                location.reload();
            else {
                const bar = byId("bootBar");
                bar.classList.remove("hidden", "error");
                bar.textContent = "连接已恢复。请保留未保存的输入，再重新加载页面。";
                bar.append(createButton("重新加载", () => location.reload(), "small"));
            }
            return;
        }
        catch (error) {
            if (error instanceof DOMException && error.name === "AbortError")
                return;
            if (sequence !== recoverySequence || !ctx.networkError)
                return;
            ctx.networkError = normalizeError(error);
            if (isAuthFailure(ctx.networkError))
                revokeProject(ctx.networkError);
            renderBootBar("fail", 0);
            if (ctx.networkError.code !== "NETWORK" || !navigator.onLine)
                return;
        }
    }
}
function watchHub() {
    const banner = document.createElement("section");
    banner.className = "update error hidden";
    banner.setAttribute("role", "alert");
    banner.textContent = "hub 未运行或连接中断。双击 WayfinderGraph.cmd 重启。当前阅读位置会保留。";
    byId("bootBar").before(banner);
    async function check() {
        try {
            const response = await fetch("/api/hub/health", { cache: "no-store", signal: AbortSignal.timeout(2500) });
            banner.classList.toggle("hidden", response.ok);
        }
        catch {
            banner.classList.toggle("hidden", !navigator.onLine);
        }
        setTimeout(check, 5000);
    }
    setTimeout(check, 2500);
}
async function boot() {
    setShell("pending");
    work.renderNavigation();
    ctx.dom.mainContent = byId("mainContent");
    byId("resultSummary").setAttribute("role", "status");
    wireEvents();
    wireJoinDialog();
    const bootStarted = Date.now();
    let answered = false;
    let snapshotShown = false;
    const earlyTimer = setTimeout(() => {
        if (!answered && !snapshotShown)
            snapshotShown = renderOfflineSnapshot();
    }, 300);
    let starting = false;
    const healthTimer = setTimeout(async () => {
        try {
            const health = await fetch(basePath + "api/health", { cache: "no-store", signal: AbortSignal.timeout(2000) });
            starting = health.ok && (await health.json()).identityVerified === false;
        }
        catch { }
    }, BOOT_BUDGET_MS);
    const ticker = setInterval(() => {
        if (answered)
            return;
        const elapsed = Date.now() - bootStarted;
        renderBootBar(elapsed >= BOOT_BUDGET_MS ? "timeout" : "connecting", elapsed, starting);
    }, 250);
    const stopWaiting = () => {
        answered = true;
        clearTimeout(earlyTimer);
        clearTimeout(healthTimer);
        clearInterval(ticker);
    };
    let checkedHub = false;
    for (;;) {
        await loadBackendInfo();
        if (!checkedHub && connectionId && ctx.networkError?.status === 502 &&
            ctx.networkError.code === "BACKEND_UNREACHABLE" && ctx.networkError.retryable === true) {
            checkedHub = true;
            if (await hubConnectionReady(connectionId))
                await loadBackendInfo();
        }
        if (!ctx.networkError)
            break;
        const elapsed = Date.now() - bootStarted;
        const network = ctx.networkError.code === "NETWORK";
        if (!network || !navigator.onLine || elapsed >= BOOT_GIVE_UP_MS) {
            if (network && !snapshotShown)
                snapshotShown = renderOfflineSnapshot();
            if (!network && snapshotShown) {
                setShell("pending");
                if (isAccessDenied(ctx.networkError))
                    revokeProject(ctx.networkError);
                byId("mainContent").replaceChildren();
                byId("updateBar").replaceChildren();
                delete document.body.dataset.offlineSnapshot;
                snapshotShown = false;
            }
            stopWaiting();
            renderBootBar("fail", elapsed);
            if (!snapshotShown && !network)
                renderErrorState(ctx.networkError);
            if (network && navigator.onLine)
                void retryBackend();
            return;
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    stopWaiting();
    if (snapshotShown) {
        setShell("pending");
        ctx.offlineSnapshot = false;
        delete document.body.dataset.offlineSnapshot;
        clearListActions();
        byId("syncButton").disabled = false;
        byId("mainContent").inert = false;
        byId("mainContent").replaceChildren();
        byId("newIssueButton").disabled = false;
    }
    hideBootBar();
    try {
        if ("serviceWorker" in navigator) {
            void navigator.serviceWorker.register("./sw.js").catch(() => { });
        }
    }
    catch { }
    restoreState();
    state.accessKey = positionKey(ctx.backendInfo);
    await loadProjects();
    if (ctx.networkError)
        return;
    if (state.projectId != null) {
        const project = currentProject();
        if (project)
            state.projectId = project.id;
        else
            resetForProject(null);
    }
    applyRoute();
    try {
        history.replaceState(snapshotState(), "");
    }
    catch { }
    render();
    setShell("ready");
    if (connectionId)
        watchHub();
    wireQuickActions();
    if (ctx.authError) {
        renderErrorState(ctx.authError);
        return;
    }
    if (state.projectId != null || state.allProjects) {
        const epoch = ctx.projectEpoch;
        if (!state.allProjects)
            await ensureProjectSynced();
        if (epoch !== ctx.projectEpoch)
            return;
        await refreshData("restore");
    }
    else {
        renderNoProject();
        if (joinTarget)
            openJoinDialog(joinTarget);
    }
    save();
    renderUpdates();
    armSync();
}
void boot().finally(() => {
    document.body.dataset.appReady = "1";
});
