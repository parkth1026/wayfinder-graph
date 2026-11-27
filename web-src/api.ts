// 后端 API 封装：结构化错误统一抛 ApiError（code/message/action），业务响应带 backendId/projectId/identityId。
import type {
  AddProjectResponse,
  Api,
  ApiErrorPayload,
  AuthCheckResponse,
  BackendInfo,
  ConnectionsResponse,
  DiagnosticsPackageResponse,
  DiscoveryProgressResponse,
  DiscoveryResponse,
  ErrorAction,
  GraphResponse,
  IssueDetailResponse,
  IssueQueryParams,
  MapsResponse,
  ProjectRef,
  ProjectSelectionResponse,
  ProjectsResponse,
  SyncResponse,
  SynclogResponse,
  IssuesResponse,
} from "./types.js";

export interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string | null;
    retryable?: boolean;
    action?: ErrorAction | null;
  };
  backendId?: string | null;
}

export class ApiError extends Error implements ApiErrorPayload {
  status: number;
  code: string;
  action: ErrorAction | null;
  retryable: boolean;
  backendId: string | null;

  constructor(status: number, envelope: ErrorEnvelope | null) {
    const e = envelope?.error ?? {};
    super(e.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = e.code ?? "UNKNOWN";
    this.action = e.action ?? null;
    this.retryable = e.retryable ?? false;
    this.backendId = envelope?.backendId ?? null;
  }

  disposition(): string {
    return this.action?.label ? `${this.message}（${this.action.label}）` : this.message;
  }
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** 连接基址（A15/api-mock §0）：经 hub 反代时为 /c/{connectionId}/（尾斜杠保证相对拼接稳定），
 * 直连形态为空串。所有业务端点一律经此前缀——同一份构建同时服务直连与反代两种形态。 */
export const basePath = (() => {
  const match = location.pathname.match(/^(\/c\/[^/]+\/)/);
  return match ? match[1] : "";
})();

/** 反代形态的 connectionId（= registry backendId）；直连形态为 null。 */
export const connectionId = (() => {
  const match = location.pathname.match(/^\/c\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
})();

async function call<T>(path: string, { method = "GET", body }: CallOptions = {}): Promise<T> {
  // path 以 / 开头、basePath 以 / 结尾——直连形态（空 basePath）原样；反代形态去重斜杠，
  // 否则拼出 /c/{id}//api/… 会被 hub 当作非 API 路径回落成 SPA 首页（HTML），前端拿到 null 载荷。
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

function queryString(params: Record<string, unknown>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

const enc = (projectId: ProjectRef): string => encodeURIComponent(String(projectId));

export const api: Api = {
  backend: () => call<BackendInfo>("/api/backend"),
  authCheck: () => call<AuthCheckResponse>("/api/auth/check", { method: "POST", body: {} }),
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
  issues: (projectId, params: IssueQueryParams) =>
    call<IssuesResponse>(`/api/projects/${enc(projectId)}/issues${queryString(params)}`),
  issueDetail: (projectId, iid, refresh = false) =>
    call<IssueDetailResponse>(
      `/api/projects/${enc(projectId)}/issues/${iid}${refresh ? "?refresh=notes" : ""}`,
    ),
  graph: (projectId, focus) =>
    call<GraphResponse>(`/api/projects/${enc(projectId)}/graph${queryString({ focus })}`),
  maps: (projectId) => call<MapsResponse>(`/api/projects/${enc(projectId)}/maps`),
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
