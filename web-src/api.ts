// 后端 HTTP 客户端（含 v1 兼容端点与 v2 缓存优先 Query / Command 端点）：
// 统一错误包络解包、路径编码与 hub 反代 /c/{connectionId}/ 前缀路由。
import type {
  AccessContextRef,
  AddProjectResponse,
  Api,
  AuthCheckResponse,
  BackendInfo,
  BillboardQueryData,
  CommandExecutionResponse,
  ConnectionsResponse,
  DiscoveryProgressResponse,
  DiscoveryResponse,
  ErrorAction,
  ErrorEnvelope,
  GraphResponse,
  HubConnectionsResponse,
  HubStartResponse,
  IssueDetailResponse,
  IssueQueryParams,
  IssueReaderQueryData,
  IssuesResponse,
  MapsResponse,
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
  signal?: AbortSignal;
  hub?: boolean;
}

export function hubConnections(): Promise<HubConnectionsResponse> {
  return call<HubConnectionsResponse>("/api/hub/connections", { hub: true });
}

export async function hubStart(connectionId: string): Promise<HubStartResponse> {
  const result = await call<HubStartResponse>("/api/hub/connections/start", {
    hub: true, method: "POST", body: { connectionId },
  });
  if (result.connectionId !== connectionId || result.entry !== `/c/${enc(connectionId)}/`) {
    throw new Error("连接地址不匹配");
  }
  return result;
}

async function call<T>(path: string, { method = "GET", body, signal, hub }: CallOptions = {}): Promise<T> {
  const url = !hub && basePath ? `${basePath}${path.replace(/^\/+/, "")}` : path;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      signal,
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
    focus: params.focus,
    rows: params.rows,
    compact: params.compact,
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

const transport: Omit<Api, "submitCommand" | "submitDraft" | "verifyOperation"> = {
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
  billboard: (projectId, params = {}, signal) =>
    call<QueryEnvelope<BillboardQueryData>>(
      `/api/v2/projects/${enc(projectId)}/billboard${sharedFilterQuery(params)}`, { signal },
    ),
  starMap: (projectId, params = {}, signal) =>
    call<QueryEnvelope<ProjectStarMapData>>(
      `/api/v2/projects/${enc(projectId)}/star-map${sharedFilterQuery(params)}`, { signal },
    ),
  issueReader: (projectId, iid, options = {}) =>
    call<QueryEnvelope<IssueReaderQueryData>>(
      `/api/v2/projects/${enc(projectId)}/issues/${iid}${queryString({
        navTag: options.navTag ?? undefined,
        refresh: options.refresh ? "notes" : undefined,
      })}`, { signal: options.signal },
    ),
  operations: (projectId, signal) =>
    call<OperationsListResponse>(`/api/v2/projects/${enc(projectId)}/operations`, { signal }),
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

export function accessKey(access?: AccessContextRef): string | null {
  if (!access?.bindingId || !access.principalId || !access.host ||
      !Number.isSafeInteger(access.authGeneration) || access.authGeneration < 1) return null;
  return JSON.stringify([access.bindingId, access.platform, access.host, access.principalId, access.authGeneration]);
}

export function createApi(
  current: () => { epoch: number; access?: AccessContextRef },
  denied: (error: ApiError) => void,
): Api {
  async function checked<T extends { accessContext: AccessContextRef }>(
    projectId: ProjectRef, request: Promise<T>, iid?: number,
  ): Promise<T> {
    const { epoch, access } = current();
    let result: T;
    try {
      result = await request;
    } catch (error) {
      if (current().epoch === epoch && error instanceof ApiError &&
          (error.status === 401 || error.status === 403 || (iid == null && error.status === 404))) denied(error);
      throw error;
    }
    if (current().epoch !== epoch) throw new DOMException("项目已切换", "AbortError");
    const key = accessKey(access);
    if (!key || key !== accessKey(result?.accessContext) ||
        !("projectId" in result) || String(result.projectId) !== String(projectId) ||
        (iid != null && (!("resourceKey" in result) || result.resourceKey !== `project:${projectId}:issue:${iid}`))) {
      const error = new ApiError(403, {
        error: { code: "IDENTITY_CHANGED", message: "项目或授权已变化，请重新加载页面核对身份。" },
      });
      denied(error);
      throw error;
    }
    return result;
  }
  async function command(id: ProjectRef, path: string, body: object): Promise<CommandExecutionResponse> {
    const { epoch, access } = current();
    const key = accessKey(access);
    if (!key) throw new Error("无法确认授权，已暂停提交。");
    try {
      const result = await call<CommandExecutionResponse & { projectId: string }>(path, {
        method: "POST", body: { ...body, expectedAccess: access },
      });
      if (String(result.projectId) !== String(id) || accessKey(result.operation?.accessContext) !== key) {
        throw new ApiError(409, { error: {
          code: "AUTH_GENERATION_CHANGED", message: "回执授权与请求不符，请重新加载页面核对结果。",
        } });
      }
      return result;
    } catch (error) {
      if (current().epoch === epoch && error instanceof ApiError &&
          (error.status === 401 || error.code === "AUTH_GENERATION_CHANGED")) denied(error);
      throw error;
    }
  }
  return {
    ...transport,
    billboard: (id, filters, signal) => checked(id, transport.billboard(id, filters, signal)),
    starMap: (id, filters, signal) => checked(id, transport.starMap(id, filters, signal)),
    issueReader: (id, iid, options) => checked(id, transport.issueReader(id, iid, options), iid),
    operations: (id, signal) => checked(id, transport.operations(id, signal)),
    submitCommand: (id, input, extra) =>
      command(id, `/api/v2/projects/${enc(id)}/commands`, { ...input, workflowStatus: extra?.workflowStatus }),
    submitDraft: (id, op, overrides) =>
      command(id, `/api/v2/projects/${enc(id)}/operations/${enc(op)}/submit`, overrides ?? {}),
    verifyOperation: (id, op, forceOutcome) =>
      command(id, `/api/v2/projects/${enc(id)}/operations/${enc(op)}/verify`, { forceOutcome }),
  };
}
