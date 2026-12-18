#!/usr/bin/env node
// wayfinder-graph hub：常驻固定端口（默认 17600）的唯一浏览器入口。
// 职责：连接首屏（/ 静态）、/api/hub/* 连接管理、/c/{connectionId}/ 反代与 spawn 编排。
// 不变量：hub 零上游请求（C4）；只代理 backend.json 带 trustProxy 的后端（K13）；
// Host/Origin 来源校验覆盖全部入口（H1）。数据根与身份目录布局不变（K4/K5）。
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import os from "node:os";
import { PRODUCT_NAME, PRODUCT_VERSION } from "../server/lib/product.ts";
import { FileLogger } from "../server/lib/logger.ts";
import { errorMessage, errorStack, readCliStringOption } from "../server/lib/parse.ts";
import { writeHubRuntime } from "../server/lib/registry.ts";
import { HubServer } from "./lib/server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(here, "..");
const SERVER_ENTRY = join(PACKAGE_ROOT, "server", "index.ts");
const WEB_ROOT = join(here, "web");

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key?.startsWith("--"))
      out[key.slice(2)] = argv[i + 1]?.startsWith("--") || !argv[i + 1] ? true : argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(`${PRODUCT_NAME} hub — 浏览器唯一入口（连接首屏 + 反代 /c/{id}/ + spawn 编排）
  --data-root <dir>    数据根（默认 %LOCALAPPDATA%\\AES\\wayfinder-graph）
  --port <n>           覆盖监听端口（默认 17600，占用顺延至 17609；测试隔离用）
只监听 127.0.0.1；停止：Stop-WayfinderGraph.cmd（无参）或 POST /api/hub/shutdown。`);
  process.exit(0);
}

function defaultDataRoot(): string {
  const base = process.env.LOCALAPPDATA ?? join(os.homedir(), "AppData", "Local");
  return join(base, "AES", PRODUCT_NAME);
}

const dataRootOpt = readCliStringOption(args, "data-root");
if (dataRootOpt.kind === "missing-value") {
  console.error("参数错误：--data-root 需要提供目录路径");
  process.exit(2);
}
const dataRoot = resolve(dataRootOpt.kind === "present" ? dataRootOpt.value : defaultDataRoot());
mkdirSync(dataRoot, { recursive: true });
const logger = new FileLogger(join(dataRoot, "logs"), "hub");
const log = (level: "info" | "warn" | "error", message: string, extra?: unknown) =>
  logger[level]("hub", message, extra);

process.on("uncaughtException", (error) => {
  log("error", "uncaught exception: " + errorStack(error));
  console.error(
    `hub 异常退出：${errorMessage(error)}；日志见 ${logger.fileFor(new Date())}`,
  );
  process.exit(1);
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

/** 端口探测用过 fetch 后带活动句柄直接 process.exit 会在 Windows 触发 libuv 断言、退出码失真：
 * 先销毁全局连接池，再让事件循环自然结束（同 launcher/wayfinder.ts exitWith）。 */
async function exitClean(code: number): Promise<never> {
  process.exitCode = code;
  const dispatcher = (
    globalThis as unknown as Record<symbol, { destroy(): Promise<void> } | undefined>
  )[Symbol.for("undici.globalDispatcher.1")];
  await dispatcher?.destroy().catch(() => {});
  setTimeout(() => process.exit(code), 3000).unref();
  return new Promise<never>(() => {});
}

const startedAt = performance.now();
if (typeof args.port === "string") process.env.GRAPH_HUB_PORT = args.port;
// --owned-only（wayfinder open 内部使用）：只复用本数据根记录的实例，不改写其他实例的运行记录。
const ownedOnly = args["owned-only"] === true;
const hub = new HubServer({
  ownedOnly,
  dataRoot,
  packageRoot: PACKAGE_ROOT,
  serverEntry: SERVER_ENTRY,
  webRoot: WEB_ROOT,
  productVersion: PRODUCT_VERSION,
  log,
});

// 相位上报：写入 hub.json（launcher 轮询后在控制台转述接管/顺延话术；hub 以 stdio ignore 常驻）。
const initialRuntime = {
  schemaVersion: 1 as const,
  port: 0,
  pid: process.pid,
  productVersion: PRODUCT_VERSION,
  startedAt: new Date().toISOString(),
  phase: "starting" as const,
  message: null,
};
const report = (
  phase: "starting" | "yielding" | "ready" | "reused" | "failed",
  message: string,
) => {
  if (ownedOnly) return;
  writeHubRuntime(dataRoot, {
    ...initialRuntime,
    port: hub.port ?? 0,
    phase,
    message,
  });
};

let result: { port: number; reused: boolean };
try {
  result = await hub.bind(report);
} catch (error) {
  const msg = errorMessage(error);
  log("error", `bind failed: ${msg}`);
  console.error(`hub 启动失败：${msg}`);
  result = await exitClean((error as { code?: unknown }).code === "PORTS_EXHAUSTED" ? 3 : 1);
}
const { port, reused } = result;
if (reused) {
  // 同版本 hub 已在跑（A9）：不二启，直接退出。hub.json 记录现有实例的端口与 pid，
  // 供 launcher/验收读取——不写 0（下游会把它当实际端口用）。owned-only 已由记录证明归属，保持原记录。
  if (!ownedOnly) writeHubRuntime(dataRoot, {
    schemaVersion: 1,
    port,
    pid: process.pid,
    productVersion: PRODUCT_VERSION,
    startedAt: new Date().toISOString(),
    phase: "reused",
    message: null,
  });
  console.log(
    `${PRODUCT_NAME} ${PRODUCT_VERSION} · hub 已在运行 http://127.0.0.1:${port}/（复用，不二启）`,
  );
  await exitClean(0);
}
writeHubRuntime(dataRoot, {
  schemaVersion: 1,
  port,
  pid: process.pid,
  productVersion: PRODUCT_VERSION,
  startedAt: new Date().toISOString(),
  phase: "ready",
  message: null,
});
log("info", "started", { pid: process.pid, port, dataRoot });
console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} · hub`);
console.log(`  数据    ${dataRoot}\\`);
console.log(
  `  hub     http://127.0.0.1:${port}/        [${((performance.now() - startedAt) / 1000).toFixed(2)}s]`,
);
console.log(`已就绪。此窗口可关；停止全部服务：Stop-WayfinderGraph.cmd（无参）`);
