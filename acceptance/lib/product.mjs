// 产品后端启动器：隔离数据目录 + 固定 token 适配器（受控数据源），捕获 PID，只停止自己启动的进程。
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PRODUCT_ROOT = join(here, "..", "..");
export const SERVER_ENTRY = join(PRODUCT_ROOT, "server", "index.ts");
export const WEB_ROOT = join(PRODUCT_ROOT, "web");

export async function startBackend({
  sourceBaseUrl,
  apiBase,
  baseUrl,
  platform = "gitlab",
  token,
  account,
  dataDir,
  port = 0,
  auditBatchSize = 25,
  fullEvery = 10,
  intervalScale,
  backendId = "acceptance-backend",
  adapter = "static-token",
  env = process.env,
  expectedIdentity = undefined,
  packageDir,
  /** 额外 node 参数（如 --import 独立的写盘审计预加载），不改产品代码。 */
  nodeArgs = [],
}) {
  mkdirSync(dataDir, { recursive: true });
  const effectiveBaseUrl =
    baseUrl ?? (platform === "github" ? "https://github.com" : sourceBaseUrl);
  const source = { platform, baseUrl: effectiveBaseUrl };
  if (apiBase) source.apiBase = apiBase;
  const config = {
    backendId,
    source,
    auth:
      adapter === "static-token"
        ? { adapter, token }
        : {
            adapter,
            host: new URL(effectiveBaseUrl).host,
            ...(account != null ? { account } : {}),
          },
    listen: { host: "127.0.0.1", port },
    sync: { auditBatchSize, fullEvery, ...(intervalScale != null ? { intervalScale } : {}) },
  };
  if (expectedIdentity) config.auth.expectedIdentity = expectedIdentity;
  writeFileSync(join(dataDir, "backend.json"), JSON.stringify(config, null, 2), "utf8");

  const child = spawn(
    packageDir ? join(packageDir, "runtime", "node.exe") : process.execPath,
    [
      ...nodeArgs,
      packageDir ? join(packageDir, "server", "index.ts") : SERVER_ENTRY,
      "--data-dir",
      dataDir,
      "--port",
      String(port),
      "--web-root",
      packageDir ? join(packageDir, "web") : WEB_ROOT,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env,
      windowsHide: true,
    },
  );
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (c) => stdout.push(c.toString()));
  child.stderr.on("data", (c) => stderr.push(c.toString()));

  // 先探 health；port=0 时从输出解析实际端口。
  let actualPort = port;
  const health = await (async () => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      if (child.exitCode != null)
        throw new Error(`backend exited early: ${stderr.join("") || stdout.join("")}`);
      if (!actualPort) {
        const m = stdout.join("").match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) actualPort = Number(m[1]);
      }
      if (actualPort) {
        try {
          const response = await fetch(`http://127.0.0.1:${actualPort}/api/health`);
          if (response.ok) return await response.json();
        } catch {
          /* retry */
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(
      `backend did not become healthy; stdout=${stdout.join("")} stderr=${stderr.join("")}`,
    );
  })();

  const backendBaseUrl = `http://127.0.0.1:${actualPort}`;
  const api = async (path, init) => {
    const response = await fetch(`${backendBaseUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  };

  return {
    pid: child.pid,
    child,
    baseUrl: backendBaseUrl,
    port: actualPort,
    dataDir,
    stdout,
    stderr,
    api,
    async stop() {
      if (child.exitCode != null) return;
      try {
        await api("/api/backend/shutdown", { method: "POST" });
      } catch {
        /* shutdown endpoint 不可达时回退到 kill 自己的子进程 */
      }
      await new Promise((resolve) => {
        const timer = setTimeout(() => child.kill(), 3000);
        child.on("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}
