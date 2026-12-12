// TraySupervisor（纯受控守护状态机，可注入时钟与生命周期钩子）与
// NotificationCatchupDeduplicator（睡眠/断网恢复后个人相关变化合并去重补提醒）。
import type { Platform } from "../../shared/types.ts";

export type TraySupervisorState =
  | "stopped-by-user"
  | "starting"
  | "running"
  | "backing-off"
  | "failed-awaiting-user";

export type UpstreamDegradedKind = "OFFLINE" | "AUTH_EXPIRED" | "RATE_LIMITED";

export interface UpstreamDegradedDiagnostic {
  connectionId: string;
  kind: UpstreamDegradedKind;
  message: string;
  retryAtMs: number | null;
  observedAtMs: number;
}

export interface SupervisedInstanceHandle {
  instanceId: string;
  pid: number;
  port: number;
}

export interface LocalHealthProbeResult {
  healthy: boolean;
  reason?: string;
}

export interface TraySupervisorOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRestartsInWindow?: number;
  windowMs?: number;
  stableObserveMs?: number;
  maxJitterRatio?: number;
  now?: () => number;
  random?: () => number;
  spawnService: () => Promise<SupervisedInstanceHandle>;
  stopService?: (instance: SupervisedInstanceHandle) => Promise<void>;
  probeLocalHealth: (instance: SupervisedInstanceHandle) => Promise<LocalHealthProbeResult>;
  verifyOldInstanceReleased: (previous: SupervisedInstanceHandle | null) => Promise<boolean>;
}

export interface TraySupervisorSnapshot {
  state: TraySupervisorState;
  activeInstance: SupervisedInstanceHandle | null;
  consecutiveFailures: number;
  restartsInWindow: number;
  nextRestartAtMs: number | null;
  healthySinceMs: number | null;
  stableWindowReached: boolean;
  totalSpawnCount: number;
  lastFailureReason: string | null;
  upstreamDiagnostics: Record<string, UpstreamDegradedDiagnostic>;
}

export class TraySupervisor {
  baseDelayMs: number;
  maxDelayMs: number;
  maxRestartsInWindow: number;
  windowMs: number;
  stableObserveMs: number;
  maxJitterRatio: number;
  now: () => number;
  random: () => number;

  spawnServiceHook: () => Promise<SupervisedInstanceHandle>;
  stopServiceHook: ((instance: SupervisedInstanceHandle) => Promise<void>) | null;
  probeLocalHealthHook: (instance: SupervisedInstanceHandle) => Promise<LocalHealthProbeResult>;
  verifyOldInstanceReleasedHook: (previous: SupervisedInstanceHandle | null) => Promise<boolean>;

  state: TraySupervisorState;
  activeInstance: SupervisedInstanceHandle | null;
  previousExitedInstance: SupervisedInstanceHandle | null;
  consecutiveFailures: number;
  restartTimestampsMs: number[];
  nextRestartAtMs: number | null;
  healthySinceMs: number | null;
  stableWindowReached: boolean;
  totalSpawnCount: number;
  lastFailureReason: string | null;
  upstreamDiagnostics: Map<string, UpstreamDegradedDiagnostic>;

  constructor(options: TraySupervisorOptions) {
    this.baseDelayMs = Math.max(10, options.baseDelayMs ?? 1000);
    this.maxDelayMs = Math.max(this.baseDelayMs, options.maxDelayMs ?? 30_000);
    this.maxRestartsInWindow = Math.max(1, options.maxRestartsInWindow ?? 5);
    this.windowMs = Math.max(1000, options.windowMs ?? 10 * 60_000);
    this.stableObserveMs = Math.max(0, options.stableObserveMs ?? 60_000);
    this.maxJitterRatio = Math.min(1, Math.max(0, options.maxJitterRatio ?? 0));
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());

    this.spawnServiceHook = options.spawnService;
    this.stopServiceHook = options.stopService ?? null;
    this.probeLocalHealthHook = options.probeLocalHealth;
    this.verifyOldInstanceReleasedHook = options.verifyOldInstanceReleased;

