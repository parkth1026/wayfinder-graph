// Wayfinder Orca 薄插件：只传用户意图与可信工作树，显示进度、选择与错误。
// 目标解析、实例选择、宿主调用与页面交付全部由 Wayfinder CLI（launcher/wayfinder.ts）完成。
// 不注册快捷键，不改宿主设置，不从当前项目执行同名程序。
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Intent = "smart" | "workspace" | "current";

interface WorkerApi {
  commands: { register(id: string, handler: (args: unknown, context: unknown) => unknown): unknown };
  events: { on(event: string, handler: (payload: any) => void | Promise<void>): unknown };
  host: { call(method: string, params?: unknown): Promise<any> };
  log(message: string): void;
}

interface CliLocation {
  node: string;
  entry: string;
}

interface OpenResult {
  ok: boolean;
  resolution?: string;
  target?: { kind: string; projectPath: string; iid: number | null };
  error?: { code: string; message: string; candidates: string[] | null };
}

export interface PluginOptions {
  pluginDir?: string;
  env?: NodeJS.ProcessEnv;
  /** 「选择打开目标」状态的有效期；超时视为取消。 */
  choiceTtlMs?: number;
}

const STATUS_ID = "wayfinder";
const IDLE = "✦ Wayfinder";
const PLUGIN_MANIFEST_ID = "wayfinder-orca";

function moduleDir(): string {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return typeof __dirname === "string" ? __dirname : process.cwd();
  }
}

/** 发行包根：包含 launcher/wayfinder.ts 且其插件目录是 Wayfinder 插件。 */
function packageRootOk(root: string): boolean {
  if (!existsSync(join(root, "launcher", "wayfinder.ts"))) return false;
  try {
    const manifest = JSON.parse(readFileSync(join(root, "integrations", "orca-wayfinder", "orca-plugin.json"), "utf8"));
    return manifest?.id === PLUGIN_MANIFEST_ID;
  } catch {
    return false;
  }
}

/** Orca 以文件夹安装时把插件复制到 <plugins>/<key>/<contentHash>/，安装来源记在 .install-provenance。 */
function provenanceSources(pluginDir: string): string[] {
  const dir = join(dirname(pluginDir), ".install-provenance");
  const out: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name !== `${basename(pluginDir)}.json`) continue;
    try {
      const source = JSON.parse(readFileSync(join(dir, name), "utf8"))?.entry?.source ?? {};
      for (const value of Object.values(source))
        if (typeof value === "string" && isAbsolute(value) && existsSync(join(value, "orca-plugin.json"))) out.push(value);
    } catch {}
  }
  return out;
}

