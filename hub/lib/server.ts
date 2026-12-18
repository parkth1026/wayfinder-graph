// hub HTTP 服务：Host/Origin 来源校验覆盖全部入口（H1）——/api/hub/*、/ 静态首屏、
// /c/{id}/* 反代路由、hub health、SSE 透传，无任何端点绕过。
// 反代（api-mock §5/§9）：剥离浏览器侧 X-Wayfinder-Proxy、注入本连接 token、Host 重写为后端端口；
// SSE 无缓冲直通；浏览器断开时立即中止上游连接（后端 consumer 归零语义不被中继架空）。
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { readRuntime } from "../../server/lib/runtime.ts";
import { readHubRuntime } from "../../server/lib/registry.ts";
import { hubError, HUB_BASE_PORT, HUB_PORT_SPAN, isHubError, type HubError } from "./errors.ts";
import { errorStack, isPlainObject, parseJsonUnknown } from "../../server/lib/parse.ts";
import type { ConnectionManager } from "./manager.ts";
import { isControlRequest } from "../../server/lib/hub-admission.ts";
import type {
  HubHealthResponse,
  HubShutdownResponse,
  HubStartResponse,
} from "../../shared/types.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

/** 请求体上限（readBody 与 proxy 反代共用；本产品只读，写体只有小 JSON）。 */
const MAX_BODY_BYTES = 1024 * 1024;

function sendBackendUnreachable(
  response: ServerResponse,
  cause: { exitReason: string | null; logFile: string | null },
): void {
  const err = hubError(502, "BACKEND_UNREACHABLE", "连接的后端已停止", {
    retryable: true,
    action: { kind: "restart", label: "重启此连接" },
  });
  sendJson(response, 502, {
    error: {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      action: err.action,
    },
    cause,
  });
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

function sendHubError(response: ServerResponse, error: HubError): void {
  sendJson(response, error.status, {
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      action: error.action,
    },
  });
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(hubError(400, "BAD_REQUEST", "请求体过大"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) return;
      if (!chunks.length) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(parseJsonUnknown(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(hubError(400, "BAD_REQUEST", "请求体不是合法 JSON"));
      }
    });
    request.on("error", reject);
  });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const parsed = await readJsonBody(request);
  if (!isPlainObject(parsed)) {
    throw hubError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
  }
  return parsed;
}

export interface HubServerOptions {
  fixedConnections?: boolean;
  /** 只认领本数据根 hub.json 记录的实例：占用者 pid 与记录不符即顺延，不复用、不请求让位。 */
  ownedOnly?: boolean;
  dataRoot: string;
  packageRoot: string;
  serverEntry: string;
  webRoot: string;
  productVersion: string;
  log: (level: "info" | "warn" | "error", message: string, extra?: unknown) => void;
}

export class HubServer {
  port: number | null = null;
  private opts: HubServerOptions;
  private server: ReturnType<typeof createServer> | null = null;
  private shuttingDown = false;
  // ConnectionManager 图谱（凭据/registry/后端编排）不进启动关键路径：首个 hub API 请求时才加载。
  private managerPromise: Promise<ConnectionManager> | null = null;

  constructor(opts: HubServerOptions) {
    this.opts = opts;
  }

  /** 首次调用时动态加载并构造 ConnectionManager；之后复用同一实例。 */
  private manager(): Promise<ConnectionManager> {
    this.managerPromise ??= import("./manager.ts").then(
      ({ ConnectionManager }) =>
        new ConnectionManager({
          dataRoot: this.opts.dataRoot,
          packageRoot: this.opts.packageRoot,
          serverEntry: this.opts.serverEntry,
          log: this.opts.log,
        }),
    );
    return this.managerPromise;
  }

