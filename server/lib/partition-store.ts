// AccessContext 分区原子 JSON 提交、两阶段 captured/applied 恢复、评论稳定身份、
// scanId + CAS 负向校准与受保护普通缓存容量淘汰（ADR-0002 / U3）。
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { AccessContextRef, ResourceCoverage } from "../../shared/types.ts";
import type { IssueEntry, NoteEntry } from "./model.ts";
import { accessContextDirName } from "./registry.ts";

export class PartitionStoreError extends Error {
  code:
    | "STALE_AUTH_GENERATION"
    | "ACCESS_CONTEXT_MISMATCH"
    | "CAPTURE_NOT_FOUND"
    | "CAPTURE_RESOURCE_MISMATCH"
    | "SCAN_NOT_FOUND"
    | "SCAN_INVALIDATED"
    | "INVALID_RESOURCE_KEY";

  constructor(
    code:
      | "STALE_AUTH_GENERATION"
      | "ACCESS_CONTEXT_MISMATCH"
      | "CAPTURE_NOT_FOUND"
      | "CAPTURE_RESOURCE_MISMATCH"
      | "SCAN_NOT_FOUND"
      | "SCAN_INVALIDATED"
      | "INVALID_RESOURCE_KEY",
    message: string,
  ) {
    super(message);
    this.name = "PartitionStoreError";
    this.code = code;
  }
}

export interface StoredComment {
  id: string;
  author: string;
  createdAt: string;
  updatedAt: string | null;
  body: string;
  legacyUnmapped: boolean;
}

export interface PartitionEntityObservation<T = unknown> {
  id: string;
  observedRevision: number;
  noLongerObserved: boolean;
  lastSeenAt: string;
  missingSinceAt: string | null;
  value?: T;
}

export interface PartitionResourceManifestEntry {
  resourceKey: string;
  payloadBytes?: number;
  payloadFile: string;
  version: number;
  etag: string | null;
  appliedPayloadSha256: string | null;
  coverage: ResourceCoverage;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  lastTraversalCompleteAt: string | null;
  pendingCaptureId: string | null;
}

export interface PartitionScanRecord {
  scanId: string;
  resourceKey: string;
  authGeneration: number;
  querySignature: string;
  startRevision: number;
  startedAt: string;
  status: "active" | "invalidated" | "completed";
  invalidationReason: string | null;
  pagesRecorded: number;
  lastCursor: string | null;
  observedIds: string[];
  completedAt: string | null;
}

export interface PartitionManifest {
  schemaVersion: 1;
  accessContext: AccessContextRef;
  projectId: string;
  revision: number;
  updatedAt: string | null;
  resources: Record<string, PartitionResourceManifestEntry>;
  scans: Record<string, PartitionScanRecord>;
  snapshotEvictedAt?: string;
}

export interface StagingCaptureRecord<TPayload = unknown> {
  captureId: string;
  resourceKey: string;
  authGeneration: number;
  etag: string | null;
  coverage: ResourceCoverage;
  capturedAt: string;
  pendingApply: boolean;
  payloadSha256: string;
  payload: TPayload;
}

export interface PartitionIssuesPayload {
  issues: Record<string, IssueEntry>;
  observations?: Record<string, PartitionEntityObservation>;
}

export interface PartitionCommentsPayload {
  iid: number;
  comments: StoredComment[];
}

export interface PartitionRelationsPayload {
  relates: [number, number][];
  observations?: Record<string, PartitionEntityObservation>;
}

export interface CaptureResponseInput<TPayload = unknown> {
  captureId?: string;
  resourceKey: string;
  etag: string | null;
  payload: TPayload;
  coverage?: ResourceCoverage;
  authGeneration?: number;
  now?: string;
}

export interface ApplyCapturedInput<TApplied = unknown> {
  captureId: string;
  transformPayload?: (capturedPayload: unknown) => TApplied;
  coverage?: ResourceCoverage;
  traversalComplete?: boolean;
  authGeneration?: number;
  now?: string;
}

export interface CommitResourceInput<TPayload = unknown> {
  resourceKey: string;
  payload: TPayload;
  etag?: string | null;
  coverage: ResourceCoverage;
  traversalComplete?: boolean;
  authGeneration?: number;
  clearCaptureId?: string;
  now?: string;
}

export interface BeginScanInput {
  scanId?: string;
  resourceKey: string;
  authGeneration?: number;
  querySignature: string;
  startRevision?: number;
  now?: string;
}

export interface RecordScanPageInput {
  scanId: string;
  pageNumber: number;
  nextCursor: string | null;
  observedIds: readonly (string | number)[];
  authGeneration?: number;
  querySignature?: string;
}

export interface CompleteScanInput<T = unknown> {
  scanId: string;
  currentObservations: Record<string, PartitionEntityObservation<T>>;
  authGeneration?: number;
  querySignature?: string;
  etag?: string | null;
  persistToPayload?: boolean;
  now?: string;
}

export interface CompleteScanResult<T = unknown> {
  completed: boolean;
  coverage: ResourceCoverage;
  reason: string | null;
  markedMissingIds: string[];
  protectedByCasIds: string[];
  observations: Record<string, PartitionEntityObservation<T>>;
}

