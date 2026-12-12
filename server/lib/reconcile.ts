// 后台 links 补齐队列（B1–B7）：图端点即返本地快照，过期 links 转入这里按需补齐。
// 队列按 per-iid 去重集合管理（非按 scope 生命周期）：多窗口同项目不同 focus 时，
// 各窗口的过期 iid 进同一集合，共享 iid 只拉一次上游，任一窗口关闭都不取消其余窗口的补齐。
// followUps 与同步轮同语义被消费（B7）：staleRemaining 归零 == 关系验证完整。
// 受阻（限流/不可达）时对已完成部分落盘（B5）、推 links-reconcile-blocked，按退避梯重试。
import type { SyncEngine } from "./sync.ts";
import type { ProjectStore } from "./store.ts";
import { withUpstreamScope } from "./outlet.ts";
import { ApiError } from "./errors.ts";

/** 受阻重试的退避梯（自主边界）：15s → 30s → 60s → 120s → 300s。 */
const BACKOFF_LADDER_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

interface ProjectQueue {
  pending: Set<number>;
  draining: boolean;
  blocked: { reason: string; retryable: boolean; at: string } | null;
  backoffStep: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

export interface ReconciledEvent {
  projectId: string;
  revision: number;
  reconciledIids: number[];
  staleRemaining: number;
}

export interface BlockedEvent {
  projectId: string;
  reason: string;
  retryable: boolean;
}

/** 图响应 links 段（api-mock §6a）。staleIids 有界（≤64 量级），超界截断并置 truncated。 */
export const STALE_IIDS_CAP = 64;

export function staleIidsOf(store: ProjectStore, scopeIids: number[]): number[] {
  const out: number[] = [];
  for (const iid of scopeIids) {
    const issue = store.issue(iid);
    if (issue && issue.linksFetchedAtKey !== issue.updatedAt) out.push(iid);
  }
  return out;
}

interface ReconcilerDeps {
  getStore: (projectId: string) => ProjectStore;
  engine: () => SyncEngine | null;
  onReconciled: (event: ReconciledEvent) => void;
  onBlocked: (event: BlockedEvent) => void;
}

export class LinksReconciler {
  private queues = new Map<string, ProjectQueue>();
  private stopped = false;
  private deps: ReconcilerDeps;

  constructor(deps: ReconcilerDeps) {
    this.deps = deps;
  }

  private queueOf(projectId: string): ProjectQueue {
    let q = this.queues.get(projectId);
    if (!q) {
      q = {
        pending: new Set(),
        draining: false,
        blocked: null,
        backoffStep: 0,
        retryTimer: null,
      };
      this.queues.set(projectId, q);
    }
    return q;
  }

  /** 把图请求/同步轮发现的过期 iid 入队（去重），返回入队后的队列状态。不阻塞调用方。 */
  enqueue(projectId: string, iids: number[]): { pendingCount: number; draining: boolean } {
    const q = this.queueOf(projectId);
    for (const iid of iids) q.pending.add(iid);
    if (!iids.length) return { pendingCount: q.pending.size, draining: q.draining };
    if (!q.draining && q.retryTimer && q.pending.size) {
      // 受阻退避等待期间来了新需求：提前唤起重试（不爬退避梯——新需求代表用户在等）。
      // 限流 floor 仍由网关兜底：早醒不发上游请求。
      clearTimeout(q.retryTimer);
      q.retryTimer = setTimeout(() => {
        q.retryTimer = null;
        if (q.pending.size) void this.drain(projectId);
      }, 1000);
      q.retryTimer.unref?.();
      return { pendingCount: q.pending.size, draining: q.draining };
    }
    if (!q.draining && !q.retryTimer) void this.drain(projectId);
    return { pendingCount: q.pending.size, draining: q.draining };
  }

  stateOf(projectId: string): {
    pendingCount: number;
    draining: boolean;
    blocked: ProjectQueue["blocked"];
  } {
    const q = this.queues.get(projectId);
    return {
      pendingCount: q ? q.pending.size : 0,
      draining: q ? q.draining : false,
      blocked: q ? q.blocked : null,
    };
  }

  private scheduleRetry(projectId: string, earliestAt: number): void {
    const q = this.queueOf(projectId);
    if (q.retryTimer || this.stopped) return;
    const backoff = BACKOFF_LADDER_MS[Math.min(q.backoffStep, BACKOFF_LADDER_MS.length - 1)];
    const delay = Math.max(backoff, earliestAt - Date.now() + 250);
    q.backoffStep += 1;
    q.retryTimer = setTimeout(
      () => {
        q.retryTimer = null;
        if (q.pending.size) void this.drain(projectId);
      },
      Math.min(delay, 10 * 60_000),
    );
    q.retryTimer.unref?.();
  }