    this.state = "stopped-by-user";
    this.activeInstance = null;
    this.previousExitedInstance = null;
    this.consecutiveFailures = 0;
    this.restartTimestampsMs = [];
    this.nextRestartAtMs = null;
    this.healthySinceMs = null;
    this.stableWindowReached = false;
    this.totalSpawnCount = 0;
    this.lastFailureReason = null;
    this.upstreamDiagnostics = new Map();
  }

  getSnapshot(): TraySupervisorSnapshot {
    const nowMs = this.now();
    this.pruneRestartWindow(nowMs);
    return {
      state: this.state,
      activeInstance: this.activeInstance ? { ...this.activeInstance } : null,
      consecutiveFailures: this.consecutiveFailures,
      restartsInWindow: this.restartTimestampsMs.length,
      nextRestartAtMs: this.nextRestartAtMs,
      healthySinceMs: this.healthySinceMs,
      stableWindowReached: this.stableWindowReached,
      totalSpawnCount: this.totalSpawnCount,
      lastFailureReason: this.lastFailureReason,
      upstreamDiagnostics: Object.fromEntries(this.upstreamDiagnostics.entries()),
    };
  }

  /** 启动初始受管服务进程（仅当处于 stopped-by-user 时）。 */
  async start(): Promise<TraySupervisorSnapshot> {
    if (this.state === "running" || this.state === "starting") {
      return this.getSnapshot();
    }
    this.consecutiveFailures = 0;
    this.restartTimestampsMs = [];
    this.nextRestartAtMs = null;
    this.lastFailureReason = null;
    await this.attemptSpawn(/* isRestart */ false);
    return this.getSnapshot();
  }

  /** 用户在达到重启上限（failed-awaiting-user）或停止后手动点击重试：开启全新的有界周期。 */
  async userRetry(): Promise<TraySupervisorSnapshot> {
    this.consecutiveFailures = 0;
    this.restartTimestampsMs = [];
    this.nextRestartAtMs = null;
    this.lastFailureReason = null;
    await this.attemptSpawn(/* isRestart */ false);
    return this.getSnapshot();
  }

  /** 用户显式退出/停止：进入 stopped-by-user，后续子进程退出绝不触发自动拉起。 */
  async userStop(): Promise<TraySupervisorSnapshot> {
    const current = this.activeInstance;
    this.state = "stopped-by-user";
    this.activeInstance = null;
    this.previousExitedInstance = current;
    this.nextRestartAtMs = null;
    this.healthySinceMs = null;
    this.stableWindowReached = false;
    if (current && this.stopServiceHook) {
      await this.stopServiceHook(current);
    }
    return this.getSnapshot();
  }

  /** 子进程意外退出通知：若非 stopped-by-user，则进入有界指数退避或上限熔断。 */
  onProcessExit(reason = "process exited unexpectedly"): TraySupervisorSnapshot {
    if (this.state === "stopped-by-user" || this.state === "failed-awaiting-user") {
      this.activeInstance = null;
      return this.getSnapshot();
    }
    if (this.activeInstance) {
      this.previousExitedInstance = this.activeInstance;
      this.activeInstance = null;
    }
    this.healthySinceMs = null;
    this.stableWindowReached = false;
    this.scheduleBackoffOrTripLimit(reason);
    return this.getSnapshot();
  }

  /**
   * 推进状态机心跳：
   * - 在 running 状态下探测本地 `/api/health`：健康且持续满 stableObserveMs 后才清零 consecutiveFailures；
   *   本地不可达则视为本地服务故障并调度退避重启。
   * - 在 backing-off 状态下若退避到期：先核验旧进程已退出且分区锁已释放，未释放则顺延等待，释放后拉起新实例。
   */
  async tick(): Promise<TraySupervisorSnapshot> {
    const nowMs = this.now();

    if (this.state === "running" && this.activeInstance) {
      let probe: LocalHealthProbeResult;
      try {
        probe = await this.probeLocalHealthHook(this.activeInstance);
      } catch (err) {
        probe = {
          healthy: false,
          reason: err instanceof Error ? err.message : String(err),
        };
      }

      if (!probe.healthy) {
        const crashed = this.activeInstance;
        this.previousExitedInstance = crashed;
        this.activeInstance = null;
        this.healthySinceMs = null;
        this.stableWindowReached = false;
        if (this.stopServiceHook) {
          try {
            await this.stopServiceHook(crashed);
          } catch {
            /* best-effort terminate unresponsive local process */
          }
        }
        this.scheduleBackoffOrTripLimit(probe.reason ?? "local /api/health unreachable");
        return this.getSnapshot();
      }

      if (this.healthySinceMs === null) {
        this.healthySinceMs = nowMs;
      }
      if (nowMs - this.healthySinceMs >= this.stableObserveMs) {
        this.stableWindowReached = true;
        this.consecutiveFailures = 0;
      }
      return this.getSnapshot();
    }

    if (this.state === "backing-off" && this.nextRestartAtMs !== null && nowMs >= this.nextRestartAtMs) {
      const released = await this.verifyOldInstanceReleasedHook(this.previousExitedInstance);
      if (!released) {
        // 旧进程尚未退出或分区锁未释放：短周期顺延复查，绝不双实例并发抢写同一数据分区
        this.nextRestartAtMs = nowMs + Math.min(500, this.baseDelayMs);
        return this.getSnapshot();
      }
      await this.attemptSpawn(/* isRestart */ true);
    }

    return this.getSnapshot();
  }

  noteUpstreamIssue(input: {
    connectionId: string;
    kind: UpstreamDegradedKind;
    message: string;
    retryAtMs?: number | null;
  }): void {
    const nowMs = this.now();
    this.upstreamDiagnostics.set(input.connectionId, {
      connectionId: input.connectionId,
      kind: input.kind,
      message: input.message,
      retryAtMs: input.retryAtMs ?? null,
      observedAtMs: nowMs,
    });
  }

  async reportUpstreamIssue(input: Parameters<TraySupervisor["noteUpstreamIssue"]>[0]): Promise<TraySupervisorSnapshot> {
    this.noteUpstreamIssue(input);

    // 若本地服务运行中，验证本地健康状态；只要本地健康就保持原实例零重启
    if (this.state === "running" && this.activeInstance) {
      let localOk = true;
      try {
        const res = await this.probeLocalHealthHook(this.activeInstance);
        localOk = res.healthy;
      } catch {
        localOk = false;
      }
      if (!localOk) {
        this.previousExitedInstance = this.activeInstance;
        this.activeInstance = null;
        this.healthySinceMs = null;
        this.stableWindowReached = false;
        this.scheduleBackoffOrTripLimit("local /api/health failed during upstream error check");
      }
    }

    return this.getSnapshot();
  }

  clearUpstreamIssue(connectionId: string): void {
    this.upstreamDiagnostics.delete(connectionId);
  }

  async attemptSpawn(isRestart: boolean): Promise<void> {
    const nowMs = this.now();
    if (isRestart) {
      this.pruneRestartWindow(nowMs);
      if (this.restartTimestampsMs.length >= this.maxRestartsInWindow) {
        this.state = "failed-awaiting-user";
        this.nextRestartAtMs = null;
        return;
      }
      this.restartTimestampsMs.push(nowMs);
    }

    this.state = "starting";
    this.nextRestartAtMs = null;

    const released = await this.verifyOldInstanceReleasedHook(this.previousExitedInstance);
    if (!released) {
      this.state = "backing-off";
      this.nextRestartAtMs = nowMs + Math.min(500, this.baseDelayMs);
      this.lastFailureReason = "previous instance or partition lock still held";
      return;
    }

    try {
      const handle = await this.spawnServiceHook();
      this.activeInstance = handle;
      this.previousExitedInstance = null;
      this.totalSpawnCount += 1;
      this.state = "running";
      this.healthySinceMs = this.now();
      this.stableWindowReached = this.stableObserveMs === 0;
      if (this.stableWindowReached) {
        this.consecutiveFailures = 0;
      }
    } catch (err) {
      this.activeInstance = null;
      this.healthySinceMs = null;
      this.stableWindowReached = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.scheduleBackoffOrTripLimit(`spawn failed: ${msg}`);
    }
  }

  scheduleBackoffOrTripLimit(reason: string): void {
    const nowMs = this.now();
    this.lastFailureReason = reason;
    this.consecutiveFailures += 1;
    this.pruneRestartWindow(nowMs);

    if (
      this.restartTimestampsMs.length >= this.maxRestartsInWindow ||
      this.consecutiveFailures > this.maxRestartsInWindow
    ) {
      this.state = "failed-awaiting-user";
      this.nextRestartAtMs = null;
      return;
    }

    const exponent = Math.max(0, this.consecutiveFailures - 1);
    const rawDelay = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, exponent));
    const jitterFactor =
      this.maxJitterRatio > 0 ? 1 + (this.random() * 2 - 1) * this.maxJitterRatio : 1;
    const boundedDelay = Math.max(
      this.baseDelayMs,
      Math.min(this.maxDelayMs, Math.round(rawDelay * jitterFactor)),
    );

    this.state = "backing-off";
    this.nextRestartAtMs = nowMs + boundedDelay;
  }

  pruneRestartWindow(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    while (this.restartTimestampsMs.length > 0 && this.restartTimestampsMs[0] < cutoff) {
      this.restartTimestampsMs.shift();
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 离线 / 休眠恢复后个人相关变化合并去重补提醒（NotificationCatchupDeduplicator）
// ─────────────────────────────────────────────────────────────────────────────

export type PersonalRelevanceReason = "mentionedUser" | "assignedToUser" | "watchedIssue";

export type IssueChangeKind =
  | "commented"
  | "mentioned"
  | "assigned"
  | "state-changed"
  | "updated";

export interface ObservedIssueChangeEvent {
  eventId?: string;
  platform: Platform;
  host: string;
  projectKey: string;
  issueIid: number;
  issueTitle: string;
  webUrl?: string;
  changeKind: IssueChangeKind;
  observedAt: string;
  actor?: string | null;
  mentionedUser: boolean;
  assignedToUser: boolean;
  watchedIssue: boolean;
}

export interface MergedIssueCatchupItem {
  dedupeKey: string;
  platform: Platform;
  host: string;
  projectKey: string;
  issueIid: number;
  issueTitle: string;
  webUrl: string | null;
  relevanceReasons: PersonalRelevanceReason[];
  changeKinds: IssueChangeKind[];
  mergedUpdateCount: number;
  actors: string[];
  firstObservedAt: string;
  latestObservedAt: string;
}

export interface CatchupNotificationSummary {
  totalRelevantIssues: number;
  totalMergedEvents: number;
  ignoredIrrelevantEvents: number;
  items: MergedIssueCatchupItem[];
}

export class NotificationCatchupDeduplicator {
  deliveredEventSignatures: Record<string, true>;
  pendingByIssue: Map<string, {
    item: MergedIssueCatchupItem;
    seenSignatures: Record<string, true>;
  }>;
  ignoredIrrelevantCount: number;

  constructor() {
    this.deliveredEventSignatures = {};
    this.pendingByIssue = new Map();
    this.ignoredIrrelevantCount = 0;
  }

  ingest(events: ObservedIssueChangeEvent[]): void {
    for (const ev of events) {
      const reasons: PersonalRelevanceReason[] = [];
      if (ev.mentionedUser) reasons.push("mentionedUser");
      if (ev.assignedToUser) reasons.push("assignedToUser");
      if (ev.watchedIssue) reasons.push("watchedIssue");

      // 严格只提醒与当前用户直接相关的事件（提及、指派、显式关注）
      if (reasons.length === 0) {
        this.ignoredIrrelevantCount += 1;
        continue;
      }

      const issueKey = `${ev.platform}:${ev.host.trim().toLowerCase()}:${ev.projectKey}#${ev.issueIid}`;
      const signature = ev.eventId
        ? `${issueKey}::id:${ev.eventId}`
        : `${issueKey}::${ev.changeKind}::${ev.observedAt}::${ev.actor ?? ""}`;

      // 已投递过的事件跨轮恢复绝不重复提醒
      if (this.deliveredEventSignatures[signature]) {
        continue;
      }

      const existing = this.pendingByIssue.get(issueKey);
      if (!existing) {
        const seenSignatures: Record<string, true> = { [signature]: true };
        this.pendingByIssue.set(issueKey, {
          seenSignatures,
          item: {
            dedupeKey: issueKey,
            platform: ev.platform,
            host: ev.host.trim().toLowerCase(),
            projectKey: ev.projectKey,
            issueIid: ev.issueIid,
            issueTitle: ev.issueTitle,
            webUrl: ev.webUrl ?? null,
            relevanceReasons: reasons,
            changeKinds: [ev.changeKind],
            mergedUpdateCount: 1,
            actors: ev.actor ? [ev.actor] : [],
            firstObservedAt: ev.observedAt,
            latestObservedAt: ev.observedAt,
          },
        });
        continue;
      }

      // 同一恢复窗口内完全相同的快照重复上报只计一次，不虚增计数、不伪造未记录历史
      if (existing.seenSignatures[signature]) {
        continue;
      }
      existing.seenSignatures[signature] = true;

      const target = existing.item;
      target.mergedUpdateCount += 1;
      target.issueTitle = ev.issueTitle || target.issueTitle;
      if (ev.webUrl) {
        target.webUrl = ev.webUrl;
      }
      for (const r of reasons) {
        if (!target.relevanceReasons.includes(r)) {
          target.relevanceReasons.push(r);
        }
      }
      if (!target.changeKinds.includes(ev.changeKind)) {
        target.changeKinds.push(ev.changeKind);
      }
      if (ev.actor && !target.actors.includes(ev.actor)) {
        target.actors.push(ev.actor);
      }
      if (ev.observedAt < target.firstObservedAt) {
        target.firstObservedAt = ev.observedAt;
      }
      if (ev.observedAt >= target.latestObservedAt) {
        target.latestObservedAt = ev.observedAt;
      }
    }
  }

  /** 输出合并去重后的补提醒摘要，并将本批事件记入已投递签名表。 */
  flushSummary(): CatchupNotificationSummary {
    const items: MergedIssueCatchupItem[] = [];
    let totalMergedEvents = 0;

    for (const { item, seenSignatures } of this.pendingByIssue.values()) {
      items.push(item);
      totalMergedEvents += item.mergedUpdateCount;
      for (const sig of Object.keys(seenSignatures)) {
        this.deliveredEventSignatures[sig] = true;
      }
    }

    items.sort((a, b) => b.latestObservedAt.localeCompare(a.latestObservedAt));

    const summary: CatchupNotificationSummary = {
      totalRelevantIssues: items.length,
      totalMergedEvents,
      ignoredIrrelevantEvents: this.ignoredIrrelevantCount,
      items,
    };

    this.pendingByIssue.clear();
    this.ignoredIrrelevantCount = 0;
    return summary;
  }
}
