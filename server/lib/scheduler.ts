// 后端同步调度器：调度权在后端，窗口只订阅（A3–A6）。
// 退避阶梯 15s→30s→60s→120s→300s 封顶：无变化拉长、有变化或新消费者重置。
// 无 SSE 订阅时停止前台轮询。Hub 托管连接每 5 分钟按同一预算检查已同步项目。
// 稳态预算（P14）：自动轮按项目核算最近一小时经出口发出的请求，预计超出 60 次时顺延到窗口滑出，
// 上游持续变化也打不穿预算；手动刷新是用户动作，不受顺延，但计入核算。
import type { Backend } from "./api.ts";
import { ApiError } from "./errors.ts";
import { projectRequestsWithin } from "./outlet.ts";

export const BACKOFF_LADDER_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
export const STEADY_BUDGET_PER_HOUR = 60;
const HOUR_MS = 60 * 60 * 1000;

export interface SchedulePhase {
  phase: "active" | "backoff" | "idle";
  backoffStep: number;
  currentIntervalMs: number | null;
  nextSyncAt: string | null;
  /** 因稳态预算顺延（本小时额度将用尽）。 */
  budgetDeferred?: boolean;
}

interface ProjectSchedule {
  backoffStep: number;
  timer: ReturnType<typeof setTimeout> | null;
  dueAt: number | null;
  lastRoundAt: number | null;
  /** 最近一轮自动轮的上游请求数：预算判定用它预估下一轮代价。 */
  lastRoundCost: number;
  budgetDeferred: boolean;
  inflight: boolean;
  subscribers: Set<number>;
}

export interface SchedulerEvents {
  heartbeat(
    projectId: string,
    info: { at: string; lastRoundRequests: number | null; conditionalHit: boolean },
  ): void;
  schedule(projectId: string, phase: SchedulePhase): void;
  /** unexpected=true 表示调度器自身异常（非上游业务错误）：发完 error 后应关闭该项目的流（api-mock §1d）。 */
  error(error: { projectId: string; code: string; message: string; unexpected: boolean }): void;
}

export class SyncScheduler {
  private backend: Backend;
  private events: SchedulerEvents;
  private schedules = new Map<string, ProjectSchedule>();
  private nextSubscriberId = 1;
  /** 验收/受控环境的时间缩放（config.sync.intervalScale，默认 1=真实节奏）；预算窗口同比缩放。 */
  intervalScale: number;
  private stopped = false;
  private maintenance?: NodeJS.Timeout;

  constructor(backend: Backend, events: SchedulerEvents, intervalScale = 1) {
    this.backend = backend;
    this.events = events;
    this.intervalScale = Math.max(0.001, intervalScale || 1);
  }

  watchJoinedProjects(): void {
    const run = async () => {
      try {
        for (const project of this.backend.projects) {
          if (this.stopped || this.backend.authError) break;
          const id = String(project.id);
          if (!project.membership || this.consumers(id)) continue;
          const store = this.backend.store(id);
          if (!store.lastSuccessAt || store.data.syncState === "forbidden") continue;
          await this.runRound(id, "catchup");
        }
      } catch {
        this.backend.logger?.warn("schedule", "后台检查失败，下轮重试");
      } finally {
        if (!this.stopped) this.maintenance = setTimeout(run, this.ladderMs(4)).unref();
      }
    };
    this.maintenance = setTimeout(run, this.ladderMs(4)).unref();
  }

  private stateOf(projectId: string): ProjectSchedule {
    let state = this.schedules.get(projectId);
    if (!state) {
      state = {
        backoffStep: 0,
        timer: null,
        dueAt: null,
        lastRoundAt: null,
        lastRoundCost: 1,
        budgetDeferred: false,
        inflight: false,
        subscribers: new Set(),
      };
      this.schedules.set(projectId, state);
    }
    return state;
  }

  consumers(projectId: string): number {
    return this.stateOf(projectId).subscribers.size;
  }

  totalConsumers(): number {
    let n = 0;
    for (const state of this.schedules.values()) n += state.subscribers.size;
    return n;
  }

  /** 预算窗口（受 intervalScale 缩放：验收里一个「小时」是 3600s × scale）。 */
  budgetWindowMs(): number {
    return Math.max(1, Math.round(HOUR_MS * this.intervalScale));
  }

  phaseOf(projectId: string): SchedulePhase {
    const state = this.stateOf(projectId);
    if (!state.subscribers.size)
      return {
        phase: "idle",
        backoffStep: state.backoffStep,
        currentIntervalMs: null,
        nextSyncAt: null,
      };
    const interval =
      state.dueAt != null
        ? Math.max(0, state.dueAt - Date.now())
        : this.ladderMs(state.backoffStep);
    return {
      phase: state.backoffStep === 0 && !state.budgetDeferred ? "active" : "backoff",
      backoffStep: state.backoffStep,
      currentIntervalMs: interval,
      nextSyncAt: state.dueAt != null ? new Date(state.dueAt).toISOString() : null,
      ...(state.budgetDeferred ? { budgetDeferred: true } : {}),
    };
  }

  /** 阶梯间隔（受 intervalScale 缩放）；诊断需要读取，公开。 */
  ladderMs(step: number): number {
    const clamped = Math.min(step, BACKOFF_LADDER_MS.length - 1);
    return Math.max(1, Math.round(BACKOFF_LADDER_MS[clamped] * this.intervalScale));
  }

