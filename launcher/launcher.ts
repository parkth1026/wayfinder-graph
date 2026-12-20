#!/usr/bin/env node
// wayfinder-graph 启动器：数据根在 %LOCALAPPDATA%\AES\wayfinder-graph（不随发行包走，换版本不清零）。
// 身份子目录以已验证 identityId 为键（同一人的多个凭据槽共享一份缓存，D3）。
// 默认路径起 hub（A1/A2，G1 ≤300ms 交出首屏）：首启选身份、切换、添加连接全部在浏览器界面内完成，
// 控制台零交互；hub 零上游（C4），身份由 spawn 的后端验证（G5）。
// --pick/--candidate 保留为控制台兜底（A13，直连模式后端）；--slot-prefix 供受控验收收窄发现。
// secret 只在进程内使用：不打印、不写日志、不进 URL。
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import os from "node:os";
import type { CredentialSlot } from "../server/lib/credentials.ts";
import { PRODUCT_NAME, PRODUCT_VERSION, USER_AGENT } from "../server/lib/product.ts";
import {
  errorMessage,
  errorStack,
  isPlainObject,
  isPlatform,
  parseJsonUnknown,
  readCliStringOption,
} from "../server/lib/parse.ts";
import { prepareLegacyHub } from "./legacy-hub.ts";
import { matchesHubRoot, acquireDataDir, configDigest } from "../server/lib/data-dir-owner.ts";
import { pidAlive } from "../server/lib/runtime.ts";
import type { AuthStatus, BackendInfo, HubHealthResponse, Platform } from "../shared/types.ts";
import {
  readRegistry as readRegistryShared,
  writeRegistrySync,
  readHubRuntime,
  writeIdentityCache,
  cachedOrigin as cachedOriginShared,
  readLastUsed as readLastUsedShared,
  writeLastUsedEntry,
  readIdentityCache as readIdentityCacheShared,
  identityDirName,
} from "../server/lib/registry.ts";
import type {
  Registry,
  RegistryEntry,
  LastUsed,
  IdentityCache,
  CachedVerification,
} from "../server/lib/registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(here, "..");
const SERVER_ENTRY = join(PACKAGE_ROOT, "server", "index.ts");
const RUNTIME = process.execPath;
const SCHEMA_VERSION = 2;
const IDENTITY_CACHE_TTL_MS = 60_000;

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i]?.startsWith("--"))
      out[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || !argv[i + 1] ? true : argv[i + 1];
  }
  return out;
}

// `node launcher/launcher.ts open|setup …` 转发给非交互 CLI（不跑启动器副作用：不建数据根、不起 hub）。
if (
  (process.argv[2] === "open" || process.argv[2] === "setup") &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { run } = await import("./wayfinder.ts");
  await finish(await run(process.argv.slice(2)));
}

const args = parseArgs(process.argv.slice(2));
/** 双击入口固定带 --open 并转发用户参数；用户再给 --no-open 时以用户为准。 */
const shouldOpen = Boolean(args.open) && !args["no-open"];

/** 进程启动至今的秒数（含 node 自身启动）：交出耗时按用户视角计。 */
function sinceStart(): string {
  return `${(performance.now() / 1000).toFixed(2)}s`;
}

/** 数据根默认 %LOCALAPPDATA%\AES\wayfinder-graph；不可写时明确报错，不静默退回包内（D7）。 */
function defaultDataRoot(): string {
  const base = process.env.LOCALAPPDATA ?? join(os.homedir(), "AppData", "Local");
  return join(base, "AES", PRODUCT_NAME);
}

function ensureWritableDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, ".write-probe");
    writeFileSync(probe, "ok", "utf8");
    rmSync(probe, { force: true });
  } catch (cause) {
    console.error(`错误：无法写入数据目录
      ${dir}
      ${cause instanceof Error ? cause.message : String(cause)}

  这个目录是 ${PRODUCT_NAME} 存放配置与缓存的固定位置。
  请检查该路径的权限，或用 --data-root 显式指定另一个可写目录。`);
    process.exit(1);
  }
}

const dataRootOpt = readCliStringOption(args, "data-root");
if (dataRootOpt.kind === "missing-value") {
  console.error("参数错误：--data-root 需要提供目录路径");
  process.exit(2);
}
const dataRoot = resolve(dataRootOpt.kind === "present" ? dataRootOpt.value : defaultDataRoot());
if (!args.verify && !args.diagnose) ensureWritableDir(dataRoot);
const identitiesDir = join(dataRoot, "identities");

function readRegistry(): Registry {
  return readRegistryShared(dataRoot);
}

function writeRegistry(registry: Registry): void {
  writeRegistrySync(dataRoot, registry);
}

/** 登记一个已就绪的后端：身份目录是登记键，同身份只留最新一条（版本接管后旧条目被替换）。 */
function registerBackend(entry: RegistryEntry): void {
  const registry = readRegistry();
  registry.backends = registry.backends.filter(
    (b) => resolve(b.dataDir) !== resolve(entry.dataDir),
  );
  registry.backends.push(entry);
  writeRegistry(registry);
}

function readLastUsed(): LastUsed | null {
  return readLastUsedShared(dataRoot);
}

function writeLastUsed(entry: LastUsed): void {
  writeLastUsedEntry(dataRoot, entry);
}

function readIdentityCache(): IdentityCache {
  return readIdentityCacheShared(dataRoot);
}

function cachedOrigin(host: string): { apiBase: string; baseUrl: string } | null {
  return cachedOriginShared(dataRoot, host);
}

/** 槽的最近一次验证结果。fresh=60s 内（G2，可直接当已验证用）；过期结果只用于选择器展示，
 * 选中后再验证——选择器列出 N 个槽不再打 N 次 /user（G5）。 */
function cachedSlotVerification(target: string): (CachedVerification & { fresh: boolean }) | null {
  const hit = readIdentityCache().slots?.[target];
  if (!hit) return null;
  return { ...hit, fresh: Date.now() - hit.verifiedAt < IDENTITY_CACHE_TTL_MS };
}

function rememberSlotVerification(target: string, verification: CachedVerification): void {
  const cache = readIdentityCache();
  cache.slots ??= {};
  cache.slots[target] = verification;
  writeIdentityCache(dataRoot, cache);
}

function forgetSlotVerification(target: string): void {
  const cache = readIdentityCache();
  if (cache.slots?.[target]) {
    delete cache.slots[target];
    writeIdentityCache(dataRoot, cache);
  }
}

function rememberOrigin(host: string, origin: { apiBase: string; baseUrl: string }): void {
  const cache = readIdentityCache();
  cache.origins ??= {};
  cache.origins[host] = origin;
  writeIdentityCache(dataRoot, cache);
}

