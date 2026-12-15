// Backend：一后端 = 一个平台实例（GitLab / GitHub）+ 一套本机认证 + 一个数据目录。
// 只监听 127.0.0.1；业务响应携带 backendId/projectId/identityId/platform；错误走闭集 envelope。
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SyncRoundResult } from "./sync.ts";
import { pidAlive } from "./runtime.ts";
import { STEADY_BUDGET_PER_HOUR } from "./scheduler.ts";
import { ApiError, errors } from "./errors.ts";
import { resolveCredential, verifyIdentity } from "./adapters.ts";
import { resolveWindowsCredential } from "./credentials.ts";
import type { AuthConfig } from "./credentials.ts";
import { createPlatformClient, normalizeNotes } from "./client.ts";
import type { GitLabProject, GitHubRepo } from "./client.ts";
import type { PlatformClient } from "./client.ts";
import { ProjectStore } from "./store.ts";
import { SyncEngine, SyncLog } from "./sync.ts";
import { searchResponse, toRow, filterIssues } from "./search.ts";
import type { SearchParams } from "./search.ts";
import { deriveIssue } from "./model.ts";
import { serveStatic } from "./static.ts";
import { blockingEdges } from "./relations.ts";
import { PRODUCT_NAME, PRODUCT_VERSION } from "./product.ts";
import { UpstreamGateway } from "./gateway.ts";
import { hubAdmission } from "./hub-admission.ts";
import { CallerWaitTimeoutError, SharedTaskCoordinator } from "./cli-transport.ts";
import { NotificationCatchupDeduplicator } from "../../hub/lib/tray-supervisor.ts";
import { SyncScheduler } from "./scheduler.ts";
import { generateDiagnosticsPackage } from "./diagnose.ts";
import type { FileLogger } from "./logger.ts";
import { registerRuntimeRedaction } from "./logger.ts";
import { errorMessage, errorStack, isPlainObject, isPlatform, parseJsonObject } from "./parse.ts";
import { readRegistry } from "./registry.ts";
import { EtagStore, withUpstreamContext, currentUpstreamContext, upstreamStats, withUpstreamScope } from "./outlet.ts";
import { LinksReconciler, staleIidsOf } from "./reconcile.ts";
import { statSync } from "node:fs";
import type {
  ApiErrorPayload,
  ConnectionEntry,
  Identity,
  Platform,
  ProjectRecord,
  SyncChanges,
} from "../../shared/types.ts";
import {
  buildAccessContextRef,
  executeBillboardQuery,
  portfolioResourceState,
  portfolioSnapshot,
  projectIssueUrl,
  projectQueries,
  executeIssueReaderQuery,
  executeProjectStarMapQuery,
  IssueSubresourceRefresher,
  toBoundaryApiError,
} from "./query-service.ts";
import { parseBodyBlockedBy, parseBodyPartOf, parseSharedFilterInput } from "../domain/kernel.ts";
import { CommandService } from "./command-service.ts";
import { createRemoteWriter, restrictedWriteCapabilities } from "./remote-write.ts";
import { normalizeLegacyNotes, sanitizeProjectDirName } from "./partition-store.ts";
import { accessContextDirName } from "./registry.ts";
import type {
  CommandPayloadMap,
  CommandSubmissionInput,
  OperationActionKind,
} from "../../shared/types.ts";

/** backend.json 落盘形状。trustProxy 段仅 hub spawn 时写入（K14：后端任何回写路径不得触碰它）。 */
export interface BackendConfig {
  backendId: string;
  schemaVersion?: number;
  source: { platform: Platform; baseUrl: string; apiBase?: string };
  auth: AuthConfig;
  listen?: { host: string; port: number };
  sync?: { auditBatchSize?: number; fullEvery?: number; intervalScale?: number };
  trustProxy?: { proxyToken: string };
}

function readJsonSafe<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, value: unknown, tmp = `${file}.tmp`): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new ApiError(400, "BAD_REQUEST", "请求体过大"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!chunks.length) return resolveBody({});
      try {
        const parsed = parseJsonObject(Buffer.concat(chunks).toString("utf8"));
        if (!parsed) {
          reject(new ApiError(400, "BAD_REQUEST", "请求体必须是 JSON 对象"));
          return;
        }
        resolveBody(parsed);
      } catch {
        reject(new ApiError(400, "BAD_REQUEST", "请求体不是合法 JSON"));
      }
    });
    request.on("error", reject);
  });
}

/** 回写 backend.json（K14）：后端任何回写路径不触碰 trustProxy 段——盘上已有的
 * trustProxy 一律原样保留（只有 hub spawn 时写入/轮换），内存配置缺段时不得抹掉它。 */
function writeBackendConfigPreservingTrustProxy(dataDir: string, config: BackendConfig): void {
  const file = join(dataDir, "backend.json");
  let onDiskTrustProxy: BackendConfig["trustProxy"];
  try {
    onDiskTrustProxy = (JSON.parse(readFileSync(file, "utf8")) as BackendConfig).trustProxy;
  } catch {
    onDiskTrustProxy = undefined;
  }
  const merged: BackendConfig = onDiskTrustProxy
    ? { ...config, trustProxy: onDiskTrustProxy }
    : { ...config };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeJsonAtomic(file, merged, tmp);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

async function retryWindowsRename(write: () => void): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      write();
      return;
    } catch (error) {
      const { code, syscall } = error as NodeJS.ErrnoException;
      if (process.platform !== "win32" || syscall !== "rename" ||
          (code !== "EPERM" && code !== "EBUSY") || attempt >= 4) throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}

export class Backend {
  config: BackendConfig;
  dataDir: string;
  webRoot: string;
  startedAt: number;
  stores: Map<string, ProjectStore>;
  projectsFile: string;
  projects: ProjectRecord[];
  syncLog: SyncLog;
  syncEngine: SyncEngine;
  port: number;
  credential: { token: string; provider: string } | null;
  authError: ApiError | null;
  identity: Identity | null;
  shuttingDown: boolean;
  client!: PlatformClient;
  gateway!: UpstreamGateway;
  scheduler!: SyncScheduler;
  linksReconciler!: LinksReconciler;
  authReady: Promise<unknown> | null = null;
  authSettled = false;
  server?: ReturnType<typeof createServer>;
  /** hub spawn 时写入 backend.json 的 trustProxy 段（无该段 = 直连模式后端）。 */
  readonly trustProxyToken: string | null;
  private sseClients = new Map<
    number,
    {
      response: ServerResponse;
      projects: Map<string, number>;
      keepAlive: ReturnType<typeof setInterval>;
    }
  >();
  private nextSseClientId = 1;
  /** 每项目已广播到的 revision：手动轮与调度轮合并到同一轮时只广播一次。 */
  private lastBroadcastRevision = new Map<string, number>();
  private etags: EtagStore | null = null;
  private onShutdownRequested?: () => void;
  private shutdownRequest?: Promise<void>;
  private onShutdown: ((reason: string) => void) | null;
  private subresourceRefresher = new IssueSubresourceRefresher();
  private readonly isolatedWriteTest: boolean;
  private readonly writeEnabled: boolean;
  private commandServices = new Map<string, CommandService>();
  private generation = 1;
  private identityChecks = new SharedTaskCoordinator({ defaultTaskDeadlineMs: 20000 });
  private notifications = new NotificationCatchupDeduplicator();
  private partitionDir = "";

  get authGeneration(): number {
    return this.generation;
  }

  set authGeneration(value: number) {
    if (!Number.isSafeInteger(value) || value < 1) throw errors.badRequest("授权代次无效");
    this.generation = value;
    const dir = join(this.dataDir, "partitions", accessContextDirName(this.currentAccessContext()));
    if (this.partitionDir === dir) return;
    this.retireAccess();
    ProjectStore.prune(this.dataDir, this.currentAccessContext(), this.projects);
    this.partitionDir = dir;
    this.syncLog = new SyncLog(dir);
    this.syncEngine = new SyncEngine({
      client: null, syncLog: this.syncLog,
      auditBatchSize: this.config.sync?.auditBatchSize,
      fullEvery: this.config.sync?.fullEvery,
    });
    this.syncEngine.logger = this.logger;
    this.configureClient(dir);
    this.startBackground();
    if (this.trustProxyToken)
      withUpstreamContext(this.upstreamContext(), () => this.scheduler.watchJoinedProjects());
  }

  private retireAccess(): void {
    this.notifications = new NotificationCatchupDeduplicator();
    for (const store of this.stores.values()) store.retire();
    this.stores.clear();
    this.commandServices.clear();
    this.lastBroadcastRevision.clear();
    this.subresourceRefresher = new IssueSubresourceRefresher();
    this.scheduler?.stop();
    this.linksReconciler?.stop();
    for (const client of this.sseClients.values()) {
      clearInterval(client.keepAlive);
      client.response.end();
    }
    this.sseClients.clear();
  }

  private invalidateAccess(error: ApiError): void {
    if (error.code !== "AUTH_EXPIRED" && error.code !== "IDENTITY_CHANGED") return;
    this.credential = null;
    this.authError = error;
    this.retireAccess();
    this.partitionDir = "";
    this.configureClient(join(this.dataDir, "unverified"));
    const file = join(this.dataDir, "access-binding.json");
    if (existsSync(file)) {
      const binding = JSON.parse(readFileSync(file, "utf8"));
      if (!binding.revoked) writeJsonAtomic(file, { ...binding, revoked: true });
    }
  }

  private bindCredential(token: string): void {
    const file = join(this.dataDir, "access-binding.json");
    const { account, adapter, sourceKind, host } = this.config.auth;
    const fingerprint = createHash("sha256").update(JSON.stringify([
      this.backendId, this.platform, this.apiBase, this.identity?.id,
      adapter, sourceKind, host, account, token,
    ])).digest("hex");
    const previous = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8")) as { fingerprint: string; generation: number; revoked?: boolean }
      : null;
    let generation = previous?.generation ?? 0;
    if (!previous || previous.revoked || previous.fingerprint !== fingerprint) {
      const partitions = join(this.dataDir, "partitions");
      if (existsSync(partitions)) {
        for (const name of readdirSync(partitions)) {
          const prior = Number(/-g(\d+)$/.exec(name)?.[1] ?? 0);
          generation = Math.max(generation, prior);
        }
      }
      generation++;
    }
    if (!Number.isSafeInteger(generation) || generation < 1) throw errors.authRequired(this.platform);
    if (previous?.generation !== generation) writeJsonAtomic(file, { fingerprint, generation });
    const owner = createHash("sha256").update(JSON.stringify([
      this.backendId, this.platform, this.apiBase, String(this.identity?.id),
    ])).digest("hex");
    const ownerFile = join(this.dataDir, "project-owner.json");
    if (!existsSync(ownerFile)) writeJsonAtomic(ownerFile, { owner });
    const originalOwner = readJsonSafe<{ owner?: string }>(ownerFile, {}).owner;
    this.projectsFile = originalOwner === owner
      ? join(this.dataDir, "projects.json")
      : join(this.dataDir, "project-lists", owner + ".json");
    if (previous?.generation !== generation || !this.partitionDir)
      this.projects = readJsonSafe<ProjectRecord[]>(this.projectsFile, []);
    this.authGeneration = generation;
  }

