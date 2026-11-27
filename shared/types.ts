// 前后端共享的单一类型源：跨 wire 报文形状在此定义一次，server/launcher 与 web-src 都 import 它。
// 只放类型（interface / type alias），零运行时代码——type stripping 运行时直接擦除本模块。

export type Platform = "gitlab" | "github";

/** 项目引用：后端按字符串比较，前端允许数字（来自路由参数）。 */
export type ProjectRef = string | number;

/** 后端错误 envelope 中的处置动作；label 直接进入用户可见文案。 */
export interface ErrorAction {
  kind: string;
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

/** GET /api/connections 条目：一连接 = 平台 + 实例 + 身份 = 一个后端（mock ④「切换连接…」，直连形态沿用）。 */
export interface ConnectionEntry {
  backendId: string;
  platform: string;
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
  connectionId: string;
  platform: string;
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

export interface AuthCheckResponse {
  auth: { status: string; provider: string };
  identity: Identity | null;
  error: ApiErrorPayload | null;
}

export type IssueAccess =
  | "unchecked"
  | "readable"
  | "disabled"
  | "unknown"
  | "unavailable-or-unknown";

export interface ProjectSnapshot {
  revision: number;
  lastSuccessAt: string | null;
  syncState: string;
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

/** issue.relations 元素；GitHub 原生 sub-issues 走 native-parent / native-child，外部跨仓库关系带 crossProject/external。 */
export interface Relation {
  kind: RelationKind | string;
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
  syncState?: string;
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
  snapshot: { revision: number; lastSuccessAt: string | null; syncState: string };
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
