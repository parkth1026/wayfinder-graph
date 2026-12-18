#!/usr/bin/env node
// wayfinder 非交互 CLI：`open [url-or-dir]` 与 `setup orca [--uninstall]`。
// 输出契约：--json 时 stdout 只写一个 JSON 对象；非 --json 的 print 只写一行 URL；
// 进度一律写 stderr（前缀 "Wayfinder: "），错误写 stderr（`wayfinder open: [CODE] message`）。
// 地址与参数校验先于任何服务启动；不回显凭据。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  OpenError,
  assertDirectory,
  canonicalTargetUrl,
  defaultDataRoot,
  parseTargetUrl,
  registeredHosts,
  resolveGitTarget,
  resolveOpen,
  worktreeRoot,
  type OpenTarget,
  type PlatformOf,
} from "./open-resolver.ts";
import {
  NO_PLATFORM_PAGE,
  OrcaHost,
  PAGE_UNCERTAIN,
  deliverBrowser,
  deliverOrca,
  deliverPrint,
  locateOrcaCli,
  orcaContextAvailable,
  inspectPage,
  type Delivery,
  type OrcaCli,
} from "./open-delivery.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = resolve(here, "..");
export const PLUGIN_ID = "local.wayfinder-orca";
const PLUGIN_MANIFEST_ID = "wayfinder-orca";

type Surface = "auto" | "orca" | "browser" | "print";
type Intent = "smart" | "workspace" | "current";

interface OpenArgs {
  positional: string | null;
  cwd: string | null;
  remote: string | null;
  dataRoot: string | null;
  target: Surface;
  newTab: boolean;
  json: boolean;
  intent: Intent | null;
  help: boolean;
}

const OPEN_USAGE = `用法：wayfinder open [url-or-dir] [--cwd <dir>] [--remote <name>] [--data-root <dir>]
                     [--target auto|orca|browser|print] [--new-tab] [--json]
       wayfinder setup orca [--uninstall] [--json]`;

function usage(message: string): OpenError {
  return new OpenError("INVALID_ARGS", message);
}

