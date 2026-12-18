// 前后端共享的单一类型源：跨 wire 报文形状在此定义一次，server/launcher 与 web-src 都 import 它。
// 只放类型（interface / type alias），零运行时代码——type stripping 运行时直接擦除本模块。

export type Platform = "gitlab" | "github";

export type NonEmptyArray<T> = [T, ...T[]];

export type ConnectionId = string & { readonly __brand: "ConnectionId" };
export type PermitId = string & { readonly __brand: "PermitId" };
export type PortNumber = number & { readonly __brand: "PortNumber" };
export type ProcessId = number & { readonly __brand: "ProcessId" };
export type PositiveIid = number & { readonly __brand: "PositiveIid" };

export type ProjectRef = string | number;

export interface ErrorAction {
  kind?: string;
  label: string;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  retryable?: boolean;
  action?: ErrorAction | null;
}

export interface Identity {
  id: number | string;
  username: string;
  name?: string;
}

export interface BackendInfo {
  accessContext: AccessContextRef;
  backendId: string;
  platform: Platform;
  identityId: string | null;
  identityUsername: string | null;
  projectId?: string;
  source: { platform: Platform; baseUrl: string; apiBase: string; host: string };
  scope: "membership" | "participating-repositories";
  identity: Identity | null;
  auth: {
    status: "ready" | "error" | "unknown";
    provider: string;
    account: string | null;
    expectedIdentity: { id: number | string; username: string } | null;
    error: ApiErrorPayload | null;
  };
  capabilities?: { write: boolean };
  listen: { host: string; port: number };
  /** 后端进程启动时刻与已运行时长：窗口据此区分「接上已在跑的后端」与「刚被启动器拉起」。 */
  startedAt?: string;
  uptimeMs?: number;
}

export interface ConnectionEntry {
  backendId: string;
  platform: Platform;
  host: string;
  identityId: string;
  identityUsername: string;
  port: number;
  productVersion: string | null;
  running: boolean;
  current: boolean;
}

/** GET /api/hub/connections 条目（hub 首屏与反代形态的切换对话框，api-mock §1a）。 */
export interface HubConnectionCard {
  credentialAccount?: string;
  connectionId: string;
  platform: Platform;
  host: string;
  identityId: string;
  identityUsername: string;
  running: boolean;
  lastUsed: boolean;
  autoEnter: boolean;
  credentialState: "cached-verified" | "cached-stale" | "unknown";
  credentialVerifiedAt: string | null;
  directOnly: boolean;
  entry: string | null;
  productVersion: string | null;
  starting?: boolean;
  /** 当前身份本地清单中的有效成员项目（只读定位；空数组不证明清单可信）。 */
  localProjects: Array<{ id: number; path: string }>;
}

export interface HubConnectionsResponse {
  hubVersion: string;
  connections: HubConnectionCard[];
}

export interface HubStartResponse {
  connectionId: string;
  status: "ready" | "starting";
  spawned?: boolean;
  entry: string;
}

export interface HubHealthResponse {
  ok: boolean;
  pid: number;
  port: number | null;
  productVersion: string;
}

export interface HubShutdownResponse {
  ok: boolean;
  stopping: string[];
  refused: { backendId: string; pid: number; port: number }[];
  graceMs?: number;
}

export interface ConnectionsResponse {
  connections: ConnectionEntry[];
}

/** GET /api/project-discovery/progress：冷态成员项目扫描进度（mock ⑧）。 */
export interface DiscoveryProgressResponse {
  progress: {
    state: "scanning";
    pagesDone: number;
    totalPages: number | null;
    found: number;
    startedAt: number;
  } | null;
  budgetMs: number;
}

export type AuthStatus = "ready" | "error" | "unknown";

export interface AuthCheckResponse {
  auth: { status: AuthStatus; provider: string };
  identity: Identity | null;
  error: ApiErrorPayload | null;
}