  logger: FileLogger | null;

  constructor({
    config,
    dataDir,
    webRoot,
    portOverride,
    logger,
    onShutdownRequested,
    onShutdown,
    isolatedWriteTest,
  }: {
    isolatedWriteTest?: boolean;
    config: BackendConfig;
    dataDir: string;
    webRoot: string;
    portOverride?: number;
    logger?: FileLogger;
    onShutdownRequested?: () => void;
    onShutdown?: (reason: string) => void;
  }) {
    this.config = config;
    this.isolatedWriteTest = isolatedWriteTest === true;
    if (isolatedWriteTest && (config.auth.adapter !== "static-token" ||
        new URL(config.source.baseUrl).hostname !== "127.0.0.1" ||
        new URL(config.source.baseUrl).origin !== new URL(this.apiBase).origin))
      throw new Error("隔离写回测试只允许同源 loopback 模拟平台");
    this.writeEnabled = isolatedWriteTest ?? (process.env.WAYFINDER_REMOTE_WRITES === "1");
    this.dataDir = dataDir;
    this.webRoot = webRoot;
    this.logger = logger ?? null;
    this.onShutdownRequested = onShutdownRequested;
    this.onShutdown = onShutdown ?? null;
    this.startedAt = Date.now();
    this.stores = new Map();
    this.projectsFile = join(dataDir, "projects.json");
    this.projects = [];
    this.syncLog = new SyncLog(join(dataDir, "unverified"));
    this.syncEngine = new SyncEngine({
      client: null,
      syncLog: this.syncLog,
      auditBatchSize: config.sync?.auditBatchSize ?? 25,
      fullEvery: config.sync?.fullEvery ?? 10,
    });
    this.syncEngine.logger = this.logger;
    this.port = portOverride ?? config.listen?.port ?? 8176;
    this.credential = null;
    this.authError = null;
    this.identity = null;
    this.shuttingDown = false;
    this.trustProxyToken = config.trustProxy?.proxyToken ?? null;
    if (this.trustProxyToken) registerRuntimeRedaction(this.trustProxyToken);
  }

  get backendId(): string {
    return this.config.backendId;
  }

  get platform(): Platform {
    return this.config.source.platform ?? "gitlab";
  }

  set platform(value: Platform) {
    throw new Error("platform is read-only; it is fixed by backend.json at creation");
  }

  get apiBase(): string {
    if (this.platform === "github") {
      const base = this.config.source.apiBase ?? "https://api.github.com/";
      return base.endsWith("/") ? base : `${base}/`;
    }
    const base =
      this.config.source.apiBase ?? `${this.config.source.baseUrl.replace(/\/$/, "")}/api/v4/`;
    return base.endsWith("/") ? base : `${base}/`;
  }

  store(projectId: string): ProjectStore {
    const key = String(projectId);
    if (!this.stores.has(key)) {
      this.stores.set(key, new ProjectStore(this.dataDir, key, this.currentAccessContext()));
    }
    return this.stores.get(key)!;
  }
  currentAccessContext() {
    return buildAccessContextRef({
      backendId: this.backendId,
      platform: this.platform,
      baseUrl: this.config.source.baseUrl,
      principalId: this.identity?.id ?? null,
      authGeneration: this.authGeneration,
    });
  }

  private remoteWriter(projectId: string) {
    return createRemoteWriter({ projectId, apiBase: this.apiBase, isolatedWriteTest: this.isolatedWriteTest, enabled: this.writeEnabled,
      getToken: () => this.requireToken(), current: () => this.currentAccessContext() });
  }

  commandService(projectId: string): CommandService {
    const key = String(projectId);
    const ctx = this.currentAccessContext();
    const partitionKey = `${accessContextDirName(ctx)}::${key}`;
    if (!this.commandServices.has(partitionKey)) {
      const store = this.store(key);
      const project = this.findProject(key);
      const partitionDir = join(
        this.dataDir,
        "partitions",
        accessContextDirName(ctx),
        "projects",
        sanitizeProjectDirName(key),
      );
      const svc = new CommandService({
        partitionDir,
        projectKey: project?.path ?? key,
        targetProjectId: project?.id ?? key,
        getAccessContext: () => this.currentAccessContext(),
        getCapabilityContext: () => ({
          platform: this.platform,
          gitlabFreeTier: this.platform === "gitlab",
          hasWritePermission: Boolean(this.findProject(key)?.membership) && store.data.syncState !== "forbidden",
          hasDeletePermission: "unknown",
        }),
        isOffline: () => store.data.syncState === "offline",
        isAuthAvailable: (opCtx) =>
          !this.authError &&
          opCtx.bindingId === this.backendId &&
          opCtx.authGeneration === this.authGeneration &&
          opCtx.principalId === (this.identity?.id != null ? String(this.identity.id) : null),
        targetStateReader: {
          getIssue: (_pk, iid) => {
            const e = store.issue(iid);
            if (!e) return null;
            return {
              iid: e.iid,
              title: e.title,
              body: e.description ?? "",
              version: e.updatedAt ?? null,
            };
          },
          getComment: (_pk, iid, commentId) => {
            const e = store.issue(iid);
            if (!e || !e.notes) return null;
            const normalized = normalizeLegacyNotes(iid, e.notes);
            const found = normalized.find((c) => c.id === commentId);
            if (!found) return null;
            return {
              id: found.id,
              iid,
              body: found.body,
              legacyUnmapped: found.legacyUnmapped,
              version: found.updatedAt ?? found.createdAt,
            };
          },
        },
        executor: this.remoteWriter(key).execute,
        restrictCapabilities: (matrix, draft) => restrictedWriteCapabilities(matrix, draft || this.writeEnabled),
        onProject: (op, cmd, result) => {
          if (this.stores.get(key) !== store || this.authError) throw errors.authExpired(ctx.host);
          const item = result?.item;
          const nowIso = item?.updatedAt ?? item?.createdAt ?? new Date().toISOString();
          const author = item?.author ?? this.identity?.username ?? "local-user";
          switch (cmd.kind) {
            case "create-issue": {
              const newIid = result?.target?.displayNumber;
              if (!newIid) throw new Error("缺少远端单号");
              store.data.issues[newIid] = {
                iid: newIid,
                title: item?.title ?? cmd.title,
                state: item?.state ?? "opened",
                labels: [...cmd.labels],
                assignee: cmd.assignees[0] ?? "",
                updatedAt: nowIso,
                createdAt: item?.createdAt ?? nowIso,
                description: item?.body ?? cmd.body,
                webUrl: result?.target?.webUrl ?? "",
                mapIid: cmd.nativeParentIid ?? parseBodyPartOf(item?.body ?? cmd.body),
                blockers:
                  cmd.nativeBlockedByIids.length > 0
                    ? [...cmd.nativeBlockedByIids]
                    : parseBodyBlockedBy(item?.body ?? cmd.body),
                nativeParent: cmd.nativeParentIid,
                nativeChildren: [],
                nativeLinks: cmd.nativeBlockedByIids.map((b) => ({
                  iid: b,
                  linkType: "is_blocked_by",
                })),
                externalLinks: [],
                linksFetchedAtKey: nowIso,
                notesCount: 0,
                notes: [],
                notesFetchedAtKey: nowIso,
              };
              for (const rel of cmd.gitlabRelatesToLinks) {
                store.addRelatesPair(newIid, rel.targetIssueIid);
              }
              break;
            }
            case "edit-issue": {
              const cur = store.issue(cmd.iid);
              if (cur) {
                if (cmd.title !== undefined) cur.title = cmd.title;
                if (cmd.body !== undefined) {
                  cur.description = cmd.body;
                  cur.mapIid = parseBodyPartOf(cmd.body);
                  cur.blockers = parseBodyBlockedBy(cmd.body);
                }
                cur.updatedAt = nowIso;
              }
              break;
            }
            case "close-issue": {
              const cur = store.issue(cmd.iid);
              if (cur) {
                cur.state = "closed";
                cur.updatedAt = nowIso;
              }
              break;
            }
            case "reopen-issue": {
              const cur = store.issue(cmd.iid);
              if (cur) {
                cur.state = "opened";
                cur.updatedAt = nowIso;
              }
              break;
            }
            case "delete-issue": {
              delete store.data.issues[cmd.iid];
              store.data.relates = store.data.relates.filter(([a, b]) => a !== cmd.iid && b !== cmd.iid);
              break;
            }
            case "create-comment": {
              const cur = store.issue(cmd.iid);
              if (!cur) throw errors.notFound("评论对应的事项不在当前快照");
              cur.notes ??= [];
              const rawStable = result?.target?.stableId ?? "";
              const commentId = rawStable.includes(":")
                ? rawStable.split(":").slice(1).join(":")
                : rawStable;
              if (!commentId) throw new Error("缺少远端评论编号");
              if (!cur.notes.some((note) => note.id === commentId))
                cur.notes.push({
                  id: commentId,
                  legacyUnmapped: false,
                  author,
                  createdAt: item?.createdAt ?? nowIso,
                  updatedAt: nowIso,
                  body: item?.body ?? cmd.body,
                });
              cur.notesCount = Math.max(cur.notesCount, cur.notes.length);
              break;
            }
            case "edit-comment": {
              const cur = store.issue(cmd.iid);
              if (cur?.notes) {
                const hit = cur.notes.find((n) => n.id === cmd.commentId);
                if (hit) {
                  hit.body = cmd.body;
                  hit.updatedAt = nowIso;
                  cur.updatedAt = nowIso;
                  cur.notesFetchedAtKey = nowIso;
                }
              }
              break;
            }
            case "delete-comment": {
              const cur = store.issue(cmd.iid);
              if (cur?.notes) {
                cur.notes = cur.notes.filter((n) => n.id !== cmd.commentId);
                cur.notesCount = cur.notes.length;
                cur.updatedAt = nowIso;
                cur.notesFetchedAtKey = nowIso;
              }
              break;
            }
            case "update-relations": {
              const cur = store.issue(cmd.iid);
              if (cur) {
                if (cmd.routingMode === "native") {
                  if (cmd.nativeParentIid !== undefined) cur.nativeParent = cmd.nativeParentIid;
                  if (cmd.nativeBlockedByIids !== undefined) {
                    cur.nativeLinks = [
                      ...(cur.nativeLinks ?? []).filter(
                        (l) => l.linkType !== "is_blocked_by" && l.linkType !== "blocked_by",
                      ),
                      ...cmd.nativeBlockedByIids.map((b) => ({
                        iid: b,
                        linkType: "is_blocked_by",
                      })),
                    ];
                  }
                  if (cmd.nativeRelatesToIids !== undefined) {
                    store.data.relates = store.data.relates.filter(
                      ([a, b]) => a !== cmd.iid && b !== cmd.iid,
                    );
                    for (const peer of cmd.nativeRelatesToIids) {
                      store.addRelatesPair(cmd.iid, peer);
                    }
                  }
                } else {
                  if (cmd.updatedBody !== undefined) {
                    cur.description = cmd.updatedBody;
                    cur.mapIid = parseBodyPartOf(cmd.updatedBody);
                    cur.blockers = parseBodyBlockedBy(cmd.updatedBody);
                  }
                  for (const rel of cmd.gitlabRelatesToLinks) {
                    store.addRelatesPair(cmd.iid, rel.targetIssueIid);
                  }
                }
                cur.updatedAt = nowIso;
                cur.linksFetchedAtKey = nowIso;
              }
              break;
            }
            default: {
              const _exhaustive: never = cmd;
              return _exhaustive;
            }
          }
          void op;
          store.data.revision += 1;
          store.persist();
          this.broadcastSse(
            "revision",
            {
              projectId: key,
              revision: store.data.revision,
              changed: { issues: 1, links: 0 },
              at: nowIso,
            },
            key,
          );
          return store.data.revision;
        },
        getRevision: () => store.revision,
      });
      this.commandServices.set(partitionKey, svc);
    }
    return this.commandServices.get(partitionKey)!;
  }

