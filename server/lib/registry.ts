// 数据根共享状态（hub 与 launcher 共用）：backends.json registry、runtime/identity-cache.json、
// runtime/last-used.json、runtime/hub.json。
// registry 原子写（tmp+rename）+ 进程级互斥：hub 与 `--pick` 共用同一写路径，撕裂文件按空表重建。
import { setTimeout as delay } from "node:timers/promises";
import { acquireDataDir, bindHubRoot, hasHubBinding } from "./data-dir-owner.ts";
import { pidAlive } from "./runtime.ts";
import { createHash, randomUUID } from "node:crypto";
import type { BackendConfig } from "./api.ts";
import { canonicalApiBase } from "./project-list.ts";
import { closeSync, existsSync, mkdirSync, openSync, unlinkSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AccessContextRef, Platform } from "../../shared/types.ts";

export interface RegistryEntry {
  candidateKey: string;
  backendId: string;
  platform: Platform;
  host: string;
  account: string;
  identityId: string;
  identityUsername: string;
  pid: number;
  port: number;
  dataDir: string;
  packageDir: string;
  productVersion?: string;
  createdAt: string;
}

export interface Registry {
  backends: RegistryEntry[];
  /** 从旧发行包导入的登记（只留档，永不参与复用或接管：旧后端的数据目录在旧包内，D8b）。 */
  legacyBackends?: Record<string, unknown>[];
}

export interface LastUsed {
  platform: Platform;
  host: string;
  account: string;
  slotTarget: string;
  identityId: string;
  identityUsername: string;
}

export interface CachedVerification {
  identity: { id: number | string; username: string; name: string | null };
  apiBase?: string;
  baseUrl?: string;
  verifiedAt: number;
}

export interface IdentityCache {
  slots?: Record<string, CachedVerification>;
  origins?: Record<string, { apiBase: string; baseUrl: string }>;
}

export interface HubRuntime {
  schemaVersion?: number;
  port: number;
  pid: number;
  productVersion: string;
  startedAt: string;
  /** 启动相位（launcher 据此在控制台转述接管/顺延话术；hub 以 stdio ignore 常驻，不占控制台）。 */
  phase?: "starting" | "yielding" | "ready" | "reused" | "failed";
  message?: string | null;
}

export function registryFilePath(dataRoot: string): string {
  return join(dataRoot, "backends.json");
}

export function identitiesDirPath(dataRoot: string): string {
  return join(dataRoot, "identities");
}