  /** 绑定端口（A9/A10 定序）：优先回收 17600；被旧版本 hub 占用则请求让位；
   * 被外部进程占用才顺延（默认 17601–17609，env GRAPH_HUB_PORT 可钉死单端口）；
   * 同版本 hub 在跑 → 返回 reused（不二启，调用方开浏览器退出）。
   * report 把相位消息回传（写入 hub.json.phase/message，launcher 据此转述控制台话术）。 */
  async bind(
    report: (
      phase: "starting" | "yielding" | "ready" | "reused" | "failed",
      message: string,
    ) => void = () => {},
  ): Promise<{ port: number; reused: boolean }> {
    if (this.opts.fixedConnections) {
      await this.listen(0);
      return { port: this.port!, reused: false };
    }
    const pinned = process.env.GRAPH_HUB_PORT ? Number(process.env.GRAPH_HUB_PORT) : null;
    const candidates: number[] =
      pinned != null && Number.isFinite(pinned)
        ? [pinned]
        : Array.from({ length: HUB_PORT_SPAN }, (_, i) => HUB_BASE_PORT + i);
    for (const port of candidates) {
      const occupied = await new Promise<boolean>((resolveOccupied) => {
        const probe = createServer();
        probe.once("error", () => resolveOccupied(true));
        probe.listen(port, "127.0.0.1", () => {
          probe.close(() => resolveOccupied(false));
        });
      });
      if (!occupied) {
        try {
          await this.listen(port);
          return { port: this.port!, reused: false };
        } catch (error) {
          // 并发冷启：探测与监听之间被另一实例抢先绑定 → 按占用处理（owned-only 据此复用对方）。
          if (!this.opts.ownedOnly || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
        }
      }
      // 接管/顺延只发生在端口被占时；ConnectionManager 同样按需加载。
      const { ConnectionManager } = await import("./manager.ts");
      const probed = await ConnectionManager.probeHub(port);
      if (this.opts.ownedOnly) {
        const owned = probed.healthy && await this.ownedBy(probed.pid, port);
        if (owned && probed.sameVersion) {
          report("reused", `hub 已在运行 http://127.0.0.1:${port}/（复用，不二启）`);
          return { port, reused: true };
        }
        if (owned && await ConnectionManager.requestHubYield(port)) {
          this.opts.log("info", `本数据根旧版 hub 已让位，回收 ${port}`);
          await this.listen(port);
          return { port: this.port!, reused: false };
        }
        if (port === candidates[candidates.length - 1])
          throw Object.assign(
            new Error(`hub 端口 ${candidates[0]}–${candidates[candidates.length - 1]} 全部被占用；无可监听端口`),
            { code: "PORTS_EXHAUSTED" },
          );
        this.opts.log("info", `端口 ${port} 被其他实例占用，顺延…`);
        continue;
      }
      if (probed.healthy && probed.sameVersion) {
        report("reused", `hub 已在运行 http://127.0.0.1:${port}/（复用，不二启）`);
        return { port, reused: true };
      }
      if (probed.healthy && !probed.sameVersion) {
        report(
          "yielding",
          `检测到 ${probed.productVersion} 的 hub（pid ${probed.pid}）占用 ${port}，正在请求让位…`,
        );
        this.opts.log(
          "info",
          `检测到 ${probed.productVersion} 的 hub（pid ${probed.pid}）占用 ${port}，正在请求让位…`,
        );
        const yielded = await ConnectionManager.requestHubYield(port);
        if (yielded) {
          report("yielding", `已让位，回收 ${port}。数据根沿用，全部连接直接可见。`);
          this.opts.log("info", `已让位，回收 ${port}`);
          await this.listen(port);
          return { port: this.port!, reused: false };
        }
        report(
          "failed",
          `端口 ${port} 上的旧 hub（pid ${probed.pid}）未让位；请手动结束该进程后重试（taskkill /PID ${probed.pid}）`,
        );
        throw new Error(
          `端口 ${port} 上的旧 hub（pid ${probed.pid}）未让位；请手动结束该进程后重试（taskkill /PID ${probed.pid}）`,
        );
      }
      // 外部进程占用 → 顺延（最后一个候选仍占用时报错退出）。
      if (port === candidates[candidates.length - 1]) {
        report(
          "failed",
          `hub 端口 ${candidates[0]}–${candidates[candidates.length - 1]} 全部被占用；无可监听端口`,
        );
        throw new Error(
          `hub 端口 ${candidates[0]}–${candidates[candidates.length - 1]} 全部被占用；无可监听端口`,
        );
      }
      report("starting", `端口 ${port} 被外部进程占用，顺延…`);
      this.opts.log("info", `端口 ${port} 被外部进程占用，顺延…`);
    }
    throw new Error("no hub port available");
  }

  /** 归属证明：本数据根 hub.json 记录的 pid 与端口和占用者健康回执一致。并发冷启时记录可能稍晚落盘，有界重读。 */
  private async ownedBy(pid: number | null, port: number): Promise<boolean> {
    if (pid == null) return false;
    const deadline = Date.now() + 300;
    for (;;) {
      const recorded = readHubRuntime(this.opts.dataRoot);
      if (recorded?.pid === pid && recorded.port === port) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolveListen, rejectListen) => {
      this.server = createServer((request, response) => {
        void this.handle(request, response).catch((error: unknown) => {
          if (isHubError(error)) {
            if (!response.headersSent) sendHubError(response, error);
            else response.end();
            return;
          }
          this.opts.log("error", `handler: ${errorStack(error)}`);
          if (!response.headersSent)
            sendJson(response, 500, {
              error: { code: "INTERNAL", message: "hub 内部错误", retryable: true, action: null },
            });
          else response.end();
        });
      });
      this.server.once("error", rejectListen);
      this.server.listen(port, "127.0.0.1", () => {
        this.server!.off("error", rejectListen);
        // 长连 SSE 不设小于后端 15s 心跳的空闲超时（H9）；默认超时已禁用，这里显式保持。
        this.server!.timeout = 0;
        this.port = (this.server!.address() as { port: number }).port;
        resolveListen();
      });
    });
  }

