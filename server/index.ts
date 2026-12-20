#!/usr/bin/env node
// 启动一个本机只读 Graph 后端。
// 用法：node server/index.ts --data-dir <dir> [--port N] [--web-root <dir>]
// 配置：<dataDir>/backend.json 定义绑定的 GitLab 实例与认证适配器；一后端一身份。
// 停止：POST /api/backend/shutdown 或结束本进程；只影响本后端。
// 死因可查（E1）：日志器与异常钩子最先就位，业务模块在其后动态加载——配置损坏、模块加载失败
// 这类「还没进入业务就死」的情况同样落盘；上一次没有退出记录的运行在下次启动时补记。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { PRODUCT_NAME, PRODUCT_VERSION } from "./lib/product.ts";
import { acquireDataDir, configDigest } from "./lib/data-dir-owner.ts";
import { FileLogger } from "./lib/logger.ts";
import { detectUncleanExit, readRuntime, writeRuntime } from "./lib/runtime.ts";
import type { RuntimeRecord } from "./lib/runtime.ts";
import type { BackendConfig } from "./lib/api.ts";

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key.startsWith("--"))
      out[key.slice(2)] = argv[i + 1]?.startsWith("--") || !argv[i + 1] ? true : argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(`${PRODUCT_NAME} 本机只读后端
  --data-dir <dir>    后端数据目录（backend.json / projects.json / 快照 / synclog）
  --port <n>          覆盖配置端口（默认取配置，再默认 8176）
  --web-root <dir>    前端静态目录（默认 <包>/web）
  --log-dir <dir>     日志目录（默认：数据根 logs\\，数据目录不在 identities\\ 下时为 <数据目录>\\logs）
  --init-gitlab <url> 初始化配置：绑定该 GitLab 实例，使用 glab 适配器
  --init-github       初始化配置：绑定 github.com，读取本机 gh 格式凭据
  --init-glab-native <url> 初始化配置：绑定该 GitLab 实例，原生读取本机 glab 格式凭据
  --init-token <t>    初始化配置：使用固定 token 适配器（受控环境）
  --probe-identity --slot-target <t> --api-base <url>
                      一次性身份探测：读该凭据槽做单次 /user 后退出（hub 登记新连接用；结果以 __PROBE__JSON 行输出）
只监听 127.0.0.1。停止：POST http://127.0.0.1:<port>/api/backend/shutdown。`);
  process.exit(0);
}

// 一次性身份探测（hub 登记流程的零上游义务：hub 进程自身不发上游请求，验证由本进程做单次 /user）。
if (args["probe-identity"]) {
  const { parseCredentialTarget, readCredentialExact } = await import("./lib/credentials.ts");
  const { getCurrentUser: glabGetUser } = await import("./lib/gitlab.ts");
  const { getCurrentUser: ghGetUser } = await import("./lib/github.ts");
  const slot = parseCredentialTarget(String(args["slot-target"] ?? ""));
  const apiBase = String(args["api-base"] ?? "");
  const emit = (payload: unknown) => {
    console.log(`__PROBE__${JSON.stringify(payload)}`);
  };
  if (!slot || !apiBase) {
    emit({ error: { kind: "bad-args", message: "--slot-target 与 --api-base 必填" } });
    process.exit(2);
  }
  const read = await readCredentialExact(String(args["slot-target"]));
  if (!read.ok) {
    emit({ error: { kind: "read-failed", message: read.error ?? "credential unreadable" } });
    process.exit(2);
  }
  const fetchUser = async (token: string) => {
    if (slot.sourceKind === "windows-gh")
      return ghGetUser(String(args["api-base"]), token) as Promise<{
        id: number | string;
        username: string;
        name: string | null;
      }>;
    return glabGetUser(String(args["api-base"]), token) as Promise<{
      id: number | string;
      username: string;
      name: string | null;
    }>;
  };
  try {
    const user = await fetchUser(read.token);
    emit({ identity: { id: user.id, username: user.username, name: user.name ?? null } });
    process.exit(0);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 401) {
      emit({ error: { kind: "rejected", message: "credential rejected (401)" } });
      process.exit(3);
    }
    emit({
      error: {
        kind: "unreachable",
        message: ((error as Error)?.message ?? String(error)).slice(0, 200),
      },
    });
    process.exit(4);
  }
}

