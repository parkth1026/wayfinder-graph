// 受控 gh / glab 子进程传输层：凭据环境隔离、-i 状态行解析（含 HTTP 304 exitCode=1 识别）、
// --input - JSON 标准输入、有界分页让权，以及双层 deadline 共享任务协调器。
import { spawn, type ChildProcess } from "node:child_process";
import type { AccessContextRef, Platform, ResourceCoverage } from "../../shared/types.ts";
import { isNonEmptyArray } from "./parse.ts";

export type CliErrorCode =
  | "AUTH_EXPIRED"
  | "RATE_LIMITED"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "GRAPHQL_ERROR"
  | "UPSTREAM_TRUNCATED_PAYLOAD"
  | "UPSTREAM_SPAWN_FAILED"
  | "UPSTREAM_TIMEOUT"
  | "CALLER_WAIT_TIMEOUT"
  | "UPSTREAM_HTTP_ERROR"
  | "UPSTREAM_MALFORMED_RESPONSE";

export interface GraphqlErrorEntry {
  message: string;
  type?: string;
  path?: Array<string | number>;
  extensions?: Record<string, unknown>;
}

export interface ParsedCliHeaders {
  raw: Record<string, string>;
  etag: string | null;
  retryAfter: string | null;
  retryAfterMs: number | null;
  pollIntervalSec: number | null;
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
  rateLimitUsed: number | null;
  rateLimitResetEpochSec: number | null;
  rateLimitResource: string | null;
  link: string | null;
  nextLinkUrl: string | null;
  nextPage: string | null;
  total: number | null;
}

export interface CliTransportErrorDetail {
  code: CliErrorCode;
  message: string;
  retryable: boolean;
  status: number | null;
  retryAfterMs: number | null;
}

export interface CliTransportResponse<T = unknown> {
  ok: boolean;
  status: number | null;
  statusText: string;
  notModified: boolean;
  headers: ParsedCliHeaders;
  bodyText: string;
  json: T | null;
  graphqlErrors: GraphqlErrorEntry[] | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
  error: CliTransportErrorDetail | null;
}

export interface CliBoundAuth {
  accessContext: AccessContextRef;
  token: string;
}

export interface CliRequestInput {
  auth: CliBoundAuth;
  endpoint: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  ifNoneMatch?: string | null;
  jsonBody?: unknown;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface CliBinaryOverride {
  binaryPath: string;
  preArgs?: string[];
}

export interface CliTransportOptions {
  baseEnv?: NodeJS.ProcessEnv;
  defaultTimeoutMs?: number;
  defaultMaxOutputBytes?: number;
  maxConcurrentProcesses?: number;
  now?: () => number;
  binaries?: Partial<Record<Platform, CliBinaryOverride>>;
}

export interface BoundedPagesRequest extends Omit<CliRequestInput, "endpoint"> {
  endpoint: string;
  perPage?: number;
  maxPages?: number;
  startPage?: number;
  onPageYield?: (pageIndex: number) => Promise<void> | void;
}

export interface BoundedPageEntry<TItem = unknown> {
  pageIndex: number;
  requestEndpoint: string;
  status: number | null;
  notModified: boolean;
  headers: ParsedCliHeaders;
  items: TItem[];
  rawBodyText: string;
}

export interface BoundedPagesResult<TItem = unknown> {
  ok: boolean;
  coverage: Extract<ResourceCoverage, "complete" | "bounded" | "partial" | "none">;
  nextCursor: string | null;
  pages: BoundedPageEntry<TItem>[];
  items: TItem[];
  notModified: boolean;
  error: CliTransportErrorDetail | null;
}

/** 必须从宿主环境剥离的敏感凭据与可变激活上下文变量。 */
const STRIPPED_ENV_KEYS: Record<string, true> = {
  GH_TOKEN: true,
  GITHUB_TOKEN: true,
  GH_ENTERPRISE_TOKEN: true,
  GITLAB_TOKEN: true,
  GITLAB_HOST: true,
  OAUTH_TOKEN: true,
  GLAB_TOKEN: true,
  GITHUB_ENTERPRISE_TOKEN: true,
};

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT = 8;
const SECONDARY_RATE_LIMIT_FLOOR_MS = 60_000;

/** 解析 Retry-After 秒数或 HTTP-date，返回非负毫秒数。 */
export function parseRetryAfterHeaderMs(value: string | null | undefined, nowMs = Date.now()): number | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const sec = Number(trimmed);
  if (Number.isFinite(sec)) {
    return Math.max(0, Math.round(sec * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return null;
}

/** 从文本中擦除已绑定令牌，防止意外回显进入错误消息或诊断日志。 */
export function redactSecretText(text: string, secret: string): string {
  if (!text || !secret) return text;
  return text.split(secret).join("[REDACTED]");
}

/** 构建受控子进程环境变量：剥离外部令牌，固定非交互开关，仅注入当前 AccessContext 令牌。 */
export function buildIsolatedCliEnv(
  baseEnv: NodeJS.ProcessEnv,
  auth: CliBoundAuth,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue;
    if (STRIPPED_ENV_KEYS[key.toUpperCase()]) continue;
    clean[key] = val;
  }

  clean.NO_COLOR = "1";
  clean.GH_PROMPT_DISABLED = "1";
  clean.GLAB_CHECK_UPDATE = "false";
  clean.GH_PAGER = "";
  clean.PAGER = "";

  const host = auth.accessContext.host.trim().toLowerCase();
  if (auth.accessContext.platform === "github") {
    clean.GH_TOKEN = auth.token;
    if (host !== "github.com") {
      clean.GH_ENTERPRISE_TOKEN = auth.token;
    }
  } else {
    clean.GITLAB_TOKEN = auth.token;
  }
  return clean;
}

/** 构建 gh / glab api 参数数组，绝不在命令行参数中携带令牌。 */
export function buildCliApiArgs(input: CliRequestInput): string[] {
  const { auth, endpoint, headers, ifNoneMatch, jsonBody } = input;
  const method = input.method ?? (jsonBody !== undefined ? "POST" : "GET");
  const host = auth.accessContext.host.trim();
  const args: string[] = ["api"];

  if (auth.accessContext.platform === "github") {
    if (host.toLowerCase() !== "github.com") {
      args.push("--hostname", host);
    }
  } else {
    args.push("--hostname", host);
  }

  args.push("-i");

  const hasBody = jsonBody !== undefined;
  if (hasBody || method !== "GET") {
    args.push("-X", method);
  }

  const mergedHeaders: Record<string, string> = {};
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      mergedHeaders[k] = v;
    }
  }
  if (ifNoneMatch) {
    mergedHeaders["If-None-Match"] = ifNoneMatch;
  }
  if (hasBody) {
    const hasContentType = Object.keys(mergedHeaders).some(
      (k) => k.toLowerCase() === "content-type",
    );
    if (!hasContentType) {
      mergedHeaders["Content-Type"] = "application/json";
    }
  }

