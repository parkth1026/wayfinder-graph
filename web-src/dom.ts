import type { BackendInfo, ContextError, ResourceState } from "./types.js";

export function byId<T extends HTMLElement = HTMLElement>(
  id: string,
  ctor?: abstract new (...args: never[]) => T,
): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少元素 #${id}`);
  if (ctor && !(element instanceof ctor)) throw new Error(`元素 #${id} 类型不匹配`);
  return element as T;
}

export function maybeById<T extends HTMLElement = HTMLElement>(
  id: string,
  ctor?: abstract new (...args: never[]) => T,
): T | null {
  const element = document.getElementById(id);
  if (!element) return null;
  if (ctor && !(element instanceof ctor)) return null;
  return element as T;
}

export function asNode(target: EventTarget | null | undefined): Node | null {
  return target instanceof Node ? target : null;
}

export function asElement(target: EventTarget | null | undefined): Element | null {
  return target instanceof Element ? target : null;
}

export function asHtmlElement(target: EventTarget | null | undefined): HTMLElement | null {
  return target instanceof HTMLElement ? target : null;
}

export function safe(text: unknown): string {
  const map: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return String(text ?? "").replace(/[&<>"']/g, (c) => map[c]);
}

export function shortTime(iso: unknown): string {
  const date = new Date(String(iso ?? ""));
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : "";
}

export function timeOrRaw(iso: unknown): string {
  const match = String(iso ?? "").match(/T(\d{2}:\d{2})/);
  return match ? match[1] : String(iso ?? "");
}

export function shortDate(iso: unknown): string {
  const match = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[2]}-${match[3]}` : String(iso ?? "");
}

export function labelPlatform(info: BackendInfo | null | undefined): "GitLab" | "GitHub" {
  return info?.source?.platform === "github" || info?.platform === "github" ? "GitHub" : "GitLab";
}

export function createButton(
  text: string,
  onClick: (event: MouseEvent) => void,
  cls = "",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.slot = "button";
  button.textContent = text;
  button.className = cls;
  button.onclick = onClick;
  return button;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorAction(value: unknown): value is NonNullable<ContextError["action"]> {
  return (
    isPlainObject(value) &&
    (value.kind === undefined || typeof value.kind === "string") &&
    typeof value.label === "string"
  );
}

function isContextError(error: unknown): error is ContextError {
  if (!isPlainObject(error) || typeof error.code !== "string") return false;
  if (error.message !== undefined && error.message !== null && typeof error.message !== "string") {
    return false;
  }
  if (error.status !== undefined && typeof error.status !== "number") return false;
  if (error.retryable !== undefined && typeof error.retryable !== "boolean") return false;
  if (error.action !== undefined && error.action !== null && !isErrorAction(error.action)) {
    return false;
  }
  if (error.disposition !== undefined && typeof error.disposition !== "function") return false;
  return true;
}

export function normalizeError(error: unknown): ContextError {
  if (isContextError(error)) return error;
  if (error instanceof Error) return { code: "UNKNOWN", message: error.message };
  return { code: "UNKNOWN", message: String(error ?? "读取失败") };
}

export function errorText(error: unknown): string {
  const e = normalizeError(error);
  if (typeof e.disposition === "function") return e.disposition();
  return e.message ?? "读取失败";
}

export interface TagVisualSpec {
  className: string;
  displayText: string;
  isMapDiamond: boolean;
  accentHex: string;
}

const DYNAMIC_WF_HUES = ["#0891b2", "#4f46e5", "#c026d3", "#ea580c", "#0d9488", "#2563eb"];

function hashTagIndex(tag: string): number {
  let h = 0;
  for (let i = 0; i < tag.length; i += 1) {
    h = (h * 31 + tag.charCodeAt(i)) >>> 0;
  }
  return h % DYNAMIC_WF_HUES.length;
}

/** 固定内置标签色卡：双平台统一颜色分配，`wayfinder:map` 独占亮金色 + ◆ 菱形标记。 */
export function classifyTagVisual(rawTag: string, shortPreset = false): TagVisualSpec {
  const tag = rawTag.trim();
  const lower = tag.toLowerCase();

  if (lower === "wayfinder:map") {
    return {
      className: "wf-badge wf-kind-map",
      displayText: shortPreset ? "◆ map" : `◆ ${tag}`,
      isMapDiamond: true,
      accentHex: "#d97706",
    };
  }
  if (lower === "wayfinder:task") {
    return {
      className: "wf-badge wf-kind-task",
      displayText: shortPreset ? "task" : tag,
      isMapDiamond: false,
      accentHex: "#7c3aed",
    };
  }
  if (lower === "wayfinder:grilling") {
    return {
      className: "wf-badge wf-kind-grilling",
      displayText: shortPreset ? "grilling" : tag,
      isMapDiamond: false,
      accentHex: "#db2777",
    };
  }
  if (lower === "wayfinder:research") {
    return {
      className: "wf-badge wf-kind-research",
      displayText: shortPreset ? "research" : tag,
      isMapDiamond: false,
      accentHex: "#0d9488",
    };
  }
  if (lower === "wayfinder:prototype") {
    return {
      className: "wf-badge wf-kind-prototype",
      displayText: shortPreset ? "prototype" : tag,
      isMapDiamond: false,
      accentHex: "#0284c7",
    };
  }
  if (lower.startsWith("wayfinder:")) {
    const shortName = tag.slice("wayfinder:".length);
    const hex = DYNAMIC_WF_HUES[hashTagIndex(lower)];
    return {
      className: "wf-badge wf-kind-custom",
      displayText: shortPreset ? shortName : tag,
      isMapDiamond: false,
      accentHex: hex,
    };
  }

  // Matt 定义的 5 个分诊标签内置固定色卡
  if (lower === "needs-triage") {
    return {
      className: "wf-badge wf-triage-needs-triage",
      displayText: tag,
      isMapDiamond: false,
      accentHex: "#ea580c",
    };
  }
  if (lower === "needs-info") {
    return {
      className: "wf-badge wf-triage-needs-info",
      displayText: tag,
      isMapDiamond: false,
      accentHex: "#b45309",
    };
  }
  if (lower === "ready-for-agent") {
    return {
      className: "wf-badge wf-triage-ready-for-agent",
      displayText: tag,
      isMapDiamond: false,
      accentHex: "#15803d",
    };
  }
  if (lower === "ready-for-human") {
    return {
      className: "wf-badge wf-triage-ready-for-human",
      displayText: tag,
      isMapDiamond: false,
      accentHex: "#1d4ed8",
    };
  }
  if (lower === "wontfix") {
    return {
      className: "wf-badge wf-triage-wontfix",
      displayText: tag,
      isMapDiamond: false,
      accentHex: "#57606a",
    };
  }

  return {
    className: "wf-badge wf-tag-neutral",
    displayText: tag,
    isMapDiamond: false,
    accentHex: "#64748b",
  };
}

export function createTagBadge(tag: string): HTMLSpanElement {
  const spec = classifyTagVisual(tag, false);
  const span = document.createElement("span");
  span.dataset.slot = "badge";
  span.dataset.tag = tag;
  span.className = spec.className;
  if (spec.className.includes("wf-kind-custom")) {
    span.style.setProperty("--wf-custom-color", spec.accentHex);
  }
  span.textContent = spec.displayText;
  return span;
}

export function formatResourceStateSummary(state: ResourceState): string {
  const covMap: Record<ResourceState["coverage"], string> = {
    complete: "完整",
    partial: "部分",
    bounded: "有界",
    none: "未缓存",
  };
  const refMap: Record<ResourceState["refreshState"], string> = {
    idle: "",
    queued: "排队刷新",
    refreshing: "后台刷新中",
    deferred: "退避延后",
    offline: "离线快照",
    error: "刷新异常",
  };
  const checked = state.lastCheckedAt ? new Date(state.lastCheckedAt).toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }) + " 本地" : "检查时间未知";
  const permission = state.permissionState === "verified" ? "" : " · 权限待核实";
  const coverage = state.coverage === "complete" ? "缓存完整" : covMap[state.coverage];
  const summary = [coverage, state.available ? "" : "不可用", refMap[state.refreshState], checked].filter(Boolean);
  return summary.join(" · ") + permission;
}

function renderInlineMarkdown(escapedLine: string, knownIids?: ReadonlySet<number>): string {
  let out = escapedLine;
  // 行内代码
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // 粗体
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Markdown 链接 [text](https://...)
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  // 同仓库已知 #iid 引用转为可点内部按钮
  if (knownIids && knownIids.size > 0) {
    out = out.replace(/(^|[\s(,:;])#(\d+)\b/g, (full, prefix: string, digits: string) => {
      const iid = Number(digits);
      if (!knownIids.has(iid)) return full;
      return `${prefix}<button type="button" class="md-issue-ref" data-slot="button" data-md-issue="${iid}">#${iid}</button>`;
    });
  }
  return out;
}

