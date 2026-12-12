// GitLab REST 只读客户端：分页枚举、增量(updated_after)、links、notes；失败映射为闭集错误。
// 全部请求经 outlet 收口（令牌桶/有界并发/条件请求/Retry-After 下限）；
// Issue 列表验证器只对应已提交的同一单页查询窗口。
import { classifyUpstreamFailure, errors } from "./errors.ts";
import { upstreamFetch } from "./outlet.ts";
import type { RawGitLabIssue, RawLink } from "./model.ts";
import { USER_AGENT } from "./product.ts";
import { withRetries } from "./gateway.ts";

const PER_PAGE = 100;
const MAX_PAGES = 400; // 4 万条上限；超出视为异常而非静默截断。
const DISCOVERY_CONCURRENCY = 6;

export interface GitLabNote {
  id?: number | string;
  updated_at?: string;
  body: string | null;
  system?: boolean;
  created_at: string;
  author?: { username?: string; name?: string | null } | null;
}

interface OutletOutcome {
  notModified: boolean;
  response: Response | null;
  etag: string | null;
}

async function gitlabFetch(
  url: string,
  token: string,
  signal?: AbortSignal,
  conditional = true,
  operation?: string,
): Promise<OutletOutcome> {
  let result: OutletOutcome;
  try {
    result = await upstreamFetch(
      url,
      {
        headers: { "PRIVATE-TOKEN": token, Accept: "application/json", "User-Agent": USER_AGENT },
        signal: signal ?? AbortSignal.timeout(20000),
        redirect: "error",
      },
      { conditional },
    );
  } catch (cause) {
    if ((cause as { outletRetryAfter?: boolean })?.outletRetryAfter) {
      const until = (cause as { retryAfterUntil?: number | null }).retryAfterUntil;
      throw errors.rateLimited(until ? new Date(until).toISOString() : null);
    }
    if ((cause as { outletTimeout?: boolean })?.outletTimeout) {
      throw errors.upstreamUnavailable("请求被限流器延迟过久");
    }
    if ((cause as Error | undefined)?.name === "AbortError") throw cause;
    const err = errors.upstreamUnavailable(
      (cause as NodeJS.ErrnoException | undefined)?.code === "ENOTFOUND"
        ? "域名无法解析"
        : "网络不可达",
    );
    err.cause = cause;
    throw err;
  }
  const response = result.response;
  // 304 带回响应对象（为了读列表头），它不是失败。
  if (!result.notModified && response && !response.ok) {
    if (response.status === 429) {
      // 网关已记 Retry-After 下限；这里给调用方可读的错误。
      throw errors.rateLimited(null);
    }
    const body = await response.text().catch(() => "");
    throw classifyUpstreamFailure(response.status, body, { host: new URL(url).host, operation });
  }
  return result;
}

interface JsonOutcome<T> {
  notModified: boolean;
  json?: T;
  headers?: Headers;
}

async function gitlabJson<T>(
  url: string,
  token: string,
  signal?: AbortSignal,
  conditional = true,
  operation?: string,
): Promise<JsonOutcome<T>> {
  const result = await gitlabFetch(url, token, signal, conditional, operation);
  // 304 同样带回响应头：列表的 X-Total 在 304 上仍然成立（响应体与上次相同）。
  if (result.notModified) return { notModified: true, headers: result.response?.headers };
  const json = (await result.response!.json()) as T;
  return { notModified: false, json, headers: result.response!.headers };
}

function pagePath(path: string, page: number): string {
  const joiner = path.includes("?") ? "&" : "?";
  return `${path}${joiner}page=${page}&per_page=${PER_PAGE}`;
}

export interface ListOutcome {
  notModified: boolean;
  issues: RawGitLabIssue[];
  xTotal: number | null;
}

