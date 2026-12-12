// Issue 列表只在已提交的单页快照上使用条件请求。稳定键限制槽数，完整 URL 校验查询窗口。
// 发现与成员核验使用独立的 EtagStore。本机接口的 ETag 不经此出口。
// 请求归属：同步轮/图补齐以 AsyncLocalStorage 标注项目，出口按项目计数（稳态预算按项目核算）。
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import type { UpstreamGateway } from "./gateway.ts";
import { INTERACTIVE_BATCH_LIMIT } from "./gateway.ts";
import type { QuotaClass } from "./gateway.ts";
import type { FileLogger } from "./logger.ts";
import type { SnapshotData } from "./store.ts";
import { httpOutcome, type hubAdmission } from "./hub-admission.ts";
import { CliTransport } from "./cli-transport.ts";
import type { AccessContextRef } from "../../shared/types.ts";

/** 每轮变动的查询参数：值不进 ETag 键（增量窗口游标），出现与否进键。 */
const VOLATILE_PARAMS = new Set(["updated_after", "since"]);

/** 429 未给 Retry-After 也未给 reset 时的保守下限（不给下限等于 15s 后照打）。 */
const DEFAULT_RATE_LIMIT_FLOOR_MS = 60_000;

export function stableKeyOf(url: string): string {
  const parsed = new URL(url);
  const params = [...parsed.searchParams.entries()]
    .map(([k, v]): [string, string] => [k, VOLATILE_PARAMS.has(k) ? "*" : v])
    .sort(([a], [b]) => a.localeCompare(b));
  const query = params.map(([k, v]) => `${k}=${v}`).join("&");
  return `${parsed.origin}${parsed.pathname}${query ? "?" + query : ""}`;
}

/** Retry-After 两种合法形态：秒数或 HTTP-date（RFC 9110 §10.2.3）。返回距现在的毫秒数。 */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | null {
  if (value == null || value.trim() === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export class EtagStore {
  private file: string;
  private state: Record<string, string>;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** 上限按 1 万级 Issue 项目的 detail/links 键量取，最久未用的先淘汰（读写都刷新次序）。 */
  private static readonly MAX_KEYS = 60_000;

  constructor(file: string) {
    this.file = file;
    this.state = {};
    try {
      if (existsSync(file))
        this.state = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      this.state = {};
    }
  }

  get(key: string): string | null {
    const value = this.state[key];
    if (value == null) return null;
    delete this.state[key];
    this.state[key] = value;
    return value;
  }

  set(key: string, etag: string): void {
    delete this.state[key];
    this.state[key] = etag;
    const keys = Object.keys(this.state);
    if (keys.length > EtagStore.MAX_KEYS)
      for (const k of keys.slice(0, keys.length - EtagStore.MAX_KEYS)) delete this.state[k];
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 200);
    this.saveTimer.unref?.();
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state), "utf8");
      renameSync(tmp, this.file);
    } catch {}
  }
}

/** 兼容 github.ts 既有 ValidatorStore 形状。 */
export function asValidatorStore(store: EtagStore): {
  get(url: string): string | null;
  set(url: string, etag: string): void;
} {
  return {
    get: (url) => store.get(stableKeyOf(url)),
    set: (url, etag) => store.set(stableKeyOf(url), etag),
  };
}

export interface UpstreamContext {
  cliRead?: { apiBase: string; accessContext: AccessContextRef };
  signal?: AbortSignal;
  admission?: ReturnType<typeof hubAdmission>;
  gateway: UpstreamGateway;
  etags: EtagStore;
  logger?: FileLogger | null;
}

let context: UpstreamContext | null = null;
const connections = new AsyncLocalStorage<UpstreamContext>();

export function withUpstreamContext<T>(ctx: UpstreamContext, fn: () => T): T {
  return connections.run(ctx, fn);
}

/** 一后端一进程（K4）：网关与验证器以进程级上下文注入，全部平台 fetch 经此收口。 */
export function setUpstreamContext(ctx: UpstreamContext): void {
  context = ctx;
}

