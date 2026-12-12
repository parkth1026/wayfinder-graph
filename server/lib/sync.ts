// 增量同步引擎：同项目并发请求合并为一轮上游读取。
// 对账策略（links 无 updated_at，不承诺不存在的增量能力）：
//   1) Issue 增量：按 updated_after 遍历。只有已提交的单页窗口可复用验证器。
//   2) links 即时对账：本轮变化 issue ∪ 其旧关联邻居；
//   3) 删除审计：X-Total 计数对账优先（净删除不可能则跳过），轮转 detail 探测（404 即移除）；
//      平台不给总数（GitHub）时增量轮不做审计，删除交给兜底轮；
//   4) 兜底：每 fullEvery 轮做一次全量对账（一增一删等量边界由它覆盖，A8/K9）。
//      多页逐页核验。第 1 页 304 加总数不变不能排除后页发生等量替换。
// 每轮实际请求计数与写盘次数写入 synclog，作为增量与单轮一次落盘的证明。
import { deriveIssue } from "./model.ts";
import type { RawGitLabIssue, CommonIssue } from "./model.ts";
import { ApiError, errors } from "./errors.ts";
import type { PlatformClient } from "./client.ts";
import type { ProjectStore } from "./store.ts";
import type { SyncChanges } from "../../shared/types.ts";
import type { FileLogger } from "./logger.ts";
import { noteRoundUpstream, withUpstreamScope } from "./outlet.ts";
import type { UpstreamScope } from "./outlet.ts";

export interface RoundRequests {
  list: number;
  links: number;
  detail: number;
  notes: number;
  count?: number;
  notModified?: boolean;
  countReconciled?: boolean;
  /** 本轮经出口实际发出的上游请求数（含 304）。 */
  upstream?: number;
}

export interface RoundInfo {
  projectId: string;
  requests: number;
  conditionalHits: number;
  writeCount: number;
  at: string;
}

export interface SyncRoundResult {
  ok: true;
  revision: number;
  lastSuccessAt: string | null;
  changes: SyncChanges & { linksAdded: [number, number][]; linksRemoved: [number, number][] };
  requests: RoundRequests;
  full: boolean;
  summary: { total: number; open: number; closed: number; maps: number; changeCount: number };
}

export class SyncEngine {
  client: PlatformClient | null;
  syncLog: SyncLog;
  auditBatchSize: number;
  fullEvery: number;
  inflight: Map<ProjectStore, Promise<SyncRoundResult>>;
  /** 最近一轮的请求/写盘观测（诊断 io.* 与 upstream.* 读取）。 */
  lastRoundInfo: RoundInfo | null;
  logger: FileLogger | null = null;

  constructor({
    client,
    syncLog,
    auditBatchSize = 25,
    fullEvery = 10,
  }: {
    client: PlatformClient | null;
    syncLog: SyncLog;
    auditBatchSize?: number;
    fullEvery?: number;
  }) {
    this.client = client;
    this.syncLog = syncLog;
    this.auditBatchSize = auditBatchSize;
    this.fullEvery = Math.max(1, fullEvery);
    this.inflight = new Map();
    this.lastRoundInfo = null;
  }

  /** 同项目一轮 inflight：并发调用拿到同一个结果（调用方据 revision 去重广播）。 */
  sync(
    projectId: string,
    store: ProjectStore,
    { reason = "auto" }: { reason?: string } = {},
  ): Promise<SyncRoundResult> {
    const existing = this.inflight.get(store);
    if (existing) return existing;
    const promise = this.round(projectId, store, reason).finally(() =>
      this.inflight.delete(store),
    );
    this.inflight.set(store, promise);
    return promise;
  }

  async round(projectId: string, store: ProjectStore, reason: string): Promise<SyncRoundResult> {
    return withUpstreamScope(projectId, (scope) =>
      this.roundInScope(projectId, store, reason, scope).finally(() => noteRoundUpstream(scope)),
    );
  }

