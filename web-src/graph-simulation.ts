import { blockingTriageTags, isIssueReady } from "../shared/readiness.ts";
import type { BillboardNodeDto, IssueDecisionFields, StarMapNodeDto } from "./types.js";

type Item = BillboardNodeDto | StarMapNodeDto;

/** Single project, single revision. The caller supplies the entire project, never a page of hits. */
export function simulate(nodes: ReadonlyMap<number, Item>, selection: Iterable<number>) {
  const chosen = new Set(Array.from(selection).filter((id) => nodes.get(id)?.status === "open"));
  const selected = [...chosen];
  const reached = new Set(chosen);
  const directIds = new Set<number>();
  const closedBelow = new Map<number, number>();
  const freed: number[] = [],
    ready: number[] = [],
    still: number[] = [];
  const remaining = new Map<number, number[]>(),
    reasons = new Map<number, string[]>();

  for (const id of selected) {
    const seen = new Set([id]);
    let parent = nodes.get(id)?.parentIid;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      closedBelow.set(parent, 1 + (closedBelow.get(parent) ?? 0));
      parent = nodes.get(parent)?.parentIid;
    }
  }
  for (const id of reached) {
    for (const child of nodes.get(id)!.openBlockingIids) {
      if (chosen.has(child) || nodes.get(child)?.status !== "open") continue;
      if (chosen.has(id)) directIds.add(child);
      reached.add(child);
    }
  }
  const downstream = [...reached].filter((id) => !chosen.has(id));
  for (const id of new Set([...downstream, ...closedBelow.keys()])) {
    const n = nodes.get(id);
    if (!n || chosen.has(id) || n.status !== "open") continue;
    const d: IssueDecisionFields | undefined = "isMapDiamond" in n ? n : n.decision;
    const missing = n.openBlockerIids.filter((i) => !chosen.has(i));
    remaining.set(id, missing);
    const why: string[] = [];
    if (missing.length) why.push("仍受阻于 " + missing.map((i) => "#" + i).join("、"));
    for (const u of n.unknownBlockers ?? [])
      why.push(`未收录前置 ${u.projectLocator} #${u.displayNumber}，状态未知`);
    const unknown = "unknownBlockerCount" in n ? n.unknownBlockerCount : n.unknownBlockers.length;
    for (const c of n.conflicts ?? []) why.push(c.message);
    if (
      !d ||
      d.ready == null ||
      d.human == null ||
      d.uncertain == null ||
      d.relationsIncomplete ||
      ((d.uncertain || unknown) && !n.conflicts?.length && !n.unknownBlockers?.length)
    ) {
      why.push("关系尚未核验完整");
    }
    if (d?.cycle) why.push("仍需核对依赖环");
    if (d?.human) why.push("需人工决策");
    if (d?.progress) {
      const count = d.progress.total - d.progress.closed - (closedBelow.get(id) ?? 0);
      if (count > 0) why.push(count + " 个下级事项未完成");
    }
    if (n.wayfinderKind === "map") why.push("目标用于跟踪进度");
    for (const tag of blockingTriageTags(n.tags)) why.push(tag);
    reasons.set(id, why);
    const remainingChildren = d?.progress ? Math.max(0, d.progress.total - d.progress.closed - (closedBelow.get(id) ?? 0)) : 0;
    const simulatedReady =
      !!d &&
      d.ready === false &&
      d.human != null &&
      d.uncertain != null &&
      !d.relationsIncomplete &&
      !d.cycle &&
      !n.conflicts?.length &&
      unknown === 0 &&
      isIssueReady({
        open: n.status === "open",
        uncertain: d.uncertain,
        human: d.human,
        openBlockerCount: missing.length,
        remainingChildCount: remainingChildren,
        isMap: n.wayfinderKind === "map",
        triageLabels: n.tags,
      });
    if (simulatedReady) ready.push(id);
    if (!reached.has(id)) continue;
    if (missing.length || unknown) still.push(id);
    else if (n.openBlockerIids.length) freed.push(id);
  }
  return { selected, downstream, direct: [...directIds], freed, ready, still, remaining, reasons };
}
export type Simulation = ReturnType<typeof simulate>;
