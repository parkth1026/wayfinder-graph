export class ApiError extends Error {
    status;
    code;
    action;
    retryable;
    backendId;
    constructor(status, envelope) {
        const e = envelope?.error ?? {};
        super(e.message ?? `HTTP ${status}`);
        this.status = status;
        this.code = e.code ?? "UNKNOWN";
        this.action = e.action ?? null;
        this.retryable = e.retryable ?? false;
        this.backendId = envelope?.backendId ?? null;
    }
    disposition() {
        return this.action?.label ? `${this.message}（${this.action.label}）` : this.message;
    }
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
async function call(path, { method = "GET", body } = {}) {
    // path 以 / 开头、basePath 以 / 结尾——直连形态（空 basePath）原样；反代形态去重斜杠，
    // 否则拼出 /c/{id}//api/… 会被 hub 当作非 API 路径回落成 SPA 首页（HTML），前端拿到 null 载荷。
    const url = basePath ? `${basePath}${path.replace(/^\/+/, "")}` : path;
    let response;
    try {
        response = await fetch(url, {
            method,
            headers: body !== undefined ? { "content-type": "application/json" } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
    }
    catch (cause) {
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
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch {
        json = null;
    }
    if (!response.ok)
        throw new ApiError(response.status, json);
    return json;
}
function queryString(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === "")
            continue;
        search.set(key, Array.isArray(value) ? value.join(",") : String(value));
    }
    const s = search.toString();
    return s ? `?${s}` : "";
}
const enc = (projectId) => encodeURIComponent(String(projectId));
export const api = {
    backend: () => call("/api/backend"),
    authCheck: () => call("/api/auth/check", { method: "POST", body: {} }),
    diagnostics: () => call("/api/diagnostics"),
    diagnosticsPackage: () => call("/api/diagnostics/package", { method: "POST" }),
    projects: () => call("/api/projects"),
    addProject: (address) => call("/api/projects", { method: "POST", body: { address } }),
    removeProject: (projectId) => call(`/api/projects/${enc(projectId)}`, { method: "DELETE" }),
    sync: (projectId, reason) => call(`/api/projects/${enc(projectId)}/sync`, {
        method: "POST",
        body: { reason },
    }),
    synclog: (projectId) => call(`/api/projects/${enc(projectId)}/synclog`),
    issues: (projectId, params) => call(`/api/projects/${enc(projectId)}/issues${queryString(params)}`),
    issueDetail: (projectId, iid, refresh = false) => call(`/api/projects/${enc(projectId)}/issues/${iid}${refresh ? "?refresh=notes" : ""}`),
    graph: (projectId, focus) => call(`/api/projects/${enc(projectId)}/graph${queryString({ focus })}`),
    maps: (projectId) => call(`/api/projects/${enc(projectId)}/maps`),
    projectDiscovery: (query) => call(`/api/project-discovery${queryString({ q: query })}`),
    discoveryProgress: () => call("/api/project-discovery/progress"),
    connections: () => call("/api/connections"),
    projectSelection: (projectId) => call("/api/project-selection", {
        method: "POST",
        body: { projectId: String(projectId) },
    }),
};
