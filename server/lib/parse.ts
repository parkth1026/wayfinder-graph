import type {
  ConnectionId,
  DiscoveryItem,
  IssueAccess,
  NonEmptyArray,
  PermitId,
  Platform,
  PortNumber,
  PositiveIid,
  ProcessId,
} from "../../shared/types.ts";

export function isNonEmptyArray<T>(arr: T[]): arr is NonEmptyArray<T> {
  return arr.length > 0;
}

export function isConnectionId(value: unknown): value is ConnectionId {
  return typeof value === "string" && value.trim().length > 0;
}

export function isPermitId(value: unknown): value is PermitId {
  return typeof value === "string" && /^adm_\d+_[0-9a-f]+$/i.test(value);
}

export function parsePermitId(value: string): PermitId {
  if (!isPermitId(value)) throw new Error(`Invalid permitId: ${value}`);
  return value;
}

export function isPortNumber(value: unknown): value is PortNumber {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function isProcessId(value: unknown): value is ProcessId {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isPositiveIid(value: unknown): value is PositiveIid {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonUnknown(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const parsed = parseJsonUnknown(raw);
  return isPlainObject(parsed) ? parsed : null;
}

export function isPlatform(value: unknown): value is Platform {
  return value === "gitlab" || value === "github";
}

export function isDiscoveryIssueAccess(
  value: unknown,
): value is DiscoveryItem["issueAccess"] {
  return value === "unchecked" || value === "readable" || value === "disabled";
}

export function isIssueAccess(value: unknown): value is IssueAccess {
  return (
    isDiscoveryIssueAccess(value) ||
    value === "unknown" ||
    value === "unavailable-or-unknown"
  );
}

export function isDiscoveryItem(value: unknown): value is DiscoveryItem {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.pathWithNamespace === "string" &&
    typeof value.membership === "boolean" &&
    isDiscoveryIssueAccess(value.issueAccess)
  );
}

export type CliStringOptionResult =
  | { kind: "missing" }
  | { kind: "present"; value: string }
  | { kind: "missing-value" };

export function readCliStringOption(
  args: Record<string, string | boolean>,
  key: string,
): CliStringOptionResult {
  const raw = args[key];
  if (raw === undefined || raw === false) return { kind: "missing" };
  if (typeof raw === "string" && raw.length > 0) return { kind: "present", value: raw };
  return { kind: "missing-value" };
}

export function errorMessage(error: unknown, fallback = "未知错误"): string {
  if (error instanceof Error) return error.message || fallback;
  if (isPlainObject(error) && typeof error.message === "string" && error.message.length > 0) {
    return error.message;
  }
  return error == null ? fallback : String(error);
}

export function errorStack(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}