function forgetOrigin(host: string): void {
  const cache = readIdentityCache();
  if (cache.origins?.[host]) {
    delete cache.origins[host];
    writeIdentityCache(dataRoot, cache);
  }
}

interface VerifiedIdentity {
  id: number | string;
  username: string;
  name: string | null;
}

type VerifyIdentityOutcome =
  | { status: "verified"; identity: VerifiedIdentity }
  | { status: "rejected" }
  | { status: "unreachable" };

async function verifyGitLabIdentity(
  apiBase: string,
  token: string,
): Promise<VerifyIdentityOutcome> {
  const response = await fetch(`${apiBase}user`, {
    headers: { "PRIVATE-TOKEN": token, Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  }).catch(() => null);
  if (!response) return { status: "unreachable" };
  if (response.status === 401) return { status: "rejected" };
  if (!response.ok) return { status: "unreachable" };
  const userRaw: unknown = await response.json().catch(() => null);
  if (
    !isPlainObject(userRaw) ||
    (typeof userRaw.id !== "number" && typeof userRaw.id !== "string") ||
    !userRaw.id ||
    typeof userRaw.username !== "string" ||
    !userRaw.username
  ) {
    return { status: "unreachable" };
  }
  return {
    status: "verified",
    identity: {
      id: userRaw.id,
      username: userRaw.username,
      name: typeof userRaw.name === "string" ? userRaw.name : null,
    },
  };
}

async function verifyGitHubIdentity(
  token: string,
): Promise<VerifyIdentityOutcome> {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  }).catch(() => null);
  if (!response) return { status: "unreachable" };
  if (response.status === 401) return { status: "rejected" };
  if (!response.ok) return { status: "unreachable" };
  const userRaw: unknown = await response.json().catch(() => null);
  if (
    !isPlainObject(userRaw) ||
    (typeof userRaw.id !== "number" && typeof userRaw.id !== "string") ||
    !userRaw.id ||
    typeof userRaw.login !== "string" ||
    !userRaw.login
  ) {
    return { status: "unreachable" };
  }
  return {
    status: "verified",
    identity: {
      id: userRaw.id,
      username: userRaw.login,
      name: typeof userRaw.name === "string" ? userRaw.name : null,
    },
  };
}

interface CandidateBase extends CredentialSlot {
  platform: Platform;
  label: string;
}

export interface VerifiedCandidate extends CandidateBase {
  status: "verified";
  stale?: boolean;
  identity: VerifiedIdentity;
  protocol: "http" | "https";
  baseUrl: string;
  apiBase: string;
  scopeNote: string;
}

type Candidate =
  | VerifiedCandidate
  | (CandidateBase & { status: "rejected" })
  | (CandidateBase & { status: "unreachable" })
  | (CandidateBase & { status: "error"; reason?: string })
  | (CandidateBase & { status: "unsupported-ghes" });

type CandidateStatus = Candidate["status"];

async function credentialsModule() {
  return import("../server/lib/credentials.ts");
}

async function verifySlotNow(slot: CredentialSlot): Promise<Candidate> {
  const { probeGitLabApiOrigin, readCredentialExact } = await credentialsModule();
  if (slot.sourceKind === "windows-glab") {
    let origin = cachedOrigin(slot.host) ?? (await probeGitLabApiOrigin(slot.host));
    if (!origin) return { ...slot, platform: "gitlab", status: "unreachable", label: slot.host };
    rememberOrigin(slot.host, origin);
    const read = await readCredentialExact(slot.target);
    if (!read.ok)
      return { ...slot, platform: "gitlab", status: "error", reason: read.error, label: slot.host };
    let verification = await verifyGitLabIdentity(origin.apiBase, read.token);
    if (verification.status === "unreachable") {
      // 缓存的协议可能已过时（实例从 http 迁到 https）：重探一次再判不可达。
      forgetOrigin(slot.host);
      const reprobed = await probeGitLabApiOrigin(slot.host);
      if (reprobed && reprobed.apiBase !== origin.apiBase) {
        origin = reprobed;
        rememberOrigin(slot.host, origin);
        verification = await verifyGitLabIdentity(origin.apiBase, read.token);
      } else if (reprobed) rememberOrigin(slot.host, reprobed);
    }
    if (verification.status === "verified") {
      rememberSlotVerification(slot.target, {
        identity: verification.identity,
        apiBase: origin.apiBase,
        baseUrl: origin.baseUrl,
        verifiedAt: Date.now(),
      });
      return {
        ...slot,
        platform: "gitlab",
        status: "verified",
        identity: verification.identity,
        protocol: origin.baseUrl.startsWith("https") ? "https" : "http",
        baseUrl: origin.baseUrl,
        apiBase: origin.apiBase,
        scopeNote: "可读取成员项目",
        label: slot.host,
      };
    }
    if (verification.status === "rejected") {
      forgetSlotVerification(slot.target);
    }
    return {
      ...slot,
      platform: "gitlab",
      status: verification.status,
      label: slot.host,
    };
  }
  if (slot.host !== "github.com")
    return { ...slot, platform: "github", status: "unsupported-ghes", label: slot.host };
  const read = await readCredentialExact(slot.target);
  if (!read.ok)
    return {
      ...slot,
      platform: "github",
      status: "error",
      reason: read.error,
      label: "github.com",
    };
  const verification = await verifyGitHubIdentity(read.token);
  if (verification.status === "verified") {
    rememberSlotVerification(slot.target, {
      identity: verification.identity,
      verifiedAt: Date.now(),
    });
    return {
      ...slot,
      platform: "github",
      status: "verified",
      identity: verification.identity,
      protocol: "https",
      baseUrl: "https://github.com",
      apiBase: "https://api.github.com/",
      scopeNote: "自有/协作/组织参与仓库",
      label: "github.com",
    };
  }
  if (verification.status === "rejected") {
    forgetSlotVerification(slot.target);
  }
  return {
    ...slot,
    platform: "github",
    status: verification.status,
    label: "github.com",
  };
}

/** 候选发现：有验证缓存的槽直接用缓存展示（不打网络；过期的标 stale，选中后再验证），
 * 从未验证过的槽才读槽验证。gh 槽仅支持 github.com（GHES 明示不支持，不猜 API origin）。
 * --slot-prefix 只收窄发现范围（受控验收隔离用），不伪造候选。 */
