// 全量结果集筛选：过滤/排序/计数作用于整个快照，分页仅控制返回窗口。
// 筛选删掉的不从图解释中消失（图保留上下文，由 graph.ts 单独处理）。
import type { IssueEntry } from "./model.ts";
import { queryBillboard } from "../domain/kernel.ts";
import { projectQueries, toBoundaryApiError } from "./query-service.ts";
import type { BillboardNodeDto, IssueRow, ProjectRecord } from "../../shared/types.ts";
import type { ProjectStore } from "./store.ts";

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

/** 列表行（含 tree 需要的归属信息与开放 blocker 计数）。 */
export function toRow(store: ProjectStore, node: BillboardNodeDto): IssueRow {
  const entry = store.issue(node.iid)!;
  const mapIid = node.decision?.map ?? null;
  return {
    iid: entry.iid,
    title: entry.title,
    state: entry.state,
    labels: entry.labels,
    type: node.wayfinderKind,
    isMap: node.wayfinderKind === "map",
    assignee: entry.assignee,
    mapIid,
    mapTitle: mapIid == null ? null : store.issue(mapIid)?.title ?? null,
    updatedAt: entry.updatedAt,
    notesCount: entry.notesCount,
    openBlockers: node.openBlockerIids.length,
    uncertain: node.decision?.uncertain,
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
    items: page.map(node => toRow(store, node)),
  };
}
