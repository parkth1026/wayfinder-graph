import type { AppState, CanonicalView, DecisionView, Filters, FilterSelectKey, SharedIssueFilterInput } from "./types.js";

export const PAGE = 100;

export function normalizeView(raw: unknown): CanonicalView {
  return raw === "graph" ? "graph" : "billboard";
}

/** 默认筛选不变量（ADR-0001）：status = "open"，多标签默认 tagMatch = "any"（OR）。 */
export function defaultFilters(): Filters {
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

export function defaultState(): AppState {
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

export function buildSharedFilterParams(state: AppState, filters: Filters = state.filters): SharedIssueFilterInput {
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
    tags: label ? [...new Set([...filters.tags,label])] : filters.tags.length > 0 ? [...filters.tags] : undefined,
    tagMatch: filters.tagMatch,
    untagged: filters.untagged || undefined,
    workflow: filters.workflow !== "all" ? filters.workflow : null,
    owner: filters.owner !== "all" ? filters.owner : null,
  };
}

export function hasAnyNonDefaultFilter({ query, filters }: AppState): boolean {
  if (query.trim().length > 0) return true;
  if (filters.state !== "open") return true;
  if (filters.tags.length > 0) return true;
  if (filters.tagMatch !== "any") return true;
  if (filters.untagged) return true;
  if (filters.workflow !== "all") return true;
  if (filters.owner !== "all") return true;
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
} satisfies { [K in Exclude<keyof Filters, "owner" | "map" | "workflow" | "tags" | "untagged">]: Filters[K][] };

type Choice = keyof typeof options | FilterSelectKey | "workflow";

export function updateFilter(filters: Filters, key: Choice, value: unknown): void {
  if (typeof value !== "string") return;
  if (key === "owner" || key === "map" || key === "workflow") filters[key] = value;
  else if (options[key].some(option => option === value)) Object.assign(filters, { [key]: value });
}

export function restoreWorkspace(saved: Partial<AppState>): AppState {
  const filters = defaultFilters();
  const limit = saved.listLimit ?? PAGE;
  const raw = saved.filters;
  if (raw) {
    for (const key of Object.keys(filters) as (keyof Filters)[]) {
      if (key === "tags") filters.tags = Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === "string") : [];
      else if (key === "untagged") filters.untagged = raw.untagged === true;
      else updateFilter(filters, key, raw[key]);
    }
  }
  return {
    ...defaultState(),
    ...saved,
    view: normalizeView(saved.view),
    query: typeof saved.query === "string" ? saved.query : "",
    filters,
    manualCollapsed: Array.isArray(saved.manualCollapsed) ? saved.manualCollapsed : [],
    filterExpandOverrides: saved.filterExpandOverrides ?? {},
    listLimit: Number.isSafeInteger(limit) && limit >= PAGE ? limit : PAGE,
  };
}

export const actionLabels: Record<DecisionView, string> = {
  ready: "可推进", impact: "关键阻塞", human: "待决策", recent: "近期变化",
  blocked: "受阻", uncertain: "待核实", cycle: "依赖环",
};

export function flatList({ flat, filters }: AppState): boolean {
  return flat ?? (filters.action === "impact" || filters.action === "recent");
}