export type IssueAccess =
  | "unchecked"
  | "readable"
  | "disabled"
  | "unknown"
  | "unavailable-or-unknown";

export type SnapshotSyncState = "idle" | "offline" | "forbidden";

export interface ProjectSnapshot {
  revision: number;
  lastSuccessAt: string | null;
  syncState: SnapshotSyncState;
  stale: boolean;
  forbidden: boolean;
  counts: { total: number };
  lastError: unknown;
}

export interface ProjectRecord {
  id: ProjectRef;
  path: string;
  name: string;
  webUrl: string;
  platform: Platform;
  membership: boolean;
  issueAccess: IssueAccess;
  addedAt?: string;
  /** 最近一次成员核验时间（10 分钟内不重复打 detail）。 */
  membershipCheckedAt?: string;
  snapshot?: ProjectSnapshot;
  firstIssue?: number | null;
}

export interface ProjectsResponse {
  projects: ProjectRecord[];
}

export interface AddProjectResponse {
  project: ProjectRecord;
}

export interface ProjectSelectionResponse {
  project: ProjectRecord;
  membership: true;
  issueAccess: IssueAccess;
  initialSync: "pending" | "done";
}

/** GET /api/project-discovery 候选项：完整路径用于同名项目消歧。 */
export interface DiscoveryItem {
  id: string;
  name: string;
  pathWithNamespace: string;
  membership: boolean;
  issueAccess: "unchecked" | "readable" | "disabled";
}

export interface DiscoveryResponse {
  platform: Platform;
  scope: string;
  query: string;
  items: DiscoveryItem[];
  nextCursor: string | null;
  discoveryState: "complete" | "loading";
  /** 发现缓存（SWR）：cold=首次完整枚举、fresh=命中即最新、stale=先交旧列表后台复验。 */
  cache?: { state: "cold" | "fresh" | "stale"; fetchedAt: string | null; revalidating?: boolean };
}

export interface Note {
  id?: string;
  updatedAt?: string | null;
  author: string;
  createdAt: string;
  body: string;
}

export type RelationKind =
  | "map"
  | "child"
  | "blocked-by"
  | "blocks"
  | "relates"
  | "native-parent"
  | "native-child";

export interface Relation {
  kind: RelationKind;
  iid: number;
  title: string | null;
  state: string | null;
  evidence: string;
  missing?: boolean;
  external?: boolean | null;
  crossProject?: boolean;
  projectId?: string;
  sourceUrl?: string | null;
}

export interface IssueDetail {
  iid: number;
  title: string;
  state: string;
  labels: string[];
  type: string;
  assignee: string | null;
  updatedAt: string | null;
  createdAt?: string | null;
  description: string | null;
  notes: Note[];
  notesCount?: number | null;
  mapIid: number | null;
  nativeParent: number | null;
  nativeChildren: number[];
  relations: Relation[];
  sourceUrl: string;
  project: { id: ProjectRef; path: string; name: string; platform: Platform } | null;
}

export interface IssueDetailResponse {
  issue: IssueDetail;
  syncedAt: string | null;
  revision: number;
}

export interface IssueRow {
  iid: number;
  title: string;
  state: string;
  labels: string[];
  type: string;
  isMap: boolean;
  assignee: string | null;
  mapIid: number | null;
  mapTitle: string | null;
  updatedAt: string | null;
  notesCount?: number | null;
  openBlockers: number;
  uncertain?: boolean;
}

export interface IssuesResponse {
  total: number;
  knownTotal: number;
  offset?: number;
  limit?: number;
  complete?: boolean;
  matchingIids: number[];
  facets: { owners: string[]; tags: string[] };
  items: IssueRow[];
  syncedAt?: string | null;
  syncState?: SnapshotSyncState;
  lastError?: unknown;
}

export interface MapEntry {
  iid: number;
  title: string;
  state: string;
}

