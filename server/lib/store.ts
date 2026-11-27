// 项目快照存储：内存为主、JSON 落盘；缓存键 = 后端数据目录 × 项目，绝不跨实例/身份/项目混用。
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import type { IssueEntry } from "./model.ts";
import { blockingEdges } from "./relations.ts";

export interface SnapshotFailure {
  code: string;
  message: string;
  at: string;
}

/** 落盘形状（snapshots/{projectId}.json 的全部字段）。 */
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
  file: string;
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

  constructor(dataDir: string, projectId: string) {
    this.file = join(dataDir, "snapshots", `${projectId}.json`);
    this.projectId = projectId;
    this.data = structuredClone(EMPTY);
    this.dirty = false;
    this.load();
  }

  load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<SnapshotData>;
      this.data = { ...structuredClone(EMPTY), ...raw };
    } catch {
      if (!existsSync(dirname(this.file))) mkdirSync(dirname(this.file), { recursive: true });
    }
  }

  persist(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const body = JSON.stringify(this.data);
    writeFileSync(tmp, body, "utf8");
    renameSync(tmp, this.file);
    this.dirty = false;
    this.lastWriteCount += 1;
    this.roundWriteCount += 1;
    this.lastWriteBytes = statSync(this.file).size;
  }

  get revision(): number {
    return this.data.revision;
  }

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
