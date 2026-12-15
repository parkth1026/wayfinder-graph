// U5 四层平台能力矩阵驱动的 Command 写回服务、幂等受理去重、离线草稿、同字段冲突检测与 unknown 写入屏障（ADR-0002）。
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AccessContextRef,
  ApiErrorPayload,
  CapabilityDeclaration,
  CapabilityMatrix,
  CapabilityTierStatus,
  CommandConflictDiff,
  CommandExecutionResponse,
  CommandPayloadMap,
  CommandSubmissionInput,
  OperationActionKind,
  OperationLifecycleState,
  OperationRecord,
  OperationsListResponse,
  Platform,
  RemoteRef,
  TypedCommandVariant,
} from "../../shared/types.ts";
import {
  type CapabilityContextInput,
  deriveCapabilityMatrix,
  parseBodyBlockedBy,
  parseBodyPartOf,
} from "../domain/kernel.ts";
import { ApiError } from "./errors.ts";
import { isPlainObject } from "./parse.ts";

const SUPPORTED_ACTIONS = {
  "create-issue": true,
  "edit-issue": true,
  "close-issue": true,
  "reopen-issue": true,
  "delete-issue": true,
  "create-comment": true,
  "edit-comment": true,
  "delete-comment": true,
  "update-relations": true,
} satisfies Record<OperationActionKind, true>;

function createOperationRecord(
  meta: Pick<
    OperationRecord,
    "clientRequestId" | "operationId" | "accessContext" | "target" | "action" | "baseVersion" | "createdAt"
  >,
  lifecycle: OperationLifecycleState,
): OperationRecord {
  const { kind: _kind, ...state } = lifecycle;
  return {
    ...meta,
    ...state,
    updatedAt: meta.createdAt,
  };
}

function applyOperationLifecycle(
  record: OperationRecord,
  lifecycle: OperationLifecycleState,
  updatedAt: string,
): void {
  const { kind: _kind, ...state } = lifecycle;
  Object.assign(record, state);
  record.updatedAt = updatedAt;
}

function isOperationActionKind(action: unknown): action is OperationActionKind {
  return typeof action === "string" && Object.hasOwn(SUPPORTED_ACTIONS, action);
}

function toTypedCommandVariant(
  action: OperationActionKind,
  payload: CommandPayloadMap[OperationActionKind],
): TypedCommandVariant {
  if (!isOperationActionKind(action)) {
    throw new ApiError(400, "BAD_REQUEST", `未知 Command 动作：${String(action)}`, null, false);
  }
  return { action, payload } as TypedCommandVariant;
}

const TIER_HTTP_STATUS: Record<CapabilityTierStatus, number> = {
  supported: 200,
  forbidden: 403,
  unsupported_by_platform: 422,
  unsupported_by_plan: 422,
  unimplemented: 422,
  unknown: 403,
};

const TIER_ERROR_CODES: Record<CapabilityTierStatus, string> = {
  supported: "OK",
  forbidden: "CAPABILITY_FORBIDDEN",
  unsupported_by_platform: "CAPABILITY_UNSUPPORTED_BY_PLATFORM",
  unsupported_by_plan: "CAPABILITY_UNSUPPORTED_BY_PLAN",
  unimplemented: "CAPABILITY_UNIMPLEMENTED",
  unknown: "CAPABILITY_UNKNOWN",
};

export interface TargetIssueSnapshot {
  iid: number;
  title: string;
  body: string;
  version?: string | null;
}

export interface TargetCommentSnapshot {
  id: string;
  iid: number;
  body: string;
  legacyUnmapped?: boolean;
  version?: string | null;
}

export interface TargetStateReader {
  getIssue(projectKey: string, iid: number): Promise<TargetIssueSnapshot | null> | TargetIssueSnapshot | null;
  getComment(
    projectKey: string,
    iid: number,
    commentId: string,
  ): Promise<TargetCommentSnapshot | null> | TargetCommentSnapshot | null;
}

export interface GitLabRelatesToLinkSpec {
  targetProjectId: string | number;
  targetIssueIid: number;
  linkType: "relates_to";
}

export type ResolvedRemoteCommand =
  | {
      kind: "create-issue";
      platform: Platform;
      projectKey: string;
      title: string;
      body: string;
      labels: string[];
      assignees: string[];
      nativeParentIid: number | null;
      nativeBlockedByIids: number[];
      gitlabRelatesToLinks: GitLabRelatesToLinkSpec[];
    }
  | {
      kind: "edit-issue";
      platform: Platform;
      projectKey: string;
      iid: number;
      title?: string;
      body?: string;
    }
  | {
      kind: "close-issue";
      platform: Platform;
      projectKey: string;
      iid: number;
    }
  | {
      kind: "reopen-issue";
      platform: Platform;
      projectKey: string;
      iid: number;
    }
  | {
      kind: "delete-issue";
      platform: Platform;
      projectKey: string;
      iid: number;
      confirmPermanentDelete: true;
    }
  | {
      kind: "create-comment";
      platform: Platform;
      projectKey: string;
      iid: number;
      body: string;
    }
  | {
      kind: "edit-comment";
      platform: Platform;
      projectKey: string;
      iid: number;
      commentId: string;
      body: string;
    }
  | {
      kind: "delete-comment";
      platform: Platform;
      projectKey: string;
      iid: number;
      commentId: string;
    }
  | {
      kind: "update-relations";
      platform: "github";
      projectKey: string;
      iid: number;
      routingMode: "native";
      nativeParentIid?: number | null;
      nativeBlockedByIids?: number[];
      nativeRelatesToIids?: number[];
    }
  | {
      kind: "update-relations";
      platform: "gitlab";
      projectKey: string;
      iid: number;
      routingMode: "body-convention-and-relates";
      updatedBody?: string;
      nativeBlockedByIids?: number[];
      gitlabRelatesToLinks: GitLabRelatesToLinkSpec[];
    };

export interface RemoteCommandResult {
  verified?: boolean;
  item?: {
    title?: string;
    body: string;
    author?: string;
    state?: "opened" | "closed";
    createdAt?: string;
    updatedAt?: string;
  };
  target?: RemoteRef;
  appliedRevision?: number;
}

export class UncertainDeliveryError extends Error {
  readonly uncertainDelivery = true;
  receipt?: RemoteRef;
  code: string;

  constructor(message: string, code = "UPSTREAM_TIMEOUT_UNKNOWN") {
    super(message);
    this.name = "UncertainDeliveryError";
    this.code = code;
  }
}

export type RemoteCommandExecutor = (
  command: ResolvedRemoteCommand,
  operation: OperationRecord,
) => Promise<RemoteCommandResult | void>;

export type ProjectionCallback = (
  operation: OperationRecord,
  command: ResolvedRemoteCommand,
  result: RemoteCommandResult | void,
) => Promise<number | void> | number | void;

export type UnknownVerificationOutcome =
  | {
      status: "succeeded";
      resolvedTarget?: RemoteRef;
      item?: RemoteCommandResult["item"];
    }
  | {
      status: "not-applied";
      reason?: string;
    }
  | {
      status: "inconclusive";
      authUnavailable?: boolean;
      reason?: string;
    };

export type UnknownOperationVerifier = (
  operation: OperationRecord,
  savedPayload: CommandPayloadMap[OperationActionKind],
  resolvedCommand: ResolvedRemoteCommand | null,
) => Promise<UnknownVerificationOutcome> | UnknownVerificationOutcome;