/** 零依赖安全 Markdown 排版：完全基于 safe() 转义，保留原始信息且支持表格/代码段/任务项与同仓 #iid 内跳。 */
export function renderSafeMarkdown(rawBody: string, knownIids?: ReadonlySet<number>): string {
  if (!rawBody || !rawBody.trim()) {
    return '<p class="muted">（无正文内容）</p>';
  }
  const lines = rawBody.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let inFence = false;
  let fenceLang = "";
  let fenceLines: string[] = [];
  let listItems: string[] = [];
  let tableRows: string[][] = [];

  const flushList = (): void => {
    if (!listItems.length) return;
    blocks.push(`<ul>${listItems.join("")}</ul>`);
    listItems = [];
  };

  const flushTable = (): void => {
    if (!tableRows.length) return;
    const header = tableRows[0];
    const bodyRows = tableRows.slice(1).filter((r) => !r.every((cell) => /^[-:\s]+$/.test(cell)));
    const thead = `<thead><tr>${header.map((c) => `<th>${renderInlineMarkdown(safe(c.trim()), knownIids)}</th>`).join("")}</tr></thead>`;
    const tbody = bodyRows.length
      ? `<tbody>${bodyRows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td>${renderInlineMarkdown(safe(c.trim()), knownIids)}</td>`).join("")}</tr>`,
          )
          .join("")}</tbody>`
      : "";
    blocks.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
    tableRows = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^```(\S*)\s*$/);
    if (fenceMatch) {
      flushList();
      flushTable();
      if (!inFence) {
        inFence = true;
        fenceLang = fenceMatch[1] ?? "";
        fenceLines = [];
      } else {
        const langAttr = fenceLang ? ` data-lang="${safe(fenceLang)}"` : "";
        blocks.push(`<pre class="md-code"${langAttr}><code>${safe(fenceLines.join("\n"))}</code></pre>`);
        inFence = false;
        fenceLang = "";
        fenceLines = [];
      }
      continue;
    }
    if (inFence) {
      fenceLines.push(line);
      continue;
    }

    if (/^\|(.+)\|\s*$/.test(line.trim())) {
      flushList();
      const cells = line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|");
      tableRows.push(cells);
      continue;
    } else {
      flushTable();
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushList();
      const level = Math.min(4, heading[1].length + 1);
      blocks.push(`<h${level}>${renderInlineMarkdown(safe(heading[2]), knownIids)}</h${level}>`);
      continue;
    }

    const taskMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
      listItems.push(
        `<li class="md-task"><input type="checkbox" disabled${checked} /> <span>${renderInlineMarkdown(safe(taskMatch[2]), knownIids)}</span></li>`,
      );
      continue;
    }

    const bulletMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      listItems.push(`<li>${renderInlineMarkdown(safe(bulletMatch[1]), knownIids)}</li>`);
      continue;
    }

    flushList();

    if (/^\s*>\s?(.*)$/.test(line)) {
      const quoteText = line.replace(/^\s*>\s?/, "");
      blocks.push(`<blockquote>${renderInlineMarkdown(safe(quoteText), knownIids)}</blockquote>`);
      continue;
    }

    if (!line.trim()) {
      continue;
    }

    blocks.push(`<p>${renderInlineMarkdown(safe(line), knownIids)}</p>`);
  }

  flushList();
  flushTable();
  if (inFence) {
    blocks.push(`<pre class="md-code"><code>${safe(fenceLines.join("\n"))}</code></pre>`);
  }
  return blocks.join("\n");
}

export function textSpan(text: string, cls = ""): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = cls;
  span.textContent = text;
  return span;
}