export function currentUpstreamContext(): UpstreamContext | null {
  return connections.getStore() ?? context;
}

/** 请求归属范围：同步轮/图补齐期间发出的上游请求计入该项目，并累计到本范围的计数器。
 * quotaClass 决定该工作负载走哪个配额池（C1 分类表）；quotaRequests 是批量闸门的计数。 */
export interface UpstreamScope {
  listValidators?: SnapshotData["listValidators"];
  projectId: string | null;
  requests: number;
  conditionalHits: number;
  quotaClass: QuotaClass;
  quotaRequests: number;
}

const scopeStorage = new AsyncLocalStorage<UpstreamScope>();

export async function withUpstreamScope<T>(
  projectId: string | null,
  fn: (scope: UpstreamScope) => Promise<T>,
  opts: { quotaClass?: QuotaClass } = {},
): Promise<T> {
  // 嵌套 scope（如 interactive 详情路由内部的补齐调用）继承外层配额类，避免分类被内层默认值冲掉。
  const outer = scopeStorage.getStore();
  const scope: UpstreamScope = {
    projectId,
    requests: 0,
    conditionalHits: 0,
    quotaClass: opts.quotaClass ?? outer?.quotaClass ?? "background",
    quotaRequests: 0,
  };
  return scopeStorage.run(scope, () => fn(scope));
}

/** 当前异步链路的配额类（无 scope 时默认 background——批量工作负载的安全缺省）。 */
export function currentQuotaClass(): QuotaClass {
  return scopeStorage.getStore()?.quotaClass ?? "background";
}

export interface OutletResult {
  notModified: boolean;
  /** 304 时同样返回（空体），调用方可读取 X-Total 等列表头。 */
  response: Response | null;
  etag: string | null;
}

function logUpstream(level: "warn" | "info", message: string, extra?: unknown): void {
  currentUpstreamContext()?.logger?.[level]("upstream", message, extra);
}

const reader = new CliTransport();

async function readViaCli(
  config: NonNullable<UpstreamContext["cliRead"]>, url: string, headers: Record<string, string>, signal: AbortSignal,
): Promise<Response> {
  const { accessContext, apiBase } = config;
  const base = new URL(apiBase);
  const github = accessContext.platform === "github";
  const expectedHost = github && accessContext.host === "github.com" ? "api.github.com" : accessContext.host;
  if (base.host !== expectedHost || base.pathname !== (github ? "/" : "/api/v4/") || !url.startsWith(apiBase))
    throw new Error("CLI 读取不支持此平台地址");
  const token = github ? headers.Authorization?.replace(/^Bearer /, "") : headers["PRIVATE-TOKEN"];
  if (!token) throw new Error("缺少当前连接令牌");
  const response = await reader.execute({
    auth: { accessContext, token }, endpoint: url.slice(apiBase.length), timeoutMs: 20000, signal,
    headers: Object.fromEntries(Object.entries(headers).filter(([key]) =>
      /^(accept|if-none-match|x-github-api-version)$/i.test(key))),
  });
  if (response.status == null)
    throw Object.assign(new Error("CLI 平台请求失败"), { outletTimeout: response.timedOut });
  return new Response(response.notModified || response.status === 204 ? null : response.bodyText, {
    status: response.status, headers: response.headers.raw,
  });
}

/** 收口后的上游 fetch：令牌桶取令牌 + 有界并发 + 条件请求 + 限流下限（429 / GitHub 403 限流）。
 * *不*在这里做重试（重试属于调用层的轮次语义），只做单次请求的收口。
 * conditional=false 用于调用方拿不到缓存 body、无法消费 304 的请求：不发 If-None-Match 就不会收到 304。 */
