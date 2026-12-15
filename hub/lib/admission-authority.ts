// 控制面跨连接共享准入权威（AdmissionAuthority）：
// - 状态原子落盘于 <dataRoot>/runtime/admission-state.json（temp + rename）
// - 追踪 authorityEpoch（每次构造/重启递增，拒绝旧代次签发的 permit 结算）
// - 按 PrincipalKey (${platform}:${host}:${principalId}) × bucket ("core" | "graphql" | "search") 协调配额，
//   彻底阻断同一身份拆成两个 AccessContext 绑定时翻倍消耗上游配额
// - 区分 github.com（每身份默认最大并发 1，304 响应退还/0 扣减 core 主配额但保留 poll-interval 与次级限流）
//   与 gitlab.example.com 等无 RateLimit-* 头的自建实例（默认有界并发 2，遇 429/503 立即进入主机冷却并步降并发至 1）
// -  uncertain / timed-out 结果永不退还已预留的预算（防止崩溃/超时循环放大请求洪峰）
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AccessContextRef, PermitId, Platform } from "../../shared/types.ts";
import { parseRetryAfterHeaderMs } from "../../server/lib/cli-transport.ts";
import { parsePermitId } from "../../server/lib/parse.ts";

export type QuotaBucketKind = "core" | "graphql" | "search";

export interface BucketQuotaPolicy {
  capacity: number;
  windowMs: number;
}

export interface PersistedBucketState {
  capacity: number;
  windowMs: number;
  remaining: number;
  resetAtMs: number;
  cooldownUntilMs: number;
  observedUpstreamHeader: boolean;
}

export interface PersistedPrincipalState {
  principalKey: string;
  platform: Platform;
  host: string;
  principalId: string;
  maxConcurrency: number;
  buckets: Record<QuotaBucketKind, PersistedBucketState>;
}

export interface PersistedHostState {
  hostKey: string;
  platform: Platform;
  host: string;
  secondaryCooldownUntilMs: number;
  degradedMaxConcurrency: number | null;
  lastThrottleStatus: number | null;
  lastThrottleAtMs: number | null;
}

export interface PersistedPollEndpointState {
  endpointKey: string;
  pollIntervalMs: number;
  nextAllowedAtMs: number;
}

export interface PersistedAdmissionStateFile {
  schemaVersion: 1;
  authorityEpoch: number;
  updatedAt: string;
  principals: Record<string, PersistedPrincipalState>;
  hosts: Record<string, PersistedHostState>;
  endpoints: Record<string, PersistedPollEndpointState>;
}

export interface AdmissionAcquireRequest {
  accessContext: AccessContextRef;
  bucket?: QuotaBucketKind;
  endpointKey?: string;
  cost?: number;
  bypassPollInterval?: boolean;
}

export interface AdmissionPermit {
  permitId: PermitId;
  authorityEpoch: number;
  principalKey: string;
  hostKey: string;
  bucket: QuotaBucketKind;
  endpointKey: string | null;
  reservedCost: number;
  issuedAtMs: number;
}

export type AdmissionDenyReason =
  | "HOST_SECONDARY_COOLDOWN"
  | "BUCKET_COOLDOWN"
  | "QUOTA_EXHAUSTED"
  | "CONCURRENCY_LIMIT"
  | "POLL_INTERVAL_ACTIVE";

export type AdmissionAcquireResult =
  | {
      granted: true;
      permit: AdmissionPermit;
    }
  | {
      granted: false;
      reason: AdmissionDenyReason;
      retryAfterMs: number;
      principalKey: string;
      hostKey: string;
      bucket: QuotaBucketKind;
    };

export interface AdmissionOutcomeReport {
  status: number | null;
  notModified?: boolean;
  uncertain?: boolean;
  timedOut?: boolean;
  isSecondaryRateLimit?: boolean;
  headers?: {
    retryAfter?: string | null;
    retryAfterMs?: number | null;
    pollIntervalSec?: number | null;
    rateLimitLimit?: number | null;
    rateLimitRemaining?: number | null;
    rateLimitResetEpochSec?: number | null;
  };
}

