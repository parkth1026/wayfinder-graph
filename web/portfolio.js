import { accessKey, ApiError, connectionId } from "./api.js";
function changed() {
    return new ApiError(403, { error: { code: "IDENTITY_CHANGED", message: "连接授权已变化，请重新选择仓库范围。" } });
}
function entry(id) {
    if (!id || id === "." || id === "..")
        throw changed();
    return "/c/" + encodeURIComponent(id) + "/";
}
async function read(path, signal, access) {
    const response = await fetch(path, {
        signal, mode: "same-origin", redirect: "error", cache: "no-store",
        headers: access ? { "x-wayfinder-access": encodeURIComponent(JSON.stringify(access)) } : undefined,
    });
    if (!response.ok) {
        const error = await response.json().catch(() => null);
        if (access && error?.backendId != null && error.backendId !== access.bindingId)
            throw changed();
        throw new ApiError(response.status, error);
    }
    return response.json();
}
function eligible(card) {
    return connectionId && card.connectionId !== connectionId && card.running && !card.starting &&
        !card.directOnly && !!card.identityId && !!card.host;
}
/** Only the explicit connection picker reads the Hub directory. */
export async function listPortfolioConnections(signal) {
    if (!connectionId)
        return [];
    const directory = await read("/api/hub/connections", signal);
    return directory.connections.filter(eligible);
}
export async function joinPortfolioConnection(card, signal) {
    if (!eligible(card))
        throw changed();
    const info = await read(entry(card.connectionId) + "api/backend", signal);
    const access = info.accessContext;
    if (info.auth?.status !== "ready" || !accessKey(access) ||
        card.connectionId !== info.backendId || info.backendId !== access.bindingId ||
        card.platform !== info.platform || info.platform !== access.platform ||
        card.identityId !== info.identityId || info.identityId !== access.principalId ||
        card.host.toLowerCase() !== access.host)
        throw changed();
    return access;
}
/** Read the explicitly locked handoff target from its own connection without refreshing upstream. */
export async function fetchPortfolioIssue(project, iid, signal) {
    const { accessContext, projectId } = project;
    if (!accessKey(accessContext) || !/^\d+$/.test(projectId) || !Number.isSafeInteger(iid) || iid < 1)
        throw changed();
    const baseUrl = connectionId ? entry(accessContext.bindingId) : "/";
    const result = await read(baseUrl + "api/v2/projects/" + projectId + "/issues/" + iid, signal, accessContext);
    signal?.throwIfAborted();
    if (result.contractVersion !== "v2" || result.backendId !== accessContext.bindingId ||
        result.platform !== accessContext.platform || result.identityId !== accessContext.principalId ||
        accessKey(result.accessContext) !== accessKey(accessContext) ||
        result.projectId !== projectId || result.data.projectId !== projectId ||
        result.data.issue.projectId !== projectId || result.data.issue.iid !== iid ||
        result.data.navigation.issueIid !== iid || result.resourceKey !== "project:" + projectId + ":issue:" + iid ||
        !result.resourceState.available || result.resourceState.permissionState !== "verified")
        throw changed();
    return result;
}
export async function loadPortfolio({ access, connections = [], filters, signal }) {
    if (!accessKey(access) || (connectionId && connectionId !== access.bindingId))
        throw changed();
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filters ?? {})) {
        if (value != null && value !== "")
            query.set(name, String(value));
    }
    const load = async (expected) => {
        if (!accessKey(expected))
            throw changed();
        const baseUrl = connectionId ? entry(expected.bindingId) : "/";
        const response = await read(baseUrl + "api/v2/portfolio?" + query, signal, expected);
        if (response.contractVersion !== "v2" || response.backendId !== expected.bindingId ||
            response.platform !== expected.platform || response.identityId !== expected.principalId ||
            accessKey(response.accessContext) !== accessKey(expected))
            throw changed();
        const seen = new Set();
        return response.projects.map(project => {
            if (project.platform !== expected.platform || typeof project.projectId !== "string" ||
                !/^\d+$/.test(project.projectId) || seen.has(project.projectId) ||
                project.resourceState.permissionState === "forbidden")
                throw changed();
            seen.add(project.projectId);
            return { ...project, baseUrl, connectionId: expected.bindingId, accessContext: expected };
        });
    };
    const selected = new Map();
    for (const peer of connections) {
        if (peer.bindingId !== access.bindingId)
            selected.set(peer.bindingId, peer);
    }
    const projects = await load(access);
    const unavailable = [];
    if (!connectionId)
        return { projects, unavailable: [...selected.keys()] };
    const peers = await Promise.all([...selected.values()].map(async (peer) => {
        try {
            return await load(peer);
        }
        catch {
            signal?.throwIfAborted();
            unavailable.push(peer.bindingId);
            return [];
        }
    }));
    signal?.throwIfAborted();
    return { projects: projects.concat(...peers), unavailable };
}