  for (const [k, v] of Object.entries(mergedHeaders)) {
    args.push("-H", `${k}: ${v}`);
  }

  if (hasBody) {
    args.push("--input", "-");
  }

  args.push(endpoint);
  return args;
}

function parseOptionalInt(val: string | undefined): number | null {
  if (val === undefined || val.trim() === "") return null;
  const n = Number(val.trim());
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** 解析 RFC 8288 Link 头中的 rel="next" 目标。 */
export function extractNextLinkUrl(linkHeader: string | null | undefined): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    if (!/;\s*rel\s*=\s*"?next"?(?:\s*;|\s*$)/i.test(part)) continue;
    const match = part.match(/<([^>]+)>/);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return null;
}

function emptyParsedHeaders(): ParsedCliHeaders {
  return {
    raw: {},
    etag: null,
    retryAfter: null,
    retryAfterMs: null,
    pollIntervalSec: null,
    rateLimitLimit: null,
    rateLimitRemaining: null,
    rateLimitUsed: null,
    rateLimitResetEpochSec: null,
    rateLimitResource: null,
    link: null,
    nextLinkUrl: null,
    nextPage: null,
    total: null,
  };
}

function buildParsedHeaders(raw: Record<string, string>, nowMs: number): ParsedCliHeaders {
  const retryAfter = raw["retry-after"] ?? null;
  const link = raw["link"] ?? null;
  const resetSec =
    parseOptionalInt(raw["x-ratelimit-reset"]) ?? parseOptionalInt(raw["ratelimit-reset"]);
  return {
    raw,
    etag: raw["etag"] ?? null,
    retryAfter,
    retryAfterMs: parseRetryAfterHeaderMs(retryAfter, nowMs),
    pollIntervalSec: parseOptionalInt(raw["x-poll-interval"]),
    rateLimitLimit:
      parseOptionalInt(raw["x-ratelimit-limit"]) ?? parseOptionalInt(raw["ratelimit-limit"]),
    rateLimitRemaining:
      parseOptionalInt(raw["x-ratelimit-remaining"]) ??
      parseOptionalInt(raw["ratelimit-remaining"]),
    rateLimitUsed:
      parseOptionalInt(raw["x-ratelimit-used"]) ?? parseOptionalInt(raw["ratelimit-used"]),
    rateLimitResetEpochSec: resetSec,
    rateLimitResource: raw["x-ratelimit-resource"] ?? null,
    link,
    nextLinkUrl: extractNextLinkUrl(link),
    nextPage: raw["x-next-page"] && raw["x-next-page"].trim() !== "" ? raw["x-next-page"].trim() : null,
    total: parseOptionalInt(raw["x-total"]),
  };
}