export interface CompletePermitResult {
  accepted: boolean;
  rejectedReason: "STALE_EPOCH" | "UNKNOWN_PERMIT" | "ALREADY_COMPLETED" | null;
  refundedCost: number;
  cooldownAppliedMs: number;
  effectiveMaxConcurrency: number;
}

export interface AdmissionAuthorityOptions {
  dataRoot: string;
  now?: () => number;
  githubDefaultMaxConcurrency?: number;
  selfManagedDefaultMaxConcurrency?: number;
  selfManagedThrottleCooldownMs?: number;
  githubSecondaryFloorMs?: number;
  bucketPolicies?: Partial<Record<Platform, Partial<Record<QuotaBucketKind, BucketQuotaPolicy>>>>;
}

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const GITHUB_SECONDARY_FLOOR_MS = 60_000;
const SELF_MANAGED_THROTTLE_FLOOR_MS = 60_000;

const DEFAULT_POLICIES: Record<Platform, Record<QuotaBucketKind, BucketQuotaPolicy>> = {
  github: {
    core: { capacity: 5000, windowMs: HOUR_MS },
    graphql: { capacity: 5000, windowMs: HOUR_MS },
    search: { capacity: 30, windowMs: MINUTE_MS },
  },
  gitlab: {
    // 自建无 RateLimit-* 头实例采用保守软预算兜底（非无限额假设）
    core: { capacity: 600, windowMs: MINUTE_MS },
    graphql: { capacity: 300, windowMs: MINUTE_MS },
    search: { capacity: 60, windowMs: MINUTE_MS },
  },
};

export function toPrincipalKey(accessContext: AccessContextRef): string {
  const host = accessContext.host.trim().toLowerCase();
  const principal = (accessContext.principalId ?? "").trim() || `unbound:${accessContext.bindingId}`;
  return `${accessContext.platform}:${host}:${principal}`;
}

export function toHostKey(platform: Platform, host: string): string {
  return `${platform}:${host.trim().toLowerCase()}`;
}

export function isGitHubDotCom(platform: Platform, host: string): boolean {
  return platform === "github" && host.trim().toLowerCase() === "github.com";
}

interface ActivePermitRecord {
  permit: AdmissionPermit;
  completed: boolean;
}

export class AdmissionAuthority {
  dataRoot: string;
  stateFilePath: string;
  now: () => number;
  githubDefaultMaxConcurrency: number;
  selfManagedDefaultMaxConcurrency: number;
  selfManagedThrottleCooldownMs: number;
  githubSecondaryFloorMs: number;
  policies: Record<Platform, Record<QuotaBucketKind, BucketQuotaPolicy>>;

  authorityEpoch: number;
  principals: Map<string, PersistedPrincipalState>;
  hosts: Map<string, PersistedHostState>;
  endpoints: Map<string, PersistedPollEndpointState>;
  inflightByPrincipal: Map<string, number>;
  activePermits: Map<PermitId, ActivePermitRecord>;

  constructor(options: AdmissionAuthorityOptions) {
    this.dataRoot = options.dataRoot;
    this.stateFilePath = join(options.dataRoot, "runtime", "admission-state.json");
    this.now = options.now ?? (() => Date.now());
    this.githubDefaultMaxConcurrency = Math.max(1, options.githubDefaultMaxConcurrency ?? 1);
    this.selfManagedDefaultMaxConcurrency = Math.max(
      1,
      options.selfManagedDefaultMaxConcurrency ?? 2,
    );
    this.selfManagedThrottleCooldownMs = Math.max(
      1000,
      options.selfManagedThrottleCooldownMs ?? SELF_MANAGED_THROTTLE_FLOOR_MS,
    );
    this.githubSecondaryFloorMs = Math.max(
      1000,
      options.githubSecondaryFloorMs ?? GITHUB_SECONDARY_FLOOR_MS,
    );

    this.policies = {
      github: {
        core: options.bucketPolicies?.github?.core ?? DEFAULT_POLICIES.github.core,
        graphql: options.bucketPolicies?.github?.graphql ?? DEFAULT_POLICIES.github.graphql,
        search: options.bucketPolicies?.github?.search ?? DEFAULT_POLICIES.github.search,
      },
      gitlab: {
        core: options.bucketPolicies?.gitlab?.core ?? DEFAULT_POLICIES.gitlab.core,
        graphql: options.bucketPolicies?.gitlab?.graphql ?? DEFAULT_POLICIES.gitlab.graphql,
        search: options.bucketPolicies?.gitlab?.search ?? DEFAULT_POLICIES.gitlab.search,
      },
    };

    this.principals = new Map();
    this.hosts = new Map();
    this.endpoints = new Map();
    this.inflightByPrincipal = new Map();
    this.activePermits = new Map();

    const loaded = this.readStateFromDisk();
    this.authorityEpoch = (loaded?.authorityEpoch ?? 0) + 1;
    if (loaded) {
      for (const [k, v] of Object.entries(loaded.principals ?? {})) {
        this.principals.set(k, v);
      }
      for (const [k, v] of Object.entries(loaded.hosts ?? {})) {
        this.hosts.set(k, v);
      }
      for (const [k, v] of Object.entries(loaded.endpoints ?? {})) {
        this.endpoints.set(k, v);
      }
    }

    // 持久化递增后的新代次及保留的冷却窗口
    this.persistStateToDisk();
  }

