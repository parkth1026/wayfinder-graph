// wayfinder open 交付适配器：print / 系统浏览器 / Orca 内嵌浏览器。
// Orca 导航一律带 --worktree、--page、--expect-url 约束；地址变化、页面关闭、宿主不支持或结果未知时停止，不盲重试。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { OpenError, canonicalTargetUrl, parseTargetUrl, type OpenTarget, type PlatformOf } from "./open-resolver.ts";

export type DeliverySurface = "orca" | "browser" | "print";
export type DeliveryAction =
  | "reused-origin-tab"
  | "reused-wayfinder-tab"
  | "created-orca-tab"
  | "opened-system-browser"
  | "printed";

export interface Delivery {
  surface: DeliverySurface;
  action: DeliveryAction;
  browserPageId: string | null;
}

export const PAGE_CHANGED = "当前页面已变化，请重新选择目标。";
export const NO_PLATFORM_PAGE = "当前没有可接管的平台页。已保留当前内容。";
export const PAGE_UNCERTAIN = "无法确认当前页面，请选择打开目标。";

// ── Orca CLI 定位与调用 ──

export interface OrcaCli {
  command: string;
  prefix: string[];
}

export function defaultOrcaPath(): string {
  const base = process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? ".", "AppData", "Local");
  return join(base, "Programs", "orca", "resources", "bin", "orca.exe");
}

/**
 * 定位顺序：WAYFINDER_ORCA_CLI → ORCA_CLI_COMMAND → 默认安装路径。脚本形态（.mjs/.js/.ts）用当前 node 运行（受控宿主桩）。
 * 显式 WAYFINDER_ORCA_CLI 不存在时故障即停，不回退到其他 Orca 实例。
 */
export function locateOrcaCli(env: NodeJS.ProcessEnv = process.env): OrcaCli | null {
  const explicit = env.WAYFINDER_ORCA_CLI?.trim();
  const candidates = explicit ? [explicit] : [env.ORCA_CLI_COMMAND, defaultOrcaPath()];
  for (const raw of candidates) {
    const path = raw?.trim().replace(/^"(.*)"$/, "$1");
    if (!path || !existsSync(path)) continue;
    return /\.(mjs|cjs|js|ts)$/i.test(path) ? { command: process.execPath, prefix: [path] } : { command: path, prefix: [] };
  }
  return null;
}

/** auto 仅在宿主环境显式存在且 CLI 可定位时选择 Orca。 */
export function orcaContextAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  const hosted = Boolean(env.WAYFINDER_ORCA_CLI || env.ORCA_CLI_COMMAND || env.ORCA_APP_VERSION);
  return hosted && locateOrcaCli(env) != null;
}

interface Envelope<T> {
  ok: boolean;
  result?: T;
  error?: { code?: string; message?: string };
}

export class OrcaHost {
  private readonly cli: OrcaCli;
  constructor(cli: OrcaCli) {
    this.cli = cli;
  }

  /** 返回宿主信封；无法解析（执行结果未知）返回 null。 */
  call<T>(args: string[]): Envelope<T> | null {
    const result = spawnSync(this.cli.command, [...this.cli.prefix, ...args, "--json"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 20_000,
    });
    const text = (result.stdout ?? "").trim();
    try {
      const parsed = JSON.parse(text) as Envelope<T>;
      if (parsed && typeof parsed.ok === "boolean") return parsed;
    } catch {}
    return null;
  }

  tabs(worktree: string): OrcaTab[] | null {
    const env = this.call<{ tabs?: OrcaTab[] }>(["tab", "list", "--worktree", `path:${worktree}`]);
    return env?.ok && Array.isArray(env.result?.tabs) ? env.result.tabs : null;
  }

  current(): OrcaTab | null | undefined {
    const env = this.call<{ tab?: OrcaTab | null }>(["tab", "current"]);
    if (!env) return undefined;
    if (!env.ok) return env.error?.code === "browser_no_tab" || env.error?.code === "no_active_tab" ? null : undefined;
    return env.result?.tab ?? null;
  }
}

export interface OrcaTab {
  index?: number;
  browserPageId: string;
  title?: string;
  url: string;
  active?: boolean;
  loaded?: boolean;
}

// ── 页面上下文（智能入口） ──

export type PageContext =
  | { state: "platform"; pageId: string; url: string; target: OpenTarget }
  | { state: "none" }
  | { state: "uncertain"; candidate: string | null };

/** 平台页地址 → 目标；非平台页返回 null，PR/MR 抛出 UNSUPPORTED。 */
function platformTarget(url: string, platformOf: PlatformOf, knownHost: (host: string) => boolean): OpenTarget | null {
  let pageHost = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") pageHost = parsed.host.toLowerCase();
  } catch {}
  if (!pageHost || !knownHost(pageHost)) return null;
  try {
    return parseTargetUrl(url, platformOf);
  } catch (error) {
    if (error instanceof OpenError && error.code === "UNSUPPORTED_PR_MR_URL") throw error;
    return null;
  }
}

/** 智能入口的页面判定：工作树标签列表与 tab current 必须指向同一激活页，才认定可接管；
 * 不只凭 tab current。无法确认时只把列表中的激活平台页作为「另开原目标」候选，不接管。 */