  findProjectByPath(projectPath: string): ProjectRecord | null {
    return this.projects.find((p) => p.path === projectPath) ?? null;
  }

  findProject(projectId: string): ProjectRecord | null {
    return this.projects.find((p) => String(p.id) === String(projectId)) ?? null;
  }

  private configureClient(dir: string): void {
    this.etags = new EtagStore(join(dir, "upstream-validators.json"));
    const validators = this.etags;
    this.client = createPlatformClient({
      platform: this.platform,
      apiBase: this.apiBase,
      getToken: async () => {
        if (validators !== this.etags) throw this.changedAccess();
        return this.requireToken();
      },
      cacheFile: join(dir, "discovery-cache.json"),
      // 身份闸门（D2）：发现缓存命中前提 = 当前已验证身份与缓存身份一致。
      getIdentity: () => this.identity,
    });
    this.syncEngine.client = this.client;
  }

  async start(): Promise<Backend> {
    mkdirSync(this.dataDir, { recursive: true });
    await retryWindowsRename(() => writeBackendConfigPreservingTrustProxy(this.dataDir, this.config));
    // 上游收口：令牌桶（状态落盘跨重启存活）+ 条件请求验证器（稳定键，排除每轮变动参数）。
    this.gateway = new UpstreamGateway(join(this.dataDir, "ratelimit.json"));
    if (this.gateway.wasLoadClamped)
      this.logger?.warn(
        "upstream",
        "令牌桶读回发生 sanity clamp（休眠、改系统时间或状态损坏），补给已封顶",
      );
    this.configureClient(join(this.dataDir, "unverified"));

    // G1：先绑定端口（health 与静态壳立刻可用，浏览器尽早拿到界面），
    // 认证与身份验证在后台进行；业务路由统一等 authReady，语义与先前一致。
    this.server = createServer((request, response) => {
      this.handle(request, response).catch((error) => {
        this.sendError(response, error);
      });
    });
    // 监听失败（端口被占等）作为启动失败抛出：死因以 startup failed 落盘，而不是变成无上下文的 uncaught exception。
    await new Promise<void>((resolveListen, rejectListen) => {
      const onError = (error: Error) => rejectListen(error);
      this.server!.once("error", onError);
      this.server!.listen(this.port, "127.0.0.1", () => {
        this.server!.off("error", onError);
        resolveListen();
      });
    });
    this.port = (this.server!.address() as { port: number }).port;

    this.startBackground();

    // 启动即做一次认证与身份验证（interactive 配额类：用户阻塞等待的读）；失败不致命——
    // 前端据此给外部处置说明。
    this.authReady = withUpstreamContext(this.upstreamContext(), () =>
      withUpstreamScope(null, () => this.checkAuth(), { quotaClass: "interactive" }),
    ).finally(() => {
      this.authSettled = true;
    });
    return this;
  }

  private startBackground(): void {
    this.scheduler = new SyncScheduler(
      this,
      {
        // heartbeat 只发给订阅了该项目的窗口：它的含义是「这个项目刚成功检查过」。
        heartbeat: (projectId, info) =>
          this.broadcastSse(
            "heartbeat",
            {
              at: info.at,
              lastRoundRequests: info.lastRoundRequests,
              conditionalHit: info.conditionalHit,
            },
            projectId,
          ),
        schedule: (projectId, phase) =>
          this.broadcastSse(
            "schedule",
            {
              projectId,
              phase: phase.phase,
              nextSyncInMs: phase.currentIntervalMs,
              backoffStep: phase.backoffStep,
            },
            projectId,
          ),
        error: (e) => {
          if (e.code === "AUTH_EXPIRED") this.invalidateAccess(errors.authExpired(this.apiBase));
          // P2：业务错误走 event: error，形状与普通接口逐字段一致；只发给订阅了该项目的窗口。
          this.broadcastSse(
            "error",
            {
              error: { code: e.code, message: e.message, retryable: true, action: null },
              backendId: this.backendId,
            },
            e.projectId,
          );
          // §1d：调度器自身异常 → 发完 error 后关闭流，前端按普通断线重连，不静默挂着。
          if (e.unexpected) this.closeSseFor(e.projectId);
        },
      },
      this.config.sync?.intervalScale ?? 1,
    );

    // 后台 links 补齐队列（B1–B7）：图端点即返快照，过期 links 在此补齐并推 SSE 事件。
    this.linksReconciler = new LinksReconciler({
      getStore: (projectId) => this.store(projectId),
      engine: () => this.syncEngine,
      onReconciled: (event) =>
        this.broadcastSse(
          "links-reconciled",
          {
            projectId: event.projectId,
            revision: event.revision,
            reconciledIids: event.reconciledIids,
            staleRemaining: event.staleRemaining,
          },
          event.projectId,
        ),
      onBlocked: (event) =>
        this.broadcastSse(
          "links-reconcile-blocked",
          { projectId: event.projectId, reason: event.reason, retryable: event.retryable },
          event.projectId,
        ),
    });
  }

  collectNotifications(projectId: string, result: SyncRoundResult): void {
    const username = this.identity?.username?.toLowerCase();
    if (!username || this.authError) return;
    const { host } = this.currentAccessContext();
    const store = this.store(projectId);
    for (const iid of new Set([...result.changes.added, ...result.changes.updated])) {
      const issue = store.issue(iid);
      if (!issue) continue;
      const mentions = issue.description.match(/(?<![\w.-])@[\w.-]+/g) ?? [];
      this.notifications.ingest([{
        platform: this.platform, host, projectKey: projectId, issueIid: iid,
        issueTitle: issue.title, observedAt: issue.updatedAt, changeKind: "updated",
        assignedToUser: issue.assignee.toLowerCase() === username,
        mentionedUser: mentions.some(name => name.toLowerCase() === "@" + username),
        watchedIssue: false,
      }]);
    }
  }

  /** revision 广播（P10：只在真有变化时发）。同一轮结果被手动刷新与调度轮同时拿到时只广播一次。 */
  broadcastRevision(projectId: string, result: SyncRoundResult): void {
    const issues =
      result.changes.added.length + result.changes.updated.length + result.changes.removed.length;
    const links = result.changes.linksAdded.length + result.changes.linksRemoved.length;
    if (issues + links === 0) return;
    if ((this.lastBroadcastRevision.get(projectId) ?? -1) >= result.revision) return;
    this.lastBroadcastRevision.set(projectId, result.revision);
    this.broadcastSse(
      "revision",
      {
        projectId,
        revision: result.revision,
        changed: { issues, links },
        at: new Date().toISOString(),
      },
      projectId,
    );
  }

  /** 关闭订阅了某项目的 SSE 流（EventSource 会按断线自动重连）。 */
  private closeSseFor(projectId: string): void {
    for (const [, client] of this.sseClients) {
      if (!client.projects.has(projectId)) continue;
      try {
        client.response.end();
      } catch {}
    }
  }

  /** 进程退出前落盘：令牌桶与条件请求验证器。 */
  flush(): void {
    this.gateway?.flush();
    this.etags?.flush();
  }