export interface FramedHttpOutput {
  status: number | null;
  statusText: string;
  headers: ParsedCliHeaders;
  bodyText: string;
}

/**
 * 解析 gh/glab `api -i` 的标准输出：支持 1xx/重定向/代理隧道连续多段 HTTP 状态块，
 * 取最后一个 HTTP 状态块作为终态响应头，其双换行之后的内容原样保留为 bodyText。
 */
export function parseIncludedHttpOutput(stdout: string, nowMs = Date.now()): FramedHttpOutput {
  if (!stdout.startsWith("HTTP/")) {
    return {
      status: null,
      statusText: "",
      headers: emptyParsedHeaders(),
      bodyText: stdout,
    };
  }

  let cursor = 0;
  let lastStatus: number | null = null;
  let lastStatusText = "";
  let lastRawHeaders: Record<string, string> = {};

  while (cursor < stdout.length) {
    const slice = stdout.slice(cursor);
    const statusMatch = slice.match(/^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:[ \t]+([^\r\n]*))?\r?\n/);
    if (!statusMatch) break;

    const statusCode = Number(statusMatch[1]);
    const statusText = (statusMatch[2] ?? "").trim();

    let sepIndex = -1;
    let sepLen = 0;
    const crlfIndex = slice.indexOf("\r\n\r\n");
    const lfIndex = slice.indexOf("\n\n");
    if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex < lfIndex)) {
      sepIndex = crlfIndex;
      sepLen = 4;
    } else if (lfIndex !== -1) {
      sepIndex = lfIndex;
      sepLen = 2;
    }

    if (sepIndex === -1) {
      // 只有状态行和未闭合头（或无空行尾部）
      const headerPart = slice.slice(statusMatch[0].length);
      const raw: Record<string, string> = {};
      for (const line of headerPart.split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon > 0) {
          const key = line.slice(0, colon).trim().toLowerCase();
          const val = line.slice(colon + 1).trim();
          raw[key] = raw[key] ? `${raw[key]}, ${val}` : val;
        }
      }
      return {
        status: statusCode,
        statusText,
        headers: buildParsedHeaders(raw, nowMs),
        bodyText: "",
      };
    }

    const headerBlock = slice.slice(statusMatch[0].length, sepIndex);
    const raw: Record<string, string> = {};
    for (const line of headerBlock.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon > 0) {
        const key = line.slice(0, colon).trim().toLowerCase();
        const val = line.slice(colon + 1).trim();
        raw[key] = raw[key] ? `${raw[key]}, ${val}` : val;
      }
    }

    lastStatus = statusCode;
    lastStatusText = statusText;
    lastRawHeaders = raw;
    cursor += sepIndex + sepLen;

    // 若为 1xx 临时响应或下一段紧跟 HTTP/ 状态行（如代理 CONNECT 200 后紧跟真实响应），继续前进
    const remaining = stdout.slice(cursor);
    const hasNextHttpBlock =
      (statusCode >= 100 && statusCode < 200) ||
      ((statusCode >= 300 && statusCode < 400 || statusCode === 200) &&
        /^HTTP\/\d+(?:\.\d+)?\s+\d{3}\b/.test(remaining));
    if (!hasNextHttpBlock) {
      break;
    }
  }

  return {
    status: lastStatus,
    statusText: lastStatusText,
    headers: buildParsedHeaders(lastRawHeaders, nowMs),
    bodyText: stdout.slice(cursor),
  };
}

function isSecondaryRateLimitBody(bodyText: string, stderr: string): boolean {
  const combined = `${bodyText}\n${stderr}`;
  return /secondary rate limit|abuse detection|exceeded a secondary|rate limit exceeded|too many requests/i.test(
    combined,
  );
}

function computeRateLimitWaitMs(headers: ParsedCliHeaders, nowMs: number, isSecondary: boolean): number {
  const candidates: number[] = [];
  if (headers.retryAfterMs !== null) {
    candidates.push(headers.retryAfterMs);
  }
  if (headers.rateLimitResetEpochSec !== null) {
    const resetDelta = headers.rateLimitResetEpochSec * 1000 - nowMs;
    if (resetDelta > 0) {
      candidates.push(resetDelta);
    }
  }
  if (candidates.length > 0) {
    return Math.max(...candidates);
  }
  if (isSecondary) {
    return SECONDARY_RATE_LIMIT_FLOOR_MS;
  }
  return SECONDARY_RATE_LIMIT_FLOOR_MS;
}