const dataDir = resolve((args["data-dir"] as string) ?? join(here, "..", "data"));
mkdirSync(dataDir, { recursive: true });
const configFile = join(dataDir, "backend.json");
const expectedConfig = process.env.WAYFINDER_START_CONFIG_SHA256;
delete process.env.WAYFINDER_START_CONFIG_SHA256;
let owner: Awaited<ReturnType<typeof acquireDataDir>>;
try {
  owner = await acquireDataDir(dataDir);
  if (expectedConfig && configDigest(dataDir) !== expectedConfig)
    throw new Error("启动配置已变化");
} catch {
  console.error("后端启动失败：无法独占数据目录或启动配置已变化。");
  if (expectedConfig && process.connected)
    await new Promise<void>(resolve => process.send!("directory-conflict", () => resolve()));
  process.exit(1);
}
if (expectedConfig && process.connected) process.disconnect();

// 日志目录（D-03）：数据目录在 identities/<x> 下时归到数据根 logs；否则随数据目录。
const logDir =
  (args["log-dir"] as string) ??
  (basename(dirname(dataDir)) === "identities"
    ? join(dataDir, "..", "..", "logs")
    : join(dataDir, "logs"));
const logger = new FileLogger(resolve(logDir));

let runtime: RuntimeRecord = {
  pid: process.pid,
  productVersion: PRODUCT_VERSION,
  startedAt: new Date().toISOString(),
};
let exiting = false;
function writeDiagnosticRuntime(record: RuntimeRecord) {
  try {
    writeRuntime(dataDir, record);
  } catch (error) {
    logger.error("backend", "runtime.json write failed: " + String(error));
  }
}

function exitWith(code: 1, reason: string): never;
function exitWith(code: 0, reason: string): void;
function exitWith(code: number, reason: string): void {
  if (exiting && code === 0) return;
  if (!exiting) {
    exiting = true;
    logger[code === 0 ? "info" : "error"]("backend", `exiting code=${code} (${reason})`);
    // 只有本进程写过的运行记录才标退出：启动早期（尚未绑定端口）不覆盖上一条记录的证据。
    if (runtime.port != null)
      writeDiagnosticRuntime({ ...runtime, exitedAt: new Date().toISOString(), exitReason: reason });
    exitHooks.forEach((hook) => {
      try {
        hook();
      } catch {}
    });
    if (code === 0) {
      void owner.release().then(() => process.exit(0), error => {
        console.error(error);
        process.exit(1);
      });
      return;
    }
  }
  process.exit(code);
}
const exitHooks: (() => void)[] = [];

process.on("uncaughtException", (error) => {
  logger.error("backend", "uncaught exception: " + ((error as Error)?.stack ?? String(error)));
  exitWith(1, "uncaught exception");
});
process.on("unhandledRejection", (reason) => {
  logger.error("backend", "unhandled rejection: " + String((reason as Error)?.stack ?? reason));
});
process.on("SIGINT", () => exitWith(0, "SIGINT"));
process.on("SIGTERM", () => exitWith(0, "SIGTERM"));

logger.info("backend", "starting", { pid: process.pid, dataDir, productVersion: PRODUCT_VERSION });

const unclean = detectUncleanExit(dataDir, process.pid);
if (unclean) {
  logger.warn(
    "backend",
    `上一次运行没有退出记录：pid=${unclean.pid} port=${unclean.port ?? "?"} 启动于 ${unclean.startedAt}，最后心跳 ${unclean.heartbeatAt ?? "无"}。` +
      "死因：进程被外部结束或崩溃（任务管理器/taskkill 强制结束、断电、系统崩溃都不会给进程留下退出记录）。",
  );
}

function fail(message: string, cause?: unknown): never {
  logger.error(
    "backend",
    `startup failed: ${message}${cause ? `\n${(cause as Error)?.stack ?? String(cause)}` : ""}`,
  );
  console.error(`后端启动失败：${message}；死因见日志：${logger.fileFor(new Date())}`);
  exitWith(1, "startup failed");
}

