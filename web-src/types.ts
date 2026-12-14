// 跨 wire 报文类型全部来自 shared/types.ts（单一类型源，编译后零运行时残留）。
import type {
  AddProjectResponse,
  ApiErrorPayload,
  CommandConflictDiff,
  AuthCheckResponse,
  BackendInfo,
  BillboardQueryData,
  CommandExecutionResponse,
  CommandPayloadMap,
  CommandSubmissionInput,
  ConnectionsResponse,
  DiscoveryProgressResponse,
  DiscoveryResponse,
  ErrorAction,
  GraphResponse,
  IssueDetail,
  IssueDetailResponse,
  IssueQueryParams,
  IssueReaderQueryData,
  IssuesResponse,
  MapsResponse,
  NormalizedSharedFilter,
  OperationActionKind,
  OperationRecord,
  OperationsListResponse,
  ProjectRecord,
  ProjectRef,
  ProjectsResponse,
  ProjectStarMapData,
  QueryEnvelope,
  SharedIssueFilterInput,
  SyncChanges,
  SyncResponse,
  SynclogResponse,
} from "../shared/types.js";

export type * from "../shared/types.js";

export type View = "billboard" | "graph" | "list" | "tree";
export type CanonicalView = "billboard" | "graph";
export type ReaderMode = "preview" | "full";
export type ReaderTab = "body" | "relations" | "comments" | "prompt" | "actions" | "source";
export type IssueNavGroupKey = "children" | "blockedBy" | "blocks" | "relates";
export type IssueNavStatusFilter = "all" | "open" | "closed" | "unknown";

export interface ErrorEnvelope {
  error?: ApiErrorPayload | null;
  backendId?: string | null;
  conflictDiffs?: CommandConflictDiff[];
}

export interface ContextError {
  code: string;
  message?: string | null;
  status?: number;
  retryable?: boolean;
  action?: ErrorAction | null;
  disposition?: () => string;
}

export interface DiagnosticsPackageResponse {
  zipPath?: string;
  zipBytes?: number | null;
  redactionCount?: number;
  error?: { message?: string };
}

export interface Api {
  backend(): Promise<BackendInfo>;
  authCheck(): Promise<AuthCheckResponse>;
  diagnostics(): Promise<Record<string, unknown>>;
  diagnosticsPackage(): Promise<DiagnosticsPackageResponse>;
  projects(): Promise<ProjectsResponse>;
  addProject(address: string): Promise<AddProjectResponse>;
  removeProject(projectId: ProjectRef): Promise<{ removed: boolean }>;
  sync(projectId: ProjectRef, reason: string): Promise<SyncResponse>;
  synclog(projectId: ProjectRef): Promise<SynclogResponse>;
  issues(projectId: ProjectRef, params: IssueQueryParams): Promise<IssuesResponse>;
  issueDetail(projectId: ProjectRef, iid: number, refresh?: boolean): Promise<IssueDetailResponse>;
  graph(projectId: ProjectRef, focus: number | null): Promise<GraphResponse>;
  maps(projectId: ProjectRef): Promise<MapsResponse>;
  billboard(
    projectId: ProjectRef,
    params?: SharedIssueFilterInput,
    signal?: AbortSignal,
  ): Promise<QueryEnvelope<BillboardQueryData>>;
  starMap(
    projectId: ProjectRef,
    params?: SharedIssueFilterInput & { analysis?:boolean },
    signal?: AbortSignal,
  ): Promise<QueryEnvelope<ProjectStarMapData>>;
  issueReader(
    projectId: ProjectRef,
    iid: number,
    options?: { navTag?: string | null; refresh?: boolean; signal?: AbortSignal },
  ): Promise<QueryEnvelope<IssueReaderQueryData>>;
  operations(projectId: ProjectRef, signal?: AbortSignal): Promise<OperationsListResponse>;
  submitCommand<K extends OperationActionKind>(
    projectId: ProjectRef,
    input: CommandSubmissionInput<K>,
    extra?: { workflowStatus?: string | null },
  ): Promise<CommandExecutionResponse>;
  submitDraft(
    projectId: ProjectRef,
    operationId: string,
    overrides?: {
      payload?: CommandPayloadMap[OperationActionKind];
      baseVersion?: string | null;
    },
  ): Promise<CommandExecutionResponse>;
  verifyOperation(
    projectId: ProjectRef,
    operationId: string,
    forceOutcome?: "succeeded" | "not-applied",
  ): Promise<CommandExecutionResponse>;
  projectDiscovery(query: string): Promise<DiscoveryResponse>;
  discoveryProgress(): Promise<DiscoveryProgressResponse>;
  connections(): Promise<ConnectionsResponse>;
  projectSelection(projectId: ProjectRef): Promise<{
    project: ProjectRecord;
    membership: true;
    issueAccess: string;
    initialSync: "pending" | "done";
  }>;
}

export interface Camera {
  x: number;
  y: number;
  z: number;
}

export interface Filters extends Omit<NormalizedSharedFilter, "q" | "status"> {
  state: NormalizedSharedFilter["status"];
  owner: string;
  workflow: string;
}

export type FilterSelectKey = "state" | "owner" | "type" | "map" | "blocked" | "sort";

export interface IssueNavViewState {
  graphExpanded?: boolean;
  group: IssueNavGroupKey;
  tag: string | null;
  status: IssueNavStatusFilter;
  collapsed: boolean;
  rowsScrollTop: number;
  expandedHeaderBlockedBy: boolean;
  expandedHeaderBlocks: boolean;
}

