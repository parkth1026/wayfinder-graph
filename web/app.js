// Wayfinder Graph 正式前端主控制器（ADR-0001 / ADR-0002 / U2 + U5）：
// 1) 项目一级视图仅保留 Billboard 与项目关系星图 Graph，共用默认 status="open" + tagMatch="any"（OR）筛选栏；
// 2) Billboard 具备纯函数派生自动展开（深度筛选展开命中祖先路径，清除筛选复位 status="open" 并恢复手动折叠态）；
// 3) 点击 Issue 默认打开右侧预览（不篡改列表网址），点「完整页面」进入可复制刷新的 GitHub 风格独立完整页；
// 4) 保持多窗口独立 sessionStorage、Hub 连接切换、SWR 项目发现、SSE 增量提醒、离线壳与脱敏诊断包全部工程契约。
import { accessKey, createApi, connectionId, hubConnections, hubStart } from "./api.js";
import { PAGE, defaultFilters, defaultState, normalizeView, restoreWorkspace, buildSharedFilterParams, hasAnyNonDefaultFilter, updateFilter, } from "./workspace.js";
import { clearWriteIntents } from "./write-intent.js";
import { wireCreate } from "./create.js";
import { wireQuickActions } from "./shell.js";
import { connectEvents, disconnectEvents } from "./events.js";
import { mountBillboardRows } from "./billboard.js";
import { renderProjectStarMap } from "./graph.js";
import { openReader, popOrCloseReader, renderReader, refreshReaderStatus, returnToWorkspaceFromReader, syncReaderDialogPresentation, upgradePreviewToFullPage, } from "./reader.js";
import { byId, classifyTagVisual, createButton, createTagBadge, errorText, labelPlatform, maybeById, normalizeError, shortTime, } from "./dom.js";
const STORAGE_KEY = connectionId
    ? `graph-window-state-v2:${connectionId}`
    : "graph-window-state-v2";
