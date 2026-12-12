// 后端 HTTP 客户端（含 v1 兼容端点与 v2 缓存优先 Query / Command 端点）：
// 统一错误包络解包、路径编码与 hub 反代 /c/{connectionId}/ 前缀路由。
import type {
  AddProjectResponse,
  Api,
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
  ErrorEnvelope,
  GraphResponse,
  IssueDetailResponse,
  IssueQueryParams,
  IssueReaderQueryData,
  IssuesResponse,
  MapsResponse,
  OperationActionKind,
  OperationsListResponse,
  ProjectRecord,
  ProjectRef,
  ProjectsResponse,
  ProjectStarMapData,
  QueryEnvelope,
  SharedIssueFilterInput,
  SyncResponse,
  SynclogResponse,
  DiagnosticsPackageResponse,
} from "./types.js";

const proxyMatch =
  typeof location !== "undefined" ? location.pathname.match(/^\/c\/([^/]+)\//) : null;
export const connectionId: string | null = proxyMatch ? decodeURIComponent(proxyMatch[1]) : null;
export const basePath: string = proxyMatch ? proxyMatch[0] : "";

export class ApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  action: ErrorAction | null;
  backendId: string | null;
  conflictDiffs?: CommandExecutionResponse["conflictDiffs"];

  constructor(status: number, payload: ErrorEnvelope | null) {
    const err = payload?.error ?? { code: "HTTP_ERROR", message: `HTTP ${status}` };
    super(err.message);
    this.status = status;
    this.code = err.code;
    this.retryable = Boolean(err.retryable);
    this.action = err.action ?? null;
    this.backendId = payload?.backendId ?? null;
  }

  disposition(): string {
    if (!this.action) return this.message;
    return `${this.message} — ${this.action.label}`;
  }
}

interface CallOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
}

export interface HubConnectionCard {
  connectionId: string;
  backendId?: string;
  platform: "gitlab" | "github";
  host: string;
  baseUrl?: string;
  username: string | null;
  status: string;
  directOnly?: boolean;
  port?: number | null;
  lastError?: { code?: string; message?: string } | null;
  projectCount?: number;
}

export interface HubConnectionsPayload {
  hubMode: true;
  connections: HubConnectionCard[];
}

export async function hubConnections(): Promise<HubConnectionsPayload | null> {
  if (connectionId === null) return null;
  const response = await fetch("/api/hub/connections");
  if (!response.ok) return null;
  return (await response.json()) as HubConnectionsPayload;
}