export interface ReaderTrailEntry {
  anchor?: { block: number; offset: number; ratio: number; text?: string };
  tabScroll?: Partial<Record<ReaderTab, number>>;
  id: number;
  tab: ReaderTab;
  scrollTop: number;
  nav: IssueNavViewState;
  returnFocusSelector: string | null;
  bodySnapshot: string | null;
  syncKey: string | null;
  updatePending: boolean;
}

export interface ReaderState {
  focusOrigin?: ReaderMode;
  focused?: boolean;
  anchor?: ReaderTrailEntry["anchor"];
  includeEvidence?: boolean;
  id: number;
  mode: ReaderMode;
  tab: ReaderTab;
  trail: ReaderTrailEntry[];
  nav: IssueNavViewState;
  originView: CanonicalView;
  originTrigger?: string;
  scrollTop: number;
  target: number;
  includeComments: boolean;
  syncKey: string | null;
  bodySnapshot: string | null;
  updatePending: boolean;
  tabScroll?: Partial<Record<ReaderTab, number>>;
}

export interface AppState {
  section?: "home" | "recent" | "project";
  allProjects?: boolean;
  returnToSearch?: boolean;
  returnDepth?: number;
  risk?: boolean;
  starSelection?: number[];
  starAnalysis?: boolean;
  accessKey?: string | null;
  expanded?: number[];
  flat?: boolean;
  starFocusIid?: number | null;
  starMode?: "issues" | "goals" | "path";
  projectId: ProjectRef | null;
  view: CanonicalView;
  query: string;
  filters: Filters;
  selected: number | null;
  activeStarIid: number | null;
  graphFocus: number | null;
  scale: number;
  collapsed: Array<number | "none">;
  manualCollapsed: number[];
  filterExpandOverrides: Record<string, boolean>;
  scroll: Record<string, number>;
  reader: ReaderState | null;
  cameras: Record<string, Camera>;
  routeQuery: string | null;
  pendingReaderOpen?: number | null;
  pendingReaderMode?: ReaderMode | null;
  listLimit: number;
}

export interface LoadedData {
  queryKey: string;
  billboard?: QueryEnvelope<BillboardQueryData>;
  starMap?: QueryEnvelope<ProjectStarMapData>;
  operations?: OperationRecord[];
  graph?: GraphResponse;
  issues?: IssuesResponse;
  maps?: MapsResponse | null;
}

export interface ReaderOpenOptions {
  resume?: Pick<ReaderState, "anchor"|"scrollTop">;
  focused?: boolean;
  tab?: ReaderTab;
  mode?: ReaderMode;
  originTrigger?: string;
  returnFocusSelector?: string | null;
  preferredNavGroup?: IssueNavGroupKey | null;
  pushTrail?: boolean;
  preserveUrl?: boolean;
}

export interface AppContext {
  readonly state: AppState;
  api: Api;
  projects: ProjectRecord[];
  backendInfo: BackendInfo | null;
  authError: ContextError | null;
  networkError: ContextError | null;
  syncedAt: string | null;
  offline: boolean;
  backendDropped?: boolean;
  offlineSnapshot?: boolean;
  pendingChanges: SyncChanges | null;
  syncing: boolean;
  detailCache: Map<string, { detail: IssueDetail; syncKey: string | null }>;
  readerEnvelopeCache: Map<string, QueryEnvelope<IssueReaderQueryData>>;
  knownIids: Set<number>;
  readonly view: ViewInteraction;
  epoch: number;
  projectEpoch: number;
  lastSyncError?: ContextError | null;
  data: LoadedData | null;
  staleLinks: Set<number>;
  staleLinksTruncated: boolean;
  linksBlocked: boolean;
  dom: { mainContent: HTMLElement | null };
  save(): void;
  persistHistory(): void;
  rememberPosition(): void;
  navigate(view: CanonicalView, id?: number, trigger?: string): void;
  goHome(): void;
  selectedProject?(key:string, projectId:string): boolean;
  scopeOrder?(): number[];
  readSequence?(): {index:number;total:number;move(delta:number):void} | undefined;
  goList(): void;
  openReader(iid: number, options?: ReaderOpenOptions): void;
  refreshWorkspace(): Promise<void>;
  restoreOriginFocus(iid: number, trigger?: string): void;
  reportError(error: unknown): void;
}

// A trigger is an opaque, serializable key owned by the originating view.
export interface ViewFocus {
  kind: "reader" | "history";
  iid: number | null;
  trigger?: string;
}

export interface ViewInteraction {
  preservePosition?(action: () => void): void;
  focusFirst(root: HTMLElement): void;
  restoreFocus(root: HTMLElement, target: ViewFocus): void;
}

export interface ProjectView<Data, Host> extends ViewInteraction {
  render(host: Host, data: Data): void;
}

export type GraphHost = Pick<AppContext, "state" | "dom" | "openReader" | "save" | "persistHistory" | "refreshWorkspace" |
  "api" | "projectEpoch" | "projects" | "backendInfo" | "data">;

export interface GraphView extends ProjectView<ProjectStarMapData, GraphHost> {
  locate(state: AppState, iid: number): void;
}

export interface BillboardHost extends Pick<AppContext,
  "state" | "dom" | "openReader" | "navigate" | "save" | "persistHistory" | "rememberPosition"> {
  readonly checkedAt: string | null;
  readonly projectPath: string | undefined;
  isCurrent(data: BillboardQueryData): boolean;
  loadRange(ids: number[]): Promise<BillboardQueryData["nodes"] | undefined>;
  clearListActions(): void;
  renderSummary(): void;
  filtersChanged(): void;
  clearFilters(): void;
  pickProject(): void;
}