export interface MapsResponse {
  maps: MapEntry[];
}

export interface GraphNode {
  iid: number;
  title: string;
  state: string;
  mapIid: number | null;
  external?: boolean;
}

export interface GraphEdge {
  from: number;
  to: number;
  kind: "blocks" | "relates";
}

/** 快照优先（api-mock §6a）：图端点即返本地快照，过期 links 的补齐状态。
 * staleIids 有界（超界截断并置 truncated），reconciling 表示后台补齐进行中。 */
export interface GraphLinksInfo {
  staleCount: number;
  staleIids: number[];
  truncated: boolean;
  reconciling: boolean;
}

export interface GraphResponse {
  project: { path: string; name: string; webUrl: string } | null;
  snapshot: { revision: number; lastSuccessAt: string | null; syncState: SnapshotSyncState };
  scope?: {
    complete?: boolean;
    shownNodes?: number;
    unresolved?: { iid: number; reason: string }[];
    externalRelations?: { projectId: string; iid: number; title: string | null }[];
  };
  focus: { iid: number; title: string; state: string; isMap: boolean; mapIid: number | null };
  nodes: GraphNode[];
  edges: GraphEdge[];
  links?: GraphLinksInfo;
}

export interface SyncChanges {
  added: number[];
  updated: number[];
  removed: number[];
  stateChanges: { iid: number; from: string; to: string }[];
  linksAdded: [number, number][];
  linksRemoved: [number, number][];
}

export interface SyncResponse {
  revision: number;
  lastSuccessAt: string | null;
  full?: boolean;
  requests?: unknown;
  summary: { total: number } & Record<string, unknown>;
  changes: SyncChanges;
}

export interface SynclogResponse {
  entries: unknown[];
}

export type IssueQueryParams = Record<string, string | number | undefined>;

// ─────────────────────────────────────────────────────────────────────────────
// v2 正式实施契约类型（ADR-0001 / ADR-0002；纯类型声明，编译期擦除零运行时代码）
// ─────────────────────────────────────────────────────────────────────────────

export type PrimaryIssueStatus = "open" | "closed";

export type WayfinderTicketKind =
  | "map"
  | "research"
  | "prototype"
  | "grilling"
  | "task"
  | "issue";

export type TriageRoleLabel =
  | "needs-triage"
  | "needs-info"
  | "ready-for-agent"
  | "ready-for-human"
  | "wontfix";

export interface AccessContextRef {
  bindingId: string;
  platform: Platform;
  host: string;
  principalId: string | null;
  authGeneration: number;
}

export interface RemoteRef {
  platform: Platform;
  host: string;
  projectKey: string;
  kind: "issue" | "comment";
  stableId: string;
  displayNumber?: number;
  webUrl?: string;
}

export interface UnresolvedLocator {
  platform: Platform;
  host?: string;
  projectLocator: string;
  displayNumber: number;
  webUrl?: string | null;
  reason: "cross-project" | "not-loaded" | "inaccessible" | "unknown";
  evidence: string;
}

export type RelationOriginKind =
  | "native-sub-issues"
  | "native-dependencies"
  | "native-links"
  | "body-part-of"
  | "body-blocked-by"
  | "fixture-canonical";

export interface RelationConflictDiagnostic {
  issueIid: number;
  kind:
    | "parent-mismatch"
    | "blocking-source-divergence"
    | "parent-cycle-ignored"
    | "dangling-parent";
  nativeTargets: number[];
  bodyTargets: number[];
  message: string;
}

export type ResourceCoverage = "complete" | "partial" | "bounded" | "none";

export type ResourceRefreshState =
  | "idle"
  | "queued"
  | "refreshing"
  | "deferred"
  | "offline"
  | "error";

export type ResourcePermissionState =
  | "verified"
  | "unverified"
  | "offline-unknown"
  | "auth-expired"
  | "forbidden";

