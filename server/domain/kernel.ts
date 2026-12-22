// 纯领域内核（ADR-0001 / ADR-0002）：零文件 I/O、零网络、零进程依赖。
// 同时供 server/ HTTP Query 服务与 Map #8 Agent CLI 直接调用。
import { isIssueReady } from "../../shared/readiness.ts";
import type {
  BillboardNodeDto,
  BillboardQueryData,
  CapabilityDeclaration,
  CapabilityMatrix,
  DecisionView,
  IssueNavGroupDto,
  IssueNavigationDto,
  IssueNavPeerDto,
  IssueReaderQueryData,
  NormalizedSharedFilter,
  Platform,
  PrimaryIssueStatus,
  ProjectStarMapData,
  RelationConflictDiagnostic,
  RelationOriginKind,
  SharedIssueFilterInput,
  StarMapEdgeDto,
  StarMapNodeDto,
  TriageRoleLabel,
  UnresolvedLocator,
  WayfinderTicketKind,
} from "../../shared/types.ts";

const PRESET_WAYFINDER_ORDER = [
  "wayfinder:map",
  "wayfinder:task",
  "wayfinder:grilling",
  "wayfinder:research",
  "wayfinder:prototype",
] as const;

const WAYFINDER_KINDS: Record<string, true> = {
  map: true,
  research: true,
  prototype: true,
  grilling: true,
  task: true,
};

const TRIAGE_LABELS: Record<string, true> = {
  "needs-triage": true,
  "needs-info": true,
  "ready-for-agent": true,
  "ready-for-human": true,
  wontfix: true,
};

export class DomainValidationError extends Error {
  readonly code = "BAD_REQUEST";
  constructor(message: string) {
    super(message);
    this.name = "DomainValidationError";
  }
}

export interface DomainBlockingClaim {
  blockerIid: number;
  source: RelationOriginKind;
  evidence: string;
}

export interface DomainIssueInput {
  relationsIncomplete?: boolean;
  iid: number;
  title: string;
  status: PrimaryIssueStatus;
  workflowStatus: string | null;
  tags: string[];
  owner: string;
  body: string;
  updatedAt: string | null;
  createdAt: string | null;
  webUrl: string;
  nativeParentIid: number | null;
  unknownParent?: UnresolvedLocator;
  nativeParentEvidence?: string | null;
  bodyPartOfIid: number | null;
  nativeBlockedBy: DomainBlockingClaim[];
  bodyBlockedBy: DomainBlockingClaim[];
  unknownBlockers?: UnresolvedLocator[];
  unknownBlocks?: UnresolvedLocator[];
  unknownRelates?: UnresolvedLocator[];
}

export interface DomainEdgeInput {
  from: number;
  to: number;
  kind: "blocks" | "relates";
  source: RelationOriginKind;
  evidence: string;
}

export interface DomainProjectInput {
  platform: Platform;
  repo: string;
  host?: string;
  issues: DomainIssueInput[];
  edges: DomainEdgeInput[];
}

export interface FixtureDatasetLike {
  platform: Platform;
  repo: string;
  issues: {
    id: number;
    parent: number | null;
    parentEvidence?: string | null;
    title: string;
    body: string;
    owner: string;
    tags: string[];
    status: "open" | "closed";
    workflow: string | null;
    updatedAt?: string | null;
    url?: string | null;
  }[];
  edges: {
    from: number;
    to: number;
    kind: "blocks" | "relates";
    evidence?: string;
  }[];
}