  getEpoch(): number {
    return this.authorityEpoch;
  }

  getInflightCount(accessContext: AccessContextRef): number {
    return this.inflightByPrincipal.get(toPrincipalKey(accessContext)) ?? 0;
  }

  getPrincipalSnapshot(accessContext: AccessContextRef): PersistedPrincipalState {
    const pState = this.ensurePrincipalState(accessContext, this.now());
    return structuredClone(pState);
  }

  getHostSnapshot(platform: Platform, host: string): PersistedHostState {
    const hState = this.ensureHostState(platform, host);
    return structuredClone(hState);
  }

  effectiveMaxConcurrencyFor(accessContext: AccessContextRef): number {
    const pState = this.ensurePrincipalState(accessContext, this.now());
    const hState = this.ensureHostState(accessContext.platform, accessContext.host);
    if (hState.degradedMaxConcurrency !== null) {
      return Math.max(1, Math.min(pState.maxConcurrency, hState.degradedMaxConcurrency));
    }
    return Math.max(1, pState.maxConcurrency);
  }

  tryAcquire(request: AdmissionAcquireRequest): AdmissionAcquireResult {
    const nowMs = this.now();
    const bucket = request.bucket ?? "core";
    const cost = Math.max(1, Math.trunc(request.cost ?? 1));
    const principalKey = toPrincipalKey(request.accessContext);
    const hostKey = toHostKey(request.accessContext.platform, request.accessContext.host);

    const hostState = this.ensureHostState(
      request.accessContext.platform,
      request.accessContext.host,
    );
    const principalState = this.ensurePrincipalState(request.accessContext, nowMs);
    const bucketState = principalState.buckets[bucket];
    this.refreshBucketWindowIfExpired(bucketState, nowMs);

    // 1. 主机级次级限流 / 429 / 503 冷却检查
    if (hostState.secondaryCooldownUntilMs > nowMs) {
      return {
        granted: false,
        reason: "HOST_SECONDARY_COOLDOWN",
        retryAfterMs: hostState.secondaryCooldownUntilMs - nowMs,
        principalKey,
        hostKey,
        bucket,
      };
    }

    // 2. Principal × bucket 专属冷却检查
    if (bucketState.cooldownUntilMs > nowMs) {
      return {
        granted: false,
        reason: "BUCKET_COOLDOWN",
        retryAfterMs: bucketState.cooldownUntilMs - nowMs,
        principalKey,
        hostKey,
        bucket,
      };
    }

    // 3. 端点级 x-poll-interval 节流检查（交互式显式刷新可按需 bypass，后台轮询严格遵守）
    const normalizedEndpointKey = request.endpointKey
      ? `${principalKey}::${request.endpointKey}`
      : null;
    if (normalizedEndpointKey && !request.bypassPollInterval) {
      const epState = this.endpoints.get(normalizedEndpointKey);
      if (epState && epState.nextAllowedAtMs > nowMs) {
        return {
          granted: false,
          reason: "POLL_INTERVAL_ACTIVE",
          retryAfterMs: epState.nextAllowedAtMs - nowMs,
          principalKey,
          hostKey,
          bucket,
        };
      }
    }

    // 4. 有效并发上限检查（按 Principal 共享，拆成多个 AccessContext 也不翻倍）
    const currentInflight = this.inflightByPrincipal.get(principalKey) ?? 0;
    const maxConc = this.effectiveMaxConcurrencyFor(request.accessContext);
    if (currentInflight >= maxConc) {
      return {
        granted: false,
        reason: "CONCURRENCY_LIMIT",
        retryAfterMs: 250,
        principalKey,
        hostKey,
        bucket,
      };
    }

    // 5. 配额余额预扣检查
    if (bucketState.remaining < cost) {
      const waitMs = Math.max(1000, bucketState.resetAtMs - nowMs);
      return {
        granted: false,
        reason: "QUOTA_EXHAUSTED",
        retryAfterMs: waitMs,
        principalKey,
        hostKey,
        bucket,
      };
    }

    bucketState.remaining -= cost;
    this.inflightByPrincipal.set(principalKey, currentInflight + 1);

    const permit: AdmissionPermit = {
      permitId: parsePermitId(`adm_${this.authorityEpoch}_${randomBytes(6).toString("hex")}`),
      authorityEpoch: this.authorityEpoch,
      principalKey,
      hostKey,
      bucket,
      endpointKey: normalizedEndpointKey,
      reservedCost: cost,
      issuedAtMs: nowMs,
    };

    this.activePermits.set(permit.permitId, {
      permit,
      completed: false,
    });

    this.persistStateToDisk();
    return { granted: true, permit };
  }

