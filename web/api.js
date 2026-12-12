const proxyMatch = typeof location !== "undefined" ? location.pathname.match(/^\/c\/([^/]+)\//) : null;
export const connectionId = proxyMatch ? decodeURIComponent(proxyMatch[1]) : null;
export const basePath = proxyMatch ? proxyMatch[0] : "";
export class ApiError extends Error {
    status;
    code;
    retryable;
    action;
    backendId;
    conflictDiffs;
    constructor(status, payload) {
        const err = payload?.error ?? { code: "HTTP_ERROR", message: `HTTP ${status}` };
        super(err.message);
        this.status = status;
        this.code = err.code;
        this.retryable = Boolean(err.retryable);
        this.action = err.action ?? null;
        this.backendId = payload?.backendId ?? null;
    }
    disposition() {
        if (!this.action)
            return this.message;
        return `${this.message} — ${this.action.label}`;
    }
}
export async function hubConnections() {
    if (connectionId === null)
        return null;
    const response = await fetch("/api/hub/connections");
    if (!response.ok)
        return null;
    return (await response.json());
}
export async function hubSelectConnection(targetId) {
    const response = await fetch(`/api/hub/connections/${enc(targetId)}/select`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
    });
    return (await response.json());
}
async function call(path, { method = "GET", body } = {}) {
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
function enc(value) {
    return encodeURIComponent(String(value));
}
function queryString(params) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null || v === "")
            continue;
        if (Array.isArray(v)) {
            if (v.length > 0)
                sp.set(k, v.join(","));
            continue;
        }
        sp.set(k, String(v));
    }
    const s = sp.toString();
    return s ? `?${s}` : "";
}
function sharedFilterQuery(params = {}) {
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
export const api = {
    backend: () => call("/api/backend"),
    authCheck: () => call("/api/auth/check", { method: "POST" }),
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
    billboard: (projectId, params = {}) => call(`/api/v2/projects/${enc(projectId)}/billboard${sharedFilterQuery(params)}`),
    starMap: (projectId, params = {}) => call(`/api/v2/projects/${enc(projectId)}/star-map${sharedFilterQuery(params)}`),
    issueReader: (projectId, iid, options = {}) => call(`/api/v2/projects/${enc(projectId)}/issues/${iid}${queryString({
        navTag: options.navTag ?? undefined,
        refresh: options.refresh ? "notes" : undefined,
    })}`),
    operations: (projectId) => call(`/api/v2/projects/${enc(projectId)}/operations`),
    submitCommand: (projectId, input, extra) => call(`/api/v2/projects/${enc(projectId)}/commands`, {
        method: "POST",
        body: { ...input, workflowStatus: extra?.workflowStatus ?? undefined },
    }),
    submitDraft: (projectId, operationId, overrides) => call(`/api/v2/projects/${enc(projectId)}/operations/${encodeURIComponent(operationId)}/submit`, {
        method: "POST",
        body: overrides ?? {},
    }),
    verifyOperation: (projectId, operationId, forceOutcome) => call(`/api/v2/projects/${enc(projectId)}/operations/${encodeURIComponent(operationId)}/verify`, {
        method: "POST",
        body: forceOutcome ? { forceOutcome } : {},
    }),
    projectDiscovery: (query) => call(`/api/project-discovery${queryString({ q: query })}`),
    discoveryProgress: () => call("/api/project-discovery/progress"),
    connections: () => call("/api/connections"),
    projectSelection: (projectId) => call("/api/project-selection", {
        method: "POST",
        body: { projectId: String(projectId) },
    }),
};
