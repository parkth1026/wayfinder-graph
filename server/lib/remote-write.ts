import type { AccessContextRef, CapabilityMatrix, OperationRecord, RemoteRef } from "../../shared/types.ts";
import { CliTransport } from "./cli-transport.ts";
import { UncertainDeliveryError, type RemoteCommandResult, type ResolvedRemoteCommand, type UnknownOperationVerifier } from "./command-service.ts";
import { ApiError, errors } from "./errors.ts";
import { currentUpstreamContext } from "./outlet.ts";
import { isPositiveIid } from "./parse.ts";

type Creation = Extract<ResolvedRemoteCommand, { kind: "create-issue" | "create-comment" }>;
type WireItem = {
  id?: number;
  archived?: boolean;
  has_issues?: boolean;
  issues_enabled?: boolean;
  issues_access_level?: string;
  permissions?: {
    push?: boolean;
    project_access?: { access_level?: number } | null;
    group_access?: { access_level?: number } | null;
  };
  number?: number;
  iid?: number;
  project_id?: number;
  noteable_iid?: number;
  issue_url?: string;
  repository_url?: string;
  repository?: { id?: number; full_name?: string };
  title?: string;
  body?: string;
  description?: string;
  author?: { id: number; username?: string };
  user?: { id: number; login?: string };
  created_at?: string;
  updated_at?: string;
  state?: string;
  html_url?: string;
  web_url?: string;
};

export function restrictedWriteCapabilities(matrix: CapabilityMatrix, enabled: boolean): CapabilityMatrix {
  const result = { ...matrix, createComment: matrix.commentCrud };
  for (const key of Object.keys(matrix) as (keyof CapabilityMatrix)[]) {
    const decl = matrix[key];
    if (!decl || key === "createIssue" || !decl.implemented) continue;
    result[key] = { ...decl, implemented: false, status: "unimplemented", reason: "尚未提供可独立回读的写入路径，已停用" };
  }
  for (const key of ["createIssue", "createComment"] as const) {
    const cap = result[key];
    if (cap.status === "supported")
      result[key] = { ...cap, authorized: "unknown", reason: "提交时由平台检查写入权限。" };
  }
  if (!enabled) {
    result.createComment = result.createIssue = { ...result.createIssue, implemented: false, status: "unimplemented",
      reason: "此连接仅保存草稿。远端写入默认关闭。" };
  }
  return result;
}

class WriteContextChanged extends ApiError {}

const cli = new CliTransport();
const positive = isPositiveIid;

