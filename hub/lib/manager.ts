// hub 连接管理：连接列表、启动编排（接管协议上移 hub）、本地凭据检测（零上游）、登记（P0-1 服务端绑定）。
// hub 零上游请求（C4）：不枚举验证、不打 /user；身份验证始终由选定后 spawn 的后端完成（G5）。
// 未验证身份的首次登记经一次性 probe 子进程（后端代码）做单次 /user，hub 进程自身仍零上游。
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { AdmissionAuthority, type AdmissionPermit } from "./admission-authority.ts";
import { controlSignature, type ControlRequest, type ControlResponse } from "../../server/lib/hub-admission.ts";
import net from "node:net";
import { listCredentialSlots, parseCredentialTarget } from "../../server/lib/credentials.ts";
import type { CredentialSlot } from "../../server/lib/credentials.ts";
import { acquireDataDir, configDigest, matchesBackend } from "../../server/lib/data-dir-owner.ts";
import { PRODUCT_VERSION } from "../../server/lib/product.ts";
import { pidAlive, readRuntime } from "../../server/lib/runtime.ts";
import { canonicalApiBase, readLocalProjects } from "../../server/lib/project-list.ts";
import { TraySupervisor, type SupervisedInstanceHandle } from "./tray-supervisor.ts";
import {
  cachedOrigin,
  identityDirName,
  identitiesDirPath,
  readHubRuntime,
  readIdentityCache,
  readLastUsed,
  readRegistry,
  registerBackendEntry,
  updateRegistry,
  writeIdentityCache,
  writeLastUsedEntry,
} from "../../server/lib/registry.ts";
import type { Registry, RegistryEntry } from "../../server/lib/registry.ts";
import type { BackendConfig } from "../../server/lib/api.ts";
import { hubError, HUB_BASE_PORT, HUB_PORT_SPAN, type HubError } from "./errors.ts";
import type {
  AuthStatus,
  BackendInfo,
  HubConnectionCard,
  HubConnectionsResponse,
  HubHealthResponse,
  HubShutdownResponse,
  HubStartResponse,
  PermitId,
} from "../../shared/types.ts";

export type SpawnStatus =
  | "starting"
  | "ready"
  | "auth-failed"
  | "takeover-refused"
  | "start-failed"
  | "stopping"
  | "stopped";

export type BackendAuthInfo = Partial<Pick<BackendInfo, "identity">> & {
  auth?: {
    status?: AuthStatus;
    error?: Partial<NonNullable<BackendInfo["auth"]["error"]>> | null;
  };
};

interface SpawnState {
  status: SpawnStatus;
  at: number;
  pid: number | null;
  port: number | null;
  error: HubError | null;
}

const IDENTITY_CACHE_TTL_MS = 60_000;

async function waitForExit(pid: number): Promise<boolean> {
  const deadline = Date.now() + 3000;
  while (pidAlive(pid) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 30));
  return !pidAlive(pid);
}