function parseOpenArgs(argv: string[]): OpenArgs {
  const out: OpenArgs = {
    positional: null,
    cwd: null,
    remote: null,
    dataRoot: null,
    target: "auto",
    newTab: false,
    json: false,
    intent: null,
    help: false,
  };
  const valued = new Set(["--cwd", "--remote", "--data-root", "--target", "--intent"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") out.json = true;
    else if (arg === "--new-tab") out.newTab = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (valued.has(arg)) {
      const value = argv[i + 1];
      if (value == null || value.startsWith("--") || !value.trim()) throw usage(`${arg} 需要提供取值。`);
      i += 1;
      if (arg === "--cwd") out.cwd = value;
      else if (arg === "--remote") out.remote = value.trim();
      else if (arg === "--data-root") out.dataRoot = value;
      else if (arg === "--target") {
        if (!["auto", "orca", "browser", "print"].includes(value)) throw usage(`--target 只接受 auto、orca、browser 或 print。`);
        out.target = value as Surface;
      } else {
        if (!["smart", "workspace", "current"].includes(value)) throw usage(`--intent 只接受 smart、workspace 或 current。`);
        out.intent = value as Intent;
      }
    } else if (arg.startsWith("-")) throw usage(`未知参数：${arg.split("=")[0]}`);
    else {
      if (out.positional != null) throw usage("只接受一个目标参数。");
      if (!arg.trim()) throw usage("目标参数为空。");
      out.positional = arg;
    }
  }
  if (argv.some((arg) => arg === "")) throw usage("目标参数为空。");
  if (out.intent && out.positional != null) throw usage("--intent 不能与目标参数同时使用。");
  if (out.intent && out.remote != null && out.intent !== "workspace") throw usage("--remote 仅用于仓库目标。");
  return out;
}

const isUrl = (raw: string) => /^[A-Za-z][A-Za-z0-9+.-]+:/.test(raw.trim());

// ── 输出 ──

function writeOut(text: string): Promise<void> {
  return new Promise((done) => process.stdout.write(text, () => done()));
}

function progressLine(line: string): void {
  process.stderr.write(`Wayfinder: ${line}\n`);
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

// ── open ──

interface Plan {
  target: OpenTarget;
  worktree: string;
  surface: "orca" | "browser" | "print";
  host: OrcaHost | null;
  takeover: { pageId: string; url: string; target: OpenTarget } | null;
  fromPage: boolean;
}

function sameTarget(a: OpenTarget, b: OpenTarget): boolean {
  return (
    a.platform === b.platform &&
    a.host === b.host &&
    a.projectPath.toLowerCase() === b.projectPath.toLowerCase() &&
    a.iid === b.iid
  );
}

function plan(args: OpenArgs, dataRoot: string, startedAt: number): Plan {
  const hosts = registeredHosts(dataRoot);
  const platformOf: PlatformOf = (host) => (host === "github.com" ? "github" : hosts.get(host) ?? "gitlab");
  const knownHost = (host: string) => host === "github.com" || hosts.has(host);
  const cwd = assertDirectory(args.cwd ?? process.cwd());
  const intent = args.intent;

  let surface: Plan["surface"];
  if (args.target === "auto") surface = orcaContextAvailable() ? "orca" : "browser";
  else surface = args.target;
  if ((intent === "smart" || intent === "current") && surface !== "orca") {
    if (args.target !== "auto") throw usage(`--intent ${intent} 只用于 Orca 交付。`);
    throw new OpenError("ORCA_CLI_FAILED", "未检测到 Orca，无法读取当前页面。");
  }

  let target: OpenTarget | null = null;
  let worktree = cwd;
  if (args.positional != null && isUrl(args.positional)) {
    if (args.remote != null) throw usage("--remote 仅用于仓库目标。");
    target = parseTargetUrl(args.positional, platformOf);
    // 只有 Orca 交付需要工作树（仅远程/工作树解析允许本地只读 git）。
    if (surface === "orca") worktree = worktreeRoot(cwd);
  } else if (args.positional != null || !intent || intent === "workspace") {
    const git = resolveGitTarget(args.positional != null ? resolve(cwd, args.positional) : cwd, args.remote, platformOf);
    target = git;
    worktree = git.worktree;
  } else {
    worktree = worktreeRoot(cwd);
  }

  let host: OrcaHost | null = null;
  let cli: OrcaCli | null = null;
  if (surface === "orca") {
    cli = locateOrcaCli();
    if (!cli) throw new OpenError("ORCA_CLI_FAILED", "未找到 Orca 命令行，无法在 Orca 中打开。");
    host = new OrcaHost(cli);
  }

  let takeover: Plan["takeover"] = null;
  let fromPage = false;
  if (host && !args.newTab && (intent === "smart" || intent === "current")) {
    const page = inspectPage(host, worktree, platformOf, knownHost);
    {
      if (page.state === "platform") {
        target = page.target;
        takeover = page;
        fromPage = true;
      } else if (page.state === "uncertain")
        throw new OpenError("ORCA_CLI_FAILED", PAGE_UNCERTAIN, false, page.candidate ? [page.candidate] : null);
      else if (intent === "current") throw new OpenError("ORCA_CLI_FAILED", NO_PLATFORM_PAGE);
      else {
        const git = resolveGitTarget(cwd, args.remote, platformOf);
        target = git;
        worktree = git.worktree;
      }
    }
  } else if (host && !args.newTab && target && args.positional != null && isUrl(args.positional)) {
    // 显式地址：仅当本工作树已确认的激活页正是同一目标时原位接管；其余情况不碰原页。
    let page: ReturnType<typeof inspectPage> | null = null;
    try {
      page = inspectPage(host, worktree, platformOf, knownHost);
    } catch {}
    if (page?.state === "platform" && sameTarget(page.target, target)) takeover = page;
  } else if (host && args.newTab && (intent === "smart" || intent === "current")) {
    // 明确另开：仍须读取页面目标，但不接管原页。
    const page = inspectPage(host, worktree, platformOf, knownHost);
    if (page.state === "platform") target = page.target;
    else if (page.state === "uncertain" && page.candidate) target = parseTargetUrl(page.candidate, platformOf);
    else if (intent === "current" || page.state === "uncertain")
      throw new OpenError("ORCA_CLI_FAILED", page.state === "uncertain" ? PAGE_UNCERTAIN : NO_PLATFORM_PAGE);
    else {
      const git = resolveGitTarget(cwd, args.remote, platformOf);
      target = git;
      worktree = git.worktree;
    }
    fromPage = true;
  }
  void startedAt;
  return { target: target!, worktree, surface, host, takeover, fromPage };
}

function successJson(result: Awaited<ReturnType<typeof resolveOpen>>, delivery: Delivery) {
  const t = result.target;
  return {
    ok: true,
    resolution: result.resolution,
    target: {
      kind: t.kind,
      platform: t.platform,
      host: t.host,
      projectPath: t.projectPath,
      projectId: t.projectId,
      iid: t.iid,
    },
    hub: { port: result.hub.port, coldStarted: result.hub.coldStarted },
    connection: result.connection
      ? { connectionId: result.connection.connectionId, startedNow: result.connection.startedNow }
      : null,
    destinationUrl: result.destinationUrl,
    delivery: { surface: delivery.surface, action: delivery.action, browserPageId: delivery.browserPageId },
  };
}

async function fail(error: unknown, json: boolean, command: string): Promise<number> {
  const err =
    error instanceof OpenError
      ? error
      : new OpenError("HUB_START_FAILED", `内部错误：${error instanceof Error ? error.message : String(error)}`, true);
  if (json) await writeOut(`${JSON.stringify({ ok: false, error: err.toJSON() })}\n`);
  else {
    process.stderr.write(`wayfinder ${command}: [${err.code}] ${err.message}\n`);
    if (err.candidates?.length) process.stderr.write(`候选：${err.candidates.join(", ")}\n`);
  }
  return err.exitCode;
}

export async function runOpen(argv: string[]): Promise<number> {
  const startedAt = performance.now();
  const json = argv.includes("--json");
  let args: OpenArgs;
  try {
    args = parseOpenArgs(argv);
  } catch (error) {
    return fail(error, json, "open");
  }
  if (args.help) {
    process.stderr.write(`${OPEN_USAGE}\n`);
    return 0;
  }
  try {
    const dataRoot = resolve(args.dataRoot ?? defaultDataRoot());
    const p = plan(args, dataRoot, startedAt);
    const result = await resolveOpen({
      target: p.target,
      dataRoot,
      packageRoot: PACKAGE_ROOT,
      progress: progressLine,
      startedAt,
    });
    if (result.timings.connectionReadyMs != null)
      progressLine(`连接就绪 (+${seconds(result.timings.connectionReadyMs)})`);
    let delivery: Delivery;
    if (p.surface === "print") delivery = deliverPrint();
    else if (p.surface === "browser") delivery = deliverBrowser(result.destinationUrl);
    else
      delivery = deliverOrca(p.host!, {
        worktree: p.worktree,
        destinationUrl: result.destinationUrl,
        hubOrigin: `http://127.0.0.1:${result.hub.port}`,
        newTab: args.newTab,
        takeover: p.takeover,
        changedCandidates: p.fromPage ? [canonicalTargetUrl(p.target)] : null,
      });
    if (args.json) await writeOut(`${JSON.stringify(successJson(result, delivery))}\n`);
    else if (delivery.surface === "print") await writeOut(`${result.destinationUrl}\n`);
    else progressLine(`已打开 ${result.destinationUrl}`);
    progressLine(`CLI 完成 (+${seconds(performance.now() - startedAt)})`);
    return 0;
  } catch (error) {
    return fail(error, args.json, "open");
  }
}

// ── setup orca ──

function psQuote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

interface CliRun {
  status: number | null;
  stdout: string;
}

function runOrca(cli: OrcaCli, args: string[]): CliRun {
  const result = spawnSync(cli.command, [...cli.prefix, ...args], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  return { status: result.status, stdout: (result.stdout ?? "").trim() };
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function pluginDirOf(packageRoot = PACKAGE_ROOT): string {
  return join(packageRoot, "integrations", "orca-wayfinder");
}

export async function runSetup(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  let uninstall = false;
  try {
    if (argv[0] !== "orca") throw usage("用法：wayfinder setup orca [--uninstall] [--json]");
    for (const arg of argv.slice(1)) {
      if (arg === "--json") continue;
      if (arg === "--uninstall") uninstall = true;
      else throw usage(`未知参数：${arg}`);
    }
  } catch (error) {
    return fail(error, json, "setup");
  }
  try {
    const pluginDir = pluginDirOf();
    const manifestFile = join(pluginDir, "orca-plugin.json");
    const manifest = existsSync(manifestFile) ? parseJson<{ id?: string }>(readFileSync(manifestFile, "utf8")) : null;
    if (!manifest || manifest.id !== PLUGIN_MANIFEST_ID)
      throw new OpenError("ORCA_CLI_FAILED", `发行包缺少 Orca 插件目录或清单：${pluginDir}`);
    const cli = locateOrcaCli();
    if (!cli) throw new OpenError("ORCA_CLI_FAILED", "未检测到 Orca 命令行。请先安装 Orca 后重试。");
    const version = runOrca(cli, ["--version"]).stdout.match(/\d+\.\d+\.\d+[^\s]*/)?.[0] ?? null;
    const validate = runOrca(cli, ["plugin", "validate", pluginDir, "--json"]);
    const validated = parseJson<{
      ok?: boolean;
      result?: { valid?: boolean; plugin?: { pluginKey?: string; grants?: { capabilities?: Array<{ kind?: string }> } } };
    }>(validate.stdout);
    const plugin = validated?.result?.plugin;
    if ((validate.status !== 0 && validate.status !== 3) || !validated?.ok || validated.result?.valid !== true || !plugin)
      throw new OpenError("ORCA_CLI_FAILED", "Orca 插件校验未通过，已停止。请检查发行包是否完整。");
    if (plugin.pluginKey !== PLUGIN_ID)
      throw new OpenError("ORCA_CLI_FAILED", `Orca 插件标识不符：期望 ${PLUGIN_ID}。`);
    const inspect = runOrca(cli, ["plugin", "inspect", pluginDir, "--json"]);
    if (inspect.status !== 0 && inspect.status !== 3)
      throw new OpenError("ORCA_CLI_FAILED", "Orca 插件检查未通过，已停止。");
    const capabilities = (plugin.grants?.capabilities ?? []).map((c) => String(c.kind ?? "")).filter(Boolean);
    const listed = parseJson<{ ok?: boolean; result?: { plugins?: Array<{ pluginKey?: string }> } }>(
      runOrca(cli, ["plugin", "list", "--json"]).stdout,
    );
    const installed = Boolean(listed?.result?.plugins?.some((p) => p.pluginKey === PLUGIN_ID));
    const orcaPath = cli.prefix.length ? cli.prefix[0] : cli.command;
    const out = {
      ok: true,
      mode: uninstall ? "uninstall-guide" : "install-guide",
      pluginDir,
      pluginId: PLUGIN_ID,
      orcaDetected: true,
      orcaVersion: version,
      validated: true,
      installed,
      capabilities,
      installCommand: uninstall ? null : `& ${psQuote(orcaPath)} plugin install ${psQuote(pluginDir)} --json`,
      approveCommand: null,
      uninstallCommand: `& ${psQuote(orcaPath)} plugin uninstall ${psQuote(PLUGIN_ID)}`,
    };
    if (json) await writeOut(`${JSON.stringify(out)}\n`);
    else {
      const lines = [
        `Wayfinder Orca 插件：${pluginDir}`,
        `插件标识：${PLUGIN_ID}（Orca ${version ?? "版本未知"}，校验通过）`,
        `权限：${capabilities.join(", ") || "无"}；以 trusted-worker 在本机运行，具备当前用户的本机访问能力。`,
      ];
      if (uninstall)
        lines.push(installed ? `卸载命令：${out.uninstallCommand}` : "当前未安装该插件，无须移除。");
      else {
        lines.push(installed ? "已安装。重新安装会按 Orca 提示重新授权。" : "尚未安装。");
        lines.push(`安装命令（需你主动执行；Orca 会列出授权内容并给出带 --approve 的重跑命令）：`);
        lines.push(`  ${out.installCommand}`);
        lines.push(`卸载命令：${out.uninstallCommand}`);
      }
      await writeOut(`${lines.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    return fail(error, json, "setup");
  }
}

export async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "open") return runOpen(rest);
  if (command === "setup") return runSetup(rest);
  if (command === "--help" || command === "-h" || command == null) {
    process.stderr.write(`${OPEN_USAGE}\n`);
    return command == null ? 2 : 0;
  }
  return fail(usage(`未知命令：${command}`), argv.includes("--json"), "open");
}

/** 退出：先销毁全局 fetch 连接池再让事件循环自然结束；带活动套接字直接 process.exit 在 Windows 下触发 libuv 断言（同 launcher.ts finish）。 */
async function exitWith(code: number): Promise<void> {
  process.exitCode = code;
  const dispatcher = (
    globalThis as unknown as Record<symbol, { destroy(): Promise<void> } | undefined>
  )[Symbol.for("undici.globalDispatcher.1")];
  await dispatcher?.destroy().catch(() => {});
  setTimeout(() => process.exit(code), 3000).unref();
}

const invokedDirectly = process.argv[1]
  ? import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  : false;
if (invokedDirectly) await exitWith(await run(process.argv.slice(2)));