export interface EvictablePartitionCandidate {
  key: string;
  dirPath?: string;
  byteSize?: number;
  lastAccessedAt: string | number;
  hasDrafts?: boolean;
  hasUnknownOperations?: boolean;
  retainedOnRevocation?: boolean;
  retainedOnRemoval?: boolean;
}

export interface EvictionResult {
  evictedKeys: string[];
  evictedBytes: number;
  retainedOrdinaryKeys: string[];
  retainedOrdinaryBytes: number;
  retainedProtectedKeys: string[];
  retainedProtectedBytes: number;
  remainingTotalBytes: number;
  budgetExceededByProtected: boolean;
}

const KNOWN_RESOURCE_PAYLOAD_FILES: Record<string, string> = {
  issues: "issues.json",
  relations: "relations.json",
};

/** 历史评论与远端稳定身份归一：
 * - 具备非空远端 id（且未显式标记 legacyUnmapped: true 且非 legacy: 前缀）时保留远端稳定 id，`legacyUnmapped: false`
 * - 缺失远端 id 的旧快照条目赋予确定性本地键 `legacy:${iid}:${index}` 且 `legacyUnmapped: true`，禁止写回层猜测远端评论 ID。 */
export function normalizeLegacyNotes(
  iid: number,
  notes: readonly NoteEntry[],
): StoredComment[] {
  const result: StoredComment[] = [];
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index];
    const trimmedId = typeof note.id === "string" ? note.id.trim() : "";
    const hasRemoteId =
      trimmedId.length > 0 &&
      note.legacyUnmapped !== true &&
      !trimmedId.startsWith("legacy:");
    result.push({
      id: hasRemoteId ? trimmedId : `legacy:${iid}:${index}`,
      author: note.author,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt ?? null,
      body: note.body,
      legacyUnmapped: !hasRemoteId,
    });
  }
  return result;
}

export function sanitizeProjectDirName(projectId: string | number): string {
  const raw = String(projectId).trim();
  if (raw.length === 0) {
    throw new PartitionStoreError("INVALID_RESOURCE_KEY", "projectId must not be empty");
  }
  return encodeURIComponent(raw)
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\.+$/g, "_");
}

export function resolvePartitionProjectDir(
  dataRoot: string,
  accessContext: AccessContextRef,
  projectId: string | number,
): string {
  return join(
    dataRoot,
    "partitions",
    accessContextDirName(accessContext),
    "projects",
    sanitizeProjectDirName(projectId),
  );
}

export function resolvePayloadFileName(resourceKey: string): string {
  const key = resourceKey.trim();
  if (key.length === 0) {
    throw new PartitionStoreError("INVALID_RESOURCE_KEY", "resourceKey must not be empty");
  }
  const known = KNOWN_RESOURCE_PAYLOAD_FILES[key];
  if (known !== undefined) return known;

  const commentMatch = /^comments(?::|-)(\d+)$/.exec(key);
  if (commentMatch) {
    return `comments-${commentMatch[1]}.json`;
  }

  const safe = encodeURIComponent(key)
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\.+$/g, "_");
  return `resource-${safe}.json`;
}


function writeFileAtomic(targetPath: string, content: string): string {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", flush: true });
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try { rmSync(tmpPath, { force: true }); } catch {}
    throw error;
  }
  return createHash("sha256").update(content).digest("hex");
}

function computeDirectoryBytes(targetPath: string): number {
  if (!existsSync(targetPath)) return 0;
  const st = statSync(targetPath);
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const child = join(targetPath, entry.name);
    if (entry.isFile()) {
      total += statSync(child).size;
    } else if (entry.isDirectory()) {
      total += computeDirectoryBytes(child);
    }
  }
  return total;
}


/** 受保护普通缓存容量淘汰：
 * 按最旧访问时间优先淘汰普通缓存项目载荷，直至剩余总字节 <= byteBudget；
 * 严格豁免携带草稿 (`hasDrafts`)、未决结果未知写入 (`hasUnknownOperations`)、
 * 失权保留 (`retainedOnRevocation`) 或移除保留 (`retainedOnRemoval`) 的分区/项目。 */