async function discoverCandidates(): Promise<{ slotsError?: string; candidates: Candidate[] }> {
  const { listCredentialSlots } = await credentialsModule();
  const slots = await listCredentialSlots();
  if (!slots.ok) return { slotsError: slots.error ?? "enumerate-failed", candidates: [] };
  const prefix = typeof args["slot-prefix"] === "string" ? (args["slot-prefix"] as string) : null;
  const scoped = prefix
    ? slots.slots.filter((slot) => slot.target.startsWith(prefix))
    : slots.slots;

  const fromCache = (slot: CredentialSlot): Candidate | null => {
    const cached = cachedSlotVerification(slot.target);
    if (!cached) return null;
    if (slot.sourceKind === "windows-glab") {
      const origin = cachedOrigin(slot.host);
      if (!origin || cached.apiBase !== origin.apiBase) return null;
      return {
        ...slot,
        platform: "gitlab",
        status: "verified",
        stale: !cached.fresh,
        identity: cached.identity,
        protocol: origin.baseUrl.startsWith("https") ? "https" : "http",
        baseUrl: cached.baseUrl ?? origin.baseUrl,
        apiBase: origin.apiBase,
        scopeNote: "可读取成员项目",
        label: slot.host,
      };
    }
    if (slot.host !== "github.com") return null;
    return {
      ...slot,
      platform: "github",
      status: "verified",
      stale: !cached.fresh,
      identity: cached.identity,
      protocol: "https",
      baseUrl: "https://github.com",
      apiBase: "https://api.github.com/",
      scopeNote: "自有/协作/组织参与仓库",
      label: "github.com",
    };
  };

  // 限并发执行：槽位再多也不会无限并发打凭据库/网络。
  const CONCURRENCY = 8;
  const results = new Array<Candidate>(scoped.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, scoped.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= scoped.length) return;
      results[index] = fromCache(scoped[index]) ?? (await verifySlotNow(scoped[index]));
    }
  });
  await Promise.all(workers);
  const candidates = results;
  // 稳定排序：可用在前，同 host 多账号按账号名。
  const order: Record<CandidateStatus, number> = {
    verified: 0,
    rejected: 1,
    unreachable: 2,
    error: 3,
    "unsupported-ghes": 4,
  };
  candidates.sort(
    (a, b) =>
      (order[a.status] ?? 9) - (order[b.status] ?? 9) ||
      a.label.localeCompare(b.label) ||
      (a.account ?? "").localeCompare(b.account ?? ""),
  );
  return { candidates };
}

function candidateKey(candidate: Candidate): string {
  return `${candidate.platform}|${candidate.host}|${candidate.account ?? ""}`;
}

function dataDirFor(platform: string, host: string, identityId: number | string): string {
  return join(identitiesDir, identityDirName(platform, host, identityId));
}

async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 3000,
): Promise<T | null> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** 复用/接管判定：同身份目录的在跑后端。
 * 同包同版本 → 直接复用（认证未就绪也复用：同一目录只能有一个写者，认证在界面里重新检测）；
 * 其他包或其他版本 → 版本接管：请求让位，等 ≤3s；不响应则报 PID/端口，不强杀（D9/P12）。 */
async function healthyBackendFor(
  dataDir: string,
): Promise<{ reuse: { entry: RegistryEntry; base: string } } | { takeover: true } | null> {
  const registry = readRegistry();
  for (const entry of registry.backends) {
    if (resolve(entry.dataDir) !== resolve(dataDir)) continue;
    // 先用 pid 存在性过滤死条目：不对已不存在的进程发本机 HTTP。
    if (!pidAlive(entry.pid)) continue;
    const health = await fetchJson<{ ok: boolean; pid: number }>(
      `http://127.0.0.1:${entry.port}/api/health`,
    );
    if (!health?.ok || health.pid !== entry.pid) continue;
    const sameBuild = entry.packageDir === PACKAGE_ROOT && entry.productVersion === PRODUCT_VERSION;
    if (sameBuild) return { reuse: { entry, base: `http://127.0.0.1:${entry.port}` } };
    // 版本接管（D4）：同身份目录上有别的包或别的版本在跑 → 请求让位。
    console.log(
      `检测到同身份的其他版本后端（${entry.productVersion ?? "旧版本"}，pid ${entry.pid}，端口 ${entry.port}），正在请求其让位…`,
    );
    await fetchJson(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" });
    const deadline = Date.now() + 3000;
    let gone = false;
    while (Date.now() < deadline) {
      if (!pidAlive(entry.pid)) {
        gone = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!gone) {
      console.error(`${PRODUCT_NAME} ${PRODUCT_VERSION}

  同身份的旧后端未响应让位请求：
      pid ${entry.pid}   port ${entry.port}   productVersion ${entry.productVersion ?? "未知"}
      已等待 3.0s

  它可能已僵死。请手动结束该进程后重试：
      taskkill /PID ${entry.pid}

  或改用其他身份启动：
      WayfinderGraph.cmd --pick`);
      await finish(1);
    }
    console.log("旧版本后端已让位，接管其数据目录。");
    return { takeover: true };
  }
  return null;
}

async function portIsFree(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  const net = await import("node:net");
  return new Promise((resolvePort) => {
    const probe = net.createServer();
    probe.once("error", () => resolvePort(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolvePort(true)));
  });
}

/** 预选端口（G1）：优先沿用该身份上次的端口——窗口地址稳定，浏览器离线壳（Service Worker）与本身份快照才接得上（G'3）；
 * 被占用时换一个空闲端口。 */
async function pickPort(preferred: number | undefined): Promise<number> {
  if (preferred && (await portIsFree(preferred))) return preferred;
  const net = await import("node:net");
  return new Promise((resolvePort) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address() as { port: number } | string;
      const port = typeof addr === "string" ? 0 : addr.port;
      probe.close(() => resolvePort(port));
    });
    probe.on("error", () => resolvePort(0));
  });
}

interface LaunchTarget {
  platform: Platform;
  host: string;
  account: string;
  slotTarget: string;
  identityId: string;
  identityUsername: string;
  baseUrl: string;
  apiBase?: string;
}

function spawnBackend(dataDir: string, port: number, digest: string): ChildProcess {
  // 后端完全独立（ignore stdio + detached）：启动器退出不影响服务；死因由后端自己的日志落盘。
  const child = spawn(
    RUNTIME,
    [
      SERVER_ENTRY,
      "--data-dir",
      dataDir,
      "--port",
      String(port),
      "--web-root",
      join(PACKAGE_ROOT, "web"),
    ],
    { cwd: dataRoot, stdio: "ignore", windowsHide: true, detached: true,
      env: { ...process.env, WAYFINDER_START_CONFIG_SHA256: digest } },
  );
  child.unref();
  return child;
}