function extractGraphqlErrors(parsedJson: unknown): GraphqlErrorEntry[] | null {
  if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return null;
  }
  const record = parsedJson as Record<string, unknown>;
  if (!Array.isArray(record.errors) || record.errors.length === 0) {
    return null;
  }
  const entries: GraphqlErrorEntry[] = [];
  for (const rawItem of record.errors) {
    if (rawItem && typeof rawItem === "object") {
      const obj = rawItem as Record<string, unknown>;
      entries.push({
        message: typeof obj.message === "string" ? obj.message : "GraphQL execution error",
        type: typeof obj.type === "string" ? obj.type : undefined,
        path: Array.isArray(obj.path)
          ? obj.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number")
          : undefined,
        extensions:
          obj.extensions && typeof obj.extensions === "object" && !Array.isArray(obj.extensions)
            ? (obj.extensions as Record<string, unknown>)
            : undefined,
      });
    }
  }
  return entries.length > 0 ? entries : null;
}

class ProcessSlotLimiter {
  maxConcurrent: number;
  activeCount: number;
  waitQueue: Array<() => void>;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.activeCount = 0;
    this.waitQueue = [];
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new Error("aborted before acquiring process slot"));
    }
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      return Promise.resolve(this.createReleaser());
    }
    return new Promise<() => void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waitQueue.indexOf(wake);
        if (idx !== -1) this.waitQueue.splice(idx, 1);
        reject(new Error("aborted while waiting for process slot"));
      };
      const wake = () => {
        signal?.removeEventListener("abort", onAbort);
        this.activeCount += 1;
        resolve(this.createReleaser());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waitQueue.push(wake);
    });
  }

  createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeCount = Math.max(0, this.activeCount - 1);
      const next = this.waitQueue.shift();
      if (next) next();
    };
  }
}

export class CliTransport {
  baseEnv: NodeJS.ProcessEnv;
  defaultTimeoutMs: number;
  defaultMaxOutputBytes: number;
  now: () => number;
  binaries: Partial<Record<Platform, CliBinaryOverride>>;
  slotLimiter: ProcessSlotLimiter;

  constructor(options: CliTransportOptions = {}) {
    this.baseEnv = options.baseEnv ?? process.env;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultMaxOutputBytes = options.defaultMaxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.now = options.now ?? (() => Date.now());
    this.binaries = options.binaries ?? {};
    this.slotLimiter = new ProcessSlotLimiter(
      options.maxConcurrentProcesses ?? DEFAULT_MAX_CONCURRENT,
    );
  }

  get activeProcessCount(): number {
    return this.slotLimiter.activeCount;
  }

  resolveCommand(platform: Platform): { binary: string; preArgs: string[] } {
    const override = this.binaries[platform];
    if (override) {
      return { binary: override.binaryPath, preArgs: override.preArgs ?? [] };
    }
    return {
      binary: platform === "github" ? "gh" : "glab",
      preArgs: [],
    };
  }

