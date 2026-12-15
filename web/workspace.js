function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export const PAGE = 100;
export function normalizeView(raw) {
    return raw === "graph" ? "graph" : "billboard";
}
/** 默认筛选不变量（ADR-0001）：status = "open"，多标签默认 tagMatch = "any"（OR）。 */
export function defaultFilters() {
    return {
        state: "open",
        owner: "all",
        type: "all",
        map: "all",
        blocked: "all",
        tags: [],
        tagMatch: "any",
        untagged: false,
        workflow: "all",
        sort: "updated",
        action: "all",
        scope: "all",
    };
}
export function defaultState() {
    return {
        projectId: null,
        listLimit: PAGE,
        view: "billboard",
        query: "",
        filters: defaultFilters(),
        selected: null,
        activeStarIid: null,
        graphFocus: null,
        scale: 1,
        collapsed: [],
        manualCollapsed: [],
        expanded: [],
        filterExpandOverrides: {},
        scroll: {},
        reader: null,
        cameras: {},
        routeQuery: null,
        pendingReaderOpen: null,
        pendingReaderMode: null,
    };
}
export function buildSharedFilterParams(state, filters = state.filters) {
    const label = state.query.trim().match(/^(?:tag|label):(.+)$/i)?.[1]?.trim();
    return {
        q: label ? undefined : state.query.trim() || undefined,
        type: filters.type,
        map: filters.map,
        sort: filters.sort,
        blocked: filters.blocked,
        scope: filters.scope,
        action: filters.action,
        status: filters.state,
        tags: label ? [...new Set([...filters.tags, label])] : filters.tags.length > 0 ? [...filters.tags] : undefined,
        tagMatch: filters.tagMatch,
        untagged: filters.untagged || undefined,
        workflow: filters.workflow !== "all" ? filters.workflow : null,
        owner: filters.owner !== "all" ? filters.owner : null,
    };
}
export function hasAnyNonDefaultFilter({ query, filters }) {
    if (query.trim().length > 0)
        return true;
    if (filters.state !== "open")
        return true;
    if (filters.tags.length > 0)
        return true;
    if (filters.tagMatch !== "any")
        return true;
    if (filters.untagged)
        return true;
    if (filters.workflow !== "all")
        return true;
    if (filters.owner !== "all")
        return true;
    return filters.type !== "all" || filters.map !== "all" || filters.blocked !== "all" ||
        filters.sort !== "updated" || filters.scope === "title" || (filters.action ?? "all") !== "all";
}
const options = {
    state: ["open", "closed", "all"],
    type: ["map", "task", "research", "prototype", "grilling", "issue", "all"],
    blocked: ["yes", "no", "all", "unknown"],
    sort: ["updated", "title", "id", "impact"],
    action: ["ready", "impact", "human", "recent", "cycle", "uncertain", "blocked", "all"],
    scope: ["all", "title"],
    tagMatch: ["any", "all"],
};
export function updateFilter(filters, key, value) {
    if (typeof value !== "string")
        return;
    if (key === "owner" || key === "map" || key === "workflow")
        filters[key] = value;
    else if (options[key].some(option => option === value))
        Object.assign(filters, { [key]: value });
}
const READER_MODES = ["preview", "full"];
const READER_TABS = ["body", "relations", "comments", "prompt", "actions", "source"];
const NAV_GROUPS = ["children", "blockedBy", "blocks", "relates"];
const NAV_STATUSES = ["all", "open", "closed", "unknown"];
function isMember(list, value) {
    return typeof value === "string" && list.some((item) => item === value);
}
function parseProjectRef(value) {
    return typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
        ? value
        : null;
}
function parseSafeIntArray(value) {
    return Array.isArray(value)
        ? value.filter((item) => typeof item === "number" && Number.isSafeInteger(item))
        : [];
}
function parseNumberRecord(value) {
    if (!isPlainObject(value))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (typeof v === "number" && Number.isFinite(v))
            out[k] = v;
    }
    return out;
}
function parseBooleanRecord(value) {
    if (!isPlainObject(value))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (typeof v === "boolean")
            out[k] = v;
    }
    return out;
}
function parseCameras(value) {
    if (!isPlainObject(value))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (isPlainObject(v) &&
            typeof v.x === "number" &&
            Number.isFinite(v.x) &&
            typeof v.y === "number" &&
            Number.isFinite(v.y) &&
            typeof v.z === "number" &&
            Number.isFinite(v.z)) {
            out[k] = { x: v.x, y: v.y, z: v.z };
        }
    }
    return out;
}
function parseNavState(value) {
    if (!isPlainObject(value))
        return null;
    if (!isMember(NAV_GROUPS, value.group) || !isMember(NAV_STATUSES, value.status))
        return null;
    return {
        ...(typeof value.graphExpanded === "boolean" ? { graphExpanded: value.graphExpanded } : {}),
        group: value.group,
        tag: typeof value.tag === "string" ? value.tag : null,
        status: value.status,
        collapsed: value.collapsed === true,
        rowsScrollTop: typeof value.rowsScrollTop === "number" && Number.isFinite(value.rowsScrollTop)
            ? value.rowsScrollTop
            : 0,
        expandedHeaderBlockedBy: value.expandedHeaderBlockedBy === true,
        expandedHeaderBlocks: value.expandedHeaderBlocks === true,
    };
}
function parseAnchor(value) {
    if (!isPlainObject(value))
        return undefined;
    if (typeof value.block !== "number" ||
        typeof value.offset !== "number" ||
        typeof value.ratio !== "number") {
        return undefined;
    }
    return {
        block: value.block,
        offset: value.offset,
        ratio: value.ratio,
        ...(typeof value.text === "string" ? { text: value.text } : {}),
    };
}
function parseTabScroll(value) {
    if (!isPlainObject(value))
        return undefined;
    const out = {};
    for (const tab of READER_TABS) {
        const pos = value[tab];
        if (typeof pos === "number" && Number.isFinite(pos))
            out[tab] = pos;
    }
    return out;
}
function parseTrailEntry(value) {
    if (!isPlainObject(value))
        return null;
    const nav = parseNavState(value.nav);
    if (typeof value.id !== "number" ||
        !Number.isSafeInteger(value.id) ||
        !isMember(READER_TABS, value.tab) ||
        !nav) {
        return null;
    }
    const anchor = parseAnchor(value.anchor);
    const tabScroll = parseTabScroll(value.tabScroll);
    return {
        ...(anchor ? { anchor } : {}),
        ...(tabScroll ? { tabScroll } : {}),
        id: value.id,
        tab: value.tab,
        scrollTop: typeof value.scrollTop === "number" && Number.isFinite(value.scrollTop) ? value.scrollTop : 0,
        nav,
        returnFocusSelector: typeof value.returnFocusSelector === "string" ? value.returnFocusSelector : null,
        bodySnapshot: typeof value.bodySnapshot === "string" ? value.bodySnapshot : null,
        syncKey: typeof value.syncKey === "string" ? value.syncKey : null,
        updatePending: value.updatePending === true,
    };
}
function parseReaderState(value) {
    if (!isPlainObject(value))
        return null;
    const nav = parseNavState(value.nav);
    if (typeof value.id !== "number" ||
        !Number.isSafeInteger(value.id) ||
        !isMember(READER_MODES, value.mode) ||
        !isMember(READER_TABS, value.tab) ||
        !nav) {
        return null;
    }
    const anchor = parseAnchor(value.anchor);
    const tabScroll = parseTabScroll(value.tabScroll);
    const trail = Array.isArray(value.trail)
        ? value.trail
            .map(parseTrailEntry)
            .filter((entry) => entry !== null)
        : [];
    return {
        ...(isMember(READER_MODES, value.focusOrigin) ? { focusOrigin: value.focusOrigin } : {}),
        ...(typeof value.focused === "boolean" ? { focused: value.focused } : {}),
        ...(anchor ? { anchor } : {}),
        ...(typeof value.includeEvidence === "boolean" ? { includeEvidence: value.includeEvidence } : {}),
        ...(typeof value.originTrigger === "string" ? { originTrigger: value.originTrigger } : {}),
        ...(tabScroll ? { tabScroll } : {}),
        id: value.id,
        mode: value.mode,
        tab: value.tab,
        trail,
        nav,
        originView: normalizeView(value.originView),
        scrollTop: typeof value.scrollTop === "number" && Number.isFinite(value.scrollTop) ? value.scrollTop : 0,
        target: typeof value.target === "number" && Number.isSafeInteger(value.target)
            ? value.target
            : value.id,
        includeComments: value.includeComments !== false,
        syncKey: typeof value.syncKey === "string" ? value.syncKey : null,
        bodySnapshot: typeof value.bodySnapshot === "string" ? value.bodySnapshot : null,
        updatePending: value.updatePending === true,
    };
}
export function restoreWorkspace(saved) {
    const base = defaultState();
    if (!isPlainObject(saved))
        return base;
    const filters = defaultFilters();
    const limit = typeof saved.listLimit === "number" ? saved.listLimit : PAGE;
    const raw = isPlainObject(saved.filters) ? saved.filters : null;
    if (raw) {
        const filterKeys = [
            "state",
            "owner",
            "type",
            "map",
            "blocked",
            "tags",
            "tagMatch",
            "untagged",
            "workflow",
            "sort",
            "action",
            "scope",
        ];
        for (const key of filterKeys) {
            if (key === "tags") {
                filters.tags = Array.isArray(raw.tags)
                    ? raw.tags.filter((t) => typeof t === "string")
                    : [];
            }
            else if (key === "untagged") {
                filters.untagged = raw.untagged === true;
            }
            else {
                updateFilter(filters, key, raw[key]);
            }
        }
    }
    const collapsed = Array.isArray(saved.collapsed)
        ? saved.collapsed.filter((item) => item === "none" || (typeof item === "number" && Number.isSafeInteger(item)))
        : [];
    const section = saved.section === "home" || saved.section === "recent" || saved.section === "project"
        ? saved.section
        : undefined;
    const starMode = saved.starMode === "issues" || saved.starMode === "goals" || saved.starMode === "path"
        ? saved.starMode
        : undefined;
    return {
        ...base,
        ...(section ? { section } : {}),
        ...(typeof saved.allProjects === "boolean" ? { allProjects: saved.allProjects } : {}),
        ...(typeof saved.returnToSearch === "boolean" ? { returnToSearch: saved.returnToSearch } : {}),
        ...(typeof saved.returnDepth === "number" && Number.isSafeInteger(saved.returnDepth)
            ? { returnDepth: saved.returnDepth }
            : {}),
        ...(typeof saved.risk === "boolean" ? { risk: saved.risk } : {}),
        ...(Array.isArray(saved.starSelection)
            ? { starSelection: parseSafeIntArray(saved.starSelection) }
            : {}),
        ...(typeof saved.starAnalysis === "boolean" ? { starAnalysis: saved.starAnalysis } : {}),
        ...(typeof saved.accessKey === "string" || saved.accessKey === null
            ? { accessKey: saved.accessKey }
            : {}),
        ...(Array.isArray(saved.expanded) ? { expanded: parseSafeIntArray(saved.expanded) } : {}),
        ...(typeof saved.flat === "boolean" ? { flat: saved.flat } : {}),
        ...(typeof saved.starFocusIid === "number" && Number.isSafeInteger(saved.starFocusIid)
            ? { starFocusIid: saved.starFocusIid }
            : saved.starFocusIid === null
                ? { starFocusIid: null }
                : {}),
        ...(starMode ? { starMode } : {}),
        projectId: parseProjectRef(saved.projectId),
        view: normalizeView(saved.view),
        query: typeof saved.query === "string" ? saved.query : "",
        filters,
        selected: typeof saved.selected === "number" && Number.isSafeInteger(saved.selected)
            ? saved.selected
            : null,
        activeStarIid: typeof saved.activeStarIid === "number" && Number.isSafeInteger(saved.activeStarIid)
            ? saved.activeStarIid
            : null,
        graphFocus: typeof saved.graphFocus === "number" && Number.isSafeInteger(saved.graphFocus)
            ? saved.graphFocus
            : null,
        scale: typeof saved.scale === "number" && Number.isFinite(saved.scale) && saved.scale > 0
            ? saved.scale
            : 1,
        collapsed,
        manualCollapsed: parseSafeIntArray(saved.manualCollapsed),
        filterExpandOverrides: parseBooleanRecord(saved.filterExpandOverrides),
        scroll: parseNumberRecord(saved.scroll),
        reader: parseReaderState(saved.reader),
        cameras: parseCameras(saved.cameras),
        routeQuery: typeof saved.routeQuery === "string" ? saved.routeQuery : null,
        pendingReaderOpen: typeof saved.pendingReaderOpen === "number" && Number.isSafeInteger(saved.pendingReaderOpen)
            ? saved.pendingReaderOpen
            : null,
        pendingReaderMode: isMember(READER_MODES, saved.pendingReaderMode)
            ? saved.pendingReaderMode
            : null,
        listLimit: Number.isSafeInteger(limit) && limit >= PAGE ? limit : PAGE,
    };
}
export const actionLabels = {
    ready: "可推进", impact: "关键阻塞", human: "待决策", recent: "近期变化",
    blocked: "受阻", uncertain: "待核实", cycle: "依赖环",
};
export function flatList({ flat, filters }) {
    return flat ?? (filters.action === "impact" || filters.action === "recent");
}