function xTotalOf(headers: Headers | undefined): number | null {
  const raw = headers?.get("x-total");
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

class PageTraversal {
  total: number | null = null;
  private count = 0;
  private seen = new Set<string>();
  private promisedNext = false;
  private totalPages: number | null = null;

  complete<T>(batch: JsonOutcome<T[]>, page: number, key: (row: T) => string | null): boolean {
    const total = xTotalOf(batch.headers);
    if (total != null && this.total != null && total !== this.total)
      throw errors.upstreamUnavailable("枚举期间总数变化");
    this.total = total ?? this.total;
    const list = batch.json;
    if (!Array.isArray(list)) throw errors.upstreamUnavailable("无效的分页响应");
    if (this.promisedNext && !list.length) throw errors.upstreamUnavailable("GitLab 返回了空的后续页");
    for (const item of list) {
      const id = key(item);
      if (id == null) continue;
      if (this.seen.has(id)) throw errors.upstreamUnavailable("分页枚举出现重复条目");
      this.seen.add(id);
    }
    this.count += list.length;
    const next = batch.headers?.get("x-next-page");
    const pages = batch.headers?.get("x-total-pages");
    if (pages != null) {
      this.totalPages ??= Number(pages);
      if (!Number.isSafeInteger(this.totalPages) || this.totalPages < 0 || Number(pages) !== this.totalPages)
        throw errors.upstreamUnavailable("GitLab 分页总页数无效或已变化");
    }
    if (next && (next !== String(page + 1) || list.length === 0))
      throw errors.upstreamUnavailable("分页游标未前进");
    if (this.totalPages != null) {
      if ((this.totalPages === 0 && this.count) || page > Math.max(1, this.totalPages) ||
          (next && page >= this.totalPages) || (!next && page < this.totalPages && list.length < PER_PAGE))
        throw errors.upstreamUnavailable("GitLab 分页与总页数不符");
      this.promisedNext = page < this.totalPages;
      if (this.promisedNext) return false;
    } else {
      this.promisedNext = Boolean(next);
      if (next || (list.length === PER_PAGE && this.count !== this.total)) return false;
    }
    if (this.total != null && this.count !== this.total)
      throw errors.upstreamUnavailable("枚举条数与总数不符");
    return true;
  }
}

/** 全量与增量使用相同的分页检查。多页遍历必须取得每页正文。 */
export async function enumerateAllIssues(
  apiBase: string,
  token: string,
  projectId: string | number,
  onPage: (page: number) => void = () => {},
  { conditional = true }: { conditional?: boolean } = {},
): Promise<ListOutcome> {
  return enumerateIssues(apiBase, token, projectId, onPage, conditional);
}

export async function enumerateIssuesSince(
  apiBase: string,
  token: string,
  projectId: string | number,
  sinceIso: string,
  onPage: (page: number) => void = () => {},
): Promise<ListOutcome> {
  return enumerateIssues(apiBase, token, projectId, onPage, true, sinceIso);
}

async function enumerateIssues(
  apiBase: string,
  token: string,
  projectId: string | number,
  onPage: (page: number) => void,
  conditional: boolean,
  sinceIso?: string,
): Promise<ListOutcome> {
  const cursor = sinceIso ? `&updated_after=${encodeURIComponent(sinceIso)}` : "";
  const path = `projects/${projectId}/issues?scope=all&order_by=updated_at&sort=desc${cursor}`;
  const out: RawGitLabIssue[] = [];
  const pages = new PageTraversal();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    onPage(page);
    const batch = await gitlabJson<RawGitLabIssue[]>(
      apiBase + pagePath(path, page),
      token,
      undefined,
      conditional && page === 1,
      "list-issues",
    );
    if (batch.notModified) return { notModified: true, issues: [], xTotal: xTotalOf(batch.headers) };
    const current = batch.headers?.get("x-page");
    const size = batch.headers?.get("x-per-page");
    if ((current != null && current !== String(page)) || (size != null && size !== String(PER_PAGE)))
      throw errors.upstreamUnavailable("GitLab 事项分页与请求不符");
    const complete = pages.complete(batch, page, row => {
      if (!Number.isSafeInteger(row?.iid) || row.iid <= 0) throw errors.upstreamUnavailable("无效的事项编号");
      return String(row.iid);
    });
    out.push(...batch.json!);
    if (complete) return { notModified: false, issues: out, xTotal: pages.total };
  }
  throw errors.upstreamUnavailable(`分页超过 ${MAX_PAGES} 页，未推进水位`);
}

/** GitLab 项目 detail 报文（成员判定读 permissions）。 */
export interface GitLabProject {
  id: number | string;
  name?: string;
  name_with_namespace?: string | null;
  path?: string;
  path_with_namespace: string;
  web_url?: string;
  issues_enabled?: boolean;
  permissions?: { project_access?: unknown; group_access?: unknown } | null;
}

export async function getProject(
  apiBase: string,
  token: string,
  projectIdOrPath: string | number,
  opts: { fresh?: boolean } = {},
): Promise<GitLabProject | { notModified: true }> {
  const result = await gitlabJson<GitLabProject>(
    `${apiBase}projects/${encodeURIComponent(String(projectIdOrPath))}`,
    token,
    undefined,
    !opts.fresh,
    "project-detail",
  );
  if (result.notModified) return { notModified: true };
  return result.json!;
}

/** 逐项审计只以事项详情接口返回的 404 作为缺失证据。 */
export async function getIssue(
  apiBase: string,
  token: string,
  projectId: string | number,
  iid: number,
): Promise<RawGitLabIssue | { notModified: true }> {
  const result = await gitlabJson<RawGitLabIssue>(
    `${apiBase}projects/${projectId}/issues/${iid}`,
    token,
  );
  if (result.notModified) return { notModified: true };
  return result.json!;
}