export async function upstreamFetch(
  url: string,
  init: RequestInit & { headers?: Record<string, string> },
  opts: { conditional?: boolean } = {},
): Promise<OutletResult> {
  const conditional = opts.conditional !== false;
  const context = currentUpstreamContext();
  if (!context) {
    // 未注入上下文（单元直连）时退化为普通 fetch，不携带条件请求。
    const response = await fetch(url, init);
    return { notModified: false, response, etag: response.headers.get("etag") };
  }
  const { gateway, etags } = context;
  const quotaClass = currentQuotaClass();
  const scope = scopeStorage.getStore();
  // H10 批量闸门：interactive 工作负载的请求数有硬上限，超限即拒——批量只能走 background。
  if (quotaClass === "interactive") {
    if (scope && scope.quotaRequests >= INTERACTIVE_BATCH_LIMIT) {
      const err = new Error(`INTERACTIVE_BATCH_LIMIT_${INTERACTIVE_BATCH_LIMIT}`);
      (err as unknown as { interactiveBatchOverflow: boolean }).interactiveBatchOverflow = true;
      throw err;
    }
    if (scope) scope.quotaRequests += 1;
  }
  const key = stableKeyOf(url);
  // 单页验证器只对应当前快照。其他查询窗口的旧响应不能证明当前内容未变。
  const path = new URL(url).pathname;
  const issuePath = /\/issues(?:\/|$)/.test(path);
  const list = path.endsWith("/issues") ? scope?.listValidators : null;
  const saved = list?.[key];
  if (list && conditional) {
    for (const previous of Object.keys(list)) if (previous !== key) delete list[previous];
  }
  const etag = !conditional ? null : issuePath
    ? (saved?.url === url ? saved.etag : null)
    : etags.get(key);
  const headers: Record<string, string> = { ...init.headers };
  if (etag) headers["If-None-Match"] = etag;

  const deadline = AbortSignal.timeout(20000);
  const signal = AbortSignal.any([deadline, ...[init.signal, context.signal].filter((s): s is AbortSignal => !!s)]);
  const acq = await gateway.acquire(quotaClass, 20000, signal);
  if (!acq.ok) {
    if (acq.reason === "retry-after") {
      const until = gateway.state().retryAfterUntil;
      const err = new Error(`RATE_LIMITED_UNTIL_${until ?? ""}`);
      (
        err as unknown as { outletRetryAfter: boolean; retryAfterUntil: number | null }
      ).outletRetryAfter = true;
      (err as unknown as { retryAfterUntil: number | null }).retryAfterUntil = until;
      throw err;
    }
    const err = new Error("UPSTREAM_GATEWAY_TIMEOUT");
    (err as unknown as { outletTimeout: boolean }).outletTimeout = true;
    throw err;
  }
  let response: Response;
  try {
    const settle = await context.admission?.(url, signal);
    try {
      response = context.cliRead && (!init.method || init.method === "GET")
        ? await readViaCli(context.cliRead, url, headers, signal)
        : await fetch(url, { ...init, headers, signal });
    } catch (error) {
      await settle?.({ status: null, uncertain: true });
      throw error;
    }
    await settle?.(httpOutcome(response));
  } finally {
    acq.release();
  }
  if (response.status === 304 && etag) {
    const returned = response.headers.get("etag");
    if (returned && returned !== etag) throw new Error("响应验证器与已提交版本不匹配");
    if (list && (response.headers.get("x-next-page") ||
        Number(response.headers.get("x-total-pages")) > 1 ||
        Number(response.headers.get("x-total")) > 100 ||
        /rel="?next"?/i.test(response.headers.get("link") ?? "")))
      throw new Error("首页未变化，但分页范围已发生变化");
    recordRequest(true);
    return { notModified: true, response, etag };
  }
  recordRequest(false);
  const rateLimitFloor = rateLimitFloorOf(response);
  if (rateLimitFloor != null) {
    gateway.noteRetryAfter(Date.now() + rateLimitFloor);
    logUpstream(
      "warn",
      `GET ${path} ${response.status} retry-after=${Math.round(rateLimitFloor / 1000)}s`,
    );
  } else if (response.status >= 500) {
    logUpstream("warn", `GET ${path} ${response.status}`);
  }
  const newEtag = response.headers.get("etag");
  // 无条件请求不改写验证器（除非与已存值相同）：条件请求方的 304 语义是「与我上次处理的响应同体」，
  // 旁路的无条件请求（如成员核验取全量 detail）不能替它们推进验证器。
  if (list && response.ok && conditional) {
    if (newEtag) list[key] = { url, etag: newEtag };
    else delete list[key];
  } else if (!issuePath && newEtag && response.ok && (conditional || etags.get(key) === newEtag))
    etags.set(key, newEtag);
  return { notModified: false, response, etag: newEtag };
}

