// Windows 原生凭据发现与读取：只认识已实测的 glab / gh Windows 凭据格式。
// 枚举仅以 glab:* / gh:* 过滤器请求操作系统；读取只按精确目标名。
// token 只留在后端进程内存，不写日志、不进 URL、不回传前端。
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { errors } from "./errors.ts";
import type { ApiError } from "./errors.ts";
import type { Identity } from "../../shared/types.ts";
import { USER_AGENT } from "./product.ts";

const here = dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = join(here, "wincred.ps1");

export type CredentialSourceKind = "windows-glab" | "windows-gh";

export interface ParsedCredentialTarget {
  sourceKind: CredentialSourceKind;
  host: string;
  account: string;
  target: string;
}

export interface CredentialSlot extends ParsedCredentialTarget {
  userName: string | null;
}

/** glab 槽位：glab:<host>:token:<account>；gh 槽位：gh:<host>:<account>（account 均可为空）。
 * host 允许 host:port 形式（受控验收用本地实例）；真实 glab/gh 目标名不含端口，"token" 字面量消歧。 */
export function parseCredentialTarget(target: string): ParsedCredentialTarget | null {
  const glab = /^glab:([^:]+(?::\d+)?):token:(.*)$/.exec(target);
  if (glab) return { sourceKind: "windows-glab", host: glab[1], account: glab[2], target };
  const gh = /^gh:([^:]+(?::\d+)?):([^:]*)$/.exec(target);
  if (gh) return { sourceKind: "windows-gh", host: gh[1], account: gh[2], target };
  return null;
}

interface WincredResult {
  ok: boolean;
  error?: string;
  detail?: string;
  win32?: number;
  slots?: { target: string; type: number; userName?: string | null }[];
  token?: string;
}

function runWincred(command: Record<string, unknown>): Promise<WincredResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );
    } catch (cause) {
      resolve({
        ok: false,
        error: "spawn-failed",
        detail: String((cause as Error | undefined)?.message ?? cause),
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on("data", (c) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c) => (stderr += c.toString("utf8")));
    child.on("error", (cause) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        error: "spawn-failed",
        detail: String((cause as Error | undefined)?.message ?? cause),
      });
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout) as WincredResult);
      } catch {
        resolve({ ok: false, error: "invalid-output", detail: stderr.slice(0, 300) });
      }
    });
    child.stdin.write(`${JSON.stringify(command)}\n`);
    child.stdin.end();
  });
}

/** 列出已知格式的凭据槽位（不含 secret）。 */
export async function listCredentialSlots(): Promise<
  { ok: true; slots: CredentialSlot[] } | { ok: false; error: string; slots: [] }
> {
  if (process.platform !== "win32") return { ok: false, error: "not-windows", slots: [] };
  const result = await runWincred({ op: "enumerate" });
  if (!result.ok) return { ok: false, error: result.error ?? "enumerate-failed", slots: [] };
  const slots: CredentialSlot[] = [];
  for (const slot of result.slots ?? []) {
    if (slot.type !== 1) continue; // 只认 generic credential
    const parsed = parseCredentialTarget(slot.target);
    if (!parsed) continue;
    slots.push({ ...parsed, userName: slot.userName || null });
  }
  return { ok: true, slots };
}

export type ReadCredentialResult =
  | { ok: true; token: string; sourceKind: CredentialSourceKind; host: string; account: string }
  | { ok: false; error: string; detail?: string };

/** 按精确目标名读取 token。 */
export async function readCredentialExact(target: string): Promise<ReadCredentialResult> {
  if (process.platform !== "win32") return { ok: false, error: "not-windows" };
  const parsed = parseCredentialTarget(target);
  if (!parsed) return { ok: false, error: "unsupported-format" };
  const result = await runWincred({ op: "read", target });
  if (!result.ok) {
    if (result.win32 === 1168) return { ok: false, error: "not-found" };
    return { ok: false, error: result.error ?? "read-failed", detail: result.detail };
  }
  const token = typeof result.token === "string" ? result.token.replace(/\0+$/, "").trim() : "";
  if (!token) return { ok: false, error: "empty-credential" };
  return {
    ok: true,
    token,
    sourceKind: parsed.sourceKind,
    host: parsed.host,
    account: parsed.account,
  };
}

/** 仅供验收：创建 / 删除带唯一目标名的隔离测试凭据。 */
export async function writeTestCredential(
  target: string,
  token: string,
  userName = "",
): Promise<WincredResult> {
  return runWincred({ op: "write", target, token, userName });
}

export async function deleteTestCredential(target: string): Promise<WincredResult> {
  return runWincred({ op: "delete", target });
}

export interface ApiOrigin {
  apiBase: string;
  baseUrl: string;
}

/**
 * 无凭据探测 GitLab API origin：只对返回 GitLab 401 JSON 特征的 origin 发送 token，
 * 不向相似 host 或未知服务转发 secret。https 与 http 并行探测（串行会让纯 http 内网
 * 实例先吃满 https 的连接超时）；任一协议拿到 GitLab 指纹即返回。
 */
