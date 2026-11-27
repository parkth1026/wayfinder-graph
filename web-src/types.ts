// 跨 wire 报文类型已提取到 shared/types.ts（前后端单一类型源）；本文件保留窗口私有状态的类型，
// 并把共享类型原样再导出，前端模块继续从 "./types.js" 导入不变。
import type {
  AddProjectResponse,
  AuthCheckResponse,
  BackendInfo,
  ConnectionsResponse,
  DiscoveryProgressResponse,
  DiscoveryResponse,
  ErrorAction,
  GraphResponse,
  IssueDetail,
  IssueDetailResponse,
  IssueQueryParams,
  IssuesResponse,
  IssueRow,
  MapsResponse,
  Note,
  Platform,
  ProjectRecord,
  ProjectRef,
  ProjectsResponse,
  Relation,
  RelationKind,
  SyncChanges,
  SyncResponse,
  SynclogResponse,
} from "../shared/types.js";

export type * from "../shared/types.js";

export type View = "list" | "tree" | "graph";
export type ReaderTab = "body" | "relations" | "comments" | "prompt";

/** 前端统一错误视图：ApiError 与 auth.error 报文都满足该形状。 */
export interface ContextError {
  code: string;
  message?: string | null;
  status?: number;
  retryable?: boolean;
  action?: ErrorAction | null;
  disposition?: () => string;
}

/** POST /api/diagnostics/package：生成脱敏诊断包（mock ⑪⑫⑬）。 */
export interface DiagnosticsPackageResponse {
  zipPath?: string;
  zipBytes?: number | null;
  redactionCount?: number;
  error?: { message?: string };
}

/** 后端 API 表：所有方法的请求/响应形状在此收口。 */
export interface Api {
  backend(): Promise<BackendInfo>;
  authCheck(): Promise<AuthCheckResponse>;
  diagnostics(): Promise<Record<string, unknown>>;
  diagnosticsPackage(): Promise<DiagnosticsPackageResponse>;
  projects(): Promise<ProjectsResponse>;
  addProject(address: string): Promise<{ project: ProjectRecord }>;
  removeProject(projectId: ProjectRef): Promise<{ removed: boolean }>;
  sync(projectId: ProjectRef, reason: string): Promise<SyncResponse>;
  synclog(projectId: ProjectRef): Promise<SynclogResponse>;
  issues(projectId: ProjectRef, params: IssueQueryParams): Promise<IssuesResponse>;
  issueDetail(projectId: ProjectRef, iid: number, refresh?: boolean): Promise<IssueDetailResponse>;
  graph(projectId: ProjectRef, focus: number | null): Promise<GraphResponse>;
  maps(projectId: ProjectRef): Promise<MapsResponse>;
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

// ── 窗口状态（sessionStorage 持久化） ──

export interface Camera {
  x: number;
  y: number;
  z: number;
}

export interface Filters {
  state: string;
  owner: string;
  type: string;
  map: string;
  blocked: string;
  tags: string[];
  tagMatch: string;
  sort: string;
}

export type FilterSelectKey = "state" | "owner" | "type" | "map" | "blocked" | "sort";

export interface ReaderTrailEntry {
  id: number;
  tab: ReaderTab;
  top: number;
  tabScroll?: Partial<Record<ReaderTab, number>>;
  bodySnapshot: string | null;
  syncKey: string | null;
  updatePending: boolean;
}

export interface ReaderState {
  id: number;
  tab: ReaderTab;
  trail: ReaderTrailEntry[];
  target: number;
  includeComments: boolean;
  syncKey: string | null;
  bodySnapshot: string | null;
  updatePending: boolean;
  tabScroll?: Partial<Record<ReaderTab, number>>;
}

export interface AppState {
  projectId: ProjectRef | null;
  view: View;
  query: string;
  filters: Filters;
  selected: number | null;
  graphFocus: number | null;
  scale: number;
  collapsed: Array<number | "none">;
  scroll: Record<string, number>;
  reader: ReaderState | null;
  cameras: Record<string, Camera>;
  routeQuery: string | null;
  pendingReaderOpen?: number | null;
  listLimit?: number;
}

export interface LoadedData {
  graph?: GraphResponse;
  issues?: IssuesResponse;
  maps?: MapsResponse | null;
}

/** 模块间共享的运行时上下文：graph/reader 通过它读状态、发请求、回调宿主。 */
export interface AppContext {
  state: AppState;
  api: Api;
  projects: ProjectRecord[];
  backendInfo: BackendInfo | null;
  authError: ContextError | null;
  networkError: ContextError | null;
  syncedAt: string | null;
  /** 上游同步失败（后端还在，快照保留）。 */
  offline: boolean;
  /** 本机后端连接中断（SSE 断线，EventSource 自动重连中）。 */
  backendDropped?: boolean;
  /** 正在显示离线快照（后端未就绪时的 G'3 首屏）。 */
  offlineSnapshot?: boolean;
  pendingChanges: SyncChanges | null;
  syncing: boolean;
  detailCache: Map<string, { detail: IssueDetail; syncKey: string | null }>;
  listLimit: number;
  epoch: number;
  projectEpoch: number;
  lastSyncError?: ContextError | null;
  data: LoadedData | null;
  /** 关系复验角标数据（B2）：当前图响应的 stale 集合与受阻态。 */
  staleLinks: Set<number>;
  staleLinksTruncated: boolean;
  linksBlocked: boolean;
  dom: { mainContent: HTMLElement | null };
  save(): void;
  persistHistory(): void;
  rememberPosition(): void;
  navigate(view: View, id?: number): void;
  openReader(iid: number): void;
  reportError(error: unknown): void;
}

// 跨 wire 报文与前端状态的类型定义：API 报文逐个定义 interface，窗口状态显式建模。
