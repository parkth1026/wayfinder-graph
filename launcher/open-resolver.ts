// wayfinder open 解析器：目标地址 / 工作树 → 所属 Hub → 本地身份清单匹配 → 连接唤醒与身份核验 → 目标地址。
// 不变量：地址校验先于任何服务启动；匹配阶段只读本地（零上游）；GET 不产生副作用，唤醒统一走 POST；
// 不猜测项目 ID 或账号——候选不完整时交给 Hub 选择页或前端确认。
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { PRODUCT_VERSION } from "../server/lib/product.ts";
import { prepareLegacyHub } from "./legacy-hub.ts";
import { matchesHubRoot } from "../server/lib/data-dir-owner.ts";
import { identitiesDirPath, readHubRuntime, readRegistry, runtimeDirPath } from "../server/lib/registry.ts";
import { pidAlive } from "../server/lib/runtime.ts";
import type {
  BackendInfo,
  HubConnectionCard,
  HubConnectionsResponse,
  HubHealthResponse,
  HubStartResponse,
  Platform,
} from "../shared/types.ts";

export type OpenErrorCode =
  | "INVALID_ARGS"
  | "INVALID_TARGET_URL"
  | "UNSUPPORTED_PR_MR_URL"
  | "NOT_A_GIT_REPO"
  | "NO_GIT_REMOTE"
  | "AMBIGUOUS_GIT_REMOTE"
  | "HUB_START_FAILED"
  | "CONNECTION_START_FAILED"
  | "ORCA_CLI_FAILED";

const USAGE_CODES = new Set<OpenErrorCode>([
  "INVALID_ARGS",
  "INVALID_TARGET_URL",
  "UNSUPPORTED_PR_MR_URL",
  "NOT_A_GIT_REPO",
  "NO_GIT_REMOTE",
  "AMBIGUOUS_GIT_REMOTE",
]);

export class OpenError extends Error {
  readonly code: OpenErrorCode;
  readonly retryable: boolean;
  readonly candidates: string[] | null;
  constructor(code: OpenErrorCode, message: string, retryable = false, candidates: string[] | null = null) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.candidates = candidates;
  }
  get exitCode(): 1 | 2 {
    return USAGE_CODES.has(this.code) ? 2 : 1;
  }
  toJSON() {
    return { code: this.code, message: this.message, retryable: this.retryable, candidates: this.candidates };
  }
}

export interface OpenTarget {
  kind: "issue" | "project";
  platform: Platform;
  host: string;
  projectPath: string;
  iid: number | null;
}

export type Resolution = "direct" | "confirm-add-project" | "pick-connection" | "add-connection";

// ── 1. 目标地址解析（纯函数，无网络、无文件写） ──

const SEGMENT = /^[A-Za-z0-9_.~-]+$/;
const MAX_IID = 2147483647;
const PR_MESSAGE = "Pull Request / Merge Request 链接不在 Wayfinder Issue 阅读范围。";

function invalidTarget(message = "目标地址不是可识别的仓库或事项地址。"): OpenError {
  return new OpenError("INVALID_TARGET_URL", message);
}

function parseIid(raw: string): number {
  if (!/^\d{1,10}$/.test(raw)) throw invalidTarget("事项编号无效。");
  const iid = Number(raw);
  if (!Number.isSafeInteger(iid) || iid < 1 || iid > MAX_IID) throw invalidTarget("事项编号超出范围。");
  return iid;
}

function projectPathOf(segments: string[]): string {
  const parts = [...segments];
  if (parts.length) parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/i, "");
  if (parts.length < 2 || parts.some((part) => !part || part === "." || part === ".." || !SEGMENT.test(part)))
    throw invalidTarget();
  return parts.join("/");
}

function pathSegments(pathname: string): string[] {
  const out: string[] = [];
  for (const raw of pathname.split("/")) {
    if (!raw) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      throw invalidTarget("目标地址编码无效。");
    }
    if (decoded === "." || decoded === ".." || !SEGMENT.test(decoded)) throw invalidTarget();
    out.push(decoded);
  }
  return out;
}

/** 平台判定：github.com 为 GitHub；本数据根登记过的主机按登记平台；其余按自托管 GitLab。 */
export type PlatformOf = (host: string) => Platform;
export const defaultPlatformOf: PlatformOf = (host) => (host === "github.com" ? "github" : "gitlab");

