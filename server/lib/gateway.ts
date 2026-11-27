// 上游请求收口网关：独立双池（interactive / background）+ 两池共享 Retry-After floor +
// 有界并发 + 瞬时故障指数退避。
// 桶坐在 fetch 出口（所有平台客户端的请求都经此发出）——挂调用层的话一次分页枚举只扣
// 1 个令牌而实际发 N 个请求，尺子量不到真实请求量。
// 双池结构不变量（C1/H10）：interactive 的令牌与并发位不被 background 占用，反之亦然；
// 防饥饿是结构属性，不靠调参。429 / 限流 floor 为两池共享单例（P8 不可绕保持）。
// 桶状态跨进程重启落盘存活（数据根 ratelimit.json，双池 schema）：不落盘则重启即清零，
// 等于每次崩溃都能重新领一桶令牌，绕过「失败重启不得绕过限制」。
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

export type QuotaClass = "interactive" | "background";

/** 单池参数。数值为自主边界（只能变严）：interactive 覆盖个位数请求的用户阻塞读
 * （身份核验 / notes / 单点 links / 发现冷扫描），background 沿用 v1.2.0 单桶参数管突发。 */
export interface PoolOptions {
  capacity: number;
  refillPerSecond: number;
  concurrency: number;
}

export const INTERACTIVE_POOL: PoolOptions = {
  capacity: 40,
  refillPerSecond: 0.5,
  concurrency: 4,
};

export const BACKGROUND_POOL: PoolOptions = {
  capacity: 1000,
  refillPerSecond: 1 / 4,
  concurrency: 6,
};

/** 单个 interactive 工作负载的请求上限（H10：批量工作负载永不进 interactive，超限即拒）。 */
export const INTERACTIVE_BATCH_LIMIT = 16;

/** AIMD 恢复参数（自主边界）：floor 到期后 interactive 首 burst 限个位数，按步长线性放开。 */
const AIMD_FIRST_BURST = 4;
const AIMD_STEP_MS = 2000;
const AIMD_STEP_TOKENS = 1;

const HISTORY_SIZE = 128;

export interface GatewayOptions {
  maxRefillGapMs?: number;
  /** interactive 池参数覆盖（默认 INTERACTIVE_POOL；验收采样隔离性时放大容量用，生产行为不变）。 */
  interactive?: PoolOptions;
}

export interface PoolState {
  capacity: number;
  refillPerSecond: number;
  available: number;
  concurrencyLimit: number;
  inflight: number;
  wasLoadClamped: boolean;
  acquireWaitMs: { p50: number; p99: number; count: number };
}

export interface GatewayState {
  available: number;
  retryAfterUntil: number | null;
  inflight: number;
  concurrencyLimit: number;
  capacity: number;
  wasLoadClamped: boolean;
  interactive: PoolState;
  background: PoolState;
}

/** 双池落盘 schema（schemaVersion 2）。旧单桶 schema 读入时 background 继承旧值
 * （沿用 clamp 规则）、interactive 起新满桶——不得借迁移重新领桶（K8）。 */
interface PersistedDual {
  schemaVersion: 2;
  interactive: { available: number };
  background: { available: number };
  retryAfterUntil: number | null;
  savedAt: number;
}

/** v1.2.0 单桶 schema（迁移源）。 */
interface PersistedBucket {
  available: number;
  savedAt: number;
  retryAfterUntil: number | null;
}

export type AcquireResult =
  | { ok: true; release: () => void }
  | { ok: false; reason: "retry-after" | "timeout" };

class QuotaPool {
  readonly params: PoolOptions;
  available: number;
  inflight = 0;
  wasLoadClamped = false;
  private waitHistory: number[] = [];
  private lastRefillMono = 0;

  constructor(params: PoolOptions, available: number) {
    this.params = params;
    this.available = Math.max(0, Math.min(params.capacity, available));
  }

  refill(nowMono: number): void {
    const elapsed = nowMono - this.lastRefillMono;
    if (elapsed > 0) {
      this.available = Math.min(
        this.params.capacity,
        this.available + (elapsed / 1000) * this.params.refillPerSecond,
      );
      this.lastRefillMono = nowMono;
    }
  }

  noteWait(ms: number): void {
    this.waitHistory.push(ms);
    if (this.waitHistory.length > HISTORY_SIZE)
      this.waitHistory.splice(0, this.waitHistory.length - HISTORY_SIZE);
  }

  state(): PoolState {
    return {
      capacity: this.params.capacity,
      refillPerSecond: this.params.refillPerSecond,
      available: Math.round(this.available * 10) / 10,
      concurrencyLimit: this.params.concurrency,
      inflight: this.inflight,
      wasLoadClamped: this.wasLoadClamped,
      acquireWaitMs: percentiles(this.waitHistory),
    };
  }
}