  async execute<T = unknown>(input: CliRequestInput): Promise<CliTransportResponse<T>> {
    const startedAt = this.now();
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
    const maxOutputBytes = input.maxOutputBytes ?? this.defaultMaxOutputBytes;
    const token = input.auth.token;

    let releaseSlot: (() => void) | null = null;
    const deadline = AbortSignal.timeout(timeoutMs);
    const requestSignal = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline;
    try {
      releaseSlot = await this.slotLimiter.acquire(requestSignal);
      requestSignal.throwIfAborted();
    } catch {
      releaseSlot?.();
      return {
        ok: false,
        status: null,
        statusText: "",
        notModified: false,
        headers: emptyParsedHeaders(),
        bodyText: "",
        json: null,
        graphqlErrors: null,
        exitCode: null,
        signal: null,
        stderr: "",
        truncated: false,
        timedOut: true,
        durationMs: Math.max(0, this.now() - startedAt),
        error: {
          code: "UPSTREAM_TIMEOUT",
          message: "Request aborted before CLI process started",
          retryable: true,
          status: null,
          retryAfterMs: null,
        },
      };
    }

    const { binary, preArgs } = this.resolveCommand(input.auth.accessContext.platform);
    const cliArgs = [...preArgs, ...buildCliApiArgs(input)];
    const env = buildIsolatedCliEnv(this.baseEnv, input.auth);

    return new Promise<CliTransportResponse<T>>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(binary, cliArgs, {
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env,
        });
      } catch (err) {
        releaseSlot?.();
        const rawMsg = err instanceof Error ? err.message : String(err);
        resolve({
          ok: false,
          status: null,
          statusText: "",
          notModified: false,
          headers: emptyParsedHeaders(),
          bodyText: "",
          json: null,
          graphqlErrors: null,
          exitCode: null,
          signal: null,
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: Math.max(0, this.now() - startedAt),
          error: {
            code: "UPSTREAM_SPAWN_FAILED",
            message: redactSecretText(`Failed to spawn CLI binary: ${rawMsg}`, token),
            retryable: false,
            status: null,
            retryAfterMs: null,
          },
        });
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let spawnError: Error | null = null;
      let settled = false;

      const terminateChild = () => {
        try {
          child.kill();
        } catch {
          /* ignore kill errors on exited child */
        }
      };

      const onAbort = () => {
        timedOut = true;
        terminateChild();
      };
      requestSignal.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        if (truncated) return;
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > maxOutputBytes) {
          truncated = true;
          terminateChild();
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderrBytes < 256 * 1024) {
          stderrChunks.push(chunk);
          stderrBytes += chunk.byteLength;
        }
      });

      child.on("error", (err) => {
        spawnError = err;
      });

      // stdin 写入 JSON 载荷（忽略子进程提前退出引发的 EPIPE）
      if (child.stdin) {
        child.stdin.on("error", () => {
          /* EPIPE / EOF handled via process close */
        });
        if (input.jsonBody !== undefined) {
          child.stdin.end(JSON.stringify(input.jsonBody), "utf8");
        } else {
          child.stdin.end();
        }
      }

      // 关键契约：仅在 'close' 事件触发后释放进程并发槽位并收敛结果！
      child.on("close", (exitCode, signal) => {
        if (settled) return;
        settled = true;
        requestSignal.removeEventListener("abort", onAbort);
        releaseSlot?.();

        const nowMs = this.now();
        const durationMs = Math.max(0, nowMs - startedAt);
        const stderrText = redactSecretText(
          Buffer.concat(stderrChunks).toString("utf8").trim(),
          token,
        );

        if (truncated) {
          resolve({
            ok: false,
            status: null,
            statusText: "",
            notModified: false,
            headers: emptyParsedHeaders(),
            bodyText: "",
            json: null,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: true,
            timedOut: false,
            durationMs,
            error: {
              code: "UPSTREAM_TRUNCATED_PAYLOAD",
              message: `CLI stdout exceeded maxOutputBytes (${maxOutputBytes} bytes)`,
              retryable: false,
              status: null,
              retryAfterMs: null,
            },
          });
          return;
        }

        if (spawnError) {
          resolve({
            ok: false,
            status: null,
            statusText: "",
            notModified: false,
            headers: emptyParsedHeaders(),
            bodyText: "",
            json: null,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: false,
            timedOut: false,
            durationMs,
            error: {
              code: "UPSTREAM_SPAWN_FAILED",
              message: redactSecretText(
                `CLI process failed: ${spawnError.message}`,
                token,
              ),
              retryable: false,
              status: null,
              retryAfterMs: null,
            },
          });
          return;
        }

        if (timedOut) {
          resolve({
            ok: false,
            status: null,
            statusText: "",
            notModified: false,
            headers: emptyParsedHeaders(),
            bodyText: "",
            json: null,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: false,
            timedOut: true,
            durationMs,
            error: {
              code: "UPSTREAM_TIMEOUT",
              message: `CLI process timed out or aborted after ${durationMs}ms`,
              retryable: true,
              status: null,
              retryAfterMs: null,
            },
          });
          return;
        }

        const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
        const framed = parseIncludedHttpOutput(rawStdout, nowMs);
        const safeBodyText = redactSecretText(framed.bodyText, token);

        // 实测核心规则：gh 2.97.0 与 glab 1.123.0 在 HTTP 304 Not Modified 时均以 exitCode = 1 退出！
        if (framed.status === 304) {
          resolve({
            ok: true,
            status: 304,
            statusText: framed.statusText || "Not Modified",
            notModified: true,
            headers: framed.headers,
            bodyText: "",
            json: null,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: false,
            timedOut: false,
            durationMs,
            error: null,
          });
          return;
        }

        let parsedJson: T | null = null;
        const trimmedBody = framed.bodyText.trim();
        if (
          trimmedBody.startsWith("{") ||
          trimmedBody.startsWith("[")
        ) {
          try {
            parsedJson = JSON.parse(trimmedBody) as T;
          } catch {
            parsedJson = null;
          }
        }

        if (framed.status === null) {
          resolve({
            ok: false,
            status: null,
            statusText: "",
            notModified: false,
            headers: framed.headers,
            bodyText: safeBodyText,
            json: null,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: false,
            timedOut: false,
            durationMs,
            error: {
              code: "UPSTREAM_MALFORMED_RESPONSE",
              message: stderrText || "Missing HTTP status line in CLI -i response",
              retryable: true,
              status: null,
              retryAfterMs: null,
            },
          });
          return;
        }

        const graphqlErrors = extractGraphqlErrors(parsedJson);
        if (framed.status >= 200 && framed.status < 300) {
          if (graphqlErrors && isNonEmptyArray(graphqlErrors)) {
            const firstMsg = redactSecretText(graphqlErrors[0].message, token);
            const isRateLimitGql = graphqlErrors.some(
              (e) =>
                e.type === "RATE_LIMITED" ||
                /rate limit/i.test(e.message),
            );
            const waitMs = isRateLimitGql
              ? computeRateLimitWaitMs(framed.headers, nowMs, true)
              : null;
            resolve({
              ok: false,
              status: framed.status,
              statusText: framed.statusText,
              notModified: false,
              headers: framed.headers,
              bodyText: safeBodyText,
              json: parsedJson,
              graphqlErrors,
              exitCode,
              signal,
              stderr: stderrText,
              truncated: false,
              timedOut: false,
              durationMs,
              error: {
                code: isRateLimitGql ? "RATE_LIMITED" : "GRAPHQL_ERROR",
                message: firstMsg,
                retryable: isRateLimitGql,
                status: framed.status,
                retryAfterMs: waitMs,
              },
            });
            return;
          }

          resolve({
            ok: true,
            status: framed.status,
            statusText: framed.statusText,
            notModified: false,
            headers: framed.headers,
            bodyText: safeBodyText,
            json: parsedJson,
            graphqlErrors: null,
            exitCode,
            signal,
            stderr: stderrText,
            truncated: false,
            timedOut: false,
            durationMs,
            error: null,
          });
          return;
        }

        const classified = classifyHttpError(
          framed.status,
          framed.headers,
          safeBodyText,
          stderrText,
          nowMs,
        );
        resolve({
          ok: false,
          status: framed.status,
          statusText: framed.statusText,
          notModified: false,
          headers: framed.headers,
          bodyText: safeBodyText,
          json: parsedJson,
          graphqlErrors,
          exitCode,
          signal,
          stderr: stderrText,
          truncated: false,
          timedOut: false,
          durationMs,
          error: classified,
        });
      });
    });
  }

  /**
   * 有界分页读取：默认 per_page=100，最大 maxPages 页，支持 Link: rel="next" 与 x-next-page，
   * 页间执行 await onPageYield?.(pageIndex) 让权，不独占实例配额与并发位。
   */
  async fetchBoundedPages<TItem = unknown>(
    request: BoundedPagesRequest,
  ): Promise<BoundedPagesResult<TItem>> {
    const perPage = Math.min(100, Math.max(1, request.perPage ?? 100));
    const maxPages = Math.max(1, request.maxPages ?? 10);
    const startPage = Math.max(1, request.startPage ?? 1);

    const pages: BoundedPageEntry<TItem>[] = [];
    const allItems: TItem[] = [];
    let currentEndpoint = ensurePaginationParams(request.endpoint, perPage, startPage);

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      if (pageIdx > 0 && request.onPageYield) {
        await request.onPageYield(pageIdx);
      }

      const res = await this.execute<TItem[]>({
        auth: request.auth,
        endpoint: currentEndpoint,
        method: request.method ?? "GET",
        headers: request.headers,
        ifNoneMatch: pageIdx === 0 ? request.ifNoneMatch : undefined,
        jsonBody: request.jsonBody,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        signal: request.signal,
      });

      if (res.notModified && pageIdx === 0) {
        return {
          ok: true,
          coverage: "complete",
          nextCursor: null,
          pages: [
            {
              pageIndex: 0,
              requestEndpoint: currentEndpoint,
              status: 304,
              notModified: true,
              headers: res.headers,
              items: [],
              rawBodyText: "",
            },
          ],
          items: [],
          notModified: true,
          error: null,
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          coverage: pages.length > 0 ? "partial" : "none",
          nextCursor: pages.length > 0 ? currentEndpoint : null,
          pages,
          items: allItems,
          notModified: false,
          error: res.error,
        };
      }

      const pageItems = Array.isArray(res.json) ? res.json : [];
      pages.push({
        pageIndex: pageIdx,
        requestEndpoint: currentEndpoint,
        status: res.status,
        notModified: false,
        headers: res.headers,
        items: pageItems,
        rawBodyText: res.bodyText,
      });
      for (const item of pageItems) {
        allItems.push(item);
      }

      const nextEndpoint = resolveNextPageEndpoint(
        request.endpoint,
        currentEndpoint,
        res.headers,
        perPage,
      );

      if (!nextEndpoint || pageItems.length === 0) {
        return {
          ok: true,
          coverage: "complete",
          nextCursor: null,
          pages,
          items: allItems,
          notModified: false,
          error: null,
        };
      }

      if (pageIdx + 1 >= maxPages) {
        return {
          ok: true,
          coverage: "bounded",
          nextCursor: nextEndpoint,
          pages,
          items: allItems,
          notModified: false,
          error: null,
        };
      }

      currentEndpoint = nextEndpoint;
    }

    return {
      ok: true,
      coverage: "complete",
      nextCursor: null,
      pages,
      items: allItems,
      notModified: false,
      error: null,
    };
  }
}