/** 限流下限（毫秒）：429 一律成立；403 只在上游明示限流（remaining=0 或带 Retry-After）时成立。 */
function rateLimitFloorOf(response: Response): number | null {
  const headers = response.headers;
  const retryAfter = parseRetryAfterMs(headers.get("retry-after"));
  const resetSeconds = Number(headers.get("x-ratelimit-reset") ?? "");
  const resetMs =
    Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 - Date.now() : null;
  const floors = [retryAfter, resetMs != null && resetMs > 0 ? resetMs : null].filter(
    (v): v is number => v != null,
  );
  if (response.status === 429)
    return floors.length ? Math.max(...floors) : DEFAULT_RATE_LIMIT_FLOOR_MS;
  if (
    response.status === 403 &&
    (headers.get("x-ratelimit-remaining") === "0" || headers.get("retry-after") != null)
  ) {
    return floors.length ? Math.max(...floors) : DEFAULT_RATE_LIMIT_FLOOR_MS;
  }
  return null;
}

// ── 上游请求统计（诊断 upstream.* 与预算的观测面；仅统计经 outlet 收口的请求） ──
const HOUR_MS = 60 * 60 * 1000;
const globalTimestamps: number[] = [];
const projectTimestamps = new Map<string, number[]>();
let lastRound: { requests: number; conditionalHits: number } | null = null;

function trim(list: number[], cutoff: number): void {
  let drop = 0;
  while (drop < list.length && list[drop] < cutoff) drop += 1;
  if (drop) list.splice(0, drop);
}

function recordRequest(notModified: boolean): void {
  const now = Date.now();
  globalTimestamps.push(now);
  trim(globalTimestamps, now - HOUR_MS);
  const scope = scopeStorage.getStore();
  if (!scope) return;
  scope.requests += 1;
  if (notModified) scope.conditionalHits += 1;
  if (scope.projectId != null) {
    let list = projectTimestamps.get(scope.projectId);
    if (!list) projectTimestamps.set(scope.projectId, (list = []));
    list.push(now);
    trim(list, now - HOUR_MS);
  }
}

/** 同步轮结束时登记本轮请求量（诊断 lastRound*）。 */
export function noteRoundUpstream(scope: UpstreamScope): void {
  lastRound = { requests: scope.requests, conditionalHits: scope.conditionalHits };
}

/** 某项目在最近 windowMs 内经出口发出的请求数（稳态预算按项目核算）。 */
export function projectRequestsWithin(
  projectId: string,
  windowMs: number,
): {
  count: number;
  oldestAt: number | null;
} {
  const list = projectTimestamps.get(projectId) ?? [];
  const cutoff = Date.now() - windowMs;
  let first = 0;
  while (first < list.length && list[first] < cutoff) first += 1;
  return { count: list.length - first, oldestAt: first < list.length ? list[first] : null };
}

export function upstreamStats(): {
  lastRoundRequests: number | null;
  lastRoundConditionalHits: number | null;
  lastHourRequests: number;
  lastHourRequestsByProject: Record<string, number>;
} {
  const cutoff = Date.now() - HOUR_MS;
  trim(globalTimestamps, cutoff);
  const byProject: Record<string, number> = {};
  for (const [projectId, list] of projectTimestamps) {
    trim(list, cutoff);
    byProject[projectId] = list.length;
  }
  return {
    lastRoundRequests: lastRound?.requests ?? null,
    lastRoundConditionalHits: lastRound?.conditionalHits ?? null,
    lastHourRequests: globalTimestamps.length,
    lastHourRequestsByProject: byProject,
  };
}