export function evictOrdinaryPartitions(
  entries: readonly EvictablePartitionCandidate[],
  byteBudget: number,
): EvictionResult {
  const safeBudget = Math.max(0, byteBudget);
  const protectedEntries: Array<{ candidate: EvictablePartitionCandidate; bytes: number }> = [];
  const ordinaryEntries: Array<{
    candidate: EvictablePartitionCandidate;
    bytes: number;
    accessedMs: number;
    index: number;
  }> = [];

  for (let index = 0; index < entries.length; index += 1) {
    const candidate = entries[index];
    const bytes =
      candidate.byteSize !== undefined
        ? Math.max(0, candidate.byteSize)
        : candidate.dirPath
          ? computeDirectoryBytes(candidate.dirPath)
          : 0;
    const isProtected = Boolean(
      candidate.hasDrafts ||
        candidate.hasUnknownOperations ||
        candidate.retainedOnRevocation ||
        candidate.retainedOnRemoval,
    );
    if (isProtected) {
      protectedEntries.push({ candidate, bytes });
    } else {
      ordinaryEntries.push({
        candidate,
        bytes,
        accessedMs:
          typeof candidate.lastAccessedAt === "number"
            ? Number.isFinite(candidate.lastAccessedAt)
              ? candidate.lastAccessedAt
              : 0
            : Number.isFinite(Date.parse(candidate.lastAccessedAt))
              ? Date.parse(candidate.lastAccessedAt)
              : 0,
        index,
      });
    }
  }

  // 最旧优先淘汰（稳定排序）
  ordinaryEntries.sort((a, b) =>
    a.accessedMs !== b.accessedMs ? a.accessedMs - b.accessedMs : a.index - b.index,
  );

  const retainedProtectedBytes = protectedEntries.reduce((acc, item) => acc + item.bytes, 0);
  let currentOrdinaryBytes = ordinaryEntries.reduce((acc, item) => acc + item.bytes, 0);

  const evictedKeys: string[] = [];
  let evictedBytes = 0;
  const retainedOrdinaryKeys: string[] = [];

  for (const item of ordinaryEntries) {
    if (retainedProtectedBytes + currentOrdinaryBytes > safeBudget) {
      if (item.candidate.dirPath && existsSync(item.candidate.dirPath)) {
        rmSync(item.candidate.dirPath, { recursive: true, force: true });
      }
      evictedKeys.push(item.candidate.key);
      evictedBytes += item.bytes;
      currentOrdinaryBytes -= item.bytes;
    } else {
      retainedOrdinaryKeys.push(item.candidate.key);
    }
  }

  const remainingTotalBytes = retainedProtectedBytes + currentOrdinaryBytes;
  return {
    evictedKeys,
    evictedBytes,
    retainedOrdinaryKeys,
    retainedOrdinaryBytes: currentOrdinaryBytes,
    retainedProtectedKeys: protectedEntries.map((p) => p.candidate.key),
    retainedProtectedBytes,
    remainingTotalBytes,
    budgetExceededByProtected: retainedProtectedBytes > safeBudget,
  };
}

export class AccessContextPartitionStore {
  readonly dataRoot: string;
  accessContext: AccessContextRef;
  readonly projectId: string;
  readonly projectDir: string;
  readonly manifestPath: string;
  readonly stagingDir: string;
  private manifest: PartitionManifest;

  constructor(params: {
    dataRoot: string;
    accessContext: AccessContextRef;
    projectId: string | number;
  }) {
    this.dataRoot = params.dataRoot;
    this.accessContext = { ...params.accessContext };
    this.projectId = String(params.projectId);
    this.projectDir = resolvePartitionProjectDir(
      this.dataRoot,
      this.accessContext,
      this.projectId,
    );
    this.manifestPath = join(this.projectDir, "manifest.json");
    this.stagingDir = join(this.projectDir, "staging");
    this.manifest = this.loadOrInitManifest();
  }

  private createEmptyManifest(): PartitionManifest {
    return {
      schemaVersion: 1,
      accessContext: { ...this.accessContext },
      projectId: this.projectId,
      revision: 0,
      updatedAt: null,
      resources: {},
      scans: {},
    };
  }