  completePermit(permit: AdmissionPermit, outcome: AdmissionOutcomeReport): CompletePermitResult {
    // 严格代次校验：旧代次 permit 一律拒绝结算，避免跨重启陈旧任务篡改新代次并发与配额
    if (permit.authorityEpoch !== this.authorityEpoch) {
      return {
        accepted: false,
        rejectedReason: "STALE_EPOCH",
        refundedCost: 0,
        cooldownAppliedMs: 0,
        effectiveMaxConcurrency: 1,
      };
    }

    const record = this.activePermits.get(permit.permitId);
    if (!record) {
      return {
        accepted: false,
        rejectedReason: "UNKNOWN_PERMIT",
        refundedCost: 0,
        cooldownAppliedMs: 0,
        effectiveMaxConcurrency: 1,
      };
    }

    if (record.completed) {
      return {
        accepted: false,
        rejectedReason: "ALREADY_COMPLETED",
        refundedCost: 0,
        cooldownAppliedMs: 0,
        effectiveMaxConcurrency: 1,
      };
    }

    record.completed = true;
    this.activePermits.delete(permit.permitId);

    const prevInflight = this.inflightByPrincipal.get(permit.principalKey) ?? 0;
    this.inflightByPrincipal.set(permit.principalKey, Math.max(0, prevInflight - 1));

    const nowMs = this.now();
    const principalState = this.principals.get(permit.principalKey);
    const hostState = this.hosts.get(permit.hostKey);

    if (!principalState || !hostState) {
      return {
        accepted: true,
        rejectedReason: null,
        refundedCost: 0,
        cooldownAppliedMs: 0,
        effectiveMaxConcurrency: 1,
      };
    }

    const bucketState = principalState.buckets[permit.bucket];
    this.refreshBucketWindowIfExpired(bucketState, nowMs);

    const isUncertain =
      Boolean(outcome.uncertain) ||
      Boolean(outcome.timedOut) ||
      outcome.status === null;

    let refundedCost = 0;
    let cooldownAppliedMs = 0;

    // 记录 x-poll-interval（即使在 304 响应上也必须遵守）
    const pollSec = outcome.headers?.pollIntervalSec ?? null;
    if (permit.endpointKey && pollSec !== null && pollSec > 0) {
      const pollMs = pollSec * 1000;
      this.endpoints.set(permit.endpointKey, {
        endpointKey: permit.endpointKey,
        pollIntervalMs: pollMs,
        nextAllowedAtMs: nowMs + pollMs,
      });
    } else if (permit.endpointKey) {
      const existingEp = this.endpoints.get(permit.endpointKey);
      if (existingEp && existingEp.pollIntervalMs > 0) {
        existingEp.nextAllowedAtMs = nowMs + existingEp.pollIntervalMs;
      }
    }

    // 关键铁律：uncertain / timed-out 尝试绝不退还已预留的配额！
    if (!isUncertain) {
      const ghDotCom = isGitHubDotCom(principalState.platform, principalState.host);
      const is304 = outcome.status === 304 || Boolean(outcome.notModified);

      // 实测规则：github.com 的 HTTP 304 不消耗 core 主配额，退还预扣的 core 令牌
      if (ghDotCom && is304 && permit.bucket === "core") {
        bucketState.remaining = Math.min(
          bucketState.capacity,
          bucketState.remaining + permit.reservedCost,
        );
        refundedCost = permit.reservedCost;
      }

      // 同步上游显式 RateLimit-* 响应头（若存在）
      const hdr = outcome.headers;
      if (hdr) {
        if (hdr.rateLimitLimit !== null && hdr.rateLimitLimit !== undefined && hdr.rateLimitLimit > 0) {
          bucketState.capacity = hdr.rateLimitLimit;
          bucketState.observedUpstreamHeader = true;
        }
        if (
          hdr.rateLimitRemaining !== null &&
          hdr.rateLimitRemaining !== undefined &&
          hdr.rateLimitRemaining >= 0
        ) {
          // 仅在不是刚退还 304 或上游值更严格时对齐上游真实余额
          bucketState.remaining = hdr.rateLimitRemaining;
          bucketState.observedUpstreamHeader = true;
        }
        if (
          hdr.rateLimitResetEpochSec !== null &&
          hdr.rateLimitResetEpochSec !== undefined &&
          hdr.rateLimitResetEpochSec > 0
        ) {
          bucketState.resetAtMs = hdr.rateLimitResetEpochSec * 1000;
          bucketState.observedUpstreamHeader = true;
        }
      }

      // 限流与过载冷却处置
      const explicitRetryMs =
        hdr?.retryAfterMs ??
        parseRetryAfterHeaderMs(hdr?.retryAfter ?? null, nowMs);
      const resetDeltaMs =
        hdr?.rateLimitResetEpochSec && hdr.rateLimitResetEpochSec * 1000 > nowMs
          ? hdr.rateLimitResetEpochSec * 1000 - nowMs
          : null;

      const isPrimaryZero403 =
        outcome.status === 403 && hdr?.rateLimitRemaining === 0;
      const isSecondary403 =
        outcome.status === 403 &&
        (Boolean(outcome.isSecondaryRateLimit) ||
          explicitRetryMs !== null);
      const is429 = outcome.status === 429;
      const isSelfManaged503 =
        !ghDotCom && outcome.status === 503;

      if (is429 || isSecondary403 || isPrimaryZero403 || isSelfManaged503) {
        if (principalState.platform === "github" && (is429 || isSecondary403)) {
          // GitHub 次级限流：无 Retry-After 头时强制至少 60s 冷却下限
          const waitMs =
            explicitRetryMs !== null
              ? Math.max(explicitRetryMs, 0)
              : Math.max(resetDeltaMs ?? 0, this.githubSecondaryFloorMs);
          cooldownAppliedMs = waitMs;
          hostState.secondaryCooldownUntilMs = Math.max(
            hostState.secondaryCooldownUntilMs,
            nowMs + waitMs,
          );
          hostState.lastThrottleStatus = outcome.status;
          hostState.lastThrottleAtMs = nowMs;
        } else if (isPrimaryZero403) {
          const waitMs = Math.max(
            explicitRetryMs ?? 0,
            resetDeltaMs ?? this.githubSecondaryFloorMs,
          );
          cooldownAppliedMs = waitMs;
          bucketState.remaining = 0;
          bucketState.cooldownUntilMs = Math.max(
            bucketState.cooldownUntilMs,
            nowMs + waitMs,
          );
        } else {
          // 自建实例（如 gitlab.example.com 无 RateLimit-* 头）遇 429 或 503：
          // 立即施加主机级冷却，并将有效并发步降至 1！
          const waitMs =
            explicitRetryMs !== null && explicitRetryMs > 0
              ? explicitRetryMs
              : Math.max(resetDeltaMs ?? 0, this.selfManagedThrottleCooldownMs);
          cooldownAppliedMs = waitMs;
          hostState.secondaryCooldownUntilMs = Math.max(
            hostState.secondaryCooldownUntilMs,
            nowMs + waitMs,
          );
          hostState.degradedMaxConcurrency = 1;
          hostState.lastThrottleStatus = outcome.status;
          hostState.lastThrottleAtMs = nowMs;
        }
      }
    }

    const effectiveConc =
      hostState.degradedMaxConcurrency !== null
        ? Math.max(1, Math.min(principalState.maxConcurrency, hostState.degradedMaxConcurrency))
        : Math.max(1, principalState.maxConcurrency);

    this.persistStateToDisk();
    return {
      accepted: true,
      rejectedReason: null,
      refundedCost,
      cooldownAppliedMs,
      effectiveMaxConcurrency: effectiveConc,
    };
  }