export function parseTargetUrl(raw: string, platformOf: PlatformOf = defaultPlatformOf): OpenTarget {
  if (!raw.trim()) throw new OpenError("INVALID_ARGS", "目标参数为空。");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalidTarget("目标地址无法解析。");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalidTarget("仅支持 http/https 平台地址。");
  if (url.username || url.password) throw invalidTarget("目标地址不得包含用户信息。");
  const host = url.host.toLowerCase();
  if (!host) throw invalidTarget();
  const platform = platformOf(host);
  const segments = pathSegments(url.pathname);
  if (platform === "github") {
    if (segments.length < 2) throw invalidTarget();
    const projectPath = projectPathOf(segments.slice(0, 2));
    const rest = segments.slice(2);
    if (rest[0] === "pull" || rest[0] === "pulls") throw new OpenError("UNSUPPORTED_PR_MR_URL", PR_MESSAGE);
    if (rest[0] === "issues" && rest.length >= 2)
      return { kind: "issue", platform, host, projectPath, iid: parseIid(rest[1]) };
    return { kind: "project", platform, host, projectPath, iid: null };
  }
  const dash = segments.indexOf("-");
  let projectSegments = dash >= 0 ? segments.slice(0, dash) : segments;
  let rest = dash >= 0 ? segments.slice(dash + 1) : [];
  if (dash < 0 && segments.length >= 4) {
    const kind = segments[segments.length - 2];
    if (kind === "merge_requests" || kind === "issues") {
      projectSegments = segments.slice(0, -2);
      rest = segments.slice(-2);
    }
  }
  if (rest[0] === "merge_requests") throw new OpenError("UNSUPPORTED_PR_MR_URL", PR_MESSAGE);
  const projectPath = projectPathOf(projectSegments);
  if ((rest[0] === "issues" || rest[0] === "work_items") && rest.length >= 2)
    return { kind: "issue", platform, host, projectPath, iid: parseIid(rest[1]) };
  return { kind: "project", platform, host, projectPath, iid: null };
}

/** 平台原页规范地址（不含查询串与锚点），只用于提示「另开原目标」。 */
export function canonicalTargetUrl(target: OpenTarget, scheme = "https"): string {
  const base = `${scheme}://${target.host}/${target.projectPath}`;
  if (target.iid == null) return base;
  return target.platform === "github" ? `${base}/issues/${target.iid}` : `${base}/-/issues/${target.iid}`;
}

// ── 2. Git 远程解析（仅本地只读 git 子进程） ──

function git(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    timeout: 10_000,
  });
  return { ok: result.status === 0, stdout: (result.stdout ?? "").trim() };
}

export function assertDirectory(cwd: string): string {
  const dir = resolve(cwd);
  let ok = false;
  try {
    ok = statSync(dir).isDirectory();
  } catch {}
  if (!ok) throw new OpenError("INVALID_ARGS", "--cwd 指定的目录不存在。");
  return dir;
}

/** 工作树根（非 Git 目录返回目录自身）。 */
export function worktreeRoot(cwd: string): string {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  return top.ok && top.stdout ? resolve(top.stdout) : resolve(cwd);
}

/** 远程地址 → { scheme, host, path }。SSH 传输用户与端口不属于网页地址；HTTP(S) 内嵌凭据丢弃、端口保留。 */
export function parseRemoteUrl(remote: string): { scheme: "https" | "http"; host: string; path: string } | null {
  const text = remote.trim();
  const scp = text.match(/^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(?!\/\/)(.+)$/);
  if (scp && !/^[A-Za-z]$/.test(scp[1])) return { scheme: "https", host: scp[1].toLowerCase(), path: scp[2] };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol === "ssh:" || url.protocol === "git+ssh:")
    return { scheme: "https", host: url.hostname.toLowerCase(), path: url.pathname };
  if (url.protocol === "https:" || url.protocol === "http:")
    return { scheme: url.protocol === "http:" ? "http" : "https", host: url.host.toLowerCase(), path: url.pathname };
  return null;
}

