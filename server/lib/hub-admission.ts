import { createHash, createHmac } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { readHubRuntime } from "./registry.ts";
import { errors } from "./errors.ts";
import type { AdmissionOutcomeReport, QuotaBucketKind } from "../../hub/lib/admission-authority.ts";

export type ControlRequest = {
  connectionId: string;
  issued: number;
} & (
  | { action: "acquire"; bucket: QuotaBucketKind; endpoint: string; authGeneration: number }
  | { action: "complete"; permitId: string; outcome: AdmissionOutcomeReport }
);

export interface ControlResponse {
  permitId?: string;
  reason?: string;
  retryAfterMs?: number;
  accepted?: boolean;
}

export function controlSignature(key: string, payload: unknown): string {
  return createHmac("sha256", key).update("admission-v1:" + JSON.stringify(payload)).digest("hex");
}

export function httpOutcome(response: Response): AdmissionOutcomeReport {
  const headers = response.headers;
  const numeric = (name: string) => {
    const raw = headers.get("x-" + name) ?? headers.get(name);
    return raw && /^\d+$/.test(raw) ? Number(raw) : null;
  };
  return {
    status: response.status,
    headers: {
      retryAfter: headers.get("retry-after"),
      pollIntervalSec: numeric("poll-interval"),
      rateLimitLimit: numeric("ratelimit-limit"),
      rateLimitRemaining: numeric("ratelimit-remaining"),
      rateLimitResetEpochSec: numeric("ratelimit-reset"),
    },
  };
}

export function hubAdmission(root: string, connectionId: string, key: string, authGeneration: number) {
  async function call(input: ControlRequest, signal?: AbortSignal): Promise<ControlResponse> {
    const hub = readHubRuntime(root);
    if (!hub?.port) throw errors.upstreamUnavailable("连接管理进程未就绪");
    const timeout = AbortSignal.timeout(2000);
    const response = await fetch("http://127.0.0.1:" + hub.port + "/api/hub/admission", {
      method: "POST", redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "x-wayfinder-control": controlSignature(key, input) },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw errors.upstreamUnavailable("连接管理进程拒绝准入");
    const result = await response.json() as ControlResponse;
    if (response.headers.get("x-wayfinder-control") !== controlSignature(key, [input, result]))
      throw errors.upstreamUnavailable("准入响应校验失败");
    return result;
  }

  return async function acquire(url: string, signal: AbortSignal) {
    const path = new URL(url).pathname;
    const bucket = path.endsWith("/graphql") ? "graphql" : /\/search\//.test(path) ? "search" : "core";
    const endpoint = createHash("sha256").update(url).digest("hex");
    for (;;) {
      const result = await call({ action: "acquire", connectionId, authGeneration, bucket, endpoint, issued: Date.now() }, signal);
      const { permitId } = result;
      if (permitId) return async (outcome: AdmissionOutcomeReport) => {
        const completed = await call({ action: "complete", connectionId, permitId, outcome, issued: Date.now() });
        if (!completed.accepted) throw errors.upstreamUnavailable("准入许可已失效");
      };
      if (result.reason !== "CONCURRENCY_LIMIT") {
        const retryAfterUntil = Date.now() + (result.retryAfterMs ?? 1000);
        throw Object.assign(errors.rateLimited(new Date(retryAfterUntil).toISOString()), {
          outletRetryAfter: true, retryAfterUntil,
        });
      }
      await wait(50, undefined, { signal });
    }
  };
}
