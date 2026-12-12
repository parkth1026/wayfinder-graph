import type { AccessContextRef, CapabilityMatrix, OperationRecord, RemoteRef } from "../../shared/types.ts";
import { CliTransport } from "./cli-transport.ts";
import { UncertainDeliveryError, type ResolvedRemoteCommand, type UnknownOperationVerifier } from "./command-service.ts";
import { ApiError } from "./errors.ts";

type Creation = Extract<ResolvedRemoteCommand, { kind: "create-issue" | "create-comment" }>;
type WireItem = {
  id?: number;
  number?: number;
  iid?: number;
  project_id?: number;
  noteable_iid?: number;
  issue_url?: string;
  title?: string;
  body?: string;
  description?: string;
  author?: { id: number };
  user?: { id: number };
  html_url?: string;
  web_url?: string;
};

export function restrictedWriteCapabilities(matrix: CapabilityMatrix, enabled: boolean): CapabilityMatrix {
  const result = { ...matrix, createComment: matrix.commentCrud };
  for (const key of Object.keys(matrix) as (keyof CapabilityMatrix)[]) {
    const decl = matrix[key];
    if (!decl || (key === "createIssue" && enabled) || !decl.implemented) continue;
    result[key] = { ...decl, implemented: false, status: "unimplemented", reason: "尚未提供可独立回读的写入路径，已停用" };
  }
  if (!enabled) {
    result.createComment = result.createIssue = { ...matrix.createIssue, implemented: false, status: "unimplemented",
      reason: "此连接仅保存草稿。远端写入默认关闭。" };
  }
  return result;
}

const cli = new CliTransport();
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

// Numeric project routes survive renames. Never follow a URL supplied by a mutation response.
export function createRemoteWriter(opts: {
  projectId: string;
  enabled: boolean;
  isolatedWriteTest: boolean;
  apiBase: string;
  getToken: () => string;
  current: () => AccessContextRef;
}) {
  const apiBase = new URL(opts.apiBase);
  const request = async (ctx: AccessContextRef, endpoint: string, payload?: object) => {
    if (!opts.enabled) throw new ApiError(403, "WRITE_DISABLED", "未启用远端写入");
    const current = opts.current();
    if (!ctx.principalId || ctx.principalId !== current.principalId || ctx.authGeneration !== current.authGeneration ||
        ctx.bindingId !== current.bindingId || ctx.platform !== current.platform || ctx.host !== current.host) {
      throw new ApiError(403, "AUTH_GENERATION_CHANGED", "连接身份已变化，请重新载入项目");
    }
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
    const { status, json } = await cli.execute<WireItem>({
      auth: { accessContext: ctx, token }, method, endpoint, jsonBody: payload, timeoutMs: 15000,
    });
    return { status, json };
  };

  const path = (cmd: Creation, target?: RemoteRef) => {
    const issues = (cmd.platform === "github" ? "repositories/" : "projects/") + opts.projectId + "/issues";
    if (cmd.kind === "create-issue") return target ? issues + "/" + target.displayNumber : issues;
    const comments = cmd.platform === "github" ?
      (target ? issues + "/comments" : issues + "/" + cmd.iid + "/comments") : issues + "/" + cmd.iid + "/notes";
    return target ? comments + "/" + target.stableId.split(":")[1] : comments;
  };

  const targetFrom = (ctx: AccessContextRef, cmd: Creation, item: WireItem): RemoteRef | null => {
    const github = cmd.platform === "github";
    const issue = cmd.kind === "create-issue";
    const iid = issue ? (github ? item.number : item.iid) : cmd.iid;
    if (!positive(iid) || !positive(item.id) || String((github ? item.user : item.author)?.id) !== ctx.principalId) return null;
    if (issue && item.title !== cmd.title) return null;
    const body = issue && !github ? item.description : item.body;
    if (body === undefined || (body ?? "").replace(/\r\n/g, "\n") !== cmd.body.replace(/\r\n/g, "\n")) return null;
    if (!github && String(item.project_id) !== opts.projectId && (issue || item.project_id !== undefined)) return null;
    if (!issue && github) {
      const ownerPath = "/repos/" + cmd.projectKey.toLowerCase() + "/issues/" + iid;
      const issuePath = new URL(item.issue_url ?? "").pathname.toLowerCase();
      if (issuePath !== ownerPath && issuePath !== "/repositories/" + opts.projectId + "/issues/" + iid) return null;
    }
    if (!issue && !github && item.noteable_iid !== iid) return null;
    const webUrl = github ? item.html_url : item.web_url;
    return { platform: cmd.platform, host: ctx.host, projectKey: cmd.projectKey,
      kind: issue ? "issue" : "comment", stableId: issue ? String(item.id) : iid + ":" + item.id,
      displayNumber: iid, webUrl: webUrl && new URL(webUrl).host === ctx.host && /^https?:\/\//.test(webUrl) ? webUrl : undefined };
  };

  const confirm = async (ctx: AccessContextRef, cmd: Creation, target: RemoteRef) => {
    const { status, json } = await request(ctx, path(cmd, target));
    if (status !== 200 || !json) return false;
    const actual = targetFrom(ctx, cmd, json);
    if (!actual || actual.stableId !== target.stableId || actual.displayNumber !== target.displayNumber) return false;
    return true;
  };

  const execute = async (cmd: ResolvedRemoteCommand, op: OperationRecord) => {
    const ctx = op.accessContext;
    if (cmd.kind !== "create-issue" && cmd.kind !== "create-comment")
      throw new ApiError(422, "CAPABILITY_UNIMPLEMENTED", "该写入尚未启用");
    if (cmd.kind === "create-issue" && (cmd.nativeParentIid || cmd.nativeBlockedByIids.length ||
        cmd.gitlabRelatesToLinks.length || cmd.labels.length || cmd.assignees.length))
      throw new ApiError(422, "CAPABILITY_UNIMPLEMENTED", "当前仅支持不带标签、负责人和关系的新建 Issue");
    const user = await request(ctx, "user");
    if (user.status !== 200 || String(user.json?.id) !== ctx.principalId)
      throw new ApiError(403, "IDENTITY_MISMATCH", "无法确认原平台身份，未发送写入");
    const payload = cmd.kind === "create-comment" ? { body: cmd.body } :
      { title: cmd.title, [cmd.platform === "github" ? "body" : "description"]: cmd.body };
    let target: RemoteRef | null = null;
    try {
      const { status, json } = await request(ctx, path(cmd), payload);
      if (status && [400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429].includes(status))
        throw new ApiError(status, "WRITE_REJECTED", "平台拒绝写入 (HTTP " + status + ")，请检查权限和内容");
      if (status === 201 && json) target = targetFrom(ctx, cmd, json);
      if (target && await confirm(ctx, cmd, target)) return { target, verified: true };
    } catch (err) {
      if (err instanceof ApiError && err.code === "WRITE_REJECTED") throw err;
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
      if (await confirm(op.accessContext, cmd, t)) return { status: "succeeded", resolvedTarget: t };
    } catch {
      // A timeout or a disappeared resource cannot prove that a previous POST was rejected.
    }
    return { status: "inconclusive", reason: "平台回读尚未匹配原操作" };
  };
  return { execute, verify };
}