export function parseBodyPartOf(body: string | null | undefined): number | null {
  const match = (body ?? "").match(/^Part of\s+#?(\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export function parseBodyBlockedBy(body: string | null | undefined): number[] {
  const match = (body ?? "").match(/^Blocked by:?\s*(.+)$/m);
  if (!match?.[1]) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const hit of match[1].matchAll(/#(\d+)/g)) {
    const n = Number(hit[1]);
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function deriveWayfinderKind(tags: readonly string[]): WayfinderTicketKind {
  for (const tag of tags) {
    if (!tag.startsWith("wayfinder:")) continue;
    const suffix = tag.slice("wayfinder:".length) as WayfinderTicketKind;
    if (WAYFINDER_KINDS[suffix]) return suffix;
  }
  return "issue";
}

export function deriveTriageLabels(tags: readonly string[]): TriageRoleLabel[] {
  const out: TriageRoleLabel[] = [];
  for (const tag of tags) {
    if (TRIAGE_LABELS[tag]) out.push(tag as TriageRoleLabel);
  }
  return out;
}

/** 将 fixtures/index.mjs 标准数据集无损转换为纯领域输入，保留未收录外部端点定位符。 */
export function fromFixtureDataset(dataset: FixtureDatasetLike): DomainProjectInput {
  const loadedIds = new Set(dataset.issues.map((i) => i.id));
  const incomingUnknownBlocks = new Map<number, UnresolvedLocator[]>();
  const outgoingUnknownBlocks = new Map<number, UnresolvedLocator[]>();
  const unknownRelates = new Map<number, UnresolvedLocator[]>();
  const internalEdges: DomainEdgeInput[] = [];

  const pushUnknown = (map: Map<number, UnresolvedLocator[]>, iid: number, loc: UnresolvedLocator) => {
    const list = map.get(iid) ?? [];
    if (!list.some((x) => x.displayNumber === loc.displayNumber && x.projectLocator === loc.projectLocator)) {
      list.push(loc);
      map.set(iid, list);
    }
  };

  for (const edge of dataset.edges) {
    const fromKnown = loadedIds.has(edge.from);
    const toKnown = loadedIds.has(edge.to);
    const evidence =
      edge.evidence ??
      (edge.kind === "blocks" ? `#${edge.from} blocks #${edge.to}` : `#${edge.from} relates #${edge.to}`);

    if (fromKnown && toKnown) {
      const source: RelationOriginKind =
        edge.kind === "relates"
          ? "native-links"
          : dataset.platform === "github"
            ? "native-dependencies"
            : /Blocked by/i.test(evidence)
              ? "body-blocked-by"
              : "fixture-canonical";
      internalEdges.push({
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        source,
        evidence,
      });
    } else if (edge.kind === "blocks") {
      if (!fromKnown && toKnown) {
        pushUnknown(incomingUnknownBlocks, edge.to, {
          platform: dataset.platform,
          projectLocator: dataset.repo,
          displayNumber: edge.from,
          reason: "not-loaded",
          evidence,
        });
      } else if (fromKnown && !toKnown) {
        pushUnknown(outgoingUnknownBlocks, edge.from, {
          platform: dataset.platform,
          projectLocator: dataset.repo,
          displayNumber: edge.to,
          reason: "not-loaded",
          evidence,
        });
      }
    } else if (edge.kind === "relates") {
      const known = fromKnown ? edge.from : edge.to;
      const missing = fromKnown ? edge.to : edge.from;
      pushUnknown(unknownRelates, known, {
        platform: dataset.platform,
        projectLocator: dataset.repo,
        displayNumber: missing,
        reason: "not-loaded",
        evidence,
      });
    }
  }

  const issues: DomainIssueInput[] = dataset.issues.map((raw) => {
    const bodyPart = parseBodyPartOf(raw.body);
    const bodyBlockers = parseBodyBlockedBy(raw.body).filter((id) => id !== raw.id);
    const isBodyParentOnly =
      raw.parent !== null &&
      raw.parentEvidence != null &&
      /Part of/i.test(raw.parentEvidence) &&
      (bodyPart === null || bodyPart === raw.parent);

    return {
      iid: raw.id,
      title: raw.title,
      status: raw.status,
      workflowStatus: raw.workflow ?? null,
      tags: [...raw.tags],
      owner: raw.owner,
      body: raw.body,
      updatedAt: raw.updatedAt ?? null,
      createdAt: null,
      webUrl: raw.url ?? "",
      nativeParentIid: isBodyParentOnly ? null : raw.parent,
      nativeParentEvidence: raw.parentEvidence ?? null,
      bodyPartOfIid: bodyPart ?? (isBodyParentOnly ? raw.parent : null),
      nativeBlockedBy: [],
      bodyBlockedBy: bodyBlockers
        .filter((b) => loadedIds.has(b))
        .map((blockerIid) => ({
          blockerIid,
          source: "body-blocked-by" as const,
          evidence: `#${raw.id} 正文 Blocked by #${blockerIid}`,
        })),
      unknownBlockers: [
        ...(incomingUnknownBlocks.get(raw.id) ?? []),
        ...bodyBlockers
          .filter((b) => !loadedIds.has(b))
          .map((missingIid) => ({
            platform: dataset.platform,
            projectLocator: dataset.repo,
            displayNumber: missingIid,
            reason: "not-loaded" as const,
            evidence: `#${raw.id} 正文 Blocked by #${missingIid}（未收录 / 状态未知）`,
          })),
      ],
      unknownBlocks: outgoingUnknownBlocks.get(raw.id) ?? [],
      unknownRelates: unknownRelates.get(raw.id) ?? [],
    };
  });

  return {
    platform: dataset.platform,
    repo: dataset.repo,
    issues,
    edges: internalEdges,
  };
}

export interface ResolvedDomainIssue {
  input: DomainIssueInput;
  wayfinderKind: WayfinderTicketKind;
  triageLabels: TriageRoleLabel[];
  parentIid: number | null;
  parentSource: RelationOriginKind | null;
  parentEvidence: string | null;
  childIids: number[];
  depth: number;
  blockedByEdges: StarMapEdgeDto[];
  blocksEdges: StarMapEdgeDto[];
  relatesEdges: StarMapEdgeDto[];
  openBlockerIids: number[];
  openBlockingIids: number[];
  unknownBlockers: UnresolvedLocator[];
  unknownBlocks: UnresolvedLocator[];
  unknownRelates: UnresolvedLocator[];
  conflicts: RelationConflictDiagnostic[];
}

export interface DomainGraph {
  platform: Platform;
  repo: string;
  issuesById: Map<number, ResolvedDomainIssue>;
  orderedIids: number[];
  rootIids: number[];
  allEdges: StarMapEdgeDto[];
  hasNativeWorkflow: boolean;
  availableWorkflows: string[];
  availableTags: string[];
  presetWayfinderTags: string[];
  diagnostics: RelationConflictDiagnostic[];
}

function sameNumberSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  for (const x of b) if (!s.has(x)) return false;
  return true;
}

/** 构建纯领域关系图：归一父子层级、有向阻塞、无向关联、冲突并列诊断与未收录定位符。 */
export function buildDomainGraph(project: DomainProjectInput): DomainGraph {
  const rawById = new Map<number, DomainIssueInput>();
  for (const item of project.issues) {
    rawById.set(item.iid, item);
  }
  const orderedIids = [...rawById.keys()].sort((a, b) => a - b);
  const diagnostics: RelationConflictDiagnostic[] = [];
  const perIssueConflicts = new Map<number, RelationConflictDiagnostic[]>();

  const recordConflict = (diag: RelationConflictDiagnostic) => {
    diagnostics.push(diag);
    const list = perIssueConflicts.get(diag.issueIid) ?? [];
    list.push(diag);
    perIssueConflicts.set(diag.issueIid, list);
  };

  // 1. 权威父事项解析（原生优先；原生与正文不一致时并列记录冲突诊断）
  const parentMap = new Map<number, { parentIid: number; source: RelationOriginKind; evidence: string }>();
  for (const iid of orderedIids) {
    const item = rawById.get(iid)!;
    const nativeP = item.nativeParentIid !== iid ? item.nativeParentIid : null;
    const bodyP = item.bodyPartOfIid !== iid ? item.bodyPartOfIid : null;
    if (item.unknownParent) {
      recordConflict({
        issueIid: iid,
        kind: bodyP === null ? "dangling-parent" : "parent-mismatch",
        nativeTargets: [],
        bodyTargets: bodyP === null ? [] : [bodyP],
        message: item.unknownParent.evidence + (bodyP === null ? "" : `，与正文 Part of #${bodyP} 不一致`),
      });
      continue;
    }

    if (nativeP !== null && bodyP !== null && nativeP !== bodyP) {
      recordConflict({
        issueIid: iid,
        kind: "parent-mismatch",
        nativeTargets: [nativeP],
        bodyTargets: [bodyP],
        message: `#${iid} 原生父事项 #${nativeP} 与正文 Part of #${bodyP} 不一致；已按原生父事项归属并保留正文来源对照`,
      });
    }

    const chosen = nativeP ?? bodyP;
    if (chosen !== null) {
      const source: RelationOriginKind =
        nativeP !== null
          ? project.platform === "github"
            ? "native-sub-issues"
            : "native-links"
          : "body-part-of";
      const evidence =
        nativeP !== null
          ? (item.nativeParentEvidence ??
            (project.platform === "github" ? `GitHub 原生 sub-issues 父事项 #${chosen}` : `GitLab 原生层级父事项 #${chosen}`))
          : `#${iid} 正文 Part of #${chosen}`;

      if (!rawById.has(chosen)) {
        recordConflict({
          issueIid: iid,
          kind: "dangling-parent",
          nativeTargets: nativeP !== null ? [nativeP] : [],
          bodyTargets: bodyP !== null ? [bodyP] : [],
          message: `#${iid} 指向未收录父事项 #${chosen}，已在当前项目树按根项展示并保留诊断`,
        });
      } else {
        parentMap.set(iid, { parentIid: chosen, source, evidence });
      }
    }
  }

  // 2. 归属环检测与确定性破环
  for (const iid of orderedIids) {
    const visited = new Set<number>([iid]);
    let cur = parentMap.get(iid)?.parentIid ?? null;
    while (cur !== null) {
      if (visited.has(cur)) {
        parentMap.delete(iid);
        recordConflict({
          issueIid: iid,
          kind: "parent-cycle-ignored",
          nativeTargets: [cur],
          bodyTargets: [],
          message: `#${iid} 归属链存在环（回到 #${cur}），已断开该边以保证层级树有向无环`,
        });
        break;
      }
      visited.add(cur);
      cur = parentMap.get(cur)?.parentIid ?? null;
    }
  }

  // 3. 子列表与深度派生
  const childrenMap = new Map<number, number[]>();
  const rootIids: number[] = [];
  for (const iid of orderedIids) {
    const p = parentMap.get(iid)?.parentIid ?? null;
    if (p === null) {
      rootIids.push(iid);
    } else {
      const arr = childrenMap.get(p) ?? [];
      arr.push(iid);
      childrenMap.set(p, arr);
    }
  }
  const depthMap = new Map<number, number>();
  const calcDepth = (iid: number): number => {
    const cached = depthMap.get(iid);
    if (cached !== undefined) return cached;
    const p = parentMap.get(iid)?.parentIid ?? null;
    const d = p === null ? 0 : calcDepth(p) + 1;
    depthMap.set(iid, d);
    return d;
  };
  for (const iid of orderedIids) calcDepth(iid);

  // 4. 阻塞与普通关联归一（GitHub 原生优先，冲突并列诊断；未收录端点进入 unknown）
  const blockEdgeByPair = new Map<string, StarMapEdgeDto>();
  const relatesEdgeByPair = new Map<string, StarMapEdgeDto>();
  const extraUnknownBlockers = new Map<number, UnresolvedLocator[]>();

  const addUnknownBlocker = (targetIid: number, loc: UnresolvedLocator) => {
    const list = extraUnknownBlockers.get(targetIid) ?? [];
    if (!list.some((x) => x.displayNumber === loc.displayNumber && x.projectLocator === loc.projectLocator)) {
      list.push(loc);
      extraUnknownBlockers.set(targetIid, list);
    }
  };

  for (const edge of project.edges) {
    if (edge.from === edge.to) continue;
    if (!rawById.has(edge.from) || !rawById.has(edge.to)) continue;
    if (edge.kind === "blocks") {
      blockEdgeByPair.set(`${edge.from}:${edge.to}`, {
        from: edge.from,
        to: edge.to,
        kind: "blocks",
        directional: true,
        source: edge.source,
        evidence: edge.evidence,
      });
    } else {
      const [a, b] = edge.from < edge.to ? [edge.from, edge.to] : [edge.to, edge.from];
      relatesEdgeByPair.set(`${a}:${b}`, {
        from: a,
        to: b,
        kind: "relates",
        directional: false,
        source: edge.source,
        evidence: edge.evidence,
      });
    }
  }

  for (const iid of orderedIids) {
    const item = rawById.get(iid)!;
    const nativeBlockerIds = [...new Set(item.nativeBlockedBy.map((c) => c.blockerIid).filter((id) => id !== iid))];
    const bodyBlockerIds = [...new Set(item.bodyBlockedBy.map((c) => c.blockerIid).filter((id) => id !== iid))];

    if (
      project.platform === "github" &&
      nativeBlockerIds.length > 0 &&
      bodyBlockerIds.length > 0 &&
      !sameNumberSet(nativeBlockerIds, bodyBlockerIds)
    ) {
      recordConflict({
        issueIid: iid,
        kind: "blocking-source-divergence",
        nativeTargets: nativeBlockerIds,
        bodyTargets: bodyBlockerIds,
        message: `#${iid} 原生阻塞 [${nativeBlockerIds.map((n) => `#${n}`).join(", ")}] 与正文 Blocked by [${bodyBlockerIds.map((n) => `#${n}`).join(", ")}] 不一致；以原生依赖为权威并保留来源差异`,
      });
    }

    const activeClaims =
      project.platform === "github" && item.nativeBlockedBy.length > 0
        ? item.nativeBlockedBy
        : [...item.nativeBlockedBy, ...item.bodyBlockedBy];

    for (const claim of activeClaims) {
      if (claim.blockerIid === iid) continue;
      if (!rawById.has(claim.blockerIid)) {
        addUnknownBlocker(iid, {
          platform: project.platform,
          projectLocator: project.repo,
          displayNumber: claim.blockerIid,
          reason: "not-loaded",
          evidence: claim.evidence,
        });
        continue;
      }
      const key = `${claim.blockerIid}:${iid}`;
      const existing = blockEdgeByPair.get(key);
      if (!existing || claim.source.startsWith("native-")) {
        blockEdgeByPair.set(key, {
          from: claim.blockerIid,
          to: iid,
          kind: "blocks",
          directional: true,
          source: claim.source,
          evidence: claim.evidence,
        });
      }
    }
  }

  const parentEdges: StarMapEdgeDto[] = [];
  for (const [childIid, p] of parentMap.entries()) {
    parentEdges.push({
      from: p.parentIid,
      to: childIid,
      kind: "parent",
      directional: true,
      source: p.source,
      evidence: p.evidence,
    });
  }

  const incomingBlocks = new Map<number, StarMapEdgeDto[]>();
  const outgoingBlocks = new Map<number, StarMapEdgeDto[]>();
  for (const edge of blockEdgeByPair.values()) {
    const inc = incomingBlocks.get(edge.to) ?? [];
    inc.push(edge);
    incomingBlocks.set(edge.to, inc);
    const out = outgoingBlocks.get(edge.from) ?? [];
    out.push(edge);
    outgoingBlocks.set(edge.from, out);
  }

  const incidentRelates = new Map<number, StarMapEdgeDto[]>();
  for (const edge of relatesEdgeByPair.values()) {
    const a = incidentRelates.get(edge.from) ?? [];
    a.push(edge);
    incidentRelates.set(edge.from, a);
    const b = incidentRelates.get(edge.to) ?? [];
    b.push(edge);
    incidentRelates.set(edge.to, b);
  }

  const workflowSet = new Set<string>();
  const tagSet = new Set<string>();
  const issuesById = new Map<number, ResolvedDomainIssue>();

  for (const iid of orderedIids) {
    const item = rawById.get(iid)!;
    if (item.workflowStatus) workflowSet.add(item.workflowStatus);
    for (const t of item.tags) tagSet.add(t);

    const pInfo = parentMap.get(iid) ?? null;
    const inBlk = (incomingBlocks.get(iid) ?? []).sort((a, b) => a.from - b.from);
    const outBlk = (outgoingBlocks.get(iid) ?? []).sort((a, b) => a.to - b.to);
    const rels = (incidentRelates.get(iid) ?? []).sort((a, b) => (a.from - b.from) || (a.to - b.to));

    const openBlockerIids = item.status === "closed" ? [] : inBlk
      .map((e) => e.from)
      .filter((fromId) => rawById.get(fromId)?.status === "open");
    const openBlockingIids = item.status === "closed" ? [] : outBlk
      .map((e) => e.to)
      .filter((toId) => rawById.get(toId)?.status === "open");

    const mergedUnknownBlockers: UnresolvedLocator[] = [];
    for (const loc of [...(item.unknownBlockers ?? []), ...(extraUnknownBlockers.get(iid) ?? [])]) {
      if (
        !mergedUnknownBlockers.some(
          (x) => x.displayNumber === loc.displayNumber && x.projectLocator === loc.projectLocator,
        )
      ) {
        mergedUnknownBlockers.push(loc);
      }
    }

    issuesById.set(iid, {
      input: item,
      wayfinderKind: deriveWayfinderKind(item.tags),
      triageLabels: deriveTriageLabels(item.tags),
      parentIid: pInfo?.parentIid ?? null,
      parentSource: pInfo?.source ?? null,
      parentEvidence: pInfo?.evidence ?? null,
      childIids: (childrenMap.get(iid) ?? []).sort((a, b) => a - b),
      depth: depthMap.get(iid) ?? 0,
      blockedByEdges: inBlk,
      blocksEdges: outBlk,
      relatesEdges: rels,
      openBlockerIids,
      openBlockingIids,
      unknownBlockers: mergedUnknownBlockers,
      unknownBlocks: [...(item.unknownBlocks ?? [])],
      unknownRelates: [...(item.unknownRelates ?? [])],
      conflicts: perIssueConflicts.get(iid) ?? [],
    });
  }

  const availableTags = [...tagSet].sort((a, b) => a.localeCompare(b));
  const dynamicWayfinder = availableTags.filter(
    (t) => t.startsWith("wayfinder:") && !(PRESET_WAYFINDER_ORDER as readonly string[]).includes(t),
  );
  const presetWayfinderTags = [...PRESET_WAYFINDER_ORDER, ...dynamicWayfinder];

  const allEdges: StarMapEdgeDto[] = [
    ...parentEdges.sort((a, b) => a.from - b.from || a.to - b.to),
    ...[...blockEdgeByPair.values()].sort((a, b) => a.from - b.from || a.to - b.to),
    ...[...relatesEdgeByPair.values()].sort((a, b) => a.from - b.from || a.to - b.to),
  ];

  return {
    platform: project.platform,
    repo: project.repo,
    issuesById,
    orderedIids,
    rootIids,
    allEdges,
    hasNativeWorkflow: workflowSet.size > 0,
    availableWorkflows: [...workflowSet].sort((a, b) => a.localeCompare(b)),
    availableTags,
    presetWayfinderTags,
    diagnostics,
  };
}

type SelectedFilter = NormalizedSharedFilter & Pick<SharedIssueFilterInput, "aiReady" | "risk">;

/** 边界筛选参数归一化与校验：默认 status="open"、tagMatch="any"（OR）。 */
export function parseSharedFilterInput(
  raw: SharedIssueFilterInput | Record<string, unknown> = {},
): SelectedFilter {
  const q = typeof raw.q === "string" ? raw.q.trim() : "";
  const rawStatus = raw.status === undefined || raw.status === "" ? "open" : raw.status;
  if (rawStatus !== "open" && rawStatus !== "closed" && rawStatus !== "all") {
    throw new DomainValidationError(`非法 status 参数: ${String(rawStatus)}（仅支持 open | closed | all）`);
  }

  const rawTagMatch = raw.tagMatch === undefined || raw.tagMatch === "" ? "any" : raw.tagMatch;
  if (rawTagMatch !== "any" && rawTagMatch !== "all") {
    throw new DomainValidationError(`非法 tagMatch 参数: ${String(rawTagMatch)}（仅支持 any | all）`);
  }

  let tags: string[] = [];
  if (Array.isArray(raw.tags)) {
    tags = [...new Set(raw.tags.map((t) => String(t).trim()).filter(Boolean))];
  } else if (typeof raw.tags === "string" && raw.tags.trim() !== "") {
    tags = [...new Set(raw.tags.split(",").map((t) => t.trim()).filter(Boolean))];
  }

  const untagged =
    raw.untagged === true || raw.untagged === "true" || raw.untagged === "1";
  if (
    raw.untagged !== undefined &&
    typeof raw.untagged !== "boolean" &&
    raw.untagged !== "true" &&
    raw.untagged !== "false" &&
    raw.untagged !== "1" &&
    raw.untagged !== "0" &&
    raw.untagged !== ""
  ) {
    throw new DomainValidationError(`非法 untagged 参数: ${String(raw.untagged)}`);
  }

  const workflow =
    typeof raw.workflow === "string" && raw.workflow.trim() !== "" && raw.workflow !== "all"
      ? raw.workflow.trim()
      : null;
  const owner =
    typeof raw.owner === "string" && raw.owner.trim() !== "" && raw.owner !== "all"
      ? raw.owner.trim()
      : null;

  const choice = <T extends string>(key: string, allowed: readonly T[]): T => {
    const value = (raw as Record<string, unknown>)[key];
    if (value == null || value === "") return allowed[0];
    if (!allowed.includes(value as T)) throw new DomainValidationError(`非法 ${key} 参数`);
    return value as T;
  };
  const map = String(raw.map || "all");
  if (!/^(all|none|[1-9]\d*)$/.test(map)) throw new DomainValidationError("非法 map 参数");

  return {
    ...(raw.aiReady === true || raw.aiReady === "true" ? { aiReady: true } : {}),
    ...(raw.risk === true || raw.risk === "true" ? { risk: true } : {}),
    type: choice("type", ["all", "map", "research", "prototype", "grilling", "task", "issue"]),
    map,
    blocked: choice("blocked", ["all", "yes", "no", "unknown"]),
    sort: choice("sort", ["updated", "title", "id", "impact"]),
    action: choice("action", ["all", "ready", "impact", "human", "recent", "cycle", "uncertain", "blocked"]),
    scope: choice("scope", ["all", "title"]),
    q,
    status: rawStatus,
    tags,
    tagMatch: rawTagMatch,
    untagged,
    workflow,
    owner,
  };
}

type Decision = NonNullable<BillboardNodeDto["decision"]> & {
  recent: boolean;
};

function normalizeOwner(owner: string): string {
  return !owner || owner === "未分配" ? "none" : owner;
}

function searchHit(input: DomainIssueInput, filter: NormalizedSharedFilter, platform: Platform): BillboardNodeDto["match"] {
  const needle = filter.q.toLowerCase();
  if (!needle) return;
  if (/^#?\d+$/.test(needle)) {
    return input.iid === Number(needle.replace("#", "")) ? { source: "编号", excerpt: "" } : undefined;
  }
  if (/^https?:\/\//i.test(needle)) {
    // A number on another host or in a different repository is never a local match.
    const clean = (link: string) => {
      const path = link.split(/[?#]/)[0].replace(/\/$/, "");
      return platform === "gitlab" ? path.replace(/\/-\/work_items\/(\d+)$/, "/-/issues/$1") : path;
    };
    return input.webUrl && clean(input.webUrl) === clean(filter.q) ? { source: "编号", excerpt: "" } : undefined;
  }
  if (input.title.toLowerCase().includes(needle)) return { source: "标题", excerpt: "" };
  if (filter.scope === "title") return;
  if (input.tags.some(tag => tag.toLowerCase().includes(needle))) return { source: "标签", excerpt: "" };
  if (input.owner.toLowerCase().includes(needle)) return { source: "负责人", excerpt: input.owner };
  const index = input.body.toLowerCase().indexOf(needle);
  if (index < 0) return;
  const start = Math.max(0, index - 28);
  const end = index + needle.length + 36;
  return {
    source: "正文",
    excerpt: (start ? "…" : "") + input.body.slice(start, end).replace(/\s+/g, " ") +
      (end < input.body.length ? "…" : ""),
  };
}

function isAction(issue: ResolvedDomainIssue, decision: Decision, action: DecisionView): boolean {
  if (action === "recent") return decision.recent;
  if (issue.input.status !== "open") return false;
  if (action === "impact") return decision.impact > 0;
  if (action === "blocked") return issue.openBlockerIids.length > 0;
  return decision[action];
}

function isAiReady(issue: ResolvedDomainIssue, decision: Decision): boolean {
  return decision.ready && issue.triageLabels.includes("ready-for-agent");
}

function isAtRisk(issue: ResolvedDomainIssue, decision: Decision): boolean {
  return issue.input.status === "open" && issue.wayfinderKind === "map" && (decision.progress?.blocked ?? 0) > 0;
}

// Breadth-first order gives each issue one shortest distance. Keep alternate
// edges for evidence, but never enqueue the same issue twice.
function walkDependencies(
  graph: DomainGraph,
  roots: Iterable<number>,
  before: boolean,
  visit?: (from: number, peer: number, edge: StarMapEdgeDto, fresh: boolean) => void,
  historicalRoot?: number,
) {
  const seen = new Set(roots);
  const root = seen.size === 1 ? seen.values().next().value : undefined;
  let cycle = false;
  for (const id of seen) {
    const issue = graph.issuesById.get(id)!;
    if (id !== historicalRoot && issue.input.status !== "open") continue;
    for (const edge of before ? issue.blockedByEdges : issue.blocksEdges) {
      const peer = before ? edge.from : edge.to;
      if (graph.issuesById.get(peer)?.input.status !== "open") continue;
      if (peer === root) cycle = true;
      visit?.(id, peer, edge, !seen.has(peer));
      seen.add(peer);
    }
  }
  return { seen, cycle };
}

// Compute on all committed issues before filtering. Closed intermediates break an active
// dependency path. A diamond contributes each reachable downstream issue only once.
function projectDecisions(graph: DomainGraph) {
  const decisions = new Map<number, Decision>();
  const items = [...graph.issuesById.values()];
  const latest = items.reduce((t, it) => Math.max(t, Date.parse(it.input.updatedAt ?? "") || 0), 0);
  const overview: NonNullable<BillboardQueryData["overview"]> = {
    open: 0, targets: 0, topBlocker: null,
    actions: { ready: 0, impact: 0, human: 0, recent: 0, cycle: 0, uncertain: 0, blocked: 0 },
    recentAnchor: latest ? new Date(latest).toISOString() : null,
    maps: [],
    owners: [...new Set(items.map(it => normalizeOwner(it.input.owner)))].sort(),
  };
  for (const item of items) {
    const { iid, status, title, updatedAt } = item.input;
    if (status === "open") overview.open++;
    if (item.wayfinderKind === "map") {
      overview.maps.push({ iid, title });
      if (status === "open") overview.targets++;
    }
    const { seen: downstream, cycle } = walkDependencies(graph, [iid], false);
    downstream.delete(iid);
    const human = status === "open" &&
      (item.triageLabels.includes("ready-for-human") || item.wayfinderKind === "grilling");
    const uncertain = !!(item.unknownBlockers.length || item.conflicts.length || item.input.relationsIncomplete);
    const progress = item.childIids.length ? { total: 0, closed: 0, blocked: 0, ready: 0, unknown: 0 } : null;
    const timestamp = Date.parse(updatedAt ?? "");
    decisions.set(iid, {
      relationsIncomplete: Boolean(item.input.relationsIncomplete),
      impact: downstream.size, cycle, human, uncertain, progress, ready: false,
      activity: Number.isFinite(timestamp) ? { iid, updatedAt: new Date(timestamp).toISOString() } : null,
      topBlocker: null, map: null,
      recent: Boolean(latest && updatedAt && Date.parse(updatedAt) >= latest - 7 * 86400000),
    });
    if (downstream.size > (overview.topBlocker?.count ?? 0)) {
      // Only the first few references belong in the summary. Graph carries the full path.
      const direct = new Set(item.openBlockingIids);
      direct.delete(iid);
      const indirect: number[] = [];
      for (const id of downstream) {
        if (!direct.has(id)) indirect.push(id);
        if (indirect.length === 4) break;
      }
      overview.topBlocker = {
        iid, title, count: downstream.size, uncertain, goal: null,
        directCount: direct.size, direct: [...direct].slice(0, 4), indirect,
      };
    }
  }
  items.sort((a, b) => a.depth - b.depth);
  for (const item of items) {
    if (item.parentIid == null) continue;
    const parent = graph.issuesById.get(item.parentIid)!;
    decisions.get(item.input.iid)!.map = parent.wayfinderKind === "map"
      ? item.parentIid : decisions.get(item.parentIid)!.map;
  }
  const top = overview.topBlocker;
  if (top) top.goal = graph.issuesById.get(top.iid)!.wayfinderKind === "map"
    ? top.iid : decisions.get(top.iid)!.map;
  // Count every descendant once by accumulating subtree totals from the leaves.
  let aiReady = 0;
  let atRisk = 0;
  for (const item of items.reverse()) {
    const d = decisions.get(item.input.iid)!;
    const p = d.progress;
    const open = item.input.status === "open";
    d.ready = isIssueReady({
      open,
      uncertain: d.uncertain,
      human: d.human,
      openBlockerCount: item.openBlockerIids.length,
      remainingChildCount: p ? p.total - p.closed : 0,
      isMap: item.wayfinderKind === "map",
      triageLabels: item.triageLabels,
    });
    if (isAiReady(item, d)) aiReady++;
    if (isAtRisk(item, d)) atRisk++;
    for (const action of Object.keys(overview.actions) as DecisionView[]) {
      if (isAction(item, d, action)) overview.actions[action]++;
    }
    if (item.parentIid == null) continue;
    const parent = decisions.get(item.parentIid)!;
    if (!d.activity || !parent.activity) parent.activity = null;
    else if (d.activity.updatedAt > parent.activity.updatedAt) parent.activity = d.activity;
    const rollup = parent.progress!;
    rollup.total += 1 + (p?.total ?? 0);
    rollup.closed += Number(!open) + (p?.closed ?? 0);
    rollup.blocked += Number(open && item.openBlockerIids.length > 0) + (p?.blocked ?? 0);
    rollup.ready += Number(d.ready) + (p?.ready ?? 0);
    rollup.unknown += Number(open && item.unknownBlockers.length > 0) + (p?.unknown ?? 0);
    if (d.impact > (parent.topBlocker?.count ?? 0)) {
      parent.topBlocker = { iid: item.input.iid, title: item.input.title, count: d.impact };
    }
    if (d.topBlocker && d.topBlocker.count > (parent.topBlocker?.count ?? 0)) parent.topBlocker = d.topBlocker;
  }
  return { overview, decisions, aiReady, atRisk };
}

function matchesSharedFilter(
  graph: DomainGraph,
  issue: ResolvedDomainIssue,
  filter: SelectedFilter,
  decision: Decision,
): boolean {
  const { input } = issue;
  if (filter.status !== "all" && input.status !== filter.status) return false;

  if (filter.owner !== null && normalizeOwner(input.owner) !== filter.owner) return false;
  if (filter.type !== "all" && issue.wayfinderKind !== filter.type) return false;
  if (filter.map === "none" && (issue.wayfinderKind === "map" ||
      issue.conflicts.some(diag => diag.kind === "dangling-parent"))) return false;
  if (filter.map !== "all" && filter.map !== String(decision.map ?? "none")) return false;
  if (filter.blocked === "yes" && !issue.openBlockerIids.length) return false;
  if (filter.blocked === "no" && (issue.openBlockerIids.length || decision.uncertain)) return false;
  if (filter.blocked === "unknown" && !decision.uncertain) return false;
  if (filter.action !== "all" && !isAction(issue, decision, filter.action)) return false;
  if (filter.aiReady && !isAiReady(issue, decision)) return false;
  if (filter.risk && !isAtRisk(issue, decision)) return false;

  if (filter.workflow !== null && graph.hasNativeWorkflow) {
    if (input.workflowStatus !== filter.workflow) return false;
  }

  if (filter.untagged) {
    if (input.tags.length > 0) return false;
  } else if (filter.tags.length > 0) {
    const ok =
      filter.tagMatch === "all"
        ? filter.tags.every((t) => input.tags.includes(t))
        : filter.tags.some((t) => input.tags.includes(t));
    if (!ok) return false;
  }

  return true;
}

type FilterInput = SharedIssueFilterInput | Record<string, unknown>;

function selectIssues(graph: DomainGraph, filters: SelectedFilter, index: ReturnType<typeof projectDecisions>) {
  const hitSet = new Set<number>();
  const matches = new Map<number, BillboardNodeDto["match"]>();
  const candidates = /^#?\d+$/.test(filters.q) ? [Number(filters.q.replace("#", ""))] : graph.orderedIids;
  for (const iid of candidates) {
    const resolved = graph.issuesById.get(iid);
    if (!resolved || !matchesSharedFilter(graph, resolved, filters, index.decisions.get(iid)!)) continue;
    if (filters.q) {
      const match = searchHit(resolved.input, filters, graph.platform);
      if (!match) continue;
      matches.set(iid, match);
    }
    hitSet.add(iid);
  }
  return { ...index, filters, hitSet, matches };
}

// A selector lives for one committed graph. Keep just the most recent selection,
// never a collection of user search strings or serialized responses.
export function createIssueSelector(graph: DomainGraph) {
  let index: ReturnType<typeof projectDecisions> | undefined;
  let previous: ReturnType<typeof selectIssues> | undefined;
  let key: string;
  return (raw: FilterInput) => {
    const filters = parseSharedFilterInput(raw);
    const nextKey = JSON.stringify(filters);
    if (!previous || nextKey !== key) {
      index ??= projectDecisions(graph);
      previous = selectIssues(graph, filters, index);
      key = nextKey;
    }
    return previous;
  };
}

/** Billboard 归属层级查询：跨全层级筛选，深层过滤生效时自动保留并展开通向命中子项的祖先路径。 */
export function queryBillboard(
  graph: DomainGraph,
  rawFilter: FilterInput = {},
  select = createIssueSelector(graph),
  options: { portfolio?: boolean } = {},
): BillboardQueryData {
  const { filters, hitSet, matches, overview, decisions } = select(rawFilter);
  const hasDeepFilter = Boolean(
    filters.map !== "all" || filters.type !== "all" || filters.action !== "all" || filters.blocked !== "all" ||
    filters.q !== "" || filters.risk || filters.aiReady ||
      filters.tags.length > 0 ||
      filters.untagged ||
      (filters.workflow !== null && graph.hasNativeWorkflow) ||
      filters.owner !== null,
  );

  const ancestorSet = new Set<number>();
  for (const hitIid of hitSet) {
    let cur = graph.issuesById.get(hitIid)?.parentIid ?? null;
    while (cur !== null) {
      if (hasDeepFilter || hitSet.has(cur)) {
        ancestorSet.add(cur);
      }
      cur = graph.issuesById.get(cur)?.parentIid ?? null;
    }
  }

  const visibleSet = new Set<number>([...hitSet, ...(hasDeepFilter ? ancestorSet : [])]);
  // 若仅按状态过滤（无深层过滤），父事项未命中（如父已关闭而子仍开启）时子事项提升为可见根，绝不丢单。
  const visibleRoots: number[] = [];
  const branches = new Map<number, number[]>();
  for (const iid of visibleSet) {
    const item = graph.issuesById.get(iid)!;
    if (item.parentIid === null || !visibleSet.has(item.parentIid)) visibleRoots.push(iid);
    else {
      if (!branches.has(item.parentIid)) branches.set(item.parentIid, []);
      branches.get(item.parentIid)!.push(iid);
    }
  }
  const matchingIids = [...hitSet].sort((a, b) => a - b);
  const visibleIids = [...visibleSet].sort((a, b) => a - b);

  const byTitle = new Intl.Collator("zh-Hans-CN");
  const order = (a: number, b: number) => {
    const x = graph.issuesById.get(a)!.input;
    const y = graph.issuesById.get(b)!.input;
    if (filters.sort === "id") return a - b;
    if (filters.sort === "title") return byTitle.compare(x.title, y.title) || a - b;
    if (filters.sort === "impact") return decisions.get(b)!.impact - decisions.get(a)!.impact || a - b;
    return (Date.parse(y.updatedAt ?? "") || 0) - (Date.parse(x.updatedAt ?? "") || 0) || a - b;
  };
  // A hit buried in a subtree should lift its ancestor above body-only matches.
  const ranks = new Map<number, number>();
  if (filters.q) for (const iid of hitSet) {
    const source = matches.get(iid)?.source;
    const rank = source === "标题" || source === "编号" ? 0 : source === "正文" ? 2 : 1;
    let id: number | null = iid;
    while (id !== null && (ranks.get(id) ?? 3) > rank) {
      ranks.set(id, rank);
      id = graph.issuesById.get(id)!.parentIid;
    }
  }
  const sortTree = (a: number, b: number) => (ranks.get(a) ?? 3) - (ranks.get(b) ?? 3) || order(a, b);
  visibleRoots.sort(sortTree);
  for (const ids of branches.values()) ids.sort(sortTree);
  const sorted = [...visibleSet].sort((a, b) => {
    if (filters.q && filters.sort === "updated") {
      const primary = (id: number) => Number(["标题", "编号"].includes(matches.get(id)?.source ?? ""));
      return primary(b) - primary(a) || order(a, b);
    }
    return order(a, b);
  });
  const expanded = (iid: number) => hasDeepFilter && ancestorSet.has(iid) && branches.has(iid);
  const maxRows = 300;
  let selected = sorted;
  let rowIndex: BillboardQueryData["rowIndex"];
  if (options.portfolio && sorted.length > maxRows) {
    // Keep the same matches and counters as the project view, but do not serialize all rows.
    const top = overview.topBlocker;
    const priority = top ? [top.iid, top.goal, ...top.direct, ...top.indirect] : [];
    const rows = new Set<number>();
    const include = (id: number | null) => {
      const branch: number[] = [];
      while (id !== null && visibleSet.has(id) && !rows.has(id)) {
        branch.push(id);
        id = graph.issuesById.get(id)!.parentIid;
      }
      for (let i = branch.length - 1; i >= 0 && rows.size < maxRows; i--) rows.add(branch[i]);
    };
    for (const id of priority) include(id);
    for (const id of sorted) {
      if (rows.size >= maxRows) break;
      include(id);
    }
    selected = sorted.filter(id => rows.has(id));
  } else if (rawFilter.rows != null && sorted.length > maxRows) {
    const flat = sorted.filter(id => hitSet.has(id));
    rowIndex = {
      flat,
      branches: [...branches].map(([iid, childIids]) => ({ iid, childIids, autoExpanded: expanded(iid) })),
      goals: overview.maps.filter(({ iid }) => graph.issuesById.get(iid)!.input.status === "open")
        .map(goal => ({ ...goal, decision: decisions.get(goal.iid) })),
    };
    if (rawFilter.rows === "flat") selected = flat.slice(0, maxRows);
    else if (rawFilter.rows === "first") {
      selected = [];
      const pending = [...visibleRoots].reverse();
      while (pending.length && selected.length < maxRows) {
        const iid = pending.pop()!;
        selected.push(iid);
        if (expanded(iid)) {
          const children = branches.get(iid)!;
          for (let i = children.length - 1; i >= 0; --i) pending.push(children[i]);
        }
      }
    } else {
      selected = String(rawFilter.rows).split(",").map(Number);
      if (selected.length > maxRows || selected.some(id => !Number.isSafeInteger(id) || !visibleSet.has(id))) {
        throw new DomainValidationError("列表已变化，请重新查询。");
      }
    }
  }
  const nodes: BillboardNodeDto[] = selected.map(iid => {
    const item = graph.issuesById.get(iid)!;
    const isHit = hitSet.has(iid);
    const { recent: _recent, ...decision } = decisions.get(iid)!;
    if (item.wayfinderKind !== "map") delete decision.activity;
    return {
      decision,
      match: matches.get(iid),
      iid,
      title: item.input.title,
      status: item.input.status,
      workflowStatus: graph.hasNativeWorkflow ? item.input.workflowStatus : null,
      tags: [...item.input.tags],
      wayfinderKind: item.wayfinderKind,
      triageLabels: [...item.triageLabels],
      owner: item.input.owner,
      updatedAt: item.input.updatedAt,
      webUrl: item.input.webUrl,
      parentIid: item.parentIid !== null && visibleSet.has(item.parentIid) ? item.parentIid : null,
      parentSource: item.parentSource,
      childIids: branches.get(iid) ?? [],
      depth: item.depth,
      isHit,
      isAncestorContext: !isHit && ancestorSet.has(iid),
      autoExpanded: expanded(iid),
      openBlockerIids: [...item.openBlockerIids],
      openBlockingIids: [...item.openBlockingIids],
      unknownBlockers: [...item.unknownBlockers],
      conflicts: [...item.conflicts],
    };
  });
  return {
    overview,
    rowIndex,
    filters,
    hasDeepFilter,
    hasNativeWorkflow: graph.hasNativeWorkflow,
    availableWorkflows: [...graph.availableWorkflows],
    availableTags: [...graph.availableTags],
    presetWayfinderTags: [...graph.presetWayfinderTags],
    matchingIids,
    visibleIids,
    rootIids: visibleRoots,
    hiddenCount: graph.orderedIids.length - visibleIids.length,
    totalCount: graph.orderedIids.length,
    nodes,
    diagnostics: [...graph.diagnostics],
  };
}

function projectPath(graph: DomainGraph, iid: number, decisions: Map<number, Decision>) {
  const { impact, cycle } = decisions.get(iid)!;
  const levels = new Map<number, number[]>([[0, [iid]]]);
  const placed = new Set([iid]);
  const actionable: number[] = [];
  const upstream = [iid];
  for (const before of [true, false]) {
    const depths = new Map([[iid, 0]]);
    walkDependencies(graph, [iid], before, (from, peer, _edge, fresh) => {
      if (!fresh) return;
      const depth = depths.get(from)! + (before ? -1 : 1);
      depths.set(peer, depth);
      if (placed.has(peer)) return;
      placed.add(peer);
      if (!levels.has(depth)) levels.set(depth, []);
      levels.get(depth)!.push(peer);
      if (before) upstream.push(peer);
    });
  }
  const unknown: number[] = [], disputed: number[] = [], incomplete: number[] = [], upstreamCycles: number[] = [];
  let unknownCount = 0;
  for (const id of upstream) {
    const item = graph.issuesById.get(id)!;
    const decision = decisions.get(id)!;
    if (item.conflicts.length) disputed.push(id);
    if (item.input.relationsIncomplete) incomplete.push(id);
    if (item.unknownBlockers.length) {
      unknown.push(id);
      unknownCount += item.unknownBlockers.length;
    }
    if (id !== iid && decision.cycle) upstreamCycles.push(id);
    if (id !== iid && !item.openBlockerIids.length && !decision.uncertain) actionable.push(id);
  }
  const parents: number[] = [];
  let parent = graph.issuesById.get(iid)!.parentIid;
  while (parent !== null) {
    if (!placed.has(parent)) parents.push(parent);
    parent = graph.issuesById.get(parent)!.parentIid;
  }
  return {
    iid, tiers: [...levels], parents: parents.reverse(), beforeCount: upstream.length - 1, impact, cycle,
    actionable, unknown, unknownCount, disputed, incomplete, upstreamCycles,
    historical: graph.issuesById.get(iid)!.input.status === "closed",
    noOpenPrerequisite: graph.issuesById.get(iid)!.input.status === "open" && upstream.length === 1 && !decisions.get(iid)!.uncertain,
  };
}

export function issueDecisionFields(item: ResolvedDomainIssue, decision: Decision) {
  const { ready, human, uncertain, cycle, impact, progress } = decision;
  return {
    ready, human, uncertain, cycle, impact, progress,
    relationsIncomplete: Boolean(item.input.relationsIncomplete),
    conflicts: item.conflicts.length ? [...item.conflicts] : undefined,
    unknownBlockers: item.unknownBlockers.length ? [...item.unknownBlockers] : undefined,
  };
}

function starNode(item: ResolvedDomainIssue, decision: Decision, hasNativeWorkflow: boolean): StarMapNodeDto {
  return {
    iid: item.input.iid,
    title: item.input.title,
    status: item.input.status,
    workflowStatus: hasNativeWorkflow ? item.input.workflowStatus : null,
    tags: [...item.input.tags],
    wayfinderKind: item.wayfinderKind,
    triageLabels: [...item.triageLabels],
    isMapDiamond: item.wayfinderKind === "map",
    map: decision.map,
    ...issueDecisionFields(item, decision),
    parentIid: item.parentIid,
    openBlockerIids: [...item.openBlockerIids],
    openBlockingIids: [...item.openBlockingIids],
    unknownBlockerCount: item.unknownBlockers.length,
  };
}

function analysisSupplement(
  graph: DomainGraph, scope: Set<number>, matches: Set<number>, decisions: Map<number, Decision>, center: number,
): ProjectStarMapData["analysis"] {
  const included = new Set(scope);
  if (graph.orderedIids.length <= 500) {
    for (const iid of graph.orderedIids) included.add(iid);
  } else {
    // Keep both directions of every dependency. A partial result retains the original peer ids.
    const nearby = new Set([center]);
    for (const iid of nearby) {
      const item = graph.issuesById.get(iid)!;
      for (const peer of [...item.openBlockerIids, ...item.openBlockingIids, item.parentIid,
        ...item.blockedByEdges.map(e => e.from), ...item.blocksEdges.map(e => e.to)]) {
        if (nearby.size >= 48) break;
        if (peer !== null) nearby.add(peer);
      }
      if (nearby.size >= 48) break;
    }
    for (const iid of nearby) included.add(iid);
  }
  const ids = [...included].sort((a,b) => a - b);
  return {
    partial: included.size < graph.orderedIids.length,
    focusIid: center,
    matchingIids: ids.filter(id => matches.has(id)),
    nodes: ids.filter(id => !scope.has(id))
      .map(id => starNode(graph.issuesById.get(id)!, decisions.get(id)!, graph.hasNativeWorkflow)),
    edges: graph.allEdges.filter(e => included.has(e.from) && included.has(e.to) &&
      (!scope.has(e.from) || !scope.has(e.to))),
  };
}

/** 项目级关系星图查询：与 Billboard 共用完全一致的命中集合，保留金色菱形 wayfinder:map。 */
export function queryProjectStarMap(
  graph: DomainGraph,
  rawFilter: FilterInput = {},
  select = createIssueSelector(graph),
): ProjectStarMapData {
  const { filters, hitSet: matchingSet, decisions, overview } = select(rawFilter);
  const focus = rawFilter.focus === undefined ? null : Number(rawFilter.focus);
  if (focus !== null && (!Number.isSafeInteger(focus) || focus < 1)) throw new DomainValidationError("非法 focus 参数");
  const focusIid = focus && graph.issuesById.has(focus) ? focus : null;
  const compact = !focusIid && String(rawFilter.compact) === "true" && matchingSet.size > 90;
  const groups: ProjectStarMapData["groups"] = compact ? {} : undefined;
  const seeds = focusIid ? new Set([focusIid]) : compact ? new Set<number>() : matchingSet;
  if (groups) {
    const external = new Map<number, Set<number>>();
    for (const iid of matchingSet) {
      const item = graph.issuesById.get(iid)!;
      const goal = item.wayfinderKind === "map" ? iid : decisions.get(iid)!.map ?? 0;
      if (!groups[goal]) {
        groups[goal] = { hits: 0, closed: 0, blocked: 0, unknown: 0, external: [] };
        seeds.add(goal || iid);
        external.set(goal, new Set());
      }
      const group = groups[goal];
      group.hits++;
      if (item.input.status === "closed") group.closed++;
      else {
        if (item.unknownBlockers.length) group.unknown++;
        if (item.openBlockerIids.length) group.blocked++;
        for (const peer of item.openBlockerIids) {
          const owner = graph.issuesById.get(peer)?.wayfinderKind === "map" ? peer : decisions.get(peer)?.map ?? 0;
          if (owner !== goal) external.get(goal)!.add(peer);
        }
      }
    }
    for (const [goal, ids] of external) groups[goal].external = [...ids];
  }
  const scope = new Set(seeds);
  const target = focusIid ?? (matchingSet.size === 1 ? matchingSet.values().next().value : undefined);
  const path = target ? projectPath(graph, target, decisions) : undefined;
  if (path) {
    for (const [, ids] of path.tiers) for (const id of ids) scope.add(id);
  } else if (!compact) {
    for (const before of [true, false]) {
      for (const id of walkDependencies(graph, seeds, before).seen) scope.add(id);
    }
  }
  if (!compact) for (const iid of seeds) {
    const node = graph.issuesById.get(iid)!;
    for (const edge of [...node.blockedByEdges, ...node.blocksEdges, ...node.relatesEdges]) {
      scope.add(edge.from);
      scope.add(edge.to);
    }
    for (const child of node.childIids) scope.add(child);
  }
  if (!compact) for (const iid of scope) {
    const parent = graph.issuesById.get(iid)!.parentIid;
    if (parent !== null) scope.add(parent);
  }
  const matchingIids = [...scope].filter(id => matchingSet.has(id)).sort((a, b) => a - b);
  const nodes: StarMapNodeDto[] = [];
  const contextNodes: StarMapNodeDto[] = [];
  const unknownEndpoints: UnresolvedLocator[] = [];

  for (const iid of [...scope].sort((a, b) => a - b)) {
    const item = graph.issuesById.get(iid)!;
    (matchingSet.has(iid) ? nodes : contextNodes).push(starNode(item, decisions.get(iid)!, graph.hasNativeWorkflow));

    for (const loc of [item.input.unknownParent, ...item.unknownBlockers, ...item.unknownBlocks, ...item.unknownRelates]) {
      if (!loc) continue;
      if (
        !unknownEndpoints.some(
          (x) => x.displayNumber === loc.displayNumber && x.projectLocator === loc.projectLocator,
        )
      ) {
        unknownEndpoints.push(loc);
      }
    }
  }

  const edges: StarMapEdgeDto[] = [];
  const contextEdges: StarMapEdgeDto[] = [];
  for (const edge of graph.allEdges) {
    if (!scope.has(edge.from) || !scope.has(edge.to)) continue;
    (matchingSet.has(edge.from) && matchingSet.has(edge.to) ? edges : contextEdges).push(edge);
  }
  const top = overview.topBlocker?.iid;
  const center = focusIid ?? (top && matchingSet.has(top) ? top : matchingSet.values().next().value) ?? top ?? graph.orderedIids[0];
  const analysis = String(rawFilter.analysis) === "true" && center && scope.size < graph.orderedIids.length
    ? analysisSupplement(graph, scope, matchingSet, decisions, center) : undefined;
  return {
    filters, overview, focusIid, groups, path, analysis,
    totalCount: graph.orderedIids.length,
    matchingCount: matchingSet.size,
    hasNativeWorkflow: graph.hasNativeWorkflow,
    availableWorkflows: [...graph.availableWorkflows],
    availableTags: [...graph.availableTags],
    presetWayfinderTags: [...graph.presetWayfinderTags],
    matchingIids, nodes, edges, contextNodes, contextEdges, unknownEndpoints,
    diagnostics: graph.diagnostics.filter(d => scope.has(d.issueIid)),
  };
}

// Keep all reachable edges, including alternate routes. Only the illustrative
// route needs a predecessor tree. Enumerating all paths can be exponential.
export function queryDependencies(graph: DomainGraph, target: number): IssueReaderQueryData["dependencies"] {
  const edges = new Set<StarMapEdgeDto>();
  const members = new Set([target]);
  const historical = graph.issuesById.get(target)!.input.status === "closed";
  let cycle = false;
  const traverse = (before: boolean) => {
    const seen = new Map<number, number>([[target, target]]);
    let last = target;
    const walk = walkDependencies(graph, [target], before, (iid, peer, edge, fresh) => {
      edges.add(edge);
      if (!fresh) return;
      members.add(peer);
      seen.set(peer, iid);
      last = peer;
    }, target);
    cycle ||= walk.cycle;
    const chain = [last];
    while (last !== target) chain.push(last = seen.get(last)!);
    return { count: historical ? 0 : seen.size - 1, example: before ? chain : chain.reverse() };
  };
  const before = traverse(true);
  const after = traverse(false);
  const incomplete: number[] = [];
  const unknown: IssueReaderQueryData["dependencies"]["unknown"] = [];
  const diagnostics: RelationConflictDiagnostic[] = [];
  for (const iid of members) {
    const item = graph.issuesById.get(iid)!;
    if (item.input.relationsIncomplete) incomplete.push(iid);
    if (iid !== target) {
      diagnostics.push(...item.conflicts);
      for (const locator of item.unknownBlockers) unknown.push({ iid, direction: "blocked by", locator });
    }
    for (const locator of item.unknownBlocks) unknown.push({ iid, direction: "blocks", locator });
  }
  return { before, after, edges: [...edges], diagnostics, incomplete, unknown, cycle };
}

function toNavPeer(
  graph: DomainGraph,
  decisions: Map<number, Decision>,
  target: ResolvedDomainIssue,
  depth: number,
  source: RelationOriginKind,
  evidence: string,
): IssueNavPeerDto {
  return {
    ...issueDecisionFields(target, decisions.get(target.input.iid)!),
    iid: target.input.iid,
    title: target.input.title,
    status: target.input.status,
    workflowStatus: graph.hasNativeWorkflow ? target.input.workflowStatus : null,
    tags: [...target.input.tags],
    wayfinderKind: target.wayfinderKind,
    triageLabels: [...target.triageLabels],
    depth,
    parentIid: target.parentIid,
    openBlockerIids: [...target.openBlockerIids],
    openBlockingIids: [...target.openBlockingIids],
    unknownBlockerCount: target.unknownBlockers.length,
    source,
    evidence,
  };
}

function buildNavGroup(
  peers: IssueNavPeerDto[],
  unknown: UnresolvedLocator[],
  tagFilter: string | null,
): IssueNavGroupDto {
  // 标签计数严格限定在当前关系组全体成员内（修复跨组混算 bug）
  const tagCounts: Record<string, number> = {};
  for (const p of peers) {
    for (const t of p.tags) {
      tagCounts[t] = (tagCounts[t] ?? 0) + 1;
    }
  }
  const filtered = tagFilter ? peers.filter((p) => p.tags.includes(tagFilter)) : peers;
  return {
    total: peers.length + unknown.length,
    open: filtered.filter((p) => p.status === "open"),
    closed: filtered.filter((p) => p.status === "closed"),
    unknown: tagFilter ? [] : [...unknown],
    tagCounts,
  };
}

/** 单张 Issue 顶部导航投影：递归后代树、上游 blocked by、下游 blocks 与无向 relates。 */
export function queryIssueNavigation(
  graph: DomainGraph,
  issueIid: number,
  options: { tag?: string | null } = {},
  decisions = projectDecisions(graph).decisions,
): IssueNavigationDto | null {
  const focus = graph.issuesById.get(issueIid);
  if (!focus) return null;
  const tagFilter = options.tag && options.tag.trim() !== "" ? options.tag.trim() : null;

  const parentResolved =
    focus.parentIid !== null ? (graph.issuesById.get(focus.parentIid) ?? null) : null;
  const parentPeer =
    parentResolved && focus.parentSource
      ? toNavPeer(
          graph,
          decisions,
          parentResolved,
          0,
          focus.parentSource,
          focus.parentEvidence ?? `#${focus.parentIid}`,
        )
      : null;
  const parentConflict =
    focus.conflicts.find((c) => c.kind === "parent-mismatch" || c.kind === "dangling-parent") ??
    null;

  // 1. 递归收集全部后代（保持前序深度遍历与相对层级 depth）
  const descendants: IssueNavPeerDto[] = [];
  const visitedDesc = new Set<number>([issueIid]);
  const walkChildren = (parentId: number, relDepth: number) => {
    const node = graph.issuesById.get(parentId);
    if (!node) return;
    for (const childId of node.childIids) {
      if (visitedDesc.has(childId)) continue;
      visitedDesc.add(childId);
      const child = graph.issuesById.get(childId);
      if (!child) continue;
      descendants.push(
        toNavPeer(
          graph,
          decisions,
          child,
          relDepth,
          child.parentSource ?? "body-part-of",
          child.parentEvidence ?? `Part of #${parentId}`,
        ),
      );
      walkChildren(childId, relDepth + 1);
    }
  };
  walkChildren(issueIid, 1);

  // 2. 上游 blocked by
  const blockedByPeers = focus.blockedByEdges
    .map((e) => {
      const peer = graph.issuesById.get(e.from);
      return peer ? toNavPeer(graph, decisions, peer, 1, e.source, e.evidence) : null;
    })
    .filter((x): x is IssueNavPeerDto => x !== null);

  // 3. 下游 blocks
  const blocksPeers = focus.blocksEdges
    .map((e) => {
      const peer = graph.issuesById.get(e.to);
      return peer ? toNavPeer(graph, decisions, peer, 1, e.source, e.evidence) : null;
    })
    .filter((x): x is IssueNavPeerDto => x !== null);

  // 4. 无向 relates
  const relatesPeers = focus.relatesEdges
    .map((e) => {
      const otherId = e.from === issueIid ? e.to : e.from;
      const peer = graph.issuesById.get(otherId);
      return peer ? toNavPeer(graph, decisions, peer, 1, e.source, e.evidence) : null;
    })
    .filter((x): x is IssueNavPeerDto => x !== null);

  return {
    issueIid,
    parent: parentPeer,
    unknownParent: focus.input.unknownParent,
    parentConflict,
    children: buildNavGroup(descendants, [], tagFilter),
    blockedBy: buildNavGroup(blockedByPeers, focus.unknownBlockers, tagFilter),
    blocks: buildNavGroup(blocksPeers, focus.unknownBlocks, tagFilter),
    relates: buildNavGroup(relatesPeers, focus.unknownRelates, tagFilter),
    diagnostics: [...focus.conflicts],
  };
}

export interface CapabilityContextInput {
  platform: Platform;
  gitlabFreeTier?: boolean;
  hasWritePermission?: boolean | "unknown";
  hasDeletePermission?: boolean | "unknown";
  writebackImplemented?: boolean;
}

/** 四层平台能力矩阵派生（ADR-0002；区分官方有 API、实例套餐支持、当前授权与本软件实现状态）。 */
export function deriveCapabilityMatrix(ctx: CapabilityContextInput): CapabilityMatrix {
  const canWrite = ctx.hasWritePermission ?? "unknown";
  const canDelete = ctx.hasDeletePermission ?? "unknown";
  const impl = ctx.writebackImplemented === true;

  const decl = (
    officialApi: boolean,
    instanceSupported: boolean | "unknown",
    authorized: boolean | "unknown",
    implemented: boolean,
    unsupportedReason: string | null = null,
  ): CapabilityDeclaration => {
    if (!officialApi) {
      return {
        officialApi: false,
        instanceSupported: false,
        authorized: false,
        implemented: false,
        status: "unsupported_by_platform",
        reason: unsupportedReason ?? "平台官方未提供该 API",
      };
    }
    if (instanceSupported === false) {
      return {
        officialApi: true,
        instanceSupported: false,
        authorized,
        implemented: false,
        status: "unsupported_by_plan",
        reason: unsupportedReason ?? "当前实例版本或免费档套餐不支持该原生能力",
      };
    }
    if (authorized === false) {
      return {
        officialApi: true,
        instanceSupported,
        authorized: false,
        implemented,
        status: "forbidden",
        reason: unsupportedReason ?? "当前账号令牌或项目角色无此操作权限",
      };
    }
    if (!implemented) {
      return {
        officialApi: true,
        instanceSupported,
        authorized,
        implemented: false,
        status: "unimplemented",
        reason: "已在架构契约声明，待 U5 Command 写回单元启用",
      };
    }
    if (instanceSupported === "unknown" || authorized === "unknown") {
      return {
        officialApi: true,
        instanceSupported,
        authorized,
        implemented: true,
        status: "unknown",
        reason: "尚未完成当前实例或权限核验",
      };
    }
    return {
      officialApi: true,
      instanceSupported: true,
      authorized: true,
      implemented: true,
      status: "supported",
      reason: null,
    };
  };

  if (ctx.platform === "github") {
    return {
      createIssue: decl(true, true, canWrite, impl),
      editIssue: decl(true, true, canWrite, impl),
      closeReopenIssue: decl(true, true, canWrite, impl),
      deleteIssue: decl(true, true, canDelete, impl, "GitHub GraphQL deleteIssue 需仓库 Admin/Owner 权限"),
      commentCrud: decl(true, true, canWrite, impl),
      labelsAssignees: decl(true, true, canWrite, impl),
      nativeHierarchy: decl(true, true, canWrite, impl),
      nativeBlocking: decl(true, true, canWrite, impl),
      nativeRelates: decl(true, true, canWrite, impl),
      nativeWorkflow: decl(true, "unknown", canWrite, false, "GitHub Issue Statuses 按仓库启用情况动态开放"),
      bodyConventionWriteback: decl(true, true, canWrite, impl),
    };
  }

  const freeTier = ctx.gitlabFreeTier !== false;
  return {
    createIssue: decl(true, true, canWrite, impl),
    editIssue: decl(true, true, canWrite, impl),
    closeReopenIssue: decl(true, true, canWrite, impl),
    deleteIssue: decl(true, true, canDelete, impl, "GitLab DELETE issue 受 Owner/Planner 或创建者权限约束"),
    commentCrud: decl(true, true, canWrite, impl),
    labelsAssignees: decl(true, true, canWrite, impl),
    nativeHierarchy: decl(
      false,
      false,
      false,
      false,
      "GitLab 不支持 Issue 间原生父子，统一使用正文 Part of #<n> 约定",
    ),
    nativeBlocking: decl(
      true,
      !freeTier,
      canWrite,
      impl,
      "当前 GitLab 实例为免费档（plan=default），原生 blocks 链接不可用，统一写入正文 Blocked by 行",
    ),
    nativeRelates: decl(true, true, canWrite, impl),
    nativeWorkflow: decl(
      true,
      !freeTier,
      canWrite,
      false,
      "当前 GitLab 实例免费档 Issue 不含 WorkItemWidgetStatus",
    ),
    bodyConventionWriteback: decl(true, true, canWrite, impl),
  };
}
