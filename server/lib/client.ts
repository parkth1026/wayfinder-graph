// 平台客户端工厂：GitLab 与 GitHub 归一到同一接口（枚举/详情/评论/关系/发现/身份）。
// token 每次调用时从凭据管理器取（仅内存）；上游收口（令牌桶/条件请求）经 outlet 进程级上下文生效。
import {
  enumerateAllIssues as glabEnumerateAll,
  enumerateIssuesSince as glabEnumerateSince,
  getIssue as glabGetIssue,
  getIssueLinks as glabGetIssueLinks,
  getNotes as glabGetNotes,
  getProject as glabGetProject,
  getCurrentUser as glabGetUser,
  enumerateMemberProjects,
  countIssues as glabCountIssues,
  NOT_MODIFIED_LIST,
} from "./gitlab.ts";
import type {
  GitLabProject,
  GitLabNote,
  GitLabUser,
  RawGitLabIssue,
  GitLabProjectListEntry as GitLabProjectListEntryLike,
} from "./gitlab.ts";
import {
  enumerateAllIssues as ghEnumerateAll,
  enumerateIssuesSince as ghEnumerateSince,
  getIssue as ghGetIssue,
  getComments as ghGetComments,
  getRepo as ghGetRepo,
  getRelations as ghGetRelations,
  getCurrentUser as ghGetUser,
  listParticipatingRepos,
} from "./github.ts";
import type { GitHubRepo, GitHubRelations, GitHubUser } from "./github.ts";
import { deriveLinks } from "./model.ts";
import type { CommonIssue, RawLink } from "./model.ts";
import { errors } from "./errors.ts";
import type { Platform, DiscoveryItem } from "../../shared/types.ts";
import { USER_AGENT } from "./product.ts";
import { upstreamFetch, withUpstreamScope } from "./outlet.ts";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

export type { GitLabProject } from "./gitlab.ts";
export type { GitHubRepo } from "./github.ts";

/** 归一后的关系视图（GitHub 原生字段为主，GitLab links 派生填充）。 */
export interface PlatformRelations {
  parent: GitHubRelations["parent"];
  children: number[];
  blockedBy: number[];
  blocking: number[];
  external: import("./model.ts").ExternalLink[];
  notModified?: boolean;
  relates?: number[];
  typed?: { iid: number; linkType: string }[];
}

export interface DiscoveryCacheInfo {
  state: "cold" | "fresh" | "stale";
  fetchedAt: string | null;
  revalidating?: boolean;
}

export interface DiscoveryProgress {
  state: "scanning";
  pagesDone: number;
  totalPages: number | null;
  found: number;
  startedAt: number;
}

export interface DiscoveryResult {
  scope: string;
  items: DiscoveryItem[];
  nextCursor: string | null;
  discoveryState: "complete" | "loading";
  cache?: DiscoveryCacheInfo;
}

export type IssueAccessStatus =
  | "unchecked"
  | "readable"
  | "denied"
  | "disabled"
  | "unavailable-or-unknown"
  | "unknown";

export interface EnumerateOutcome {
  notModified: boolean;
  issues: (RawGitLabIssue | CommonIssue)[];
  xTotal?: number | null;
}

export function normalizeNotes(raw: GitLabNote[]) {
  return raw.filter(note => !note.system && note.body != null).map(note => ({
    id: note.id == null ? undefined : String(note.id),
    author: note.author?.username ?? "",
    createdAt: note.created_at,
    updatedAt: note.updated_at ?? null,
    body: note.body ?? "",
  }));
}

export interface PlatformClient {
  readonly platform: Platform;
  readonly apiBase: string;
  enumerateAllIssues(
    projectId: string,
    onPage?: (page: number) => void,
    opts?: { conditional?: boolean },
  ): Promise<EnumerateOutcome>;
  enumerateIssuesSince(
    projectId: string,
    since: string,
    onPage?: (page: number) => void,
  ): Promise<EnumerateOutcome>;
  getIssue(
    projectId: string,
    iid: number,
  ): Promise<RawGitLabIssue | CommonIssue | { notModified: true }>;
  getNotes(projectId: string, iid: number): Promise<GitLabNote[]>;
  getProject(
    idOrPath: string | number,
    opts?: { fresh?: boolean },
  ): Promise<GitLabProject | GitHubRepo | { notModified: true }>;
  getCurrentUser(tokenOverride?: string): Promise<GitLabUser | GitHubUser>;
  getRelations(projectId: string, iid: number): Promise<PlatformRelations>;
  discoverProjects(query: string, options?: { signal?: AbortSignal }): Promise<DiscoveryResult>;
  checkIssueAccess(projectId: string): Promise<{ status: IssueAccessStatus }>;
  /** 计数对账（A7）：廉价读取上游条目总数；不可观测的平台返回 null。 */
  countIssues?(projectId: string): Promise<number | null>;
  /** 冷态项目发现的扫描进度（不支持的平台缺省）。 */
  discoveryProgress?(): DiscoveryProgress | null;
}