export interface ResourceState {
  available: boolean;
  coverage: ResourceCoverage;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  lastTraversalCompleteAt: string | null;
  refreshState: ResourceRefreshState;
  permissionState: ResourcePermissionState;
  deferredReason: string | null;
  error: ApiErrorPayload | null;
}

export interface RefreshHandle {
  resources?: ("comments" | "relations")[];
  handleId: string;
  status: "queued" | "shared-inflight" | "idle" | "deferred";
  enqueuedAt: string | null;
}

export interface QueryEnvelope<T> {
  commitSerial?: number;
  contractVersion: "v2";
  accessContext: AccessContextRef;
  serviceEpoch: number;
  revision: number;
  resourceKey: string;
  resourceState: ResourceState;
  refreshHandle: RefreshHandle | null;
  data: T & { projectId: string };
}

export type DecisionView = "ready" | "impact" | "human" | "recent" | "cycle" | "uncertain" | "blocked";

export interface SharedIssueFilterInput {
  aiReady?: boolean;
  risk?: boolean;
  focus?: number;
  rows?: "first" | "flat" | number[];
  compact?: boolean;
  analysis?: boolean;
  type?: string;
  map?: string;
  blocked?: string;
  sort?: string;
  action?: string;
  scope?: string;
  q?: string;
  status?: "open" | "closed" | "all";
  tags?: string[];
  tagMatch?: "any" | "all";
  untagged?: boolean;
  workflow?: string | null;
  owner?: string | null;
}

export interface NormalizedSharedFilter {
  type: WayfinderTicketKind | "all";
  map: string;
  blocked: "yes" | "no" | "all" | "unknown";
  sort: "updated" | "title" | "id" | "impact";
  action: DecisionView | "all";
  scope: "all" | "title";
  q: string;
  status: "open" | "closed" | "all";
  tags: string[];
  tagMatch: "any" | "all";
  untagged: boolean;
  workflow: string | null;
  owner: string | null;
}

export interface BillboardNodeDto {
  decision?: {
    relationsIncomplete?: boolean;
    impact: number;
    cycle: boolean;
    uncertain: boolean;
    ready: boolean;
    human: boolean;
    progress: { total: number; closed: number; blocked: number; ready: number; unknown: number } | null;
    /** Latest known update across the goal and all descendants. Null if dates are incomplete. */
    activity?: { iid: number; updatedAt: string } | null;
    topBlocker: { iid: number; title: string; count: number } | null;
    map: number | null;
  };
  match?: {
    source: "编号" | "标题" | "正文" | "标签" | "负责人";
    excerpt: string;
  };
  iid: number;
  title: string;
  status: PrimaryIssueStatus;
  workflowStatus: string | null;
  tags: string[];
  wayfinderKind: WayfinderTicketKind;
  triageLabels: TriageRoleLabel[];
  owner: string;
  updatedAt: string | null;
  webUrl: string;
  parentIid: number | null;
  parentSource: RelationOriginKind | null;
  childIids: number[];
  depth: number;
  isHit: boolean;
  isAncestorContext: boolean;
  autoExpanded: boolean;
  openBlockerIids: number[];
  openBlockingIids: number[];
  unknownBlockers: UnresolvedLocator[];
  conflicts: RelationConflictDiagnostic[];
}

export interface BillboardQueryData {
  rowIndex?: {
    flat: number[];
    branches: Pick<BillboardNodeDto, "iid" | "childIids" | "autoExpanded">[];
    goals: Pick<BillboardNodeDto, "iid" | "title" | "decision">[];
  };
  overview?: {
    open: number;
    targets: number;
    actions: Record<DecisionView, number>;
    recentAnchor: string | null;
    maps: { iid: number; title: string }[];
    owners: string[];
    topBlocker: {
      iid: number;
      title: string;
      count: number;
      goal: number | null;
      directCount: number;
      direct: number[];
      indirect: number[];
      uncertain: boolean;
    } | null;
  };
  filters: NormalizedSharedFilter;
  hasDeepFilter: boolean;
  hasNativeWorkflow: boolean;
  availableWorkflows: string[];
  availableTags: string[];
  presetWayfinderTags: string[];
  matchingIids: number[];
  visibleIids: number[];
  rootIids: number[];
  hiddenCount: number;
  totalCount: number;
  nodes: BillboardNodeDto[];
  diagnostics: RelationConflictDiagnostic[];
}