export function inspectPage(host: OrcaHost, worktree: string, platformOf: PlatformOf, knownHost: (host: string) => boolean): PageContext {
  const tabs = host.tabs(worktree);
  if (!tabs) return { state: "uncertain", candidate: null };
  if (!tabs.length) return { state: "none" };
  const active = tabs.filter((tab) => tab.active);
  const candidateOf = (): string | null => {
    if (active.length !== 1) return null;
    try {
      const target = platformTarget(active[0].url, platformOf, knownHost);
      return target ? canonicalTargetUrl(target, new URL(active[0].url).protocol.replace(":", "")) : null;
    } catch {
      return null;
    }
  };
  if (active.length !== 1) return { state: "uncertain", candidate: null };
  const current = host.current();
  if (current === undefined || !current || current.browserPageId !== active[0].browserPageId || current.url !== active[0].url)
    return { state: "uncertain", candidate: candidateOf() };
  const url = active[0].url;
  const target = platformTarget(url, platformOf, knownHost);
  if (!target) return { state: "none" };
  return { state: "platform", pageId: active[0].browserPageId, url, target };
}
// ── 交付 ──

export function deliverPrint(): Delivery {
  return { surface: "print", action: "printed", browserPageId: null };
}

export function deliverBrowser(url: string): Delivery {
  const stub = process.env.WAYFINDER_OPEN_BROWSER;
  let ok: boolean;
  if (stub) {
    const result = spawnSync(process.execPath, [stub, url], { windowsHide: true, timeout: 20_000, stdio: "ignore" });
    ok = result.status === 0;
  } else {
    const result = spawnSync("rundll32", ["url.dll,FileProtocolHandler", url], { windowsHide: true, timeout: 20_000 });
    ok = result.status === 0 && !result.error;
  }
  if (!ok) throw new OpenError("HUB_START_FAILED", `Hub 正常，系统浏览器未打开。请手动访问 ${url}`, true);
  return { surface: "browser", action: "opened-system-browser", browserPageId: null };
}

export interface OrcaDeliveryOptions {
  worktree: string;
  destinationUrl: string;
  hubOrigin: string;
  newTab: boolean;
  /** 接管的平台原页（已确认）。 */
  takeover: { pageId: string; url: string; target: OpenTarget } | null;
  /** 页面变化时供「另开原目标」的候选（目标来自页面时给出；调用方已持有地址时为 null）。 */
  changedCandidates: string[] | null;
}

function failed(message: string): OpenError {
  return new OpenError("ORCA_CLI_FAILED", message, false);
}

const PAGE_GONE = new Set(["browser_expected_url_mismatch", "browser_page_not_found", "browser_tab_not_found", "page_not_found"]);

export function deliverOrca(host: OrcaHost, options: OrcaDeliveryOptions): Delivery {
  const { worktree, destinationUrl } = options;
  const wt = `path:${worktree}`;
  const changed = (): OpenError => new OpenError("ORCA_CLI_FAILED", PAGE_CHANGED, false, options.changedCandidates);
  const create = (): Delivery => {
    const env = host.call<{ browserPageId?: string; tab?: { browserPageId?: string } }>(
      ["tab", "create", "--url", destinationUrl, "--worktree", wt, "--split", "right", "--focus"],
    );
    if (!env) throw failed("Orca 执行结果未知，已停止，未重试。");
    if (!env.ok) throw failed(`Orca 新建标签页失败：${env.error?.message ?? env.error?.code ?? "未知错误"}`);
    const id = env.result?.browserPageId ?? env.result?.tab?.browserPageId ?? null;
    return { surface: "orca", action: "created-orca-tab", browserPageId: id };
  };
  if (options.newTab) return create();

  const guardedGoto = (pageId: string, expectUrl: string): void => {
    const env = host.call(["goto", "--url", destinationUrl, "--worktree", wt, "--page", pageId, "--expect-url", expectUrl]);
    if (env?.ok) return;
    if (env && PAGE_GONE.has(env.error?.code ?? "")) throw changed();
    if (env && /unknown (option|flag)|unsupported/i.test(env.error?.message ?? ""))
      throw failed("当前 Orca 不支持受保护的页面跳转，已停止。");
    // 执行结果未知：先核对页面，不自动重发。
    const after = host.tabs(worktree)?.find((tab) => tab.browserPageId === pageId);
    if (after?.url === destinationUrl) return;
    throw failed(env ? `Orca 页面跳转失败：${env.error?.message ?? env.error?.code ?? "未知错误"}` : "Orca 执行结果未知，已停止，未重试。");
  };

  const tabs = host.tabs(worktree);
  if (!tabs) throw failed("无法读取 Orca 工作树标签页，已停止。");

  if (options.takeover) {
    // 导航前重核：页面仍在本工作树、仍激活、完整地址未变。
    const { pageId, url } = options.takeover;
    const tab = tabs.find((t) => t.browserPageId === pageId);
    if (!tab || !tab.active || tab.url !== url) throw changed();
    guardedGoto(pageId, url);
    return { surface: "orca", action: "reused-origin-tab", browserPageId: pageId };
  }

  const own = tabs.filter((tab) => {
    try {
      return new URL(tab.url).origin === options.hubOrigin;
    } catch {
      return false;
    }
  });
  const reuse = own.find((tab) => tab.active) ?? own[0];
  if (reuse) {
    guardedGoto(reuse.browserPageId, reuse.url);
    const focus = host.call(["tab", "switch", "--page", reuse.browserPageId, "--worktree", wt, "--focus"]);
    if (!focus?.ok) throw failed("已打开 Wayfinder 页，但 Orca 未能切换焦点。");
    return { surface: "orca", action: "reused-wayfinder-tab", browserPageId: reuse.browserPageId };
  }
  return create();
}
