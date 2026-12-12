// SSE 订阅客户端：调度权在后端，窗口只订阅（A3–A6）。
// 订阅生命周期即调度信号：可见时连接（新消费者→必要时立刻补一轮 A4），
// 隐藏/关闭时断开（消费者归零→no-consumer idle A5）。
// 经 hub 反代时 URL 带 /c/{connectionId}/ 前缀（A15）；hub 侧无缓冲透传（api-mock §9）。
import { basePath } from "./api.js";
let current = null;
export function connectEvents(projectId, handlers) {
    disconnectEvents();
    if (projectId == null)
        return null;
    const source = new EventSource(`${basePath}api/events?projects=${encodeURIComponent(String(projectId))}`);
    current = source;
    const on = (name, fn) => {
        source.addEventListener(name, (event) => {
            if (source !== current)
                return;
            try {
                fn(JSON.parse(event.data));
            }
            catch {
                /* 非法载荷忽略 */
            }
        });
    };
    on("hello", (d) => handlers.hello?.(d));
    on("revision", (d) => handlers.revision?.(d));
    on("heartbeat", (d) => handlers.heartbeat?.(d));
    on("schedule", (d) => handlers.schedule?.(d));
    on("links-reconciled", (d) => handlers["links-reconciled"]?.(d));
    on("links-reconcile-blocked", (d) => handlers["links-reconcile-blocked"]?.(d));
    on("error", (d) => handlers.error?.(d));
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