export interface PortfolioSnapshot extends Pick<BillboardQueryData,
  "nodes" | "matchingIids" | "rootIids" | "availableTags" | "availableWorkflows" | "totalCount"> {
  projectId: string;
  path: string;
  name: string;
  platform: Platform;
  overview: NonNullable<BillboardQueryData["overview"]>;
  available: boolean;
  truncated: boolean;
  aiReady: number;
  atRisk: number;
  syncedAt: string | null;
  revision: number;
  commitSerial: number;
  resourceState: ResourceState;
}

export interface PortfolioResponse {
  contractVersion: "v2";
  backendId: string;
  platform: Platform;
  identityId: string;
  accessContext: AccessContextRef;
  serviceEpoch: number;
  projects: PortfolioSnapshot[];
}

export interface IssueDecisionFields {
  ready?: boolean;
  human?: boolean;
  uncertain?: boolean;
  cycle?: boolean;
  impact?: number;
  progress?: NonNullable<BillboardNodeDto["decision"]>["progress"];
  conflicts?: RelationConflictDiagnostic[];
  unknownBlockers?: UnresolvedLocator[];
  relationsIncomplete?: boolean;
}

export interface StarMapNodeDto extends IssueDecisionFields {
  map: number | null;
  relationsIncomplete: boolean;
  iid: number;
  title: string;
  status: PrimaryIssueStatus;
  workflowStatus: string | null;
  tags: string[];
  wayfinderKind: WayfinderTicketKind;
  triageLabels: TriageRoleLabel[];
  isMapDiamond: boolean;
  parentIid: number | null;
  openBlockerIids: number[];
  openBlockingIids: number[];
  unknownBlockerCount: number;
}

export interface StarMapEdgeDto {
  from: number;
  to: number;
  kind: "parent" | "blocks" | "relates";
  directional: boolean;
  source: RelationOriginKind;
  evidence: string;
}

export interface ProjectStarMapData extends Pick<BillboardQueryData,
  "totalCount" | "overview" | "availableTags" | "availableWorkflows" | "presetWayfinderTags"> {
  groups?: Record<number, {
    hits: number;
    external: number[];
    closed: number;
    blocked: number;
    unknown: number;
  }>;
  focusIid: number | null;
  path?: {
    iid: number;
    tiers: [number, number[]][];
    parents: number[];
    beforeCount: number;
    impact: number;
    cycle: boolean;
    actionable: number[];
    disputed: number[];
    unknown: number[];
    unknownCount: number;
    incomplete: number[];
    upstreamCycles: number[];
    historical: boolean;
    noOpenPrerequisite: boolean;
  };
  matchingCount: number;
  /** Supplement nodes and edges already present in the main and context projections. */
  analysis?: {
    partial: boolean;
    focusIid?: number;
    matchingIids: number[];
    nodes: StarMapNodeDto[];
    edges: StarMapEdgeDto[];
  };
  contextNodes?: StarMapNodeDto[];
  contextEdges?: StarMapEdgeDto[];
  filters: NormalizedSharedFilter;
  hasNativeWorkflow: boolean;
  matchingIids: number[];
  nodes: StarMapNodeDto[];
  edges: StarMapEdgeDto[];
  unknownEndpoints: UnresolvedLocator[];
  diagnostics: RelationConflictDiagnostic[];
}