function writeBackendConfig(
  target: LaunchTarget,
  dataDir: string,
  port: number,
): { backendId: string } {
  const configFile = join(dataDir, "backend.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>;
  } catch {}
  const existingAuth = (existing.auth ?? {}) as Record<string, unknown>;
  const config = {
    ...existing,
    schemaVersion: SCHEMA_VERSION,
    backendId: `wayfinder-graph-${identityDirName(target.platform, target.host, target.identityId)}`,
    source: {
      platform: target.platform,
      baseUrl: target.baseUrl,
      ...(target.apiBase ? { apiBase: target.apiBase } : {}),
    },
    auth: {
      ...existingAuth,
      adapter: target.platform === "github" ? "windows-gh" : "windows-glab",
      host: target.host,
      account: target.account,
    },
    listen: { host: "127.0.0.1", port },
  };
  writeFileSync(configFile, JSON.stringify(config, null, 2), "utf8");
  return { backendId: config.backendId };
}

/** 等后端 health（≤2.5s 预算，时限 30s）。后端提前退出立刻报出日志位置。 */
async function waitHealthy(child: ChildProcess, port: number, timeoutMs = 30000): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode != null)
      throw new Error(
        `后端提前退出（code=${child.exitCode}）；死因见 ${join(dataRoot, "logs")} 下日志`,
      );
    const health = await fetchJson<{ ok: boolean; pid: number }>(
      `http://127.0.0.1:${port}/api/health`,
      {},
      500,
    );
    if (health?.ok && health.pid === child.pid) return health.pid;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(
    `后端未在时限内就绪（端口 ${port} 的 health 不可达）；日志见 ${join(dataRoot, "logs")}`,
  );
}

type BackendAuthInfo = Partial<Pick<BackendInfo, "identity">> & {
  auth?: {
    status?: AuthStatus;
    error?: Partial<NonNullable<BackendInfo["auth"]["error"]>> | null;
  };
};

function openBrowser(url: string): void {
  if (process.platform === "win32") {
    const opener = spawn("explorer.exe", [url], { windowsHide: true, stdio: "ignore" });
    opener.on("error", () => console.log(`请手动打开：${url}`));
  } else {
    console.log(`请手动打开：${url}`);
  }
}

function printHandoff(url: string): void {
  if (shouldOpen) openBrowser(url);
  const at = sinceStart();
  console.log(
    `  ${shouldOpen ? "已打开浏览器" : "入口就绪"} → ${url}   [${at}]（交出耗时 ${at}，后端继续就绪中）`,
  );
}

/** 选定目标后的公共路径：复用/接管/启动 → 交出 URL → 等 health → 等认证 → 登记。
 * 返回 "auth-failed" 时后端已被本进程关闭（用启动时捕获的 PID 对应的本机接口），调用方回落到选择器。 */
async function launchTarget(
  target: LaunchTarget,
  { verifiedHere }: { verifiedHere: boolean },
): Promise<"ok" | "auth-failed"> {
  const dataDir = dataDirFor(target.platform, target.host, target.identityId);
  console.log(
    `使用 ${target.host} / ${target.identityUsername}${target.account ? `（账号槽 ${target.account}）` : ""}`,
  );
  console.log(`  身份    ${target.identityUsername} (id ${target.identityId}) @ ${target.host}`);
  console.log(`  数据    ${dataDir}`);
  console.log(`  日志    ${join(dataRoot, "logs")}`);
  console.log("");

  const found = await healthyBackendFor(dataDir);
  if (found && "reuse" in found) {
    const url = `${found.reuse.base}/`;
    printHandoff(url);
    console.log(
      `  复用健康后端  pid ${found.reuse.entry.pid}  port ${found.reuse.entry.port}   [${sinceStart()}]`,
    );
    writeLastUsed(lastUsedOf(target));
    await finish(0);
  }

  let preferredPort: number | undefined;
  try {
    preferredPort = (
      JSON.parse(readFileSync(join(dataDir, "backend.json"), "utf8")) as {
        listen?: { port?: number };
      }
    ).listen?.port;
  } catch {}
  const port = await pickPort(preferredPort);
  mkdirSync(dataDir, { recursive: true });
  const owner = await acquireDataDir(dataDir).catch(() => null);
  if (!owner) throw new Error("无法独占数据目录，请确认原后端已退出。");
  let backendId: string;
  let digest: string;
  try {
    ({ backendId } = writeBackendConfig(target, dataDir, port));
    digest = configDigest(dataDir);
  } finally {
    await owner.release();
  }
  const child = spawnBackend(dataDir, port, digest);
  const url = `http://127.0.0.1:${port}/`;
  printHandoff(url);
  console.log(`  后端启动中…`);
  let pid: number;
  try {
    pid = await waitHealthy(child, port);
  } catch (error) {
    console.error(`后端启动失败：${(error as Error)?.message ?? error}`);
    await finish(1);
  }
  console.log(`  后端就绪  pid ${pid!}  port ${port}   [${sinceStart()}]`);
  registerBackend({
    candidateKey: `${target.platform}|${target.host}|${target.account}`,
    backendId,
    platform: target.platform,
    host: target.host,
    account: target.account,
    identityId: target.identityId,
    identityUsername: target.identityUsername,
    pid: pid!,
    port,
    dataDir,
    packageDir: PACKAGE_ROOT,
    productVersion: PRODUCT_VERSION,
    createdAt: new Date().toISOString(),
  });

  if (!verifiedHere) {
    // 默认路径：身份由后端验证（/api/backend 在首次认证完成后才返回）。
    const info = await fetchJson<BackendAuthInfo>(
      `http://127.0.0.1:${port}/api/backend`,
      {},
      30000,
    );
    const identityId = info?.identity?.id != null ? String(info.identity.id) : null;
    if (info?.auth?.status !== "ready" || identityId !== target.identityId) {
      const reason = info?.auth?.error;
      console.log("");
      console.log(
        `  上次使用的身份 ${target.identityUsername}@${target.host} ${identityId && identityId !== target.identityId ? "对应的凭据现在属于另一个账号" : "凭据已失效或不在本机"}。`,
      );
      if (reason?.message) console.log(`  原因：${reason.code ?? ""} ${reason.message}`);
      console.log("  在外部工具运行以下命令后重试：");
      console.log(
        target.platform === "github"
          ? "      gh auth login"
          : `      glab auth login --hostname ${target.host}`,
      );
      // 不静默换身份：关掉本进程刚启动的这个后端（经其本机接口，目标是启动时捕获的端口/PID）。
      const health = await fetchJson<{ pid: number }>(`http://127.0.0.1:${port}/api/health`);
      if (health?.pid === child.pid && child.exitCode == null && child.signalCode == null)
        await fetchJson(`http://127.0.0.1:${port}/api/backend/shutdown`, { method: "POST" });
      const deadline = Date.now() + 3000;
      while (pidAlive(pid!) && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 30));
      if (pidAlive(pid!)) throw new Error("原后端尚未退出，请稍后重试。");
      const registry = readRegistry();
      registry.backends = registry.backends.filter((b) => b.pid !== pid!);
      writeRegistry(registry);
      return "auth-failed";
    }
  }
  writeLastUsed(lastUsedOf(target));
  console.log(`服务已就绪（http://127.0.0.1:${port}/，PID ${pid!}）`);
  console.log("");
  console.log(`  换身份：WayfinderGraph.cmd --pick`);
  console.log(`  停止：  Stop-WayfinderGraph.cmd ${port}`);
  await finish(0);
  return "ok";
}