/** 发现缓存（SWR）：空列表同样缓存（B4）；命中缓存纯本地过滤（B2）；
 * 超过 TTL 先交旧列表、后台带条件请求复验（B3）。
 * 加固（D1/D2）：文件带 version 与 item 形状校验（不符按无缓存重建，不报错不清其它数据）；
 * 写路径统一 tmp+rename 原子写；命中闸门=当前已验证身份与缓存身份一致（防同槽换账号读到旧账号列表）。 */
class DiscoveryCache {
  private file: string;
  private identityOf: () => { id: number | string } | null;
  private loaded = false;
  private items: DiscoveryItem[] = [];
  private fetchedAt: string | null = null;
  private identityId: string | null = null;
  private revalidating = false;

  constructor(file: string, identityOf: () => { id: number | string } | null = () => null) {
    this.file = file;
    this.identityOf = identityOf;
  }

  /** item 形状校验：字段类型齐全才算合法（旧形状/损坏文件按无缓存重建）。 */
  private static validItem(item: unknown): item is DiscoveryItem {
    if (typeof item !== "object" || item == null) return false;
    const p = item as Partial<DiscoveryItem>;
    return (
      (typeof p.id === "string" || typeof p.id === "number") &&
      typeof p.pathWithNamespace === "string" &&
      typeof p.name === "string"
    );
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, "utf8")) as {
          version?: number;
          items?: unknown[];
          fetchedAt?: string | null;
          identityId?: string | null;
        };
        // version 或形状不符 → 按无缓存重建（不抛错、不影响同目录其它数据）。
        if (
          raw.version === DISCOVERY_CACHE_VERSION &&
          Array.isArray(raw.items) &&
          raw.items.every(DiscoveryCache.validItem)
        ) {
          this.items = raw.items as DiscoveryItem[];
          this.fetchedAt = raw.fetchedAt ?? null;
          this.identityId = raw.identityId ?? null;
        }
      }
    } catch {
      this.items = [];
      this.fetchedAt = null;
      this.identityId = null;
    }
  }

  /** 身份闸门（D2）：目录内缓存归属的已验证身份与当前身份不一致时视同无缓存。 */
  private identityMatches(): boolean {
    const current = this.identityOf();
    if (!current) return true; // 身份未定（理论上不会到达：路由等 authReady）
    return this.identityId == null || this.identityId === String(current.id);
  }

  get has(): boolean {
    this.load();
    return this.fetchedAt != null && this.identityMatches();
  }

  get ageMs(): number {
    this.load();
    return this.fetchedAt && this.identityMatches()
      ? Date.now() - Date.parse(this.fetchedAt)
      : Infinity;
  }

  snapshot(state: "fresh" | "stale"): DiscoveryCacheInfo {
    this.load();
    return { state, fetchedAt: this.fetchedAt, revalidating: this.revalidating };
  }

  filter(needle: string): DiscoveryItem[] {
    this.load();
    if (!this.identityMatches()) return [];
    if (!needle) return this.items;
    const n = needle.toLowerCase();
    return this.items.filter(
      (p) => p.pathWithNamespace.toLowerCase().includes(n) || p.name.toLowerCase().includes(n),
    );
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify(
          {
            version: DISCOVERY_CACHE_VERSION,
            items: this.items,
            fetchedAt: this.fetchedAt,
            identityId: this.identityId,
          },
          null,
          1,
        ),
        "utf8",
      );
      renameSync(tmp, this.file);
    } catch {}
  }

  fresh(items: DiscoveryItem[]): void {
    this.load();
    this.items = items;
    this.fetchedAt = new Date().toISOString();
    const current = this.identityOf();
    this.identityId = current ? String(current.id) : this.identityId;
    this.revalidating = false;
    this.write();
  }

  touch(): void {
    this.load();
    this.fetchedAt = new Date().toISOString();
    this.revalidating = false;
    this.write();
  }

  beginRevalidate(): boolean {
    if (this.revalidating) return false;
    this.revalidating = true;
    return true;
  }

  endRevalidate(): void {
    this.revalidating = false;
  }
}

const DISCOVERY_CACHE_VERSION = 2;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
/** 展示口径的新鲜阈值（与 SWR 的 TTL 同源定义：fresh < 60s < TTL 触发复验）。 */
const DISCOVERY_FRESH_MS = 60 * 1000;

