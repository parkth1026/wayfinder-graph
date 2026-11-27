// GitLab REST 只读客户端：分页枚举、增量(updated_after)、links、notes；失败映射为闭集错误。
// 全部请求经 outlet 收口（令牌桶/有界并发/条件请求/Retry-After 下限）；
// ETag 键排除每轮变动的 updated_after（P4），列表/detail/links 均带条件请求（内网实测三类端点均支持 304）。
import { classifyUpstreamFailure, errors } from "./errors.ts";
import { upstreamFetch } from "./outlet.ts";
import type { RawGitLabIssue, RawLink } from "./model.ts";
import { USER_AGENT } from "./product.ts";
import { withRetries } from "./gateway.ts";

const PER_PAGE = 100;
const MAX_PAGES = 400; // 4 万条上限；超出视为异常而非静默截断。
const DISCOVERY_CONCURRENCY = 6;

export interface GitLabNote {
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

/** 全量枚举（按 updated_at 降序分页）。只有第 1 页带条件请求：第 1 页 304 说明最新的一页未变，
 * 返回 notModified 与 304 头里的 X-Total，由调用方用总数判定是否仍需无条件全量对账；
 * 第 1 页已取回 200 之后的各页一律无条件请求——中途某页 304 拿不到页体，不能据此丢弃已取的页。 */
export async function enumerateAllIssues(
  apiBase: string,
  token: string,
  projectId: string | number,
  onPage: (page: number) => void = () => {},
  { conditional = true }: { conditional?: boolean } = {},
): Promise<ListOutcome> {
  const out: RawGitLabIssue[] = [];
  let xTotal: number | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    onPage(page);
    const batch = await gitlabJson<RawGitLabIssue[]>(
      `${apiBase}${pagePath(`projects/${projectId}/issues?scope=all&order_by=updated_at&sort=desc`, page)}`,
      token,
      undefined,
      conditional && page === 1,
      "list-issues",
    );
    if (batch.notModified)
      return { notModified: true, issues: [], xTotal: xTotalOf(batch.headers) };
    xTotal = xTotalOf(batch.headers) ?? xTotal;
    const list = batch.json ?? [];
    out.push(...list);
    if (list.length < PER_PAGE) return { notModified: false, issues: out, xTotal };
  }
  throw errors.upstreamUnavailable(`issue 数超过 ${MAX_PAGES * PER_PAGE}，未作为成功返回`);
}

/** 增量枚举：服务端 updated_after 过滤 + 客户端按降序早停；第 1 页 304 → notModified，
 * 其余页无条件请求（同全量枚举的理由）。 */
export async function enumerateIssuesSince(
  apiBase: string,
  token: string,
  projectId: string | number,
  sinceIso: string,
  onPage: (page: number) => void = () => {},
): Promise<ListOutcome> {
  const out: RawGitLabIssue[] = [];
  let xTotal: number | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    onPage(page);
    const batch = await gitlabJson<RawGitLabIssue[]>(
      `${apiBase}${pagePath(
        `projects/${projectId}/issues?scope=all&order_by=updated_at&sort=desc&updated_after=${encodeURIComponent(sinceIso)}`,
        page,
      )}`,
      token,
      undefined,
      page === 1,
      "list-issues",
    );
    if (batch.notModified) return { notModified: true, issues: [], xTotal: null };
    xTotal = xTotalOf(batch.headers) ?? xTotal;
    const list = batch.json ?? [];
    out.push(...list);
    const oldest = list.length ? list[list.length - 1].updated_at : "";
    if (list.length < PER_PAGE || !oldest || oldest < sinceIso)
      return { notModified: false, issues: out, xTotal };
  }
  return { notModified: false, issues: out, xTotal };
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

/** detail 读取（条件请求）：未变化时返回 notModified（审计探测据此跳过，1 次请求完成）。 */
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
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch =
      page === 1 && !first.notModified
        ? first
        : await gitlabJson<RawLink[]>(url(page), token, undefined, false);
    const list = batch.json ?? [];
    out.push(...list);
    if (list.length < PER_PAGE) return out;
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
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await gitlabJson<GitLabNote[]>(
      `${apiBase}${pagePath(`projects/${projectId}/issues/${iid}/notes?sort=asc&order_by=created_at`, page)}`,
      token,
      undefined,
      false,
    );
    const list = batch.json ?? [];
    out.push(...list);
    if (list.length < PER_PAGE) return out;
  }
  return out;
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