const DISCOVERY_DEBOUNCE_MS = 250;
const LIVE_LEGACY_PROJECT_PATH = "neon/TWE/aes-agent";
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
    pointerMovedSinceStarLock: true,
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
    openReader: (iid, options) => void openReader(ctx, iid, options),
    refreshWorkspace: () => refreshData(),
    restoreOriginFocus,
    reportError,
};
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
        const position = JSON.stringify(state, (name, value) => name === "bodySnapshot" ? null : value);
        sessionStorage.setItem(STORAGE_KEY, key);
        sessionStorage.setItem(key, position);
        localStorage.setItem(key, position);
    }
    catch { }
}
function snapshotState() {
    return JSON.parse(JSON.stringify(state));
}
function restoreState() {
    try {
        const key = positionKey(ctx.backendInfo);
        if (!key)
            return;
        const raw = sessionStorage.getItem(key) ??
            (!location.search ? localStorage.getItem(key) : null);
        if (!raw)
            return;
        state = restoreWorkspace(JSON.parse(raw));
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
function focusWithoutMovingCamera(target) {
    const sky = target.closest("#starSky");
    if (sky) {
        const viewport = sky.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        if (Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left) < 16 ||
            Math.min(box.bottom, viewport.bottom) - Math.max(box.top, viewport.top) < 16) {
            return sky.focus({ preventScroll: true });
        }
        sky.dataset.restoringFocus = "true";
    }
    try {
        target.focus({ preventScroll: true });
    }
    finally {
        if (sky)
            delete sky.dataset.restoringFocus;
    }
}
function restoreOriginFocus(selector, fallbackIid) {
    const mainEl = maybeById("mainContent");
    if (mainEl && state.projectId != null) {
        const savedScroll = state.scroll[`${state.projectId}:${state.view}`];
        if (typeof savedScroll === "number") {
            mainEl.scrollTop = savedScroll;
        }
    }
    queueMicrotask(() => {
        if (selector) {
            const target = document.querySelector(selector);
            if (target) {
                focusWithoutMovingCamera(target);
                return;
            }
        }
        if (fallbackIid != null) {
            const fallback = state.view === "graph"
                ? document.querySelector(`.star-node[data-iid="${fallbackIid}"]`)
                : document.querySelector(`.record[data-iid="${fallbackIid}"] [data-row-open="${fallbackIid}"]`);
            if (fallback)
                focusWithoutMovingCamera(fallback);
            else
                mainEl?.focus({ preventScroll: true });
        }
    });
}
// ── 历史与显式深链优先（显式 ?view=graph / ?issue=N / ?show=N 优先于旧缓存阅读态）──
function historyPush(leavingSnapshot) {
    try {
        const url = new URL(location.href);
        url.search = "";
        if (state.projectId != null) {
            url.searchParams.set("project", String(currentProject()?.id ?? state.projectId));
            if (state.view === "graph") {
                url.searchParams.set("view", "graph");
            }
            if (state.reader?.mode === "full") {
                url.searchParams.set("issue", String(state.reader.id));
            }
        }
        state.routeQuery = url.search;
        const trigger = document.activeElement?.getAttribute("data-history-trigger");
        history.replaceState({ ...(leavingSnapshot ?? snapshotState()), trigger }, "");
        history.pushState(snapshotState(), "", url);
    }
    catch { }
    save();
}
function applyRoute() {
    const route = new URLSearchParams(location.search);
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
    else if (state.projectId == null && ctx.projects.length === 1) {
        // 单项目后端默认直接打开唯一项目，减少无谓空白点击
        resetForProject(ctx.projects[0].id);
    }
    const explicitView = route.get("view");
    const sort = route.get("sort");
    const navigation = performance.getEntriesByType("navigation")[0];
    if (sort)
        updateFilter(state.filters, "sort", sort);
    if (explicitView) {
        state.view = normalizeView(explicitView);
        const restorePreview = navigation?.type === "reload" && state.reader?.mode === "preview";
        if (!restorePreview && !route.has("issue") && !route.has("show")) {
            state.reader = null;
        }
    }
    const fullIssueIid = Number(route.get("issue"));
    const previewShowIid = Number(route.get("show"));
    if (Number.isInteger(fullIssueIid) && fullIssueIid > 0) {
        state.selected = fullIssueIid;
        if (navigation?.type === "reload" && state.reader?.mode === "full" && state.reader.id === fullIssueIid)
            return;
        state.pendingReaderOpen = fullIssueIid;
        state.pendingReaderMode = "full";
    }
    else if (Number.isInteger(previewShowIid) && previewShowIid > 0) {
        state.selected = previewShowIid;
        state.pendingReaderOpen = previewShowIid;
        state.pendingReaderMode = "preview";
    }
}
function handleLegacyLive(route) {
    const iid = Number(route.get("map") ?? route.get("issue"));
    const target = ctx.projects.find((p) => p.path === LIVE_LEGACY_PROJECT_PATH);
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
    p.textContent = `该链接来自原型的 live 模式，指向 ${ctx.backendInfo?.source?.baseUrl ?? ""}/${LIVE_LEGACY_PROJECT_PATH}；当前后端尚未加入该项目。`;
    body.append(p);
    const add = document.createElement("button");
    add.type = "button";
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
    state.filters = defaultFilters();
    onFilterMutated();
}
let enterResults = false;
function focusResult() {
    if (!enterResults || document.activeElement !== byId("query"))
        return;
    const first = byId("mainContent").querySelector('.record[data-hit="true"] [data-row-open], .star-node, .star-card');
    if (first)
        first.focus();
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
    clearListActions();
    byId("resultSummary").textContent = "正在查询…";
    byId("mainContent").replaceChildren();
}
function onFilterMutated(debounce = false) {
    invalidateQuery();
    if (state.projectId != null)
        showPendingQuery();
    state.filterExpandOverrides = {};
    state.starFocusIid = null;
    state.starMode = undefined;
    if (state.projectId != null) {
        state.scroll[`${state.projectId}:${state.view}`] = 0;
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
async function refreshData(reason = "refresh") {
    if (!state.projectId) {
        renderNoProject();
        return;
    }
    const projectId = state.projectId;
    invalidateQuery();
    const myEpoch = ctx.epoch;
    queryController = new AbortController();
    const { signal } = queryController;
    try {
        const sharedParams = buildSharedFilterParams(state);
        const queryKey = filterKey();
        const reusable = reason === "navigate" && ctx.data?.queryKey === queryKey && !ctx.pendingChanges
            ? ctx.data : null;
        const focus = state.starFocusIid ?? undefined;
        const graph = state.view === "graph";
        let starMap = reusable?.starMap;
        let billboard = reusable?.billboard;
        if (graph && (!starMap || starMap.data.focusIid !== (focus ?? null))) {
            const compact = state.starMode !== "issues" && state.starMode !== "path";
            starMap = await api.starMap(projectId, { ...sharedParams, focus, compact }, signal);
        }
        else if (!graph && !billboard) {
            const flat = state.flat ?? (sharedParams.action === "impact" || sharedParams.action === "recent");
            billboard = await api.billboard(projectId, { ...sharedParams, rows: flat ? "flat" : "first" }, signal);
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
            renderProjectStarMap(ctx, starMap.data);
        }
        else if (billboard) {
            renderBillboard(billboard.data);
            if (billboard !== reusable?.billboard)
                cacheOfflineBillboard(billboard.data);
        }
        focusResult();
        if (state.pendingReaderOpen) {
            const targetIid = state.pendingReaderOpen;
            const targetMode = state.pendingReaderMode ?? "preview";
            state.pendingReaderOpen = null;
            state.pendingReaderMode = null;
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
    for (const tag of data.presetWayfinderTags) {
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
        btn.textContent = spec.displayText;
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
// ── Billboard 层级渲染（纯函数派生自动展开 + 祖先上下文保留 + 手动折叠记忆）──
function isParentExpandedInBillboard(node, hasDeepFilter) {
    if (hasDeepFilter) {
        const override = state.filterExpandOverrides[String(node.iid)];
        if (typeof override === "boolean")
            return override;
        return node.autoExpanded || Boolean(state.expanded?.includes(node.iid));
    }
    return Boolean(state.expanded?.includes(node.iid));
}
const actionLabels = {
    ready: "可推进", impact: "关键阻塞", human: "待决策", recent: "近期变化",
    blocked: "受阻", uncertain: "待核实", cycle: "依赖环",
};
function showDecision(action) {
    state.query = "";
    state.flat = undefined;
    state.filters = defaultFilters();
    state.filters.action = action;
    if (action === "impact")
        state.filters.sort = "impact";
    if (action === "recent")
        state.filters.state = "all";
    onFilterMutated();
}
function boardText(text, cls = "") {
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text;
    return span;
}
function flatList(data) {
    return state.flat ?? (data.filters.action === "impact" || data.filters.action === "recent");
}
function appendHighlight(el, value, needle) {
    const offset = needle ? value.toLowerCase().indexOf(needle.toLowerCase()) : -1;
    if (offset < 0) {
        el.textContent = value;
        return;
    }
    const mark = document.createElement("mark");
    mark.textContent = value.slice(offset, offset + needle.length);
    el.append(value.slice(0, offset), mark, value.slice(offset + needle.length));
}
function goalActivity(node) {
    const source = node.decision?.activity;
    const cutoff = Date.parse(ctx.data?.billboard?.resourceState.lastCheckedAt ?? ctx.syncedAt ?? "");
    const since = Date.parse(source?.updatedAt ?? "");
    const days = Math.floor((cutoff - since) / 86_400_000);
    if (!source || !Number.isFinite(days) || days < 0)
        return null;
    const local = (ms) => new Date(ms).toLocaleString("zh-CN", {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }) + " 本地";
    return {
        since, cutoff: local(cutoff), source: source.iid,
        label: days ? `${days} 天未更新` : "24 小时内有更新",
        evidence: `目标及已收录后代最近更新于 ${local(since)}（#${source.iid}），截至 ${local(cutoff)}`,
    };
}
function renderOverview(data) {
    clearListActions();
    const o = data.overview;
    if (!o)
        return;
    const { filters, hasDeepFilter } = data;
    const section = document.createElement("section");
    section.id = "boardSummary";
    section.setAttribute("aria-label", "项目概览");
    if (o.topBlocker && !hasDeepFilter && filters.status === "open" && filters.action === "all") {
        const top = o.topBlocker;
        const lead = createButton("", () => navigate("graph", top.iid), "board-focus");
        lead.dataset.historyTrigger = "overview";
        const context = boardText("优先核对", "focus-kicker");
        if (top.goal) {
            const progress = (data.rowIndex?.goals ?? data.nodes).find(n => n.iid === top.goal)?.decision?.progress;
            context.append(boardText(`◆ 目标 #${top.goal}`, "focus-goal"));
            if (progress)
                context.append(boardText(`已收录后代中已关闭 ${progress.closed} / ${progress.total}`, "focus-progress"));
        }
        if (top.uncertain)
            context.append(boardText("关系待核实", "board-note"));
        const title = boardText("", "board-focus-title");
        title.append(boardText(`#${top.iid}`), " ", top.title);
        const refs = (ids, count) => ids.map(id => "#" + id).join("、") + (ids.length < count ? ` 等 ${count} 项` : "");
        const reason = boardText("", "focus-reason");
        if (top.direct && top.indirect) {
            reason.append(boardText("直接阻塞 " + refs(top.direct, top.directCount)));
            if (top.indirect.length)
                reason.append(boardText("间接影响 " + refs(top.indirect, top.count - top.directCount)));
        }
        reason.append(boardText(`去重后共影响 ${top.count} 项未关闭事项`));
        lead.append(context, title, reason, boardText("查看路径 →", "focus-go"));
        section.append(lead);
    }
    const drawer = document.createElement("details");
    drawer.className = "project-overview";
    const headline = document.createElement("summary");
    const count = boardText(`未关闭 ${o.open} / ${data.totalCount}`);
    headline.append(boardText(`开放目标 ${o.targets}`), count, boardText(`受阻 ${o.actions.blocked}`, o.actions.blocked ? "board-risk" : ""), boardText(`阻塞其他事项 ${o.actions.impact}`), boardText(`待决策 ${o.actions.human}`));
    if (o.actions.uncertain)
        headline.append(boardText(`待核实 ${o.actions.uncertain}`, "board-note"));
    if (o.actions.cycle)
        headline.append(boardText(`依赖环 ${o.actions.cycle}`, "board-risk"));
    headline.append(boardText("项目概览", "overview-toggle"));
    const line = document.createElement("div");
    line.className = "board-overview-line";
    const summary = createButton("恢复项目默认视图", () => showDecision("all"), "board-heading");
    line.append(summary);
    drawer.append(headline, boardText("以下分组可重叠。选择分组会重置当前筛选。", "board-help"));
    const windowEnd = o.recentAnchor?.slice(0, 10);
    const help = {
        ready: "未关闭、非目标、没有开放子项及已知阻塞。排除关系不完整、冲突和待人工处理的事项。仅供筛选候选工作。",
        impact: "影响数合并直接和间接影响的未关闭事项。重复路径只计一次，已关闭节点会截断路径。",
        human: "未关闭且带有 ready-for-human 或 wayfinder:grilling 标签的事项。",
        recent: windowEnd ? `截至项目最近一次更新（${windowEnd} UTC）的 7 天内，包含已关闭事项。` : "没有可用的更新时间。",
        blocked: "至少有一项未关闭前置。待核实的关系可能同时存在。",
        cycle: "处在闭合阻塞路径上的未关闭事项。请先核对关系方向。",
        uncertain: "关系冲突、前置未收录或关系尚未完整更新。请查证后再开始。",
    };
    const actionButton = (action) => {
        const active = filters.action === action;
        const btn = createButton(actionLabels[action], () => showDecision(active ? "all" : action), "board-action");
        btn.dataset.actionFilter = action;
        btn.append(boardText(String(o.actions[action]), "board-count"));
        btn.setAttribute("aria-pressed", String(active));
        btn.title = `切换项目视图并重置筛选。 ${help[action]}`;
        return btn;
    };
    line.append(actionButton("blocked"));
    if (o.actions.uncertain)
        line.append(actionButton("uncertain"));
    if (o.actions.cycle)
        line.append(actionButton("cycle"));
    drawer.append(line);
    const actions = document.createElement("div");
    actions.className = "board-actions";
    for (const action of ["ready", "impact", "human", "recent"])
        actions.append(actionButton(action));
    drawer.append(actions);
    section.append(drawer);
    if (filters.action !== "all")
        section.append(boardText(help[filters.action], "board-help"));
    if (o.targets && !hasDeepFilter && filters.status === "open") {
        const goals = (data.rowIndex?.goals ?? data.nodes.filter(n => n.wayfinderKind === "map" && n.status === "open"))
            .map(n => ({ node: n, activity: goalActivity(n) }))
            .sort((a, b) => (a.activity?.since ?? Infinity) - (b.activity?.since ?? Infinity) || a.node.iid - b.node.iid);
        const oldest = goals[0];
        if (oldest?.activity) {
            const panel = document.createElement("details");
            panel.className = "goal-activity";
            const heading = document.createElement("summary");
            heading.append(boardText("目标动态"), boardText(`#${oldest.node.iid} ${oldest.node.title}`, "board-focus-title"), boardText(oldest.activity.label), boardText(`截至 ${oldest.activity.cutoff}`, "goal-cutoff"));
            heading.title = `按最久未更新排序。 ${oldest.activity.evidence}`;
            panel.append(heading, boardText("按目标及已收录后代（含已关闭）的最后更新时间排序。每满 24 小时计一天，更新不代表进度。", "board-help"));
            const list = document.createElement("div");
            for (const { node, activity } of goals) {
                const item = createButton("", () => ctx.openReader(node.iid), "goal-item");
                item.append(boardText(`#${node.iid} ${node.title}`, "board-focus-title"), boardText(activity?.label ?? "更新时间待核实"));
                if (activity) {
                    item.title = activity.evidence;
                    item.append(boardText(`最近 #${activity.source} · ${new Date(activity.since).toLocaleDateString("zh-CN")}`, "goal-cutoff"));
                }
                list.append(item);
            }
            panel.append(list);
            drawer.append(panel);
        }
        else {
            drawer.append(boardText("目标动态 · 更新或同步时间待核实", "board-help"));
        }
    }
    byId("boardIntro").replaceChildren(section);
    const control = document.createElement("div");
    control.className = "board-control";
    const roots = data.rootIids.length;
    const flat = flatList(data);
    const caption = boardText(flat ? `${data.matchingIids.length} 项` :
        hasDeepFilter ? `${data.matchingIids.length} 个命中 · ${data.visibleIids.length - data.matchingIids.length} 个祖先` :
            `${roots} 个根事项`, "board-caption");
    if (filters.q && !/^#?\d+$|^https?:\/\//i.test(filters.q)) {
        const narrow = filters.scope === "title";
        const scope = createButton(narrow ? "搜索全文" : "只看标题", () => {
            state.filters.scope = narrow ? "all" : "title";
            onFilterMutated();
        }, "board-link");
        control.append(scope);
    }
    if (!flat) {
        const parents = data.rowIndex?.branches ?? data.nodes.filter(n => n.childIids.length > 0);
        const collapsed = parents.some(n => !isParentExpandedInBillboard(n, hasDeepFilter));
        if (parents.length) {
            const expand = createButton(hasDeepFilter ? "展开命中路径" : collapsed ? "全部展开" : "全部折叠", () => {
                if (hasDeepFilter)
                    state.filterExpandOverrides = {};
                else
                    state.expanded = parents.some(n => !isParentExpandedInBillboard(n, false)) ? parents.map(n => n.iid) : [];
                save();
                renderBillboard(data);
                byId("expandBoard").focus({ preventScroll: true });
            }, "board-link");
            expand.id = "expandBoard";
            expand.hidden = hasDeepFilter && !collapsed;
            control.append(expand);
        }
    }
    const toggle = createButton(flat ? "切换层级" : "平铺", () => {
        state.flat = !flat;
        state.listLimit = PAGE;
        if (state.projectId)
            state.scroll[`${state.projectId}:billboard`] = 0;
        save();
        renderSummary();
        renderBillboard(data);
        byId("toggleFlat").focus({ preventScroll: true });
    }, "board-link");
    toggle.id = "toggleFlat";
    toggle.setAttribute("aria-pressed", String(flat));
    toggle.title = flat ? "恢复树状层级和手动展开位置" : "平铺命中事项并对全部结果排序";
    control.append(toggle);
    const sort = document.createElement("select");
    sort.className = "board-sort";
    sort.setAttribute("aria-label", flat ? "排序" : "同级排序");
    for (const opt of byId("fSort").options)
        sort.add(new Option(opt.text, opt.value));
    sort.value = filters.sort;
    sort.onchange = () => {
        updateFilter(state.filters, "sort", sort.value);
        onFilterMutated();
    };
    control.append(sort);
    byId("boardTools").replaceChildren(control);
    if (!hasAnyNonDefaultFilter(state)) {
        count.replaceWith(byId("resultSummary"), caption);
    }
    else if (!flat && !hasDeepFilter) {
        control.prepend(caption);
    }
}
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
function renderBillboard(data) {
    const root = byId("mainContent");
    root.replaceChildren();
    renderOverview(data);
    if (data.nodes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        const link = /^https?:\/\//i.test(data.filters.q);
        const heading = document.createElement("h2");
        heading.textContent = "没有匹配的事项";
        const hint = document.createElement("p");
        hint.textContent = link
            ? `链接仅匹配当前项目 ${currentProject()?.path}。请核对仓库、编号和状态。`
            : data.filters.status === "all"
                ? "请检查编号或关键词，也可以清除其他筛选条件。"
                : "其他状态中可能有匹配项。查看全部状态会保留关键词和其他条件。";
        empty.append(heading, hint);
        if (link)
            empty.append(createButton("选择项目", openRepositoryDialog, "small"));
        if (data.filters.status !== "all")
            empty.append(createButton("查看全部状态", () => {
                state.filters.state = "all";
                onFilterMutated();
            }, "small"));
        if (hasAnyNonDefaultFilter(state))
            empty.append(createButton("清除条件", clearAllSharedFilters, "small"));
        root.append(empty);
        return;
    }
    mountBillboardRows(root, {
        state, data, flat: flatList(data),
        load: loadBoardRange,
        expanded: node => isParentExpandedInBillboard(node, data.hasDeepFilter),
        render: (refresh, ...row) => buildBillboardRow(...row, data, refresh),
        save: () => { rememberPosition(); persistHistorySnapshot(); },
    });
    if (state.projectId != null) {
        const savedTop = state.scroll[`${state.projectId}:${state.view}`];
        if (typeof savedTop === "number") {
            root.scrollTop = savedTop;
        }
    }
}
function buildBillboardRow(node, visualDepth, hasChildren, expanded, data, refresh) {
    const row = document.createElement("article");
    row.className =
        "record" +
            (state.selected === node.iid ? " selected" : "") +
            (node.isAncestorContext && !node.isHit ? " is-ancestor-context" : "");
    row.dataset.iid = String(node.iid);
    row.dataset.hit = String(node.isHit);
    row.dataset.ancestorContext = String(node.isAncestorContext && !node.isHit);
    row.dataset.depth = String(visualDepth);
    const indent = document.createElement("div");
    indent.className = "record-indent";
    if (visualDepth > 0) {
        indent.style.paddingLeft = `${Math.min(72, visualDepth * 18)}px`;
    }
    if (hasChildren) {
        const expBtn = document.createElement("button");
        expBtn.type = "button";
        expBtn.dataset.slot = "button";
        expBtn.className = "record-expand-btn";
        expBtn.dataset.toggleExpand = String(node.iid);
        expBtn.setAttribute("aria-expanded", String(expanded));
        expBtn.setAttribute("aria-label", `${expanded ? "折叠" : "展开"} #${node.iid} 子项`);
        expBtn.textContent = expanded ? "▾" : "▸";
        expBtn.onclick = (ev) => {
            ev.stopPropagation();
            if (data.hasDeepFilter) {
                state.filterExpandOverrides[String(node.iid)] = !expanded;
            }
            else {
                const manual = new Set(state.expanded ?? []);
                if (expanded)
                    manual.delete(node.iid);
                else
                    manual.add(node.iid);
                state.expanded = [...manual];
            }
            refresh();
            const toggleAll = maybeById("expandBoard");
            if (toggleAll) {
                const collapsed = (data.rowIndex?.branches ?? data.nodes).some(n => n.childIids.length > 0 && !isParentExpandedInBillboard(n, data.hasDeepFilter));
                toggleAll.hidden = data.hasDeepFilter && !collapsed;
                if (!data.hasDeepFilter)
                    toggleAll.textContent = collapsed ? "全部展开" : "全部折叠";
            }
            rememberPosition();
            document.querySelector(`[data-toggle-expand="${node.iid}"]`)?.focus({ preventScroll: true });
        };
        indent.append(expBtn);
    }
    else {
        const spacer = document.createElement("span");
        spacer.className = "record-expand-spacer";
        indent.append(spacer);
    }
    const dot = document.createElement("span");
    dot.className = `record-status-dot${node.status === "closed" ? " is-closed" : ""}`;
    dot.title = node.status === "closed" ? "已关闭" : "未关闭";
    dot.setAttribute("aria-label", dot.title);
    dot.setAttribute("role", "img");
    dot.textContent = node.status === "closed" ? "✓" : "○";
    const main = document.createElement("div");
    main.className = "record-main";
    const head = document.createElement("div");
    head.className = "record-head";
    const iidSpan = document.createElement("span");
    iidSpan.className = "record-iid";
    iidSpan.textContent = `#${node.iid}`;
    const titleTextSpan = document.createElement("span");
    titleTextSpan.className = "record-title-copy";
    appendHighlight(titleTextSpan, node.title, node.match?.source === "标题" ? data.filters.q : "");
    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.dataset.slot = "button";
    titleBtn.className = "record-open-btn title";
    titleBtn.dataset.rowOpen = String(node.iid);
    titleBtn.append(iidSpan, document.createTextNode(" "), titleTextSpan);
    titleBtn.onclick = (ev) => {
        ev.stopPropagation();
        if (!titleBtn.isConnected || ctx.data?.billboard?.data !== data)
            return;
        void openReader(ctx, node.iid, {
            mode: "preview",
            returnFocusSelector: `.record[data-iid="${node.iid}"] [data-row-open="${node.iid}"]`,
        });
    };
    head.append(titleBtn);
    if (node.isAncestorContext && !node.isHit) {
        const ctxBadge = document.createElement("span");
        ctxBadge.className = "ancestor-pill";
        ctxBadge.textContent = "上下文父项";
        head.append(ctxBadge);
    }
    const meta = document.createElement("div");
    meta.className = "record-meta metadata";
    const statusBadge = document.createElement("span");
    statusBadge.className = `badge wf-status-pill is-${node.status}`;
    statusBadge.textContent = node.status === "closed" ? "已关闭" : "未关闭";
    if (node.status === "closed" || data.filters.status === "all" || !node.isHit)
        meta.append(statusBadge);
    if (node.openBlockerIids.length > 0) {
        const blkGroup = document.createElement("span");
        blkGroup.className = "nav-inline-blockers";
        const verb = document.createElement("span");
        verb.className = "nav-blocker-verb";
        verb.textContent = "blocked by";
        blkGroup.append(verb);
        for (const bIid of node.openBlockerIids) {
            const bBtn = document.createElement("button");
            bBtn.type = "button";
            bBtn.dataset.slot = "button";
            bBtn.className = "rel-iid-pill is-blockedBy";
            bBtn.dataset.rowBlocker = String(bIid);
            bBtn.textContent = `#${bIid}`;
            bBtn.onclick = (ev) => {
                ev.stopPropagation();
                void openReader(ctx, bIid, {
                    mode: "preview",
                    preferredNavGroup: "blocks",
                    returnFocusSelector: `.record[data-iid="${node.iid}"] [data-row-blocker="${bIid}"]`,
                });
            };
            blkGroup.append(bBtn);
        }
        meta.append(blkGroup);
    }
    for (const unk of node.unknownBlockers) {
        const unkBadge = document.createElement("span");
        unkBadge.className = "rel-iid-unknown";
        unkBadge.title = unk.evidence;
        unkBadge.textContent = `blocked by #${unk.displayNumber}（未收录 / 状态未知）· ${unk.projectLocator}`;
        meta.append(unkBadge);
    }
    if (node.conflicts.length > 0) {
        const cBadge = document.createElement("span");
        cBadge.className = "rel-iid-unknown";
        cBadge.dataset.rowConflict = String(node.iid);
        cBadge.textContent = `关系冲突 ×${node.conflicts.length}`;
        meta.append(cBadge);
    }
    const d = node.decision;
    if (d?.ready)
        meta.append(boardText("可推进", "board-ready"));
    if (d?.human)
        meta.append(boardText("待决策", "board-note"));
    if (d?.cycle)
        meta.append(boardText("依赖环", "board-risk"));
    if (d?.uncertain && !node.conflicts.length && !node.unknownBlockers.length) {
        meta.append(boardText("关系待核实", "board-note"));
    }
    if (data.hasNativeWorkflow && node.workflowStatus) {
        const wf = document.createElement("span");
        wf.className = "wf-workflow-pill";
        wf.textContent = node.workflowStatus;
        meta.append(wf);
    }
    for (const tag of node.tags) {
        meta.append(createTagBadge(tag));
    }
    if (node.owner || data.filters.owner === "none") {
        meta.append(boardText(node.owner && node.owner !== "未分配" ? `@${node.owner}` : "未分配", "board-owner"));
    }
    if (data.filters.map === "none")
        meta.append(boardText("无所属Map", "board-owner"));
    if (node.wayfinderKind === "map" && node.status === "open") {
        const activity = goalActivity(node);
        if (activity) {
            meta.append(boardText(activity.label, "board-owner"));
            const link = createButton(`最近 #${activity.source}`, () => ctx.openReader(activity.source), "board-link goal-source");
            link.title = activity.evidence;
            link.setAttribute("aria-label", `${link.textContent}。 ${activity.evidence}`);
            meta.append(link);
        }
        else
            meta.append(boardText("更新时间待核实", "board-note"));
    }
    if (flatList(data)) {
        if (d?.map)
            meta.append(createButton(`所属目标 #${d.map}`, () => ctx.openReader(d.map), "board-link"));
        if (node.updatedAt)
            meta.append(boardText(`${node.wayfinderKind === "map" ? "目标本身" : ""}更新于 ${node.updatedAt.slice(0, 10)}`, "board-owner"));
    }
    main.append(head);
    if (meta.childElementCount)
        main.append(meta);
    if (node.match && !["标题", "编号"].includes(node.match.source)) {
        const excerpt = boardText("", "board-excerpt");
        const detail = boardText("");
        appendHighlight(detail, node.match.excerpt, data.filters.q);
        excerpt.append(boardText(`${node.match.source}命中`), detail);
        main.append(excerpt);
    }
    const progress = d?.progress;
    if (progress) {
        const stats = document.createElement("div");
        stats.className = "board-progress";
        const bar = document.createElement("progress");
        bar.max = progress.total;
        bar.value = progress.closed;
        bar.setAttribute("aria-label", `#${node.iid} 后代中已关闭比例`);
        stats.append(bar, boardText(`${progress.closed} / ${progress.total} 已关闭`));
        if (progress.blocked)
            stats.append(boardText(`${progress.blocked} 受阻`, "board-risk"));
        if (progress.ready)
            stats.append(boardText(`${progress.ready} 可推进`, "board-ready"));
        const top = d?.topBlocker;
        if (top) {
            const jump = createButton(`主要阻塞 #${top.iid}`, () => navigate("graph", top.iid), "board-link");
            jump.dataset.historyTrigger = `blocker-${node.iid}`;
            jump.title = `${top.title} · 影响 ${top.count} 项`;
            stats.append(jump);
        }
        main.append(stats);
    }
    const locate = createButton(d?.impact ? `影响 ${d.impact} 项 →` : "星图", () => navigate("graph", node.iid), "board-locate");
    locate.dataset.locate = String(node.iid);
    locate.dataset.historyTrigger = `locate-${node.iid}`;
    locate.setAttribute("aria-label", `在星图中定位 #${node.iid}`);
    locate.title = `在星图中查看 #${node.iid} 的归属和依赖路径`;
    row.append(indent, dot, main, locate);
    // 点击整行空白区域同样打开右侧预览（不篡改列表网址）
    row.onclick = (ev) => {
        if (!row.isConnected || ctx.data?.billboard?.data !== data)
            return;
        const target = ev.target;
        if (target?.closest("button, a, input, select, summary"))
            return;
        void openReader(ctx, node.iid, {
            mode: "preview",
            returnFocusSelector: `.record[data-iid="${node.iid}"] [data-row-open="${node.iid}"]`,
        });
    };
    return row;
}
// ── 头部、摘要与芯片渲染 ──
function render() {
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
        identity.textContent = "本机后端未运行";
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
    if (queryInput.value !== state.query)
        queryInput.value = state.query;
    document.querySelectorAll("button[data-view]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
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
    const flat = flatList(bb);
    const ctxNote = state.view === "billboard" && contextExtra > 0 && !flat ? ` · 另有 ${contextExtra} 个祖先` : "";
    const stale = ctx.offline ? " · 离线快照" : "";
    summary.textContent = `命中 ${hitCount} / ${bb.totalCount} 条${ctxNote}${stale}`;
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
    if (state.filters.state !== "open") {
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
        if (ctx.networkError)
            void retryBackend();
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
    return e.status === 401 || e.status === 403 || e.status === 404 ||
        ["PROJECT_NOT_MEMBER", "PROJECT_UNAVAILABLE", "PERMISSION_DENIED", "ISSUE_ACCESS_DENIED",
            "AUTH_EXPIRED", "AUTH_REQUIRED", "IDENTITY_CHANGED"].includes(e.code);
}
function revokeProject(error, publish = true) {
    const project = currentProject();
    if (!project)
        return;
    const identityRevoked = error.status === 401 ||
        ["AUTH_EXPIRED", "AUTH_REQUIRED", "IDENTITY_CHANGED", "AUTH_GENERATION_CHANGED"].includes(error.code);
    if (ctx.backendInfo) {
        void clearWriteIntents(ctx.backendInfo.accessContext, identityRevoked ? undefined : project.id).catch(() => { });
    }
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
        else {
            writeOffline(cache => {
                const revoked = cache.projects.find(p => String(p.id) === String(project.id));
                if (revoked)
                    revoked.membership = false;
                delete cache.billboards[String(project.id)];
            });
        }
    }
    resetForProject(project.id, identityRevoked ? "identity" : "project");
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
    const time = ctx.syncedAt
        ? new Date(ctx.syncedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        : "";
    if (!navigator.onLine || ctx.offline || ctx.backendDropped || ctx.offlineSnapshot) {
        b.title = "上次同步（本地时间）" + (ctx.syncedAt ? new Date(ctx.syncedAt).toLocaleString() : "未知");
        b.textContent = `离线快照 · ${time || "--:--"}`;
    }
    else if (ctx.syncedAt) {
        b.textContent = `已同步 · ${time}`;
        b.title = ["本地时间 " + new Date(ctx.syncedAt).toLocaleString(), scheduleHint, "点击立即同步"].filter(Boolean).join(" · ");
    }
    else {
        b.textContent = "同步";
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
        bar.textContent = "浏览器已离线 · 上次同步（本地时间）" +
            (ctx.syncedAt ? new Date(ctx.syncedAt).toLocaleString() : "未知") +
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
function rememberPosition() {
    const content = maybeById("mainContent");
    if (content && state.projectId != null) {
        state.scroll[`${state.projectId}:${state.view}`] = content.scrollTop;
    }
    save();
}
function navigate(view, id) {
    rememberPosition();
    const leaving = snapshotState();
    state.view = view;
    if (id != null) {
        state.selected = id;
        state.activeStarIid = id;
        state.starFocusIid = id;
        state.starMode = "path";
    }
    if (state.reader?.mode === "full" || (view === "graph" && id != null)) {
        state.reader = null;
    }
    syncReaderDialogPresentation(ctx);
    historyPush(leaving);
    render();
    if (state.projectId)
        showPendingQuery();
    if (view === "graph" && state.projectId)
        ctx.dom.mainContent?.focus({ preventScroll: true });
    void refreshData("navigate");
}
let leaveCreateForm;
function resetForProject(projectId, revoked) {
    leaveCreateForm(revoked);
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
    resetForProject(projectId);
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
    draftFilters = JSON.parse(JSON.stringify(state.filters));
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
    const owners = bb?.overview?.owners ?? [];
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
        if (current())
            await switchProject(added.project.id);
    }
    catch (error) {
        if (current())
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
            card.append(boardText("直连后端未运行，请先从本机启动。"));
        }
        return card;
    }
    if (connection.connectionId !== connectionId) {
        const status = boardText("");
        status.setAttribute("role", "status");
        const action = createButton(connection.running ? "切换" : "启动并切换", async () => {
            action.disabled = true;
            status.textContent = "正在连接…";
            try {
                const result = await hubStart(connection.connectionId);
                if (card.isConnected && card.closest("dialog[open]"))
                    location.assign(result.entry);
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
    window.addEventListener("storage", event => {
        if (event.key !== OFFLINE_KEY || !ctx.backendInfo || !currentProject()?.membership)
            return;
        const cache = readOffline();
        if (cache && positionKey(cache.backendInfo) === positionKey(ctx.backendInfo) &&
            cache.projects.some(p => String(p.id) === String(state.projectId) && p.membership))
            return;
        revokeProject({
            code: "IDENTITY_CHANGED", message: "项目或授权已变化，请重新加载页面核对身份。", retryable: false,
        }, false);
    });
    window.addEventListener("offline", renderUpdates);
    window.addEventListener("online", () => {
        if (ctx.offlineSnapshot)
            return;
        renderUpdates();
        if (state.projectId != null && !ctx.backendDropped)
            void syncNow("manual");
    });
    document.querySelectorAll("[data-close]").forEach((b) => {
        b.onclick = () => byId(b.dataset.close ?? "").close();
    });
    document.querySelectorAll("button[data-view]").forEach((b) => {
        b.onclick = () => {
            const nextView = normalizeView(b.dataset.view);
            if (nextView !== state.view || state.reader?.mode === "full")
                navigate(nextView);
        };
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
    const popover = byId("tagPopoverDetails");
    document.addEventListener("pointerdown", event => {
        if (popover.open && !popover.contains(event.target))
            popover.open = false;
    });
    document.addEventListener("focusin", event => {
        if (popover.open && !popover.contains(event.target))
            popover.open = false;
    });
    const search = byId("query");
    search.addEventListener("keydown", event => {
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
        if (changed)
            onFilterMutated(true);
    });
    // 阅读器返回栈、完整页面升级与 Esc 单层退栈控制
    byId("readerBack").onclick = () => void popOrCloseReader(ctx);
    byId("readerClose").onclick = () => void popOrCloseReader(ctx);
    byId("readerReturnList").onclick = () => returnToWorkspaceFromReader(ctx);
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
            event.target.closest("input,select,textarea,[contenteditable]"))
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
    leaveCreateForm = wireCreate(ctx, openRepositoryDialog, currentProject);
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
        const restored = event.state;
        let trigger;
        resetForProject(null);
        if (restored && restored.accessKey === positionKey(ctx.backendInfo) && (restored.projectId == null || findProjectByRef(restored.projectId))) {
            const { trigger: source, ...snapshot } = restored;
            trigger = source;
            state = restoreWorkspace(snapshot);
        }
        else {
            applyRoute();
        }
        render();
        save();
        const epoch = ctx.projectEpoch;
        const previous = document.activeElement;
        void refreshData("restore").then(() => {
            if (epoch !== ctx.projectEpoch || state.reader || document.activeElement !== previous)
                return;
            const source = trigger && document.querySelector(`[data-history-trigger="${CSS.escape(trigger)}"]`);
            if (source)
                return source.focus({ preventScroll: true });
            if (state.view === "graph") {
                const sky = maybeById("starSky");
                const active = sky?.querySelector(".is-active, .star-card");
                if (active)
                    return focusWithoutMovingCamera(active);
                if (sky)
                    return sky.focus({ preventScroll: true });
            }
            restoreOriginFocus(null, state.selected);
            ctx.dom.mainContent?.focus({ preventScroll: true });
        });
        armSync();
    });
    window.addEventListener("pagehide", () => {
        if (state.reader?.mode === "full")
            state.reader.scrollTop = window.scrollY;
        rememberPosition();
    });
    byId("mainContent").addEventListener("scroll", () => {
        if (state.projectId != null) {
            state.scroll[`${state.projectId}:${state.view}`] =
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
function readOffline() {
    try {
        const raw = localStorage.getItem(OFFLINE_KEY);
        return raw ? JSON.parse(raw) : null;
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
            syncedAt: ctx.syncedAt,
            cachedAt: new Date().toISOString(),
        };
    });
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
async function loadProjects() {
    try {
        const list = await api.projects();
        ctx.projects = list.projects;
        writeOffline((cache) => {
            cache.projects = list.projects;
            for (const id of Object.keys(cache.billboards)) {
                if (!list.projects.some(p => String(p.id) === id && p.membership))
                    delete cache.billboards[id];
            }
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
function hideBootBar() {
    const bar = byId("bootBar");
    bar.classList.add("hidden");
    bar.dataset.kind = "";
}
function renderBootBar(kind, elapsedMs) {
    const bar = byId("bootBar");
    bar.classList.remove("hidden", "error");
    bar.dataset.kind = kind;
    if (kind === "connecting") {
        bar.textContent = `正在连接本机后端…（${(elapsedMs / 1000).toFixed(1)}s）`;
    }
    else if (kind === "timeout") {
        bar.textContent = `本机后端仍在启动中…（已等待 ${(elapsedMs / 1000).toFixed(1)}s）`;
    }
    else {
        bar.classList.add("error");
        bar.textContent = "本机服务未响应。请启动 WayfinderGraph.cmd，或运行 WayfinderGraph.cmd --diagnose 生成诊断包。";
        bar.append(createButton("重新连接", () => location.reload(), "small"));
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
    const cached = cache && projectId ? cache.billboards[projectId] : undefined;
    if (!cache || !cached || !cache.projects.some(p => String(p.id) === projectId && p.membership) ||
        !cache.backendInfo.identityId ||
        cache.backendInfo.auth.status !== "ready")
        return false;
    state.projectId = projectId;
    ctx.backendInfo = cache.backendInfo;
    ctx.projects = cache.projects;
    ctx.offlineSnapshot = true;
    ctx.syncedAt = cached.syncedAt;
    document.body.dataset.offlineSnapshot = "1";
    mountDynamicFilterControls(cached.data);
    render();
    renderBillboard(cached.data);
    // Only the unfiltered open list is cached. No network-backed action can target a stale identity.
    byId("projectFilters").inert = true;
    byId("footer").inert = true;
    byId("syncButton").disabled = true;
    byId("mainContent").inert = true;
    byId("newIssueButton").disabled = true;
    byId("updateBar").textContent =
        `离线数据 · 缓存于本地时间 ${new Date(cached.cachedAt).toLocaleString()} · 仅显示上次未关闭事项，连接恢复后可继续操作`;
    return true;
}
async function retryBackend() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
            await api.backend();
            location.reload();
            return;
        }
        catch { }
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
            banner.classList.remove("hidden");
        }
        setTimeout(check, 5000);
    }
    setTimeout(check, 2500);
}
async function boot() {
    ctx.dom.mainContent = byId("mainContent");
    byId("resultSummary").setAttribute("role", "status");
    wireEvents();
    wireQuickActions();
    if (connectionId)
        watchHub();
    const bootStarted = Date.now();
    let answered = false;
    let snapshotShown = false;
    const earlyTimer = setTimeout(() => {
        if (!answered && !snapshotShown)
            snapshotShown = renderOfflineSnapshot();
    }, 300);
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
        const elapsed = Date.now() - bootStarted;
        if (elapsed >= BOOT_GIVE_UP_MS) {
            stopWaiting();
            renderBootBar("fail", elapsed);
            if (!snapshotShown && ctx.networkError)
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
        clearListActions();
        byId("projectFilters").inert = false;
        byId("footer").inert = false;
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
    if (state.projectId != null && !findProjectByRef(state.projectId))
        resetForProject(null);
    applyRoute();
    try {
        history.replaceState(snapshotState(), "");
    }
    catch { }
    render();
    if (ctx.networkError) {
        renderErrorState(ctx.networkError);
        return;
    }
    if (ctx.authError) {
        renderErrorState(ctx.authError);
        return;
    }
    if (state.projectId != null) {
        const epoch = ctx.projectEpoch;
        await ensureProjectSynced();
        if (epoch !== ctx.projectEpoch)
            return;
        await refreshData("restore");
    }
    else {
        renderNoProject();
    }
    save();
    renderUpdates();
    armSync();
}
void boot().finally(() => {
    document.body.dataset.appReady = "1";
});