  /** SSE 订阅到达：新消费者的第一个订阅若距上轮超过基础间隔的一半，立刻补一轮（A4）。 */
  subscribe(projectId: string): number {
    const state = this.stateOf(projectId);
    const id = this.nextSubscriberId++;
    const wasEmpty = state.subscribers.size === 0;
    state.subscribers.add(id);
    if (wasEmpty) {
      state.backoffStep = 0;
      const staleMs = state.lastRoundAt == null ? Infinity : Date.now() - state.lastRoundAt;
      if (staleMs > this.ladderMs(0) / 2) {
        void this.runRound(projectId, "foreground");
      } else {
        this.armTimer(projectId, this.ladderMs(0) - staleMs);
      }
      this.events.schedule(projectId, this.phaseOf(projectId));
    }
    return id;
  }

  unsubscribe(projectId: string, id: number): void {
    const state = this.schedules.get(projectId);
    if (!state) return;
    state.subscribers.delete(id);
    if (!state.subscribers.size) {
      // no-consumer idle：不轮询，窗口回来（重新订阅）立刻恢复（A5）。
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.dueAt = null;
      this.events.schedule(projectId, this.phaseOf(projectId));
    }
  }

  /** 手动刷新（POST /sync）走同一轮次：结果反馈给全部消费者并重置退避。 */
  notifyExternalRound(projectId: string, changedCount: number): void {
    const state = this.stateOf(projectId);
    state.lastRoundAt = Date.now();
    if (state.subscribers.size) {
      if (changedCount > 0) state.backoffStep = 0;
      this.armTimer(projectId);
      this.events.schedule(projectId, this.phaseOf(projectId));
    }
  }

  private armTimer(projectId: string, delayMs?: number): void {
    const state = this.stateOf(projectId);
    if (this.stopped || !state.subscribers.size) return;
    if (state.timer) clearTimeout(state.timer);
    const interval = Math.max(1, Math.round(delayMs ?? this.ladderMs(state.backoffStep)));
    state.dueAt = Date.now() + interval;
    state.timer = setTimeout(() => {
      state.timer = null;
      state.dueAt = null;
      void this.runRound(projectId, "scheduled");
    }, interval);
  }

  /** 稳态预算判定：本窗口已用 + 预计本轮代价 > 预算 → 返回应顺延到的时刻；否则 null。
   * 窗口内尚无请求时不顺延（单轮代价本身超预算的全量兜底轮也要能跑，跑完后本窗口停摆）。 */
  private budgetDeferUntil(projectId: string, state: ProjectSchedule): number | null {
    const windowMs = this.budgetWindowMs();
    const { count, oldestAt } = projectRequestsWithin(projectId, windowMs);
    if (count === 0 || count + Math.max(1, state.lastRoundCost) <= STEADY_BUDGET_PER_HOUR)
      return null;
    return (oldestAt ?? Date.now()) + windowMs + 1;
  }

  async runRound(projectId: string, reason: string): Promise<void> {
    const state = this.stateOf(projectId);
    if (state.inflight || this.stopped) return;
    const deferUntil = this.budgetDeferUntil(projectId, state);
    if (deferUntil != null) {
      if (!state.budgetDeferred)
        this.backend.logger?.info(
          "schedule",
          `project=${projectId} 稳态预算将用尽（${STEADY_BUDGET_PER_HOUR} 次/小时），自动轮顺延 ${Math.round((deferUntil - Date.now()) / 1000)}s`,
        );
      state.budgetDeferred = true;
      this.armTimer(projectId, Math.max(this.ladderMs(state.backoffStep), deferUntil - Date.now()));
      this.events.schedule(projectId, this.phaseOf(projectId));
      return;
    }
    state.budgetDeferred = false;
    state.inflight = true;
    try {
      const store = this.backend.store(projectId);
      const result = await this.backend.syncEngine.sync(projectId, store, { reason });
      if (this.stopped || !this.backend.findProject(projectId)?.membership) return;
      state.lastRoundAt = Date.now();
      state.lastRoundCost = Math.max(1, result.requests.upstream ?? 1);
      const changed =
        result.changes.added.length +
        result.changes.updated.length +
        result.changes.removed.length +
        result.changes.linksAdded.length +
        result.changes.linksRemoved.length;
      if (changed > 0) {
        if (reason === "catchup") this.backend.collectNotifications(projectId, result);
        state.backoffStep = 0;
        // P10：revision 只在真有变化时发；「还活着、刚检查过」由 heartbeat 负责。
        this.backend.broadcastRevision(projectId, result);
      } else {
        const previous = state.backoffStep;
        state.backoffStep = Math.min(state.backoffStep + 1, BACKOFF_LADDER_MS.length - 1);
        if (state.backoffStep !== previous && state.backoffStep === BACKOFF_LADDER_MS.length - 1)
          this.backend.logger?.info("schedule", `project=${projectId} 连续无变化，退避到封顶档`);
        this.events.heartbeat(projectId, {
          at: new Date().toISOString(),
          lastRoundRequests: result.requests.upstream ?? null,
          conditionalHit: result.requests.notModified === true,
        });
      }
      this.armTimer(projectId);
      this.events.schedule(projectId, this.phaseOf(projectId));
    } catch (error) {
      if (this.stopped) return;
      state.lastRoundAt = Date.now();
      state.backoffStep = Math.min(state.backoffStep + 1, BACKOFF_LADDER_MS.length - 1);
      const unexpected = !(error instanceof ApiError);
      const code = unexpected ? "UPSTREAM_UNAVAILABLE" : error.code;
      const message = unexpected ? "内部错误" : error.message;
      if (unexpected)
        this.backend.logger?.error(
          "schedule",
          `project=${projectId} unhandled ${(error as Error)?.stack ?? String(error)}`,
        );
      this.events.error({ projectId, code, message, unexpected });
      this.armTimer(projectId);
      this.events.schedule(projectId, this.phaseOf(projectId));
    } finally {
      state.inflight = false;
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.maintenance);
    for (const state of this.schedules.values()) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.dueAt = null;
    }
  }
}
