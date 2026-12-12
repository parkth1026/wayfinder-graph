// SSE 订阅客户端：调度权在后端，窗口只订阅（A3–A6）。
// 订阅生命周期即调度信号：可见时连接（新消费者→必要时立刻补一轮 A4），
// 隐藏/关闭时断开（消费者归零→no-consumer idle A5）。
// 经 hub 反代时 URL 带 /c/{connectionId}/ 前缀（A15）；hub 侧无缓冲透传（api-mock §9）。

export interface RevisionEvent {
  projectId: string;
  revision: number;
  changed: { issues: number; links: number };
  at: string;
}

export interface HeartbeatEvent {
  at: string;
  lastRoundRequests: number | null;
  conditionalHit: boolean;
}

export interface ScheduleEvent {
  projectId: string;
  phase: "active" | "backoff" | "idle";
  nextSyncInMs: number | null;
  backoffStep: number;
}

/** links-reconciled（api-mock §6b）：事件=通知，不含增量边数据；前端幂等 refetch。
 * revision 仅作 monotonic guard：补齐不递增 revision，前端忽略 revision < 已应用最大值的事件。 */
export interface LinksReconciledEvent {
  projectId: string;
  revision: number;
  reconciledIids: number[];
  staleRemaining: number;
}

/** links-reconcile-blocked：后台补齐受阻（限流/不可达），角标转「复验受阻 · 稍后重试」。 */
export interface LinksReconcileBlockedEvent {
  projectId: string;
  reason: string;
  retryable: boolean;
}

export interface SseHandlers {
  hello?: (data: { backendId: string; productVersion: string; consumers: number }) => void;
  revision?: (data: RevisionEvent) => void;
  heartbeat?: (data: HeartbeatEvent) => void;
  schedule?: (data: ScheduleEvent) => void;
  "links-reconciled"?: (data: LinksReconciledEvent) => void;
  "links-reconcile-blocked"?: (data: LinksReconcileBlockedEvent) => void;
  error?: (data: {
    error: { code: string; message: string; retryable?: boolean };
    backendId: string;
  }) => void;
  dropped?: () => void;
}

import { basePath } from "./api.js";

let current: EventSource | null = null;

export function connectEvents(
  projectId: string | number | null,
  handlers: SseHandlers,
): EventSource {
  disconnectEvents();
  if (projectId == null) return null as unknown as EventSource;
  const source = new EventSource(
    `${basePath}api/events?projects=${encodeURIComponent(String(projectId))}`,
  );
  current = source;
  const on = (name: string, fn: (data: unknown) => void) => {
    source.addEventListener(name, (event) => {
      if (source !== current) return;
      try {
        fn(JSON.parse((event as MessageEvent).data));
      } catch {
        /* 非法载荷忽略 */
      }
    });
  };
  on("hello", (d) => handlers.hello?.(d as Parameters<NonNullable<SseHandlers["hello"]>>[0]));
  on("revision", (d) => handlers.revision?.(d as RevisionEvent));
  on("heartbeat", (d) => handlers.heartbeat?.(d as HeartbeatEvent));
  on("schedule", (d) => handlers.schedule?.(d as ScheduleEvent));
  on("links-reconciled", (d) => handlers["links-reconciled"]?.(d as LinksReconciledEvent));
  on("links-reconcile-blocked", (d) =>
    handlers["links-reconcile-blocked"]?.(d as LinksReconcileBlockedEvent),
  );
  on("error", (d) => handlers.error?.(d as Parameters<NonNullable<SseHandlers["error"]>>[0]));
  source.onerror = (event) => {
    // 服务端的 `event: error`（业务错误，连接仍在）同样会触发 onerror：它是带 data 的 MessageEvent，
    // 已由上面的 error 监听处理，这里只处理真正的断线（普通 Event）。EventSource 会自动重连，
    // 重连成功后服务端先发 hello，宿主据此清掉断线状态。
    if (source !== current || event instanceof MessageEvent) return;
    handlers.dropped?.();
  };
  return source;
}

export function disconnectEvents(): void {
  if (current) {
    current.close();
    current = null;
  }
}