/** 百分位带样本数：count 让 p99 的样本深度可审计（「样本量下限 ≥100」的证据链闭合）。 */
function percentiles(values: number[]): { p50: number; p99: number; count: number } {
  if (!values.length) return { p50: 0, p99: 0, count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  return { p50: Math.round(at(0.5)), p99: Math.round(at(0.99)), count: values.length };
}

export class UpstreamGateway {
  pools: { interactive: QuotaPool; background: QuotaPool };
  maxRefillGapMs: number;
  lastRetryAfterUntil: number | null = null;
  /** 读回时是否发生 clamp（休眠/改时钟/状态损坏）——诊断暴露，验收可断言。 */
  get wasLoadClamped(): boolean {
    return this.pools.background.wasLoadClamped || this.pools.interactive.wasLoadClamped;
  }

  private retryAfterUntil: number | null = null;
  private stateFile: string | null;
  private lastPersistAt = 0;
  private static monoOrigin = performance.now();
  /** AIMD：floor 生效过后 interactive 的恢复期状态。null = 无恢复期。 */
  private recoveryArmedAt: number | null = null;

  constructor(stateFile: string | null, options: GatewayOptions = {}) {
    this.maxRefillGapMs = options.maxRefillGapMs ?? 5 * 60 * 1000;
    this.stateFile = stateFile;
    const interactive = options.interactive ?? INTERACTIVE_POOL;
    this.pools = {
      interactive: new QuotaPool(interactive, interactive.capacity),
      background: new QuotaPool(BACKGROUND_POOL, BACKGROUND_POOL.capacity),
    };
    if (stateFile) this.load();
  }

  /** 落盘读回：双池 schema 直读；旧单桶 schema 迁移（background 继承、interactive 满桶、
   * floor 保留）。补给量按墙上时钟差计算并做 sanity clamp——休眠唤醒或用户改系统时间
   * 不得导致一次补满（clamp 到 maxRefillGapMs 的补给量）。 */
  private load(): void {
    try {
      if (!this.stateFile || !existsSync(this.stateFile)) return;
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as
        | PersistedDual
        | PersistedBucket;
      if ((raw as PersistedDual).schemaVersion === 2) {
        const dual = raw as PersistedDual;
        if (typeof dual.background?.available !== "number") return;
        this.loadPool(this.pools.background, dual.background.available, dual.savedAt);
        if (typeof dual.interactive?.available === "number")
          this.loadPool(this.pools.interactive, dual.interactive.available, dual.savedAt);
        if (typeof dual.retryAfterUntil === "number" && dual.retryAfterUntil > Date.now()) {
          this.retryAfterUntil = dual.retryAfterUntil;
          this.lastRetryAfterUntil = dual.retryAfterUntil;
          this.recoveryArmedAt = dual.retryAfterUntil;
        }
        return;
      }
      // 旧单桶 schema：background 继承旧 available（含 clamp 补给），interactive 起新满桶。
      // interactive 是新池无从继承；background 不借迁移补满（K8「重启不得重新领桶」延续）。
      const legacy = raw as PersistedBucket;
      if (typeof legacy.available !== "number" || typeof legacy.savedAt !== "number") return;
      this.loadPool(this.pools.background, legacy.available, legacy.savedAt);
      if (typeof legacy.retryAfterUntil === "number" && legacy.retryAfterUntil > Date.now()) {
        this.retryAfterUntil = legacy.retryAfterUntil;
        this.lastRetryAfterUntil = legacy.retryAfterUntil;
        this.recoveryArmedAt = legacy.retryAfterUntil;
      }
    } catch {
      /* 状态损坏时按满桶起步并留痕 */
      this.pools.background.wasLoadClamped = true;
    }
  }

  private loadPool(pool: QuotaPool, savedAvailable: number, savedAt: number): void {
    const elapsed = Date.now() - savedAt;
    if (elapsed < 0 || elapsed > this.maxRefillGapMs) pool.wasLoadClamped = true;
    const credited =
      (Math.max(0, Math.min(elapsed, this.maxRefillGapMs)) / 1000) * pool.params.refillPerSecond;
    pool.available = Math.max(0, Math.min(pool.params.capacity, savedAvailable + credited));
    // 锚定单调时钟：读回补给已按墙上时钟折算，进程内 refill 不得再从头计一次。
    pool.refill(this.monotonic());
  }

  private persist(force = false): void {
    if (!this.stateFile) return;
    const now = Date.now();
    if (!force && now - this.lastPersistAt < 2000 && this.pools.background.available > 1) return; // 高频时降频落盘；限流下限必须立即落盘
    this.lastPersistAt = now;
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify(
          {
            schemaVersion: 2,
            interactive: { available: Math.round(this.pools.interactive.available * 10) / 10 },
            background: { available: Math.round(this.pools.background.available * 10) / 10 },
            retryAfterUntil: this.retryAfterUntil,
            savedAt: now,
          } satisfies PersistedDual,
          null,
          1,
        ),
        "utf8",
      );
      renameSync(tmp, this.stateFile);
    } catch {
      /* 落盘失败不阻断请求路径 */
    }
  }

  state(): GatewayState {
    const background = this.pools.background.state();
    return {
      // 顶层兼容字段（v1.2.0 诊断面）：单桶时代它们描述的就是 background 池。
      available: background.available,
      capacity: background.capacity,
      concurrencyLimit: background.concurrencyLimit,
      inflight: background.inflight,
      wasLoadClamped: background.wasLoadClamped || this.pools.interactive.wasLoadClamped,
      retryAfterUntil: this.retryAfterUntil,
      interactive: this.pools.interactive.state(),
      background,
    };
  }

  /** 进程退出前强制落盘（降频落盘期间最后几次令牌消耗不丢）。 */
  flush(): void {
    this.persist(true);
  }

  /** 上游限流：untilMs 作为两池共同下限，只能取更长不能取更短（P8）。
   * 同时武装 interactive 的 AIMD 恢复期（C2：到期后首 burst 限个位数再线性放开）。 */
  noteRetryAfter(untilMs: number): void {
    const floor = Math.max(untilMs, this.retryAfterUntil ?? 0);
    this.retryAfterUntil = floor;
    this.lastRetryAfterUntil = floor;
    this.recoveryArmedAt = floor;
    this.persist(true); // 限流下限必须立即落盘：重启不得重新领桶
  }

  clearRetryAfter(): void {
    this.retryAfterUntil = null;
  }

  /** AIMD 恢复期上限：floor 过后 interactive 的有效容量从首 burst 线性放开。 */
  private interactiveRecoveryCap(nowWall: number): number {
    if (this.recoveryArmedAt == null) return this.pools.interactive.params.capacity;
    if (this.retryAfterUntil != null && nowWall < this.retryAfterUntil)
      return this.pools.interactive.params.capacity; // floor 期间由 acquire 直接拒绝，无需 cap
    const elapsed = nowWall - Math.max(this.recoveryArmedAt, this.retryAfterUntil ?? 0);
    const cap = Math.min(
      this.pools.interactive.params.capacity,
      AIMD_FIRST_BURST + Math.floor(elapsed / AIMD_STEP_MS) * AIMD_STEP_TOKENS,
    );
    if (cap >= this.pools.interactive.params.capacity) this.recoveryArmedAt = null;
    return cap;
  }

  private refill(): void {
    // 进程内补给按单调时钟差计算（Date.now 会被改时间影响）；落盘/读回才用墙上时钟。
    const now = this.monotonic();
    this.pools.interactive.refill(now);
    this.pools.background.refill(now);
  }

  private monotonic(): number {
    return performance.now() - UpstreamGateway.monoOrigin;
  }

  /** 取一个令牌 + 一个并发位（按池）；返回 release 闭包（令牌不回收，并发位回收）。
   * Retry-After 未到则两池同拒（调用方按 RATE_LIMITED 语义处理），等待超时同样拒绝。 */
  async acquire(
    quotaClass: QuotaClass = "background",
    timeoutMs = 20000,
    signal?: AbortSignal,
  ): Promise<AcquireResult> {
    const pool = this.pools[quotaClass];
    const started = this.monotonic();
    const deadline = started + timeoutMs;
    for (;;) {
      if (this.retryAfterUntil && Date.now() < this.retryAfterUntil)
        return { ok: false, reason: "retry-after" };
      if (pool.inflight < pool.params.concurrency) {
        this.refill();
        const effective =
          quotaClass === "interactive"
            ? Math.min(pool.available, this.interactiveRecoveryCap(Date.now()))
            : pool.available;
        if (effective >= 1) {
          pool.available -= 1;
          pool.inflight += 1;
          pool.noteWait(this.monotonic() - started);
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            pool.inflight = Math.max(0, pool.inflight - 1);
          };
          this.persist();
          return { ok: true, release };
        }
        const refillPerSecond = pool.params.refillPerSecond;
        const needMs = ((1 - effective) / refillPerSecond) * 1000;
        await sleep(Math.max(1, Math.min(needMs, 200)), signal);
      } else {
        await sleep(25, signal);
      }
      if (this.monotonic() >= deadline) return { ok: false, reason: "timeout" };
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const t = setTimeout(() => resolve(), ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

const TRANSIENT_MESSAGE =
  /网络不可达|域名无法解析|timeout|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket/i;

/** 瞬时故障指数退避重试（网络错误 / 5xx / 503）：基数 500ms，最多 retries 次，指数递增 + 抖动。 */
export async function withRetries<T>(
  fn: () => Promise<T>,
  {
    retries = 2,
    baseMs = 500,
    label = "",
  }: { retries?: number; baseMs?: number; label?: string } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const status = (error as { status?: number })?.status;
      const message = String((error as Error | undefined)?.message ?? "");
      const retryable = status === undefined ? TRANSIENT_MESSAGE.test(message) : status >= 500;
      if (!retryable || attempt === retries) break;
      await new Promise((r) => setTimeout(r, baseMs * 2 ** attempt + Math.random() * 100));
    }
  }
  if (label && lastError instanceof Error) lastError.message = `${label}: ${lastError.message}`;
  throw lastError;
}