export interface IssueNavPeerDto extends IssueDecisionFields {
  iid: number;
  title: string;
  status: PrimaryIssueStatus;
  workflowStatus: string | null;
  tags: string[];
  wayfinderKind: WayfinderTicketKind;
  triageLabels: TriageRoleLabel[];
  depth: number;
  parentIid: number | null;
  openBlockerIids: number[];
  openBlockingIids: number[];
  unknownBlockerCount: number;
  source: RelationOriginKind;
  evidence: string;
}

export interface IssueNavGroupDto {
  total: number;
  open: IssueNavPeerDto[];
  closed: IssueNavPeerDto[];
  unknown: UnresolvedLocator[];
  tagCounts: Record<string, number>;
}

export interface IssueNavigationDto {
  unknownParent?: UnresolvedLocator;
  issueIid: number;
  parent: IssueNavPeerDto | null;
  parentConflict: RelationConflictDiagnostic | null;
  children: IssueNavGroupDto;
  blockedBy: IssueNavGroupDto;
  blocks: IssueNavGroupDto;
  relates: IssueNavGroupDto;
  diagnostics: RelationConflictDiagnostic[];
}

export type CapabilityTierStatus =
  | "supported"
  | "unsupported_by_platform"
  | "unsupported_by_plan"
  | "forbidden"
  | "unimplemented"
  | "unknown";

export interface CapabilityDeclaration {
  officialApi: boolean;
  instanceSupported: boolean | "unknown";
  authorized: boolean | "unknown";
  implemented: boolean;
  status: CapabilityTierStatus;
  reason: string | null;
}

export interface CapabilityMatrix {
  createComment?: CapabilityDeclaration;
  createIssue: CapabilityDeclaration;
  editIssue: CapabilityDeclaration;
  closeReopenIssue: CapabilityDeclaration;
  deleteIssue: CapabilityDeclaration;
  commentCrud: CapabilityDeclaration;
  labelsAssignees: CapabilityDeclaration;
  nativeHierarchy: CapabilityDeclaration;
  nativeBlocking: CapabilityDeclaration;
  nativeRelates: CapabilityDeclaration;
  nativeWorkflow: CapabilityDeclaration;
  bodyConventionWriteback: CapabilityDeclaration;
}

export interface CommentItemDto {
  id: string;
  legacyUnmapped: boolean;
  author: string;
  createdAt: string;
  updatedAt: string | null;
  body: string;
}

export interface IssueReaderQueryData {
  dependencies: {
    before: { count: number; example: number[] };
    after: { count: number; example: number[] };
    edges: StarMapEdgeDto[];
    diagnostics: RelationConflictDiagnostic[];
    incomplete: number[];
    unknown: { iid: number; direction: "blocks" | "blocked by"; locator: UnresolvedLocator }[];
    cycle: boolean;
  };
  issue: IssueDecisionFields & {
    projectId: string;
    iid: number;
    title: string;
    status: PrimaryIssueStatus;
    workflowStatus: string | null;
    tags: string[];
    wayfinderKind: WayfinderTicketKind;
    triageLabels: TriageRoleLabel[];
    owner: string;
    createdAt: string | null;
    updatedAt: string | null;
    body: string;
    webUrl: string;
    openBlockerIids: number[];
    openBlockingIids: number[];
    unknownBlockers: UnresolvedLocator[];
  };
  comments: CommentItemDto[];
  commentsCount: number;
  navigation: IssueNavigationDto;
  subResources: {
    body: ResourceState;
    comments: ResourceState;
    relations: ResourceState;
  };
  capabilities: CapabilityMatrix;
}

export type OperationActionKind =
  | "create-issue"
  | "edit-issue"
  | "close-issue"
  | "reopen-issue"
  | "delete-issue"
  | "create-comment"
  | "edit-comment"
  | "delete-comment"
  | "update-relations";