class GitLabClient implements PlatformClient {
  readonly platform = "gitlab" as const;
  readonly apiBase: string;
  private readonly getToken: () => Promise<string>;
  private readonly discovery: DiscoveryCache;
  /** 冷态成员项目扫描进度（mock ⑧：第 N / M 页 · 已发现 K 个）；不在扫描时为 null。 */
  progress: DiscoveryProgress | null = null;

  discoveryProgress(): DiscoveryProgress | null {
    return this.progress;
  }

  constructor({
    apiBase,
    getToken,
    cacheFile,
    getIdentity,
  }: {
    apiBase: string;
    getToken: () => Promise<string>;
    cacheFile: string;
    getIdentity?: () => { id: number | string } | null;
  }) {
    this.apiBase = apiBase;
    this.getToken = getToken;
    this.discovery = new DiscoveryCache(cacheFile, getIdentity ?? (() => null));
  }

  async enumerateAllIssues(
    projectId: string,
    onPage: (page: number) => void = () => {},
    opts: { conditional?: boolean } = {},
  ): Promise<EnumerateOutcome> {
    const token = await this.getToken();
    return glabEnumerateAll(this.apiBase, token, projectId, onPage, opts);
  }

  async enumerateIssuesSince(
    projectId: string,
    since: string,
    onPage: (page: number) => void = () => {},
  ): Promise<EnumerateOutcome> {
    const token = await this.getToken();
    return glabEnumerateSince(this.apiBase, token, projectId, since, onPage);
  }

  async getIssue(projectId: string, iid: number): Promise<RawGitLabIssue | { notModified: true }> {
    return glabGetIssue(this.apiBase, await this.getToken(), projectId, iid);
  }

  async getNotes(projectId: string, iid: number): Promise<GitLabNote[]> {
    return glabGetNotes(this.apiBase, await this.getToken(), projectId, iid);
  }

  async getProject(
    idOrPath: string | number,
    opts: { fresh?: boolean } = {},
  ): Promise<GitLabProject | { notModified: true }> {
    return glabGetProject(this.apiBase, await this.getToken(), idOrPath, opts);
  }

  async getCurrentUser(tokenOverride?: string): Promise<GitLabUser> {
    return glabGetUser(this.apiBase, tokenOverride ?? (await this.getToken()));
  }

  async getRelations(projectId: string, iid: number): Promise<PlatformRelations> {
    const links = await glabGetIssueLinks(this.apiBase, await this.getToken(), projectId, iid);
    if (!Array.isArray(links))
      return {
        parent: null,
        children: [],
        blockedBy: [],
        blocking: [],
        external: [],
        notModified: true,
      };
    const { relates, typed, external } = deriveLinks(links as RawLink[], iid, projectId);
    return { parent: null, children: [], blockedBy: [], blocking: [], relates, typed, external };
  }

