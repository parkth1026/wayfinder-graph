import type { ErrorAction } from "../../shared/types.ts";
import { isPlainObject } from "../../server/lib/parse.ts";

export const HUB_BASE_PORT = 17600;
export const HUB_PORT_SPAN = 10;

export interface HubError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  action: ErrorAction | null;
}

export function hubError(
  status: number,
  code: string,
  message: string,
  opts: { retryable?: boolean; action?: { kind?: string; label: string } | null } = {},
): HubError {
  const action: ErrorAction | null = opts.action
    ? { kind: opts.action.kind ?? "external", label: opts.action.label }
    : null;
  return { status, code, message, retryable: opts.retryable ?? false, action };
}

export function isHubError(value: unknown): value is HubError {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.status !== "number" ||
    typeof value.code !== "string" ||
    typeof value.message !== "string" ||
    typeof value.retryable !== "boolean"
  ) {
    return false;
  }
  if (value.action === null) return true;
  return (
    isPlainObject(value.action) &&
    (value.action.kind === undefined || typeof value.action.kind === "string") &&
    typeof value.action.label === "string"
  );
}
