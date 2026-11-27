// hub 连接管理：连接列表、启动编排（接管协议上移 hub）、本地凭据检测（零上游）、登记（P0-1 服务端绑定）。
// hub 零上游请求（C4）：不枚举验证、不打 /user；身份验证始终由选定后 spawn 的后端完成（G5）。
// 未验证身份的首次登记经一次性 probe 子进程（后端代码）做单次 /user，hub 进程自身仍零上游。
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { listCredentialSlots, parseCredentialTarget } from "../../server/lib/credentials.ts";
import type { CredentialSlot } from "../../server/lib/credentials.ts";
import { PRODUCT_VERSION } from "../../server/lib/product.ts";
import { pidAlive } from "../../server/lib/runtime.ts";
import {
  cachedOrigin,
  identityDirName,
  identitiesDirPath,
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
import type { HubConnectionCard, HubConnectionsResponse } from "../../shared/types.ts";

export type SpawnStatus =
  | "starting"
  | "ready"
  | "auth-failed"
  | "takeover-refused"
  | "start-failed"
  | "stopped";

interface BackendAuthInfo {
  identity?: { id?: number | string; username?: string } | null;
  auth?: {
    status?: string;
    error?: { code?: string; message?: string; action?: { label?: string } | null } | null;
  };
}

interface SpawnState {
  status: SpawnStatus;
  at: number;
  pid: number | null;
  port: number | null;
  error: HubError | null;
}

const IDENTITY_CACHE_TTL_MS = 60_000;

function readJsonSafe<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000,
): Promise<T | null> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolveFree) => {
    const probe = net.connect({ port, host: "127.0.0.1" });
    probe.once("connect", () => {
      probe.destroy();
      resolveFree(false);
    });
    probe.once("error", () => resolveFree(true));
    setTimeout(() => {
      probe.destroy();
      resolveFree(false);
    }, 1200).unref?.();
  });
}

interface ConstructorDeps {
  dataRoot: string;
  packageRoot: string;
  serverEntry: string;
  log: (level: "info" | "warn" | "error", message: string, extra?: unknown) => void;
}

export class ConnectionManager {
  private spawns = new Map<string, SpawnState>();

  private deps: {
    dataRoot: string;
    packageRoot: string;
    serverEntry: string;
    log: (level: "info" | "warn" | "error", message: string, extra?: unknown) => void;
  };

  constructor(deps: ConstructorDeps) {
    this.deps = deps;
  }

  // ── registry / 身份目录 ──

  private registry(): Registry {
    return readRegistry(this.deps.dataRoot);
  }

  /** connectionId（= backendId）解析：registry 条目优先，身份目录扫描兜底（登记后未起过/上次认证失败）。 */
  private resolveConnection(connectionId: string): {
    entry: RegistryEntry | null;
    config: BackendConfig | null;
    dataDir: string | null;
  } {
    const identitiesDir = identitiesDirPath(this.deps.dataRoot);
    const entry = this.registry().backends.find((b) => b.backendId === connectionId) ?? null;
    if (entry) {
      const config = readJsonSafe<BackendConfig | null>(join(entry.dataDir, "backend.json"), null);
      return { entry, config, dataDir: entry.dataDir };
    }
    if (!existsSync(identitiesDir)) return { entry: null, config: null, dataDir: null };
    for (const name of readdirSync(identitiesDir)) {
      const dataDir = join(identitiesDir, name);
      const config = readJsonSafe<BackendConfig | null>(join(dataDir, "backend.json"), null);
      if (config?.backendId === connectionId) return { entry: null, config, dataDir };
    }
    return { entry: null, config: null, dataDir: null };
  }

  /** 直连模式判定（P0-2/K13）：backend.json 无 trustProxy 段 = 非 hub 自启，hub 不代理不重启。 */
  private isDirectOnly(config: BackendConfig | null): boolean {
    return !config?.trustProxy?.proxyToken;
  }

