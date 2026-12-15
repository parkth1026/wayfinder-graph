// SSE 订阅客户端：调度权在后端，窗口只订阅（A3–A6）。
// 订阅生命周期即调度信号：可见时连接（新消费者→必要时立刻补一轮 A4），
// 隐藏/关闭时断开（消费者归零→no-consumer idle A5）。
// 经 hub 反代时 URL 带 /c/{connectionId}/ 前缀（A15）；hub 侧无缓冲透传（api-mock §9）。
import { basePath } from "./api.js";
import { isPlainObject } from "./dom.js";
let current = null;
function isHelloPayload(d) {
    return (isPlainObject(d) &&
        typeof d.backendId === "string" &&
        typeof d.productVersion === "string" &&
        typeof d.consumers === "number");
}
function isRevisionEvent(d) {
    return (isPlainObject(d) &&
        typeof d.projectId === "string" &&
        typeof d.revision === "number" &&
        typeof d.at === "string" &&
        (!("changed" in d) ||
            d.changed === undefined ||
            (isPlainObject(d.changed) &&
                typeof d.changed.issues === "number" &&
                typeof d.changed.links === "number")));
}
function isHeartbeatEvent(d) {
    return (isPlainObject(d) &&
        typeof d.at === "string" &&
        (d.lastRoundRequests === null || typeof d.lastRoundRequests === "number") &&
        typeof d.conditionalHit === "boolean");
}
function isScheduleEvent(d) {
    return (isPlainObject(d) &&
        typeof d.projectId === "string" &&
        (d.phase === "active" || d.phase === "backoff" || d.phase === "idle") &&
        (d.nextSyncInMs === null || typeof d.nextSyncInMs === "number") &&
        typeof d.backoffStep === "number");
}
function isLinksReconciledEvent(d) {
    return (isPlainObject(d) &&
        typeof d.projectId === "string" &&
        typeof d.revision === "number" &&
        Array.isArray(d.reconciledIids) &&
        d.reconciledIids.every((n) => typeof n === "number") &&
        typeof d.staleRemaining === "number");
}
function isLinksReconcileBlockedEvent(d) {
    return (isPlainObject(d) &&
        typeof d.projectId === "string" &&
        typeof d.reason === "string" &&
        typeof d.retryable === "boolean");
}
function isSseErrorPayload(d) {
    return (isPlainObject(d) &&
        typeof d.backendId === "string" &&
        isPlainObject(d.error) &&
        typeof d.error.code === "string" &&
        typeof d.error.message === "string" &&
        (d.error.retryable === undefined || typeof d.error.retryable === "boolean"));
}
export function connectEvents(projectId, handlers) {
    disconnectEvents();
    if (projectId == null)
        return null;
    const source = new EventSource(`${basePath}api/events?projects=${encodeURIComponent(String(projectId))}`);
    current = source;
    const on = (name, fn) => {
        source.addEventListener(name, (event) => {
            if (source !== current || !(event instanceof MessageEvent) || typeof event.data !== "string") {
                return;
            }
            let parsed;
            try {
                parsed = JSON.parse(event.data);
            }
            catch {
                return;
            }
            fn(parsed);
        });
    };
    on("hello", (d) => {
        if (isHelloPayload(d))
            handlers.hello?.(d);
    });
    on("revision", (d) => {
        if (isRevisionEvent(d))
            handlers.revision?.(d);
    });
    on("heartbeat", (d) => {
        if (isHeartbeatEvent(d))
            handlers.heartbeat?.(d);
    });
    on("schedule", (d) => {
        if (isScheduleEvent(d))
            handlers.schedule?.(d);
    });
    on("links-reconciled", (d) => {
        if (isLinksReconciledEvent(d))
            handlers["links-reconciled"]?.(d);
    });
    on("links-reconcile-blocked", (d) => {
        if (isLinksReconcileBlockedEvent(d))
            handlers["links-reconcile-blocked"]?.(d);
    });
    on("error", (d) => {
        if (isSseErrorPayload(d))
            handlers.error?.(d);
    });
    source.onerror = (event) => {
        // 服务端的 `event: error`（业务错误，连接仍在）同样会触发 onerror：它是带 data 的 MessageEvent，
        // 已由上面的 error 监听处理，这里只处理真正的断线（普通 Event）。EventSource 会自动重连，
        // 重连成功后服务端先发 hello，宿主据此清掉断线状态。
        if (source !== current || event instanceof MessageEvent)
            return;
        handlers.dropped?.();
    };
    return source;
}
export function disconnectEvents() {
    if (current) {
        current.close();
        current = null;
    }
}