  private async roundInScope(
    projectId: string,
    published: ProjectStore,
    reason: string,
    scope: UpstreamScope,
  ): Promise<SyncRoundResult> {
    const startedAt = Date.now();
    const requests: RoundRequests = { list: 0, links: 0, detail: 0, notes: 0 };
    published.roundWriteCount = 0;
    const store = published.fork();
    const changes: SyncChanges & {
      linksAdded: [number, number][];
      linksRemoved: [number, number][];
    } = {
      added: [],
      updated: [],
      removed: [],
      stateChanges: [],
      linksAdded: [],
      linksRemoved: [],
    };
    const since = store.data.watermark ?? store.lastSuccessAt;
    scope.listValidators = published.validatedListTags();
    const roundNumber = store.data.syncCount + 1;
    // 上次全量未提交时，增量窗口无法补查遗漏的删除。
    const full = !since || reason === "full" || store.data.retryFull === true ||
      roundNumber % this.fullEvery === 0;
    const client = this.client!;
    const canCount = typeof client.countIssues === "function";
    const auditedLinks = new Map<number, string | undefined>();

    try {
      let raws: (RawGitLabIssue | CommonIssue)[];
      let notModified = false;
      if (full) {
        // 两次枚举（条件试探 + 无条件全量）的页数累加；GitLab 逐页回调页号，GitHub 结束时回调总页数。
        let listBase = 0;
        const onPage = (n: number) => (requests.list = listBase + n);
        // 有总数可对账的平台先试第 1 页条件请求；否则直接无条件全量（删除对账必须看到全部页）。
        let result = await client.enumerateAllIssues(projectId, onPage, { conditional: canCount });
        if (result.notModified) {
          let total = result.xTotal ?? null;
          if (total == null && canCount) {
            total = await client.countIssues!(projectId);
            requests.count = (requests.count ?? 0) + 1;
          }
          if (total != null && total === store.issueCount) {
            notModified = true;
            requests.countReconciled = true;
            result = { notModified: true, issues: [], xTotal: total };
          } else {
            listBase = requests.list;
            result = await client.enumerateAllIssues(projectId, onPage, { conditional: false });
          }
        }
        raws = result.issues ?? [];
      } else {
        const result = await client.enumerateIssuesSince(
          projectId,
          since!,
          (n) => (requests.list = n),
        );
        notModified = result.notModified === true;
        raws = (result.issues ?? []).filter((raw) => !since || raw.updated_at >= since);
      }
      if (notModified) requests.notModified = true;

      for (const raw of raws) {
        const entry = deriveIssue(raw);
        const result = store.upsertIssue(entry);
        if (result) {
          if (result.kind === "added") changes.added.push(entry.iid);
          else {
            changes.updated.push(entry.iid);
            if (result.prev && result.prev.state !== entry.state) {
              changes.stateChanges.push({
                iid: entry.iid,
                from: result.prev.state,
                to: entry.state,
              });
            }
          }
        }
      }

      if (full && !notModified) {
        const present = new Set(raws.map((raw) => raw.iid));
        for (const iid of store.retainAll(present)) changes.removed.push(iid);
      }

      if (full) {
        // 关系可独立于 updated_at 变化。全量轮按上次检查时间轮转已读取的关系，冷启动仍按需加载。
        const cached = store.issues()
          .filter(issue => issue.linksFetchedAtKey)
          .sort((a, b) => (a.linksCheckedAt ?? "").localeCompare(b.linksCheckedAt ?? ""))
          .slice(0, this.auditBatchSize);
        for (const { iid, linksCheckedAt } of cached) {
          auditedLinks.set(iid, linksCheckedAt);
          await this.reconcileLinks(projectId, store, iid, requests, changes);
        }
      } else {
        // 增量轮即时对账：变化 issue ∪ 旧邻居 ∪ 原生父子差集。
        const neighborsBefore = new Map<number, number[]>();
        for (const iid of [...changes.added, ...changes.updated]) {
          neighborsBefore.set(iid, store.relatesNeighbors(iid));
        }
        const queue = [...new Set(neighborsBefore.keys())];
        const seen = new Set(queue);
        for (const [iid, neighbors] of neighborsBefore) {
          for (const n of neighbors) {
            if (!seen.has(n)) {
              seen.add(n);
              queue.push(n);
            }
          }
        }
        while (queue.length) {
          const iid = queue.shift()!;
          const followUps = await this.reconcileLinks(projectId, store, iid, requests, changes);
          for (const n of followUps ?? []) {
            if (!seen.has(n)) {
              seen.add(n);
              queue.push(n);
            }
          }
        }
      }

      // 删除审计（轮转探测；404 → 移除）。跳过条件：
      //   1) 条件请求 304：本轮 1 次请求收工（A1 确定性门禁；老 issue 的删除由全量兜底轮覆盖 A8/K9）；
      //   2) 全量轮：retainAll 已完成删除对账；
      //   3) 计数对账（A7）：per_page=1 读 X-Total，总数 ≥ 本地条数 → 净删除不可能；
      //   4) 平台不给总数（GitHub）：不做逐条探测（25 条 detail × 4 个关系端点远超稳态预算），删除交给兜底轮。
      let auditTargets: number[] = [];
      if (!notModified && !full && canCount) {
        // 增量列表的 X-Total 是 updated_after 过滤后的条数，不是项目总数，必须单独计数。
        const upstreamTotal = await client.countIssues!(projectId);
        requests.count = (requests.count ?? 0) + 1;
        if (upstreamTotal != null && upstreamTotal >= store.issueCount) {
          requests.countReconciled = true;
        } else {
          auditTargets = store.nextAuditBatch(this.auditBatchSize);
        }
      }
      for (const iid of auditTargets) {
        if (!store.issue(iid)) continue;
        let raw;
        requests.detail += 1;
        try {
          raw = await client.getIssue(projectId, iid);
        } catch (error) {
          if (!(error instanceof ApiError && error.code === "NOT_FOUND")) throw error;
          store.removeIssue(iid);
          changes.removed.push(iid);
          continue;
        }
        if ("notModified" in raw) continue;
        if (raw.iid !== iid) throw errors.upstreamUnavailable("审计返回的事项编号不匹配");
        const entry = deriveIssue(raw);
        const prev = store.issue(iid);
        const result = store.upsertIssue(entry);
        await this.reconcileLinks(projectId, store, iid, requests, changes);
        if (result?.kind === "updated") {
          changes.updated.push(iid);
          if (prev && prev.state !== entry.state)
            changes.stateChanges.push({ iid, from: prev.state, to: entry.state });
        }
      }

      let watermark = since;
      for (const raw of raws) if (raw.updated_at > (watermark ?? "")) watermark = raw.updated_at;
      store.bumpSuccess(watermark);
      store.data.listValidators = requests.list === 1 || notModified ? scope.listValidators : {};
      published.commit(store);
      const summary = this.summarize(store, changes);
      requests.upstream = scope.requests;
      this.syncLog.append(projectId, {
        at: new Date().toISOString(),
        reason,
        full,
        durationMs: Date.now() - startedAt,
        requests,
        added: changes.added.length,
        updated: changes.updated.length,
        removed: changes.removed.length,
        linksAdded: changes.linksAdded.length,
        linksRemoved: changes.linksRemoved.length,
        revision: store.revision,
        watermark,
        writeCount: published.roundWriteCount,
        upstreamRequests: scope.requests,
        conditionalHits: scope.conditionalHits,
        changes: {
          added: [...new Set(changes.added)],
          updated: [...new Set(changes.updated)],
          removed: changes.removed,
        },
      });
      this.lastRoundInfo = {
        projectId,
        requests: scope.requests,
        conditionalHits: scope.conditionalHits,
        writeCount: published.roundWriteCount,
        at: new Date().toISOString(),
      };
      this.logger?.info(
        "sync",
        `project=${projectId} round=${store.data.syncCount} reason=${reason} full=${full} requests=${scope.requests} conditional=${scope.conditionalHits} writes=${published.roundWriteCount} changed=${summary.changeCount} durationMs=${Date.now() - startedAt}`,
      );
      return {
        ok: true,
        revision: store.revision,
        lastSuccessAt: store.lastSuccessAt,
        changes,
        requests,
        full,
        summary,
      };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw error;
      if (error instanceof ApiError && error.code === "NOT_FOUND")
        error = errors.upstreamUnavailable("事项的关联资源不可用");
      const code = error instanceof ApiError ? error.code : "UPSTREAM_UNAVAILABLE";
      const state =
        error instanceof ApiError && [403, 404].includes(error.status) ? "forbidden" : "offline";
      const failure = published.fork();
      for (const [iid, checkedAt] of auditedLinks) {
        const entry = failure.issue(iid);
        if (!entry || entry.linksCheckedAt !== checkedAt) continue;
        entry.linksCheckedAt = new Date().toISOString();
        entry.linksError = { code, message: (error as Error).message };
      }
      delete failure.data.listValidators;
      if (full) failure.data.retryFull = true;
      failure.markFailure(code, (error as Error).message ?? String(error), state);
      published.commit(failure);
      requests.upstream = scope.requests;
      this.syncLog.append(projectId, {
        at: new Date().toISOString(),
        reason,
        full,
        durationMs: Date.now() - startedAt,
        requests,
        failed: code,
      });
      const detail =
        error instanceof ApiError ? error.message : ((error as Error)?.stack ?? String(error));
      this.logger?.[error instanceof ApiError ? "warn" : "error"](
        "sync",
        `project=${projectId} reason=${reason} failed code=${code} requests=${scope.requests}: ${detail}`,
      );
      throw error;
    }
  }