export interface PersistedOperationEntry {
  record: OperationRecord;
  payloadHash: string;
  payload: CommandPayloadMap[OperationActionKind];
  resolvedCommand: ResolvedRemoteCommand | null;
  conflictDiffs?: CommandConflictDiff[];
  projectRoleRechecked?: boolean;
}

interface OperationsDiskSchema {
  schemaVersion: 1;
  entries: PersistedOperationEntry[];
}

export interface CommandServiceOptions {
  partitionDir: string;
  projectKey: string;
  targetProjectId?: string | number | null;
  getAccessContext: () => AccessContextRef;
  getCapabilityContext: () => Omit<CapabilityContextInput, "writebackImplemented">;
  isOffline?: () => boolean;
  isAuthAvailable?: (ctx: AccessContextRef) => boolean;
  targetStateReader?: TargetStateReader;
  executor?: RemoteCommandExecutor;
  restrictCapabilities?: (input: CapabilityMatrix, draft: boolean) => CapabilityMatrix;
  onProject?: ProjectionCallback;
  getRevision?: () => number;
  now?: () => Date;
  dedupWindowMs?: number;
}

export interface SubmitCommandExtraOptions {
  workflowStatus?: string | null;
}

/** 确定性改写正文顶部的 `Part of #<n>` 与 `Blocked by: #a, #b` 独占规范行，保留其余正文不变。 */
export function formatCanonicalRelationBody(
  originalBody: string,
  updates: {
    parentIid?: number | null;
    blockedByIids?: readonly number[];
  },
): string {
  const normalized = originalBody.replace(/\r\n/g, "\n");
  const lines = normalized.length > 0 ? normalized.split("\n") : [];

  const currentParent = parseBodyPartOf(normalized);
  const currentBlocked = parseBodyBlockedBy(normalized);

  const nextParent = updates.parentIid !== undefined ? updates.parentIid : currentParent;
  const rawBlocked = updates.blockedByIids !== undefined ? updates.blockedByIids : currentBlocked;

  const dedupBlocked: number[] = [];
  const seen: Record<string, true> = {};
  for (const id of rawBlocked) {
    if (Number.isSafeInteger(id) && id > 0) {
      const k = String(id);
      if (!seen[k]) {
        seen[k] = true;
        dedupBlocked.push(id);
      }
    }
  }

  const keptLines: string[] = [];
  for (const line of lines) {
    if (/^Part of\s+#?\d+\s*$/.test(line)) {
      continue;
    }
    if (/^Blocked by:?\s*(.+)$/.test(line)) {
      continue;
    }
    keptLines.push(line);
  }

  while (keptLines.length > 0 && keptLines[0]!.trim() === "") {
    keptLines.shift();
  }

  const headerLines: string[] = [];
  if (nextParent !== null && nextParent !== undefined) {
    headerLines.push(`Part of #${nextParent}`);
  }
  if (dedupBlocked.length > 0) {
    headerLines.push(`Blocked by: ${dedupBlocked.map((n) => `#${n}`).join(", ")}`);
  }

  if (headerLines.length === 0) {
    return keptLines.join("\n");
  }
  if (keptLines.length === 0) {
    return headerLines.join("\n");
  }
  return `${headerLines.join("\n")}\n\n${keptLines.join("\n")}`;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function computeCommandPayloadHash(
  action: OperationActionKind,
  payload: CommandPayloadMap[OperationActionKind],
): string {
  const canonical = canonicalizeJson({ action, payload });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function throwCapabilityRejected(decl: CapabilityDeclaration, fallbackLabel: string): never {
  const httpStatus = TIER_HTTP_STATUS[decl.status] ?? 422;
  const code = TIER_ERROR_CODES[decl.status] ?? "CAPABILITY_UNSUPPORTED";
  const reason = decl.reason ?? `${fallbackLabel} 当前不可用（状态：${decl.status}）`;
  throw new ApiError(httpStatus, code, `[${decl.status}] ${reason}`, null, false);
}

function isUncertainError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const obj = err as { uncertainDelivery?: unknown; code?: unknown; name?: unknown };
  if (obj.uncertainDelivery === true) return true;
  if (
    obj.code === "ETIMEDOUT" ||
    obj.code === "ECONNRESET" ||
    obj.code === "ABORT_ERR" ||
    obj.code === "UPSTREAM_TIMEOUT_UNKNOWN" ||
    obj.name === "AbortError"
  ) {
    return true;
  }
  return false;
}

function toErrorPayload(err: unknown): ApiErrorPayload {
  if (err instanceof ApiError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      action: err.action,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    code: "COMMAND_EXECUTION_FAILED",
    message: msg,
    retryable: false,
    action: null,
  };
}

function normalizePositiveIids(list: readonly number[] | undefined, fieldName: string): number[] {
  if (!list) return [];
  const out: number[] = [];
  const seen: Record<string, true> = {};
  for (const item of list) {
    if (!Number.isSafeInteger(item) || item <= 0) {
      throw new ApiError(400, "BAD_REQUEST", `${fieldName} 必须为正整数 Issue 编号`, null, false);
    }
    const key = String(item);
    if (!seen[key]) {
      seen[key] = true;
      out.push(item);
    }
  }
  return out;
}

export class CommandService {
  readonly file: string;
  private readonly projectKey: string;
  private readonly targetProjectId: string | number | null;
  private readonly getAccessContext: () => AccessContextRef;
  private readonly getCapabilityContext: () => Omit<CapabilityContextInput, "writebackImplemented">;
  private readonly isOfflineFn: () => boolean;
  private readonly isAuthAvailableFn: (ctx: AccessContextRef) => boolean;
  private readonly targetStateReader: TargetStateReader | null;
  private readonly restrictCapabilities: CommandServiceOptions["restrictCapabilities"];
  private readonly executor: RemoteCommandExecutor | null;
  private readonly onProject: ProjectionCallback | null;
  private readonly getRevisionFn: () => number;
  private readonly nowFn: () => Date;
  private readonly dedupWindowMs: number;
  private entries: PersistedOperationEntry[] = [];
  private roleCheckSequence = 0;
  private localRevision = 0;

  constructor(options: CommandServiceOptions) {
    this.file = join(options.partitionDir, "operations.json");
    this.projectKey = options.projectKey;
    this.targetProjectId = options.targetProjectId ?? null;
    this.getAccessContext = options.getAccessContext;
    this.getCapabilityContext = options.getCapabilityContext;
    this.isOfflineFn = options.isOffline ?? (() => false);
    this.isAuthAvailableFn =
      options.isAuthAvailable ??
      ((ctx) => {
        const current = this.getAccessContext();
        return (
          current.bindingId === ctx.bindingId &&
          current.authGeneration === ctx.authGeneration &&
          current.principalId === ctx.principalId
        );
      });
    this.targetStateReader = options.targetStateReader ?? null;
    this.restrictCapabilities = options.restrictCapabilities;
    this.executor = options.executor ?? null;
    this.onProject = options.onProject ?? null;
    this.getRevisionFn = options.getRevision ?? (() => this.localRevision);
    this.nowFn = options.now ?? (() => new Date());
    this.dedupWindowMs = options.dedupWindowMs ?? 24 * 60 * 60 * 1000;
    this.load();
  }

  /** 启动恢复：任何上次崩溃遗留在 `dispatched + pending` 的在途写回立即落盘收敛为 `unknown` + 同目标写屏障。 */
  load(): void {
    if (!existsSync(this.file)) {
      mkdirSync(dirname(this.file), { recursive: true });
      this.entries = [];
      return;
    }
    const rawText = readFileSync(this.file, "utf8");
    const parsed = JSON.parse(rawText) as Partial<OperationsDiskSchema>;
    const loaded = Array.isArray(parsed.entries) ? parsed.entries : [];
    let mutatedOnRecovery = false;
    const recoveredAt = this.nowFn().toISOString();

    for (const entry of loaded) {
      const rec = entry.record;
      if (rec.dispatchState === "dispatched" && rec.remoteOutcome === "pending") {
        rec.remoteOutcome = "unknown";
        rec.verificationState = "verifying";
        rec.blocksTargetWrites = true;
        rec.updatedAt = recoveredAt;
        rec.error = {
          code: "CRASH_RECOVERY_OUTCOME_UNKNOWN",
          message: "进程在远端写回途中中断，操作结果未知，需先核验远端真实状态",
          retryable: false,
          action: null,
        };
        mutatedOnRecovery = true;
      }
    }

    this.entries = loaded;
    if (mutatedOnRecovery) {
      this.persist();
    }
  }

  persist(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const schema: OperationsDiskSchema = {
      schemaVersion: 1,
      entries: this.entries,
    };
    writeFileSync(tmp, JSON.stringify(schema, null, 2), "utf8");
    renameSync(tmp, this.file);
  }

  private writeRefusals(ctx: AccessContextRef) {
    return this.entries.filter(({ record }) => record.error?.code === "WRITE_FORBIDDEN" &&
      (record.action === "create-issue" || record.action === "create-comment") &&
      isDeepStrictEqual(record.accessContext, ctx));
  }

  async recheckWriteRefusals(checkRole: (ctx: AccessContextRef) => Promise<boolean>): Promise<void> {
    const ctx = this.getAccessContext();
    const denied = this.writeRefusals(ctx).map(entry => ({ entry, error: entry.record.error }));
    if (!denied.length || !this.isAuthAvailableFn(ctx)) return;
    const sequence = ++this.roleCheckSequence;
    const eligible = await checkRole(ctx).catch(() => false);
    if (sequence !== this.roleCheckSequence || !this.isAuthAvailableFn(ctx) ||
        !isDeepStrictEqual(this.getAccessContext(), ctx)) return;
    let changed = false;
    for (const { entry, error } of denied) {
      // A new refusal while the GET was pending must survive this older check.
      if (entry.record.error !== error || Boolean(entry.projectRoleRechecked) === eligible) continue;
      entry.projectRoleRechecked = eligible;
      changed = true;
    }
    if (changed) this.persist();
  }

  evaluateCapabilities(draft = false): CapabilityMatrix {
    const base = this.getCapabilityContext();
    const matrix = deriveCapabilityMatrix({ ...base, writebackImplemented: Boolean(this.executor) });
    const result = this.restrictCapabilities ? this.restrictCapabilities(matrix, draft) : matrix;
    if (!draft) {
      for (const { record, projectRoleRechecked } of this.writeRefusals(this.getAccessContext())) {
        const key = record.action === "create-comment" ? "createComment" : "createIssue";
        const cap = result[key];
        if (!cap?.implemented || cap.status !== "supported") continue;
        result[key] = projectRoleRechecked
          ? { ...cap, authorized: "unknown", reason: "已核实项目角色。提交时由平台检查写入权限。" }
          : { ...cap, status: "forbidden", authorized: false,
              reason: "平台已拒绝此操作。请检查项目角色和令牌权限，再手动刷新项目。草稿不会自动提交。" };
      }
    }
    return result;
  }

  listOperations(): OperationsListResponse {
    const ctx = this.getAccessContext();
    const operations = this.entries
      .filter(
        (e) =>
          e.record.accessContext.bindingId === ctx.bindingId &&
          e.record.accessContext.authGeneration === ctx.authGeneration,
      )
      .map((e) => structuredClone(e.record));
    return {
      accessContext: structuredClone(ctx),
      operations,
      capabilities: this.evaluateCapabilities(),
      drafts: this.entries.filter(e => e.record.dispatchState === "draft" &&
        e.record.accessContext.bindingId === ctx.bindingId &&
        e.record.accessContext.principalId === ctx.principalId &&
        e.record.accessContext.authGeneration === ctx.authGeneration
      ).map(e => ({ operationId: e.record.operationId, action: e.record.action, payload: structuredClone(e.payload) })),
    };
  }

  getOperationEntry(operationId: string): PersistedOperationEntry | null {
    const found = this.entries.find((e) => e.record.operationId === operationId);
    return found ? structuredClone(found) : null;
  }

  private buildTargetRef(
    ctx: AccessContextRef,
    cmd: TypedCommandVariant,
  ): OperationRecord["target"] {
    switch (cmd.action) {
      case "create-issue":
        return { projectKey: this.projectKey, kind: "new-issue" };
      case "edit-comment":
      case "delete-comment":
        return {
          platform: ctx.platform,
          host: ctx.host,
          projectKey: this.projectKey,
          kind: "comment",
          stableId: `${cmd.payload.iid}:${cmd.payload.commentId}`,
          displayNumber: cmd.payload.iid,
        };
      case "edit-issue":
      case "close-issue":
      case "reopen-issue":
      case "delete-issue":
      case "create-comment":
      case "update-relations":
        return {
          platform: ctx.platform,
          host: ctx.host,
          projectKey: this.projectKey,
          kind: "issue",
          stableId: String(cmd.payload.iid),
          displayNumber: cmd.payload.iid,
        };
      default: {
        const _exhaustive: never = cmd;
        return _exhaustive;
      }
    }
  }

  private assertNoTargetWriteBarrier(target: OperationRecord["target"], excludeOperationId?: string): void {
    if (target.kind === "new-issue") return;

    for (const { record } of this.entries) {
      if (record.operationId === excludeOperationId || !record.blocksTargetWrites) continue;
      const other = record.target;
      if (other.kind === "new-issue" || other.platform !== target.platform || other.host !== target.host ||
          other.projectKey !== target.projectKey) continue;
      // Stable IDs and project-local issue numbers belong to different namespaces.
      const sameIssue = target.displayNumber !== undefined && target.displayNumber === other.displayNumber;
      const sameResource = other.kind === target.kind && other.stableId === target.stableId &&
        (other.displayNumber === undefined || target.displayNumber === undefined);
      if (sameResource || (sameIssue && (other.kind === "issue" || target.kind === "issue" || other.stableId === target.stableId))) {
        throw new ApiError(409, "TARGET_WRITE_BARRIER_UNKNOWN",
          "该目标存在结果未知的前置写入，核验完成前暂停同目标修改", null, false);
      }
    }
  }

  private validatePayloadAndCapabilities(
    cmd: TypedCommandVariant,
    capabilities: CapabilityMatrix,
    extra?: SubmitCommandExtraOptions,
  ): void {
    if (extra?.workflowStatus !== undefined && extra.workflowStatus !== null) {
      if (capabilities.nativeWorkflow.status !== "supported") {
        throw new ApiError(
          TIER_HTTP_STATUS[capabilities.nativeWorkflow.status] ?? 422,
          "CAPABILITY_UNSUPPORTED",
          `[${capabilities.nativeWorkflow.status}] ${capabilities.nativeWorkflow.reason ?? "当前平台或套餐不支持原生工作流状态写回"}`,
          null,
          false,
        );
      }
    }

    if (!isPlainObject(cmd.payload)) {
      throw new ApiError(400, "BAD_REQUEST", "Command payload 必须为对象", null, false);
    }
    if ("workflowStatus" in cmd.payload && cmd.payload.workflowStatus !== undefined && cmd.payload.workflowStatus !== null) {
      if (capabilities.nativeWorkflow.status !== "supported") {
        throw new ApiError(
          TIER_HTTP_STATUS[capabilities.nativeWorkflow.status] ?? 422,
          "CAPABILITY_UNSUPPORTED",
          `[${capabilities.nativeWorkflow.status}] ${capabilities.nativeWorkflow.reason ?? "当前平台或套餐不支持原生工作流状态写回"}`,
          null,
          false,
        );
      }
    }

    switch (cmd.action) {
      case "create-issue": {
        const p = cmd.payload;
        if (typeof p.title !== "string" || p.title.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "创建 Issue 标题不能为空", null, false);
        }
        if (typeof p.body !== "string") {
          throw new ApiError(400, "BAD_REQUEST", "创建 Issue 正文必须为字符串", null, false);
        }
        if (capabilities.createIssue.status !== "supported") {
          throwCapabilityRejected(capabilities.createIssue, "创建 Issue");
        }
        if ((p.labels && p.labels.length > 0) || (p.assignees && p.assignees.length > 0)) {
          if (capabilities.labelsAssignees.status !== "supported") {
            throwCapabilityRejected(capabilities.labelsAssignees, "设置标签或负责人");
          }
        }
        if (this.restrictCapabilities && (p.parentIid != null || p.blockedByIids?.length))
          throw new ApiError(422, "CAPABILITY_UNIMPLEMENTED", "当前不支持在创建时写入关系");
        if (p.parentIid !== undefined && p.parentIid !== null) {
          if (!Number.isSafeInteger(p.parentIid) || p.parentIid <= 0) {
            throw new ApiError(400, "BAD_REQUEST", "parentIid 必须为正整数", null, false);
          }
        }
        normalizePositiveIids(p.blockedByIids, "blockedByIids");
        break;
      }
      case "edit-issue": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (p.title === undefined && p.body === undefined) {
          throw new ApiError(400, "BAD_REQUEST", "edit-issue 至少需提供 title 或 body", null, false);
        }
        if (p.title !== undefined && p.title.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "Issue 标题不能为空", null, false);
        }
        if (capabilities.editIssue.status !== "supported") {
          throwCapabilityRejected(capabilities.editIssue, "编辑 Issue");
        }
        break;
      }
      case "close-issue":
      case "reopen-issue": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (capabilities.closeReopenIssue.status !== "supported") {
          throwCapabilityRejected(capabilities.closeReopenIssue, "关闭/重开 Issue");
        }
        break;
      }
      case "delete-issue": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if ((p.confirmPermanentDelete as unknown) !== true) {
          throw new ApiError(
            422,
            "DELETE_CONFIRMATION_REQUIRED",
            "真实永久删除 Issue 必须显式传入 confirmPermanentDelete: true，严禁降级为关闭 Issue",
            null,
            false,
          );
        }
        if (capabilities.deleteIssue.status !== "supported") {
          throwCapabilityRejected(capabilities.deleteIssue, "永久删除 Issue");
        }
        break;
      }
      case "create-comment": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (typeof p.body !== "string" || p.body.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "评论正文不能为空", null, false);
        }
        const cap = capabilities.createComment ?? capabilities.commentCrud;
        if (cap.status !== "supported") throwCapabilityRejected(cap, "新增评论");
        break;
      }
      case "edit-comment": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (typeof p.commentId !== "string" || p.commentId.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "commentId 不能为空", null, false);
        }
        if (p.commentId.startsWith("legacy:")) {
          throw new ApiError(
            409,
            "LEGACY_UNMAPPED_COMMENT",
            "历史缓存评论缺少远端稳定 ID，需先刷新获取真实评论 ID 后才能编辑或删除",
            null,
            false,
          );
        }
        if (typeof p.body !== "string" || p.body.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "评论正文不能为空", null, false);
        }
        if (capabilities.commentCrud.status !== "supported") {
          throwCapabilityRejected(capabilities.commentCrud, "编辑评论");
        }
        break;
      }
      case "delete-comment": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (typeof p.commentId !== "string" || p.commentId.trim().length === 0) {
          throw new ApiError(400, "BAD_REQUEST", "commentId 不能为空", null, false);
        }
        if (p.commentId.startsWith("legacy:")) {
          throw new ApiError(
            409,
            "LEGACY_UNMAPPED_COMMENT",
            "历史缓存评论缺少远端稳定 ID，需先刷新获取真实评论 ID 后才能编辑或删除",
            null,
            false,
          );
        }
        if (capabilities.commentCrud.status !== "supported") {
          throwCapabilityRejected(capabilities.commentCrud, "删除评论");
        }
        break;
      }
      case "update-relations": {
        const p = cmd.payload;
        if (!Number.isSafeInteger(p.iid) || p.iid <= 0) {
          throw new ApiError(400, "BAD_REQUEST", "iid 必须为正整数", null, false);
        }
        if (p.parentIid !== undefined && p.parentIid !== null) {
          if (!Number.isSafeInteger(p.parentIid) || p.parentIid <= 0 || p.parentIid === p.iid) {
            throw new ApiError(400, "BAD_REQUEST", "parentIid 必须为不等于自身的正整数", null, false);
          }
        }
        const blocked = normalizePositiveIids(p.blockedByIids, "blockedByIids");
        const relates = normalizePositiveIids(p.relatesToIids, "relatesToIids");
        if (blocked.includes(p.iid) || relates.includes(p.iid)) {
          throw new ApiError(400, "BAD_REQUEST", "关系目标不得指向当前 Issue 自身", null, false);
        }

        const capCtx = this.getCapabilityContext();
        if (capCtx.platform === "github") {
          if (p.parentIid !== undefined && capabilities.nativeHierarchy.status !== "supported") {
            throwCapabilityRejected(capabilities.nativeHierarchy, "更新原生父子层级");
          }
          if (p.blockedByIids !== undefined && capabilities.nativeBlocking.status !== "supported") {
            throwCapabilityRejected(capabilities.nativeBlocking, "更新原生阻塞依赖");
          }
          if (p.relatesToIids !== undefined && capabilities.nativeRelates.status !== "supported") {
            throwCapabilityRejected(capabilities.nativeRelates, "更新关联关系");
          }
        } else {
          const freeTier = capCtx.gitlabFreeTier !== false;
          if (p.parentIid !== undefined || (freeTier && p.blockedByIids !== undefined)) {
            if (capabilities.bodyConventionWriteback.status !== "supported") {
              throwCapabilityRejected(capabilities.bodyConventionWriteback, "正文规范关系行写回");
            }
          }
          if (!freeTier && p.blockedByIids !== undefined && capabilities.nativeBlocking.status !== "supported") {
            throwCapabilityRejected(capabilities.nativeBlocking, "GitLab 原生阻塞关系");
          }
          const needsRelatesLinks =
            (p.relatesToIids && p.relatesToIids.length > 0) ||
            (freeTier && p.blockedByIids && p.blockedByIids.length > 0) ||
            (p.parentIid !== undefined && p.parentIid !== null);
          if (needsRelatesLinks) {
            if (capabilities.nativeRelates.status !== "supported") {
              throwCapabilityRejected(capabilities.nativeRelates, "GitLab relates_to 链接写回");
            }
            const resolvedProjectId = this.targetProjectId ?? this.projectKey;
            if (
              resolvedProjectId === null ||
              resolvedProjectId === undefined ||
              String(resolvedProjectId).trim().length === 0
            ) {
              throw new ApiError(
                422,
                "MISSING_TARGET_PROJECT_ID",
                "GitLab 19.x /issues/:iid/links 写回必须提供 targetProjectId",
                null,
                false,
              );
            }
          }
        }
        break;
      }
      default: {
        const _exhaustive: never = cmd;
        void _exhaustive;
      }
    }
  }

  private async detectConcurrentConflicts(
    cmd: TypedCommandVariant,
    baseVersion: string | null,
  ): Promise<{ diffs: CommandConflictDiff[]; currentIssue: TargetIssueSnapshot | null }> {
    if (!this.targetStateReader) {
      return { diffs: [], currentIssue: null };
    }

    switch (cmd.action) {
      case "edit-issue": {
        const p = cmd.payload;
        const current = await this.targetStateReader.getIssue(this.projectKey, p.iid);
        if (!current) return { diffs: [], currentIssue: null };
        const diffs: CommandConflictDiff[] = [];

        if (p.title !== undefined && p.expectedTitle !== undefined) {
          if (current.title !== p.expectedTitle && current.title !== p.title) {
            diffs.push({
              field: "title",
              baseValue: p.expectedTitle,
              draftValue: p.title,
              remoteValue: current.title,
            });
          }
        }
        if (p.body !== undefined && p.expectedBody !== undefined) {
          if (current.body !== p.expectedBody && current.body !== p.body) {
            diffs.push({
              field: "body",
              baseValue: p.expectedBody,
              draftValue: p.body,
              remoteValue: current.body,
            });
          }
        }
        if (
          diffs.length === 0 &&
          baseVersion !== null &&
          current.version !== undefined &&
          current.version !== null &&
          current.version !== baseVersion
        ) {
          if (p.title !== undefined && p.expectedTitle === undefined && current.title !== p.title) {
            diffs.push({
              field: "title",
              baseValue: baseVersion,
              draftValue: p.title,
              remoteValue: current.title,
            });
          }
          if (p.body !== undefined && p.expectedBody === undefined && current.body !== p.body) {
            diffs.push({
              field: "body",
              baseValue: baseVersion,
              draftValue: p.body,
              remoteValue: current.body,
            });
          }
        }
        return { diffs, currentIssue: current };
      }
      case "edit-comment":
      case "delete-comment": {
        const p = cmd.payload;
        const currentComment = await this.targetStateReader.getComment(this.projectKey, p.iid, p.commentId);
        if (currentComment?.legacyUnmapped) {
          throw new ApiError(
            409,
            "LEGACY_UNMAPPED_COMMENT",
            "历史缓存评论缺少远端稳定 ID，需先刷新获取真实评论 ID 后才能编辑或删除",
            null,
            false,
          );
        }
        if (cmd.action === "edit-comment" && currentComment) {
          const ep = cmd.payload;
          const diffs: CommandConflictDiff[] = [];
          if (ep.expectedBody !== undefined) {
            if (currentComment.body !== ep.expectedBody && currentComment.body !== ep.body) {
              diffs.push({
                field: "body",
                baseValue: ep.expectedBody,
                draftValue: ep.body,
                remoteValue: currentComment.body,
              });
            }
          } else if (
            baseVersion !== null &&
            currentComment.version !== undefined &&
            currentComment.version !== null &&
            currentComment.version !== baseVersion &&
            currentComment.body !== ep.body
          ) {
            diffs.push({
              field: "body",
              baseValue: baseVersion,
              draftValue: ep.body,
              remoteValue: currentComment.body,
            });
          }
          return { diffs, currentIssue: null };
        }
        return { diffs: [], currentIssue: null };
      }
      case "update-relations": {
        const p = cmd.payload;
        const current = await this.targetStateReader.getIssue(this.projectKey, p.iid);
        if (!current) return { diffs: [], currentIssue: null };
        const diffs: CommandConflictDiff[] = [];

        const capCtx = this.getCapabilityContext();
        const touchesBody =
          capCtx.platform === "gitlab" &&
          (p.parentIid !== undefined || (capCtx.gitlabFreeTier !== false && p.blockedByIids !== undefined));

        if (p.expectedBody !== undefined && (touchesBody || p.expectedBody !== current.body)) {
          const draftBody = formatCanonicalRelationBody(p.expectedBody, {
            parentIid: p.parentIid,
            blockedByIids: p.blockedByIids,
          });
          if (current.body !== p.expectedBody && current.body !== draftBody) {
            diffs.push({
              field: "body",
              baseValue: p.expectedBody,
              draftValue: draftBody,
              remoteValue: current.body,
            });
          }
        }
        return { diffs, currentIssue: current };
      }
      case "create-issue":
      case "close-issue":
      case "reopen-issue":
      case "delete-issue":
      case "create-comment":
        return { diffs: [], currentIssue: null };
      default: {
        const _exhaustive: never = cmd;
        return _exhaustive;
      }
    }
  }

  private buildResolvedRemoteCommand(
    cmd: TypedCommandVariant,
    currentIssue: TargetIssueSnapshot | null,
  ): ResolvedRemoteCommand {
    const capCtx = this.getCapabilityContext();
    const platform = capCtx.platform;
    const freeTier = platform === "gitlab" && capCtx.gitlabFreeTier !== false;
    const resolvedTargetProjectId = this.targetProjectId ?? this.projectKey;

    switch (cmd.action) {
      case "create-issue": {
        const p = cmd.payload;
        const blocked = normalizePositiveIids(p.blockedByIids, "blockedByIids");
        if (platform === "gitlab") {
          const bodyWithConventions = p.parentIid == null && !blocked.length ? p.body : formatCanonicalRelationBody(p.body, {
            parentIid: p.parentIid,
            blockedByIids: freeTier && p.blockedByIids !== undefined ? blocked : undefined,
          });
          const linkTargets: number[] = [];
          const seen: Record<string, true> = {};
          if (p.parentIid !== undefined && p.parentIid !== null) {
            seen[String(p.parentIid)] = true;
            linkTargets.push(p.parentIid);
          }
          if (freeTier) {
            for (const b of blocked) {
              const k = String(b);
              if (!seen[k]) {
                seen[k] = true;
                linkTargets.push(b);
              }
            }
          }
          return {
            kind: "create-issue",
            platform,
            projectKey: this.projectKey,
            title: p.title,
            body: bodyWithConventions,
            labels: p.labels ? [...p.labels] : [],
            assignees: p.assignees ? [...p.assignees] : [],
            nativeParentIid: null,
            nativeBlockedByIids: freeTier ? [] : blocked,
            gitlabRelatesToLinks: linkTargets.map((targetIssueIid) => ({
              targetProjectId: resolvedTargetProjectId,
              targetIssueIid,
              linkType: "relates_to",
            })),
          };
        }
        return {
          kind: "create-issue",
          platform,
          projectKey: this.projectKey,
          title: p.title,
          body: p.body,
          labels: p.labels ? [...p.labels] : [],
          assignees: p.assignees ? [...p.assignees] : [],
          nativeParentIid: p.parentIid ?? null,
          nativeBlockedByIids: blocked,
          gitlabRelatesToLinks: [],
        };
      }
      case "edit-issue": {
        const p = cmd.payload;
        return {
          kind: "edit-issue",
          platform,
          projectKey: this.projectKey,
          iid: p.iid,
          title: p.title,
          body: p.body,
        };
      }
      case "close-issue":
        return { kind: "close-issue", platform, projectKey: this.projectKey, iid: cmd.payload.iid };
      case "reopen-issue":
        return { kind: "reopen-issue", platform, projectKey: this.projectKey, iid: cmd.payload.iid };
      case "delete-issue":
        return {
          kind: "delete-issue",
          platform,
          projectKey: this.projectKey,
          iid: cmd.payload.iid,
          confirmPermanentDelete: true,
        };
      case "create-comment":
        return {
          kind: "create-comment",
          platform,
          projectKey: this.projectKey,
          iid: cmd.payload.iid,
          body: cmd.payload.body,
        };
      case "edit-comment":
        return {
          kind: "edit-comment",
          platform,
          projectKey: this.projectKey,
          iid: cmd.payload.iid,
          commentId: cmd.payload.commentId,
          body: cmd.payload.body,
        };
      case "delete-comment":
        return {
          kind: "delete-comment",
          platform,
          projectKey: this.projectKey,
          iid: cmd.payload.iid,
          commentId: cmd.payload.commentId,
        };
      case "update-relations": {
        const p = cmd.payload;
        const blocked = p.blockedByIids !== undefined ? normalizePositiveIids(p.blockedByIids, "blockedByIids") : undefined;
        const relates = p.relatesToIids !== undefined ? normalizePositiveIids(p.relatesToIids, "relatesToIids") : undefined;

        if (platform === "github") {
          return {
            kind: "update-relations",
            platform,
            projectKey: this.projectKey,
            iid: p.iid,
            routingMode: "native",
            nativeParentIid: p.parentIid,
            nativeBlockedByIids: blocked,
            nativeRelatesToIids: relates,
          };
        }

        // GitLab（特别是 19.4.1-ee 免费档）：Issue 父子与免费档阻塞统一写回正文规范行 + relates_to（必带 targetProjectId）
        const baseBody = currentIssue?.body ?? p.expectedBody ?? "";
        const touchesBody = p.parentIid !== undefined || (freeTier && blocked !== undefined);
        const updatedBody = touchesBody
          ? formatCanonicalRelationBody(baseBody, {
              parentIid: p.parentIid,
              blockedByIids: freeTier ? blocked : undefined,
            })
          : undefined;

        const linkTargetIds: number[] = [];
        const seen: Record<string, true> = {};
        const addLinkTarget = (iid: number) => {
          const k = String(iid);
          if (!seen[k] && iid !== p.iid) {
            seen[k] = true;
            linkTargetIds.push(iid);
          }
        };

        if (p.parentIid !== undefined && p.parentIid !== null) {
          addLinkTarget(p.parentIid);
        }
        if (freeTier && blocked) {
          for (const b of blocked) addLinkTarget(b);
        }
        if (relates) {
          for (const r of relates) addLinkTarget(r);
        }

        const gitlabRelatesToLinks: GitLabRelatesToLinkSpec[] = linkTargetIds.map((targetIssueIid) => ({
          targetProjectId: resolvedTargetProjectId,
          targetIssueIid,
          linkType: "relates_to",
        }));

        return {
          kind: "update-relations",
          platform,
          projectKey: this.projectKey,
          iid: p.iid,
          routingMode: "body-convention-and-relates",
          updatedBody,
          nativeBlockedByIids: freeTier ? undefined : blocked,
          gitlabRelatesToLinks,
        };
      }
      default: {
        const _exhaustive: never = cmd;
        return _exhaustive;
      }
    }
  }

  async submitCommand<K extends OperationActionKind>(
    input: CommandSubmissionInput<K>,
    extra?: SubmitCommandExtraOptions,
  ): Promise<CommandExecutionResponse> {
    if (typeof input.clientRequestId !== "string" || input.clientRequestId.trim().length === 0) {
      throw new ApiError(400, "BAD_REQUEST", "clientRequestId 不能为空", null, false);
    }

    const ctx = this.getAccessContext();
    const payloadHash = computeCommandPayloadHash(input.action, input.payload);
    const nowMs = this.nowFn().getTime();

    const matchesRequest = (e: PersistedOperationEntry) =>
      e.record.clientRequestId === input.clientRequestId && isDeepStrictEqual(e.record.accessContext, ctx);
    const existing = this.entries.find(matchesRequest);

    if (existing) {
      const createdMs = Date.parse(existing.record.createdAt);
      if (Number.isFinite(createdMs) && nowMs - createdMs > this.dedupWindowMs) {
        throw new ApiError(
          409,
          "REQUEST_ID_EXPIRED",
          "过期的 clientRequestId 重交已拒绝，请生成新请求键",
          null,
          false,
        );
      }
      if (existing.payloadHash !== payloadHash &&
          (!(input.action === "create-issue" || input.action === "create-comment") ||
           !this.sameCreation(existing, this.buildResolvedRemoteCommand(toTypedCommandVariant(input.action, input.payload), null)))) {
        throw new ApiError(
          409,
          "REQUEST_ID_PAYLOAD_MISMATCH",
          "clientRequestId 已绑定不同操作载荷",
          null,
          false,
        );
      }
      return {
        operation: structuredClone(existing.record),
        deduplicated: true,
        ...(existing.conflictDiffs && existing.conflictDiffs.length > 0
          ? { conflictDiffs: structuredClone(existing.conflictDiffs) }
          : {}),
        revision: this.getRevisionFn(),
      };
    }

    const typedCmd = toTypedCommandVariant(input.action, input.payload);
    const saveAsDraft = input.saveAsDraftOnly === true || this.isOfflineFn();
    const capabilities = this.evaluateCapabilities(saveAsDraft);
    this.validatePayloadAndCapabilities(typedCmd, capabilities, extra);

    const target = this.buildTargetRef(ctx, typedCmd);
    this.assertNoTargetWriteBarrier(target);

    const createdAt = this.nowFn().toISOString();

    if (saveAsDraft) {
      const record = createOperationRecord(
        {
          clientRequestId: input.clientRequestId,
          operationId: `op_${randomUUID()}`,
          accessContext: structuredClone(ctx),
          target,
          action: input.action,
          baseVersion: input.baseVersion ?? null,
          createdAt,
        },
        {
          kind: "draft",
          dispatchState: "draft",
          remoteOutcome: "pending",
          projectionState: "pending",
          verificationState: "not-needed",
          blocksTargetWrites: false,
          error: null,
        },
      );
      const entry: PersistedOperationEntry = {
        record,
        payloadHash,
        payload: structuredClone(input.payload),
        resolvedCommand: null,
      };
      this.entries.push(entry);
      this.persist();
      return {
        operation: structuredClone(record),
        deduplicated: false,
        revision: this.getRevisionFn(),
      };
    }

    const { diffs, currentIssue } = await this.detectConcurrentConflicts(
      typedCmd,
      input.baseVersion ?? null,
    );
    if (diffs.length > 0) {
      const record = createOperationRecord(
        {
          clientRequestId: input.clientRequestId,
          operationId: `op_${randomUUID()}`,
          accessContext: structuredClone(ctx),
          target,
          action: input.action,
          baseVersion: input.baseVersion ?? null,
          createdAt,
        },
        {
          kind: "draft",
          dispatchState: "draft",
          remoteOutcome: "pending",
          projectionState: "pending",
          verificationState: "not-needed",
          blocksTargetWrites: false,
          error: {
            code: "CONCURRENT_EDIT_CONFLICT",
            message: "检测到远端同字段并发变更，已保留本地草稿供差异对比裁决",
            retryable: false,
            action: null,
          },
        },
      );
      const entry: PersistedOperationEntry = {
        record,
        payloadHash,
        payload: structuredClone(input.payload),
        resolvedCommand: null,
        conflictDiffs: diffs,
      };
      this.entries.push(entry);
      this.persist();
      return {
        operation: structuredClone(record),
        deduplicated: false,
        conflictDiffs: structuredClone(diffs),
        revision: this.getRevisionFn(),
      };
    }

    // Recheck after the asynchronous conflict probe, before inserting the dispatch record.
    if (this.entries.some(matchesRequest)) return this.submitCommand(input, extra);
    this.assertNoTargetWriteBarrier(target);
    const resolvedCommand = this.buildResolvedRemoteCommand(typedCmd, currentIssue);
    this.guardDuplicateCreation(resolvedCommand, ctx);
    const record = createOperationRecord(
      {
        clientRequestId: input.clientRequestId,
        operationId: `op_${randomUUID()}`,
        accessContext: structuredClone(ctx),
        target,
        action: input.action,
        baseVersion: input.baseVersion ?? null,
        createdAt,
      },
      {
        kind: "dispatched-pending",
        dispatchState: "dispatched",
        remoteOutcome: "pending",
        projectionState: "pending",
        verificationState: "not-needed",
        blocksTargetWrites: true,
        error: null,
      },
    );
    const entry: PersistedOperationEntry = {
      record,
      payloadHash,
      payload: structuredClone(input.payload),
      resolvedCommand,
    };
    this.entries.push(entry);
    this.persist();

    return await this.dispatchPersistedEntry(entry);
  }

  /**
   * 人工显式提交离线草稿：恢复在线绝不自动提交任何草稿，只有显式调用 `submitDraft(operationId)`
   * 且当前 `AccessContext (bindingId + principalId + authGeneration)` 未发生代次变化时才放行发送。
   */
  async submitDraft(
    operationId: string,
    overrides?: {
      payload?: CommandPayloadMap[OperationActionKind];
      baseVersion?: string | null;
    },
  ): Promise<CommandExecutionResponse> {
    const entry = this.entries.find((e) => e.record.operationId === operationId);
    if (!entry) {
      throw new ApiError(404, "NOT_FOUND", `未找到草稿操作 ${operationId}`, null, false);
    }
    if (entry.record.dispatchState !== "draft") {
      throw new ApiError(
        409,
        "OPERATION_NOT_DRAFT",
        `操作 ${operationId} 当前状态为 ${entry.record.dispatchState}，仅 draft 状态允许人工提交`,
        null,
        false,
      );
    }

    const currentCtx = this.getAccessContext();
    const draftCtx = entry.record.accessContext;
    if (
      currentCtx.bindingId !== draftCtx.bindingId ||
      currentCtx.authGeneration !== draftCtx.authGeneration ||
      currentCtx.principalId !== draftCtx.principalId ||
      !this.isAuthAvailableFn(draftCtx)
    ) {
      throw new ApiError(
        409,
        "AUTH_GENERATION_CHANGED",
        "当前授权上下文或 authGeneration 已变更，原账号离线草稿禁止跨身份代次直接提交",
        null,
        false,
      );
    }

    if (this.isOfflineFn()) {
      throw new ApiError(
        503,
        "OFFLINE_CANNOT_SUBMIT_DRAFT",
        "当前仍处于离线状态，草稿继续保留在本地，请待网络恢复后人工提交",
        null,
        true,
      );
    }

    if (overrides?.payload !== undefined) {
      entry.payload = structuredClone(overrides.payload);
      entry.payloadHash = computeCommandPayloadHash(entry.record.action, entry.payload);
    }
    if (overrides?.baseVersion !== undefined) {
      entry.record.baseVersion = overrides.baseVersion;
    }

    const draftCmd = toTypedCommandVariant(entry.record.action, entry.payload);
    const capabilities = this.evaluateCapabilities();
    this.validatePayloadAndCapabilities(draftCmd, capabilities);

    entry.record.target = this.buildTargetRef(currentCtx, draftCmd);
    this.assertNoTargetWriteBarrier(entry.record.target, entry.record.operationId);

    const { diffs, currentIssue } = await this.detectConcurrentConflicts(
      draftCmd,
      entry.record.baseVersion,
    );
    if (diffs.length > 0) {
      entry.conflictDiffs = diffs;
      entry.record.updatedAt = this.nowFn().toISOString();
      entry.record.error = {
        code: "CONCURRENT_EDIT_CONFLICT",
        message: "检测到远端同字段并发变更，已保留本地草稿供差异对比裁决",
        retryable: false,
        action: null,
      };
      this.persist();
      return {
        operation: structuredClone(entry.record),
        deduplicated: false,
        conflictDiffs: structuredClone(diffs),
        revision: this.getRevisionFn(),
      };
    }

    if (entry.record.dispatchState !== "draft")
      throw new ApiError(409, "OPERATION_NOT_DRAFT", "该草稿已提交");
    this.assertNoTargetWriteBarrier(entry.record.target, entry.record.operationId);
    const resolvedCommand = this.buildResolvedRemoteCommand(draftCmd, currentIssue);
    this.guardDuplicateCreation(resolvedCommand, currentCtx);
    entry.conflictDiffs = undefined;
    entry.resolvedCommand = resolvedCommand;
    entry.record.dispatchState = "dispatched";
    entry.record.remoteOutcome = "pending";
    entry.record.projectionState = "pending";
    entry.record.verificationState = "not-needed";
    entry.record.blocksTargetWrites = true;
    entry.record.error = null;
    delete entry.projectRoleRechecked;
    entry.record.updatedAt = this.nowFn().toISOString();
    // 远端发送前必须先原子落盘 dispatched 状态
    this.persist();

    return await this.dispatchPersistedEntry(entry);
  }

  private sameCreation(entry: PersistedOperationEntry, cmd: ResolvedRemoteCommand): boolean {
    if (entry.record.action !== cmd.kind) return false;
    // Compare both what was sent and the saved input under today's defaults (older GitLab journals
    // may have rewritten relation lines). Readback treats CRLF and LF as the same body.
    const intent = (value: ResolvedRemoteCommand) =>
      (value.kind === "create-issue" || value.kind === "create-comment") && typeof value.body === "string"
        ? { ...value, body: value.body.replace(/\r\n/g, "\n") } : value;
    const candidate = intent(cmd);
    return (entry.resolvedCommand !== null && isDeepStrictEqual(intent(entry.resolvedCommand), candidate)) ||
      isDeepStrictEqual(intent(this.buildResolvedRemoteCommand(toTypedCommandVariant(cmd.kind, entry.payload), null)), candidate);
  }

  private guardDuplicateCreation(cmd: ResolvedRemoteCommand, ctx: AccessContextRef): void {
    if (cmd.kind !== "create-issue" && cmd.kind !== "create-comment") return;
    if (this.entries.some(e => e.record.dispatchState === "dispatched" &&
      (e.record.remoteOutcome === "unknown" || e.record.remoteOutcome === "pending") &&
      isDeepStrictEqual(e.record.accessContext, ctx) && this.sameCreation(e, cmd))) {
      throw new ApiError(409, "TARGET_WRITE_BARRIER_UNKNOWN", "相同内容已经发送，请先核验原操作，避免重复创建");
    }
  }

  private async dispatchPersistedEntry(entry: PersistedOperationEntry): Promise<CommandExecutionResponse> {
    if (!this.executor) {
      throw new ApiError(500, "EXECUTOR_NOT_CONFIGURED", "未配置远端 Command 执行器", null, false);
    }
    const resolvedCommand = entry.resolvedCommand!;

    try {
      const result = await this.executor(resolvedCommand, structuredClone(entry.record));
      if (result?.target) {
        entry.record.target = structuredClone(result.target);
      }
      entry.record.remoteOutcome = "succeeded";
      entry.record.verificationState = result?.verified ? "verified" : "not-needed";
      entry.record.blocksTargetWrites = false;
      entry.record.error = null;

      if (this.onProject) {
        const rev = await this.onProject(structuredClone(entry.record), resolvedCommand, result);
        if (typeof rev === "number") {
          this.localRevision = rev;
        } else {
          this.localRevision += 1;
        }
        entry.record.projectionState = "applied";
      } else {
        this.localRevision += 1;
        entry.record.projectionState = "applied";
      }

      entry.record.updatedAt = this.nowFn().toISOString();
      this.persist();

      return {
        operation: structuredClone(entry.record),
        deduplicated: false,
        revision: this.getRevisionFn(),
      };
    } catch (err) {
      if (isUncertainError(err) || entry.record.remoteOutcome === "succeeded") {
        if (err instanceof UncertainDeliveryError && err.receipt) entry.record.target = err.receipt;
        applyOperationLifecycle(
          entry.record,
          {
            kind: "dispatched-unknown",
            dispatchState: "dispatched",
            remoteOutcome: "unknown",
            projectionState: "pending",
            verificationState: "verifying",
            blocksTargetWrites: true,
            error: {
              code: "OUTCOME_UNKNOWN",
              message:
                err instanceof Error
                  ? err.message
                  : "远端写回超时或连接中断，结果未知，同目标写入已锁定等待核验",
              retryable: false,
              action: null,
            },
          },
          this.nowFn().toISOString(),
        );
        this.persist();
        return {
          operation: structuredClone(entry.record),
          deduplicated: false,
          revision: this.getRevisionFn(),
        };
      }

      applyOperationLifecycle(
        entry.record,
        {
          kind: "dispatched-failed",
          dispatchState: this.restrictCapabilities ? "draft" : "dispatched",
          remoteOutcome: "failed",
          projectionState: "skipped",
          verificationState: "not-needed",
          blocksTargetWrites: false,
          error: toErrorPayload(err),
        },
        this.nowFn().toISOString(),
      );
      this.persist();

      if (err instanceof ApiError) {
        throw err;
      }
      return {
        operation: structuredClone(entry.record),
        deduplicated: false,
        revision: this.getRevisionFn(),
      };
    }
  }

  /**
   * 核验 `remoteOutcome === "unknown"` 的未决操作：
   * - 原 `AccessContext` 失权或移除 -> `verification-blocked`（严禁借其他账号跨代次核验！）
   * - 权威确认已生效 -> `succeeded` + `verified` + 解除 `blocksTargetWrites` + 应用本地投影
   * - 权威确认未发生 -> `failed` + `verified` + 解除 `blocksTargetWrites`（保留原始载荷供用户显式决策）
   * - 仍无法判定 -> 维持 `unknown` + `blocksTargetWrites: true`（严禁盲目重发非幂等写回！）
   */
  async verifyUnknownOperation(
    operationId: string,
    verifier: UnknownOperationVerifier,
  ): Promise<CommandExecutionResponse> {
    const entry = this.entries.find((e) => e.record.operationId === operationId);
    if (!entry) {
      throw new ApiError(404, "NOT_FOUND", `未找到待核验操作 ${operationId}`, null, false);
    }
    if (entry.record.remoteOutcome !== "unknown") {
      return {
        operation: structuredClone(entry.record),
        deduplicated: false,
        revision: this.getRevisionFn(),
      };
    }

    const opCtx = entry.record.accessContext;
    if (!this.isAuthAvailableFn(opCtx)) {
      entry.record.verificationState = "verification-blocked";
      entry.record.blocksTargetWrites = true;
      entry.record.updatedAt = this.nowFn().toISOString();
      entry.record.error = {
        code: "VERIFICATION_AUTH_BLOCKED",
        message: "发起该写回的原授权上下文已失权或移除，禁止借其他账号核验，需恢复原授权后继续",
        retryable: false,
        action: null,
      };
      this.persist();
      return {
        operation: structuredClone(entry.record),
        deduplicated: false,
        revision: this.getRevisionFn(),
      };
    }

    const outcome = await verifier(
      structuredClone(entry.record),
      structuredClone(entry.payload),
      entry.resolvedCommand ? structuredClone(entry.resolvedCommand) : null,
    );

    if (entry.record.remoteOutcome !== "unknown")
      return { operation: structuredClone(entry.record), deduplicated: true, revision: this.getRevisionFn() };

    switch (outcome.status) {
      case "inconclusive": {
        if (outcome.authUnavailable === true) {
          entry.record.verificationState = "verification-blocked";
          entry.record.blocksTargetWrites = true;
          entry.record.updatedAt = this.nowFn().toISOString();
          entry.record.error = {
            code: "VERIFICATION_AUTH_BLOCKED",
            message:
              outcome.reason ??
              "发起该写回的原授权上下文已失权或移除，禁止借其他账号核验，需恢复原授权后继续",
            retryable: false,
            action: null,
          };
          this.persist();
          return {
            operation: structuredClone(entry.record),
            deduplicated: false,
            revision: this.getRevisionFn(),
          };
        }
        entry.record.remoteOutcome = "unknown";
        entry.record.verificationState = "verifying";
        entry.record.blocksTargetWrites = true;
        entry.record.updatedAt = this.nowFn().toISOString();
        this.persist();
        return {
          operation: structuredClone(entry.record),
          deduplicated: false,
          revision: this.getRevisionFn(),
        };
      }
      case "succeeded": {
        const confirmed = structuredClone(entry.record);
        if (outcome.resolvedTarget) confirmed.target = structuredClone(outcome.resolvedTarget);
        confirmed.remoteOutcome = "succeeded";
        confirmed.verificationState = "verified";
        confirmed.blocksTargetWrites = false;
        confirmed.error = null;
        try {
          const rev =
            this.onProject && entry.resolvedCommand
              ? await this.onProject(
                  confirmed,
                  entry.resolvedCommand,
                  outcome.resolvedTarget
                    ? { target: outcome.resolvedTarget, item: outcome.item, verified: true }
                    : undefined,
                )
              : undefined;
          this.localRevision = typeof rev === "number" ? rev : this.localRevision + 1;
          confirmed.projectionState = "applied";
          entry.record = confirmed;
        } catch {
          entry.record.error = {
            code: "PROJECTION_PENDING",
            message: "远端已回读，本地更新失败。请刷新项目后重新核验，勿重复提交。",
            action: null,
            retryable: true,
          };
        }

        entry.record.updatedAt = this.nowFn().toISOString();
        this.persist();
        return {
          operation: structuredClone(entry.record),
          deduplicated: false,
          revision: this.getRevisionFn(),
        };
      }
      case "not-applied": {
        entry.record.remoteOutcome = "failed";
        entry.record.projectionState = "skipped";
        entry.record.verificationState = "verified";
        entry.record.blocksTargetWrites = false;
        entry.record.updatedAt = this.nowFn().toISOString();
        entry.record.error = {
          code: "VERIFIED_NOT_APPLIED",
          message: outcome.reason ?? "经远端权威核验，前置未知写回未生效，已解除目标写入屏障并保留原载荷",
          retryable: true,
          action: null,
        };
        this.persist();
        return {
          operation: structuredClone(entry.record),
          deduplicated: false,
          revision: this.getRevisionFn(),
        };
      }
      default: {
        const _exhaustive: never = outcome;
        return _exhaustive;
      }
    }
  }
}