  ensureHostState(platform: Platform, host: string): PersistedHostState {
    const normalizedHost = host.trim().toLowerCase();
    const hostKey = toHostKey(platform, normalizedHost);
    const existing = this.hosts.get(hostKey);
    if (existing) return existing;

    const created: PersistedHostState = {
      hostKey,
      platform,
      host: normalizedHost,
      secondaryCooldownUntilMs: 0,
      degradedMaxConcurrency: null,
      lastThrottleStatus: null,
      lastThrottleAtMs: null,
    };
    this.hosts.set(hostKey, created);
    return created;
  }

  ensurePrincipalState(accessContext: AccessContextRef, nowMs: number): PersistedPrincipalState {
    const principalKey = toPrincipalKey(accessContext);
    const existing = this.principals.get(principalKey);
    if (existing) return existing;

    const normalizedHost = accessContext.host.trim().toLowerCase();
    const principalId =
      (accessContext.principalId ?? "").trim() || `unbound:${accessContext.bindingId}`;
    const defaultMaxConc = isGitHubDotCom(accessContext.platform, normalizedHost)
      ? this.githubDefaultMaxConcurrency
      : this.selfManagedDefaultMaxConcurrency;

    const platformPolicies = this.policies[accessContext.platform];
    const makeBucket = (kind: QuotaBucketKind): PersistedBucketState => {
      const pol = platformPolicies[kind];
      return {
        capacity: pol.capacity,
        windowMs: pol.windowMs,
        remaining: pol.capacity,
        resetAtMs: nowMs + pol.windowMs,
        cooldownUntilMs: 0,
        observedUpstreamHeader: false,
      };
    };

    const created: PersistedPrincipalState = {
      principalKey,
      platform: accessContext.platform,
      host: normalizedHost,
      principalId,
      maxConcurrency: defaultMaxConc,
      buckets: {
        core: makeBucket("core"),
        graphql: makeBucket("graphql"),
        search: makeBucket("search"),
      },
    };
    this.principals.set(principalKey, created);
    return created;
  }