export function resolveGitTarget(cwd: string, remoteName: string | null, platformOf: PlatformOf = defaultPlatformOf): OpenTarget & { remote: string; worktree: string } {
  const dir = assertDirectory(cwd);
  const top = git(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.stdout) throw new OpenError("NOT_A_GIT_REPO", "当前目录不是 Git 仓库。");
  const listed = git(dir, ["remote"]);
  const remotes = listed.ok ? listed.stdout.split(/\r?\n/).map((r) => r.trim()).filter(Boolean) : [];
  if (!remotes.length) throw new OpenError("NO_GIT_REMOTE", "当前仓库没有配置 git remote。");
  let chosen: string;
  if (remoteName != null) {
    if (!remotes.includes(remoteName))
      throw new OpenError("INVALID_ARGS", `--remote 指定的远程不存在：${remoteName}`, false, [...remotes].sort());
    chosen = remoteName;
  } else if (remotes.includes("origin")) chosen = "origin";
  else if (remotes.length === 1) chosen = remotes[0];
  else
    throw new OpenError(
      "AMBIGUOUS_GIT_REMOTE",
      "当前仓库未配置 origin 且存在多个 git remote，请用 --remote <name> 指定。",
      false,
      [...remotes].sort(),
    );
  const url = git(dir, ["remote", "get-url", chosen]);
  const parsed = url.ok ? parseRemoteUrl(url.stdout) : null;
  if (!parsed) throw invalidTarget(`远程 ${chosen} 不是可识别的平台仓库地址。`);
  const platform = platformOf(parsed.host);
  const segments = pathSegments(parsed.path);
  const projectPath = projectPathOf(platform === "github" && segments.length !== 2 ? [] : segments);
  return { kind: "project", platform, host: parsed.host, projectPath, iid: null, remote: chosen, worktree: resolve(top.stdout) };
}

// ── 3. 数据根与主机平台（只读本地登记） ──

export function defaultDataRoot(): string {
  const base = process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? ".", "AppData", "Local");
  return join(base, "AES", "wayfinder-graph");
}

export function registeredHosts(dataRoot: string): Map<string, Platform> {
  const hosts = new Map<string, Platform>();
  for (const entry of readRegistry(dataRoot).backends)
    if (entry.host && (entry.platform === "github" || entry.platform === "gitlab"))
      hosts.set(entry.host.toLowerCase(), entry.platform);
  const dir = identitiesDirPath(dataRoot);
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      try {
        const config = JSON.parse(readFileSync(join(dir, name, "backend.json"), "utf8")) as {
          source?: { platform?: Platform; baseUrl?: string };
        };
        const platform = config.source?.platform;
        if (!config.source?.baseUrl || (platform !== "github" && platform !== "gitlab")) continue;
        const host = new URL(config.source.baseUrl).host.toLowerCase();
        if (!hosts.has(host)) hosts.set(host, platform);
      } catch {}
    }
  }
  return hosts;
}

export function registeredPlatformOf(dataRoot: string): PlatformOf {
  const hosts = registeredHosts(dataRoot);
  return (host) => (host === "github.com" ? "github" : hosts.get(host) ?? "gitlab");
}

// ── 4. Hub 发现与冷启动 ──

export interface HubHandle {
  port: number;
  coldStarted: boolean;
}

const HUB_PORT_RANGE = "17600–17609";

async function requestJson<T>(url: string, init: RequestInit = {}, timeoutMs = 3000): Promise<{ status: number; body: T | null }> {
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let body: T | null = null;
  try {
    body = text ? (JSON.parse(text) as T) : null;
  } catch {}
  return { status: response.status, body };
}

async function healthOf(port: number): Promise<HubHealthResponse | null> {
  try {
    const { status, body } = await requestJson<HubHealthResponse>(`http://127.0.0.1:${port}/api/hub/health`, {}, 1500);
    return status === 200 && body?.ok ? body : null;
  } catch {
    return null;
  }
}

/** 归属证明：hub.json 记录的 pid 存活，且该端口健康回执的 pid/端口/版本与记录一致。 */
async function ownedHub(dataRoot: string): Promise<number | null> {
  const record = readHubRuntime(dataRoot);
  if (!record || !record.port || !pidAlive(record.pid) || record.productVersion !== PRODUCT_VERSION) return null;
  if (record.phase && record.phase !== "ready") return null;
  if (!await matchesHubRoot(dataRoot, record.pid, record.port)) return null;
  const health = await healthOf(record.port);
  if (!health || health.pid !== record.pid || health.port !== record.port || health.productVersion !== PRODUCT_VERSION)
    return null;
  return record.port;
}