function nodeFor(root: string, env: NodeJS.ProcessEnv): string {
  const bundled = join(root, "runtime", "node.exe");
  if (existsSync(bundled)) return bundled;
  if (env.WAYFINDER_NODE && existsSync(env.WAYFINDER_NODE)) return env.WAYFINDER_NODE;
  return /^node(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : "node";
}

/** 定位顺序：插件所在发行包 → Orca 记录的文件夹安装来源 → 显式 WAYFINDER_CLI。 */
export function locateCli(pluginDir: string, env: NodeJS.ProcessEnv = process.env): CliLocation | null {
  const roots = [resolve(pluginDir, "..", ".."), ...provenanceSources(pluginDir).map((src) => resolve(src, "..", ".."))];
  for (const root of roots)
    if (packageRootOk(root)) return { node: nodeFor(root, env), entry: join(root, "launcher", "wayfinder.ts") };
  const explicit = env.WAYFINDER_CLI?.trim();
  if (explicit && isAbsolute(explicit) && existsSync(explicit) && /wayfinder\.ts$/i.test(explicit)) {
    const root = resolve(dirname(explicit), "..");
    if (packageRootOk(root)) return { node: nodeFor(root, env), entry: explicit };
  }
  return null;
}

function runCli(cli: CliLocation, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done) => {
    const child = spawn(cli.node, [cli.entry, ...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.resume();
    const timer = setTimeout(() => child.kill(), 90_000);
    child.on("error", () => {
      clearTimeout(timer);
      done({ code: null, stdout });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
}

function lastJson(text: string): OpenResult | null {
  const lines = text.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.ok === "boolean") return parsed;
    } catch {}
  }
  return null;
}

export function createWayfinderPlugin(orca: WorkerApi, options: PluginOptions = {}) {
  const pluginDir = options.pluginDir ?? moduleDir();
  const env = options.env ?? process.env;
  const ttl = options.choiceTtlMs ?? 60_000;
  const inFlight = new Map<string, Promise<string>>();
  let choice: { workspaceId: string; cwd: string; candidate: string | null; expires: number } | null = null;

  const status = async (text: string, tone: string = "neutral", tooltip?: string) => {
    try {
      await orca.host.call("statusBar.update", { id: STATUS_ID, text, tone, icon: "star", ...(tooltip ? { tooltip } : {}) });
    } catch (error) {
      orca.log(`statusBar.update failed: ${(error as Error)?.message ?? error}`);
    }
  };
  const notify = async (title: string, body: string) => {
    try {
      await orca.host.call("notifications.show", { title, body });
    } catch {}
  };

  /** 可信工作树：只取 Orca 当前聚焦的本机工作区路径。 */
  const workspace = async (): Promise<{ id: string; path: string } | null> => {
    const context = await orca.host.call("workspace.readContext");
    const id = context?.workspaceId;
    if (!id) return null;
    const listed = await orca.host.call("workspace.list");
    const row = listed?.workspaces?.find((w: { id: string }) => w.id === id);
    if (!row?.path || (row.hostId != null && row.hostId !== "local")) return null;
    return { id, path: row.path };
  };

  const open = async (intent: Intent, workspaceId: string, cwd: string, candidate: string | null): Promise<string> => {
    const cli = locateCli(pluginDir, env);
    if (!cli) {
      await status(IDLE, "warning", "未找到 Wayfinder 命令行");
      const body = "请从 Wayfinder 发行包运行 wayfinder setup orca 获取安装指引，或设置 WAYFINDER_CLI 指向发行包内的 launcher\\wayfinder.ts。";
      await notify("Wayfinder 未就绪", body);
      return body;
    }
    await status(`${IDLE} · 正在打开…`, "accent");
    const args = candidate
      ? ["open", candidate, "--new-tab", "--cwd", cwd, "--target", "orca", "--json"]
      : ["open", "--intent", intent, "--cwd", cwd, "--target", "orca", "--json"];
    const run = await runCli(cli, args, env);
    const result = lastJson(run.stdout);
    if (result?.ok && result.target) {
      choice = null;
      const label =
        result.target.kind === "issue" && result.target.iid != null
          ? `#${result.target.iid}`
          : `当前项目 · ${result.target.projectPath.split("/").pop()}`;
      await status(`${IDLE} · ${label}`, "success", result.target.projectPath);
      return `已打开 ${label}`;
    }
    const error = result?.error ?? { code: "ORCA_CLI_FAILED", message: "Wayfinder 命令行未返回结果。", candidates: null };
    if (error.code === "ORCA_CLI_FAILED" && (intent === "smart" || candidate) && /页面/.test(error.message)) {
      choice = { workspaceId, cwd, candidate: error.candidates?.[0] ?? null, expires: Date.now() + ttl };
      await status(`${IDLE} · 选择打开目标`, "warning", error.message);
      const body = choice.candidate
        ? `${error.message}\n再次点击状态栏：在新标签页打开 ${choice.candidate}。\n运行「Wayfinder: Open Active Workspace Project」：打开工作区项目。\n不操作即取消，原页保持不变。`
        : `${error.message}\n运行「Wayfinder: Open Active Workspace Project」打开工作区项目；不操作即取消，原页保持不变。`;
      await notify("Wayfinder：选择打开目标", body);
      return body;
    }
    choice = null;
    await status(IDLE, "danger", error.message);
    await notify("Wayfinder 未能打开", `[${error.code}] ${error.message}`);
    return `[${error.code}] ${error.message}`;
  };

  /** 同一意图、工作树与目标进行中时合并；不同请求互不覆盖。 */
  const trigger = async (intent: Intent): Promise<string> => {
    let ws: { id: string; path: string } | null;
    try {
      ws = await workspace();
    } catch (error) {
      ws = null;
      orca.log(`workspace lookup failed: ${(error as Error)?.message ?? error}`);
    }
    if (!ws) {
      await notify("Wayfinder", "请先在 Orca 中选中一个本机工作区。");
      return "没有可用的本机工作区。";
    }
    const cwd = ws.path;
    let candidate: string | null = null;
    if (intent === "smart" && choice && choice.cwd === cwd && choice.expires > Date.now()) candidate = choice.candidate;
    if (choice && (choice.cwd !== cwd || choice.expires <= Date.now() || intent !== "smart")) choice = null;
    const key = `${intent}|${cwd}|${candidate ?? ""}`;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const job = open(intent, ws.id, cwd, candidate).finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  };

  orca.commands.register("wayfinder.openSmart", () => trigger("smart"));
  orca.commands.register("wayfinder.openWorkspace", () => trigger("workspace"));
  orca.commands.register("wayfinder.openCurrent", () => trigger("current"));
  orca.events.on("workspace.changed", async (payload: { context?: { workspaceId?: string } | null }) => {
    // 工作树切换后旧的选择失效，须重新确认。
    if (choice && payload?.context?.workspaceId !== choice.workspaceId) {
      choice = null;
      await status(IDLE);
    }
  });
  void status(IDLE);
  return { trigger, get choice() { return choice; } };
}

export default function activate(orca: WorkerApi): void {
  createWayfinderPlugin(orca);
}
