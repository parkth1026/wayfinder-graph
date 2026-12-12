// 全量结果集筛选：过滤/排序/计数作用于整个快照，分页仅控制返回窗口。
// 筛选删掉的不从图解释中消失（图保留上下文，由 graph.ts 单独处理）。
import type { IssueEntry } from "./model.ts";
import { queryBillboard } from "../domain/kernel.ts";
import { projectQueries, toBoundaryApiError } from "./query-service.ts";
import type { IssueRow, ProjectRecord } from "../../shared/types.ts";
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

function matchingRows(
  store: ProjectStore,
  identityUsername: string,
  params: SearchParams,
  project: ProjectRecord | null,
) {
  const { graph, select } = projectQueries(store, project, project?.platform ?? "gitlab");
  try {
    return queryBillboard(graph, {
      ...params,
      status: params.state || "all",
      tagMatch: params.tagMatch || "all",
      owner: params.owner === "@me" ? identityUsername : params.owner,
    }, select).nodes.filter(node => node.isHit);
  } catch (error) {
    throw toBoundaryApiError(error);
  }
}

export function filterIssues(
  store: ProjectStore,
  identityUsername: string,
  params: SearchParams,
  project: ProjectRecord | null = null,
): IssueEntry[] {
  return matchingRows(store, identityUsername, params, project).map(row => store.issue(row.iid)!);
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
  project: ProjectRecord | null = null,
): SearchResponseShape {
  const rows = matchingRows(store, identityUsername, params, project);
  const offset = Math.max(0, Number(params.offset ?? 0) || 0);
  const limit = Math.min(500, Math.max(1, Number(params.limit ?? 100) || 100));
  const page = rows.slice(offset, offset + limit);
  const blockers = new Map(page.map(node => [node.iid, node.openBlockerIids]));
  return {
    total: rows.length,
    knownTotal: store.issueCount,
    offset,
    limit,
    complete: !store.data.lastError,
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
    items: page.map(node => ({
      ...toRow(store, store.issue(node.iid)!, blockers),
      uncertain: node.decision?.uncertain,
    })),
  };
}