function lastUsedOf(target: LaunchTarget): LastUsed {
  return {
    platform: target.platform,
    host: target.host,
    account: target.account,
    slotTarget: target.slotTarget,
    identityId: target.identityId,
    identityUsername: target.identityUsername,
  };
}

function targetOf(candidate: VerifiedCandidate): LaunchTarget {
  return {
    platform: candidate.platform,
    host: candidate.host,
    account: candidate.account,
    slotTarget: candidate.target,
    identityId: String(candidate.identity.id),
    identityUsername: candidate.identity.username,
    baseUrl: candidate.baseUrl,
    apiBase: candidate.apiBase,
  };
}

function renderCandidates(candidates: Candidate[]): { lines: string[]; verifiedCount: number } {
  const lines: string[] = [];
  let index = 0;
  const lastUsed = readLastUsed();
  for (const candidate of candidates) {
    if (candidate.status === "verified") {
      index += 1;
      const isLast = lastUsed?.slotTarget === candidate.target ? "   [上次使用]" : "";
      lines.push(
        `[${index}] ${candidate.label}   ${candidate.identity.username} (id ${candidate.identity.id})   ${candidate.stale ? "上次验证过（选中后重新验证）" : "身份已验证"}${isLast}`,
      );
      lines.push(
        `    ${candidate.protocol} · Windows 凭据（${candidate.platform === "github" ? "gh" : "glab"}${candidate.account ? ` · 账号槽 ${candidate.account}` : ""}） · ${candidate.scopeNote}`,
      );
    }
  }
  for (const candidate of candidates) {
    switch (candidate.status) {
      case "verified":
        break;
      case "rejected":
        lines.push(
          `[!] ${candidate.label}${candidate.account ? `（账号槽 ${candidate.account}）` : ""}     凭据已失效`,
        );
        break;
      case "unreachable":
        lines.push(
          `[!] ${candidate.label}${candidate.account ? `（账号槽 ${candidate.account}）` : ""}     无法连接（网络或实例不可达）`,
        );
        break;
      case "unsupported-ghes":
        lines.push(
          `[!] ${candidate.label}${candidate.account ? `（账号槽 ${candidate.account}）` : ""}     gh 格式凭据，但本期仅支持 github.com（GHES 不在范围）`,
        );
        break;
      case "error":
        lines.push(
          `[!] ${candidate.label}${candidate.account ? `（账号槽 ${candidate.account}）` : ""}     读取凭据失败${candidate.reason ? `（${candidate.reason}）` : ""}`,
        );
        break;
      default: {
        const _exhaustive: never = candidate;
        void _exhaustive;
      }
    }
  }
  return { lines, verifiedCount: index };
}

function externalRecoveryHint(candidates: Candidate[]): string[] {
  const hints: string[] = [];
  for (const candidate of candidates) {
    if (candidate.sourceKind === "windows-glab") {
      hints.push(
        `- ${candidate.host}：在原凭据管理工具更新 glab 凭据（外部命令示例：glab auth login --hostname ${candidate.host}）`,
      );
    } else {
      hints.push(
        `- ${candidate.host}：在原凭据管理工具更新 gh 凭据（外部命令示例：gh auth login --github.com ${candidate.account ?? ""}`.replace(
          / $/,
          "",
        ) + "）",
      );
    }
  }
  return hints;
}

/** D-05 首启数据定位提示：新数据根没有任何既有配置时，说明一次性改名断层与 --import-from 用法。 */
function firstStartHint(): void {
  const hasIdentities = existsSync(identitiesDir);
  const hasRegistry = existsSync(join(dataRoot, "backends.json"));
  if (hasIdentities || hasRegistry) return;
  console.log("提示：这是 wayfinder-graph 在本机的首次运行（新数据目录为空）。");
  console.log("  如果你用过更名前的 Graph：数据目录已从发行包内迁移到固定位置（换版本不清零），");
  console.log("  旧配置仍留在旧发行包的 data\\ 目录里，可用以下命令一次性导入：");
  console.log("    WayfinderGraph.cmd --import-from <旧包路径>");
  console.log("  不导入也可直接选择身份开始使用；项目缓存会自动重新拉取。");
  console.log("");
}

/** D8/D8a 配置迁移：只搬 1.3KB 级配置（backend.json / projects.json / backends.json），缓存不搬（重拉）。
 * 旧 backends.json 的条目归档到 registry.legacyBackends，保留其原 packageDir/dataDir：它们指向旧包内的数据目录，
 * 永不参与复用或接管（首次升级不做接管，D8b）。 */
function migrateFromPackageData(sourceDataDir: string, label: string): boolean {
  const marker = join(sourceDataDir, "migrated-by-wayfinder-graph.json");
  if (existsSync(marker)) return false;
  let moved = 0;
  const imports = new Map<string, string>();
  const registry = readRegistry();
  const oldRootRegistry = join(sourceDataDir, "backends.json");
  if (existsSync(oldRootRegistry)) {
    try {
      const old = JSON.parse(readFileSync(oldRootRegistry, "utf8")) as {
        backends?: Record<string, unknown>[];
      };
      registry.legacyBackends ??= [];
      for (const entry of old.backends ?? []) {
        if (!registry.legacyBackends.some((b) => b.dataDir === entry.dataDir))
          registry.legacyBackends.push({ ...entry, importedFrom: sourceDataDir });
      }
      moved += 1;
    } catch {
      throw new Error("无法读取旧 backends.json。请检查配置后重试。");
    }
  }
  const oldBackendsDir = join(sourceDataDir, "backends");
  if (existsSync(oldBackendsDir)) {
    for (const name of readdirSync(oldBackendsDir)) {
      const oldDir = join(oldBackendsDir, name);
      const backendJson = join(oldDir, "backend.json");
      if (!existsSync(backendJson)) continue;
      let newDir: string;
      try {
        const config = parseJsonUnknown(readFileSync(backendJson, "utf8"));
        if (!isPlainObject(config) || !isPlainObject(config.source) || !isPlainObject(config.auth)) {
          throw new Error("缺少身份");
        }
        const platform = config.source.platform;
        const baseUrl = config.source.baseUrl;
        const expected = config.auth.expectedIdentity;
        if (!isPlatform(platform) || typeof baseUrl !== "string" || !isPlainObject(expected)) {
          throw new Error("缺少身份");
        }
        const host = new URL(baseUrl).host;
        const identityId = expected.id;
        if (!host || (typeof identityId !== "string" && typeof identityId !== "number")) {
          throw new Error("缺少身份");
        }
        newDir = dataDirFor(platform, host, identityId);
      } catch {
        throw new Error(`无法读取 ${name}/backend.json 的平台与身份。请检查配置后重试。`);
      }
      const projects = join(oldDir, "projects.json");
      if (existsSync(projects)) {
        try {
          parseJsonUnknown(readFileSync(projects, "utf8"));
        } catch {
          throw new Error(`无法读取 ${name}/projects.json。请检查配置后重试。`);
        }
      }
      if (existsSync(newDir) || imports.has(newDir))
        throw new Error("导入中止。发现同名身份，保留现有配置。请在独立数据目录导入后核对。");
      imports.set(newDir, oldDir);
    }
  }
  for (const [newDir, oldDir] of imports) {
    mkdirSync(identitiesDir, { recursive: true });
    const stage = mkdtempSync(join(dataRoot, "import-"));
    try {
      copyFileSync(join(oldDir, "backend.json"), join(stage, "backend.json"));
      const projects = join(oldDir, "projects.json");
      if (existsSync(projects)) copyFileSync(projects, join(stage, "projects.json"));
      renameSync(stage, newDir);
      moved += 1;
    } finally {
      rmSync(stage, { force: true, recursive: true });
    }
  }
  if (moved > 0) {
    writeRegistry(registry);
    console.log(`已从 ${label} 迁移 ${moved} 份配置到 ${dataRoot}（缓存不迁移，将自动重拉）。`);
  }
  writeFileSync(
    marker,
    JSON.stringify({ migratedAt: new Date().toISOString(), moved }, null, 1),
    "utf8",
  );
  return moved > 0;
}