function classifyHttpError(
  status: number,
  headers: ParsedCliHeaders,
  bodyText: string,
  stderr: string,
  nowMs: number,
): CliTransportErrorDetail {
  const detailSnippet = extractErrorMessage(bodyText, stderr, status);

  if (status === 401) {
    return {
      code: "AUTH_EXPIRED",
      message: detailSnippet,
      retryable: false,
      status,
      retryAfterMs: null,
    };
  }

  if (status === 429) {
    const secondary = isSecondaryRateLimitBody(bodyText, stderr);
    return {
      code: "RATE_LIMITED",
      message: detailSnippet,
      retryable: true,
      status,
      retryAfterMs: computeRateLimitWaitMs(headers, nowMs, secondary),
    };
  }

  if (status === 403) {
    const secondary = isSecondaryRateLimitBody(bodyText, stderr);
    const primaryExhausted = headers.rateLimitRemaining === 0;
    const hasRetryHeader = headers.retryAfter !== null;
    if (primaryExhausted || hasRetryHeader || secondary) {
      return {
        code: "RATE_LIMITED",
        message: detailSnippet,
        retryable: true,
        status,
        retryAfterMs: computeRateLimitWaitMs(headers, nowMs, secondary || !primaryExhausted),
      };
    }
    return {
      code: "PERMISSION_DENIED",
      message: detailSnippet,
      retryable: false,
      status,
      retryAfterMs: null,
    };
  }

  if (status === 404) {
    return {
      code: "NOT_FOUND",
      message: detailSnippet,
      retryable: false,
      status,
      retryAfterMs: null,
    };
  }

  return {
    code: "UPSTREAM_HTTP_ERROR",
    message: detailSnippet,
    retryable: status >= 500,
    status,
    retryAfterMs: headers.retryAfterMs,
  };
}