export function runtimeDirPath(dataRoot: string): string {
  return join(dataRoot, "runtime");
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

// ── registry：读容错（撕裂/损坏按空表重建）、写原子、读改写进程内互斥 ──

let registryWriteChain: Promise<unknown> = Promise.resolve();

/** 原子写 registry：同一进程内的读改写串行排队（进程级互斥）；跨进程靠 tmp+rename 不撕裂。 */
function enqueueRegistryWrite<T>(op: () => T): Promise<T> {
  const run = registryWriteChain.then(op, op);
  registryWriteChain = run.catch(() => {});
  return run;
}

export function readRegistry(dataRoot: string): Registry {
  try {
    const registry = JSON.parse(readFileSync(registryFilePath(dataRoot), "utf8")) as Registry;
    if (!Array.isArray(registry.backends)) registry.backends = [];
    return registry;
  } catch {
    return { backends: [] };
  }
}

export function writeRegistrySync(dataRoot: string, registry: Registry): void {
  writeJsonAtomic(registryFilePath(dataRoot), registry);
}

/** 读改写 registry（进程内互斥 + 原子落盘）。mutator 返回新 registry。 */
export async function updateRegistry(
  dataRoot: string,
  mutator: (registry: Registry) => Registry,
): Promise<Registry> {
  return enqueueRegistryWrite(() => {
    const next = mutator(readRegistry(dataRoot));
    writeRegistrySync(dataRoot, next);
    return next;
  });
}

/** 登记一个已就绪的后端：身份目录是登记键，同身份只留最新一条（版本接管后旧条目被替换）。 */
export async function registerBackendEntry(dataRoot: string, entry: RegistryEntry): Promise<void> {
  await updateRegistry(dataRoot, (registry) => {
    registry.backends = registry.backends.filter(
      (b) => resolveKey(b.dataDir) !== resolveKey(entry.dataDir),
    );
    registry.backends.push(entry);
    return registry;
  });
}

function resolveKey(dir: string): string {
  return dir.replace(/[\\/]+$/, "").toLowerCase();
}

// ── runtime/identity-cache.json ──

export function readIdentityCache(dataRoot: string): IdentityCache {
  try {
    return JSON.parse(
      readFileSync(join(runtimeDirPath(dataRoot), "identity-cache.json"), "utf8"),
    ) as IdentityCache;
  } catch {
    return {};
  }
}

export function writeIdentityCache(dataRoot: string, cache: IdentityCache): void {
  writeJsonAtomic(join(runtimeDirPath(dataRoot), "identity-cache.json"), cache);
}

export function cachedOrigin(
  dataRoot: string,
  host: string,
): { apiBase: string; baseUrl: string } | null {
  return readIdentityCache(dataRoot).origins?.[host] ?? null;
}

// ── runtime/last-used.json ──

export function readLastUsed(dataRoot: string): LastUsed | null {
  try {
    return JSON.parse(
      readFileSync(join(runtimeDirPath(dataRoot), "last-used.json"), "utf8"),
    ) as LastUsed;
  } catch {
    return null;
  }
}

export function writeLastUsedEntry(dataRoot: string, entry: LastUsed): void {
  writeJsonAtomic(join(runtimeDirPath(dataRoot), "last-used.json"), entry);
}

// ── runtime/hub.json（hub 实际端口/占用探测结果/接管状态） ──

function hubSnapshot(dataRoot: string): string | null {
  try {
    return readFileSync(join(runtimeDirPath(dataRoot), "hub.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function parseHubRuntime(contents: string | null): HubRuntime | null {
  try {
    return contents === null ? null : JSON.parse(contents) as HubRuntime;
  } catch {
    return null;
  }
}

export function readHubRuntime(dataRoot: string): HubRuntime | null {
  try {
    return parseHubRuntime(hubSnapshot(dataRoot));
  } catch {
    return null;
  }
}

export async function retryWindowsRename(write: () => void): Promise<void> {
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

function stageHubRuntime(file: string, contents: string): string {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx");
  try {
    try {
      writeFileSync(fd, contents);
    } finally {
      closeSync(fd);
    }
    return tmp;
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

export function writeHubRuntime(dataRoot: string, hub: HubRuntime): void {
  const file = join(runtimeDirPath(dataRoot), "hub.json");
  const tmp = stageHubRuntime(file, JSON.stringify(hub, null, 2));
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

export function hubRuntimePublisher(dataRoot: string) {
  const dir = runtimeDirPath(dataRoot);
  const file = join(dir, "hub.json");
  let expected = hubSnapshot(dataRoot);
  return async (hub: HubRuntime) => {
    const current = parseHubRuntime(expected);
    const contents = JSON.stringify(hub, null, 2);
    const tmp = stageHubRuntime(file, contents);
    let published = false;
    try {
      const owner = process.platform === "win32" ? await acquireDataDir(dir) : null;
      try {
        if (current?.phase === "ready" && current.pid !== process.pid && pidAlive(current.pid)) {
          if (hub.phase !== "ready") return;
          if (!Number.isInteger(current.port) || !await hasHubBinding(current.pid, current.port))
            throw new Error("原 Hub 仍在运行，无法确认数据根，保留原登记");
        }
        const binding = await bindHubRoot(dataRoot, hub.port);
        try {
          await retryWindowsRename(() => {
            if (hubSnapshot(dataRoot) !== expected) throw new Error("hub.json 已由其他实例更新，停止发布");
            renameSync(tmp, file);
            published = true;
            expected = contents;
          });
        } finally {
          if (!published || hub.phase !== "ready") await binding.close();
        }
      } finally {
        await owner?.release();
      }
    } finally {
      if (!published) unlinkSync(tmp);
    }
  };
}

/** 身份子目录名：{platform}-{host}-{identityId}（键是已验证身份 id，不是凭据槽名，K5）。
 * host:port 的冒号在 Windows 目录名非法，只清洗文件系统非法字符（点号保留，与契约示例一致）。 */
export function identityDirName(
  platform: string,
  host: string,
  identityId: string | number,
): string {
  const safeHost = host.replace(/[<>:"/\\|?*]/g, "-");
  const safeId = String(identityId).replace(/[<>:"/\\|?*]/g, "-");
  return `${platform}-${safeHost}-${safeId}`;
}

/** AccessContext 分区目录名（ADR-0002）：按 bindingId × Principal × authGeneration 严格隔离。
 * 同一主机不同账号、不同绑定槽或 authGeneration 递增均落入不同目录。 */
export function accessContextDirName(ctx: AccessContextRef): string {
  const sanitize = (segment: string): string =>
    encodeURIComponent(segment)
      .replace(/[<>:"/\\|?*]/g, "-")
      .replace(/\.+$/g, "_");
  const safePlatform = sanitize(ctx.platform);
  const safeHost = ctx.host.replace(/[<>:"/\\|?*]/g, "-").replace(/\.+$/g, "_");
  const principalRaw =
    ctx.principalId != null && ctx.principalId !== "" ? `p_${sanitize(ctx.principalId)}` : "anon";
  const safeBinding = sanitize(ctx.bindingId);
  return `${safePlatform}-${safeHost}-${principalRaw}-b-${safeBinding}-g${ctx.authGeneration}`;
}

export function credentialFingerprint(config: BackendConfig, principal: string | number, token: string) {
  const { adapter, sourceKind, host, account } = config.auth;
  return createHash("sha256").update(JSON.stringify([
    config.backendId, config.source.platform ?? "gitlab", canonicalApiBase(config), principal,
    adapter, sourceKind, host, account, token,
  ])).digest("hex");
}