  private loadOrInitManifest(): PartitionManifest {
    if (!existsSync(this.manifestPath)) {
      return this.createEmptyManifest();
    }
    try {
      const parsed = JSON.parse(readFileSync(this.manifestPath, "utf8")) as PartitionManifest;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        parsed.schemaVersion !== 1 ||
        typeof parsed.resources !== "object" ||
        parsed.resources === null
      ) {
        return this.createEmptyManifest();
      }
      const persistedCtx = parsed.accessContext;
      if (
        !persistedCtx ||
        persistedCtx.bindingId !== this.accessContext.bindingId ||
        persistedCtx.platform !== this.accessContext.platform ||
        persistedCtx.host !== this.accessContext.host ||
        persistedCtx.principalId !== this.accessContext.principalId
      ) {
        throw new PartitionStoreError(
          "ACCESS_CONTEXT_MISMATCH",
          `Partition manifest principal/binding mismatch for project ${this.projectId}`,
        );
      }
      if (persistedCtx.authGeneration > this.accessContext.authGeneration) {
        throw new PartitionStoreError(
          "STALE_AUTH_GENERATION",
          `Cannot open partition at stale authGeneration ${this.accessContext.authGeneration} (persisted: ${persistedCtx.authGeneration})`,
        );
      }
      return {
        ...parsed,
        scans: parsed.scans && typeof parsed.scans === "object" ? parsed.scans : {},
      };
    } catch (err) {
      if (err instanceof PartitionStoreError) throw err;
      return this.createEmptyManifest();
    }
  }

  reload(): PartitionManifest {
    this.manifest = this.loadOrInitManifest();
    return this.getManifest();
  }

  getManifest(): PartitionManifest {
    return structuredClone(this.manifest);
  }

  evictSnapshot(): void {
    const next = this.getManifest();
    delete next.resources.snapshot;
    next.snapshotEvictedAt = new Date().toISOString();
    next.revision++;
    writeFileAtomic(this.manifestPath, JSON.stringify(next));
    this.manifest = next;
    this.collectOldSnapshots();
  }

  collectOldSnapshots(): void {
    if (!existsSync(this.projectDir)) return;
    const active = this.manifest.resources.snapshot?.payloadFile;
    for (const name of readdirSync(this.projectDir)) {
      if (name !== active && /^resource-snapshot(?:\.[a-f0-9-]{36})?\.json(?:\.\d+\.[a-f0-9-]{36}\.tmp)?$/.test(name))
        rmSync(join(this.projectDir, name), { force: true });
    }
  }

  get currentAuthGeneration(): number {
    return this.accessContext.authGeneration;
  }

  get revision(): number {
    return this.manifest.revision;
  }

  /** 在同一实例上推进授权代次（例如 token 刷新/权限吊销后重绑）：
   * 推进后所有来自旧代次的延迟写入或扫描将立即被 `STALE_AUTH_GENERATION` 拒绝，且在途旧代次扫描全部失效。 */
  advanceAuthGeneration(nextGeneration: number, now?: string): void {
    if (!Number.isSafeInteger(nextGeneration) || nextGeneration <= this.accessContext.authGeneration) {
      throw new PartitionStoreError(
        "STALE_AUTH_GENERATION",
        `nextGeneration (${nextGeneration}) must be strictly greater than current (${this.accessContext.authGeneration})`,
      );
    }
    const ts = now ?? new Date().toISOString();
    this.accessContext = {
      ...this.accessContext,
      authGeneration: nextGeneration,
    };
    this.manifest.accessContext = { ...this.accessContext };
    for (const scan of Object.values(this.manifest.scans)) {
      if (scan.status === "active" && scan.authGeneration !== nextGeneration) {
        scan.status = "invalidated";
        scan.invalidationReason = `authGeneration bumped to ${nextGeneration}`;
      }
    }
    this.manifest.updatedAt = ts;
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
  }

  private assertWriteGeneration(writerGeneration?: number): number {
    const effective = writerGeneration ?? this.accessContext.authGeneration;
    const floor = Math.max(
      this.accessContext.authGeneration,
      this.manifest.accessContext.authGeneration,
    );
    if (effective !== floor) {
      throw new PartitionStoreError(
        "STALE_AUTH_GENERATION",
        `Rejected write with authGeneration=${effective}; active authGeneration=${floor}`,
      );
    }
    return effective;
  }


  payloadFilePath(resourceKey: string): string {
    return join(this.projectDir, this.manifest.resources[resourceKey]?.payloadFile ?? resolvePayloadFileName(resourceKey));
  }

  private stagingFilePath(captureId: string): string {
    const safeId = encodeURIComponent(captureId).replace(/[<>:"/\\|?*]/g, "-");
    return join(this.stagingDir, `${safeId}.json`);
  }

  /** 阶段一（Capture）：仅把上游响应原始载荷与元数据原子落入 `staging/<captureId>.json`（`pendingApply: true`）。
   * 此时 `manifest.json` 的已应用 `etag` 尚未推进；若进程在此后崩溃，重启后可重放恢复，且 `canAccept304` 拒绝跳过未应用的捕获。 */
  captureResponse<TPayload = unknown>(
    input: CaptureResponseInput<TPayload>,
  ): StagingCaptureRecord<TPayload> {
    const authGen = this.assertWriteGeneration(input.authGeneration);
    const captureId = input.captureId ?? randomUUID();
    const capturedAt = input.now ?? new Date().toISOString();
    const serializedPayload = JSON.stringify(input.payload);
    const payloadSha256 = createHash("sha256").update(serializedPayload).digest("hex");

    const record: StagingCaptureRecord<TPayload> = {
      captureId,
      resourceKey: input.resourceKey,
      authGeneration: authGen,
      etag: input.etag,
      coverage: input.coverage ?? "complete",
      capturedAt,
      pendingApply: true,
      payloadSha256,
      payload: input.payload,
    };

    writeFileAtomic(this.stagingFilePath(captureId), JSON.stringify(record, null, 2));

    // 在内存/manifest 记录存在未应用 capture（但不推进已应用 etag 或 appliedPayloadSha256）
    const existing = this.manifest.resources[input.resourceKey];
    if (existing) {
      existing.pendingCaptureId = captureId;
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    }

    return record;
  }

  /** 枚举磁盘上所有 `pendingApply === true` 的暂存捕获记录（覆盖未写入 manifest 前就崩溃的场景）。 */
  listPendingCaptures(resourceKey?: string): StagingCaptureRecord[] {
    if (!existsSync(this.stagingDir)) return [];
    const records: StagingCaptureRecord[] = [];
    for (const file of readdirSync(this.stagingDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = JSON.parse(
          readFileSync(join(this.stagingDir, file), "utf8"),
        ) as StagingCaptureRecord;
        if (!raw || raw.pendingApply !== true) continue;
        if (resourceKey !== undefined && raw.resourceKey !== resourceKey) continue;
        records.push(raw);
      } catch {
        // 撕裂的临时文件忽略，仅认完整 JSON 暂存记录
      }
    }
    records.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    return records;
  }

  /** 阶段二（Apply）：将暂存区的捕获载荷先原子写入实体载荷文件并计算磁盘 SHA-256，
   * 然后原子替换 `manifest.json` 推进 `revision`、`etag`、`appliedPayloadSha256` 并清理暂存文件。 */
  applyCaptured<TApplied = unknown>(
    input: ApplyCapturedInput<TApplied>,
  ): PartitionResourceManifestEntry {
    const stagingPath = this.stagingFilePath(input.captureId);
    if (!existsSync(stagingPath)) {
      throw new PartitionStoreError(
        "CAPTURE_NOT_FOUND",
        `Staging capture not found: ${input.captureId}`,
      );
    }
    const captured = JSON.parse(readFileSync(stagingPath, "utf8")) as StagingCaptureRecord;
    const expectedGen = input.authGeneration ?? captured.authGeneration;
    this.assertWriteGeneration(expectedGen);
    if (captured.authGeneration !== this.accessContext.authGeneration) {
      throw new PartitionStoreError(
        "STALE_AUTH_GENERATION",
        `Captured record authGeneration=${captured.authGeneration} does not match current=${this.accessContext.authGeneration}`,
      );
    }

    const finalPayload = input.transformPayload
      ? input.transformPayload(captured.payload)
      : (captured.payload as TApplied);

    return this.commitResource({
      resourceKey: captured.resourceKey,
      payload: finalPayload,
      etag: captured.etag,
      coverage: input.coverage ?? captured.coverage,
      traversalComplete: input.traversalComplete ?? (input.coverage ?? captured.coverage) === "complete",
      authGeneration: captured.authGeneration,
      clearCaptureId: captured.captureId,
      now: input.now,
    });
  }

  /** 崩溃恢复入口：重放当前 `authGeneration` 下所有待应用的 `staging/*.json`，清理过期代次的遗留暂存文件。 */
  recoverPendingCaptures(params?: {
    now?: string;
    transformByResource?: (resourceKey: string, capturedPayload: unknown) => unknown;
  }): { appliedCaptureIds: string[]; discardedStaleCaptureIds: string[] } {
    const pending = this.listPendingCaptures();
    const appliedCaptureIds: string[] = [];
    const discardedStaleCaptureIds: string[] = [];

    for (const rec of pending) {
      const stagingPath = this.stagingFilePath(rec.captureId);
      if (rec.authGeneration !== this.accessContext.authGeneration) {
        if (existsSync(stagingPath)) unlinkSync(stagingPath);
        const entry = this.manifest.resources[rec.resourceKey];
        if (entry && entry.pendingCaptureId === rec.captureId) {
          entry.pendingCaptureId = null;
          writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
        }
        discardedStaleCaptureIds.push(rec.captureId);
        continue;
      }
      this.applyCaptured({
        captureId: rec.captureId,
        transformPayload: params?.transformByResource
          ? (payload) => params.transformByResource!(rec.resourceKey, payload)
          : undefined,
        now: params?.now,
      });
      appliedCaptureIds.push(rec.captureId);
    }

    return { appliedCaptureIds, discardedStaleCaptureIds };
  }

  /** 两阶段原子提交：
   * 1. 先通过临时文件 + `renameSync` 写妥实体载荷文件（`issues.json` / `comments-<iid>.json` / `relations.json`）并取得 SHA-256；
   * 2. 再原子替换 `manifest.json` 更新 `revision`、`resources[resourceKey]` 并清除 `pendingApply` 暂存。 */
  commitResource<TPayload = unknown>(
    input: CommitResourceInput<TPayload>,
  ): PartitionResourceManifestEntry {
    this.assertWriteGeneration(input.authGeneration);
    const now = input.now ?? new Date().toISOString();
    const prev = this.manifest.resources[input.resourceKey];
    const base = resolvePayloadFileName(input.resourceKey);
    const payloadFile = prev ? base.replace(/\.json$/, `.${randomUUID()}.json`) : base;
    const payloadPath = join(this.projectDir, payloadFile);
    const serialized = JSON.stringify(input.payload);

    // 1. 先落载荷文件
    const payloadSha256 = writeFileAtomic(payloadPath, serialized);

    // 2. 更新 manifest 单元并原子替换
    const changed = !prev || prev.appliedPayloadSha256 !== payloadSha256;
    const traversalComplete =
      input.traversalComplete !== undefined
        ? input.traversalComplete
        : input.coverage === "complete";

    const nextEntry: PartitionResourceManifestEntry = {
      resourceKey: input.resourceKey,
      payloadFile,
      payloadBytes: Buffer.byteLength(serialized),
      version: (prev?.version ?? 0) + 1,
      etag: input.etag !== undefined ? input.etag : (changed ? null : prev?.etag ?? null),
      appliedPayloadSha256: payloadSha256,
      coverage: input.coverage,
      lastCheckedAt: now,
      lastChangedAt: changed ? now : (prev?.lastChangedAt ?? now),
      lastTraversalCompleteAt: traversalComplete
        ? now
        : (prev?.lastTraversalCompleteAt ?? null),
      pendingCaptureId: null,
    };

    const nextManifest = structuredClone(this.manifest);
    nextManifest.revision += 1;
    nextManifest.updatedAt = now;
    nextManifest.accessContext = { ...this.accessContext };
    nextManifest.resources[input.resourceKey] = nextEntry;
    if (input.resourceKey === "snapshot") delete nextManifest.snapshotEvictedAt;
    writeFileAtomic(this.manifestPath, JSON.stringify(nextManifest, null, 2));
    this.manifest = nextManifest;

    if (input.resourceKey === "snapshot") {
      // 清理旧版失败不改变已经发布的提交。下一次提交会再次清理。
      try { this.collectOldSnapshots(); } catch {}
      return structuredClone(nextEntry);
    }

    // 3. manifest 已持久化指向新载荷，安全移除暂存区待应用文件
    if (input.clearCaptureId) {
      const stagingPath = this.stagingFilePath(input.clearCaptureId);
      if (existsSync(stagingPath)) unlinkSync(stagingPath);
    }
    for (const stalePending of this.listPendingCaptures(input.resourceKey)) {
      if (stalePending.authGeneration <= this.accessContext.authGeneration) {
        const p = this.stagingFilePath(stalePending.captureId);
        if (existsSync(p)) unlinkSync(p);
      }
    }

    return structuredClone(nextEntry);
  }

  /** 读取某个资源的已提交载荷；若载荷文件不存在或损坏则返回 `null`。 */
  readResourcePayload<TPayload = unknown>(resourceKey: string): TPayload | null {
    const entry = this.manifest.resources[resourceKey];
    if (!entry?.appliedPayloadSha256) return null;
    try {
      const bytes = readFileSync(this.payloadFilePath(resourceKey));
      if (createHash("sha256").update(bytes).digest("hex") !== entry.appliedPayloadSha256) return null;
      return JSON.parse(bytes.toString("utf8")) as TPayload;
    } catch {
      return null;
    }
  }

  /** 评论专用提交辅助：对旧/新 NoteEntry 统一执行稳定 ID 归一并落入 `comments-<iid>.json`。 */
  commitIssueComments(params: {
    iid: number;
    notes: readonly NoteEntry[];
    etag?: string | null;
    coverage?: ResourceCoverage;
    authGeneration?: number;
    now?: string;
  }): { entry: PartitionResourceManifestEntry; comments: StoredComment[] } {
    const comments = normalizeLegacyNotes(params.iid, params.notes);
    const payload: PartitionCommentsPayload = {
      iid: params.iid,
      comments,
    };
    const entry = this.commitResource({
      resourceKey: `comments:${params.iid}`,
      payload,
      etag: params.etag ?? null,
      coverage: params.coverage ?? "complete",
      authGeneration: params.authGeneration,
      now: params.now,
    });
    return { entry, comments };
  }

  readIssueComments(iid: number): StoredComment[] | null {
    const payload = this.readResourcePayload<PartitionCommentsPayload>(`comments:${iid}`);
    return payload ? payload.comments : null;
  }

  /** `HTTP 304` 采信校验门禁（ADR-0002 硬性不变量）：
   * 仅当以下 4 条全部满足时才允许采信 `304`：
   * (a) `manifest.accessContext.authGeneration === currentAuthGeneration`
   * (b) 该 `resourceKey` 不存在任何 `pendingApply` 暂存记录（无论在 manifest 还是 `staging/` 目录）
   * (c) `etag` 非空且 `manifest.resources[resourceKey]?.etag === etag`
   * (d) 磁盘上的已应用载荷文件真实存在，且其实测 SHA-256 与 `appliedPayloadSha256` 完全一致！ */
  canAccept304(resourceKey: string, etag: string | null | undefined): boolean {
    if (!etag) return false;
    const resource = this.manifest.resources[resourceKey];
    return resource?.etag === etag && this.hasAppliedPayload(resourceKey);
  }

  hasAppliedPayload(resourceKey: string): boolean {
    if (this.manifest.accessContext.authGeneration !== this.accessContext.authGeneration) {
      return false;
    }
    const resource = this.manifest.resources[resourceKey];
    if (!resource) return false;
    if (resource.pendingCaptureId !== null) return false;
    if (this.listPendingCaptures(resourceKey).length > 0) return false;
    if (!resource.appliedPayloadSha256) return false;

    const payloadPath = join(this.projectDir, resource.payloadFile);
    if (!existsSync(payloadPath)) return false;

    try {
      const bytes = readFileSync(payloadPath);
      const actualSha256 = createHash("sha256").update(bytes).digest("hex");
      return actualSha256 === resource.appliedPayloadSha256;
    } catch {
      return false;
    }
  }

  /** 在通过 `canAccept304` 门禁的前提下推进 `lastCheckedAt`；不满足门禁时返回 `false` 拒绝推进水位。 */
  recordValidated304(params: {
    resourceKey: string;
    etag: string;
    authGeneration?: number;
    now?: string;
  }): boolean {
    this.assertWriteGeneration(params.authGeneration);
    if (!this.canAccept304(params.resourceKey, params.etag)) {
      return false;
    }
    const now = params.now ?? new Date().toISOString();
    const entry = this.manifest.resources[params.resourceKey]!;
    entry.lastCheckedAt = now;
    if (entry.coverage === "complete") {
      entry.lastTraversalCompleteAt = now;
    }
    this.manifest.updatedAt = now;
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    return true;
  }

  // ── 有界遍历 & scanId + observedRevision CAS 负向缺失校准 ──

  /** 开启一轮绑定 `scanId`、`authGeneration`、`querySignature` 与起始版本 `startRevision` 的分页遍历。 */
  beginScan(input: BeginScanInput): PartitionScanRecord {
    const authGen = this.assertWriteGeneration(input.authGeneration);
    const scanId = input.scanId ?? randomUUID();
    const now = input.now ?? new Date().toISOString();
    const record: PartitionScanRecord = {
      scanId,
      resourceKey: input.resourceKey,
      authGeneration: authGen,
      querySignature: input.querySignature,
      startRevision: input.startRevision ?? this.manifest.revision,
      startedAt: now,
      status: "active",
      invalidationReason: null,
      pagesRecorded: 0,
      lastCursor: null,
      observedIds: [],
      completedAt: null,
    };
    this.manifest.scans[scanId] = record;
    this.manifest.updatedAt = now;
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    return structuredClone(record);
  }

  /** 记录单页观测结果。若中途 `authGeneration` 或 `querySignature` 发生变化，
   * 立即将该扫描标记为 `invalidated`，严禁把前后不同口径的分页拼接为 `coverage: "complete"`。 */
  recordScanPage(input: RecordScanPageInput): PartitionScanRecord {
    const scan = this.manifest.scans[input.scanId];
    if (!scan) {
      throw new PartitionStoreError("SCAN_NOT_FOUND", `Scan not found: ${input.scanId}`);
    }
    if (scan.status !== "active") {
      return structuredClone(scan);
    }

    const effectiveGen = input.authGeneration ?? this.accessContext.authGeneration;
    if (
      effectiveGen !== scan.authGeneration ||
      scan.authGeneration !== this.accessContext.authGeneration
    ) {
      scan.status = "invalidated";
      scan.invalidationReason = `authGeneration mismatch during scan (started=${scan.authGeneration}, page=${effectiveGen}, active=${this.accessContext.authGeneration})`;
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
      return structuredClone(scan);
    }

    if (
      input.querySignature !== undefined &&
      input.querySignature !== scan.querySignature
    ) {
      scan.status = "invalidated";
      scan.invalidationReason = `querySignature changed mid-scan (${scan.querySignature} -> ${input.querySignature})`;
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
      return structuredClone(scan);
    }

    const seen: Record<string, true> = {};
    for (const id of scan.observedIds) seen[id] = true;
    for (const rawId of input.observedIds) {
      const strId = String(rawId);
      if (!seen[strId]) {
        seen[strId] = true;
        scan.observedIds.push(strId);
      }
    }

    scan.pagesRecorded += 1;
    scan.lastCursor = input.nextCursor;
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    return structuredClone(scan);
  }

  /** 显式使未完成的有界/中断扫描失效（例如达到页数预算上限、游标过期或中途网络中断）。 */
  invalidateScan(scanId: string, reason: string): PartitionScanRecord {
    const scan = this.manifest.scans[scanId];
    if (!scan) {
      throw new PartitionStoreError("SCAN_NOT_FOUND", `Scan not found: ${scanId}`);
    }
    if (scan.status === "active") {
      scan.status = "invalidated";
      scan.invalidationReason = reason;
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    }
    return structuredClone(scan);
  }

  /** 正向单点观测辅助：当单票重取或写回回执确认某实体存在时，推进其 `observedRevision` 到最新 `revision + 1`，
   * 从而在并发旧扫描完成时通过 CAS 保护其不被误标为 `noLongerObserved`。 */
  recordPositiveObservation<T = unknown>(
    observations: Record<string, PartitionEntityObservation<T>>,
    id: string | number,
    value?: T,
    now?: string,
  ): PartitionEntityObservation<T> {
    const ts = now ?? new Date().toISOString();
    const key = String(id);
    this.manifest.revision += 1;
    this.manifest.updatedAt = ts;
    writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));

    const updated: PartitionEntityObservation<T> = {
      id: key,
      observedRevision: this.manifest.revision,
      noLongerObserved: false,
      lastSeenAt: ts,
      missingSinceAt: null,
      ...(value !== undefined ? { value } : observations[key]?.value !== undefined ? { value: observations[key].value } : {}),
    };
    observations[key] = updated;
    return structuredClone(updated);
  }

  /** 完成扫描并执行基于 `observedRevision` 的 CAS 负向缺失校准：
   * - 若扫描已 `invalidated`、仍残留 `lastCursor !== null`（未遍历到底）、或 `authGeneration` / `querySignature` 不一致：
   *   拒绝晋升 `coverage: "complete"`（仅降级为 `"bounded"` 或 `"partial"`），且**绝不执行**缺失校准！
   * - 仅当整轮扫描在同一 `authGeneration` 与 `querySignature` 下连续完整跑完：
   *   对本轮未观测到的既有实体，检查 `entity.observedRevision <= scan.startRevision`（CAS）；
   *   若满足则标为 `noLongerObserved: true`（软标记，绝不单次扫描硬删历史记录）；
   *   若 `entity.observedRevision > scan.startRevision`（扫描期间收到更新的正向观测），则豁免负向覆盖！ */
  completeScanAndCalibrateMissing<T = unknown>(
    input: CompleteScanInput<T>,
  ): CompleteScanResult<T> {
    const scan = this.manifest.scans[input.scanId];
    if (!scan) {
      throw new PartitionStoreError("SCAN_NOT_FOUND", `Scan not found: ${input.scanId}`);
    }

    const now = input.now ?? new Date().toISOString();
    const nextObservations: Record<string, PartitionEntityObservation<T>> = structuredClone(
      input.currentObservations,
    );

    const effectiveGen = input.authGeneration ?? this.accessContext.authGeneration;
    if (
      scan.status === "active" &&
      (effectiveGen !== scan.authGeneration ||
        scan.authGeneration !== this.accessContext.authGeneration)
    ) {
      scan.status = "invalidated";
      scan.invalidationReason = `authGeneration mismatch at completion (scan=${scan.authGeneration}, completion=${effectiveGen}, active=${this.accessContext.authGeneration})`;
    }
    if (
      scan.status === "active" &&
      input.querySignature !== undefined &&
      input.querySignature !== scan.querySignature
    ) {
      scan.status = "invalidated";
      scan.invalidationReason = `querySignature mismatch at completion (${scan.querySignature} vs ${input.querySignature})`;
    }
    if (scan.status === "active" && (scan.pagesRecorded === 0 || scan.lastCursor !== null)) {
      scan.status = "invalidated";
      scan.invalidationReason =
        scan.pagesRecorded === 0
          ? "scan recorded zero pages"
          : `scan stopped before terminal page (lastCursor=${scan.lastCursor})`;
    }

    if (scan.status !== "active") {
      const degradedCoverage: ResourceCoverage =
        scan.pagesRecorded > 0 ? "bounded" : "partial";
      this.manifest.updatedAt = now;
      const existingResource = this.manifest.resources[scan.resourceKey];
      if (existingResource && existingResource.coverage === "complete") {
        // 保持历史最后一次完整遍历时间戳不变，不把残缺扫描伪装成新一次 complete
        existingResource.lastCheckedAt = now;
      } else if (existingResource) {
        existingResource.coverage = degradedCoverage;
        existingResource.lastCheckedAt = now;
      }
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
      return {
        completed: false,
        coverage: degradedCoverage,
        reason: scan.invalidationReason ?? `scan status is ${scan.status}`,
        markedMissingIds: [],
        protectedByCasIds: [],
        observations: nextObservations,
      };
    }

    // 扫描完整合法：建立本轮正向命中表
    const observedLookup: Record<string, true> = {};
    for (const id of scan.observedIds) {
      observedLookup[id] = true;
    }

    const completionRevision = this.manifest.revision + 1;
    for (const id of scan.observedIds) {
      const prev = nextObservations[id];
      nextObservations[id] = {
        id,
        observedRevision: Math.max(prev?.observedRevision ?? 0, completionRevision),
        noLongerObserved: false,
        lastSeenAt: now,
        missingSinceAt: null,
        ...(prev?.value !== undefined ? { value: prev.value } : {}),
      };
    }

    const markedMissingIds: string[] = [];
    const protectedByCasIds: string[] = [];

    for (const [id, entity] of Object.entries(nextObservations)) {
      if (observedLookup[id]) continue;
      if (entity.observedRevision > scan.startRevision) {
        // CAS 拦截：该实体在扫描启动后获得了更新的正向观测，严禁被本轮旧快照误标缺失
        protectedByCasIds.push(id);
        continue;
      }
      // 软标记 noLongerObserved: true，保留历史对象本身不硬删
      nextObservations[id] = {
        ...entity,
        noLongerObserved: true,
        missingSinceAt: entity.missingSinceAt ?? now,
      };
      markedMissingIds.push(id);
    }

    scan.status = "completed";
    scan.completedAt = now;

    if (input.persistToPayload !== false) {
      const prevPayload =
        this.readResourcePayload<Record<string, unknown>>(scan.resourceKey) ?? {};
      this.commitResource({
        resourceKey: scan.resourceKey,
        payload: {
          ...prevPayload,
          observations: nextObservations,
        },
        etag: input.etag,
        coverage: "complete",
        traversalComplete: true,
        authGeneration: scan.authGeneration,
        now,
      });
    } else {
      this.manifest.revision = completionRevision;
      this.manifest.updatedAt = now;
      writeFileAtomic(this.manifestPath, JSON.stringify(this.manifest, null, 2));
    }

    return {
      completed: true,
      coverage: "complete",
      reason: null,
      markedMissingIds,
      protectedByCasIds,
      observations: nextObservations,
    };
  }
}
