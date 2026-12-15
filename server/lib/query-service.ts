// v2 缓存优先 Query 应用服务与系统边界映射（ADR-0001 / ADR-0002）。
// 铁律：Query 只读本地已提交快照并立即返回，绝不在读请求内阻塞等待上游网络。
import type {
  AccessContextRef,
  ApiErrorPayload,
  BillboardQueryData,
  CommentItemDto,
  IssueReaderQueryData,
  NormalizedSharedFilter,
  Platform,
  PortfolioSnapshot,
  ProjectRecord,
  ProjectStarMapData,
  QueryEnvelope,
  RefreshHandle,
  ResourcePermissionState,
  ResourceRefreshState,
  ResourceState,
  UnresolvedLocator,
} from "../../shared/types.ts";
import {
  buildDomainGraph,
  createIssueSelector,
  deriveCapabilityMatrix,
  DomainValidationError,
  issueDecisionFields,
  queryBillboard,
  queryDependencies,
  queryIssueNavigation,
  queryProjectStarMap,
} from "../domain/kernel.ts";
import type { DomainEdgeInput, DomainIssueInput, DomainProjectInput } from "../domain/kernel.ts";
import { errors, ApiError } from "./errors.ts";
import { isPlainObject } from "./parse.ts";
import type { ExternalLink, IssueEntry } from "./model.ts";
import type { ProjectStore } from "./store.ts";
import { normalizeLegacyNotes } from "./partition-store.ts";

// Issue numbers are local to a project. Imported rows can carry a stale URL from a different project.
export function projectIssueUrl(project: ProjectRecord | null, iid: number, recorded?: string): string {
  if (!project?.webUrl || !project.path || !Number.isSafeInteger(iid) || iid < 1) return "";
  try {
    const base = new URL(project.webUrl);
    const path = base.pathname.replace(/\/+$/, "");
    if (!/^https?:$/.test(base.protocol) || base.username || base.password ||
        !decodeURIComponent(path).toLowerCase().endsWith("/" + project.path.toLowerCase())) return "";
    if (project.platform === "gitlab" && recorded === base.origin + path + "/-/work_items/" + iid)
      return recorded;
    const segment = project.platform === "github" ? "/issues/" : "/-/issues/";
    return base.origin + path + segment + iid;
  } catch {
    return "";
  }
}

export function toBoundaryApiError(err: unknown): ApiError {
  if (err instanceof DomainValidationError) {
    return errors.badRequest(err.message);
  }
  if (err instanceof ApiError) {
    return err;
  }
  if (
    err instanceof Error &&
    "status" in err &&
    "code" in err &&
    typeof err.status === "number" &&
    typeof err.code === "string"
  ) {
    const retryable = "retryable" in err && typeof err.retryable === "boolean" ? err.retryable : false;
    return new ApiError(err.status, err.code, err.message, null, retryable);
  }
  throw err;
}

function normalizeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host.toLowerCase();
  } catch {
    return baseUrl.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  }
}

export function buildAccessContextRef(params: {
  backendId: string;
  platform: Platform;
  baseUrl: string;
  principalId: string | number | null;
  authGeneration?: number;
}): AccessContextRef {
  return {
    bindingId: params.backendId,
    platform: params.platform,
    host: normalizeHost(params.baseUrl),
    principalId: params.principalId != null ? String(params.principalId) : null,
    authGeneration: params.authGeneration ?? 1,
  };
}