const HUB_START_LOCK_STALE_MS = 20_000;

/** 同数据根冷启互斥：持锁者启动 Hub，其余请求等待并复用。锁主进程已退出或锁超时即视为残留，可接管。 */
function tryHubStartLock(dataRoot: string): (() => void) | null {
  const dir = runtimeDirPath(dataRoot);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "hub-start.lock");
  try {
    const fd = openSync(path, "wx");
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return () => {
      try {
        if (readFileSync(path, "utf8") === String(process.pid)) rmSync(path, { force: true });
      } catch {}
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  try {
    const owner = Number(readFileSync(path, "utf8"));
    const age = Date.now() - statSync(path).mtimeMs;
    if ((Number.isInteger(owner) && owner > 0 && !pidAlive(owner)) || age > HUB_START_LOCK_STALE_MS)
      rmSync(path, { force: true });
  } catch {}
  return null;
}

export async function discoverHub(
  dataRoot: string,
  packageRoot: string,
  progress: (line: string) => void = () => {},
): Promise<HubHandle> {
  const existing = await ownedHub(dataRoot);
  if (existing != null) return { port: existing, coldStarted: false };
  const waitUntil = Date.now() + 20_000;
  for (;;) {
    const release = tryHubStartLock(dataRoot);
    if (release) {
      try {
        const owned = await ownedHub(dataRoot);
        if (owned != null) return { port: owned, coldStarted: false };
        return await spawnHub(dataRoot, packageRoot, progress);
      } finally {
        release();
      }
    }
    const owned = await ownedHub(dataRoot);
    if (owned != null) return { port: owned, coldStarted: false };
    if (Date.now() >= waitUntil)
      throw new OpenError("HUB_START_FAILED", "本机 Hub 启动失败，请查看数据根 logs 目录中的 hub 日志后重试。", true);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function spawnHub(
  dataRoot: string,
  packageRoot: string,
  progress: (line: string) => void,
): Promise<HubHandle> {
  const started = performance.now();
  progress("正在启动本机 Hub…");
  await prepareLegacyHub(dataRoot);
  const entry = join(packageRoot, "hub", "hub.ts");
  const child = spawn(process.execPath, [entry, "--data-root", dataRoot, "--owned-only"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    cwd: packageRoot,
  });
  let exitCode: number | null = null;
  let spawnError: Error | null = null;
  child.once("exit", (code) => {
    exitCode = code ?? 1;
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  child.unref();
  const deadline = Date.now() + 15_000;
  const done = (port: number, cold: boolean): HubHandle => {
    progress(`正在启动本机 Hub… 就绪 (127.0.0.1:${port}, ${((performance.now() - started) / 1000).toFixed(2)}s)`);
    return { port, coldStarted: cold };
  };
  while (Date.now() < deadline) {
    if (spawnError) break;
    const record = readHubRuntime(dataRoot);
    if (record && record.pid === child.pid && record.phase === "ready" && record.port) {
      const health = await healthOf(record.port);
      if (health?.pid === child.pid) return done(record.port, true);
    }
    if (exitCode != null) {
      // 0 = 本数据根已有同版本实例（并发冷启另一方先就绪）；3 = 端口耗尽；其他 = 启动失败。
      const reused = await ownedHub(dataRoot);
      if (reused != null) return done(reused, false);
      if (exitCode === 3) {
        const pinned = process.env.GRAPH_HUB_PORT;
        throw new OpenError(
          "HUB_START_FAILED",
          pinned
            ? `本机端口 ${pinned} 被外部进程占用，Hub 无法绑定端口。`
            : `本机端口 ${HUB_PORT_RANGE} 均被外部进程占用，Hub 无法绑定端口。`,
          true,
        );
      }
      if (exitCode !== 0) break;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  if (exitCode == null && !spawnError) {
    try {
      process.kill(child.pid!, 0) && process.kill(child.pid!);
    } catch {}
  }
  throw new OpenError("HUB_START_FAILED", "本机 Hub 启动失败，请查看数据根 logs 目录中的 hub 日志后重试。", true);
}

// ── 5. 连接匹配（只读 Hub 连接摘要；零上游） ──

export async function readConnections(port: number): Promise<HubConnectionCard[]> {
  try {
    const { status, body } = await requestJson<HubConnectionsResponse>(`http://127.0.0.1:${port}/api/hub/connections`);
    if (status === 200 && body && Array.isArray(body.connections)) return body.connections;
  } catch {}
  throw new OpenError("HUB_START_FAILED", "Hub 已启动但无法读取连接列表。", true);
}

export interface Match {
  resolution: Resolution;
  card: HubConnectionCard | null;
  projectId: number | null;
}

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function matchConnection(target: OpenTarget, cards: HubConnectionCard[]): Match {
  const candidates = cards.filter(
    (card) => !card.directOnly && card.platform === target.platform && card.host.toLowerCase() === target.host,
  );
  if (!candidates.length) return { resolution: "add-connection", card: null, projectId: null };
  const hitOf = (card: HubConnectionCard) => card.localProjects?.find((p) => samePath(p.path, target.projectPath));
  if (candidates.length === 1) {
    const hit = hitOf(candidates[0]);
    return hit
      ? { resolution: "direct", card: candidates[0], projectId: hit.id }
      : { resolution: "confirm-add-project", card: candidates[0], projectId: null };
  }
  // 多账号：全部候选清单可证明（非空）且恰一个命中才自动选；含未知归属时一律交给选择页。
  if (candidates.every((card) => card.localProjects?.length)) {
    const hits = candidates.filter((card) => hitOf(card));
    if (hits.length === 1) return { resolution: "direct", card: hits[0], projectId: hitOf(hits[0])!.id };
  }
  return { resolution: "pick-connection", card: null, projectId: null };
}

// ── 6. 唤醒、身份核验与路径 → ID 复核 ──

export interface WakeResult {
  startedNow: boolean;
  ready: boolean;
  backend: BackendInfo | null;
}

function startFailed(message: string, retryable = true): OpenError {
  return new OpenError("CONNECTION_START_FAILED", message, retryable);
}

export async function wakeConnection(
  port: number,
  card: HubConnectionCard,
  progress: (line: string) => void = () => {},
  boundMs = 15_000,
): Promise<WakeResult> {
  const base = `http://127.0.0.1:${port}`;
  const id = card.connectionId;
  const started = performance.now();
  let start: { status: number; body: (HubStartResponse & { error?: { message?: string } }) | null };
  try {
    start = await requestJson(`${base}/api/hub/connections/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectionId: id }),
    }, 20_000);
  } catch {
    throw startFailed("连接启动请求未得到 Hub 回执。");
  }
  if (start.status !== 200 || !start.body || start.body.connectionId !== id)
    throw startFailed(start.body?.error?.message ?? "连接启动失败。");
  if (start.body.entry !== `/c/${encodeURIComponent(id)}/` && start.body.entry !== `/c/${id}/`)
    throw startFailed("连接返回的入口与所选连接不一致。", false);
  const startedNow = start.body.spawned === true;
  if (startedNow) progress(`正在唤醒连接 ${card.host} (@${card.identityUsername})…`);
  const deadline = Date.now() + boundMs;
  let ready = start.body.status === "ready";
  while (!ready && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    let status: { status: number; body: { status?: string; error?: { message?: string; code?: string } } | null };
    try {
      status = await requestJson(`${base}/api/hub/connections/${encodeURIComponent(id)}/status`);
    } catch {
      continue;
    }
    const state = status.body?.status;
    if (state === "ready") ready = true;
    else if (state === "auth-failed")
      throw startFailed(`凭据已失效，请恢复 @${card.identityUsername} 的凭据后重试。`);
    else if (state === "start-failed" || state === "takeover-refused" || state === "stopped")
      throw startFailed(status.body?.error?.message ?? "连接启动失败。");
  }
  if (!ready) return { startedNow, ready: false, backend: null };
  const backend = await requestJson<BackendInfo>(`${base}/c/${encodeURIComponent(id)}/api/backend`).catch(() => null);
  const info = backend?.status === 200 ? backend.body : null;
  if (!info) throw startFailed("连接已启动，但无法读取运行身份。");
  if (info.auth?.status === "error")
    throw startFailed(`凭据已失效，请恢复 @${card.identityUsername} 的凭据后重试。`);
  if (String(info.identityId ?? "") !== String(card.identityId) || info.platform !== card.platform)
    throw startFailed(`连接实际身份与所选账号 @${card.identityUsername} 不一致，已停止打开。`, false);
  if (startedNow)
    progress(`正在唤醒连接 ${card.host} (@${card.identityUsername})… 就绪 (${((performance.now() - started) / 1000).toFixed(2)}s)`);
  return { startedNow, ready: true, backend: info };
}

/** 路径 → 数字 ID 须在该身份下复核：读取连接本地项目列表（不访问上游）。 */
export async function verifyProjectId(port: number, connectionId: string, projectPath: string, projectId: number): Promise<boolean> {
  try {
    const { status, body } = await requestJson<{ projects?: Array<{ id: number | string; path: string; membership?: boolean }> }>(
      `http://127.0.0.1:${port}/c/${encodeURIComponent(connectionId)}/api/projects`,
    );
    if (status !== 200 || !Array.isArray(body?.projects)) return false;
    return body.projects.some(
      (p) => String(p.id) === String(projectId) && samePath(p.path, projectPath) && p.membership !== false,
    );
  } catch {
    return false;
  }
}

// ── 7. 目标地址 ──

export function destinationUrl(port: number, resolution: Resolution, target: OpenTarget, connectionId: string | null, projectId: number | null): string {
  const hub = `http://127.0.0.1:${port}`;
  const issue = target.iid != null ? `&issue=${target.iid}` : "";
  if (resolution === "direct") return `${hub}/c/${encodeURIComponent(connectionId!)}/?project=${projectId}&view=graph${issue}`;
  if (resolution === "confirm-add-project")
    return `${hub}/c/${encodeURIComponent(connectionId!)}/?project=${encodeURIComponent(target.projectPath)}&view=graph${issue}`;
  const open =
    `${hub}/?openHost=${encodeURIComponent(target.host)}&openProject=${encodeURIComponent(target.projectPath)}` +
    (target.iid != null ? `&openIssue=${target.iid}` : "") +
    "&openView=graph";
  return resolution === "add-connection" ? `${open}&add=1` : open;
}

// ── 8. 解析全流程 ──

export interface ResolveResult {
  resolution: Resolution;
  target: OpenTarget & { projectId: number | null };
  hub: HubHandle;
  connection: { connectionId: string; startedNow: boolean } | null;
  destinationUrl: string;
  timings: { connectionReadyMs: number | null };
}

export async function resolveOpen(options: {
  target: OpenTarget;
  dataRoot: string;
  packageRoot: string;
  progress?: (line: string) => void;
  startedAt?: number;
}): Promise<ResolveResult> {
  const progress = options.progress ?? (() => {});
  const startedAt = options.startedAt ?? performance.now();
  const { target } = options;
  const hub = await discoverHub(options.dataRoot, options.packageRoot, progress);
  const cards = await readConnections(hub.port);
  const match = matchConnection(target, cards);
  let resolution = match.resolution;
  let projectId = match.projectId;
  let connection: ResolveResult["connection"] = null;
  let connectionReadyMs: number | null = null;
  if (match.card) {
    const wake = await wakeConnection(hub.port, match.card, progress);
    connection = { connectionId: match.card.connectionId, startedNow: wake.startedNow };
    if (wake.ready) connectionReadyMs = performance.now() - startedAt;
    if (resolution === "direct" && projectId != null && wake.ready &&
        !(await verifyProjectId(hub.port, match.card.connectionId, target.projectPath, projectId))) {
      resolution = "confirm-add-project";
      projectId = null;
    }
    if (resolution === "direct" && !wake.ready) {
      // 启动中无法复核 ID：保守用路径，由页面在该身份下映射。
      resolution = "confirm-add-project";
      projectId = null;
    }
  }
  return {
    resolution,
    target: { ...target, projectId },
    hub,
    connection,
    destinationUrl: destinationUrl(hub.port, resolution, target, connection?.connectionId ?? null, projectId),
    timings: { connectionReadyMs },
  };
}