  /** SSE 广播：targetProjectId 为 null 时发给全部客户端，否则只发给订阅了该项目的。 */
  private broadcastSse(event: string, data: unknown, targetProjectId: string | null): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [, client] of this.sseClients) {
      if (targetProjectId != null && !client.projects.has(targetProjectId)) continue;
      try {
        client.response.write(payload);
      } catch {
        /* 断开的连接由 close 回调清理 */
      }
    }
  }

  async checkAuth(): Promise<
    { status: "ready"; identity: Identity } | { status: "error"; error: ApiError }
  > {
    try {
      const auth = this.config.auth;
      const resolved =
        auth.adapter === "windows-glab" || auth.adapter === "windows-gh"
          ? await resolveWindowsCredential(auth, this.apiBase)
          : await resolveCredential(auth, this.apiBase);
      if ("error" in resolved && resolved.error) {
        this.credential = null;
        this.authError = resolved.error;
        return { status: "error", error: resolved.error };
      }
      const credential = resolved as { token: string; provider: string };
      const verification = await verifyIdentity(
        { fetchUser: (cred) => this.client.getCurrentUser(cred.token) as Promise<Identity> },
        credential,
        auth.expectedIdentity ?? null,
      );
      if ("error" in verification && verification.error) {
        this.credential = null;
        this.authError = verification.error;
        this.invalidateAccess(verification.error);
        return { status: "error", error: verification.error };
      }
      this.credential = credential;
      this.authError = null;
      this.identity = (verification as { identity: Identity }).identity;
      this.bindCredential(credential.token);
      if (!this.config.auth.expectedIdentity) {
        this.config.auth.expectedIdentity = {
          id: this.identity.id,
          username: this.identity.username,
        };
        writeBackendConfigPreservingTrustProxy(this.dataDir, this.config);
      }
      return { status: "ready", identity: this.identity };
    } catch (error) {
      this.credential = null;
      this.authError = error instanceof ApiError ? error : errors.upstreamUnavailable("内部错误");
      this.invalidateAccess(this.authError);
      return { status: "error", error: this.authError };
    }
  }

  requireToken(): string {
    if (this.authError) throw this.authError;
    if (!this.credential) throw errors.authRequired(this.config.source.baseUrl);
    return this.credential.token;
  }

  private upstreamContext() {
    const admission = this.trustProxyToken
      ? hubAdmission(this.deriveDataRoot(), this.backendId, this.trustProxyToken, this.authGeneration) : undefined;
    const cliRead = process.env.WAYFINDER_CLI_READS === "1"
      ? { apiBase: this.apiBase, accessContext: this.currentAccessContext() } : undefined;
    return { gateway: this.gateway, etags: this.etags!, logger: this.logger, admission, cliRead };
  }

  private changedAccess() {
    return new ApiError(409, "AUTH_GENERATION_CHANGED", "连接授权已变化，请重新载入项目");
  }

  private checkExpectedAccess(expected?: unknown): void {
    const access = this.currentAccessContext();
    if (currentUpstreamContext()?.etags !== this.etags ||
        (expected !== undefined && (!expected || typeof expected !== "object" ||
          Object.entries(access).some(([key, value]) => (expected as Record<string, unknown>)[key] !== value))))
      throw this.changedAccess();
    if (this.authError) throw this.authError;
  }

  private requirePortfolioAccess(request: IncomingMessage) {
    this.requireToken();
    let expected: unknown;
    try {
      expected = JSON.parse(decodeURIComponent(String(request.headers["x-wayfinder-access"])));
    } catch {
      throw errors.badRequest("多仓查询需要当前授权上下文");
    }
    this.checkExpectedAccess(expected);
    const access = this.currentAccessContext();
    if (!access.principalId) throw errors.authRequired(this.config.source.baseUrl);
    return access;
  }

  sendJson(response: ServerResponse, status: number, payload: unknown): void {
    if (status < 400 && response.req?.url?.startsWith("/api/") &&
        !response.req.url.startsWith("/api/auth/check") && currentUpstreamContext()?.etags !== this.etags)
      throw this.changedAccess();
    const body = JSON.stringify(payload);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(body);
  }

  sendError(response: ServerResponse, error: unknown): void {
    if (error instanceof ApiError) {
      // 认证失效粘住后续请求，直到 /api/auth/check 重新检测；UI 据此给外部处置。
      if (!this.authError) this.invalidateAccess(error);
      this.sendJson(response, error.status, error.payload(this.backendId));
      return;
    }
    const wrapped = errors.upstreamUnavailable(errorMessage(error, "内部错误"));
    const status = isPlainObject(error) && typeof error.status === "number" ? error.status : 0;
    if (!status) {
      this.logger?.error("backend", "unhandled: " + errorStack(error));
    }
    this.sendJson(response, 502, wrapped.payload(this.backendId));
  }

  identityEcho(projectId?: string): Record<string, unknown> {
    return {
      backendId: this.backendId,
      platform: this.platform,
      identityId: this.identity ? String(this.identity.id) : null,
      identityUsername: this.identity?.username ?? null,
      ...(projectId !== undefined ? { projectId: String(projectId) } : {}),
    };
  }

  private queueReaderRefresh(store: ProjectStore, iid: number, refresh: string | null) {
    const { projectId } = store;
    const entry = store.issue(iid);
    if (!entry || this.shuttingDown || ["offline", "forbidden"].includes(store.data.syncState))
      return this.subresourceRefresher.isInflight(projectId, iid);
    const retryDue = (checkedAt?: string) => !checkedAt || Date.now() - Date.parse(checkedAt) >= 15_000;
    const needsNotes = refresh === "notes" || ((entry.notes === null || entry.notesFetchedAtKey !== entry.updatedAt) &&
      (!entry.notesError || retryDue(entry.notesCheckedAt)));
    const needsLinks = refresh === "relations" || (entry.linksError
      ? retryDue(entry.linksCheckedAt)
      : entry.linksFetchedAtKey !== entry.updatedAt);
    return this.subresourceRefresher.enqueueIfNeeded({
      projectId, iid, needsNotes, needsLinks,
      onError: (error) => {
        this.logger?.warn("refresh", "子资源刷新未提交", {
          projectId,
          iid,
          error: error instanceof Error ? error.name : "error",
        });
      },
      runRefresh: () => withUpstreamScope(projectId, async () => {
        const revision = store.revision;
        if (needsNotes) await this.refreshNotes(store, iid);
        if (this.stores.get(projectId) !== store || this.authError) return;
        if (needsLinks) await this.refreshLinks(store, iid);
        if (store.revision !== revision && this.stores.get(projectId) === store) {
          this.broadcastSse("revision", {
            projectId, revision: store.revision, issueIid: iid, at: new Date().toISOString(),
          }, projectId);
        }
      }, { quotaClass: "interactive" }),
    });
  }

  private async refreshLinks(store: ProjectStore, iid: number): Promise<void> {
    const { projectId } = store;
    const before = store.issue(iid);
    try {
      await this.syncEngine.ensureLinksForScope(projectId, store, [iid]);
    } catch (err) {
      if (this.stores.get(projectId) !== store || this.authError || this.shuttingDown) return;
      if (err instanceof ApiError) this.invalidateAccess(err);
      if (this.authError) return;
      const draft = store.fork();
      const current = draft.issue(iid);
      if (!current || current.updatedAt !== before?.updatedAt || current.linksCheckedAt !== before.linksCheckedAt) return;
      current.linksCheckedAt = new Date().toISOString();
      current.linksError = (err instanceof ApiError ? err : errors.upstreamUnavailable("关系加载失败"))
        .payload(this.backendId).error;
      draft.data.revision++;
      store.commit(draft);
    }
  }

  private async refreshNotes(store: ProjectStore, iid: number): Promise<void> {
    const { projectId } = store;
    const before = store.issue(iid);
    if (!before) return;
    const { updatedAt, notes } = before;
    const previousNotes = JSON.stringify(notes);
    let next = null;
    let error: ApiErrorPayload | null = null;
    try {
      next = normalizeNotes(await this.client.getNotes(projectId, iid));
    } catch (err) {
      if (err instanceof ApiError && this.stores.get(projectId) === store) this.invalidateAccess(err);
      error = (err instanceof ApiError ? err : errors.upstreamUnavailable("评论加载失败")).payload(this.backendId).error;
    }
    if (this.stores.get(projectId) !== store || this.authError || this.shuttingDown) return;
    const draft = store.fork();
    const current = draft.issue(iid);
    if (!current || current.updatedAt !== updatedAt || JSON.stringify(current.notes) !== previousNotes) return;
    current.notesCheckedAt = new Date().toISOString();
    current.notesError = error;
    if (next) {
      current.notes = next;
      current.notesCount = next.length;
      current.notesFetchedAtKey = current.updatedAt;
    }
    draft.data.revision++;
    store.commit(draft);
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? "/").split("?")[0];
    if (path.startsWith("/api/") && path !== "/api/health" && path !== "/api/backend/shutdown" && !this.authSettled)
      await this.authReady;
    const context = this.upstreamContext();
    return withUpstreamContext(context, async () => {
      try {
        await this.dispatch(request, response);
      } catch (error) {
        if (context.etags !== this.etags) throw this.changedAccess();
        throw error;
      }
    });
  }

  private async dispatch(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${this.port}`);
    const path = url.pathname;
    const method = request.method ?? "GET";
    response.once("finish", () => {
      if (!path.startsWith("/api/health") && response.statusCode >= 400) {
        this.logger?.warn(
          "backend",
          `${method} ${path} -> ${response.statusCode} ${Date.now() - started}ms`,
        );
      }
    });
    let match: RegExpMatchArray | null;

    // 来源校验（AC-004/K7 不变量）：Host 精确匹配防 DNS rebinding；Origin 头只要出现（含空串）
    // 就必须同源，防第三方页面 CSRF。全部端点都在它之后，包括 health、静态壳、SSE 与 shutdown。
    // 代理信任通道（api-mock §5）：带 X-Wayfinder-Proxy 头 → 与 backend.json trustProxy 段精确
    // 字符串比较；匹配 → 按代理处理（hub 侧已对浏览器执行同标准来源校验）；不符（含重复头拼接）→ 403。
    const proxyHeaderRaw = request.headers["x-wayfinder-proxy"];
    let viaProxy = false;
    if (proxyHeaderRaw !== undefined) {
      const presented = Array.isArray(proxyHeaderRaw) ? proxyHeaderRaw.join(", ") : proxyHeaderRaw;
      if (!this.trustProxyToken || presented !== this.trustProxyToken)
        throw new ApiError(403, "PERMISSION_DENIED", "代理令牌不符");
      viaProxy = true;
    }
    if (
      !viaProxy &&
      (request.headers.host !== `127.0.0.1:${this.port}` ||
        (request.headers.origin !== undefined &&
          request.headers.origin !== `http://127.0.0.1:${this.port}`))
    ) {
      throw new ApiError(403, "PERMISSION_DENIED", "只允许本机同源请求");
    }
    const projectRoute = path.match(/^\/api\/(?:v2\/)?projects\/([^/]+)/);
    const portfolioRead = method === "GET" && request.headers["x-wayfinder-access"] !== undefined;
    if (projectRoute) {
      if (portfolioRead) this.requirePortfolioAccess(request);
      if (this.authError) throw this.authError;
      const projectId = decodeURIComponent(projectRoute[1]);
      if (!/^\d+$/.test(projectId) || !this.findProject(projectId))
        throw errors.notFound("项目不在常用仓库列表");
      // 已标记非成员的旧记录：保留但不允许继续读取（选择/同步时重新核验并更新标记）。
      if (this.findProject(projectId)!.membership === false && path !== "/api/projects")
        throw errors.projectNotMember();
      if (method === "GET" && this.store(projectId).data.syncState === "forbidden") {
        // 403 派生是「已撤销」；404 派生按契约不猜——不可用/不可见/权限变化无法区分。
        const lastCode = this.store(projectId).data.lastError?.code;
        const message =
          lastCode === "PROJECT_UNAVAILABLE"
            ? "项目当前不可读取（不可用、不可见或权限发生变化，404 无法区分）；重新同步检测后才能读取"
            : "项目访问已撤销；重新同步检测权限后才能读取";
        throw new ApiError(403, "PERMISSION_DENIED", message);
      }
    }

    {
      if (path === "/api/health") {
        return this.sendJson(response, 200, {
          ok: true, pid: process.pid, identityVerified: Boolean(this.credential && this.identity && !this.authError),
        });
      }
      if (path === "/api/events" && method === "GET") {
        if (this.authError) throw this.authError;
        // SSE（api-mock §1）：Accept 必须 text/event-stream，否则 406（§1c）。
        // 本端点位于 Host/Origin 来源校验之后，不新开绕过它的路由分支（AC-004 不变量）。
        if (!(request.headers.accept ?? "").includes("text/event-stream")) {
          throw new ApiError(406, "NOT_ACCEPTABLE", "该端点仅提供 text/event-stream");
        }
        const clientId = this.nextSseClientId++;
        const projects = new Map<string, number>();
        for (const raw of (url.searchParams.get("projects") ?? "").split(",")) {
          const projectId = raw.trim();
          if (!/^\d+$/.test(projectId) || !this.findProject(projectId)) continue;
          projects.set(projectId, this.scheduler.subscribe(projectId));
        }
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(
          `event: hello\ndata: ${JSON.stringify({ backendId: this.backendId, productVersion: PRODUCT_VERSION, consumers: this.scheduler.totalConsumers() })}\n\n`,
        );
        const keepAlive = setInterval(() => {
          try {
            response.write(": ping\n\n");
          } catch {}
        }, 15000);
        const scheduler = this.scheduler;
        this.sseClients.set(clientId, { response, projects, keepAlive });
        request.on("close", () => {
          clearInterval(keepAlive);
          this.sseClients.delete(clientId);
          for (const [projectId, subscriberId] of projects)
            scheduler.unsubscribe(projectId, subscriberId);
        });
        return;
      }
      if (path === "/api/backend" && method === "GET") {
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          accessContext: this.currentAccessContext(),
          source: {
            platform: this.platform,
            baseUrl: this.config.source.baseUrl,
            apiBase: this.apiBase,
            host:
              this.platform === "github" ? "github.com" : new URL(this.config.source.baseUrl).host,
          },
          scope: this.platform === "github" ? "participating-repositories" : "membership",
          identity: this.identity,
          auth: {
            status: this.authError ? "error" : this.credential ? "ready" : "unknown",
            provider: this.credential?.provider ?? this.config.auth.adapter,
            account: this.config.auth.account ?? null,
            expectedIdentity: this.config.auth.expectedIdentity ?? null,
            error: this.authError
              ? {
                  code: this.authError.code,
                  message: this.authError.message,
                  action: this.authError.action,
                }
              : null,
          },
          capabilities: { write: this.writeEnabled },
          listen: { host: "127.0.0.1", port: this.port },
          versions: { product: PRODUCT_VERSION, node: process.version },
          startedAt: new Date(this.startedAt).toISOString(),
          uptimeMs: Date.now() - this.startedAt,
        });
      }
      if (path === "/api/connections" && method === "GET") {
        // mock ④「切换连接…」：本机登记的连接（一连接 = 平台 + 实例 + 身份 = 一个后端）。
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          connections: this.listConnections(),
        });
      }
      if (path === "/api/project-discovery/progress" && method === "GET") {
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          progress: this.client.discoveryProgress?.() ?? null,
          budgetMs: 3500,
        });
      }
      if (path === "/api/auth/check" && method === "POST") {
        // 身份核验属 interactive 配额类（C1 分类表）。
        const context = this.upstreamContext();
        const { value: result } = await this.identityChecks.runOrJoin({
          taskKey: this.backendId + ":" + this.authGeneration,
          callerTimeoutMs: 2000,
          run: signal => withUpstreamContext({ ...context, signal }, () =>
            withUpstreamScope(null, () => this.checkAuth(), { quotaClass: "interactive" })),
        }).catch(error => {
          if (error instanceof CallerWaitTimeoutError)
            throw new ApiError(504, "CALLER_WAIT_TIMEOUT", "身份核验仍在进行，请稍后查看连接状态", null, true);
          throw error;
        });
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          auth: {
            status: result.status,
            provider: this.credential?.provider ?? this.config.auth.adapter,
          },
          identity: this.identity,
          error:
            "error" in result && result.error
              ? {
                  code: result.error.code,
                  message: result.error.message,
                  action: result.error.action,
                }
              : null,
        });
      }
      if (path === "/api/notifications" && method === "GET") {
        this.requireToken();
        const items = [...this.notifications.pendingByIssue.values()].map(entry => entry.item)
          .filter(item => this.findProject(item.projectKey)?.membership &&
            this.store(item.projectKey).data.syncState !== "forbidden" && this.store(item.projectKey).issue(item.issueIid))
          .sort((a, b) => b.latestObservedAt.localeCompare(a.latestObservedAt));
        return this.sendJson(response, 200, {
          ...this.identityEcho(), totalRelevantIssues: items.length, items: items.slice(0, 50),
        });
      }
      if (path === "/api/diagnostics" && method === "GET") {
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          pid: process.pid,
          port: this.port,
          nodeVersion: process.version,
          platform: process.platform,
          arch: process.arch,
          product: PRODUCT_NAME,
          productVersion: PRODUCT_VERSION,
          dataDir: this.dataDir,
          config: {
            backendId: this.backendId,
            source: this.config.source,
            authAdapter: this.config.auth.adapter,
          },
          uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
          projects: this.projects.length,
          schedule: {
            phase: this.anySchedulePhase(),
            backoffStep: this.maxBackoffStep(),
            currentIntervalMs:
              this.maxBackoffStep() != null
                ? this.scheduler.ladderMs(this.maxBackoffStep()!)
                : null,
            nextSyncAt: this.nextSyncAtIso(),
            consumers: this.scheduler.totalConsumers(),
          },
          rateLimit: this.gatewayRateLimitDiagnostics(),
          io: {
            lastRoundWriteCount: this.syncEngine.lastRoundInfo?.writeCount ?? 0,
            lastRoundWriteBytes: this.lastRoundWriteBytes(),
            peakRoundWriteBytes: this.peakRoundWriteBytes(),
            snapshotBytesByProject: this.snapshotBytesByProject(),
          },
          upstream: { ...upstreamStats(), steadyBudgetPerHour: STEADY_BUDGET_PER_HOUR },
          dataRoot: this.deriveDataRoot(),
          logFile: this.logger?.fileFor(new Date()) ?? null,
          logsDir: this.logger?.dir ?? null,
          logRedactions: this.logger?.redactions ?? 0,
        });
      }
      if (path === "/api/diagnostics/package" && method === "POST") {
        const dataRoot = this.deriveDataRoot();
        const result = generateDiagnosticsPackage({
          dataRoot,
          logsDir: this.logger?.dir,
          identityDirs: [this.dataDir],
          outputDir: join(dataRoot, "diagnostics"),
        });
        if (!result.ok) throw errors.upstreamUnavailable(result.error ?? "诊断包生成失败");
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          zipPath: result.zipPath,
          zipBytes: result.zipBytes ?? null,
          redactionCount: result.redactionCount,
          collected: result.collected,
        });
      }
      if (path === "/api/backend/shutdown" && method === "POST") {
        // Hub 可能直接探测端口。应答前先发布停机意图，实际退出时再记录死因。
        this.shutdownRequest ??= retryWindowsRename(() => this.onShutdownRequested?.()).then(() => {
          this.shuttingDown = true;
          this.logger?.info("backend", "shutdown requested via /api/backend/shutdown");
          setTimeout(() => {
            this.stop();
            if (this.onShutdown) this.onShutdown("shutdown api");
            else process.exit(0);
          }, 150);
        });
        try {
          await this.shutdownRequest;
        } catch (error) {
          this.shutdownRequest = undefined;
          this.logger?.error("backend", "shutdown request write failed: " + String(error));
          throw new ApiError(503, "SHUTDOWN_NOT_RECORDED", "无法保存停机请求，后端仍在运行。请稍后重试。", null, true);
        }
        return this.sendJson(response, 200, { ok: true, backendId: this.backendId, pid: process.pid });
      }
      if (path === "/api/v2/portfolio" && method === "GET") {
        const accessContext = this.requirePortfolioAccess(request);
        try {
          const filters = parseSharedFilterInput({ status: "all", ...Object.fromEntries(url.searchParams) });
          const projects = [];
          for (const project of this.projects) {
            if (!project.membership || project.platform !== this.platform || !/^\d+$/.test(String(project.id)) ||
                project.issueAccess === "disabled" || project.issueAccess === "unavailable-or-unknown") continue;
            const store = this.store(String(project.id));
            if (store.data.syncState !== "forbidden")
              projects.push(portfolioSnapshot(store, project, accessContext, filters));
          }
          return this.sendJson(response, 200, {
            ...this.identityEcho(), contractVersion: "v2", accessContext, serviceEpoch: this.startedAt, projects,
          });
        } catch (err) {
          throw toBoundaryApiError(err);
        }
      }
      if (path === "/api/projects" && method === "GET") {
        if (this.authError) throw this.authError;
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          projects: this.projects.map((p) => {
            const store = this.stores.get(String(p.id)) ?? this.store(String(p.id));
            return {
              ...p,
              snapshot: {
                revision: store.revision,
                lastSuccessAt: store.lastSuccessAt,
                syncState: store.data.syncState,
                stale: store.data.syncState === "offline",
                forbidden: store.data.syncState === "forbidden",
                counts: { total: store.issueCount },
                lastError: store.data.lastError,
              },
            };
          }),
        });
      }
      if (path === "/api/project-discovery" && method === "GET") {
        if (this.authError) throw this.authError;
        const q = url.searchParams.get("q") ?? "";
        // 发现冷扫描是个位数请求、用户正阻塞等待的读（C1 分类表：interactive；
        // SWR 后台复验在 DiscoveryCache 内部以 background 类单独收口）。
        const result = await withUpstreamScope(null, () => this.client.discoverProjects(q), {
          quotaClass: "interactive",
        });
        return this.sendJson(response, 200, {
          ...this.identityEcho(),
          scope: result.scope,
          query: q,
          items: result.items,
          nextCursor: result.nextCursor,
          discoveryState: result.discoveryState,
          // SWR 时效（mock ⑨⑩）：界面据此写清「这份列表有多旧、是否正在后台复验」。
          cache: result.cache ?? null,
        });
      }
      if (path === "/api/project-selection" && method === "POST") {
        if (this.authError) throw this.authError;
        const body = await readBody(request);
        this.checkExpectedAccess();
        const projectId = String(body.projectId ?? "");
        const project = this.findProject(projectId);
        if (!project) throw errors.notFound("项目不在常用仓库列表");
        const selected = await withUpstreamScope(
          projectId,
          async () => {
            if (!(await this.verifyMembershipAndRecord(projectId))) throw errors.projectNotMember();
            const access = await this.client.checkIssueAccess(projectId);
            return access;
          },
          { quotaClass: "interactive" },
        );
        this.checkExpectedAccess();
        if (selected.status === "denied") throw errors.issueAccessDenied();
        if (selected.status === "disabled") throw errors.issuesDisabled();
        project.issueAccess = selected.status;
        project.membership = true;
        this.persistProjects();
        const store = this.store(projectId);
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          project,
          membership: true,
          issueAccess: selected.status,
          initialSync: store.syncCount ? "done" : "pending",
        });
      }
      if (path === "/api/projects" && method === "POST") {
        if (this.authError) throw this.authError;
        const body = await readBody(request);
        const address = String(body.address ?? "").trim();
        if (!address) throw errors.invalidProjectAddress("地址为空");
        const projectPath = this.parseProjectPath(address);
        // 添加项目 = 用户阻塞等待的少量读（C1 分类表：interactive）。
        const record = await withUpstreamScope(
          null,
          async (): Promise<ProjectRecord> => {
            let project;
            try {
              project = await this.client.getProject(projectPath);
            } catch (error) {
              if (error instanceof ApiError && error.code === "PROJECT_UNAVAILABLE") {
                throw errors.projectUnavailable();
              }
              throw error;
            }
            // 幂等重加命中 304（detail 与上次逐字相同）：已登记项目沿用记录（跳过重复核验）；
            // 未登记（上次 add 被拒）则强制重取完整报文走全量判定。
            let projectDetail: GitLabProject | GitHubRepo;
            if ((project as { notModified?: boolean }).notModified === true) {
              const existing = this.findProjectByPath(projectPath);
              if (existing) {
                const record = this.findProject(String(existing.id));
                if (record) return record;
              }
              project = await this.client.getProject(projectPath, { fresh: true });
              projectDetail = project as GitLabProject | GitHubRepo;
            } else {
              projectDetail = project as GitLabProject | GitHubRepo;
            }
            if (this.platform === "github") {
              if ((await this.githubMembershipOf(projectDetail.id)) === false)
                throw errors.projectNotMember();
            } else if (!this.isMemberProject(projectDetail)) {
              throw errors.projectNotMember();
            }

            if (
              this.platform === "github"
                ? (project as { has_issues?: boolean }).has_issues === false
                : (project as { issues_enabled?: boolean }).issues_enabled === false
            )
              throw errors.issuesDisabled();
            const access = await this.client.checkIssueAccess(String(projectDetail.id));
            this.checkExpectedAccess();
            if (access.status === "denied") throw errors.issueAccessDenied();
            const record: ProjectRecord = {
              id: projectDetail.id,
              path:
                this.platform === "github"
                  ? (project as { full_name: string }).full_name
                  : (project as { path_with_namespace: string }).path_with_namespace,
              name:
                this.platform === "github"
                  ? (project as { full_name: string }).full_name
                  : ((project as { name_with_namespace?: string | null }).name_with_namespace ??
                    (project as { path_with_namespace: string }).path_with_namespace),
              webUrl:
                this.platform === "github"
                  ? ((project as { html_url?: string }).html_url ?? "")
                  : ((project as { web_url?: string }).web_url ?? ""),
              platform: this.platform,
              membership: true,
              issueAccess: access.status,
              addedAt: new Date().toISOString(),
              membershipCheckedAt: new Date().toISOString(),
            };
            if (!this.findProject(String(record.id))) {
              this.projects.push(record);
              writeJsonAtomic(this.projectsFile, this.projects);
            }
            return record;
          },
          { quotaClass: "interactive" },
        );
        return this.sendJson(response, 200, {
          ...this.identityEcho(String(record.id)),
          project: record,
        });
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)$/))) {
        const projectId = decodeURIComponent(match[1]);
        if (method === "DELETE") {
          this.projects = this.projects.filter((p) => String(p.id) !== String(projectId));
          writeJsonAtomic(this.projectsFile, this.projects);
          return this.sendJson(response, 200, { ...this.identityEcho(projectId), removed: true });
        }
        if (method === "GET") {
          const project = this.findProject(projectId);
          if (!project) throw errors.notFound("项目不在常用仓库列表");
          const store = this.store(projectId);
          const issues = store.issues();
          return this.sendJson(response, 200, {
            ...this.identityEcho(projectId),
            project,
            snapshot: {
              revision: store.revision,
              lastSuccessAt: store.lastSuccessAt,
              syncState: store.data.syncState,
              stale: store.data.syncState === "offline",
              forbidden: store.data.syncState === "forbidden",
              counts: {
                total: issues.length,
                open: issues.filter((i) => i.state === "opened").length,
                closed: issues.filter((i) => i.state === "closed").length,
                maps: issues.filter((i) => i.labels.includes("wayfinder:map")).length,
              },
              lastError: store.data.lastError,
            },
          });
        }
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)\/sync$/)) && method === "POST") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        if (!this.findProject(projectId)) throw errors.notFound("项目不在常用仓库列表");
        // 成员核验按轮次来源分流：手动刷新（用户动作）全量核验（M1 冻结行为，detail 条件请求
        // 失权即 200 可检出）；自动/调度轮走失败路径（省一轮 detail，空闲 304 轮以 1 次请求收工）。
        const body = await readBody(request).catch(() => ({}) as Record<string, unknown>);
        const manualRound = body.reason === "manual" || body.reason === "full";
        if (manualRound) {
          if (!(await this.verifyMembershipAndRecord(projectId))) throw errors.projectNotMember();
        } else if (this.findProject(projectId)!.membership === false) {
          throw errors.projectNotMember();
        }
        this.checkExpectedAccess();
        const store = this.store(projectId);
        let result;
        try {
          result = await this.syncEngine.sync(projectId, store, {
            reason: (body.reason as string) ?? "auto",
          });
        } catch (error) {
          const classified = await this.reverifyGithubOnUnavailable(projectId, error as Error);
          if (classified !== error) throw classified;
          throw await this.reverifyGitLabOnUnavailable(projectId, error as Error);
        }
        if (manualRound && this.writeEnabled) {
          this.checkExpectedAccess();
          await this.commandService(projectId).recheckWriteRefusals(this.remoteWriter(projectId).checkProjectRole);
          this.checkExpectedAccess();
        }
        const changedCount =
          result.changes.added.length +
          result.changes.updated.length +
          result.changes.removed.length +
          result.changes.linksAdded.length +
          result.changes.linksRemoved.length;
        this.scheduler?.notifyExternalRound(projectId, changedCount);
        // B3：同步轮后 updatedAt 变化的既有节点 links 转过期，自动进后台补齐队列（不阻塞本轮返回）。
        // 只入队 updated：全量轮新增的 issue 属 B4 冷启动（图打开时按范围补齐），避免万级项目
        // 首轮同步后立刻抽干 background 令牌桶（其余后台负载将被饿死）。
        const staleAfterRound = staleIidsOf(store, [...new Set(result.changes.updated)]);
        if (staleAfterRound.length) this.linksReconciler.enqueue(projectId, staleAfterRound);
        if (changedCount > 0) this.broadcastRevision(projectId, result);
        else
          this.broadcastSse(
            "heartbeat",
            {
              at: new Date().toISOString(),
              lastRoundRequests: result.requests.upstream ?? null,
              conditionalHit: result.requests.notModified === true,
            },
            projectId,
          );
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          revision: result.revision,
          lastSuccessAt: result.lastSuccessAt,
          full: result.full,
          requests: result.requests,
          summary: result.summary,
          changes: {
            added: [...new Set(result.changes.added)],
            updated: [...new Set(result.changes.updated)],
            removed: [...new Set(result.changes.removed)],
            stateChanges: result.changes.stateChanges,
            linksAdded: result.changes.linksAdded,
            linksRemoved: result.changes.linksRemoved,
          } satisfies SyncChanges,
        });
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)\/synclog$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        const entries = this.syncLog.entries
          .filter((e) => String(e.projectId) === String(projectId))
          .slice(-50);
        return this.sendJson(response, 200, { ...this.identityEcho(projectId), entries });
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)\/issues$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        const store = this.store(projectId);
        const params = Object.fromEntries(url.searchParams) as unknown as SearchParams;
        const result = searchResponse(store, this.identity?.username ?? "", params, this.findProject(projectId));
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          ...result,
          syncedAt: store.lastSuccessAt,
          syncState: store.data.syncState,
          lastError: store.data.lastError,
        });
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)\/issues\/(\d+)$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        const iid = Number(match[2]);
        if (this.authError) throw this.authError;
        const store = this.store(projectId);
        const project = this.findProject(projectId);
        const entry = store.issue(iid);
        if (!entry) throw errors.notFound(`#${iid} 不在当前快照；可能尚未同步或已删除`);
        const refresh = this.queueReaderRefresh(store, iid, url.searchParams.get("refresh"));
        if (refresh) await this.subresourceRefresher.waitForRefresh(projectId, iid);
        this.checkExpectedAccess();
        const latest = store.issue(iid);
        if (!latest) throw errors.notFound("事项已从快照移除");
        const detail = this.buildIssueDetail(store, project, latest);
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          issue: detail,
          syncedAt: store.lastSuccessAt,
          revision: store.revision,
        });
      }
      if ((match = path.match(/^\/api\/projects\/([^/]+)\/maps$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        const store = this.store(projectId);
        const maps = store
          .issues()
          .filter((entry) => entry.labels.includes("wayfinder:map"))
          .map((entry) => ({ iid: entry.iid, title: entry.title, state: entry.state }))
          .sort((a, b) => a.iid - b.iid);
        return this.sendJson(response, 200, { ...this.identityEcho(projectId), maps });
      }
      if ((match = path.match(/^\/api\/v2\/projects\/([^/]+)\/billboard$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        const store = this.store(projectId);
        const project = this.findProject(projectId);
        try {
          const envelope = executeBillboardQuery({
            store,
            project,
            platform: this.platform,
            accessContext: this.currentAccessContext(),
            serviceEpoch: this.startedAt,
            rawQuery: Object.fromEntries(url.searchParams),
          });
          return this.sendJson(response, 200, { ...this.identityEcho(projectId), ...envelope });
        } catch (err) {
          throw toBoundaryApiError(err);
        }
      }
      if ((match = path.match(/^\/api\/v2\/projects\/([^/]+)\/star-map$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        const store = this.store(projectId);
        const project = this.findProject(projectId);
        try {
          const envelope = executeProjectStarMapQuery({
            store,
            project,
            platform: this.platform,
            accessContext: this.currentAccessContext(),
            serviceEpoch: this.startedAt,
            rawQuery: Object.fromEntries(url.searchParams),
          });
          return this.sendJson(response, 200, { ...this.identityEcho(projectId), ...envelope });
        } catch (err) {
          throw toBoundaryApiError(err);
        }
      }
      if ((match = path.match(/^\/api\/v2\/projects\/([^/]+)\/issues\/(\d+)$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        const iid = Number(match[2]);
        if (this.authError) throw this.authError;
        const store = this.store(projectId);
        const project = this.findProject(projectId);
        if (portfolioRead) {
          if (!project || project.platform !== this.platform || !portfolioResourceState(store, project).available)
            throw errors.issueAccessDenied();
        }
        const entry = store.issue(iid);
        if (!entry) throw errors.notFound(`#${iid} 不在当前快照；可能尚未同步或已删除`);

        const refreshHandle = portfolioRead ? null : this.queueReaderRefresh(store, iid, url.searchParams.get("refresh"));
        const envelope = executeIssueReaderQuery({
          store,
          project,
          platform: this.platform,
          accessContext: this.currentAccessContext(),
          serviceEpoch: this.startedAt,
          iid,
          navTag: url.searchParams.get("navTag"),
          refreshHandle,
        });
        if (!envelope) throw errors.notFound(`#${iid} 不在当前快照`);
        envelope.data.capabilities = this.commandService(projectId).evaluateCapabilities();
        return this.sendJson(response, 200, { ...this.identityEcho(projectId), ...envelope });
      }
      if ((match = path.match(/^\/api\/v2\/projects\/([^/]+)\/operations$/)) && method === "GET") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        const svc = this.commandService(projectId);
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          ...svc.listOperations(),
        });
      }
      if ((match = path.match(/^\/api\/v2\/projects\/([^/]+)\/commands$/)) && method === "POST") {
        const projectId = decodeURIComponent(match[1]);
        if (this.authError) throw this.authError;
        const body = await readBody(request);
        this.checkExpectedAccess(body.expectedAccess);
        if (body.payload !== undefined && !isPlainObject(body.payload)) {
          throw new ApiError(400, "BAD_REQUEST", "Command payload 必须是 JSON 对象", null, false);
        }
        const svc = this.commandService(projectId);
        const input: CommandSubmissionInput = {
          clientRequestId: String(body.clientRequestId ?? ""),
          action: body.action as OperationActionKind,
          payload: (body.payload ?? {}) as CommandPayloadMap[OperationActionKind],
          baseVersion: typeof body.baseVersion === "string" ? body.baseVersion : null,
          saveAsDraftOnly: Boolean(body.saveAsDraftOnly),
        };
        const workflowStatus =
          typeof body.workflowStatus === "string" ? body.workflowStatus : null;
        const result = await svc.submitCommand(input, { workflowStatus });
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          ...result,
        });
      }
      if (
        (match = path.match(/^\/api\/v2\/projects\/([^/]+)\/operations\/([^/]+)\/submit$/)) &&
        method === "POST"
      ) {
        const projectId = decodeURIComponent(match[1]);
        const opId = decodeURIComponent(match[2]);
        if (this.authError) throw this.authError;
        const body = await readBody(request);
        this.checkExpectedAccess(body.expectedAccess);
        if (body.payload !== undefined && !isPlainObject(body.payload)) {
          throw new ApiError(400, "BAD_REQUEST", "Command payload 必须是 JSON 对象", null, false);
        }
        const svc = this.commandService(projectId);
        const overrides = {
          payload:
            body.payload !== undefined
              ? (body.payload as CommandPayloadMap[OperationActionKind])
              : undefined,
          baseVersion:
            typeof body.baseVersion === "string"
              ? body.baseVersion
              : body.baseVersion === null
                ? null
                : undefined,
        };
        const result = await svc.submitDraft(opId, overrides);
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          ...result,
        });
      }
      if (
        (match = path.match(/^\/api\/v2\/projects\/([^/]+)\/operations\/([^/]+)\/verify$/)) &&
        method === "POST"
      ) {
        const projectId = decodeURIComponent(match[1]);
        const opId = decodeURIComponent(match[2]);
        if (this.authError) throw this.authError;
        const body = await readBody(request);
        this.checkExpectedAccess(body.expectedAccess);
        const svc = this.commandService(projectId);
        const result = await svc.verifyUnknownOperation(opId, this.remoteWriter(projectId).verify);
        return this.sendJson(response, 200, {
          ...this.identityEcho(projectId),
          ...result,
        });
      }
      if (!path.startsWith("/api/")) {
        return serveStatic(this.webRoot, request, response, path);
      }
      throw errors.notFound(`未知接口 ${method} ${path}`);
    }
  }

  /** 地址解析：URL（host 须匹配绑定实例）或 owner/repo、team/project 形式路径。 */
  parseProjectPath(address: string): string {
    if (/^https?:\/\//i.test(address)) {
      let parsed: URL;
      try {
        parsed = new URL(address);
      } catch {
        throw errors.invalidProjectAddress("地址不是合法 URL");
      }
      const boundHost =
        this.platform === "github" ? "github.com" : new URL(this.config.source.baseUrl).host;
      if (parsed.host !== boundHost) {
        throw errors.invalidProjectAddress(
          `该地址属于 ${parsed.host}，当前后端绑定 ${boundHost}（${this.platform}）；请打开对应后端或修改地址`,
        );
      }
      const path = parsed.pathname.replace(/^\/|\/$/g, "");
      if (!path) throw errors.invalidProjectAddress("地址中没有项目路径");
      return path;
    }
    if (/^[\w.-]+\/[\w./-]+$/.test(address)) return address.replace(/^\/+|\/+$/g, "");
    throw errors.invalidProjectAddress(
      this.platform === "github"
        ? "请输入 owner/repo 或 https://github.com/owner/repo 形式的地址"
        : "请输入项目路径或当前实例的项目地址",
    );
  }

  /** GitLab 成员判定：detail 报文的 permissions 任一非空即成员；公开可见不等于成员。 */
  isMemberProject(project: unknown): boolean {
    const permissions = (
      project as
        | { permissions?: { project_access?: unknown; group_access?: unknown } | null }
        | undefined
    )?.permissions;
    return Boolean(permissions && (permissions.project_access || permissions.group_access));
  }

  /** GitHub 成员判定：缓存未命中时强制刷新参与集合一次再判（区分失权与陈旧缓存）。 */
  async githubMembershipOf(projectId: string | number): Promise<boolean | null> {
    const github = this.client as unknown as {
      loadParticipating(opts?: {
        force?: boolean;
      }): Promise<{ id: number | string; full_name?: string }[]>;
    };
    const check = (repos: { id: number | string }[] | null) =>
      repos ? repos.some((r) => String(r.id) === String(projectId)) : null;
    let member = check(await github.loadParticipating().catch(() => null));
    if (member === false)
      member = check(await github.loadParticipating({ force: true }).catch(() => null));
    return member;
  }

  /** 标记非成员（记录保留，读取统一受限）。 */
  markNonMember(projectId: string): void {
    const record = this.findProject(projectId);
    if (record && record.membership !== false) {
      record.membership = false;
      record.issueAccess = "unavailable-or-unknown";
      this.persistProjects();
    }
  }

  /** 选择/同步前重验成员身份：非成员旧记录保留（不删除），但标记并拒绝继续读取。 */
  async verifyMembershipAndRecord(projectId: string): Promise<boolean> {
    const record = this.findProject(projectId);
    if (!record) return true;
    let member: boolean | null = null;
    if (this.platform === "github") {
      member = await this.githubMembershipOf(projectId);
    } else {
      // 成员判定必须取全量报文：304 只说明「与上次响应同体」，而上次响应可能正是失权后的。
      const detail = await this.client.getProject(projectId, { fresh: true }).catch(() => null);
      member =
        detail && !(detail as { notModified?: boolean }).notModified
          ? this.isMemberProject(detail)
          : null;
    }
    if (record !== this.findProject(projectId)) throw this.changedAccess();
    if (member === false) {
      this.markNonMember(projectId);
      return false;
    }
    return true;
  }

  /** GitLab 同步遇 403/404（不可读/不可见）时重验成员身份：确认失权则标记并按 PROJECT_NOT_MEMBER 拒绝。 */
  async reverifyGitLabOnUnavailable(projectId: string, error: unknown): Promise<unknown> {
    if (
      this.platform === "github" ||
      !(error instanceof ApiError) ||
      ![403, 404].includes(error.status)
    )
      return error;
    const detail = await this.client.getProject(projectId, { fresh: true }).catch(() => null);
    if (
      detail &&
      !(detail as { notModified?: boolean }).notModified &&
      !this.isMemberProject(detail)
    ) {
      this.markNonMember(projectId);
      return errors.projectNotMember();
    }
    return error;
  }

  /** GitHub 同步遇 404（不可用/不可见）时区分「已移出参与集合」：强制刷新参与集合重判，
   * 确认失权则标记记录并按 PROJECT_NOT_MEMBER 拒绝，不让陈旧缓存继续放行。 */
  async reverifyGithubOnUnavailable(projectId: string, error: unknown): Promise<unknown> {
    if (
      this.platform !== "github" ||
      !(error instanceof ApiError) ||
      error.code !== "PROJECT_UNAVAILABLE"
    )
      return error;
    const github = this.client as unknown as {
      loadParticipating(opts?: { force?: boolean }): Promise<{ id: number | string }[]>;
    };
    const repos = await github.loadParticipating({ force: true }).catch(() => null);
    if (repos && !repos.some((r) => String(r.id) === String(projectId))) {
      this.markNonMember(projectId);
      return errors.projectNotMember();
    }
    return error;
  }

  persistProjects(): void {
    writeJsonAtomic(this.projectsFile, this.projects);
  }

  buildIssueDetail(
    store: ProjectStore,
    project: ProjectRecord | null,
    entry: NonNullable<ReturnType<ProjectStore["issue"]>>,
  ) {
    const { graph, select } = projectQueries(store, project, this.platform);
    const { decisions } = select({ q: "#" + entry.iid });
    const resolved = graph.issuesById.get(entry.iid)!;
    const mapIid = decisions.get(entry.iid)!.map;
    const bodyParent = entry.mapIid != null ? store.issue(entry.mapIid) : null;
    const nativeParent = resolved.input.unknownParent ? null : resolved.input.nativeParentIid;
    const nativeChildren = [
      ...resolved.childIids.filter(iid => graph.issuesById.get(iid)!.parentSource === "native-sub-issues"),
      ...(entry.nativeChildren ?? []).filter(iid => !graph.issuesById.has(iid)),
    ];
    const relations: Record<string, unknown>[] = [];
    // GitHub 原生父子（sub-issues）：与正文 Wayfinder 归属是两个来源，分别展示不互相覆盖。
    if (nativeParent != null) {
      const parent = store.issue(nativeParent);
      relations.push({
        kind: "native-parent",
        iid: nativeParent,
        title: parent?.title ?? null,
        state: parent?.state ?? null,
        missing: !parent,
        evidence: "GitHub 原生父 Issue（sub-issues）；与正文 Map 归属相互独立",
      });
    }
    for (const childNumber of nativeChildren) {
      const child = store.issue(childNumber);
      relations.push({
        kind: "native-child",
        iid: childNumber,
        title: child?.title ?? null,
        state: child?.state ?? null,
        missing: !child,
        evidence: "GitHub 原生子 Issue（sub-issues）",
      });
    }
    if (bodyParent) {
      const accepted = resolved.parentIid === bodyParent.iid;
      relations.push({
        kind: "map",
        iid: bodyParent.iid,
        title: bodyParent.title,
        state: bodyParent.state,
        evidence: `#${entry.iid} 正文 Part of #${bodyParent.iid}` + (accepted ? "" : "（未采纳为父项）"),
      });
    }
    if (resolved.wayfinderKind === "map") {
      for (const iid of resolved.childIids) {
        const child = store.issue(iid)!;
        if (child.mapIid !== entry.iid) continue;
        relations.push({
          kind: "child",
          iid: child.iid,
          title: child.title,
          state: child.state,
          evidence: `#${child.iid} 正文 Part of #${entry.iid}`,
        });
      }
    }
    const blocks = blockingEdges(store, this.platform);
    for (const edge of blocks.filter((edge2) => edge2.to === entry.iid)) {
      const blockerIid = edge.from;
      const blocker = store.issue(blockerIid);
      relations.push({
        kind: "blocked-by",
        iid: blockerIid,
        title: blocker?.title ?? null,
        state: blocker?.state ?? null,
        missing: !blocker,
        external: blocker ? decisions.get(blockerIid)!.map !== mapIid : null,
        evidence: edge.source.text,
      });
    }
    const blockedByIndex = new Map<number, ReturnType<ProjectStore["issue"]>>();
    for (const other of store.issues()) {
      if (blocks.some((edge2) => edge2.from === entry.iid && edge2.to === other.iid))
        blockedByIndex.set(other.iid, other);
    }
    for (const other of blockedByIndex.values()) {
      relations.push({
        kind: "blocks",
        iid: other!.iid,
        title: other!.title,
        state: other!.state,
        evidence: blocks.find((edge2) => edge2.from === entry.iid && edge2.to === other!.iid)!
          .source.text,
      });
    }
    for (const neighbor of store.relatesNeighbors(entry.iid)) {
      const other = store.issue(neighbor);
      relations.push({
        kind: "relates",
        iid: neighbor,
        title: other?.title ?? null,
        state: other?.state ?? null,
        missing: !other,
        evidence:
          this.platform === "github"
            ? "GitHub 关联（无向，不等于阻塞）"
            : "GitLab 原生关联（无向，不等于阻塞）",
      });
    }
    if (this.platform === "github") {
      for (const link of entry.externalLinks ?? []) {
        relations.push({
          kind:
            link.kind === "blocking"
              ? "blocks"
              : link.kind === "blocked-by"
                ? "blocked-by"
                : link.kind === "native-parent" ? "native-parent" : "native-child",
          iid: link.number,
          title: link.title,
          state: link.state,
          crossProject: true,
          external: true,
          sourceUrl: link.htmlUrl ?? null,
          evidence: `GitHub 原生关系 · 跨仓库 ${link.repoUrl || "未知仓库"}`,
        });
      }
    } else {
      for (const link of entry.externalLinks ?? [])
        relations.push({
          ...link,
          kind:
            link.linkType === "blocks"
              ? "blocks"
              : ["is_blocked_by", "blocked_by"].includes(link.linkType ?? "")
                ? "blocked-by"
                : "relates",
          crossProject: true,
          external: true,
          evidence: `GitLab 原生关系 · 项目 ${link.projectId}`,
        });
    }
    return {
      iid: entry.iid,
      title: entry.title,
      state: entry.state,
      labels: entry.labels,
      type: resolved.wayfinderKind,
      assignee: entry.assignee,
      updatedAt: entry.updatedAt,
      createdAt: entry.createdAt,
      description: entry.description,
      notes: entry.notes ?? [],
      notesCount: entry.notesCount,
      mapIid,
      nativeParent,
      nativeChildren,
      blockers: entry.blockers,
      relations,
      sourceUrl: projectIssueUrl(project, entry.iid, entry.webUrl),
      project: project
        ? { id: project.id, path: project.path, name: project.name, platform: this.platform }
        : null,
    };
  }

  /** 配额诊断（api-mock §7 / C3）：双池各自参数 + 共享 retryAfterUntil + per-class 等待直方图；
   * 旧单桶字段（bucket/inflight/wasLoadClamped）归入 background 段，不静默删。 */
  private gatewayRateLimitDiagnostics(): Record<string, unknown> {
    const state = this.gateway?.state();
    if (!state) return {};
    return {
      retryAfterUntil: state.retryAfterUntil,
      interactive: state.interactive,
      background: {
        ...state.background,
        bucket: `${this.platform}:${new URL(this.config.source.baseUrl).host}`,
        upstreamRemaining: null,
      },
    };
  }

  /** 数据根：数据目录在 identities/<x> 下时取其上两级，否则即数据目录本身。 */
  private deriveDataRoot(): string {
    const parent = dirname(this.dataDir);
    return basename(parent) === "identities" ? dirname(parent) : this.dataDir;
  }

  private listConnections(): ConnectionEntry[] {
    const dataRoot = this.deriveDataRoot();
    const identitiesDir = join(dataRoot, "identities");
    const registry = readRegistry(dataRoot);
    const out: ConnectionEntry[] = registry.backends
      .filter(
        (b) => typeof b.dataDir === "string" && dirname(b.dataDir) === identitiesDir && isPlatform(b.platform),
      )
      .map((b) => ({
        backendId: String(b.backendId ?? ""),
        platform: b.platform,
        host: String(b.host ?? ""),
        identityId: String(b.identityId ?? ""),
        identityUsername: String(b.identityUsername ?? ""),
        port: Number(b.port ?? 0),
        productVersion: typeof b.productVersion === "string" ? b.productVersion : null,
        running: b.backendId === this.backendId ? true : pidAlive(Number(b.pid)),
        current: b.backendId === this.backendId,
      }));
    if (!out.some((c) => c.current)) {
      out.unshift({
        backendId: this.backendId,
        platform: this.platform,
        host: this.platform === "github" ? "github.com" : new URL(this.config.source.baseUrl).host,
        identityId: this.identity ? String(this.identity.id) : "",
        identityUsername: this.identity?.username ?? "",
        port: this.port,
        productVersion: PRODUCT_VERSION,
        running: true,
        current: true,
      });
    }
    return out;
  }

  private lastRoundWriteBytes(): number {
    if (!this.syncEngine.lastRoundInfo) return 0;
    const store = this.stores.get(this.syncEngine.lastRoundInfo.projectId);
    return store ? store.lastWriteBytes : 0;
  }

  private peakRoundWriteBytes(): number {
    let peak = 0;
    for (const store of this.stores.values()) peak = Math.max(peak, store.lastWriteBytes);
    return peak;
  }

  private snapshotBytesByProject(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [projectId, store] of this.stores) {
      try {
        out[projectId] = statSync(store.file).size;
      } catch {
        /* 快照尚未落盘 */
      }
    }
    return out;
  }

  private anySchedulePhase(): "active" | "backoff" | "idle" {
    let phase: "active" | "backoff" | "idle" = "idle";
    for (const project of this.projects) {
      const p = this.scheduler?.phaseOf(String(project.id));
      if (p?.phase === "active") return "active";
      if (p?.phase === "backoff") phase = "backoff";
    }
    return phase;
  }

  private maxBackoffStep(): number | null {
    let max: number | null = null;
    for (const project of this.projects) {
      const phase = this.scheduler?.phaseOf(String(project.id));
      if (phase && phase.phase !== "idle") max = Math.max(max ?? 0, phase.backoffStep);
    }
    return max;
  }

  private nextSyncAtIso(): string | null {
    let earliest: number | null = null;
    for (const project of this.projects) {
      const phase = this.scheduler?.phaseOf(String(project.id));
      if (phase?.nextSyncAt) {
        const at = Date.parse(phase.nextSyncAt);
        earliest = earliest == null ? at : Math.min(earliest, at);
      }
    }
    return earliest == null ? null : new Date(earliest).toISOString();
  }

  stop(): void {
    this.shuttingDown = true;
    this.retireAccess();
    this.server?.close();
    this.flush();
  }
}

export { searchResponse, toRow, filterIssues };