  /** 对账一个 issue 的关系；返回需要跟进对账的本仓库 issue 编号（原生父子差集）。 */
  async reconcileLinks(
    projectId: string,
    store: ProjectStore,
    iid: number,
    requests: RoundRequests,
    changes: Partial<SyncChanges> | null,
  ): Promise<number[]> {
    const current = store.issue(iid);
    if (!current) return [];
    const relations = await this.client!.getRelations(projectId, iid);
    requests.links += 1;
    current.linksCheckedAt = new Date().toISOString();
    current.linksError = null;
    // 条件命中：links 与本地一致 → 同样落缓存键（否则 304 命中的节点永远 stale，
    // 快照优先队列会把它们无限重排队——「无差异」也是一次有效验证）。
    if (relations.notModified === true) {
      const fresh304 = store.issue(iid);
      fresh304!.linksFetchedAtKey = fresh304!.updatedAt;
      return [];
    }
    const nativeLinks =
      this.client!.platform === "github"
        ? [
            ...relations.blockedBy.map((n): { iid: number; linkType: string } => ({
              iid: n,
              linkType: "blocked_by",
            })),
            ...relations.blocking.map((n): { iid: number; linkType: string } => ({
              iid: n,
              linkType: "blocks",
            })),
          ]
        : (relations.typed ?? []);
    const external = relations.external ?? [];
    const parent = relations.parent ? relations.parent.number : null;
    const children = relations.children ?? [];
    const prevChildren = current.nativeChildren ?? [];
    const prevParent = current.nativeParent ?? null;
    if (
      JSON.stringify(current.nativeLinks ?? []) !== JSON.stringify(nativeLinks) ||
      JSON.stringify(current.externalLinks ?? []) !== JSON.stringify(external) ||
      (current.nativeParent ?? null) !== parent ||
      JSON.stringify(prevChildren) !== JSON.stringify(children)
    ) {
      changes?.updated?.push(iid);
    }
    current.nativeLinks = nativeLinks;
    current.externalLinks = external;
    current.nativeParent = parent;
    current.nativeChildren = children;
    const relates = relations.relates ?? [];
    const oldNeighbors = store.relatesNeighbors(iid);
    for (const n of oldNeighbors) {
      if (!relates.includes(n) && store.removeRelatesPair(iid, n))
        changes?.linksRemoved?.push([iid, n].sort((a, b) => a - b) as [number, number]);
    }
    for (const n of relates) {
      if (!oldNeighbors.includes(n) && store.addRelatesPair(iid, n))
        changes?.linksAdded?.push([iid, n].sort((a, b) => a - b) as [number, number]);
    }
    const fresh = store.issue(iid);
    fresh!.linksFetchedAtKey = fresh!.updatedAt;
    // 原生父子差集：新增/消失的子项需要跟进对账其父侧缓存；父变化时新旧父也要跟进，保证双向一致。
    const followUps: number[] = [];
    for (const n of children) if (!prevChildren.includes(n)) followUps.push(n);
    for (const n of prevChildren) if (!children.includes(n)) followUps.push(n);
    if (parent !== prevParent) {
      if (parent != null) followUps.push(parent);
      if (prevParent != null) followUps.push(prevParent);
    }
    return followUps.filter((n) => store.issue(n));
  }

