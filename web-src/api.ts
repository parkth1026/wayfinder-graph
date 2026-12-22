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
  ProjectRef,
  ProjectSelectionResponse,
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

export function rejectedBeforeDispatch(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  switch (error.status) {
    case 400: return error.code === "BAD_REQUEST";
    case 403: return ["CAPABILITY_FORBIDDEN", "CAPABILITY_UNKNOWN"].includes(error.code);
    case 409: return error.code === "TARGET_WRITE_BARRIER_UNKNOWN";
    case 422: return ["CAPABILITY_UNIMPLEMENTED", "CAPABILITY_UNSUPPORTED_BY_PLATFORM",
      "CAPABILITY_UNSUPPORTED_BY_PLAN", "CAPABILITY_UNSUPPORTED"].includes(error.code);
    case 503: return error.code === "OFFLINE_CANNOT_SUBMIT_DRAFT";
    default: return false;
  }
}

export function isAuthFailure(error: { status?: number; code: string }): boolean {
  return error.status === 401 || ["IDENTITY_CHANGED", "IDENTITY_MISMATCH", "AUTH_GENERATION_CHANGED",
    "AUTH_EXPIRED", "AUTH_REQUIRED"].includes(error.code);
}

function projectAccessRevoked(error: ApiError): boolean {
  return ["PROJECT_NOT_MEMBER", "ISSUE_ACCESS_DENIED"].includes(error.code);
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

function sharedFilterQuery(params: SharedIssueFilterInput & { analysis?:boolean } = {}): string {
  return queryString({
    focus: params.focus,
    rows: params.rows,
    compact: params.compact,
    analysis: params.analysis,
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

const transport: Omit<Api, "submitCommand" | "submitDraft" | "verifyOperation"> = {
  backend: () => call<BackendInfo>("/api/backend", { signal: AbortSignal.timeout(5000) }),
  authCheck: () => call<AuthCheckResponse>("/api/auth/check", { method: "POST" }),
  diagnostics: () => call<Record<string, unknown>>("/api/diagnostics"),
  diagnosticsPackage: () =>
    call<DiagnosticsPackageResponse>("/api/diagnostics/package", { method: "POST" }),
  projects: () => call<ProjectsResponse>("/api/projects", { signal: AbortSignal.timeout(5000) }),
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

type ProjectQuery = QueryEnvelope<BillboardQueryData | ProjectStarMapData | IssueReaderQueryData>;
type QueryTarget = "billboard" | "star-map" | number;

function matchesIdentity(result: object, id: ProjectRef, access: AccessContextRef): boolean {
  return "projectId" in result && result.projectId === String(id) &&
    "backendId" in result && result.backendId === access.bindingId &&
    "platform" in result && result.platform === access.platform &&
    "identityId" in result && result.identityId === access.principalId;
}

function matchesQuery(result: ProjectQuery, id: ProjectRef, target: QueryTarget): boolean {
  const { data, resourceKey } = result;
  if (data?.projectId !== String(id) || typeof resourceKey !== "string") return false;
  if (typeof target === "string") return resourceKey.startsWith(`project:${id}:${target}:`);
  return resourceKey === `project:${id}:issue:${target}` && "issue" in data &&
    data.issue?.projectId === String(id) && data.issue.iid === target && data.navigation?.issueIid === target;
}

export function createApi(
  current: () => { epoch: number; access?: AccessContextRef },
  denied: (error: ApiError) => void,
): Api {
  async function forAccess<T>(request: Promise<T>): Promise<T> {
    const { access, epoch } = current();
    const key = accessKey(access);
    function assertAccess() {
      if (key !== accessKey(current().access)) throw new DOMException("授权已切换", "AbortError");
    }
    let result: T;
    try {
      result = await request;
    } catch (error) {
      assertAccess();
      if (key && current().epoch !== epoch && error instanceof ApiError && isAuthFailure(error)) denied(error);
      throw error;
    }
    assertAccess();
    return result;
  }
  async function checked<T extends ProjectQuery | OperationsListResponse>(
    projectId: ProjectRef, request: Promise<T>, target?: QueryTarget,
  ): Promise<T> {
    const { epoch, access } = current();
    const key = accessKey(access);
    let result: T;
    try {
      result = await request;
    } catch (error) {
      const active = current();
      if (error instanceof ApiError && key === accessKey(active.access) &&
          (isAuthFailure(error) ? Boolean(key) : active.epoch === epoch &&
            (projectAccessRevoked(error) || error.status === 403 || (typeof target !== "number" && error.status === 404)))) denied(error);
      throw error;
    }
    const active = current();
    if (active.epoch !== epoch || key !== accessKey(active.access)) throw new DOMException("项目已切换", "AbortError");
    if (!key || key !== accessKey(result?.accessContext) ||
        !matchesIdentity(result, projectId, result.accessContext) ||
        (target != null && (!("data" in result) || !matchesQuery(result, projectId, target)))) {
      const data = result && typeof result === "object" && "data" in result ? result.data : null;
      const missingProject = target != null && (!data?.projectId ||
        (typeof target === "number" && (!("issue" in data) || !data.issue?.projectId)));
      const message = missingProject
        ? "后端未返回项目标识。请更新本机服务并重启连接，然后重新加载页面。"
        : "项目、Issue 编号或授权不符，请重新加载页面核对身份。";
      const error = new ApiError(403, { error: { code: "IDENTITY_CHANGED", message } });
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
      const active = current();
      if (error instanceof ApiError && key === accessKey(active.access) &&
          (isAuthFailure(error) || (active.epoch === epoch && projectAccessRevoked(error)))) denied(error);
      throw error;
    }
  }
  return {
    ...transport,
    sync: (id, reason) => forAccess(transport.sync(id, reason)),
    projects: () => forAccess(transport.projects()),
    billboard: (id, filters, signal) => checked(id, transport.billboard(id, filters, signal), "billboard"),
    starMap: (id, filters, signal) => checked(id, transport.starMap(id, filters, signal), "star-map"),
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