export async function probeGitLabApiOrigin(host: string): Promise<ApiOrigin | null> {
  // 探测 /version 而不是 /user：同样要求认证、同样回 GitLab 401 JSON 指纹，
  // 但不算进启动期 /user 预算（G5），也不在上游审计里留下一串无凭据的 /user。
  const attempts = [`https://${host}/api/v4/version`, `http://${host}/api/v4/version`];
  // 命中后中止其余探测：否则输掉的一方会作为挂起请求拖住进程退出（undici 连接池排空等待）。
  const loserAbort = new AbortController();
  const probeOnce = async (url: string): Promise<ApiOrigin | null> => {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.any([AbortSignal.timeout(8000), loserAbort.signal]),
      redirect: "error",
    });
    const text = await response.text().catch(() => "");
    if (response.status === 401 && /unauthorized/i.test(text)) {
      return { apiBase: `${new URL(url).origin}/api/v4/`, baseUrl: new URL(url).origin };
    }
    return null; // 有响应但不是 GitLab user 端点特征
  };
  // 先命中先返回：任一协议拿到 GitLab 指纹即结束；全部失败才返回 null（不被最慢协议的超时拖住）。
  return new Promise((resolve) => {
    let pending = attempts.length;
    let settledFlag = false;
    const finish = (value: ApiOrigin | null) => {
      if (!settledFlag) {
        settledFlag = true;
        if (value) loserAbort.abort();
        resolve(value);
      }
    };
    for (const url of attempts) {
      probeOnce(url)
        .then((origin) => {
          if (origin) finish(origin);
        })
        .catch(() => {})
        .finally(() => {
          pending -= 1;
          if (pending === 0) finish(null);
        });
    }
  });
}

export interface VerifySlotResult {
  status: "verified" | "rejected" | "error" | "unreachable";
  reason?: string;
  identity?: Identity;
  token?: string;
}

/** 验证一个槽位并返回候选（verified / rejected / unreachable）。token 不进入返回值。 */
export async function verifySlot({
  slot,
  apiBase,
  fetchUser,
}: {
  slot: ParsedCredentialTarget;
  apiBase: string;
  fetchUser: (apiBase: string, token: string) => Promise<Identity>;
}): Promise<VerifySlotResult> {
  const read = await readCredentialExact(slot.target);
  if (!read.ok) return { status: "error", reason: read.error ?? "read-failed" };
  try {
    const user = await fetchUser(apiBase, read.token);
    return {
      status: "verified",
      identity: { id: user.id, username: user.username, name: user.name ?? undefined },
      token: read.token,
    };
  } catch (error) {
    if ((error as { kind?: string })?.kind === "auth")
      return { status: "rejected", reason: "credential-rejected", token: read.token };
    return { status: "unreachable", reason: (error as { kind?: string })?.kind ?? "network" };
  }
}

/** 启动器写入 backend.json 的 auth 段形状。 */
export interface AuthConfig {
  adapter: string;
  host?: string;
  account?: string | null;
  sourceKind?: CredentialSourceKind;
  token?: string;
  expectedIdentity?: { id: number | string; username: string } | null;
}

/** 与 adapters.ts 的 resolveCredential 对齐的 Windows 原生适配器入口。
 * account 语义：undefined=未绑定（槽位须唯一）；""=空账号槽；其他值=精确账号槽。
 * 绑定了账号就只读该槽，不跟随外部工具的 active 槽切换。 */
export async function resolveWindowsCredential(
  auth: AuthConfig,
  apiBase: string,
): Promise<
  | { token: string; provider: CredentialSourceKind; slot: { host: string; account: string } }
  | { error: ApiError }
> {
  const wantedKind: CredentialSourceKind =
    auth.sourceKind ?? (auth.adapter === "windows-gh" ? "windows-gh" : "windows-glab");
  const slots = await listCredentialSlots();
  if (!slots.ok) return { error: errors.authRequired(auth.host ?? "windows") };
  const match = slots.slots.filter(
    (s) => s.sourceKind === wantedKind && (!auth.host || s.host === auth.host),
  );
  let exact: CredentialSlot | null = null;
  if (auth.account != null) exact = match.find((s) => s.account === auth.account) ?? null;
  else if (match.length === 1) exact = match[0];
  if (!exact) {
    return match.length
      ? { error: errors.authRequired(`${auth.host ?? ""}（该实例有多个账号槽，需明确选择其一）`) }
      : { error: errors.authRequired(auth.host ?? "windows") };
  }
  const read = await readCredentialExact(exact.target);
  if (!read.ok) return { error: errors.authRequired(auth.host ?? exact.host) };
  return {
    token: read.token,
    provider: exact.sourceKind,
    slot: { host: exact.host, account: exact.account },
  };
}