/** 交互输入：TTY 下原始按键；管道下行模式（""=Enter，数字=序号，r=重检，esc=取消）。 */
const sharedLines: string[] = [];
let sharedWaiting: ((line: string | null) => void) | null = null;
let sharedEnded = false;

function wireSharedStdin(): void {
  if ((wireSharedStdin as unknown as { done?: boolean }).done) return;
  (wireSharedStdin as unknown as { done?: boolean }).done = true;
  process.stdin.setEncoding("utf8");
  process.stdin.resume();
  process.stdin.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) sharedLines.push(line);
    drainSharedLines();
  });
  process.stdin.on("end", () => {
    sharedEnded = true;
    if (sharedWaiting) {
      const waiting = sharedWaiting;
      sharedWaiting = null;
      waiting(null);
    }
  });
}

function drainSharedLines(): void {
  if (!sharedWaiting) return;
  while (sharedLines.length) {
    const line = sharedLines.shift();
    if (line === undefined) continue;
    const waiting = sharedWaiting;
    sharedWaiting = null;
    waiting(line.trim() === "" ? null : line.trim().toLowerCase());
    return;
  }
}

export type KeyEvent =
  | { kind: "digit"; digit: string }
  | { kind: "submit" }
  | { kind: "cancel" }
  | { kind: "backspace" }
  | { kind: "ignore" };

/** 把一个 stdin chunk（Buffer 或字符串）归约为按键事件序列。 */
export function reduceKeyEvents(chunk: Buffer | string): KeyEvent[] {
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  const chars = Array.from(text);
  const events: KeyEvent[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === "\r" || ch === "\n") {
      events.push({ kind: "submit" });
    } else if (ch === "\x03" || ch === "\x1b") {
      const rest = ch === "\x1b" ? chars.slice(i + 1).join("") : "";
      const seq = ch === "\x1b" ? /^(\[[0-9;?]*[A-Za-z~]|O[A-Za-z])/.exec(rest) : null;
      if (seq) {
        events.push({ kind: "ignore" });
        i += seq[0].length;
      } else {
        events.push({ kind: "cancel" });
      }
    } else if (ch === "\x7f") {
      events.push({ kind: "backspace" });
    } else if (/[0-9]/.test(ch)) {
      events.push({ kind: "digit", digit: ch });
    } else {
      events.push({ kind: "ignore" });
    }
  }
  return events;
}

function createInput(): Promise<string | null> {
  if (process.stdin.isTTY) {
    return new Promise((resolveInput) => {
      let buffer = "";
      const render = () => {
        process.stdout.write(`\r选择后端 [1]：${buffer}`);
      };
      const onData = (chunk: Buffer | string) => {
        for (const event of reduceKeyEvents(chunk)) {
          if (event.kind === "submit") {
            process.stdout.write("\n");
            process.stdin.removeListener("data", onData);
            process.stdin.pause();
            resolveInput(buffer.trim() === "" ? null : buffer.trim());
            return;
          }
          if (event.kind === "cancel") {
            process.stdout.write("\n");
            process.stdin.removeListener("data", onData);
            process.stdin.pause();
            resolveInput("esc");
            return;
          }
          if (event.kind === "backspace") {
            buffer = buffer.slice(0, -1);
            render();
            continue;
          }
          if (event.kind === "digit") {
            buffer += event.digit;
            render();
          }
        }
      };
      process.stdin.setEncoding("utf8");
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on("data", onData);
      render();
    });
  }
  wireSharedStdin();
  return new Promise((resolveInput) => {
    process.stdout.write("选择后端 [1]（行模式：回车=默认，数字=序号，r=重检，esc=取消）：\n");
    if (sharedLines.length) {
      const line = sharedLines.shift();
      return resolveInput(
        line === undefined || line.trim() === "" ? null : line.trim().toLowerCase(),
      );
    }
    if (sharedEnded) return resolveInput(null);
    sharedWaiting = resolveInput;
  });
}