export async function hubSelectConnection(targetId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/hub/connections/${enc(targetId)}/select`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  return (await response.json()) as Record<string, unknown>;
}

async function call<T>(path: string, { method = "GET", body }: CallOptions = {}): Promise<T> {
  const url = basePath ? `${basePath}${path.replace(/^\/+/, "")}` : path;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (cause) {
    const error = new ApiError(0, {
      error: {
        code: "NETWORK",
        message: "无法连接本机后端",
        retryable: true,
        action: { kind: "retry", label: "确认后端仍在运行后重试" },
      },
    });
    error.cause = cause;
    throw error;
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!response.ok) throw new ApiError(response.status, json as ErrorEnvelope | null);
  return json as T;
}

function enc(value: ProjectRef): string {
  return encodeURIComponent(String(value));
}

function queryString(params: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      if (v.length > 0) sp.set(k, v.join(","));
      continue;
    }
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function sharedFilterQuery(params: SharedIssueFilterInput = {}): string {
  return queryString({
    type: params.type,
    blocked: params.blocked,
    map: params.map,
    sort: params.sort,
    action: params.action,
    scope: params.scope,
    q: params.q,
    status: params.status,
    tags: params.tags && params.tags.length > 0 ? params.tags.join(",") : undefined,
    tagMatch: params.tagMatch,
    untagged: params.untagged ? "true" : undefined,
    workflow: params.workflow ?? undefined,
    owner: params.owner ?? undefined,
  });
}

interface ProjectSelectionResponse {
  project: ProjectRecord;
  membership: true;
  issueAccess: string;
  initialSync: "pending" | "done";
}

export const api: Api = {
  backend: () => call<BackendInfo>("/api/backend"),
  authCheck: () => call<AuthCheckResponse>("/api/auth/check", { method: "POST" }),
  diagnostics: () => call<Record<string, unknown>>("/api/diagnostics"),
  diagnosticsPackage: () =>
    call<DiagnosticsPackageResponse>("/api/diagnostics/package", { method: "POST" }),
  projects: () => call<ProjectsResponse>("/api/projects"),
  addProject: (address) =>
    call<AddProjectResponse>("/api/projects", { method: "POST", body: { address } }),
  removeProject: (projectId) =>
    call<{ removed: boolean }>(`/api/projects/${enc(projectId)}`, { method: "DELETE" }),
  sync: (projectId, reason) =>
    call<SyncResponse>(`/api/projects/${enc(projectId)}/sync`, {
      method: "POST",
      body: { reason },
    }),
  synclog: (projectId) => call<SynclogResponse>(`/api/projects/${enc(projectId)}/synclog`),
  issues: (projectId, params) =>
    call<IssuesResponse>(
      `/api/projects/${enc(projectId)}/issues${queryString(params as Record<string, unknown>)}`,
    ),
  issueDetail: (projectId, iid, refresh = false) =>
    call<IssueDetailResponse>(
      `/api/projects/${enc(projectId)}/issues/${iid}${refresh ? "?refresh=notes" : ""}`,
    ),
  graph: (projectId, focus) =>
    call<GraphResponse>(`/api/projects/${enc(projectId)}/graph${queryString({ focus })}`),
  maps: (projectId) => call<MapsResponse>(`/api/projects/${enc(projectId)}/maps`),
  billboard: (projectId, params = {}) =>
    call<QueryEnvelope<BillboardQueryData>>(
      `/api/v2/projects/${enc(projectId)}/billboard${sharedFilterQuery(params)}`,
    ),
  starMap: (projectId, params = {}) =>
    call<QueryEnvelope<ProjectStarMapData>>(
      `/api/v2/projects/${enc(projectId)}/star-map${sharedFilterQuery(params)}`,
    ),
  issueReader: (projectId, iid, options = {}) =>
    call<QueryEnvelope<IssueReaderQueryData>>(
      `/api/v2/projects/${enc(projectId)}/issues/${iid}${queryString({
        navTag: options.navTag ?? undefined,
        refresh: options.refresh ? "notes" : undefined,
      })}`,
    ),
  operations: (projectId) =>
    call<OperationsListResponse>(`/api/v2/projects/${enc(projectId)}/operations`),
  submitCommand: <K extends OperationActionKind>(
    projectId: ProjectRef,
    input: CommandSubmissionInput<K>,
    extra?: { workflowStatus?: string | null },
  ) =>
    call<CommandExecutionResponse>(`/api/v2/projects/${enc(projectId)}/commands`, {
      method: "POST",
      body: { ...input, workflowStatus: extra?.workflowStatus ?? undefined },
    }),
  submitDraft: (
    projectId: ProjectRef,
    operationId: string,
    overrides?: {
      payload?: CommandPayloadMap[OperationActionKind];
      baseVersion?: string | null;
    },
  ) =>
    call<CommandExecutionResponse>(
      `/api/v2/projects/${enc(projectId)}/operations/${encodeURIComponent(operationId)}/submit`,
      {
        method: "POST",
        body: overrides ?? {},
      },
    ),
  verifyOperation: (
    projectId: ProjectRef,
    operationId: string,
    forceOutcome?: "succeeded" | "not-applied",
  ) =>
    call<CommandExecutionResponse>(
      `/api/v2/projects/${enc(projectId)}/operations/${encodeURIComponent(operationId)}/verify`,
      {
        method: "POST",
        body: forceOutcome ? { forceOutcome } : {},
      },
    ),
  projectDiscovery: (query) =>
    call<DiscoveryResponse>(`/api/project-discovery${queryString({ q: query })}`),
  discoveryProgress: () => call<DiscoveryProgressResponse>("/api/project-discovery/progress"),
  connections: () => call<ConnectionsResponse>("/api/connections"),
  projectSelection: (projectId) =>
    call<ProjectSelectionResponse>("/api/project-selection", {
      method: "POST",
      body: { projectId: String(projectId) },
    }),
};