  /** 调用方按过期状态或用户显式刷新选择目标。关联可独立于 Issue 时间戳变化。 */
  async ensureLinksForScope(
    projectId: string,
    store: ProjectStore,
    iids: number[],
    requests: RoundRequests = { list: 0, links: 0, detail: 0, notes: 0 },
  ): Promise<void> {
    const pending = iids.filter((iid) => store.issue(iid));
    if (!pending.length) return;
    await withUpstreamScope(projectId, async (scope) => {
      store.roundWriteCount = 0;
      const draft = store.fork();
      const CONCURRENCY = 6;
      let next = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, pending.length) }, async () => {
        for (;;) {
          const index = next++;
          if (index >= pending.length) return;
          await this.reconcileLinks(projectId, draft, pending[index], requests, {
            linksAdded: [],
            linksRemoved: [],
          });
        }
      });
      await Promise.all(workers);
      draft.data.revision++;
      store.commit(draft);
      this.lastRoundInfo = {
        projectId,
        requests: scope.requests,
        conditionalHits: scope.conditionalHits,
        writeCount: store.roundWriteCount,
        at: new Date().toISOString(),
      };
    });
  }

  summarize(
    store: ProjectStore,
    changes: SyncChanges,
  ): { total: number; open: number; closed: number; maps: number; changeCount: number } {
    const issues = store.issues();
    const open = issues.filter((i) => i.state === "opened").length;
    return {
      total: issues.length,
      open,
      closed: issues.length - open,
      maps: issues.filter((i) => i.labels.includes("wayfinder:map")).length,
      changeCount:
        changes.added.length +
        changes.updated.length +
        changes.removed.length +
        changes.linksAdded.length +
        changes.linksRemoved.length,
    };
  }
}