if (
  (args["init-gitlab"] || args["init-github"] || args["init-glab-native"] || args["init-token"]) &&
  !existsSync(configFile)
) {
  const gitlabUrl =
    ((args["init-gitlab"] ?? args["init-glab-native"]) as string | undefined)?.replace(/\/$/, "") ??
    null;
  const github = Boolean(args["init-github"]);
  const host = gitlabUrl ? new URL(gitlabUrl).host : github ? "github.com" : null;
  const config: BackendConfig = {
    backendId: `wayfinder-graph-local-${(host ?? "static").replace(/\W/g, "-")}-${Date.now().toString(36)}`,
    source: github
      ? { platform: "github", baseUrl: "https://github.com", apiBase: "https://api.github.com/" }
      : gitlabUrl
        ? { platform: "gitlab", baseUrl: gitlabUrl }
        : { platform: "gitlab", baseUrl: "http://127.0.0.1:0" },
    auth: github
      ? { adapter: "windows-gh", host: "github.com" }
      : args["init-glab-native"]
        ? { adapter: "windows-glab", host: host! }
        : gitlabUrl
          ? { adapter: "glab", host: host! }
          : { adapter: "static-token", token: (args["init-token"] as string) ?? "" },
    listen: { host: "127.0.0.1", port: Number(args.port ?? 8176) },
  };
  writeFileSync(configFile, JSON.stringify(config, null, 2), "utf8");
}

if (!existsSync(configFile)) {
  console.error(`缺少后端配置：${configFile}
先用启动器创建，或：node server/index.ts --data-dir <dir> --init-gitlab https://gitlab.example.test`);
  fail(`缺少后端配置 ${configFile}`);
}

let config: BackendConfig;
try {
  config = JSON.parse(readFileSync(configFile, "utf8")) as BackendConfig;
  if (!config?.source?.platform || !config?.auth?.adapter)
    throw new Error("缺少 source.platform 或 auth.adapter");
} catch (error) {
  fail(`后端配置无法解析 ${configFile}`, error);
}
if (args.port)
  config.listen = { host: config.listen?.host ?? "127.0.0.1", port: Number(args.port) };

const webRoot = resolve((args["web-root"] as string) ?? join(here, "..", "web"));

let backend: import("./lib/api.ts").Backend;
try {
  // 业务模块在日志器之后加载：模块加载期异常（语法、擦除语义变化）同样落盘。
  const { Backend } = await import("./lib/api.ts");
  backend = await new Backend({
    config,
    dataDir,
    webRoot,
    portOverride: args.port ? Number(args.port) : undefined,
    logger,
    onShutdownRequested: () => {
      const requested = { ...runtime, shutdownRequestedAt: new Date().toISOString() };
      writeRuntime(dataDir, requested);
      runtime = requested;
    },
    onShutdown: (reason) => exitWith(0, reason),
  }).start();
  await owner.publish(backend.backendId, backend.port);
} catch (error) {
  fail((error as Error)?.message ?? String(error), error);
}
exitHooks.push(() => backend.flush());

runtime = {
  ...runtime,
  port: backend.port,
  platform: backend.platform,
  backendId: backend.backendId,
  heartbeatAt: new Date().toISOString(),
};
writeDiagnosticRuntime(runtime);
// 心跳：死因补记时给出「最后活着的时刻」。每分钟一次，只改一个小文件。
const heartbeat = setInterval(() => {
  const current = readRuntime(dataDir);
  if (current && current.pid !== process.pid) return;
  runtime = { ...runtime, heartbeatAt: new Date().toISOString() };
  writeDiagnosticRuntime(runtime);
}, 60_000);
heartbeat.unref();

logger.info("backend", "started", {
  pid: process.pid,
  port: backend.port,
  platform: backend.platform,
  logFile: logger.fileFor(new Date()),
});

console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} — 本机只读服务
平台: ${backend.platform === "github" ? "GitHub (github.com)" : "GitLab"} — ${config.source.baseUrl}
身份: 认证进行中（结果见 /api/backend 与日志）
地址: http://127.0.0.1:${backend.port}/
数据目录: ${dataDir}
停止: POST http://127.0.0.1:${backend.port}/api/backend/shutdown（或结束 PID ${process.pid}）`);
void backend.authReady?.then(() => {
  const auth = backend.authError
    ? `身份未就绪：${backend.authError.code} — ${backend.authError.message}`
    : backend.identity
      ? `${backend.identity.username}（id=${backend.identity.id}，已验证）`
      : "身份未就绪：认证未完成";
  console.log(`身份: ${auth}`);
  logger.info(
    "backend",
    `auth ${backend.authError ? `error ${backend.authError.code}` : "ready"}`,
    {
      identity: backend.identity ? `${backend.platform}:${backend.identity.id}` : null,
    },
  );
});
if (args.open && process.platform === "win32") {
  const opener = spawn("explorer.exe", [`http://127.0.0.1:${backend.port}/`], {
    windowsHide: true,
    stdio: "ignore",
  });
  opener.on("error", () => console.error("无法自动打开浏览器，请使用上方实际地址。"));
}
