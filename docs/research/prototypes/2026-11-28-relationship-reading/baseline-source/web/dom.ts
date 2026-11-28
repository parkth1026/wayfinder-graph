// DOM 查询与纯展示工具：按 id 取元素用泛型收窄，HTML 转义，时间与平台措辞统一。
import type { BackendInfo, ContextError } from "./types.js";

/** 按 id 取元素；缺元素属于模板损坏，直接抛错而不是静默空渲染。 */
export function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少元素 #${id}`);
  return element as T;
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

/** T(HH:MM) → HH:MM，无时间部分返回空串（列表/同步按钮用）。 */
export function shortTime(iso: unknown): string {
  const match = String(iso ?? "").match(/T(\d{2}:\d{2})/);
  return match ? match[1] : "";
}

/** T(HH:MM) → HH:MM，否则原样返回（阅读器内保留原始值可读性更好）。 */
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
  button.textContent = text;
  button.className = cls;
  button.onclick = onClick;
  return button;
}

function isContextError(error: unknown): error is ContextError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as ContextError).code === "string"
  );
}

/** 未知异常归一为统一错误视图；ApiError 与 auth.error 报文原样通过。 */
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
