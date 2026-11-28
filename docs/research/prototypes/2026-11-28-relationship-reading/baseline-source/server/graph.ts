// 焦点关系图范围：blocks 有向且参与闭包；relates 无向且不参与闭包；归属只作标签不当箭头。
// 保留 closed 前置与外部（跨 Map）blocker；筛选命中的上下文区分由前端标注（hit/context）。
import { blockingEdges } from "./relations.ts";
import type { BlockingEdge } from "./relations.ts";
import type { IssueEntry, ExternalLink } from "./model.ts";
import type { GraphEdge, GraphNode } from "../../shared/types.ts";
import type { ProjectStore } from "./store.ts";

function kindOf(entry: IssueEntry): string {
  for (const label of entry.labels) {
    if (label.startsWith("wayfinder:")) {
      const kind = label.slice("wayfinder:".length);
      if (["map", "research", "prototype", "grilling", "task"].includes(kind)) return kind;
    }
  }
  return "issue";
}

/** 图边完整形状：shared 的 GraphEdge 加上前端消费的出处与方向标注。 */
export interface GraphEdgeFull extends GraphEdge {
  directional?: boolean;
  source: { kind: string; issueIid?: number; text: string };
}

export interface GraphScopeResult {
  target: IssueEntry | null;
  isMap: boolean;
  scope: {
    kind: "map" | "issue";
    focusIid: number;
    complete: boolean;
    unresolved: { iid: number; reason: string }[];
    externalRelations: (ExternalLink & { fromIid: number })[];
    shownNodes: number;
    knownTotalNodes: number;
    omittedNodes: number;
  };
  nodes: GraphNode[];
  edges: GraphEdgeFull[];
}

export function graphScope(
  store: ProjectStore,
  focusIid: number,
): GraphScopeResult | { target: null } {
  const target = store.issue(focusIid);
  if (!target) return { target: null };
  const isMap = kindOf(target) === "map";
  const issues = store.issues();
  const blocks: BlockingEdge[] = blockingEdges(store);
  const ids = new Set<number>();

  if (isMap) {
    // Map 焦点：全部 Part of 子项（含 closed）+ 子项的 blocker（含跨 Map 外部依赖）。
    for (const entry of issues) {
      if (entry.mapIid === focusIid && kindOf(entry) !== "map") ids.add(entry.iid);
    }
    for (const iid of [...ids]) {
      for (const edge of blocks) if (edge.to === iid) ids.add(edge.from);
    }
  } else {
    // 非 Map 焦点：Blocked by 双向传递闭包；relates 不参与闭包。
    ids.add(focusIid);
    const blockedBy = new Map<number, number[]>();
    for (const edge of blocks) {
      if (!blockedBy.has(edge.from)) blockedBy.set(edge.from, []);
      blockedBy.get(edge.from)!.push(edge.to);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [blocker, blockeds] of blockedBy) {
        const connect = [blocker, ...blockeds].some((id) => ids.has(id));
        if (!connect) continue;
        for (const id of [blocker, ...blockeds]) {
          if (!ids.has(id)) {
            ids.add(id);
            changed = true;
          }
        }
      }
    }
  }

  // 普通关联只展开焦点的一跳，不参与传递阻塞闭包。
  for (const neighbor of store.relatesNeighbors(focusIid)) ids.add(neighbor);
  // Map 节点不进入节点列表（归属以卡片标签表达，避免误画阻塞层级）。
  const nodes: GraphNode[] = [...ids]
    .map((iid) => store.issue(iid))
    .filter((entry): entry is IssueEntry => Boolean(entry && kindOf(entry) !== "map"))
    .map((entry) => ({
      iid: entry.iid,
      title: entry.title,
      state: entry.state,
      mapIid: entry.mapIid,
      external: isMap ? entry.mapIid !== focusIid : entry.mapIid !== target.mapIid,
    }));

  const nodeIds = new Set(nodes.map((n) => n.iid));
  const edges: GraphEdgeFull[] = [];
  for (const edge of blocks) if (nodeIds.has(edge.from) && nodeIds.has(edge.to)) edges.push(edge);
  for (const [a, b] of store.relatesPairs()) {
    if (nodeIds.has(a) && nodeIds.has(b)) {
      edges.push({
        from: a,
        to: b,
        kind: "relates",
        directional: false,
        source: { kind: "native-links", text: "GitLab 原生关联（无向）" },
      });
    }
  }

  return {
    target,
    isMap,
    scope: {
      kind: isMap ? "map" : "issue",
      focusIid,
      complete:
        [...ids].every((id) => store.issue(id)) &&
        !nodes.some((n) => store.issue(n.iid)?.externalLinks?.length),
      unresolved: [...ids]
        .filter((id) => !store.issue(id))
        .map((iid) => ({ iid, reason: "不在当前快照，可能不可读或已删除" })),
      externalRelations: nodes.flatMap((n) =>
        (store.issue(n.iid)?.externalLinks ?? []).map((link) => ({ ...link, fromIid: n.iid })),
      ),
      shownNodes: nodes.length,
      knownTotalNodes: nodes.length,
      omittedNodes: 0,
    },
    nodes,
    edges,
  };
}