  private async drain(projectId: string): Promise<void> {
    const q = this.queueOf(projectId);
    if (q.draining || this.stopped) return;
    q.draining = true;
    const engine = this.deps.engine();
    if (!engine?.client) {
      q.draining = false;
      return;
    }
    q.blocked = null;
    const reconciled: number[] = [];
    const store = this.deps.getStore(projectId);
    const draft = store.fork();
    let commitAttempted = false;
    const publish = () => {
      commitAttempted = true;
      draft.data.revision++;
      store.commit(draft);
    };
    const drainScope: { holder: { requests: number; conditionalHits: number } | null } = {
      holder: null,
    };
    try {
      await withUpstreamScope(projectId, async (scope) => {
        drainScope.holder = scope; // 引用持有：结束时读终值（诊断自报用）
        store.roundWriteCount = 0; // 与同步轮同口径：本轮（本批补齐）的写盘计数从头算
        // 批量补齐走 background 池（C1 分类表：图 links 批量补齐 = background）。
        const CONCURRENCY = 6;
        for (;;) {
          const batch = [...q.pending];
          if (!batch.length) break;
          let next = 0;
          const workers = Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
            for (;;) {
              const index = next++;
              if (index >= batch.length) return;
              const iid = batch[index];
              q.pending.delete(iid);
              try {
                const followUps = await engine.reconcileLinks(
                  projectId,
                  draft,
                  iid,
                  { list: 0, links: 0, detail: 0, notes: 0 },
                  { linksAdded: [], linksRemoved: [] },
                );
                reconciled.push(iid);
                // followUps（原生父子差集）与同步轮同语义跟进（B7）。
                for (const n of followUps ?? []) q.pending.add(n);
              } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                  continue; // issue 已在上游消失：非受阻，跳过即可
                }
                q.pending.add(iid); // 放回队列，等待重试
                throw error;
              }
            }
          });
          // 等全部 worker 落定再判失败：避免半数 worker 仍在改 store 时进入 persist/受阻路径。
          const settled = await Promise.allSettled(workers);
          const failure = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
          if (failure) throw failure.reason;
        }
      });
      // 静默规则（H7）：links 队列无变化时不发事件；真有补齐完成才发 links-reconciled。
      if (reconciled.length) {
        publish();
        q.backoffStep = 0;
        // 诊断自报与同步轮同口径（io.lastRoundWriteCount 读取方无感）。
        const engine = this.deps.engine();
        if (engine)
          engine.lastRoundInfo = {
            projectId,
            requests: drainScope.holder?.requests ?? 0,
            conditionalHits: drainScope.holder?.conditionalHits ?? 0,
            writeCount: store.roundWriteCount,
            at: new Date().toISOString(),
          };
        this.deps.onReconciled({
          projectId,
          revision: store.revision,
          reconciledIids: reconciled,
          staleRemaining: q.pending.size,
        });
      }
    } catch (error) {
      // 中断时对已完成部分落盘（B5），推 links-reconcile-blocked（含原因与是否可重试）。
      if (reconciled.length && !commitAttempted) {
        try { publish(); } catch (commitError) {
          error = commitError;
          for (const iid of reconciled) q.pending.add(iid);
        }
      } else if (commitAttempted) {
        for (const iid of reconciled) q.pending.add(iid);
      }
      if (this.stopped) return;
      const api = error instanceof ApiError ? error : null;
      const retryAfterUntil = (error as { retryAfterUntil?: number } | undefined)?.retryAfterUntil;
      const reason =
        api?.code === "RATE_LIMITED" || (error as { outletRetryAfter?: boolean })?.outletRetryAfter
          ? "RATE_LIMITED"
          : (api?.code ?? "UPSTREAM_UNAVAILABLE");
      q.blocked = { reason, retryable: true, at: new Date().toISOString() };
      this.deps.onBlocked({ projectId, reason, retryable: true });
      this.scheduleRetry(projectId, typeof retryAfterUntil === "number" ? retryAfterUntil : 0);
    } finally {
      q.draining = false;
      // 丢唤醒窗口闭合：空快照 break 之后、本位复位之前入队的 iid，enqueue 的两个调度
      // 分支都看不到（draining=true 且 retryTimer=null）；落定后复查一次，非空即续排。
      if (q.pending.size && !this.stopped && !q.retryTimer) void this.drain(projectId);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const [, q] of this.queues) {
      if (q.retryTimer) clearTimeout(q.retryTimer);
      q.retryTimer = null;
    }
  }
}
