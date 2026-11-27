// 本机既有认证适配器：只在后端进程内取 token，不写日志、不进 URL、不回传前端。
// glab 适配器经 glab CLI（keyring/config）读取；static-token 供受控环境（测试/内部固定令牌）使用。
import { spawn } from "node:child_process";
import { errors } from "./errors.ts";
import type { ApiError } from "./errors.ts";
import type { Identity } from "../../shared/types.ts";
import type { AuthConfig } from "./credentials.ts";

interface RunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], timeoutMs = 15000): Promise<RunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch {
      resolve({ ok: false, code: null, stdout: "", stderr: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (c) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c) => (stderr += c.toString("utf8")));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

function parseGlabToken(text: string): string | null {
  // 输出行形如 "✓ Token: glpat-xxxx" 或 "Token: xxxx"；只取凭据本体。
  const line = text.split(/\r?\n/).find((l) => /token/i.test(l) && /[A-Za-z0-9_-]{20,}/.test(l));
  if (!line) return null;
  const m = line.match(/([A-Za-z0-9_-]{20,})\s*$/);
  return m ? m[1] : null;
}

/** 适配器检测结果：ready（含 token，仅内存使用）/ 结构化错误。 */
export async function resolveCredential(
  auth: AuthConfig,
  apiBase: string,
): Promise<{ token: string; provider: string } | { error: ApiError }> {
  void apiBase;
  if (auth.adapter === "static-token") {
    if (!auth.token) return { error: errors.authRequired("static-token") };
    return { token: auth.token, provider: "static-token" };
  }
  if (auth.adapter === "glab") {
    const host = auth.host ?? "";
    const version = await run("glab", ["--version"]);
    if (!version.ok) return { error: errors.adapterMissing(host) };
    const status = await run("glab", ["auth", "status", "--hostname", host, "--show-token"]);
    if (!status.ok) {
      const notLoggedIn = /not logged in|no token|not authenticated|not configured/i.test(
        status.stderr + status.stdout,
      );
      if (notLoggedIn || /✗/.test(status.stdout)) return { error: errors.authRequired(host) };
      return { error: errors.upstreamUnavailable("glab auth status 调用失败") };
    }
    const token = parseGlabToken(status.stdout + status.stderr);
    if (!token) return { error: errors.authRequired(host) };
    return { token, provider: "glab" };
  }
  return { error: errors.adapterMissing(String(auth.adapter ?? "unknown")) };
}

/** 验证 token 并返回身份；401 → 失效；身份与绑定不符 → identityChanged。 */
export async function verifyIdentity(
  { fetchUser }: { fetchUser: (credential: { token: string }) => Promise<Identity> },
  credential: { token: string },
  expectedIdentity: { id: number | string; username: string } | null,
): Promise<{ identity: Identity } | { error: ApiError }> {
  const user = await fetchUser(credential);
  if (expectedIdentity && String(expectedIdentity.id) !== String(user.id)) {
    return { error: errors.identityChanged(expectedIdentity, user) };
  }
  return { identity: user };
}