  private backendHealthy(entry: { pid: number; port: number }): Promise<boolean> {
    if (!pidAlive(entry.pid)) return Promise.resolve(false);
    return fetchJson<{ ok: boolean; pid: number }>(
      `http://127.0.0.1:${entry.port}/api/health`,
    ).then((health) => Boolean(health?.ok && health.pid === entry.pid));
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
    for (const entry of registry.backends) {
      if (entry.dataDir && dirname(entry.dataDir) !== identitiesDirPath(this.deps.dataRoot))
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
        running: spawn?.status === "starting" || pidAlive(entry.pid),
        lastUsed: Boolean(
          lastUsed &&
          identityDirName(lastUsed.platform, lastUsed.host, lastUsed.identityId) ===
            entry.dataDir.split(/[\\/]/).pop(),
        ),
        autoEnter: false,
        credentialState: cred.credentialState,
        credentialVerifiedAt: cred.credentialVerifiedAt,
        directOnly,
        entry: directOnly ? `http://127.0.0.1:${entry.port}/` : null,
        productVersion: entry.productVersion ?? null,
        starting: spawn?.status === "starting",
      });
    }

    // 身份目录里登记过但 registry 无条目的连接（上次认证失败被摘牌 / 登记后未起过）。
    const identitiesDir = identitiesDirPath(this.deps.dataRoot);
    if (existsSync(identitiesDir)) {
      for (const name of readdirSync(identitiesDir)) {
        const dataDir = join(identitiesDir, name);
        if (seenDirs.has(resolve(dataDir))) continue;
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
          running: false,
          lastUsed: Boolean(
            lastUsed &&
            identityDirName(lastUsed.platform, lastUsed.host, lastUsed.identityId) === name,
          ),
          autoEnter: false,
          credentialState: cred.credentialState,
          credentialVerifiedAt: cred.credentialVerifiedAt,
          directOnly: this.isDirectOnly(config),
          entry: null,
          productVersion: null,
          starting: false,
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

  async start(connectionId: string): Promise<
    | {
        ok: true;
        connectionId: string;
        status: "ready" | "starting";
        spawned?: boolean;
        entry: string;
      }
    | { ok: false; error: HubError }
  > {
    const { entry, config, dataDir } = this.resolveConnection(connectionId);
    if (!entry && !config)
      return {
        ok: false,
        error: hubError(404, "UNKNOWN_CONNECTION", "连接不在本机登记表"),
      };
    if (this.isDirectOnly(config))
      return {
        ok: false,
        error: hubError(409, "DIRECT_ONLY", "该连接非 hub 启动，请从卡片直连打开", {
          action: { label: "打开直连地址" },
        }),
      };
    const dir = dataDir!;
    const spawnState = this.spawns.get(connectionId);
    if (spawnState?.status === "starting")
      return { ok: true, connectionId, status: "starting", entry: `/c/${connectionId}/` };

    // 在跑且可代理：读盘上 trustProxy 段（同用户可读，界内成立），直接 ready。
    if (entry && (await this.backendHealthy(entry))) {
      if (entry.productVersion === PRODUCT_VERSION) {
        this.spawns.set(connectionId, {
          status: "ready",
          at: Date.now(),
          pid: entry.pid,
          port: entry.port,
          error: null,
        });
        await this.markLastUsed(connectionId, entry);
        return { ok: true, connectionId, status: "ready", entry: `/c/${connectionId}/` };
      }
      // 版本接管（A9 同款）：不同版本的健康后端 → 请求让位（等 ≤3s 不强杀，报 PID）。
      const yielded = await this.requestYield(entry);
      if (!yielded) {
        const error = hubError(
          409,
          "STALE_BACKEND",
          `同身份旧版本后端未响应让位（pid ${entry.pid} 端口 ${entry.port}）`,
          { retryable: true, action: { label: `taskkill /PID ${entry.pid}` } },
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
    } else if (entry && pidAlive(entry.pid)) {
      // 僵死（pid 活着但 health 不符）：请求让位，不让位则报 PID 不强杀。
      const yielded = await this.requestYield(entry);
      if (!yielded) {
        const error = hubError(
          409,
          "STALE_BACKEND",
          `同身份旧后端未响应让位（pid ${entry.pid} 端口 ${entry.port}）`,
          { retryable: true, action: { label: `taskkill /PID ${entry.pid}` } },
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
    // per 启动新代理 token（api-mock §5：每次启动生成新值、覆盖旧值、旧值即刻失效；CSPRNG ≥128bit）。
    const proxyToken = randomBytes(32).toString("base64url");
    this.stampTrustProxy(dir, proxyToken);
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
      { cwd: this.deps.dataRoot, stdio: "ignore", windowsHide: true, detached: true },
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
    void this.watchStartup(connectionId, dir, port, pid, entry);
    return {
      ok: true,
      connectionId,
      status: "starting",
      spawned: true,
      entry: `/c/${connectionId}/`,
    };
  }

  /** 启动观察器：health 就绪 → 等认证终态 → ready（更新 registry/last-used）或 auth-failed（G4：关掉刚起的后端并摘牌）。 */
  private async watchStartup(
    connectionId: string,
    dataDir: string,
    port: number,
    pid: number | null,
    entry: RegistryEntry | null,
  ): Promise<void> {
    try {
      let healthyPid: number | null = null;
      for (let i = 0; i < 120; i += 1) {
        const health = await fetchJson<{ ok: boolean; pid: number }>(
          `http://127.0.0.1:${port}/api/health`,
          {},
          1500,
        );
        if (health?.ok) {
          healthyPid = health.pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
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
        info = await fetchJson<BackendAuthInfo>(`http://127.0.0.1:${port}/api/backend`, {}, 2000);
        if (info?.auth?.status && info.auth.status !== "unknown") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      const identityId = info?.identity?.id != null ? String(info.identity.id) : null;
      if (info?.auth?.status !== "ready" || identityId == null) {
        const authError = info?.auth?.error;
        // G4：不静默换身份——关掉刚起的后端（本机接口），registry 摘牌；身份目录与项目数据保留。
        await fetch(`http://127.0.0.1:${port}/api/backend/shutdown`, { method: "POST" }).catch(
          () => {},
        );
        await updateRegistry(this.deps.dataRoot, (registry) => ({
          ...registry,
          backends: registry.backends.filter((b) => b.port !== port),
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
      this.spawns.set(connectionId, {
        status: "ready",
        at: Date.now(),
        pid: healthyPid,
        port,
        error: null,
      });
      await this.markLastUsed(connectionId, newEntry);
      this.deps.log(
        "info",
        `connection ready connection=${connectionId} pid=${healthyPid} port=${port}`,
      );
    } catch (error) {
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
  private async requestYield(entry: { pid: number; port: number }): Promise<boolean> {
    await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
    for (let i = 0; i < 100; i += 1) {
      if (!pidAlive(entry.pid)) return true;
      await new Promise((r) => setTimeout(r, 30));
    }
    return !pidAlive(entry.pid);
  }

  private async pickPort(preferred: number | undefined): Promise<number> {
    if (preferred && (await portIsFree(preferred))) return preferred;
    return new Promise((resolvePort) => {
      const probe = net.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const port = (probe.address() as { port: number }).port;
        probe.close(() => resolvePort(port));
      });
    });
  }

  /** 写 trustProxy 段（只动该段，其余字段原样保留）。 */
  private stampTrustProxy(dataDir: string, proxyToken: string): void {
    const file = join(dataDir, "backend.json");
    const config = readJsonSafe<BackendConfig | null>(file, null);
    writeJsonAtomic(file, { ...config, trustProxy: { proxyToken } });
  }

  /** 供反代读取某连接当前的代理 token。 */
  proxyTokenOf(connectionId: string): string | null {
    const { config } = this.resolveConnection(connectionId);
    return config?.trustProxy?.proxyToken ?? null;
  }

  /** 反代目标（registry 条目优先，内存 spawn 次之）；附数据目录供死因摘要读取 runtime.json。 */
  proxyTargetOf(
    connectionId: string,
  ): { port: number; pid: number | null; dataDir: string | null } | null {
    const entry = this.registry().backends.find((b) => b.backendId === connectionId);
    if (entry) return { port: entry.port, pid: entry.pid, dataDir: entry.dataDir };
    const spawn = this.spawns.get(connectionId);
    if (spawn?.port) return { port: spawn.port, pid: spawn.pid, dataDir: null };
    return null;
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
        status: string;
        identityVerified?: boolean;
        error?: HubError;
      }
    | { ok: false; error: HubError }
  > {
    const { entry, config } = this.resolveConnection(connectionId);
    if (!entry && !config)
      return { ok: false, error: hubError(404, "UNKNOWN_CONNECTION", "连接不在本机登记表") };
    const spawn = this.spawns.get(connectionId);
    if (spawn && spawn.status !== "ready") {
      if (spawn.status === "starting") return { ok: true, connectionId, status: "starting" };
      return { ok: true, connectionId, status: spawn.status, error: spawn.error ?? undefined };
    }
    if (spawn?.status === "ready") {
      // ready 只说明启动观察器见过它就绪；后端之后死掉（外部停止/崩溃）没有事件通知 hub。
      // 复核存活，死了就地降级——否则转场壳按 ready 进入反代、反代又交回转场壳，重定向死循环。
      const pid = spawn.pid ?? entry?.pid ?? null;
      if (pid == null || !pidAlive(pid)) {
        this.spawns.set(connectionId, { ...spawn, status: "stopped", at: Date.now() });
        return { ok: true, connectionId, status: "stopped" };
      }
      return { ok: true, connectionId, status: "ready", identityVerified: true };
    }
    // 无内存状态（hub 重启后）：按 registry 现势判。
    if (entry && (await this.backendHealthy(entry)))
      return { ok: true, connectionId, status: "ready", identityVerified: true };
    return { ok: true, connectionId, status: "stopped" };
  }

  // ── 本地凭据检测（api-mock §3，零上游） ──

  async detect(origin: string): Promise<Record<string, unknown> | HubError> {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://git.51vr.local");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://git.51vr.local");
    const host = url.host;
    const slots = await listCredentialSlots();
    if (!slots.ok)
      return hubError(500, "CREDENTIAL_STORE_UNAVAILABLE", "本机凭据管理器不可读", {
        retryable: true,
      });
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
        return { origin, credentialsFound: true, slots: gh.map(toPayload), next: "start" };
      return {
        origin,
        credentialsFound: false,
        slots: [],
        next: "login",
        loginHint: { tool: "gh", command: "gh auth login" },
      };
    }
    const glab = slots.slots.filter((s) => s.sourceKind === "windows-glab" && s.host === host);
    if (glab.length)
      return { origin, credentialsFound: true, slots: glab.map(toPayload), next: "start" };
    const ghHere = slots.slots.filter((s) => s.sourceKind === "windows-gh" && s.host === host);
    if (ghHere.length)
      return {
        origin,
        credentialsFound: false,
        slots: [],
        next: "unsupported",
        loginHint: null,
        note: "gh 格式凭据仅支持 github.com（GHES 不在本期范围）",
      };
    return {
      origin,
      credentialsFound: false,
      slots: [],
      next: "login",
      loginHint: { tool: "glab", command: `glab auth login --hostname ${host}` },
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
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://git.51vr.local"),
      };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return {
        ok: false,
        error: hubError(400, "INVALID_ORIGIN", "需要 http(s) 实例地址，如 https://git.51vr.local"),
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
      const probed = await this.probeIdentity(slotTarget, apiBase ?? `${normalizedOrigin}/api/v4/`);
      if ("error" in probed) return { ok: false, error: probed.error };
      identity = probed.identity;
      verifiedNow = true;
    }
    const dirName = identityDirName(platform, host, identity.id);
    const dataDir = join(identitiesDirPath(this.deps.dataRoot), dirName);
    mkdirSync(dataDir, { recursive: true });
    const file = join(dataDir, "backend.json");
    const existing = readJsonSafe<BackendConfig | null>(file, null);
    const backendId = `wayfinder-graph-${dirName}`;
    // 只写需要落定的段；既有 expectedIdentity/projects 等原样保留。
    // trustProxy 自登记起即写入（连接由 hub 托管；start 时按次轮换新值）。
    const initialToken = existing?.trustProxy?.proxyToken ?? randomBytes(32).toString("base64url");
    writeJsonAtomic(file, {
      ...existing,
      schemaVersion: 2,
      backendId,
      source: { platform, baseUrl, ...(apiBase ? { apiBase } : {}) },
      auth: {
        adapter: slot.sourceKind,
        host,
        account: slot.account,
        ...(existing?.auth?.expectedIdentity
          ? { expectedIdentity: existing.auth.expectedIdentity }
          : {}),
      },
      listen: { host: "127.0.0.1", port: existing?.listen?.port ?? 0 },
      trustProxy: { proxyToken: initialToken },
    });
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

  /** 一次性身份 probe 子进程：跑后端代码做单次 /user（hub 进程自身零上游，C4/G5）。
   * 结果缓存进 identity-cache，此后 detect/register 全程零上游。 */
  private async probeIdentity(
    slotTarget: string,
    apiBase: string,
  ): Promise<
    | { identity: { id: number | string; username: string; name: string | null } }
    | { error: HubError }
  > {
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
    const registry = this.registry();
    const stopping: string[] = [];
    const refused: { backendId: string; pid: number; port: number }[] = [];
    await Promise.all(
      registry.backends
        .filter((entry) => pidAlive(entry.pid))
        .map(async (entry) => {
          const yielded = await this.requestYield(entry);
          if (yielded) stopping.push(entry.backendId);
          else refused.push({ backendId: entry.backendId, pid: entry.pid, port: entry.port });
        }),
    );
    return { stopping, refused };
  }

  spawnStateOf(connectionId: string): SpawnState | null {
    return this.spawns.get(connectionId) ?? null;
  }

  /** 探测某端口上的 hub（A9/A10 定序：读 hub.json → 识别占用者）。 */
  static async probeHub(port: number): Promise<{
    healthy: boolean;
    sameVersion: boolean;
    pid: number | null;
    productVersion: string | null;
  }> {
    const health = await fetchJson<{
      ok: boolean;
      pid: number;
      productVersion: string;
    }>(`http://127.0.0.1:${port}/api/hub/health`, {}, 1500);
    if (!health?.ok) return { healthy: false, sameVersion: false, pid: null, productVersion: null };
    return {
      healthy: true,
      sameVersion: health.productVersion === PRODUCT_VERSION,
      pid: health.pid,
      productVersion: health.productVersion,
    };
  }

  static async requestHubYield(port: number): Promise<boolean> {
    const result = await fetchJson<{ ok: boolean; pid?: number }>(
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