export function createRemoteWriter(opts: {
  projectId: string;
  enabled: boolean;
  isolatedWriteTest: boolean;
  apiBase: string;
  getToken: () => string;
  current: () => AccessContextRef;
}) {
  const apiBase = new URL(opts.apiBase);
  const assertCurrent = (ctx: AccessContextRef) => {
    if (!opts.enabled) throw new ApiError(403, "WRITE_DISABLED", "未启用远端写入");
    const current = opts.current();
    if (!ctx.principalId || ctx.principalId !== current.principalId || ctx.authGeneration !== current.authGeneration ||
        ctx.bindingId !== current.bindingId || ctx.platform !== current.platform || ctx.host !== current.host) {
      throw new WriteContextChanged(403, "AUTH_GENERATION_CHANGED", "连接身份已变化，请重新载入项目");
    }
  };
  const request = async (ctx: AccessContextRef, endpoint: string, payload?: object) => {
    assertCurrent(ctx);
    const method = payload ? "POST" : "GET";
    const token = opts.getToken();
    if (opts.isolatedWriteTest) {
      if (apiBase.hostname !== "127.0.0.1" || apiBase.host !== ctx.host) throw new Error("非隔离上游");
      const res = await fetch(new URL(endpoint, apiBase), {
        method, redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      return { status: res.status, json: (await res.json().catch(() => null)) as WireItem | null };
    }
    const signal = AbortSignal.timeout(15000);
    const settle = await currentUpstreamContext()?.admission?.(new URL(endpoint, apiBase).href, signal);
    let result;
    try {
      assertCurrent(ctx);
      result = await cli.execute<WireItem>({
        auth: { accessContext: ctx, token }, method, endpoint, jsonBody: payload, signal, timeoutMs: 15000,
      });
    } catch (error) {
      await settle?.({ status: null, uncertain: true });
      throw error;
    }
    const { status, json, timedOut, headers } = result;
    const { retryAfter, pollIntervalSec, rateLimitLimit, rateLimitRemaining, rateLimitResetEpochSec } = headers;
    await settle?.({
      status, timedOut, isSecondaryRateLimit: result.error?.code === "RATE_LIMITED" && rateLimitRemaining !== 0,
      headers: { retryAfter, pollIntervalSec, rateLimitLimit, rateLimitRemaining, rateLimitResetEpochSec },
    });
    return { status, json };
  };

  const path = (cmd: Creation, target?: RemoteRef) => {
    const issues = (cmd.platform === "github" ? "repositories/" : "projects/") + opts.projectId + "/issues";
    if (cmd.kind === "create-issue") return target ? issues + "/" + target.displayNumber : issues;
    const comments = cmd.platform === "github" ?
      (target ? issues + "/comments" : issues + "/" + cmd.iid + "/comments") : issues + "/" + cmd.iid + "/notes";
    if (!target) return comments;
    const [, commentId] = target.stableId.split(":");
    return comments + "/" + (commentId ?? "");
  };

  const targetFrom = (ctx: AccessContextRef, cmd: Creation, item: WireItem): RemoteRef | null => {
    const github = cmd.platform === "github";
    const issue = cmd.kind === "create-issue";
    const iid = issue ? (github ? item.number : item.iid) : cmd.iid;
    if (!positive(iid) || !positive(item.id) || String((github ? item.user : item.author)?.id) !== ctx.principalId) return null;
    if (issue && item.title !== cmd.title) return null;
    const body = issue && !github ? item.description : item.body;
    if (body === undefined || (body ?? "").replace(/\r\n/g, "\n") !== cmd.body.replace(/\r\n/g, "\n")) return null;
    if (item.project_id !== undefined && String(item.project_id) !== opts.projectId) return null;
    if (!github && issue && item.project_id === undefined) return null;
    if (!issue && !github && item.noteable_iid !== iid) return null;

    const project = cmd.projectKey.toLowerCase();
    const matches = (raw: string, host: string, paths: string[]) => {
      const url = new URL(raw);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
        url.host === host.toLowerCase() && paths.includes(decodeURIComponent(url.pathname).toLowerCase());
    };
    if (github) {
      const repos = ["repos/" + project, "repositories/" + opts.projectId]
        .map(path => apiBase.pathname.toLowerCase() + path);
      if (item.repository?.id !== undefined && String(item.repository.id) !== opts.projectId) return null;
      if (item.repository?.full_name !== undefined && item.repository.full_name.toLowerCase() !== project) return null;
      if (item.repository_url !== undefined && !matches(item.repository_url, apiBase.host, repos)) return null;
      if ((!issue || item.issue_url !== undefined) &&
          !matches(item.issue_url ?? "", apiBase.host, repos.map(repo => repo + "/issues/" + iid))) return null;
    }
    const webUrl = github ? item.html_url : item.web_url;
    const root = github ? "/" : apiBase.pathname.replace(/api\/v4\/$/i, "");
    const webPath = root.toLowerCase() + project + (github ? "/issues/" : "/-/issues/") + iid;
    if (webUrl !== undefined && !matches(webUrl, ctx.host, [webPath])) return null;
    return { platform: cmd.platform, host: ctx.host, projectKey: cmd.projectKey,
      kind: issue ? "issue" : "comment", stableId: issue ? String(item.id) : iid + ":" + item.id,
      displayNumber: iid, webUrl };
  };

  const confirm = async (ctx: AccessContextRef, cmd: Creation, target: RemoteRef) => {
    const { status, json } = await request(ctx, path(cmd, target));
    if (status !== 200 || !json) return null;
    const actual = targetFrom(ctx, cmd, json);
    if (!actual || actual.stableId !== target.stableId || actual.displayNumber !== target.displayNumber) return null;
    const item: RemoteCommandResult["item"] = {
      title: json.title,
      body: (cmd.kind === "create-issue" && cmd.platform === "gitlab" ? json.description : json.body) ?? "",
      author: cmd.platform === "github" ? json.user?.login : json.author?.username,
      state: json.state === "closed" ? "closed" : json.state === "open" || json.state === "opened" ? "opened" : undefined,
      createdAt: json.created_at,
      updatedAt: json.updated_at ?? json.created_at,
    };
    return { target: actual, verified: true, item };
  };

  const execute = async (cmd: ResolvedRemoteCommand, op: OperationRecord) => {
    const ctx = op.accessContext;
    if (cmd.kind !== "create-issue" && cmd.kind !== "create-comment")
      throw new ApiError(422, "CAPABILITY_UNIMPLEMENTED", "该写入尚未启用");
    if (cmd.kind === "create-issue" && (cmd.nativeParentIid || cmd.nativeBlockedByIids.length ||
        cmd.gitlabRelatesToLinks.length || cmd.labels.length || cmd.assignees.length))
      throw new ApiError(422, "CAPABILITY_UNIMPLEMENTED", "当前仅支持不带标签、负责人和关系的新建 Issue");
    const user = await request(ctx, "user");
    assertCurrent(ctx);
    if (user.status === 401) throw errors.authExpired(ctx.host);
    if (user.status !== 200 || !positive(user.json?.id))
      throw new ApiError(403, "WRITE_REJECTED", "无法确认原平台身份，未发送写入");
    if (String(user.json.id) !== ctx.principalId)
      throw new ApiError(403, "IDENTITY_MISMATCH", "原平台身份已变化，未发送写入");
    const payload = cmd.kind === "create-comment" ? { body: cmd.body } :
      { title: cmd.title, [cmd.platform === "github" ? "body" : "description"]: cmd.body };
    let target: RemoteRef | null = null;
    try {
      const { status, json } = await request(ctx, path(cmd), payload);
      if (status === 401) {
        assertCurrent(ctx);
        throw errors.authExpired(ctx.host);
      }
      if (status && [400, 403, 404, 405, 409, 410, 413, 415, 422, 429].includes(status))
        throw new ApiError(status, status === 403 ? "WRITE_FORBIDDEN" : "WRITE_REJECTED", "平台拒绝写入 (HTTP " + status + ")，请检查权限和内容");
      if (status === 201 && json) target = targetFrom(ctx, cmd, json);
      if (target) {
        const result = await confirm(ctx, cmd, target);
        if (result) return result;
      }
    } catch (err) {
      if (!target && err instanceof ApiError &&
          (err instanceof WriteContextChanged || ["AUTH_EXPIRED", "WRITE_REJECTED", "WRITE_FORBIDDEN", "RATE_LIMITED"].includes(err.code))) throw err;
    }
    const err = new UncertainDeliveryError("未能回读与本次写入一致的远端内容，请核对原平台，勿重复提交。");
    err.receipt = target ?? undefined;
    throw err;
  };

  const verify: UnknownOperationVerifier = async (op, _saved, cmd) => {
    const t = op.target;
    if (!cmd || !positive("displayNumber" in t ? t.displayNumber : undefined) ||
        !((cmd.kind === "create-issue" && t.kind === "issue" && /^\d+$/.test(t.stableId)) ||
          (cmd.kind === "create-comment" && t.kind === "comment" && /^\d+:\d+$/.test(t.stableId))))
      return { status: "inconclusive", reason: "尚未获得平台回执，无法自动确认" };
    try {
      const user = await request(op.accessContext, "user");
      if (user.status !== 200 || String(user.json?.id) !== op.accessContext.principalId) return { status: "inconclusive", authUnavailable: true };
      const result = await confirm(op.accessContext, cmd, t);
      if (result) return { status: "succeeded", resolvedTarget: result.target, item: result.item };
    } catch {
      // A timeout or a disappeared resource cannot prove that a previous POST was rejected.
    }
    return { status: "inconclusive", reason: "平台回读尚未匹配原操作" };
  };
  // A fresh project role can justify an explicit retry. It cannot prove the token's write scopes.
  const checkProjectRole = async (ctx: AccessContextRef) => {
    const user = await request(ctx, "user");
    if (user.status !== 200 || String(user.json?.id) !== ctx.principalId) return false;
    const github = ctx.platform === "github";
    const { status, json } = await request(ctx, (github ? "repositories/" : "projects/") + opts.projectId);
    if (status !== 200 || String(json?.id) !== opts.projectId || json?.archived !== false) return false;
    if (github) return json.has_issues === true && json.permissions?.push === true;
    if (json.issues_enabled !== true || json.issues_access_level === "disabled") return false;
    return [json.permissions?.project_access, json.permissions?.group_access]
      .some(role => positive(role?.access_level) && role.access_level >= 30);
  };
  return { execute, verify, checkProjectRole };
}