function extractErrorMessage(bodyText: string, stderr: string, status: number): string {
  const trimmed = bodyText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") {
        return parsed.message.trim();
      }
      if (typeof parsed.error === "string" && parsed.error.trim() !== "") {
        return parsed.error.trim();
      }
    } catch {
      /* fall through */
    }
  }
  if (stderr) return stderr;
  return `HTTP ${status}`;
}

function ensurePaginationParams(endpoint: string, perPage: number, page: number): string {
  const dummyOrigin = "https://wayfinder.internal";
  const isFullUrl = /^https?:\/\//i.test(endpoint);
  const parsed = isFullUrl
    ? new URL(endpoint)
    : new URL(endpoint.startsWith("/") ? endpoint : `/${endpoint}`, dummyOrigin);

  if (!parsed.searchParams.has("per_page")) {
    parsed.searchParams.set("per_page", String(perPage));
  }
  if (!parsed.searchParams.has("page")) {
    parsed.searchParams.set("page", String(page));
  }

  if (isFullUrl) return parsed.toString();
  const rel = `${parsed.pathname}${parsed.search}`;
  return endpoint.startsWith("/") ? rel : rel.slice(1);
}

function resolveNextPageEndpoint(
  baseEndpoint: string,
  currentEndpoint: string,
  headers: ParsedCliHeaders,
  perPage: number,
): string | null {
  if (headers.nextLinkUrl) {
    const isBaseFull = /^https?:\/\//i.test(baseEndpoint);
    if (isBaseFull) return headers.nextLinkUrl;
    try {
      const parsed = new URL(headers.nextLinkUrl);
      // GitLab REST 链接带 /api/v4/ 前缀，glab api 相对路径若不带 /api/v4/ 则对齐原风格
      let pathname = parsed.pathname;
      if (!baseEndpoint.startsWith("/api/v4/") && !baseEndpoint.startsWith("api/v4/")) {
        pathname = pathname.replace(/^\/api\/v4\//, "/");
      }
      const combined = `${pathname}${parsed.search}`;
      return baseEndpoint.startsWith("/") ? combined : combined.replace(/^\//, "");
    } catch {
      return headers.nextLinkUrl;
    }
  }

  if (headers.nextPage) {
    const nextNum = Number(headers.nextPage);
    if (Number.isFinite(nextNum) && nextNum > 0) {
      const dummyOrigin = "https://wayfinder.internal";
      const isFull = /^https?:\/\//i.test(currentEndpoint);
      const parsed = isFull
        ? new URL(currentEndpoint)
        : new URL(currentEndpoint.startsWith("/") ? currentEndpoint : `/${currentEndpoint}`, dummyOrigin);
      parsed.searchParams.set("per_page", String(perPage));
      parsed.searchParams.set("page", String(Math.trunc(nextNum)));
      if (isFull) return parsed.toString();
      const rel = `${parsed.pathname}${parsed.search}`;
      return baseEndpoint.startsWith("/") ? rel : rel.slice(1);
    }
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 双层 Deadline 共享任务协调器（SharedTaskCoordinator）
// ─────────────────────────────────────────────────────────────────────────────

export class CallerWaitTimeoutError extends Error {
  code: "CALLER_WAIT_TIMEOUT";
  taskKey: string;

  constructor(taskKey: string, message = `Caller wait timed out for shared task '${taskKey}'`) {
    super(message);
    this.name = "CallerWaitTimeoutError";
    this.code = "CALLER_WAIT_TIMEOUT";
    this.taskKey = taskKey;
  }
}

export interface SharedTaskJoinOptions<T> {
  taskKey: string;
  taskDeadlineMs?: number;
  callerTimeoutMs?: number;
  callerSignal?: AbortSignal;
  onBackgroundCommit?: (result: T) => Promise<void> | void;
  run: (taskSignal: AbortSignal) => Promise<T>;
}

interface InflightTaskEntry<T> {
  promise: Promise<T>;
  abortController: AbortController;
  waiterCount: number;
}

export class SharedTaskCoordinator {
  defaultTaskDeadlineMs: number;
  inflight: Map<string, InflightTaskEntry<unknown>>;

  constructor(options: { defaultTaskDeadlineMs?: number } = {}) {
    this.defaultTaskDeadlineMs = options.defaultTaskDeadlineMs ?? 30_000;
    this.inflight = new Map();
  }

  get inflightCount(): number {
    return this.inflight.size;
  }

  isInflight(taskKey: string): boolean {
    return this.inflight.has(taskKey);
  }

  async runOrJoin<T>(options: SharedTaskJoinOptions<T>): Promise<{ value: T; shared: boolean }> {
    const existing = this.inflight.get(options.taskKey) as InflightTaskEntry<T> | undefined;
    let entry: InflightTaskEntry<T>;
    let isSharedJoin = false;

    if (existing) {
      entry = existing;
      entry.waiterCount += 1;
      isSharedJoin = true;
    } else {
      const abortController = new AbortController();
      const deadlineMs = options.taskDeadlineMs ?? this.defaultTaskDeadlineMs;
      const taskTimer = setTimeout(() => {
        abortController.abort(new Error(`Shared task '${options.taskKey}' exceeded taskDeadlineMs (${deadlineMs}ms)`));
      }, deadlineMs);

      const taskPromise = (async () => {
        try {
          const result = await options.run(abortController.signal);
          if (options.onBackgroundCommit) {
            await options.onBackgroundCommit(result);
          }
          return result;
        } finally {
          clearTimeout(taskTimer);
          this.inflight.delete(options.taskKey);
        }
      })();

      // 防止所有调用方提前超时离开后，底层任务若最终失败产生 unhandledRejection
      void taskPromise.catch(() => undefined);

      entry = {
        promise: taskPromise,
        abortController,
        waiterCount: 1,
      };
      this.inflight.set(options.taskKey, entry as InflightTaskEntry<unknown>);
    }

    if (options.callerSignal?.aborted) {
      entry.waiterCount = Math.max(0, entry.waiterCount - 1);
      throw new CallerWaitTimeoutError(
        options.taskKey,
        `Caller signal already aborted for '${options.taskKey}'`,
      );
    }

    return new Promise<{ value: T; shared: boolean }>((resolve, reject) => {
      let finished = false;
      let callerTimer: NodeJS.Timeout | null = null;

      const cleanupCaller = () => {
        if (callerTimer !== null) {
          clearTimeout(callerTimer);
          callerTimer = null;
        }
        options.callerSignal?.removeEventListener("abort", onCallerAbort);
      };

      const onCallerAbort = () => {
        if (finished) return;
        finished = true;
        cleanupCaller();
        entry.waiterCount = Math.max(0, entry.waiterCount - 1);
        reject(
          new CallerWaitTimeoutError(
            options.taskKey,
            `Caller aborted waiting for shared task '${options.taskKey}'`,
          ),
        );
      };

      if (options.callerTimeoutMs !== undefined && options.callerTimeoutMs >= 0) {
        callerTimer = setTimeout(() => {
          if (finished) return;
          finished = true;
          cleanupCaller();
          entry.waiterCount = Math.max(0, entry.waiterCount - 1);
          reject(
            new CallerWaitTimeoutError(
              options.taskKey,
              `Caller timed out after ${options.callerTimeoutMs}ms waiting for '${options.taskKey}'`,
            ),
          );
        }, options.callerTimeoutMs);
      }

      options.callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

      entry.promise.then(
        (val) => {
          if (finished) return;
          finished = true;
          cleanupCaller();
          entry.waiterCount = Math.max(0, entry.waiterCount - 1);
          resolve({ value: val, shared: isSharedJoin });
        },
        (err) => {
          if (finished) return;
          finished = true;
          cleanupCaller();
          entry.waiterCount = Math.max(0, entry.waiterCount - 1);
          reject(err);
        },
      );
    });
  }
}