function classifyExternalLinks(
  platform: Platform,
  links: readonly ExternalLink[],
): {
  unknownParent?: UnresolvedLocator;
  unknownBlockers: UnresolvedLocator[];
  unknownBlocks: UnresolvedLocator[];
  unknownRelates: UnresolvedLocator[];
} {
  let unknownParent: UnresolvedLocator | undefined;
  const unknownBlockers: UnresolvedLocator[] = [];
  const unknownBlocks: UnresolvedLocator[] = [];
  const unknownRelates: UnresolvedLocator[] = [];

  for (const link of links) {
    if (link.state === "closed" && link.kind !== "native-parent") continue;
    const displayNumber = Number(link.number ?? link.iid ?? 0);
    if (!Number.isSafeInteger(displayNumber) || displayNumber <= 0) continue;
    const projectLocator =
      link.repoUrl ?? (link.projectId != null ? String(link.projectId) : "external");
    const webUrl = link.htmlUrl ?? link.sourceUrl ?? null;

    if (platform === "github") {
      if (link.kind === "native-parent") {
        unknownParent = {
          platform, projectLocator: projectLocator || "unknown", displayNumber, webUrl,
          reason: link.repoUrl ? "cross-project" : "unknown",
          evidence: `GitHub 原生父事项 ${projectLocator || "未知仓库"}#${displayNumber} 未收录`,
        };
      } else if (link.kind === "blocked-by") {
        unknownBlockers.push({
          platform,
          projectLocator,
          displayNumber,
          webUrl,
          reason: "cross-project",
          evidence: `GitHub 跨仓库阻塞 ${projectLocator}#${displayNumber}`,
        });
      } else if (link.kind === "blocking") {
        unknownBlocks.push({
          platform,
          projectLocator,
          displayNumber,
          webUrl,
          reason: "cross-project",
          evidence: `GitHub 跨仓库下游 ${projectLocator}#${displayNumber}`,
        });
      }
    } else {
      const lt = link.linkType ?? "relates_to";
      if (lt === "is_blocked_by" || lt === "blocked_by") {
        unknownBlockers.push({
          platform,
          projectLocator,
          displayNumber,
          webUrl,
          reason: "cross-project",
          evidence: `GitLab 跨项目阻塞 ${projectLocator}#${displayNumber}`,
        });
      } else if (lt === "blocks") {
        unknownBlocks.push({
          platform,
          projectLocator,
          displayNumber,
          webUrl,
          reason: "cross-project",
          evidence: `GitLab 跨项目下游 ${projectLocator}#${displayNumber}`,
        });
      } else {
        unknownRelates.push({
          platform,
          projectLocator,
          displayNumber,
          webUrl,
          reason: "cross-project",
          evidence: `GitLab 跨项目关联 ${projectLocator}#${displayNumber}`,
        });
      }
    }
  }

  return { unknownParent, unknownBlockers, unknownBlocks, unknownRelates };
}