export async function getIssueLinks(
  apiBase: string,
  token: string,
  projectId: string | number,
  iid: number,
): Promise<RawLink[] | { notModified: true }> {
  const url = (page: number) =>
    `${apiBase}${pagePath(`projects/${projectId}/issues/${iid}/links`, page)}`;
  const first = await gitlabJson<RawLink[]>(url(1), token);
  if (first.notModified) {
    // 第 1 页未变且确知只有一页 → 整体未变；有第 2 页或总数不可知 → 无条件重取全部页。
    const total = xTotalOf(first.headers);
    if (total != null && total <= PER_PAGE) return { notModified: true };
  }
  const out: RawLink[] = [];
  const pages = new PageTraversal();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch =
      page === 1 && !first.notModified
        ? first
        : await gitlabJson<RawLink[]>(url(page), token, undefined, false);
    const complete = pages.complete(batch, page, link =>
      `${link.project_id ?? projectId}:${link.iid}:${link.link_type ?? ""}`);
    out.push(...batch.json!);
    if (complete) return out;
  }
  throw errors.upstreamUnavailable("原生关系分页未完成");
}

export async function getNotes(
  apiBase: string,
  token: string,
  projectId: string | number,
  iid: number,
): Promise<GitLabNote[]> {
  const out: GitLabNote[] = [];
  const pages = new PageTraversal();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await gitlabJson<GitLabNote[]>(
      `${apiBase}${pagePath(`projects/${projectId}/issues/${iid}/notes?sort=asc&order_by=created_at`, page)}`,
      token,
      undefined,
      false,
    );
    const complete = pages.complete(batch, page, note => note.id == null ? null : String(note.id));
    out.push(...batch.json!);
    if (complete) return out;
  }
  throw errors.upstreamUnavailable("评论分页未完成");
}

/** 计数对账（A7）：per_page=1 只读 X-Total 头。无条件请求：per_page=1 的首条在真实 GitLab 上
 * 长期不变，条件请求会稳定 304，而 304 不一定带回总数，等于每轮白发一次。
 * 返回 null 表示上游不给可观测计数（退回轮转 detail 探测）。 */
export async function countIssues(
  apiBase: string,
  token: string,
  projectId: string | number,
): Promise<number | null> {
  const result = await gitlabJson<unknown[]>(
    `${apiBase}projects/${projectId}/issues?scope=all&per_page=1`,
    token,
    undefined,
    false,
  );
  return xTotalOf(result.headers);
}

export interface GitLabUser {
  id: number;
  username: string;
  name?: string | null;
}

export async function getCurrentUser(apiBase: string, token: string): Promise<GitLabUser> {
  const result = await gitlabJson<GitLabUser>(`${apiBase}user`, token, undefined, false);
  return result.json!;
}

export const NOT_MODIFIED_LIST: { notModified: true } = { notModified: true };

export interface GitLabProjectListEntry {
  id: number | string;
  name?: string | null;
  path?: string;
  path_with_namespace?: string | null;
}

/** 成员项目枚举（发现用）：首页读 X-Total-Pages，剩余页 4-6 路有界并行；
 * 单页瞬时失败有界重试，仍失败则报出哪一页、不返回残缺列表（B1/B5）。 */
export async function enumerateMemberProjects(
  apiBase: string,
  token: string,
  onPage: (progress: { pagesDone: number; totalPages: number; found: number }) => void = () => {},
): Promise<GitLabProjectListEntry[] | { notModified: true }> {
  const firstPath = `projects?membership=true&order_by=path&sort=asc&simple=true&per_page=${PER_PAGE}`;
  const first = await withRetries(
    () => gitlabJson<GitLabProjectListEntry[]>(`${apiBase}${firstPath}&page=1`, token),
    { retries: 2, label: "成员项目第 1 页" },
  );
  if (first.notModified) return NOT_MODIFIED_LIST;
  const firstList = first.json ?? [];
  const totalPages = Math.max(1, Number(first.headers?.get("x-total-pages") ?? "1") || 1);
  if (totalPages <= 1 || firstList.length === 0) {
    onPage({ pagesDone: 1, totalPages: 1, found: firstList.length });
    return firstList;
  }
  if (totalPages > 200)
    throw errors.upstreamUnavailable(`成员项目分页超过 200 页（${totalPages}），未作为成功返回`);
  const pages: GitLabProjectListEntry[][] = new Array(totalPages);
  pages[0] = firstList;
  let pagesDone = 1;
  let found = firstList.length;
  onPage({ pagesDone, totalPages, found });
  let next = 2;
  const workers = Array.from(
    { length: Math.min(DISCOVERY_CONCURRENCY, totalPages - 1) },
    async () => {
      for (;;) {
        const page = next++;
        if (page > totalPages) return;
        const batch = await withRetries(
          () =>
            gitlabJson<GitLabProjectListEntry[]>(
              `${apiBase}${firstPath}&page=${page}`,
              token,
              undefined,
              false,
            ),
          { retries: 2, label: `成员项目第 ${page} 页` },
        );
        pages[page - 1] = batch.json ?? [];
        pagesDone += 1;
        found += pages[page - 1].length;
        onPage({ pagesDone, totalPages, found });
      }
    },
  );
  await Promise.all(workers);
  return pages.flat();
}

export type { RawGitLabIssue };
