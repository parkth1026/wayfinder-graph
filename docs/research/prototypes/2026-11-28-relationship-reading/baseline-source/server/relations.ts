/** 原生阻塞与正文约定的方向统一，保留出处。 */
import type { IssueEntry } from "./model.ts";
import type { Platform } from "../../shared/types.ts";

export interface BlockingEdge {
  from: number;
  to: number;
  kind: "blocks";
  source: { kind: string; issueIid: number; text: string };
}

/** 只读视图：store 需要的方法子集（避免与 ProjectStore 具体实现耦合）。 */
export interface EdgeStoreView {
  issues(): IssueEntry[];
}

export function blockingEdges(store: EdgeStoreView, platform: Platform = "gitlab"): BlockingEdge[] {
  const edges = new Map<string, BlockingEdge>();
  for (const issue of store.issues()) {
    for (const from of issue.blockers)
      edges.set(`${from}:${issue.iid}`, {
        from,
        to: issue.iid,
        kind: "blocks",
        source: {
          kind: "description",
          issueIid: issue.iid,
          text: `#${issue.iid} 正文 Blocked by #${from}`,
        },
      });
    for (const link of issue.nativeLinks ?? []) {
      if (!["blocks", "is_blocked_by", "blocked_by"].includes(link.linkType)) continue;
      const from = link.linkType === "blocks" ? issue.iid : link.iid;
      const to = link.linkType === "blocks" ? link.iid : issue.iid;
      edges.set(`${from}:${to}`, {
        from,
        to,
        kind: "blocks",
        source: {
          kind: platform === "github" ? "native-dependencies" : "native-links",
          issueIid: issue.iid,
          text: platform === "github" ? "GitHub 原生依赖（dependencies）" : "GitLab 原生阻塞关系",
        },
      });
    }
  }
  return [...edges.values()];
}
