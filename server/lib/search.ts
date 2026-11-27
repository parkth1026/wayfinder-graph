// 全量结果集筛选：过滤/排序/计数作用于整个快照，分页仅控制返回窗口。
// 筛选删掉的不从图解释中消失（图保留上下文，由 graph.ts 单独处理）。
import type { IssueEntry } from "./model.ts";
import type { IssueRow } from "../../shared/types.ts";
import type { ProjectStore } from "./store.ts";

function blockerIndex(store: ProjectStore): Map<number, number[]> {
  // F2：索引缓存在 store 上（同一快照 revision 内重建 0 次），任何变更后失效。
  return store.blockerIndex();
}
function openBlockersOf(
  store: ProjectStore,
  entry: IssueEntry,
  index: Map<number, number[]>,
): IssueEntry[] {
  return (index.get(entry.iid) ?? [])
    .map((iid) => store.issue(iid))
    .filter((b): b is IssueEntry => Boolean(b && b.state === "opened"));
}

export interface SearchParams {
  q?: string;
  state?: string;
  owner?: string;
  type?: string;
  map?: string;
  blocked?: string;
  tags?: string;
  tagMatch?: string;
  sort?: string;
  offset?: string;
  limit?: string;
}

export function filterIssues(
  store: ProjectStore,
  identityUsername: string,
  params: SearchParams,
): IssueEntry[] {
  const blockers = blockerIndex(store);
  const q = (params.q ?? "").trim().toLowerCase();
  const state = params.state === "open" ? "opened" : params.state === "closed" ? "closed" : "all";
  const owner = params.owner ?? "all";
  const type = params.type ?? "all";
  const mapFilter = params.map ?? "all";
  const blocked = params.blocked ?? "all";
  const tags = (params.tags ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const tagMatch = params.tagMatch === "any" ? "any" : "all";

  let rows = store.issues().filter((entry) => {
    if (q) {
      const exact = q.match(/^#?(\d+)$/);
      if (exact) {
        if (entry.iid !== Number(exact[1])) return false;
      } else if (
        !`${entry.title} ${entry.labels.join(" ")} ${entry.assignee}`.toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    if (state !== "all" && entry.state !== state) return false;
    if (owner !== "all") {
      if (owner === "none") {
        if (entry.assignee) return false;
      } else if (owner === "@me") {
        if (entry.assignee !== identityUsername) return false;
      } else if (entry.assignee !== owner) return false;
    }
    if (type !== "all" && kindOf(entry) !== type) return false;
    if (mapFilter !== "all") {
      if (mapFilter === "none") {
        if (entry.mapIid !== null || kindOf(entry) === "map") return false;
      } else if (String(entry.mapIid ?? "") !== String(mapFilter)) return false;
    }
    if (blocked !== "all") {
      const hasOpen = openBlockersOf(store, entry, blockers).length > 0;
      if (blocked === "yes" && !hasOpen) return false;
      if (blocked === "no" && hasOpen) return false;
    }
    if (tags.length) {
      const has = (t: string) => entry.labels.includes(t);
      if (tagMatch === "all" ? !tags.every(has) : !tags.some(has)) return false;
    }
    return true;
  });

  const sort = params.sort ?? "updated";
  rows.sort((a, b) => {
    if (sort === "id") return a.iid - b.iid;
    if (sort === "title") return a.title.localeCompare(b.title, "zh-Hans-CN") || a.iid - b.iid;
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.iid - b.iid;
  });
  return rows;
}

function kindOf(entry: IssueEntry): string {
  for (const label of entry.labels) {
    if (label.startsWith("wayfinder:")) {
      const kind = label.slice("wayfinder:".length);
      if (["map", "research", "prototype", "grilling", "task"].includes(kind)) return kind;
    }
  }
  return "issue";
}

/** 列表行（含 tree 需要的归属信息与开放 blocker 计数）。 */
export function toRow(
  store: ProjectStore,
  entry: IssueEntry,
  blockers: Map<number, number[]> = blockerIndex(store),
): IssueRow {
  const map = entry.mapIid != null ? store.issue(entry.mapIid) : null;
  return {
    iid: entry.iid,
    title: entry.title,
    state: entry.state,
    labels: entry.labels,
    type: kindOf(entry),
    isMap: kindOf(entry) === "map",
    assignee: entry.assignee,
    mapIid: entry.mapIid,
    mapTitle: map ? map.title : null,
    updatedAt: entry.updatedAt,
    notesCount: entry.notesCount,
    openBlockers: openBlockersOf(store, entry, blockers).length,
  };
}

export interface SearchResponseShape {
  total: number;
  knownTotal: number;
  offset: number;
  limit: number;
  complete: boolean;
  matchingIids: number[];
  facets: { owners: string[]; tags: string[] };
  items: IssueRow[];
}

export function searchResponse(
  store: ProjectStore,
  identityUsername: string,
  params: SearchParams,
): SearchResponseShape {
  const rows = filterIssues(store, identityUsername, params);
  const offset = Math.max(0, Number(params.offset ?? 0) || 0);
  const limit = Math.min(500, Math.max(1, Number(params.limit ?? 100) || 100));
  const page = rows.slice(offset, offset + limit);
  const blockers = blockerIndex(store);
  return {
    total: rows.length,
    knownTotal: store.issueCount,
    offset,
    limit,
    complete: true,
    matchingIids: rows.map((entry) => entry.iid),
    facets: {
      owners: [
        ...new Set(
          store
            .issues()
            .map((entry) => entry.assignee)
            .filter(Boolean),
        ),
      ].sort(),
      tags: [...new Set(store.issues().flatMap((entry) => entry.labels))].sort(),
    },
    items: page.map((entry) => toRow(store, entry, blockers)),
  };
}