function readJsonSafe<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function recordedStop(entry: Pick<RegistryEntry, "dataDir" | "backendId" | "pid" | "port">): boolean {
  const runtime = readRuntime(entry.dataDir);
  return runtime?.backendId === entry.backendId && runtime.pid === entry.pid && runtime.port === entry.port &&
    (!!runtime.shutdownRequestedAt || ["shutdown api", "SIGTERM", "SIGINT"].includes(runtime.exitReason ?? ""));
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

type BackendTarget = Pick<RegistryEntry, "backendId" | "pid" | "port" | "dataDir">;

async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000,
): Promise<T | null> {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

interface ConstructorDeps {
  dataRoot: string;
  packageRoot: string;
  serverEntry: string;
  log: (level: "info" | "warn" | "error", message: string, extra?: unknown) => void;
}

export class ConnectionManager {
  private spawns = new Map<string, SpawnState>();
  private guards = new Map<string, TraySupervisor>();
  private launching = new Map<string, ReturnType<ConnectionManager["launch"]>>();
  private pendingOwnership = new Set<number>();
  private shuttingDown = false;
  private authority: AdmissionAuthority;
  private leases = new Map<PermitId, { owner: string; permit: AdmissionPermit; timer: NodeJS.Timeout }>();

  private deps: {
    dataRoot: string;
    packageRoot: string;
    serverEntry: string;
    log: (level: "info" | "warn" | "error", message: string, extra?: unknown) => void;
  };

  constructor(deps: ConstructorDeps) {
    this.deps = deps;
    this.authority = new AdmissionAuthority({ dataRoot: deps.dataRoot });
    for (const entry of this.registry().backends) {
      if (pidAlive(entry.pid) && this.localDir(entry.dataDir) &&
          this.isProxiable(entry.backendId)) {
        if (recordedStop(entry)) this.shutdownAccepted({ id: entry.backendId, pid: entry.pid, port: entry.port });
        else if (entry.productVersion === PRODUCT_VERSION) {
          void this.owns(entry).then(owned => {
            if (owned && !this.spawns.has(entry.backendId)) this.supervise(entry.backendId, entry.dataDir, entry);
          });
        }
      }
    }
  }

  private directoryConflict(connectionId: string) {
    const error = hubError(409, "STALE_BACKEND", "无法独占数据目录，请确认原后端已退出。", { retryable: true });
    this.guards.delete(connectionId);
    this.spawns.set(connectionId, { status: "start-failed", at: Date.now(), pid: null, port: null, error });
    return { ok: false as const, error };
  }

  private supervise(id: string, dir: string, first: { pid: number; port: number }) {
    if (this.guards.has(id) || this.shuttingDown) return;
    let initial = true;
    const handle = (pid: number, port: number): SupervisedInstanceHandle => ({
      instanceId: id + ":" + pid, pid, port,
    });
    const guard = new TraySupervisor({
      maxRestartsInWindow: 3,
      spawnService: async () => {
        if (initial) {
          initial = false;
          return handle(first.pid, first.port);
        }
        const started = await this.start(id, true);
        const next = this.spawns.get(id);
        if (!started.ok || !next?.pid || !next.port) throw new Error("后端未能启动");
        return handle(next.pid, next.port);
      },
      verifyOldInstanceReleased: async previous => {
        if (!previous) return true;
        if (this.shuttingDown || pidAlive(previous.pid)) return false;
        if (!pidAlive(readRuntime(dir)?.pid)) return true;
        if (this.guards.get(id) === guard) this.directoryConflict(id);
        return false;
      },
      probeLocalHealth: async instance => ({
        healthy: Boolean(await this.backendHealthy({ ...instance, backendId: id, dataDir: dir })),
      }),
    });
    this.guards.set(id, guard);
    let nextProbe = 0;
    const monitor = async () => {
      if (this.shuttingDown || this.guards.get(id) !== guard) return;
      try {
        const active = guard.activeInstance;
        const observed = active ?? guard.previousExitedInstance;
        const exited = observed && !this.pendingOwnership.has(observed.pid) && !pidAlive(observed.pid);
        if (observed && (!active || exited || Date.now() >= nextProbe)) {
          const state = this.spawns.get(id);
          if (state?.status === "auth-failed" || recordedStop({ dataDir: dir, backendId: id, ...observed })) {
            await guard.userStop();
            this.guards.delete(id);
            return;
          }
        }
        if (active && exited) {
          this.spawns.set(id, { ...active, status: "stopped", at: Date.now(), error: null });
          for (const [key, lease] of this.leases) {
            if (lease.owner !== id) continue;
            clearTimeout(lease.timer);
            this.leases.delete(key);
            this.authority.completePermit(lease.permit, { status: null, uncertain: true });
          }
          const snapshot = guard.onProcessExit("后端进程异常退出");
          this.deps.log("warn", "backend exit", { connectionId: id, state: snapshot.state,
            attempts: snapshot.restartsInWindow, retryAt: snapshot.nextRestartAtMs });
        } else if (!active || (Date.now() >= nextProbe && this.spawns.get(id)?.status !== "starting")) {
          nextProbe = Date.now() + 5000;
          await guard.tick();
        }
        if (this.guards.get(id) !== guard) return;
        if (guard.state === "failed-awaiting-user") {
          this.spawns.set(id, { status: "start-failed", at: Date.now(), pid: null, port: null,
            error: hubError(502, "RESTART_LIMIT", "后端反复退出，已暂停自动重启。请检查日志后手动重试。", { retryable: true }) });
          return;
        }
      } catch {
        this.deps.log("warn", "backend supervision failed", { connectionId: id });
      }
      setTimeout(monitor, 250).unref();
    };
    void guard.start().then(monitor);
  }

  supervision(id: string) {
    return this.guards.get(id)?.getSnapshot();
  }

  shutdownAccepted(params: { id: string; pid: number; port: number }) {
    const { id, pid, port } = params;
    const current = this.spawns.get(id) ?? this.proxyTargetOf(id);
    if (current?.pid !== pid || current.port !== port) return;
    const guard = this.guards.get(id);
    this.guards.delete(id);
    void guard?.userStop();
    const error = hubError(409, "BACKEND_STOPPING", "后端正在停止，请在进程退出后重试。", { retryable: true });
    this.spawns.set(id, { status: "stopping", at: Date.now(), pid, port, error });
  }

  private refreshStop(entry: RegistryEntry | null) {
    if (!entry) return;
    const state = this.spawns.get(entry.backendId);
    if ((!state || state.status === "ready") && recordedStop(entry))
      this.shutdownAccepted({ id: entry.backendId, pid: entry.pid, port: entry.port });
  }

  admission(input: ControlRequest, signature: string | undefined) {
    const { connectionId } = input;
    const { config } = this.resolveConnection(connectionId);
    const key = config?.trustProxy?.proxyToken;
    if (!key || !Number.isFinite(input.issued) || Math.abs(Date.now() - input.issued) > 5000 ||
        signature !== controlSignature(key, input)) return null;
    const signed = (result: ControlResponse) => ({ result, signature: controlSignature(key, [input, result]) });
    if (input.action === "complete") {
      const lease = this.leases.get(input.permitId);
      if (!lease || lease.owner !== connectionId) return signed({ accepted: false });
      clearTimeout(lease.timer);
      this.leases.delete(input.permitId);
      const { accepted, cooldownAppliedMs } = this.authority.completePermit(lease.permit, input.outcome);
      const { status } = input.outcome;
      const guard = this.guards.get(connectionId);
      if (guard && accepted) {
        if (cooldownAppliedMs > 0 || status === 401 || status === null || status >= 500)
          guard.noteUpstreamIssue({
            connectionId, kind: cooldownAppliedMs > 0 ? "RATE_LIMITED" : status === 401 ? "AUTH_EXPIRED" : "OFFLINE",
            message: status === null ? "平台未响应" : "HTTP " + status,
            retryAtMs: cooldownAppliedMs > 0 ? Date.now() + cooldownAppliedMs : null,
          });
        else if (status < 400) guard.clearUpstreamIssue(connectionId);
      }
      return signed({ accepted });
    }
    const id = config.auth.expectedIdentity?.id;
    const result = this.authority.tryAcquire({
      accessContext: {
        platform: config.source.platform, host: new URL(config.source.baseUrl).host,
        bindingId: connectionId, principalId: id == null ? null : String(id), authGeneration: input.authGeneration,
      },
      bucket: input.bucket, endpointKey: input.endpoint,
    });
    if (!result.granted) {
      if (result.reason !== "CONCURRENCY_LIMIT")
        this.guards.get(connectionId)?.noteUpstreamIssue({
          connectionId, kind: "RATE_LIMITED", message: result.reason, retryAtMs: Date.now() + result.retryAfterMs,
        });
      return signed({ reason: result.reason, retryAfterMs: result.retryAfterMs });
    }
    const { permit } = result;
    const timer = setTimeout(() => {
      this.leases.delete(permit.permitId);
      this.authority.completePermit(permit, { status: null, timedOut: true });
    }, 25000).unref();
    this.leases.set(permit.permitId, { owner: connectionId, permit, timer });
    return signed({ permitId: permit.permitId });
  }

  // ── registry / 身份目录 ──

  private registry(): Registry {
    return readRegistry(this.deps.dataRoot);
  }

  private localDir(dir: string) {
    const parent = identitiesDirPath(this.deps.dataRoot);
    try {
      return dirname(dir) === parent && resolve(dir) === dir &&
        lstatSync(parent).isDirectory() && lstatSync(dir).isDirectory();
    } catch {
      return false;
    }
  }

  private resolveConnection(
    connectionId: string,
  ):
    | { found: false; entry: null; config: null; dataDir: null }
    | { found: true; entry: RegistryEntry | null; config: BackendConfig | null; dataDir: string } {
    const identitiesDir = identitiesDirPath(this.deps.dataRoot);
    const entry = this.registry().backends.find((b) => b.backendId === connectionId) ?? null;
    if (entry) {
      if (!this.localDir(entry.dataDir)) return { found: false, entry: null, config: null, dataDir: null };
      const config = readJsonSafe<BackendConfig | null>(join(entry.dataDir, "backend.json"), null);
      return { found: true, entry, config, dataDir: entry.dataDir };
    }
    if (!lstatSync(identitiesDir, { throwIfNoEntry: false })?.isDirectory()) return { found: false, entry: null, config: null, dataDir: null };
    for (const name of readdirSync(identitiesDir)) {
      const dataDir = join(identitiesDir, name);
      if (!this.localDir(dataDir)) continue;
      const config = readJsonSafe<BackendConfig | null>(join(dataDir, "backend.json"), null);
      if (config?.backendId === connectionId) return { found: true, entry: null, config, dataDir };
    }
    return { found: false, entry: null, config: null, dataDir: null };
  }

  private isDirectOnly(config: BackendConfig | null): boolean {
    return !config?.trustProxy?.proxyToken;
  }

  private async owns({ dataDir, backendId, pid, port }: BackendTarget) {
    if (!this.localDir(dataDir) || !pidAlive(pid) || !Number.isInteger(port) || port < 1 || port > 65535)
      return false;
    return matchesBackend(dataDir, backendId, pid, port).catch(() => false);
  }

  async backendHealthy(entry: BackendTarget, timeout = 5000) {
    if (!(await this.owns(entry))) return null;
    const health = await fetchJson<{ ok: boolean; pid: number; identityVerified: boolean }>(
      `http://127.0.0.1:${entry.port}/api/health`, {}, timeout,
    );
    return health?.ok && health.pid === entry.pid && pidAlive(entry.pid) ? health : null;
  }

  // ── 连接列表（api-mock §1） ──

  async connections(): Promise<HubConnectionsResponse> {
    const registry = this.registry();
    const lastUsed = readLastUsed(this.deps.dataRoot);
    const cache = readIdentityCache(this.deps.dataRoot);
    const now = Date.now();
    const cards: HubConnectionCard[] = [];

    const credentialStateOf = (entry: {
      platform: string;
      host: string;
      account: string;
      candidateKey?: string;
    }): {
      credentialState: HubConnectionCard["credentialState"];
      credentialVerifiedAt: string | null;
    } => {
      // 槽位键：candidateKey 不可靠时按凭据目标格式重建（glab:<host>:token:<account> / gh:<host>:<account>）。
      const target =
        entry.candidateKey && !entry.candidateKey.includes("|")
          ? entry.candidateKey
          : entry.platform === "github"
            ? `gh:${entry.host}:${entry.account}`
            : `glab:${entry.host}:token:${entry.account}`;
      const hit = cache.slots?.[target];
      if (!hit) return { credentialState: "unknown", credentialVerifiedAt: null };
      return {
        credentialState:
          now - hit.verifiedAt < IDENTITY_CACHE_TTL_MS ? "cached-verified" : "cached-stale",
        credentialVerifiedAt: new Date(hit.verifiedAt).toISOString(),
      };
    };

    const seenDirs = new Set<string>();
    const running = await Promise.all(registry.backends.map(entry => this.owns(entry)));
    for (const [index, entry] of registry.backends.entries()) {
      if (!this.localDir(entry.dataDir))
        continue; // 只列身份目录下的后端（旧包遗留条目不算连接）
      seenDirs.add(resolve(entry.dataDir));
      const config = readJsonSafe<BackendConfig | null>(join(entry.dataDir, "backend.json"), null);
      const directOnly = this.isDirectOnly(config);
      const spawn = this.spawns.get(entry.backendId);
      const cred = credentialStateOf(entry);
      cards.push({
        connectionId: entry.backendId,
        platform: entry.platform,
        host: entry.host,
        identityId: entry.identityId,
        identityUsername: entry.identityUsername,
        credentialAccount: entry.account,
        running: spawn?.status === "starting" || running[index],
        lastUsed: lastUsed?.platform === entry.platform && lastUsed.host === entry.host &&
          lastUsed.identityId === entry.identityId && lastUsed.account === entry.account,
        autoEnter: false,
        credentialState: cred.credentialState,
        credentialVerifiedAt: cred.credentialVerifiedAt,
        directOnly,
        entry: directOnly && running[index] ? `http://127.0.0.1:${entry.port}/` : null,
        productVersion: entry.productVersion ?? null,
        starting: spawn?.status === "starting",
        localProjects: config ? readLocalProjects(entry.dataDir, config, entry.identityId) : [],
      });
    }

    // 身份目录里登记过但 registry 无条目的连接（上次认证失败被摘牌 / 登记后未起过）。
    const identitiesDir = identitiesDirPath(this.deps.dataRoot);
    if (lstatSync(identitiesDir, { throwIfNoEntry: false })?.isDirectory()) {
      for (const name of readdirSync(identitiesDir)) {
        const dataDir = join(identitiesDir, name);
        if (!this.localDir(dataDir) || seenDirs.has(resolve(dataDir))) continue;
        const config = readJsonSafe<BackendConfig | null>(join(dataDir, "backend.json"), null);
        if (!config?.backendId || !config.source?.baseUrl) continue;
        const host =
          config.source.platform === "github" ? "github.com" : new URL(config.source.baseUrl).host;
        const account = config.auth?.account ?? "";
        const identityId =
          config.auth?.expectedIdentity?.id != null
            ? String(config.auth.expectedIdentity.id)
            : (name.match(/-([^-/\\]+)$/)?.[1] ?? "");
        const cred = credentialStateOf({
          platform: config.source.platform,
          host,
          account,
        });
        cards.push({
          connectionId: config.backendId,
          platform: config.source.platform,
          host,
          identityId,
          identityUsername: config.auth?.expectedIdentity?.username ?? identityId,
          credentialAccount: account,
          running: false,
          lastUsed: lastUsed?.platform === config.source.platform && lastUsed.host === host &&
            lastUsed.identityId === identityId && lastUsed.account === account,
          autoEnter: false,
          credentialState: cred.credentialState,
          credentialVerifiedAt: cred.credentialVerifiedAt,
          directOnly: this.isDirectOnly(config),
          entry: null,
          productVersion: null,
          starting: false,
          localProjects: readLocalProjects(dataDir, config, identityId),
        });
      }
    }

    // autoEnter：上次使用优先；无 last-used 且恰一个已知连接时自动直入（C3 单候选直入）。
    let autoTarget: string | null = null;
    const lastUsedCard = cards.find((c) => c.lastUsed && !c.directOnly);
    if (lastUsedCard) autoTarget = lastUsedCard.connectionId;
    else if (cards.length === 1 && cards[0].credentialState !== "unknown" && !cards[0].directOnly)
      autoTarget = cards[0].connectionId;
    if (autoTarget) {
      const card = cards.find((c) => c.connectionId === autoTarget);
      if (card) card.autoEnter = true;
    }
    return { hubVersion: PRODUCT_VERSION, connections: cards };
  }

  // ── 启动编排（api-mock §2） ──

  start(connectionId: string, recovering = false) {
    const existing = this.launching.get(connectionId);
    if (existing) return existing;
    const guard = this.guards.get(connectionId);
    if (!recovering && guard?.state === "failed-awaiting-user") this.guards.delete(connectionId);
    const launch = this.launch(connectionId, recovering).finally(() => this.launching.delete(connectionId));
    this.launching.set(connectionId, launch);
    return launch;
  }

  private async launch(connectionId: string, recovering: boolean): Promise<
    | ({ ok: true } & HubStartResponse)
    | { ok: false; error: HubError }
  > {
    const resolved = this.resolveConnection(connectionId);
    if (!resolved.found)
      return {
        ok: false,
        error: hubError(404, "UNKNOWN_CONNECTION", "连接不在本机登记表"),
      };
    const { entry, config, dataDir: dir } = resolved;
    if (this.isDirectOnly(config))
      return {
        ok: false,
        error: hubError(409, "DIRECT_ONLY", "该连接非 hub 启动，请从卡片直连打开", {
          action: { label: "打开直连地址" },
        }),
      };
    this.refreshStop(entry);
    const guard = this.guards.get(connectionId);
    if (!recovering && guard?.state === "backing-off") {
      const previous = guard.previousExitedInstance;
      if (previous && pidAlive(previous.pid))
        return { ok: true, connectionId, status: "starting", entry: `/c/${connectionId}/` };
      if (pidAlive(readRuntime(dir)?.pid)) return this.directoryConflict(connectionId);
      // 用户显式重试且旧实例已退出：结束退避周期并立即拉起（同 userRetry 语义），新监督随 spawn 建立。
      this.guards.delete(connectionId);
    }
    const spawnState = this.spawns.get(connectionId);
    if (spawnState?.status === "starting")
      return { ok: true, connectionId, status: "starting", entry: `/c/${connectionId}/` };
    if (spawnState?.status === "stopping" && spawnState.pid && spawnState.error && !(await waitForExit(spawnState.pid)))
      return { ok: false, error: spawnState.error };
    if (spawnState?.status === "start-failed" && spawnState.error?.code === "STALE_BACKEND" &&
        pidAlive(spawnState.pid)) return { ok: false, error: spawnState.error };

    // 在跑且可代理：读盘上 trustProxy 段（同用户可读，界内成立），直接 ready。
    if (entry && pidAlive(entry.pid)) {
      const healthy = await this.backendHealthy(entry);
      if (healthy && entry.productVersion === PRODUCT_VERSION) {
        this.spawns.set(connectionId, {
          status: "ready",
          at: Date.now(),
          pid: entry.pid,
          port: entry.port,
          error: null,
        });
        this.supervise(connectionId, dir, entry);
        if (!recovering) await this.markLastUsed(connectionId, entry);
        return { ok: true, connectionId, status: "ready", entry: `/c/${connectionId}/` };
      }
      // 健康探测不能确认 PID 时，只等待退出，不向端口上的未知服务发送停机请求。
      const yielded = healthy ? await this.requestYield(entry) : await waitForExit(entry.pid);
      if (!yielded) {
        const error = hubError(
          409,
          "STALE_BACKEND",
          healthy ? `旧版本后端尚未退出（PID ${entry.pid}，端口 ${entry.port}），请在进程退出后重试。`
            : `无法确认原后端已退出（PID ${entry.pid}，端口 ${entry.port}），请稍后重试。若仍未恢复，请检查数据根目录下的 logs。`,
          { retryable: true },
        );
        this.spawns.set(connectionId, {
          status: "takeover-refused",
          at: Date.now(),
          pid: entry.pid,
          port: entry.port,
          error,
        });
        return { ok: false, error };
      }
    }

    // hub 现场 spawn：立即返回 starting（异步先进入，A-3），就绪/认证状态经 status 回填。
    const previousPort =
      (readJsonSafe<{ listen?: { port?: number } } | null>(join(dir, "backend.json"), null)?.listen
        ?.port as number | undefined) ?? entry?.port;
    const port = await this.pickPort(previousPort);
    if (this.shuttingDown) return { ok: false, error: hubError(503, "STOPPING", "Hub 正在退出") };
    const owner = await acquireDataDir(dir).catch(() => null);
    if (!owner) return this.directoryConflict(connectionId);
    let digest: string;
    try {
      if (this.shuttingDown) return { ok: false, error: hubError(503, "STOPPING", "Hub 正在退出") };
      const file = join(dir, "backend.json");
      const current = readJsonSafe<BackendConfig | null>(file, null);
      if (current?.backendId !== connectionId || !current.trustProxy?.proxyToken) return this.directoryConflict(connectionId);
      writeJsonAtomic(file, { ...current, trustProxy: { proxyToken: randomBytes(32).toString("base64url") } });
      digest = configDigest(dir);
    } finally {
      await owner.release();
    }
    const child = spawn(
      process.execPath,
      [
        this.deps.serverEntry,
        "--data-dir",
        dir,
        "--port",
        String(port),
        "--web-root",
        join(this.deps.packageRoot, "web"),
      ],
      { cwd: this.deps.dataRoot, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, detached: true,
        env: { ...process.env, WAYFINDER_START_CONFIG_SHA256: digest } },
    );
    child.unref();
    const pid = child.pid ?? null;
    this.spawns.set(connectionId, {
      status: "starting",
      at: Date.now(),
      pid,
      port,
      error: null,
    });
    this.deps.log("info", `spawn backend connection=${connectionId} pid=${pid} port=${port}`);
    child.on("error", () => this.deps.log("error", "backend spawn error", { connectionId }));
    if (pid) {
      this.pendingOwnership.add(pid);
      child.once("message", message => {
        if (message === "directory-conflict" && this.spawns.get(connectionId)?.pid === pid)
          this.directoryConflict(connectionId);
      });
      child.once("disconnect", () => this.pendingOwnership.delete(pid));
      this.supervise(connectionId, dir, { pid, port });
    }
    void this.watchStartup({ connectionId, dataDir: dir, port, pid, entry, recovering });
    return {
      ok: true,
      connectionId,
      status: "starting",
      spawned: true,
      entry: `/c/${connectionId}/`,
    };
  }

  private async watchStartup(params: {
    connectionId: string;
    dataDir: string;
    port: number;
    pid: number | null;
    entry: RegistryEntry | null;
    recovering: boolean;
  }): Promise<void> {
    const { connectionId, dataDir, port, pid, entry, recovering } = params;
    const initial = this.spawns.get(connectionId);
    const stillStarting = () => this.spawns.get(connectionId) === initial && pidAlive(pid);
    try {
      let healthyPid: number | null = null;
      for (let i = 0; i < 120; i += 1) {
        if (!stillStarting()) return;
        const health = pid && await this.backendHealthy({ backendId: connectionId, dataDir, pid, port }, 1500);
        if (health) {
          healthyPid = health.pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!stillStarting()) return;
      if (healthyPid == null) {
        this.spawns.set(connectionId, {
          status: "start-failed",
          at: Date.now(),
          pid,
          port,
          error: hubError(502, "BACKEND_UNREACHABLE", "后端未在时限内就绪；死因见数据根 logs\\", {
            retryable: true,
          }),
        });
        return;
      }
      const config = readJsonSafe<BackendConfig | null>(join(dataDir, "backend.json"), null);
      // 等认证终态（auth.status 离开 unknown）。
      let info: BackendAuthInfo | null = null;
      for (let i = 0; i < 160; i += 1) {
        if (!stillStarting()) return;
        info = await fetchJson<BackendAuthInfo>(`http://127.0.0.1:${port}/api/backend`, {}, 2000);
        if (info?.auth?.status && info.auth.status !== "unknown") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!stillStarting()) return;
      const identityId = info?.identity?.id != null ? String(info.identity.id) : null;
      if (info?.auth?.status !== "ready" || identityId == null) {
        const authError = info?.auth?.error;
        // G4：不静默换身份——关掉刚起的后端（本机接口），registry 摘牌；身份目录与项目数据保留。
        const guard = this.guards.get(connectionId);
        if (guard?.activeInstance?.pid === healthyPid) {
          this.guards.delete(connectionId);
          await guard.userStop();
        }
        if (!(await this.requestYield({ pid: healthyPid, port, backendId: connectionId, dataDir }))) {
          const error = hubError(409, "STALE_BACKEND",
            `认证失败的后端尚未退出（pid ${healthyPid}），请在进程退出后重试。`, { retryable: true });
          this.spawns.set(connectionId, { status: "start-failed", at: Date.now(), pid, port, error });
          return;
        }
        await updateRegistry(this.deps.dataRoot, (registry) => ({
          ...registry,
          backends: registry.backends.filter((b) => b.pid !== healthyPid || b.port !== port),
        }));
        const error = hubError(
          200,
          authError?.code ?? "CREDENTIAL_REJECTED",
          authError?.message ?? `${config?.auth?.host ?? "凭据"} 凭据已失效或不在本机`,
          {
            retryable: true,
            action: {
              label:
                config?.source?.platform === "github"
                  ? "gh auth login"
                  : `glab auth login --hostname ${config?.auth?.host ?? ""}`,
            },
          },
        );
        this.spawns.set(connectionId, {
          status: "auth-failed",
          at: Date.now(),
          pid: healthyPid,
          port,
          error,
        });
        this.deps.log("warn", `auth-failed connection=${connectionId}: ${error.message}`);
        return;
      }
      // 就绪：登记（复用/替换同 dataDir 条目）+ last-used。
      const newEntry: RegistryEntry = {
        candidateKey:
          entry?.candidateKey ??
          `${config?.source?.platform ?? "gitlab"}|${config?.auth?.host ?? ""}|${config?.auth?.account ?? ""}`,
        backendId: connectionId,
        platform: config?.source?.platform ?? entry?.platform ?? "gitlab",
        host: config?.auth?.host ?? entry?.host ?? "",
        account: config?.auth?.account ?? entry?.account ?? "",
        identityId,
        identityUsername: info.identity!.username ?? entry?.identityUsername ?? identityId,
        pid: healthyPid,
        port,
        dataDir,
        packageDir: this.deps.packageRoot,
        productVersion: PRODUCT_VERSION,
        createdAt: entry?.createdAt ?? new Date().toISOString(),
      };
      await registerBackendEntry(this.deps.dataRoot, newEntry);
      if (!stillStarting()) return;
      this.spawns.set(connectionId, {
        status: "ready",
        at: Date.now(),
        pid: healthyPid,
        port,
        error: null,
      });
      if (!recovering) await this.markLastUsed(connectionId, newEntry);
      this.deps.log(
        "info",
        `connection ready connection=${connectionId} pid=${healthyPid} port=${port}`,
      );
    } catch (error) {
      if (!stillStarting()) return;
      this.spawns.set(connectionId, {
        status: "start-failed",
        at: Date.now(),
        pid,
        port,
        error: hubError(
          502,
          "UPSTREAM_UNAVAILABLE",
          `启动观察异常：${(error as Error)?.message ?? error}`,
          {
            retryable: true,
          },
        ),
      });
    }
  }

  private async markLastUsed(connectionId: string, entry: RegistryEntry): Promise<void> {
    const config = readJsonSafe<BackendConfig | null>(join(entry.dataDir, "backend.json"), null);
    const slotTarget =
      entry.platform === "github"
        ? `gh:${entry.host}:${entry.account}`
        : `glab:${entry.host}:token:${entry.account}`;
    writeLastUsedEntry(this.deps.dataRoot, {
      platform: (config?.source?.platform ?? "gitlab") as "gitlab" | "github",
      host: entry.host,
      account: entry.account,
      slotTarget,
      identityId: entry.identityId,
      identityUsername: entry.identityUsername,
    });
  }

  /** 请求一个在跑后端让位：POST /api/backend/shutdown，等 ≤3s；true=已让位。 */
  private async requestYield(entry: BackendTarget): Promise<boolean> {
    if (!pidAlive(entry.pid)) return true;
    if (!(await this.backendHealthy(entry)) || !(await this.owns(entry))) return !pidAlive(entry.pid);
    await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
    return waitForExit(entry.pid);
  }

  private pickPort(preferred = 0): Promise<number> {
    // 出站连接也可能占用旧端口。实际绑定回环地址失败时，改由系统分配一次。
    return new Promise((resolvePort, reject) => {
      const probe = net.createServer();
      probe.once("error", error => {
        if (preferred) resolvePort(this.pickPort());
        else reject(error);
      });
      probe.listen(preferred, "127.0.0.1", () => {
        const port = (probe.address() as { port: number }).port;
        probe.close(() => resolvePort(port));
      });
    });
  }

  /** 供反代读取某连接当前的代理 token。 */
  proxyTokenOf(target: BackendTarget): string | null {
    const { entry, dataDir, config } = this.resolveConnection(target.backendId);
    const current = entry ?? this.spawns.get(target.backendId);
    if (current?.pid !== target.pid || current.port !== target.port || dataDir !== target.dataDir ||
        config?.backendId !== target.backendId || !pidAlive(target.pid)) return null;
    return config.trustProxy?.proxyToken ?? null;
  }

  /** 反代目标（registry 条目优先，内存 spawn 次之）；附数据目录供死因摘要读取 runtime.json。 */
  proxyTargetOf(backendId: string): BackendTarget | null {
    const { entry, dataDir } = this.resolveConnection(backendId);
    if (entry) return entry;
    const spawn = this.spawns.get(backendId);
    return spawn?.port && spawn.pid && dataDir ? { backendId, pid: spawn.pid, port: spawn.port, dataDir } : null;
  }

  /** 是否允许代理该连接（K13：只代理 backend.json 带 trustProxy 的后端）。 */
  isProxiable(connectionId: string): boolean {
    const { config } = this.resolveConnection(connectionId);
    return !this.isDirectOnly(config);
  }

  // ── 终态查询（api-mock §2c） ──

  async statusOf(connectionId: string): Promise<
    | {
        ok: true;
        connectionId: string;
        status: SpawnStatus;
        identityVerified?: boolean;
        error?: HubError;
      }
    | { ok: false; error: HubError }
  > {
    const resolved = this.resolveConnection(connectionId);
    if (!resolved.found)
      return { ok: false, error: hubError(404, "UNKNOWN_CONNECTION", "连接不在本机登记表") };
    const { entry } = resolved;
    this.refreshStop(entry);
    const spawn = this.spawnStateOf(connectionId);
    if (spawn && spawn.status !== "ready") {
      if (spawn.status === "starting") return { ok: true, connectionId, status: "starting" };
      return { ok: true, connectionId, status: spawn.status, error: spawn.error ?? undefined };
    }
    const worker = spawn ?? entry;
    if (worker?.port && worker.pid && pidAlive(worker.pid)) {
      const health = await this.backendHealthy({
        backendId: connectionId, dataDir: resolved.dataDir, pid: worker.pid, port: worker.port,
      }, 1500);
      if (health)
        return { ok: true, connectionId, status: "ready", identityVerified: health.identityVerified === true };
      if (pidAlive(worker.pid)) {
        this.refreshStop(entry);
        const pending = this.spawnStateOf(connectionId);
        if (pending?.status === "stopping")
          return { ok: true, connectionId, status: "stopping", error: pending.error ?? undefined };
        return { ok: true, connectionId, status: "start-failed",
          error: hubError(503, "BACKEND_UNREACHABLE", "后端暂时无响应，请稍后重试。", { retryable: true }) };
      }
    }
    return { ok: true, connectionId, status: "stopped" };
  }

  async detect(
    origin: string,
  ): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; error: HubError }> {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return {
        ok: false,
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://gitlab.example.com"),
      };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return {
        ok: false,
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://gitlab.example.com"),
      };
    const host = url.host;
    const slots = await listCredentialSlots();
    if (!slots.ok)
      return {
        ok: false,
        error: hubError(500, "CREDENTIAL_STORE_UNAVAILABLE", "本机凭据管理器不可读", {
          retryable: true,
        }),
      };
    const cache = readIdentityCache(this.deps.dataRoot);
    const verifiedFromCache = (target: string): "fresh" | "stale" | "none" => {
      const hit = cache.slots?.[target];
      if (!hit) return "none";
      return Date.now() - hit.verifiedAt < IDENTITY_CACHE_TTL_MS ? "fresh" : "stale";
    };
    const toPayload = (slot: CredentialSlot) => ({
      sourceKind: slot.sourceKind,
      account: slot.account,
      slotTarget: slot.target,
      verifiedFromCache: verifiedFromCache(slot.target),
    });

    if (host === "github.com" || host === "www.github.com") {
      const gh = slots.slots.filter(
        (s) => s.sourceKind === "windows-gh" && s.host === "github.com",
      );
      if (gh.length)
        return { ok: true, payload: { origin, credentialsFound: true, slots: gh.map(toPayload), next: "start" } };
      return {
        ok: true,
        payload: {
          origin,
          credentialsFound: false,
          slots: [],
          next: "login",
          loginHint: { tool: "gh", command: "gh auth login" },
        },
      };
    }
    const glab = slots.slots.filter((s) => s.sourceKind === "windows-glab" && s.host === host);
    if (glab.length)
      return { ok: true, payload: { origin, credentialsFound: true, slots: glab.map(toPayload), next: "start" } };
    const ghHere = slots.slots.filter((s) => s.sourceKind === "windows-gh" && s.host === host);
    if (ghHere.length)
      return {
        ok: true,
        payload: {
          origin,
          credentialsFound: false,
          slots: [],
          next: "unsupported",
          loginHint: null,
          note: "gh 格式凭据仅支持 github.com（GHES 不在本期范围）",
        },
      };
    return {
      ok: true,
      payload: {
        origin,
        credentialsFound: false,
        slots: [],
        next: "login",
        loginHint: { tool: "glab", command: `glab auth login --hostname ${host}` },
      },
    };
  }

  // ── 登记添加的连接（api-mock §4，服务端绑定 P0-1） ──

  async register(
    origin: string,
    slotTarget: string,
  ): Promise<
    | { ok: true; connectionId: string; start: Awaited<ReturnType<ConnectionManager["start"]>> }
    | { ok: false; error: HubError }
  > {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return {
        ok: false,
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://gitlab.example.com"),
      };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return {
        ok: false,
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://gitlab.example.com"),
      };
    const host = url.host;
    const platform: "gitlab" | "github" =
      host === "github.com" || host === "www.github.com" ? "github" : "gitlab";

    // P0-1 服务端绑定：slotTarget 必须命中本次 detect 结果集且 host 与 origin 精确相等；
    // baseUrl/apiBase 一律由 hub 派生，拒绝任何客户端自报的上游地址字段。
    const slots = await listCredentialSlots();
    if (!slots.ok)
      return {
        ok: false,
        error: hubError(500, "CREDENTIAL_STORE_UNAVAILABLE", "本机凭据管理器不可读", {
          retryable: true,
        }),
      };
    const slot = slots.slots.find(
      (s) =>
        s.target === slotTarget &&
        s.host === host &&
        s.sourceKind === (platform === "github" ? "windows-gh" : "windows-glab"),
    );
    if (!slot)
      return { ok: false, error: hubError(400, "SLOT_ORIGIN_MISMATCH", "凭据槽与实例地址不匹配") };

    const normalizedOrigin = `${url.protocol}//${url.host}`;
    let baseUrl: string;
    let apiBase: string | undefined;
    if (platform === "github") {
      baseUrl = "https://github.com";
      apiBase = "https://api.github.com/";
    } else {
      const cached = cachedOrigin(this.deps.dataRoot, host);
      baseUrl = cached?.baseUrl ?? normalizedOrigin;
      apiBase = cached?.apiBase ?? `${normalizedOrigin}/api/v4/`;
    }

    // 身份 id（目录键，K5）：缓存优先；未验证过的槽经一次性 probe 子进程（后端代码做单次 /user，G5）。
    const cache = readIdentityCache(this.deps.dataRoot);
    let identity = cache.slots?.[slotTarget]?.identity ?? null;
    let verifiedNow = false;
    if (!identity) {
      const probed = await this.probeIdentity({
        slotTarget,
        apiBase: apiBase ?? `${normalizedOrigin}/api/v4/`,
      });
      if ("error" in probed) return { ok: false, error: probed.error };
      identity = probed.identity;
      verifiedNow = true;
    }
    const conflict = { ok: false as const, error: hubError(409, "STALE_BACKEND",
      "无法确认连接归属，请检查原后端。", { retryable: true }) };
    const parent = identitiesDirPath(this.deps.dataRoot);
    mkdirSync(parent, { recursive: true });
    if (!lstatSync(parent).isDirectory()) return conflict;
    const primary = identityDirName(platform, host, identity.id);
    const primaryDir = join(parent, primary);
    if (existsSync(primaryDir) && !this.localDir(primaryDir)) return conflict;
    const bound = readJsonSafe<BackendConfig | null>(join(primaryDir, "backend.json"), null);
    // 保留首个凭据的旧目录；同主体新增凭据槽必须获得独立的绑定、验证器和操作日志。
    const dirName = bound && (bound.auth?.account !== slot.account || bound.auth?.adapter !== slot.sourceKind)
      ? primary + "-slot-" + createHash("sha256").update(slotTarget).digest("hex").slice(0, 20)
      : primary;
    const dataDir = join(parent, dirName);
    mkdirSync(dataDir, { recursive: true });
    const file = join(dataDir, "backend.json");
    const backendId = `wayfinder-graph-${dirName}`;
    const identityId = String(identity.id);
    if (!this.localDir(dataDir)) return conflict;
    const existing = readJsonSafe<BackendConfig | null>(file, null);
    if (!existing && existsSync(file)) return conflict;
    const entry = this.registry().backends.find(b => b.backendId === backendId);
    if (entry && (entry.dataDir !== dataDir || entry.platform !== platform || entry.host !== host ||
        entry.account !== slot.account || entry.identityId !== identityId)) return conflict;
    if (existing && (existing.backendId !== backendId || existing.source?.platform !== platform ||
        existing.source.baseUrl !== baseUrl || canonicalApiBase(existing) !== apiBase ||
        existing.auth?.host !== host || existing.auth.adapter !== slot.sourceKind ||
        existing.auth.account !== slot.account || String(existing.auth.expectedIdentity?.id) !== identityId))
      return conflict;

    if (entry && pidAlive(entry.pid)) {
      const ownsInstance = () => {
        const hub = readHubRuntime(this.deps.dataRoot);
        if (hub?.phase !== "ready" || hub.pid !== process.pid || hub.productVersion !== PRODUCT_VERSION) return false;
        const active = this.guards.get(backendId)?.activeInstance;
        const runtime = readRuntime(dataDir);
        const current = this.registry().backends.find(b => b.backendId === backendId);
        return current?.pid === entry.pid && current.port === entry.port && current.dataDir === dataDir &&
          current.identityId === identityId && current.account === slot.account && current.host === host &&
          current.platform === platform && current.productVersion === PRODUCT_VERSION &&
          !this.shuttingDown && active?.pid === entry.pid && active.port === entry.port &&
          runtime?.backendId === backendId && runtime.pid === entry.pid && runtime.port === entry.port &&
          !runtime.shutdownRequestedAt && !runtime.exitedAt;
      };
      if (!existing?.trustProxy?.proxyToken ||
          !ownsInstance() || !(await this.backendHealthy(entry))) return conflict;
      const api = `http://127.0.0.1:${entry.port}/api/`;
      const info = await fetchJson<BackendInfo>(api + "backend");
      if (info?.backendId !== backendId || info.source?.platform !== platform || info.source.baseUrl !== baseUrl ||
          info.source.apiBase !== apiBase || info.auth?.account !== slot.account ||
          info.auth.provider !== slot.sourceKind || String(info.auth.expectedIdentity?.id) !== identityId ||
          String(info.identity?.id) !== identityId || !ownsInstance()) return conflict;
      const checked = await fetchJson<BackendAuthInfo & { error?: { code: string } }>(
        api + "auth/check", { method: "POST" }, 3000);
      if (checked?.error) return { ok: false, error: hubError(409, checked.error.code, "凭据核验失败") };
      if (checked?.auth?.status !== "ready" || String(checked.identity?.id) !== identityId ||
          !ownsInstance() || !pidAlive(entry.pid)) return conflict;
      await this.markLastUsed(backendId, entry);
      return { ok: true, connectionId: backendId,
        start: { ok: true, connectionId: backendId, status: "ready", entry: `/c/${backendId}/` } };
    }

    if (!existing?.trustProxy?.proxyToken) {
      const owner = await acquireDataDir(dataDir).catch(() => null);
      if (!owner) return conflict;
      try {
        if (existing ? JSON.stringify(readJsonSafe(file, null)) !== JSON.stringify(existing) : existsSync(file))
          return conflict;
        writeJsonAtomic(file, {
          ...existing,
          schemaVersion: 2,
          backendId,
          source: { platform, baseUrl, apiBase },
          auth: {
            adapter: slot.sourceKind,
            host,
            account: slot.account,
            expectedIdentity: existing?.auth.expectedIdentity ?? { id: identity.id, username: identity.username },
          },
          listen: { host: "127.0.0.1", port: existing?.listen?.port ?? 0 },
          trustProxy: { proxyToken: randomBytes(32).toString("base64url") },
        });
      } finally {
        await owner.release();
      }
    }
    if (verifiedNow) {
      const updated = readIdentityCache(this.deps.dataRoot);
      updated.slots ??= {};
      updated.slots[slotTarget] = {
        identity,
        apiBase,
        baseUrl,
        verifiedAt: Date.now(),
      };
      writeIdentityCache(this.deps.dataRoot, updated);
    }
    const start = await this.start(backendId);
    if (!start.ok) return { ok: false, error: start.error };
    return { ok: true, connectionId: backendId, start };
  }

  private async probeIdentity(params: {
    slotTarget: string;
    apiBase: string;
  }): Promise<
    | { identity: { id: number | string; username: string; name: string | null } }
    | { error: HubError }
  > {
    const { slotTarget, apiBase } = params;
    const child = spawn(
      process.execPath,
      [
        this.deps.serverEntry,
        "--probe-identity",
        "--slot-target",
        slotTarget,
        "--api-base",
        apiBase,
      ],
      { cwd: this.deps.dataRoot, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    const code: number | null = await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        child.kill();
        resolveExit(-1);
      }, 25000);
      child.on("exit", (c) => {
        clearTimeout(timer);
        resolveExit(c ?? -1);
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolveExit(-1);
      });
    });
    const marker = out.lastIndexOf("__PROBE__");
    const payload = marker >= 0 ? out.slice(marker + "__PROBE__".length).trim() : "";
    try {
      const parsed = JSON.parse(payload) as {
        identity?: { id: number | string; username: string; name: string | null };
        error?: { kind?: string; message?: string };
      };
      // __PROBE__ 行是结果协议本体：identity 已核验即成功，退出码只作旁证。
      // node/Windows 上 fetch keep-alive 句柄未收完即退出会触发 libuv 断言崩溃
      //（真实网络必现、回环 mock 不现）——以退出码否决已核验结果会把可达误判为 unreachable。
      if (parsed.identity) return { identity: parsed.identity };
      const kind = parsed.error?.kind ?? "unreachable";
      if (kind === "rejected" || kind === "auth")
        return {
          error: hubError(400, "CREDENTIAL_REJECTED", `凭据已失效（${slotTarget}）`, {
            retryable: true,
            action: {
              label: `glab auth login --hostname ${parseCredentialTarget(slotTarget)?.host ?? ""}`,
            },
          }),
        };
      return {
        error: hubError(
          502,
          "UPSTREAM_UNAVAILABLE",
          `无法验证身份（${kind}）：${parsed.error?.message ?? ""}`,
          {
            retryable: true,
          },
        ),
      };
    } catch {
      return {
        error: hubError(502, "UPSTREAM_UNAVAILABLE", `身份探测失败（exit ${code}）`, {
          retryable: true,
        }),
      };
    }
  }

  // ── hub 让位/停止（api-mock §8） ──

  /** 请求全部已登记在跑后端让位并停止 hub。返回 {stopping, refused}；调用方随后退出 hub 进程。 */
  async shutdownAll(): Promise<{
    stopping: string[];
    refused: { backendId: string; pid: number; port: number }[];
  }> {
    this.shuttingDown = true;
    const registry = this.registry();
    const targets = new Map<string, BackendTarget>(registry.backends.map(entry => [entry.backendId, entry]));
    for (const [backendId, state] of this.spawns) {
      if ((state.status === "starting" || state.status === "stopping" || state.error?.code === "STALE_BACKEND" && state.status === "start-failed") &&
          state.pid && state.port) {
        const { dataDir } = this.resolveConnection(backendId);
        if (dataDir) targets.set(backendId, { backendId, dataDir, pid: state.pid, port: state.port });
      }
    }
    const stopping: string[] = [];
    const refused: { backendId: string; pid: number; port: number }[] = [];
    await Promise.all(
      [...targets.values()]
        .filter((entry) => pidAlive(entry.pid))
        .map(async (entry) => {
          if (this.spawns.get(entry.backendId)?.status === "starting") {
            const deadline = Date.now() + 2000;
            while (Date.now() < deadline && pidAlive(entry.pid) && !(await this.backendHealthy(entry)))
              await new Promise(resolve => setTimeout(resolve, 50));
          }
          const yielded = this.spawns.get(entry.backendId)?.status === "stopping"
            ? await waitForExit(entry.pid) : await this.requestYield(entry);
          if (yielded) stopping.push(entry.backendId);
          else refused.push({ backendId: entry.backendId, pid: entry.pid, port: entry.port });
        }),
    );
    return { stopping, refused };
  }

  spawnStateOf(connectionId: string): SpawnState | null {
    const state = this.spawns.get(connectionId);
    if (state?.status === "stopping" && !pidAlive(state.pid))
      return { ...state, status: "stopped", error: null };
    return state ?? null;
  }

  /** 探测某端口上的 hub（A9/A10 定序：读 hub.json → 识别占用者）。 */
  static async probeHub(port: number): Promise<{
    healthy: boolean;
    sameVersion: boolean;
    pid: number | null;
    productVersion: string | null;
  }> {
    const health = await fetchJson<HubHealthResponse>(
      `http://127.0.0.1:${port}/api/hub/health`,
      {},
      1500,
    );
    if (!health?.ok) return { healthy: false, sameVersion: false, pid: null, productVersion: null };
    return {
      healthy: true,
      sameVersion: health.productVersion === PRODUCT_VERSION,
      pid: health.pid,
      productVersion: health.productVersion,
    };
  }

  static async requestHubYield(port: number): Promise<boolean> {
    const result = await fetchJson<HubShutdownResponse>(
      `http://127.0.0.1:${port}/api/hub/shutdown`,
      { method: "POST" },
      3500,
    ).catch(() => null);
    if (!result) return false;
    // 等旧 hub 进程退出（≤3s）。
    for (let i = 0; i < 100; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      const probe = await ConnectionManager.probeHub(port);
      if (!probe.healthy) return true;
    }
    return false;
  }
}
