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
export function hubConnections() {
    return call("/api/hub/connections", { hub: true });
}
export async function hubStart(connectionId) {
    const result = await call("/api/hub/connections/start", {
        hub: true, method: "POST", body: { connectionId },
    });
    if (result.connectionId !== connectionId || result.entry !== `/c/${enc(connectionId)}/`) {
        throw new Error("连接地址不匹配");
    }
    return result;
}
async function call(path, { method = "GET", body, signal, hub } = {}) {
    const url = !hub && basePath ? `${basePath}${path.replace(/^\/+/, "")}` : path;
    let response;
    try {
        response = await fetch(url, {
            method,
            signal,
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
const transport = {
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
    billboard: (projectId, params = {}, signal) => call(`/api/v2/projects/${enc(projectId)}/billboard${sharedFilterQuery(params)}`, { signal }),
    starMap: (projectId, params = {}, signal) => call(`/api/v2/projects/${enc(projectId)}/star-map${sharedFilterQuery(params)}`, { signal }),
    issueReader: (projectId, iid, options = {}) => call(`/api/v2/projects/${enc(projectId)}/issues/${iid}${queryString({
        navTag: options.navTag ?? undefined,
        refresh: options.refresh ? "notes" : undefined,
    })}`, { signal: options.signal }),
    operations: (projectId, signal) => call(`/api/v2/projects/${enc(projectId)}/operations`, { signal }),
    projectDiscovery: (query) => call(`/api/project-discovery${queryString({ q: query })}`),
    discoveryProgress: () => call("/api/project-discovery/progress"),
    connections: () => call("/api/connections"),
    projectSelection: (projectId) => call("/api/project-selection", {
        method: "POST",
        body: { projectId: String(projectId) },
    }),
};
export function accessKey(access) {
    if (!access?.bindingId || !access.principalId || !access.host ||
        !Number.isSafeInteger(access.authGeneration) || access.authGeneration < 1)
        return null;
    return JSON.stringify([access.bindingId, access.platform, access.host, access.principalId, access.authGeneration]);
}
export function createApi(current, denied) {
    async function checked(projectId, request, iid) {
        const { epoch, access } = current();
        let result;
        try {
            result = await request;
        }
        catch (error) {
            if (current().epoch === epoch && error instanceof ApiError &&
                (error.status === 401 || error.status === 403 || (iid == null && error.status === 404)))
                denied(error);
            throw error;
        }
        if (current().epoch !== epoch)
            throw new DOMException("项目已切换", "AbortError");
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
    async function command(id, path, body) {
        const { epoch, access } = current();
        const key = accessKey(access);
        if (!key)
            throw new Error("无法确认授权，已暂停提交。");
        try {
            const result = await call(path, {
                method: "POST", body: { ...body, expectedAccess: access },
            });
            if (String(result.projectId) !== String(id) || accessKey(result.operation?.accessContext) !== key) {
                throw new ApiError(409, { error: {
                        code: "AUTH_GENERATION_CHANGED", message: "回执授权与请求不符，请重新加载页面核对结果。",
                    } });
            }
            return result;
        }
        catch (error) {
            if (current().epoch === epoch && error instanceof ApiError &&
                (error.status === 401 || error.code === "AUTH_GENERATION_CHANGED"))
                denied(error);
            throw error;
        }
    }
    return {
        ...transport,
        billboard: (id, filters, signal) => checked(id, transport.billboard(id, filters, signal)),
        starMap: (id, filters, signal) => checked(id, transport.starMap(id, filters, signal)),
        issueReader: (id, iid, options) => checked(id, transport.issueReader(id, iid, options), iid),
        operations: (id, signal) => checked(id, transport.operations(id, signal)),
        submitCommand: (id, input, extra) => command(id, `/api/v2/projects/${enc(id)}/commands`, { ...input, workflowStatus: extra?.workflowStatus }),
        submitDraft: (id, op, overrides) => command(id, `/api/v2/projects/${enc(id)}/operations/${enc(op)}/submit`, overrides ?? {}),
        verifyOperation: (id, op, forceOutcome) => command(id, `/api/v2/projects/${enc(id)}/operations/${enc(op)}/verify`, { forceOutcome }),
    };
}