  private originOk(request: IncomingMessage): boolean {
    // H1：与后端既有基线同款——Host 精确匹配防 DNS rebinding；Origin 只要出现（含空串）就必须同源。
    const expected = `http://127.0.0.1:${this.port}`;
    if (request.headers.host !== `127.0.0.1:${this.port}`) return false;
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== expected) return false;
    return true;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${this.port}`);
    const path = url.pathname;
    const method = request.method ?? "GET";

    if (!this.originOk(request)) {
      sendHubError(response, hubError(403, "PERMISSION_DENIED", "只允许本机同源请求"));
      return;
    }

    // hub 自身端点
    if (path === "/api/hub/health" && method === "GET") {
      sendJson(response, 200, {
        ok: true,
        pid: process.pid,
        port: this.port,
        productVersion: this.opts.productVersion,
      } satisfies HubHealthResponse);
      return;
    }
    if (path === "/api/hub/admission" && method === "POST") {
      const signature = request.headers["x-wayfinder-control"];
      if (typeof signature !== "string") {
        return sendHubError(response, hubError(403, "PERMISSION_DENIED", "准入请求校验失败"));
      }
      const body = await readJsonBody(request);
      const result = isControlRequest(body)
        ? (await this.manager()).admission(body, signature)
        : null;
      if (!result) return sendHubError(response, hubError(403, "PERMISSION_DENIED", "准入请求校验失败"));
      response.setHeader("x-wayfinder-control", result.signature);
      return sendJson(response, 200, result.result);
    }
    if (path === "/api/hub/connections" && method === "GET") {
      sendJson(response, 200, await (await this.manager()).connections());
      return;
    }
    if (this.opts.fixedConnections && method === "POST" &&
        (path === "/api/hub/connections" || path === "/api/hub/connections/detect")) {
      sendHubError(response, hubError(403, "PERMISSION_DENIED", "此工作区仅允许已登记的连接"));
      return;
    }
    if (path === "/api/hub/connections/start" && method === "POST") {
      const body = await readBody(request);
      const result = await (await this.manager()).start(String(body.connectionId ?? ""));
      if (!result.ok) {
        sendHubError(response, result.error);
        return;
      }
      sendJson(response, 200, {
        connectionId: result.connectionId,
        status: result.status,
        spawned: result.spawned ?? false,
        entry: result.entry,
      } satisfies HubStartResponse);
      return;
    }
    const statusMatch = path.match(/^\/api\/hub\/connections\/([^/]+)\/status$/);
    if (statusMatch && method === "GET") {
      const manager = await this.manager();
      const id = decodeURIComponent(statusMatch[1]);
      const result = await manager.statusOf(id);
      if (!result.ok) {
        sendHubError(response, result.error);
        return;
      }
      const payload: Record<string, unknown> = {
        connectionId: result.connectionId,
        status: result.status,
        supervision: manager.supervision(id),
      };
      if (result.identityVerified !== undefined) payload.identityVerified = result.identityVerified;
      if (result.error) payload.error = result.error;
      sendJson(response, 200, payload);
      return;
    }
    if (path === "/api/hub/connections/detect" && method === "POST") {
      const body = await readBody(request);
      const result = await (await this.manager()).detect(String(body.origin ?? ""));
      if (!result.ok) {
        sendHubError(response, result.error);
        return;
      }
      sendJson(response, 200, result.payload);
      return;
    }
    if (path === "/api/hub/connections" && method === "POST") {
      const body = await readBody(request);
      const result = await (
        await this.manager()
      ).register(String(body.origin ?? ""), String(body.slotTarget ?? ""));
      if (!result.ok) {
        sendHubError(response, result.error);
        return;
      }
      sendJson(response, 200, {
        connectionId: result.connectionId,
        status: result.start.ok ? result.start.status : "error",
        entry: result.start.ok ? result.start.entry : null,
      });
      return;
    }
    if (path === "/api/hub/shutdown" && method === "POST") {
      if (this.shuttingDown) {
        sendJson(response, 200, { ok: true, stopping: [], refused: [] } satisfies HubShutdownResponse);
        return;
      }
      this.shuttingDown = true;
      const { stopping, refused } = await (await this.manager()).shutdownAll();
      sendJson(response, 200, {
        ok: refused.length === 0,
        stopping,
        refused,
        graceMs: 3000,
      } satisfies HubShutdownResponse);
      this.opts.log(
        "info",
        `hub shutdown requested：让位 ${stopping.length}，拒绝 ${refused.length}`,
      );
      setTimeout(() => process.exit(0), 250).unref?.();
      return;
    }

    // 反代路由 /c/{connectionId}/*（含去尾斜杠重定向，保证前端相对基址稳定）。
    const proxyMatch = path.match(/^\/c\/([^/]+)(\/.*)?$/);
    if (proxyMatch) {
      const connectionId = decodeURIComponent(proxyMatch[1]);
      if (!proxyMatch[2]) {
        response.writeHead(301, { location: `/c/${encodeURIComponent(connectionId)}/${url.search}` });
        response.end();
        return;
      }
      await this.proxy(request, response, connectionId, proxyMatch[2] + (url.search || ""));
      return;
    }

    // hub 静态首屏（/ 与静态资源）
    await this.serveStatic(response, path);
  }

  /** 反代：只代理 backend.json 带 trustProxy 的后端（K13）；token 每连接一份、hub 剥离浏览器侧同名头。 */
  private async proxy(
    request: IncomingMessage,
    response: ServerResponse,
    connectionId: string,
    suffix: string,
  ): Promise<void> {
    const manager = await this.manager();
    if (!manager.isProxiable(connectionId)) {
      sendHubError(
        response,
        hubError(409, "DIRECT_ONLY", "该连接非 hub 启动，请从连接卡片直连打开"),
      );
      return;
    }
    const state = manager.spawnStateOf(connectionId);
    if (state?.status === "stopping" && state.error) {
      if (suffix.startsWith("/api/")) sendHubError(response, state.error);
      else await this.serveTransition(response, connectionId, state.status);
      return;
    }
    const target = manager.proxyTargetOf(connectionId);
    if (!target) {
      await this.serveTransition(response, connectionId, "stopped");
      return;
    }
    // 健康探测只打本机 health（零上游）。不通则交转场壳（API 请求除外 → 502）。
    let healthy = false;
    try {
      const health = await fetch(`http://127.0.0.1:${target.port}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      const body = (await health.json()) as { ok?: boolean; pid?: number };
      healthy = Boolean(body.ok && body.pid === target.pid);
    } catch {
      healthy = false;
    }
    const isApi = suffix.startsWith("/api/");
    if (!healthy) {
      if (isApi) {
        sendBackendUnreachable(response, this.backendExitCause(target.dataDir));
      } else {
        await this.serveTransition(response, connectionId, "stopped");
      }
      return;
    }
    const token = manager.proxyTokenOf(connectionId);
    if (!token) {
      sendHubError(
        response,
        hubError(409, "DIRECT_ONLY", "该连接非 hub 启动，请从连接卡片直连打开"),
      );
      return;
    }

    // 头处理：剥离浏览器侧 X-Wayfinder-Proxy（H9），剥 hop-by-hop，Host 重写为后端端口。
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP.has(key.toLowerCase())) continue;
      if (key.toLowerCase() === "x-wayfinder-proxy") continue;
      headers[key] = Array.isArray(value) ? value.join(", ") : String(value);
    }
    headers["host"] = `127.0.0.1:${target.port}`;
    headers["x-wayfinder-proxy"] = token;

    const controller = new AbortController();
    // 生命周期镜像（A11/§9）：只在「响应未写完连接就关闭」（浏览器真断开）时中止上游；
    // 不能挂 request 的 close——keep-alive 请求流正常结束也会触发，会把正常代理误杀。
    response.on("close", () => {
      if (!response.writableEnded) controller.abort();
    });

    const upstreamMethod = request.method ?? "GET";
    const bodyChunks: Buffer[] = [];
    let bodySize = 0;
    let bodyTooLarge = false;
    if (upstreamMethod !== "GET" && upstreamMethod !== "HEAD") {
      await new Promise<void>((resolveBody) => {
        request.on("data", (chunk: Buffer) => {
          bodySize += chunk.length;
          if (bodySize > MAX_BODY_BYTES) {
            bodyTooLarge = true;
            request.destroy();
            resolveBody();
            return;
          }
          bodyChunks.push(chunk);
        });
        request.on("end", () => resolveBody());
        request.on("error", () => resolveBody());
      });
    }
    if (bodyTooLarge) {
      sendJson(response, 413, {
        error: {
          code: "BODY_TOO_LARGE",
          message: "请求体超过 1MB 上限",
          retryable: false,
          action: null,
        },
      });
      return;
    }
    let upstream: Response;
    try {
      upstream = await fetch(`http://127.0.0.1:${target.port}${suffix}`, {
        method: upstreamMethod,
        headers,
        body: bodyChunks.length ? Buffer.concat(bodyChunks) : undefined,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch {
      if (isApi) {
        sendBackendUnreachable(response, this.backendExitCause(target.dataDir));
      } else {
        await this.serveTransition(response, connectionId, "stopped");
      }
      return;
    }

    if (upstreamMethod === "POST" && suffix.split("?")[0] === "/api/backend/shutdown" && upstream.ok && target.pid)
      manager.shutdownAccepted({ id: connectionId, pid: target.pid, port: target.port });

    const responseHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      if (HOP_BY_HOP.has(key.toLowerCase())) return;
      responseHeaders[key] = value;
    });
    responseHeaders["cache-control"] = responseHeaders["cache-control"] ?? "no-cache";
    response.writeHead(upstream.status, responseHeaders);
    if (!upstream.body) {
      response.end();
      return;
    }
    const reader = upstream.body.getReader();
    const pump = async (): Promise<void> => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!response.write(Buffer.from(value))) {
          await new Promise<void>((resolveDrain) => response.once("drain", resolveDrain));
        }
      }
      response.end();
    };
    void pump().catch(() => {
      try {
        response.end();
      } catch {}
    });
    response.on("close", () => {
      void reader.cancel().catch(() => {});
    });
  }

  /** 后端死因摘要（api-mock §5a）：来源=后端数据目录 runtime.json 的退出记录与日志文件名；hub 不解析日志内容。 */
  private backendExitCause(dataDir: string | null): {
    exitReason: string | null;
    logFile: string | null;
  } {
    if (!dataDir) return { exitReason: null, logFile: null };
    const runtime = readRuntime(dataDir);
    return {
      exitReason: runtime?.exitReason ?? null,
      logFile: runtime
        ? `logs\\backend-${(runtime.exitedAt ?? runtime.startedAt ?? "").slice(0, 10)}.log`
        : null,
    };
  }

  private async serveStatic(response: ServerResponse, path: string): Promise<void> {
    const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
    const file = normalize(join(this.opts.webRoot, rel));
    if (!file.startsWith(normalize(this.opts.webRoot))) {
      response.writeHead(403);
      response.end();
      return;
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      // 首屏 SPA 回落（仅 / 下的未知路径）
      const index = join(this.opts.webRoot, "index.html");
      if (existsSync(index)) {
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        });
        createReadStream(index).pipe(response);
        return;
      }
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    createReadStream(file).pipe(response);
  }

  /** 转场壳（A-3 异步先进入 / A12 死亡横幅）：后端未就绪时由 hub 伺服，页面内轮询 status 回填。 */
  private async serveTransition(
    response: ServerResponse,
    connectionId: string,
    initial: string,
  ): Promise<void> {
    const file = join(this.opts.webRoot, "starting.html");
    if (!existsSync(file)) {
      response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      response.end("backend not ready");
      return;
    }
    let html = readFileSync(file, "utf8");
    html = html.replace(/__CONNECTION_ID__/g, connectionId).replace(/__INITIAL_STATUS__/g, initial);
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
    });
    response.end(html);
  }

  stop(): void {
    this.server?.close();
  }
}