/** synclog 条目（落盘形状）。 */
export interface SynclogEntry {
  projectId: string;
  at?: string;
  reason?: string;
  full?: boolean;
  durationMs?: number;
  requests?: RoundRequests;
  added?: number;
  updated?: number;
  removed?: number;
  linksAdded?: number;
  linksRemoved?: number;
  revision?: number;
  watermark?: string | null;
  failed?: string;
  writeCount?: number;
  upstreamRequests?: number;
  conditionalHits?: number;
  changes?: { added: number[]; updated: number[]; removed: number[] };
  [key: string]: unknown;
}

/** synclog：每项目最近 N 轮请求证据，落盘于后端数据目录。 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

export class SyncLog {
  file: string;
  limit: number;
  entries: SynclogEntry[];

  constructor(dataDir: string, limit = 200) {
    this.file = join(dataDir, "synclog.json");
    this.limit = limit;
    this.entries = [];
    try {
      if (existsSync(this.file))
        this.entries = JSON.parse(readFileSync(this.file, "utf8")) as SynclogEntry[];
    } catch {
      this.entries = [];
    }
  }

  append(projectId: string, entry: Record<string, unknown>): void {
    this.entries.push({ projectId, ...entry });
    if (this.entries.length > this.limit) this.entries = this.entries.slice(-this.limit);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.entries, null, 1), "utf8");
  }
}