  refreshBucketWindowIfExpired(bucketState: PersistedBucketState, nowMs: number): void {
    if (nowMs >= bucketState.resetAtMs) {
      bucketState.remaining = bucketState.capacity;
      bucketState.resetAtMs = nowMs + bucketState.windowMs;
    }
  }

  readStateFromDisk(): PersistedAdmissionStateFile | null {
    if (!existsSync(this.stateFilePath)) return null;
    try {
      const raw = JSON.parse(
        readFileSync(this.stateFilePath, "utf8"),
      ) as PersistedAdmissionStateFile;
      if (!raw || raw.schemaVersion !== 1 || typeof raw.authorityEpoch !== "number") {
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  persistStateToDisk(): void {
    const dir = dirname(this.stateFilePath);
    mkdirSync(dir, { recursive: true });

    const payload: PersistedAdmissionStateFile = {
      schemaVersion: 1,
      authorityEpoch: this.authorityEpoch,
      updatedAt: new Date(this.now()).toISOString(),
      principals: Object.fromEntries(this.principals.entries()),
      hosts: Object.fromEntries(this.hosts.entries()),
      endpoints: Object.fromEntries(this.endpoints.entries()),
    };

    const tmpFile = `${this.stateFilePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmpFile, JSON.stringify(payload, null, 2), "utf8");
    renameSync(tmpFile, this.stateFilePath);
  }
}