  /** 成员项目发现：缓存 + 并行分页 + SWR。冷态阻塞完整枚举；命中缓存先交旧列表。 */
  async discoverProjects(
    query: string,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<DiscoveryResult> {
    void signal;
    const token = await this.getToken();
    const needle = (query ?? "").trim().toLowerCase();
    if (!this.discovery.has) {
      const startedAt = Date.now();
      this.progress = { state: "scanning", pagesDone: 0, totalPages: null, found: 0, startedAt };
      let entries: Awaited<ReturnType<typeof enumerateMemberProjects>>;
      try {
        entries = await enumerateMemberProjects(this.apiBase, token, (p) => {
          this.progress = { state: "scanning", ...p, startedAt };
        });
      } finally {
        this.progress = null;
      }
      if (entries === NOT_MODIFIED_LIST || !Array.isArray(entries)) {
        // 不会发生：无缓存时无条件请求；防御式兜底为空集。
        this.discovery.fresh([]);
      } else {
        this.discovery.fresh(
          entries.map((p) => ({
            id: String(p.id),
            name: p.name ?? p.path ?? String(p.id),
            pathWithNamespace: p.path_with_namespace ?? "",
            membership: true,
            issueAccess: "unchecked" as const,
          })),
        );
      }
      return {
        scope: "membership",
        items: this.discovery.filter(needle),
        nextCursor: null,
        discoveryState: "complete",
        cache: this.discovery.snapshot("fresh"),
      };
    }
    if (this.discovery.ageMs > DISCOVERY_TTL_MS && this.discovery.beginRevalidate()) {
      // SWR：立即返回旧列表，后台复验（条件请求命中 304 → 只刷新时间戳）。
      // 复验属 background 配额类（C1）——虽然从这里调用的路由在 interactive scope 内，
      // 后台复验必须显式换类，防止继承调用方的 interactive 分类。
      void withUpstreamScope(
        null,
        async () => {
          try {
            const entries = await enumerateMemberProjects(this.apiBase, await this.getToken());
            if (entries === NOT_MODIFIED_LIST) this.discovery.touch();
            else
              this.discovery.fresh(
                (entries as GitLabProjectListEntryLike[]).map((p) => ({
                  id: String(p.id),
                  name: p.name ?? p.path ?? String(p.id),
                  pathWithNamespace: p.path_with_namespace ?? "",
                  membership: true,
                  issueAccess: "unchecked" as const,
                })),
              );
          } catch {
            this.discovery.endRevalidate();
          }
        },
        { quotaClass: "background" },
      );
      return {
        scope: "membership",
        items: this.discovery.filter(needle),
        nextCursor: null,
        discoveryState: "complete",
        cache: this.discovery.snapshot("stale"),
      };
    }
    return {
      scope: "membership",
      items: this.discovery.filter(needle),
      nextCursor: null,
      discoveryState: "complete",
      cache: this.discovery.snapshot(this.discovery.ageMs > DISCOVERY_FRESH_MS ? "stale" : "fresh"),
    };
  }

  async countIssues(projectId: string): Promise<number | null> {
    return glabCountIssues(this.apiBase, await this.getToken(), projectId);
  }

  /** Issue 读取权限独立核验：与 membership 分开表达。 */
  async checkIssueAccess(projectId: string): Promise<{ status: IssueAccessStatus }> {
    const token = await this.getToken();
    let response: Response;
    try {
      // 经出口收口：令牌桶、Retry-After 下限与请求计数对这条路径同样生效。
      const result = await upstreamFetch(
        `${this.apiBase}projects/${projectId}/issues?per_page=1`,
        {
          headers: { "PRIVATE-TOKEN": token, Accept: "application/json", "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(20000),
          redirect: "error",
        },
        { conditional: false },
      );
      response = result.response!;
    } catch (cause) {
      if ((cause as { outletRetryAfter?: boolean })?.outletRetryAfter)
        throw errors.rateLimited(null);
      return { status: "unknown" };
    }
    if (response.status === 429) throw errors.rateLimited(null);
    if (response.ok) return { status: "readable" };
    const body = await response.text().catch(() => "");
    if (response.status === 403 && /disabled|not enabled/i.test(body))
      return { status: "disabled" };
    if (response.status === 403) return { status: "denied" };
    if (response.status === 404) return { status: "unavailable-or-unknown" };
    return { status: "unknown" };
  }
}

class GitHubClient implements PlatformClient {
  readonly platform = "github" as const;
  readonly apiBase: string;
  private readonly getToken: () => Promise<string>;
  private readonly discovery: DiscoveryCache;
  // 参与集合缓存：一次全量枚举 + 条件刷新；供发现与成员判定共用。
  private participating: GitHubRepo[] | null = null;
  private participatingAt: string | null = null;
  private participatingInflight: Promise<GitHubRepo[]> | null = null;

  constructor({
    apiBase,
    getToken,
    cacheFile,
    getIdentity,
  }: {
    apiBase: string;
    getToken: () => Promise<string>;
    cacheFile: string;
    getIdentity?: () => { id: number | string } | null;
  }) {
    this.apiBase = apiBase;
    this.getToken = getToken;
    this.discovery = new DiscoveryCache(cacheFile, getIdentity ?? (() => null));
  }

  async enumerateAllIssues(
    projectId: string,
    onPage: (page: number) => void = () => {},
    opts: { conditional?: boolean } = {},
  ): Promise<EnumerateOutcome> {
    const token = await this.getToken();
    return ghEnumerateAll(this.apiBase, token, projectId, onPage, opts);
  }

  async enumerateIssuesSince(
    projectId: string,
    since: string,
    onPage: (page: number) => void = () => {},
  ): Promise<EnumerateOutcome> {
    const token = await this.getToken();
    // 304 必须透传：吞掉它会让空闲轮落入删除审计（25 次 detail + 每条 4 个关系端点，A2 现状 126 次）。
    const result = await ghEnumerateSince(this.apiBase, token, projectId, since, onPage);
    return { notModified: result.notModified, issues: result.issues };
  }

  async getIssue(projectId: string, iid: number): Promise<CommonIssue> {
    return ghGetIssue(this.apiBase, await this.getToken(), projectId, iid);
  }

  async getNotes(projectId: string, iid: number): Promise<GitLabNote[]> {
    return ghGetComments(this.apiBase, await this.getToken(), projectId, iid);
  }

  async getProject(idOrPath: string | number): Promise<GitHubRepo> {
    return ghGetRepo(this.apiBase, await this.getToken(), idOrPath);
  }

  async getCurrentUser(tokenOverride?: string): Promise<GitHubUser> {
    return ghGetUser(this.apiBase, tokenOverride ?? (await this.getToken()));
  }

  async getRelations(projectId: string, iid: number): Promise<PlatformRelations> {
    // 同仓库判定：参与集合里有 full_name 时给出本仓库 repository_url，兼容 /repos 与 /repositories 两种寻址。
    let selfRepoUrl: string | undefined;
    try {
      const repos = await this.loadParticipating();
      const repo = repos.find((r) => String(r.id) === String(projectId));
      if (repo) selfRepoUrl = `${this.apiBase}repos/${repo.full_name}`;
    } catch {
      /* 参与集合不可得时退回 /repositories/{id} 形式判定 */
    }
    const rel = await ghGetRelations(this.apiBase, await this.getToken(), projectId, iid, {
      selfRepoUrl,
    });
    return { ...rel, relates: [], typed: [] };
  }

  /** 参与集合加载：失败不留在 inflight（下一次调用重试，不毒化进程）；
   * force 用于失权重验钩子（仓库不在缓存集合时强制刷新一次再判定）。 */
  async loadParticipating({ force = false }: { force?: boolean } = {}): Promise<GitHubRepo[]> {
    if (!force && this.participating) return this.participating;
    if (this.participatingInflight) return this.participatingInflight;
    const attempt = (async () => {
      const token = await this.getToken();
      const { repos } = await listParticipatingRepos(this.apiBase, token);
      this.participating = repos;
      this.participatingAt = new Date().toISOString();
      return repos;
    })();
    this.participatingInflight = attempt;
    try {
      return await attempt;
    } finally {
      if (this.participatingInflight === attempt) this.participatingInflight = null;
    }
  }

  /** 参与仓库发现：关键词作用于完整参与集合，不做全网搜索。 */
  async discoverProjects(
    query: string,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<DiscoveryResult> {
    void signal;
    const repos = await this.loadParticipating();
    const needle = (query ?? "").trim().toLowerCase();
    const items = (
      needle ? repos.filter((r) => r.full_name.toLowerCase().includes(needle)) : repos
    ).map((r) => ({
      id: String(r.id),
      name: r.name,
      pathWithNamespace: r.full_name,
      membership: true,
      issueAccess: r.has_issues === false ? ("disabled" as const) : ("unchecked" as const),
    }));
    return {
      scope: "participating-repositories",
      items,
      nextCursor: null,
      discoveryState: "complete",
      cache: { state: "fresh", fetchedAt: this.participatingAt },
    };
  }

  async checkIssueAccess(projectId: string): Promise<{ status: IssueAccessStatus }> {
    const repos = await this.loadParticipating().catch(() => null);
    const repo = repos?.find((r) => String(r.id) === String(projectId));
    if (repo && repo.has_issues === false) return { status: "disabled" };
    const token = await this.getToken();
    let response: Response;
    try {
      const result = await upstreamFetch(
        `${this.apiBase}repositories/${projectId}/issues?per_page=1`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
          },
          signal: AbortSignal.timeout(20000),
          redirect: "error",
        },
        { conditional: false },
      );
      response = result.response!;
    } catch (cause) {
      if ((cause as { outletRetryAfter?: boolean })?.outletRetryAfter)
        throw errors.rateLimited(null);
      return { status: "unknown" };
    }
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
    )
      throw errors.rateLimited(null);
    if (response.ok) return { status: "readable" };
    if (response.status === 403) return { status: "denied" };
    if (response.status === 404) return { status: "unavailable-or-unknown" };
    return { status: "unknown" };
  }
}

export function createPlatformClient({
  platform,
  apiBase,
  getToken,
  cacheFile,
  getIdentity,
}: {
  platform: Platform;
  apiBase: string;
  getToken: () => Promise<string>;
  cacheFile: string;
  getIdentity?: () => { id: number | string } | null;
}): PlatformClient {
  if (platform === "github") return new GitHubClient({ apiBase, getToken, cacheFile, getIdentity });
  if (platform === "gitlab") return new GitLabClient({ apiBase, getToken, cacheFile, getIdentity });
  throw new Error(`unknown platform: ${platform}`);
}

/** 旧名保留：GitLab 后端等价于平台工厂的 gitlab 分支。 */
export const GitLabPlatformClient = GitLabClient;
void errors;