/** 将 ProjectStore 已提交快照无损映射为纯领域输入。 */
export function fromProjectStore(
  store: ProjectStore,
  project: ProjectRecord | null,
  platform: Platform,
): DomainProjectInput {
  const entries = store.issues().filter((entry) => Number.isSafeInteger(entry.iid) && entry.iid > 0);
  const entryById = new Map<number, IssueEntry>(entries.map((e) => [e.iid, e]));
  const edges: DomainEdgeInput[] = [];

  // 反推 nativeChildren -> nativeParent（防止父项已采 sub-issues 而子项尚未单独回填 nativeParent）
  const inferredNativeParent = new Map<number, number>();
  for (const entry of entries) {
    for (const childIid of entry.nativeChildren ?? []) {
      if (entryById.has(childIid) && !inferredNativeParent.has(childIid)) {
        inferredNativeParent.set(childIid, entry.iid);
      }
    }
  }

  for (const [a, b] of store.relatesPairs()) {
    if (entryById.has(a) && entryById.has(b)) {
      edges.push({
        from: a,
        to: b,
        kind: "relates",
        source: "native-links",
        evidence:
          platform === "github"
            ? "GitHub 原生关联（relates）"
            : "GitLab 原生关联（relates_to）",
      });
    }
  }

  const domainIssues: DomainIssueInput[] = entries.map((entry) => {
    const nativeBlockedBy: DomainIssueInput["nativeBlockedBy"] = [];
    const unknownFromTypedLinks: UnresolvedLocator[] = [];
    const unknownBlocksFromTypedLinks: UnresolvedLocator[] = [];

    for (const link of entry.nativeLinks ?? []) {
      if (link.linkType === "is_blocked_by" || link.linkType === "blocked_by") {
        const ev =
          platform === "github"
            ? `GitHub 原生依赖 blocked by #${link.iid}`
            : `GitLab 原生阻塞 blocked by #${link.iid}`;
        if (entryById.has(link.iid)) {
          nativeBlockedBy.push({
            blockerIid: link.iid,
            source: platform === "github" ? "native-dependencies" : "native-links",
            evidence: ev,
          });
        } else {
          unknownFromTypedLinks.push({
            platform,
            projectLocator: project?.path ?? store.projectId,
            displayNumber: link.iid,
            reason: "not-loaded",
            evidence: ev,
          });
        }
      } else if (link.linkType === "blocks") {
        const ev =
          platform === "github"
            ? `GitHub 原生依赖 #${entry.iid} blocks #${link.iid}`
            : `GitLab 原生阻塞 #${entry.iid} blocks #${link.iid}`;
        if (entryById.has(link.iid)) {
          edges.push({
            from: entry.iid,
            to: link.iid,
            kind: "blocks",
            source: platform === "github" ? "native-dependencies" : "native-links",
            evidence: ev,
          });
        } else {
          unknownBlocksFromTypedLinks.push({
            platform,
            projectLocator: project?.path ?? store.projectId,
            displayNumber: link.iid,
            reason: "not-loaded",
            evidence: ev,
          });
        }
      }
    }

    const ext = classifyExternalLinks(platform, entry.externalLinks ?? []);
    const nativeParent = entry.nativeParent ?? inferredNativeParent.get(entry.iid) ?? null;
    const webUrl = projectIssueUrl(project, entry.iid, entry.webUrl);
    const line = entry.blockers?.length ? entry.description?.match(/^Blocked by[^\r\n]*/m)?.[0] : undefined;
    const mentioned = new Set(Array.from(line?.matchAll(/#(\d+)/g) ?? [], hit => Number(hit[1])));
    const evidence = (id: number) => `#${entry.iid} 正文 ${mentioned.has(id) ? line : "Blocked by #" + id}`;

    return {
      iid: entry.iid,
      relationsIncomplete: !!entry.linksError || !entry.linksFetchedAtKey || entry.linksFetchedAtKey !== entry.updatedAt,
      title: entry.title,
      status: entry.state === "closed" ? "closed" : "open",
      workflowStatus: entry.workflowStatus ?? null,
      tags: [...entry.labels],
      owner: entry.assignee ?? "",
      body: entry.description ?? "",
      updatedAt: entry.updatedAt ?? null,
      createdAt: entry.createdAt ?? null,
      webUrl,
      nativeParentIid: nativeParent,
      unknownParent: ext.unknownParent,
      nativeParentEvidence:
        nativeParent !== null ? `GitHub 原生 sub-issues 父事项 #${nativeParent}` : null,
      bodyPartOfIid: entry.mapIid,
      nativeBlockedBy,
      bodyBlockedBy: (entry.blockers ?? [])
        .filter((blockerIid) => entryById.has(blockerIid))
        .map((blockerIid) => ({
          blockerIid,
          source: "body-blocked-by" as const,
          evidence: evidence(blockerIid),
        })),
      unknownBlockers: [
        ...ext.unknownBlockers,
        ...unknownFromTypedLinks,
        ...(entry.blockers ?? [])
          .filter((blockerIid) => !entryById.has(blockerIid))
          .map((blockerIid) => ({
            platform,
            projectLocator: project?.path ?? store.projectId,
            displayNumber: blockerIid,
            reason: "not-loaded" as const,
            evidence: evidence(blockerIid) + "（未收录 / 状态未知）",
          })),
      ],
      unknownBlocks: [...ext.unknownBlocks, ...unknownBlocksFromTypedLinks],
      unknownRelates: ext.unknownRelates,
    };
  });

  return {
    platform,
    repo: project?.path ?? store.projectId,
    issues: domainIssues,
    edges,
  };
}

export function deriveSnapshotResourceState(
  store: ProjectStore,
  options: { authExpired?: boolean; inflight?: boolean } = {},
): ResourceState {
  const hasSnapshot = store.syncCount > 0 || store.issueCount > 0;
  const syncState = store.data.syncState;
  const lastErr = store.data.lastError;

  let permissionState: ResourcePermissionState = "verified";
  if (options.authExpired) permissionState = "auth-expired";
  else if (syncState === "forbidden") permissionState = "forbidden";
  else if (syncState === "offline") permissionState = "offline-unknown";
  else if (!hasSnapshot) permissionState = "unverified";

  let refreshState: ResourceRefreshState = "idle";
  let deferredReason: string | null = null;
  if (options.inflight) refreshState = "refreshing";
  else if (syncState === "offline") {
    refreshState = "offline";
    deferredReason = lastErr?.message ?? "当前离线，展示最近一次已提交缓存";
  } else if (lastErr?.code === "RATE_LIMITED") {
    refreshState = "deferred";
    deferredReason = lastErr.message;
  } else if (lastErr) {
    refreshState = "error";
  }

  const errorPayload: ApiErrorPayload | null = lastErr
    ? { code: lastErr.code, message: lastErr.message }
    : null;

  return {
    available: hasSnapshot,
    coverage: hasSnapshot ? (lastErr ? "partial" : "complete") : "none",
    lastCheckedAt: store.lastSuccessAt,
    lastChangedAt: store.lastSuccessAt,
    lastTraversalCompleteAt: store.syncCount > 0 ? store.lastSuccessAt : null,
    refreshState,
    permissionState,
    deferredReason,
    error: errorPayload,
  };
}

/** 详情子资源（评论 + 单点关系）后台异步合并刷新器：相同 projectId:iid 只保留一份在途任务。 */
export class IssueSubresourceRefresher {
  private inflight = new Map<
    string,
    { handleId: string; enqueuedAt: string; promise: Promise<void>; resources: RefreshHandle["resources"] }
  >();
  private seq = 1;

  async waitForRefresh(projectId: string, iid: number): Promise<void> {
    await this.inflight.get(`${projectId}:${iid}`)?.promise;
  }

  isInflight(projectId: string, iid: number): RefreshHandle | null {
    const cur = this.inflight.get(`${projectId}:${iid}`);
    if (!cur) return null;
    return {
      handleId: cur.handleId,
      resources: cur.resources,
      status: "shared-inflight",
      enqueuedAt: cur.enqueuedAt,
    };
  }

  enqueueIfNeeded(params: {
    projectId: string;
    iid: number;
    needsNotes: boolean;
    needsLinks: boolean;
    runRefresh: () => Promise<void>;
    onError?: (error: unknown) => void;
  }): RefreshHandle | null {
    const key = `${params.projectId}:${params.iid}`;
    const existing = this.isInflight(params.projectId, params.iid);
    if (existing) return existing;
    if (!params.needsNotes && !params.needsLinks) return null;
    const resources: NonNullable<RefreshHandle["resources"]> = [];
    if (params.needsNotes) resources.push("comments");
    if (params.needsLinks) resources.push("relations");
    const handleId = `refresh:${key}:${this.seq++}`;
    const enqueuedAt = new Date().toISOString();
    const promise = Promise.resolve()
      .then(() => params.runRefresh())
      .catch((error: unknown) => {
        params.onError?.(error);
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, { handleId, enqueuedAt, promise, resources });
    return {
      handleId,
      status: "queued",
      resources,
      enqueuedAt,
    };
  }
}

const projections = new WeakMap<ProjectStore, {
  key: string;
  snapshot: ProjectStore["data"];
  graph: ReturnType<typeof buildDomainGraph>;
  select: ReturnType<typeof createIssueSelector>;
}>();

export function projectQueries(store: ProjectStore, project: ProjectRecord | null, platform: Platform,
  access: AccessContextRef = store.accessContext) {
  const key = JSON.stringify([access, platform, store.projectId, project?.path, project?.webUrl,
    store.commitSerial, store.revision, store.lastSuccessAt]);
  const cached = projections.get(store);
  if (cached && !store.dirty && cached.key === key && cached.snapshot === store.data) return cached;
  const graph = buildDomainGraph(fromProjectStore(store, project, platform));
  const result = { graph, select: createIssueSelector(graph), key, snapshot: store.data };
  if (!store.dirty) projections.set(store, result);
  return result;
}

export function portfolioResourceState(store: ProjectStore, project: ProjectRecord): ResourceState {
  const resourceState = deriveSnapshotResourceState(store);
  const verified = project.membership && project.issueAccess === "readable" && store.syncCount > 0;
  const available = verified && resourceState.permissionState === "verified" && resourceState.coverage === "complete";
  if (!available) {
    resourceState.available = false;
    if (!verified) {
      resourceState.permissionState = "unverified";
      resourceState.coverage = "none";
      resourceState.deferredReason = project.issueAccess !== "readable" ? "需重新核验仓库读取权限" : "等待首次同步完成";
    }
  }
  return resourceState;
}

export function portfolioSnapshot(
  store: ProjectStore, project: ProjectRecord, access: AccessContextRef, filters: NormalizedSharedFilter,
): PortfolioSnapshot {
  const resourceState = portfolioResourceState(store, project);
  const { available } = resourceState;
  const projection = available ? projectQueries(store, project, access.platform, access) : null;
  const graph = projection?.graph ?? buildDomainGraph({ platform: access.platform, repo: project.path, issues: [], edges: [] });
  const select = projection?.select ?? createIssueSelector(graph);
  const { aiReady, atRisk } = select(filters);
  const { nodes, visibleIids, matchingIids, rootIids, availableTags, availableWorkflows, totalCount, overview } =
    queryBillboard(graph, filters, select, { portfolio: true });
  return {
    projectId: store.projectId, path: project.path, name: project.path.split("/").at(-1) || project.name,
    platform: access.platform, available, truncated: nodes.length < visibleIids.length, aiReady, atRisk,
    nodes, matchingIids, rootIids, availableTags, availableWorkflows, totalCount, overview: overview!,
    revision: store.revision, commitSerial: store.commitSerial, syncedAt: store.lastSuccessAt,
    resourceState,
  };
}

export function executeBillboardQuery(params: {
  store: ProjectStore;
  project: ProjectRecord | null;
  platform: Platform;
  accessContext: AccessContextRef;
  serviceEpoch: number;
  rawQuery: Record<string, string>;
}): QueryEnvelope<BillboardQueryData> {
  const { graph, select } = projectQueries(params.store, params.project, params.platform, params.accessContext);
  const data = { ...queryBillboard(graph, params.rawQuery, select), projectId: params.store.projectId };
  const resourceState = deriveSnapshotResourceState(params.store);
  const resourceKey = `project:${params.store.projectId}:billboard:${JSON.stringify([data.filters, params.rawQuery.rows])}`;

  return {
    contractVersion: "v2",
    accessContext: params.accessContext,
    serviceEpoch: params.serviceEpoch,
    commitSerial: params.store.commitSerial,
    revision: params.store.revision,
    resourceKey,
    resourceState,
    refreshHandle: null,
    data,
  };
}

export function executeProjectStarMapQuery(params: {
  store: ProjectStore;
  project: ProjectRecord | null;
  platform: Platform;
  accessContext: AccessContextRef;
  serviceEpoch: number;
  rawQuery: Record<string, string>;
}): QueryEnvelope<ProjectStarMapData> {
  const { graph, select } = projectQueries(params.store, params.project, params.platform, params.accessContext);
  const data = { ...queryProjectStarMap(graph, params.rawQuery, select), projectId: params.store.projectId };
  const resourceState = deriveSnapshotResourceState(params.store);
  const resourceKey = `project:${params.store.projectId}:star-map:${JSON.stringify([data.filters, data.focusIid, !!data.groups])}`
    + (data.analysis ? ":analysis" : "");

  return {
    contractVersion: "v2",
    accessContext: params.accessContext,
    serviceEpoch: params.serviceEpoch,
    commitSerial: params.store.commitSerial,
    revision: params.store.revision,
    resourceKey,
    resourceState,
    refreshHandle: null,
    data,
  };
}

export function executeIssueReaderQuery(params: {
  store: ProjectStore;
  project: ProjectRecord | null;
  platform: Platform;
  accessContext: AccessContextRef;
  serviceEpoch: number;
  iid: number;
  navTag?: string | null;
  refreshHandle: RefreshHandle | null;
}): QueryEnvelope<IssueReaderQueryData> | null {
  const entry = params.store.issue(params.iid);
  if (!entry) return null;

  const { graph, select } = projectQueries(params.store, params.project, params.platform, params.accessContext);
  const resolved = graph.issuesById.get(params.iid)!;
  const { decisions } = select({});
  const navigation = queryIssueNavigation(graph, params.iid, { tag: params.navTag ?? null }, decisions)!;
  const baseState = deriveSnapshotResourceState(params.store);

  const notesFresh = entry.notes !== null && entry.notesFetchedAtKey === entry.updatedAt;
  const notesAvailable = entry.notes !== null;
  const linksFresh = entry.linksFetchedAtKey === entry.updatedAt;

  const bodyState: ResourceState = {
    ...baseState,
    available: true,
    coverage: "complete",
    lastChangedAt: entry.updatedAt ?? baseState.lastChangedAt,
  };

  const commentsError = entry.notesError ?? null;
  const commentsState: ResourceState = {
    available: notesAvailable,
    coverage: notesFresh && !commentsError ? "complete" : notesAvailable ? "partial" : "none",
    lastCheckedAt: entry.notesCheckedAt ?? null,
    lastChangedAt: entry.notes?.at(-1)?.updatedAt ?? entry.notes?.at(-1)?.createdAt ?? null,
    lastTraversalCompleteAt: notesFresh && !commentsError ? entry.notesCheckedAt ?? null : null,
    refreshState: params.refreshHandle?.resources?.includes("comments")
      ? params.refreshHandle.status === "shared-inflight" ? "refreshing" : "queued"
      : commentsError ? "error" : baseState.refreshState,
    permissionState: commentsError?.code === "PERMISSION_DENIED" ? "forbidden" : baseState.permissionState,
    deferredReason: baseState.deferredReason,
    error: commentsError,
  };

  const linksError = entry.linksError ?? null;
  const relationsState: ResourceState = {
    available: true,
    coverage: linksFresh && !linksError ? "complete" : "partial",
    lastCheckedAt: entry.linksCheckedAt ?? null,
    lastChangedAt: null,
    lastTraversalCompleteAt: linksFresh && !linksError ? entry.linksCheckedAt ?? null : null,
    refreshState: params.refreshHandle?.resources?.includes("relations")
      ? params.refreshHandle.status === "shared-inflight" ? "refreshing" : "queued"
      : linksError ? "error" : baseState.refreshState,
    permissionState: linksError?.code === "PERMISSION_DENIED" ? "forbidden" : baseState.permissionState,
    deferredReason: baseState.deferredReason,
    error: linksError,
  };

  const comments: CommentItemDto[] = normalizeLegacyNotes(params.iid, entry.notes ?? []);

  const capabilities = deriveCapabilityMatrix({
    platform: params.platform,
    gitlabFreeTier: params.platform === "gitlab",
    hasWritePermission: params.project ? Boolean(params.project.membership) : true,
    hasDeletePermission: params.project ? Boolean(params.project.membership) : "unknown",
    writebackImplemented: true,
  });

  return {
    contractVersion: "v2",
    accessContext: params.accessContext,
    serviceEpoch: params.serviceEpoch,
    commitSerial: params.store.commitSerial,
    revision: params.store.revision,
    resourceKey: `project:${params.store.projectId}:issue:${params.iid}`,
    resourceState: bodyState,
    refreshHandle: params.refreshHandle,
    data: {
      projectId: params.store.projectId,
      issue: {
        ...issueDecisionFields(resolved, decisions.get(params.iid)!),
        projectId: params.store.projectId,
        iid: resolved.input.iid,
        title: resolved.input.title,
        status: resolved.input.status,
        workflowStatus: graph.hasNativeWorkflow ? resolved.input.workflowStatus : null,
        tags: [...resolved.input.tags],
        wayfinderKind: resolved.wayfinderKind,
        triageLabels: [...resolved.triageLabels],
        owner: resolved.input.owner,
        createdAt: resolved.input.createdAt,
        updatedAt: resolved.input.updatedAt,
        body: resolved.input.body,
        webUrl: resolved.input.webUrl,
        openBlockerIids: [...resolved.openBlockerIids],
        openBlockingIids: [...resolved.openBlockingIids],
        unknownBlockers: [...resolved.unknownBlockers],
      },
      comments,
      dependencies: queryDependencies(graph, params.iid),
      commentsCount: entry.notes !== null ? entry.notes.length : entry.notesCount,
      navigation,
      subResources: {
        body: bodyState,
        comments: commentsState,
        relations: relationsState,
      },
      capabilities,
    },
  };
}