export type OperationLifecycleState =
  | {
      kind: "draft";
      dispatchState: "draft";
      remoteOutcome: "pending";
      projectionState: "pending";
      verificationState: "not-needed";
      blocksTargetWrites: false;
      error: ApiErrorPayload | null;
    }
  | {
      kind: "dispatched-pending";
      dispatchState: "dispatched";
      remoteOutcome: "pending";
      projectionState: "pending";
      verificationState: "not-needed";
      blocksTargetWrites: true;
      error: null;
    }
  | {
      kind: "dispatched-succeeded";
      dispatchState: "dispatched";
      remoteOutcome: "succeeded";
      projectionState: "pending" | "applied";
      verificationState: "not-needed" | "verified";
      blocksTargetWrites: false;
      error: ApiErrorPayload | null;
    }
  | {
      kind: "dispatched-unknown";
      dispatchState: "dispatched";
      remoteOutcome: "unknown";
      projectionState: "pending";
      verificationState: "verifying" | "verification-blocked";
      blocksTargetWrites: true;
      error: ApiErrorPayload | null;
    }
  | {
      kind: "dispatched-failed";
      dispatchState: "dispatched" | "draft";
      remoteOutcome: "failed";
      projectionState: "skipped";
      verificationState: "not-needed" | "verified";
      blocksTargetWrites: false;
      error: ApiErrorPayload;
    };

export interface OperationRecord {
  clientRequestId: string;
  operationId: string;
  accessContext: AccessContextRef;
  target: RemoteRef | { projectKey: string; kind: "new-issue" };
  action: OperationActionKind;
  baseVersion: string | null;
  dispatchState: "draft" | "queued" | "dispatched" | "rejected";
  remoteOutcome: "pending" | "succeeded" | "failed" | "unknown";
  projectionState: "pending" | "applied" | "skipped";
  verificationState: "not-needed" | "verifying" | "verified" | "verification-blocked";
  blocksTargetWrites: boolean;
  createdAt: string;
  updatedAt: string;
  error: ApiErrorPayload | null;
}

export interface CommandPayloadMap {
  "create-issue": {
    title: string;
    body: string;
    labels?: string[];
    assignees?: string[];
    parentIid?: number | null;
    blockedByIids?: number[];
  };
  "edit-issue": {
    iid: number;
    title?: string;
    body?: string;
    expectedTitle?: string;
    expectedBody?: string;
  };
  "close-issue": { iid: number };
  "reopen-issue": { iid: number };
  "delete-issue": { iid: number; confirmPermanentDelete: true };
  "create-comment": { iid: number; body: string };
  "edit-comment": { iid: number; commentId: string; body: string; expectedBody?: string };
  "delete-comment": { iid: number; commentId: string };
  "update-relations": {
    iid: number;
    parentIid?: number | null;
    blockedByIids?: number[];
    relatesToIids?: number[];
    expectedBody?: string;
  };
}

export type TypedCommandVariant = {
  [K in OperationActionKind]: {
    action: K;
    payload: CommandPayloadMap[K];
  };
}[OperationActionKind];

export interface CommandSubmissionInput<K extends OperationActionKind = OperationActionKind> {
  expectedAccess?: AccessContextRef;
  clientRequestId: string;
  action: K;
  payload: CommandPayloadMap[K];
  baseVersion?: string | null;
  saveAsDraftOnly?: boolean;
}

export interface CommandConflictDiff {
  field: string;
  baseValue: string | null;
  draftValue: string | null;
  remoteValue: string | null;
}

export interface CommandExecutionResponse {
  operation: OperationRecord;
  deduplicated: boolean;
  conflictDiffs?: CommandConflictDiff[];
  revision: number;
}

export interface OperationsListResponse {
  accessContext: AccessContextRef;
  operations: OperationRecord[];
  capabilities?: CapabilityMatrix;
  drafts?: { operationId: string; action: OperationActionKind; payload: CommandPayloadMap[OperationActionKind] }[];
}
