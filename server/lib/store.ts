// 项目快照存储：内存为主、JSON 落盘；缓存键 = 后端数据目录 × 项目，绝不跨实例/身份/项目混用。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AccessContextRef, ProjectRecord } from "../../shared/types.ts";
import type { PersistedOperationEntry } from "./command-service.ts";
import { AccessContextPartitionStore, evictOrdinaryPartitions } from "./partition-store.ts";
import type { IssueEntry } from "./model.ts";
import { blockingEdges } from "./relations.ts";
import { ApiError } from "./errors.ts";

export interface SnapshotFailure {
  code: string;
  message: string;
  at: string;
}

/** 一个不可分割的快照版本，包括已应用的列表验证器和遍历水位。 */
export interface SnapshotData {
  revision: number;
  lastSuccessAt: string | null;
  syncCount: number;
  auditCursor: number;
  issues: Record<string, IssueEntry>;
  relates: [number, number][]; // 无向对 [a,b]，a<b
  lastError: SnapshotFailure | null;
  syncState: string;
  watermark?: string;
  retryFull?: boolean;
  listValidators?: Record<string, { url: string; etag: string }>;
}

const EMPTY: SnapshotData = {
  revision: 0,
  lastSuccessAt: null,
  syncCount: 0,
  auditCursor: 0,
  issues: {},
  relates: [],
  lastError: null,
  syncState: "idle",
};

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export class ProjectStore {
  /** 仅在分区冷启动时执行。已移除的项目不在候选清单中。 */
  static prune(dataRoot: string, accessContext: AccessContextRef, projects: ProjectRecord[]): void {
    const configured = Number(process.env.WAYFINDER_SNAPSHOT_BUDGET_BYTES);
    const budget = Number.isSafeInteger(configured) && configured >= 0 ? configured : 512 * 1024 ** 2;
    const partitions = new Map<string, AccessContextPartitionStore>();
    const candidates = [];
    for (const project of projects) {
      const key = String(project.id);
      const partition = new AccessContextPartitionStore({ dataRoot, accessContext, projectId: key });
      const snapshot = partition.getManifest().resources.snapshot;
      if (!snapshot) continue;
      partitions.set(key, partition);
      const journal = join(partition.projectDir, "operations.json");
      let protectedWrites = existsSync(journal);
      if (protectedWrites) {
        try {
          const { entries } = JSON.parse(readFileSync(journal, "utf8")) as { entries: PersistedOperationEntry[] };
          protectedWrites = entries.some(({ record }) =>
            record.dispatchState === "draft" || record.remoteOutcome !== "succeeded" ||
            record.projectionState !== "applied" || record.blocksTargetWrites);
        } catch { /* 日志无法解析时保留快照。 */ }
      }
      candidates.push({
        key, byteSize: snapshot.payloadBytes, lastAccessedAt: snapshot.lastCheckedAt ?? 0,
        hasUnknownOperations: protectedWrites,
        retainedOnRevocation: !project.membership || project.issueAccess !== "readable",
      });
    }
    for (const key of evictOrdinaryPartitions(candidates, budget).evictedKeys)
      partitions.get(key)!.evictSnapshot();
  }

  private retired = false;
  private serial = 0;
  private source?: ProjectStore;
  private partition: AccessContextPartitionStore;
  get file(): string { return this.partition.payloadFilePath("snapshot"); }
  projectId: string;
  data: SnapshotData;
  dirty: boolean;
  /** 最近一次 persist 的观测值：写入次数与字节数，诊断接口（io.*）读取。 */
  lastWriteCount = 0;
  lastWriteBytes = 0;
  /** 本轮同步累计写盘次数（sync round / 图补齐开始时清零，由 SyncEngine 维护）。 */
  roundWriteCount = 0;
  /** 阻塞索引缓存（F2）：同一 revision 内重复查询不重建；任何变更后失效。 */
  private blockerIndexCache: Map<number, number[]> | null = null;

  blockerIndex(): Map<number, number[]> {
    if (!this.blockerIndexCache) {
      const index = new Map<number, number[]>();
      for (const edge of blockingEdges(this)) {
        if (!index.has(edge.to)) index.set(edge.to, []);
        index.get(edge.to)!.push(edge.from);
      }
      this.blockerIndexCache = index;
    }
    return this.blockerIndexCache;
  }

  private invalidateBlockerIndex(): void {
    this.blockerIndexCache = null;
  }

  constructor(dataDir: string, projectId: string, context: AccessContextRef | ProjectStore) {
    this.projectId = projectId;
    this.source = context instanceof ProjectStore ? context : undefined;
    this.partition = context instanceof ProjectStore
      ? context.partition
      : new AccessContextPartitionStore({ dataRoot: dataDir, projectId, accessContext: context });
    this.serial = this.source?.serial ?? this.partition.revision;
    this.data = structuredClone(this.source?.data ?? EMPTY);
    this.dirty = false;
    if (!this.source) this.load();
  }

  fork(): ProjectStore {
    return new ProjectStore(this.partition.dataRoot, this.projectId, this);
  }

  validatedListTags(): NonNullable<SnapshotData["listValidators"]> {
    const tags = this.data.listValidators;
    return tags && Object.keys(tags).length && this.partition.hasAppliedPayload("snapshot") ? { ...tags } : {};
  }

  retire(): void {
    this.retired = true;
  }

  commit(draft: ProjectStore): void {
    if (draft.source !== this || draft.serial !== this.serial)
      throw new ApiError(409, "SNAPSHOT_CHANGED", "项目已有更新，本轮结果已放弃，请重试", null, true);
    this.publish(draft.data);
  }

  load(): void {
    const raw = this.partition.readResourcePayload<SnapshotData>("snapshot");
    this.data = { ...structuredClone(EMPTY), ...raw };
    if (!raw) {
      const manifest = this.partition.getManifest();
      this.data.revision = manifest.revision;
      if (manifest.snapshotEvictedAt)
        this.markFailure("SNAPSHOT_EVICTED", "本地缓存已清理，请重新同步", "idle");
      else if (manifest.resources.snapshot || (manifest.revision === 0 && existsSync(this.partition.manifestPath)))
        this.markFailure("SNAPSHOT_CORRUPT", "本地快照校验失败，请重新同步", "idle");
    }
    this.invalidateBlockerIndex();
  }

  persist(): void {
    try {
      delete this.data.listValidators;
      this.publish(this.data);
    } catch (error) {
      this.load();
      throw error;
    }
  }

  private publish(data: SnapshotData): void {
    if (this.retired || this.source)
      throw new ApiError(409, "IDENTITY_CHANGED", "当前快照不能提交，请重新加载");
    const entry = this.partition.commitResource({
      resourceKey: "snapshot",
      payload: data,
      coverage: data.lastError ? "partial" : data.syncCount ? "complete" : "none",
    });
    this.data = data;
    this.invalidateBlockerIndex();
    this.serial++;
    this.dirty = false;
    this.lastWriteCount += 1;
    this.roundWriteCount += 1;
    this.lastWriteBytes = entry.payloadBytes ?? 0;
  }

  get revision(): number {
    return this.data.revision;
  }

  get commitSerial(): number { return this.serial; }

  get accessContext(): Readonly<AccessContextRef> { return this.partition.accessContext; }

  get lastSuccessAt(): string | null {
    return this.data.lastSuccessAt;
  }

  get syncCount(): number {
    return this.data.syncCount;
  }

  get issueCount(): number {
    return Object.keys(this.data.issues).length;
  }

  issue(iid: number): IssueEntry | null {
    return this.data.issues[iid] ?? null;
  }

  issues(): IssueEntry[] {
    return Object.values(this.data.issues);
  }

  relatesPairs(): [number, number][] {
    return this.data.relates;
  }

  relatesNeighbors(iid: number): number[] {
    const out: number[] = [];
    for (const [a, b] of this.data.relates) {
      if (a === iid) out.push(b);
      else if (b === iid) out.push(a);
    }
    return out;
  }

  hasRelates(a: number, b: number): boolean {
    return this.data.relates.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  }

  /** upsert 单条 issue；返回是否发生变化。 */
  upsertIssue(entry: IssueEntry): { kind: "updated" | "added"; prev: IssueEntry | null } | null {
    const prev = this.data.issues[entry.iid];
    const changed =
      !prev ||
      prev.title !== entry.title ||
      prev.state !== entry.state ||
      prev.updatedAt !== entry.updatedAt ||
      prev.description !== entry.description ||
      prev.assignee !== entry.assignee ||
      prev.notesCount !== entry.notesCount ||
      JSON.stringify(prev.labels) !== JSON.stringify(entry.labels);
    this.data.issues[entry.iid] = {
      ...entry,
      nativeParent: prev?.nativeParent ?? null,
      nativeChildren: prev?.nativeChildren ?? [],
      nativeLinks: prev?.nativeLinks ?? [],
      externalLinks: prev?.externalLinks ?? [],
      linksFetchedAtKey: prev?.linksFetchedAtKey,
      linksCheckedAt: prev?.linksCheckedAt,
      linksError: prev?.linksError,
      notesCheckedAt: prev?.notesCheckedAt,
      notesError: prev?.notesError,
      notes: prev?.notes ?? null,
      notesFetchedAtKey: prev?.notesFetchedAtKey ?? null,
    };
    return changed || !prev ? { kind: prev ? "updated" : "added", prev: prev ?? null } : null;
  }

  removeIssue(iid: number): { kind: "removed"; prev: IssueEntry } | null {
    const prev = this.data.issues[iid];
    if (!prev) return null;
    delete this.data.issues[iid];
    this.data.relates = this.data.relates.filter(([a, b]) => a !== iid && b !== iid);
    this.invalidateBlockerIndex();
    return { kind: "removed", prev };
  }

  /** 只保留给定 iid 集合（全量枚举对账删除用）。 */
  retainAll(presentIids: Set<number>): number[] {
    const removed: number[] = [];
    for (const iid of Object.keys(this.data.issues)) {
      if (!presentIids.has(Number(iid))) {
        const r = this.removeIssue(Number(iid));
        if (r) removed.push(Number(iid));
      }
    }
    return removed;
  }

  setRelates(pairs: [number, number][]): { added: number[][]; removed: number[][] } {
    const map = new Map<string, [number, number]>();
    for (const [a, b] of pairs) map.set(pairKey(a, b), a < b ? [a, b] : [b, a]);
    const before = new Set(this.data.relates.map(([a, b]) => pairKey(a, b)));
    const after = new Set(map.keys());
    const added = [...after].filter((k) => !before.has(k)).map((k) => k.split(":").map(Number));
    const removedKeys = [...before].filter((k) => !after.has(k));
    this.data.relates = [...map.values()];
    return { added, removed: removedKeys.map((k) => k.split(":").map(Number)) };
  }

  addRelatesPair(a: number, b: number): boolean {
    if (a === b) return false;
    if (this.hasRelates(a, b)) return false;
    this.data.relates.push(a < b ? [a, b] : [b, a]);
    return true;
  }

  removeRelatesPair(a: number, b: number): boolean {
    const before = this.data.relates.length;
    this.data.relates = this.data.relates.filter(
      ([x, y]) => !((x === a && y === b) || (x === b && y === a)),
    );
    return this.data.relates.length < before;
  }

  bumpSuccess(watermark: string | null): void {
    this.data.revision += 1;
    this.data.syncCount += 1;
    if (watermark && (!this.data.watermark || watermark > this.data.watermark))
      this.data.watermark = watermark;
    this.data.lastSuccessAt = new Date().toISOString();
    this.data.syncState = "idle";
    this.data.lastError = null;
    delete this.data.retryFull;
  }

  markFailure(code: string, message: string, state = "offline"): void {
    this.data.syncState = state;
    this.data.lastError = { code, message, at: new Date().toISOString() };
  }

  nextAuditBatch(size: number): number[] {
    const iids = Object.keys(this.data.issues)
      .map(Number)
      .sort((a, b) => a - b);
    if (!iids.length) return [];
    if (this.data.auditCursor >= iids.length) this.data.auditCursor = 0;
    const batch = iids.slice(this.data.auditCursor, this.data.auditCursor + size);
    this.data.auditCursor += size;
    return batch;
  }
}