/** 统一退出：先关闭 stdin 与全局 fetch 连接池，再退出；否则 Windows 下 process.exit 触发 libuv 断言。 */
async function finish(code: number): Promise<never> {
  try {
    process.stdin.pause();
    process.stdin.destroy();
  } catch {}
  const dispatcher = (
    globalThis as unknown as Record<symbol, { close(): Promise<void>; destroy(): Promise<void> }>
  )[Symbol.for("undici.globalDispatcher.1")];
  if (dispatcher) {
    await Promise.race([
      dispatcher.close().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    await dispatcher.destroy().catch(() => {});
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  process.exit(code);
}

async function pickerFlow(): Promise<void> {
  console.log("正在检测已有 Windows 凭据…");
  let { candidates, slotsError } = await discoverCandidates();
  if (slotsError) {
    console.log(`凭据读取不可用：${slotsError}（需要 Windows 凭据管理器）`);
    await finish(2);
  }

  for (;;) {
    const { lines, verifiedCount } = renderCandidates(candidates);
    console.log(lines.join("\n"));
    console.log(
      "选择本次要打开的后端：Enter=默认项，数字=序号；各后端独立并行，再次运行 WayfinderGraph.cmd 可打开其他平台/账号。R=重检，Esc=退出。",
    );

    if (verifiedCount === 0) {
      const rejected =
        candidates.filter((c) => c.status === "rejected" || c.status === "error").length > 0;
      if (rejected) {
        console.log("");
        console.log(
          `发现 ${[...new Set(candidates.filter((c) => c.status !== "verified").map((c) => c.label))].join("、")} 的现有凭据，但验证失败。`,
        );
        console.log("原因：凭据失效或已撤销。");
        console.log("请在原凭据管理工具中更新认证：");
        for (const hint of externalRecoveryHint(candidates)) console.log(hint);
      } else if (candidates.length === 0) {
        console.log("");
        console.log("未发现已知格式的 Windows 凭据（支持 glab 与 gh 两种已实测格式）。");
        console.log("请先在外部工具完成登录，本工具不内置登录或 token 输入：");
        console.log("- GitLab：glab auth login --hostname <实例地址>");
        console.log("- GitHub：gh auth login");
      } else {
        console.log("");
        console.log("现有凭据均无法验证（网络不可达或不支持的来源）。");
      }
      console.log("更新后按 R 重新检测；按 Esc 退出。");
      const answer = args.candidate != null ? "exit" : await createInput();
      if (answer === "r" || answer === "R") {
        console.log("");
        console.log("正在重新检测…");
        ({ candidates } = await discoverCandidates());
        continue;
      }
      console.log("已取消；未启动任何服务，也未修改凭据。");
      await finish(answer === "esc" ? 0 : 1);
    }

    let selection: number | null = null;
    if (args.candidate != null) {
      const n = Number(args.candidate);
      if (!Number.isInteger(n) || n < 1 || n > verifiedCount) {
        console.error(`--candidate 超出可用候选范围（1..${verifiedCount}）`);
        await finish(2);
      }
      selection = n;
    } else {
      const answer = await createInput();
      if (answer === "esc") {
        console.log("已取消；未启动任何服务，也未修改凭据。");
        await finish(0);
      }
      if (answer === "r" || answer === "R") {
        console.log("");
        console.log("正在重新检测…");
        ({ candidates } = await discoverCandidates());
        continue;
      }
      if (answer === null) selection = 1;
      else if (/^\d+$/.test(answer)) selection = Number(answer);
      else {
        console.log("输入无效；请输入序号（直接回车选默认项）。");
        continue;
      }
    }

    const verified = candidates.filter((c): c is VerifiedCandidate => c.status === "verified");
    const picked = verified[selection - 1];
    if (!picked) {
      console.log(`序号超出范围（1..${verifiedCount}），留在选择步骤。`);
      if (args.candidate != null) await finish(2);
      continue;
    }
    let activeCandidate: VerifiedCandidate = picked;
    if (activeCandidate.stale) {
      const rechecked = await verifySlotNow(activeCandidate);
      if (rechecked.status !== "verified") {
        console.log(
          `${rechecked.label}${rechecked.account ? `（账号槽 ${rechecked.account}）` : ""} 重新验证未通过（${rechecked.status}），请更新凭据后按 R 重检，或选择其他身份。`,
        );
        ({ candidates } = await discoverCandidates());
        if (args.candidate != null) await finish(1);
        continue;
      }
      activeCandidate = rechecked;
    }

    console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION}`);
    await launchTarget(targetOf(activeCandidate), { verifiedHere: true });
    return;
  }
}

async function main(): Promise<void> {
  if (args.verify) {
    const { createHash } = await import("node:crypto");
    try {
      const manifest = parseJsonUnknown(readFileSync(join(PACKAGE_ROOT, "MANIFEST.json"), "utf8"));
      if (
        !isPlainObject(manifest) ||
        manifest.nodeRuntime !== process.version ||
        !Array.isArray(manifest.files) ||
        !manifest.files.length ||
        manifest.productName !== PRODUCT_NAME
      ) {
        throw new Error("运行时或清单不匹配");
      }
      for (const item of manifest.files) {
        if (!isPlainObject(item)) throw new Error("清单条目无效");
        const { path, sha256, bytes } = item;
        if (typeof path !== "string" || !path.split("/").every((part) => /^[\w-][\w.-]*$/.test(part)))
          throw new Error("清单路径无效");
        const contents = readFileSync(join(PACKAGE_ROOT, path));
        if (
          typeof bytes !== "number" ||
          typeof sha256 !== "string" ||
          contents.length !== bytes ||
          createHash("sha256").update(contents).digest("hex") !== sha256
        )
          throw new Error(path);
      }
      console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} · SHA-256 OK · ${manifest.files.length} 个文件`);
    } catch (error) {
      console.error(`发行包校验失败：${errorMessage(error)}。请核对 ZIP 哈希后重新完整解压。`);
      await finish(2);
    }
    await finish(0);
  }
  if (args.help) {
    console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} 启动器
  --data-root <dir>   数据根目录（默认 %LOCALAPPDATA%\\AES\\wayfinder-graph）
  --pick              打开身份选择器（默认直接复用上次身份）
  --import-from <dir> 从旧发行包（Graph）导入配置：搬 backend.json / projects.json / backends.json，缓存不搬
  --candidate <n>     非交互：直接选择第 n 个可用候选
  --slot-prefix <p>   只发现目标名以 <p> 开头的凭据槽（受控验收隔离）
  --diagnose          生成诊断包（版本/身份/最近 synclog/同步摘要/脱敏清单，token 脱敏并计数）
  --verify            离线核对发行清单中的文件与内置运行时
  --list              列出候选与已登记后端，不做交互
  --open              启动后打开浏览器（双击入口默认带上）
  --no-open           不打开浏览器（优先于 --open）`);
    await finish(0);
  }

  // D-04（scene 3）：一条命令产出可直接发出的诊断包并自报脱敏计数；不依赖后端是否在跑。
  if (args.diagnose) {
    console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} · 诊断包`);
    console.log("");
    console.log("  收集中…");
    const { generateDiagnosticsPackage } = await import("../server/lib/diagnose.ts");
    const desktop = join(process.env.USERPROFILE ?? os.homedir(), "Desktop");
    const result = generateDiagnosticsPackage({
      dataRoot,
      outputDir: existsSync(desktop) ? desktop : undefined,
    });
    for (const item of result.collected) console.log(`    ${item}`);
    if (!result.ok) {
      console.error(`  生成失败：${result.error}`);
      await finish(1);
    }
    console.log(`    脱敏 ${result.redactionCount} 处`);
    console.log("");
    console.log(`  已生成：`);
    console.log(
      `  ${result.zipPath}   (${Math.max(1, Math.round((result.zipBytes ?? 0) / 1024))} KB)`,
    );
    console.log("");
    console.log("  分享前请再检查身份、项目和本机路径，按需脱敏。");
    await finish(0);
  }

  console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION}`);
  console.log("");

  // D8：覆盖解压升级——新包脚下有旧 data/ 时自动把配置搬进新数据根（一次性，留标记）。
  const packageData = join(PACKAGE_ROOT, "data");
  if (existsSync(packageData)) {
    try {
      migrateFromPackageData(packageData, "本包内旧 data 目录");
    } catch (error) {
      console.error(`旧数据自动导入失败：${errorMessage(error)}`);
    }
  }
  const importFromOpt = readCliStringOption(args, "import-from");
  if (importFromOpt.kind === "missing-value") {
    console.error("参数错误：--import-from 需要提供目录路径");
    await finish(2);
  }
  if (importFromOpt.kind === "present") {
    const from = resolve(importFromOpt.value);
    if (!existsSync(from)) {
      console.error(`--import-from 路径不存在：${from}`);
      await finish(2);
    }
    const fromData = existsSync(join(from, "data")) ? join(from, "data") : from;
    const moved = migrateFromPackageData(fromData, fromData);
    if (!moved)
      console.log(
        `没有可导入的配置（${fromData}；已导入过的来源会留有 migrated-by-wayfinder-graph.json 标记）。`,
      );
    await finish(0);
  }

  if (args.list) {
    const { candidates } = await discoverCandidates();
    const { lines } = renderCandidates(candidates);
    console.log(lines.join("\n") || "（无已知格式凭据）");
    const registry = readRegistry();
    for (const entry of registry.backends) {
      console.log(
        `backend ${entry.backendId} pid=${entry.pid}${pidAlive(entry.pid) ? "" : "(已退出)"} port=${entry.port} identity=${entry.identityUsername} version=${entry.productVersion ?? "?"} dir=${entry.dataDir}`,
      );
    }
    for (const entry of registry.legacyBackends ?? []) {
      console.log(
        `legacy ${String(entry.backendId ?? "?")} dir=${String(entry.dataDir ?? "?")}（旧包导入留档，不参与复用）`,
      );
    }
    await finish(0);
  }

  firstStartHint();

  const pickExplicitly = Boolean(args.pick) || args.candidate != null;
  if (!pickExplicitly) {
    // 新默认路径（A1/A2）：双击起 hub——首启选身份、切换、添加连接全部在浏览器界面内完成，
    // 控制台零交互；上次连接经 /c/{id}/ 反代自动直入。--pick/--candidate 保留为控制台兜底（A13）。
    await startHubFlow();
    return;
  }
  await pickerFlow();
}

/** 起 hub 并交出首屏 URL（G1 ≤300ms）：同版本 hub 在跑则直接复用（A9 不二启）；
 * 新起时轮询 hub.json 转述接管/顺延话术。hub detached 常驻，launcher 随即退出。 */
async function startHubFlow(): Promise<void> {
  const configuredPort = process.env.GRAPH_HUB_PORT;
  const pinned = configuredPort == null ? null : Number(configuredPort);
  if (pinned != null && (!/^\d+$/.test(configuredPort!) || pinned > 65535))
    throw new Error("GRAPH_HUB_PORT 必须为 0 至 65535 的整数。0 表示自动分配隔离端口。");
  const hubEntry = join(PACKAGE_ROOT, "hub", "hub.ts");
  if (!existsSync(hubEntry)) {
    console.error(`错误：缺少 hub 入口 ${hubEntry}；发行包不完整。`);
    await finish(1);
  }
  const readHub = () => readHubRuntime(dataRoot);
  const healthOf = (port: number) =>
    fetchJson<{ ok: boolean; pid: number; productVersion: string }>(
      `http://127.0.0.1:${port}/api/hub/health`,
      {},
      1200,
    );

  const healthyRecord = async (hub: NonNullable<ReturnType<typeof readHub>>) => {
    if ((pinned && hub.port !== pinned) || !Number.isInteger(hub.port) ||
        hub.port <= 0 || hub.port > 65535 || !pidAlive(hub.pid)) return false;
    if (!await matchesHubRoot(dataRoot, hub.pid, hub.port)) return false;
    const health = await healthOf(hub.port);
    return health?.ok && health.productVersion === PRODUCT_VERSION && health.pid === hub.pid;
  };
  const recorded = readHub();
  if (recorded && await healthyRecord(recorded)) {
    printHandoff(`http://127.0.0.1:${recorded.port}/`);
    console.log(
      `  复用运行中的 hub  pid ${recorded.pid}  port ${recorded.port}   [${sinceStart()}]`,
    );
    await finish(0);
  }

  await prepareLegacyHub(dataRoot);
  const before = readHub();
  const child = spawn(RUNTIME, [hubEntry, "--data-root", dataRoot], {
    cwd: dataRoot,
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.unref();
  console.log(`  hub 启动中…  pid ${child.pid}`);

  // 轮询 hub.json：转述相位消息（接管/顺延），就绪即交出 URL。
  const printed = new Set<string>();
  const deadline = Date.now() + 30000;
  for (;;) {
    const hub = readHub();
    if (hub && hub.pid !== before?.pid && hub.message && !printed.has(hub.message)) {
      printed.add(hub.message);
      console.log(`  ${hub.message}`);
    }
    if (hub?.pid === child.pid && hub?.phase === "ready") {
      printHandoff(`http://127.0.0.1:${hub.port}/`);
      await finish(0);
    }
    if (child.exitCode === 0) {
      if (hub && await healthyRecord(hub)) {
        printHandoff(`http://127.0.0.1:${hub.port}/`);
        await finish(0);
      }
      console.error("  hub 复用后无法确认运行实例。");
      await finish(1);
    }
    if (hub?.phase === "failed" && hub.pid === child.pid) {
      console.error(
        `  hub 启动失败：${hub.message ?? "未知原因"}；日志见 ${join(dataRoot, "logs")}`,
      );
      await finish(1);
    }
    if (child.exitCode != null && child.exitCode !== 0) {
      console.error(
        `  hub 进程异常退出（code ${child.exitCode}）；日志见 ${join(dataRoot, "logs")}`,
      );
      await finish(1);
    }
    if (Date.now() > deadline) {
      console.error(`  hub 未在时限内就绪；日志见 ${join(dataRoot, "logs")}`);
      await finish(1);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

// 直接运行才进入交互主流程；被 import（按键解析单测）时只暴露 reduceKeyEvents。
const invokedDirectly = process.argv[1]
  ? import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  : false;
if (invokedDirectly) {
  main().catch(async (error) => {
    console.error(`启动器失败：${errorStack(error)}`);
    await finish(1);
  });
}
