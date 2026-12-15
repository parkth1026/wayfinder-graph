import { errors, ApiError } from "./errors.ts";
import type { CommonIssue, RawGitHubIssue } from "./model.ts";
import { USER_AGENT } from "./product.ts";
import { upstreamFetch } from "./outlet.ts";

const PER_PAGE = 100;
const MAX_PAGES = 400;

/** GitHub issue 原始报文 → 内部通用条目形状（与 GitLab 归一后一致）；PR 返回 null。 */
export function toCommonIssue(raw: RawGitHubIssue): CommonIssue | null {
  if (raw.pull_request) return null;
  return {
    iid: raw.number,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "opened",
    labels: Array.isArray(raw.labels)
      ? raw.labels.map((l) => (typeof l === "string" ? l : l.name))
      : [],
    description: raw.body ?? "",
    updated_at: raw.updated_at ?? "",
    created_at: raw.created_at ?? "",
    user_notes_count: raw.comments ?? 0,
    web_url: raw.html_url ?? "",
    assignees: (raw.assignees ?? []).map((a) => ({ username: a.login })),
    github: {
      id: raw.id,
      subIssues: raw.sub_issues_summary?.total ?? null,
      dependencies: raw.issue_dependencies_summary
        ? {
            blockedBy: raw.issue_dependencies_summary.blocked_by ?? null,
            blocking: raw.issue_dependencies_summary.blocking ?? null,
          }
        : null,
    },
  };
}

export interface GitHubFetchOptions {
  signal?: AbortSignal;
}

function pageLinks(header: string | null, resource: URL, issueList: boolean) {
  let next: URL | null = null;
  let last: number | null = null;
  for (const part of header?.split(/,\s*(?=<)/) ?? []) {
    const rel = part.match(/;\s*rel\s*=\s*("?)\b(next|last|prev|first)\1\s*(?:;|$)/i)?.[2]?.toLowerCase();
    if (!rel && issueList) throw errors.upstreamUnavailable("GitHub 事项分页标识无效");
    if (rel !== "next" && rel !== "last") continue;
    const href = part.match(/^\s*<([^>]+)>/)?.[1];
    const target = href && URL.parse(href, resource);
    if (!target) throw errors.upstreamUnavailable("GitHub 分页地址无效");
    if (rel === "next") {
      if (next) throw errors.upstreamUnavailable("GitHub 分页返回多个下一页");
      next = target;
    } else {
      last = Number(target.searchParams.get("page"));
    }
  }
  return { next, last };
}

function retryAtFrom(headers: Headers): string | null {
  const reset = headers.get("x-ratelimit-reset");
  if (reset) {
    const ms = Number(reset) * 1000;
    if (Number.isFinite(ms) && ms > Date.now() - 1000) return new Date(ms).toISOString();
  }
  const after = headers.get("retry-after");
  if (after) {
    const ms = Date.now() + Number(after) * 1000;
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

function classifyGitHub(
  status: number,
  headers: Headers,
  bodyText: string,
  ctx: { host?: string; operation?: string; what?: string; page?: number },
): ApiError {
  const host = ctx.host ?? "api.github.com";
  if (status === 401) return errors.authExpired(host);
  if (status === 429) return errors.rateLimited(retryAtFrom(headers));
  if (status === 403) {
    const remaining = headers.get("x-ratelimit-remaining");
    if (remaining === "0" || /rate limit/i.test(bodyText))
      return errors.rateLimited(retryAtFrom(headers));
    return errors.permissionDenied();
  }
  if (status === 404) {
    if (ctx.operation === "repo-detail" || ctx.operation === "list-issues")
      return errors.projectUnavailable();
    return errors.notFound(ctx.what ?? "对象不存在或不可见（404 无法区分不存在与失权）");
  }
  return errors.upstreamUnavailable(`GitHub 返回 ${status}`);
}

type GitHubFetchOutcome =
  | { notModified: true; response: Response | null }
  | { notModified: false; response: Response };

async function githubFetch(params: {
  apiBase: string;
  token: string;
  url: string;
  options?: GitHubFetchOptions;
  ctx?: { operation?: string; what?: string; page?: number };
  conditional?: boolean;
}): Promise<GitHubFetchOutcome> {
  const { token, url, options = {}, ctx = {}, conditional = false } = params;
  const { signal } = options;
  let result: { notModified: boolean; response: Response | null };
  try {
    result = await upstreamFetch(
      url,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": USER_AGENT,
        },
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
    if ((cause as { outletTimeout?: boolean })?.outletTimeout)
      throw errors.upstreamUnavailable("请求被限流器延迟过久");
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    const err = errors.upstreamUnavailable(
      (cause as NodeJS.ErrnoException | undefined)?.code === "ENOTFOUND"
        ? "域名无法解析"
        : "网络不可达",
    );
    err.cause = cause;
    throw err;
  }
  if (result.notModified) {
    return { notModified: true, response: result.response };
  }
  const response = result.response;
  if (!response) {
    throw errors.upstreamUnavailable("网络不可达");
  }
  if (!response.ok) {
    if (response.status === 429) throw errors.rateLimited(retryAtFrom(response.headers));
    const body = await response.text().catch(() => "");
    throw classifyGitHub(response.status, response.headers, body, ctx);
  }
  return { notModified: false, response };
}

type GitHubJsonOutcome<T> =
  | { notModified: true }
  | { notModified: false; json: T; headers: Headers };

async function githubJson<T>(params: {
  apiBase: string;
  token: string;
  path: string;
  options?: GitHubFetchOptions;
  ctx?: { operation?: string; what?: string; page?: number };
  conditional?: boolean;
}): Promise<GitHubJsonOutcome<T>> {
  const { apiBase, token, path, options, ctx, conditional = false } = params;
  const url = path.startsWith("http") ? path : `${apiBase}${path}`;
  const result = await githubFetch({ apiBase, token, url, options, ctx, conditional });
  if (result.notModified) return { notModified: true };
  return {
    notModified: false,
    json: (await result.response.json()) as T,
    headers: result.response.headers,
  };
}

/** 分页读取：跟随 Link rel=next；每页回调。conditional 只作用于第 1 页：第 1 页 304 表示整体
 * notModified；第 1 页取回 200 后的各页无条件请求（中途 304 拿不到页体，不能丢弃已取的页）。 */
async function paginate<T>(
  apiBase: string,
  token: string,
  firstPath: string,
  onPage: (list: T[], page: number) => void | Promise<void>,
  { perPage = PER_PAGE, conditional = false }: { perPage?: number; conditional?: boolean } = {},
  ctx: { operation?: string; what?: string } = {},
): Promise<{ notModified: boolean; pages: number }> {
  let url = firstPath.includes("?")
    ? `${firstPath}&per_page=${perPage}`
    : `${firstPath}?per_page=${perPage}`;
  const resource = new URL(url, apiBase);
  const seen = new Set([resource.href]);
  let lastPage: number | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await githubJson<T[]>({
      apiBase,
      token,
      path: url,
      ctx: { ...ctx, page },
      conditional: conditional && page === 1,
    });
    if (result.notModified) return { notModified: true, pages: page };
    const list = result.json;
    if (!Array.isArray(list)) throw errors.upstreamUnavailable("GitHub 返回了非数组分页负载");
    await onPage(list, page);
    const issueList = ctx.operation === "list-issues";
    const { next: target, last } = pageLinks(result.headers?.get("link") ?? null, resource, issueList);
    if (issueList) {
      if (page > 1 && !list.length) throw errors.upstreamUnavailable("GitHub 返回了空的后续页");
      lastPage ??= last;
      if (lastPage != null && (!Number.isSafeInteger(lastPage) || lastPage < page ||
          (last != null && last !== lastPage) || Boolean(target) !== (page < lastPage)))
        throw errors.upstreamUnavailable("GitHub 分页与末页编号不符");
      if (target && (target.searchParams.get("page") !== String(page + 1) ||
          target.searchParams.size !== resource.searchParams.size + 1 ||
          [...resource.searchParams].some(([key, value]) => target.searchParams.get(key) !== value)))
        throw errors.upstreamUnavailable("GitHub 事项分页跳页或查询条件变化");
    }
    if (!target) return { notModified: false, pages: page };
    if (!list.length || target.origin !== resource.origin || target.pathname !== resource.pathname ||
        target.username || target.password || seen.has(target.href))
      throw errors.upstreamUnavailable("GitHub 分页目标变化或未推进");
    seen.add(target.href);
    url = target.href;
  }
  throw errors.upstreamUnavailable(`GitHub 分页超过 ${MAX_PAGES} 页，未作为成功返回`);
}

function collectIssues() {
  const issues: CommonIssue[] = [];
  const seen = new Set<number>();
  const append = (rows: RawGitHubIssue[]) => {
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.number) || row.number <= 0)
        throw errors.upstreamUnavailable("GitHub 返回了无效的事项编号");
      if (seen.has(row.number)) throw errors.upstreamUnavailable("GitHub 分页枚举出现重复编号");
      seen.add(row.number);
      const issue = toCommonIssue(row);
      if (issue) issues.push(issue);
    }
  };
  return { issues, append };
}

/** 全量枚举（updated 降序）；排除 PR。conditional 时第 1 页 304 返回 {notModified:true}。
 * GitHub 列表没有总数头，全量兜底轮由调用方以 conditional=false 调用（删除对账必须看到全部页）。 */
export async function enumerateAllIssues(
  apiBase: string,
  token: string,
  repoId: string | number,
  onPage: (page: number) => void = () => {},
  { conditional = true }: { conditional?: boolean } = {},
): Promise<{ notModified: boolean; issues: CommonIssue[] }> {
  const { issues, append } = collectIssues();
  const result = await paginate<RawGitHubIssue>(
    apiBase,
    token,
    `repositories/${repoId}/issues?state=all&sort=updated&direction=desc`,
    append,
    { conditional },
    { operation: "list-issues" },
  );
  if (result.notModified) return { notModified: true, issues: [] };
  onPage(result.pages);
  return { notModified: false, issues };
}

/** 增量枚举：检查全部原始编号后再按 since 过滤。 */
export async function enumerateIssuesSince(
  apiBase: string,
  token: string,
  repoId: string | number,
  sinceIso: string,
  onPage: (page: number) => void = () => {},
): Promise<{ notModified: boolean; issues: CommonIssue[] }> {
  const { issues, append } = collectIssues();
  const result = await paginate<RawGitHubIssue>(
    apiBase,
    token,
    `repositories/${repoId}/issues?state=all&sort=updated&direction=desc&since=${encodeURIComponent(sinceIso)}`,
    append,
    { conditional: true },
    { operation: "list-issues" },
  );
  onPage(result.pages);
  return {
    notModified: result.notModified,
    issues: issues.filter(issue => issue.updated_at >= sinceIso),
  };
}

/** GitHub 仓库 detail 报文。 */
export interface GitHubRepo {
  id: number | string;
  name: string;
  full_name: string;
  html_url?: string;
  has_issues?: boolean;
}

export async function getRepo(
  apiBase: string,
  token: string,
  idOrPath: string | number,
): Promise<GitHubRepo> {
  const path = /^\d+$/.test(String(idOrPath))
    ? `repositories/${idOrPath}`
    : `repos/${String(idOrPath).replace(/^\/+/, "")}`;
  const result = await githubJson<GitHubRepo>({
    apiBase,
    token,
    path,
    ctx: { operation: "repo-detail", what: "仓库" },
  });
  if (result.notModified) throw errors.upstreamUnavailable("仓库详情意外返回 304");
  return result.json;
}

export async function getIssue(
  apiBase: string,
  token: string,
  repoId: string | number,
  number_: number,
): Promise<CommonIssue> {
  const result = await githubJson<RawGitHubIssue>({
    apiBase,
    token,
    path: `repositories/${repoId}/issues/${number_}`,
    ctx: { operation: "issue-detail", what: "Issue" },
  });
  if (result.notModified) throw errors.upstreamUnavailable("Issue 详情意外返回 304");
  const common = toCommonIssue(result.json);
  if (!common) throw errors.notFound(`#${number_} 是 Pull Request，不在 Issue 读取范围`);
  return common;
}

export interface NormalizedNote {
  id?: string | number;
  updated_at?: string;
  body: string;
  system: boolean;
  created_at: string;
  author: { username: string; name: string };
}

export async function getComments(
  apiBase: string,
  token: string,
  repoId: string | number,
  number_: number,
): Promise<NormalizedNote[]> {
  const out: NormalizedNote[] = [];
  await paginate<{ id?: string | number; updated_at?: string; body?: string | null; created_at: string; user?: { login?: string } | null }>(
    apiBase,
    token,
    `repositories/${repoId}/issues/${number_}/comments`,
    (list) => {
      for (const raw of list) {
        out.push({
          id: raw.id,
          updated_at: raw.updated_at,
          body: raw.body ?? "",
          system: false,
          created_at: raw.created_at,
          author: { username: raw.user?.login ?? "", name: raw.user?.login ?? "" },
        });
      }
    },
    { perPage: 100 },
    { operation: "issue-comments" },
  );
  return out;
}

interface RawRelationItem {
  number: number;
  title?: string | null;
  state?: string;
  html_url?: string | null;
  repository_url?: string;
  pull_request?: unknown;
}

function relationItem(raw: RawRelationItem): {
  number: number;
  title: string | null;
  state: string;
  html_url: string | null;
  repoUrl: string;
} {
  const repoUrl = raw.repository_url ?? "";
  return {
    number: raw.number,
    title: raw.title ?? null,
    state: raw.state === "closed" ? "closed" : "opened",
    html_url: raw.html_url ?? null,
    repoUrl,
  };
}

export interface GitHubRelationItem {
  number: number;
  title: string | null;
  state: string;
  repoUrl: string;
  htmlUrl: string | null;
  kind: string;
}

export interface GitHubRelations {
  parent: { number: number; title: string | null; state: string } | null;
  children: number[];
  blockedBy: number[];
  blocking: number[];
  external: GitHubRelationItem[];
}

/** 原生关系：parent（无则 null）、sub_issues、dependencies 双向；跨仓库项单独归 external。 */
export async function getRelations(
  apiBase: string,
  token: string,
  repoId: string | number,
  number_: number,
  { selfRepoUrl }: { selfRepoUrl?: string } = {},
): Promise<GitHubRelations> {
  const inThisRepo = (item: { repoUrl: string }) =>
    Boolean(item.repoUrl && (item.repoUrl === selfRepoUrl ||
      item.repoUrl === `${apiBase}repositories/${repoId}`));
  let parent: {
    number: number;
    title: string | null;
    state: string;
    html_url: string | null;
    repoUrl: string;
  } | null = null;
  try {
    const result = await githubJson<RawRelationItem>({
      apiBase,
      token,
      path: `repositories/${repoId}/issues/${number_}/parent`,
      ctx: { operation: "issue-parent" },
    });
    if (!result.notModified && Number.isSafeInteger(result.json.number) && !result.json.pull_request)
      parent = relationItem(result.json);
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "NOT_FOUND") throw error; // 无父Issue 返回 404，是正常信号
  }
  const children: number[] = [];
  const externalChildren: (ReturnType<typeof relationItem> & { kind: string })[] = [];
  if (parent && !inThisRepo(parent)) {
    externalChildren.push({ ...parent, kind: "native-parent" });
    parent = null;
  }
  await paginate<RawRelationItem>(
    apiBase,
    token,
    `repositories/${repoId}/issues/${number_}/sub_issues`,
    (list) => {
      for (const raw of list) {
        if (raw.pull_request) continue;
        const item = relationItem(raw);
        if (inThisRepo(item)) children.push(item.number);
        else externalChildren.push({ ...item, kind: "child" });
      }
    },
    undefined,
    { operation: "issue-sub-issues" },
  );
  const blockedBy: number[] = [];
  const blocking: number[] = [];
  const externalDeps: (ReturnType<typeof relationItem> & { kind: string })[] = [];
  await paginate<RawRelationItem>(
    apiBase,
    token,
    `repositories/${repoId}/issues/${number_}/dependencies/blocked_by`,
    (list) => {
      for (const raw of list) {
        if (raw.pull_request) continue;
        const item = relationItem(raw);
        if (inThisRepo(item)) blockedBy.push(item.number);
        else externalDeps.push({ ...item, kind: "blocked-by" });
      }
    },
    undefined,
    { operation: "issue-dependencies" },
  );
  await paginate<RawRelationItem>(
    apiBase,
    token,
    `repositories/${repoId}/issues/${number_}/dependencies/blocking`,
    (list) => {
      for (const raw of list) {
        if (raw.pull_request) continue;
        const item = relationItem(raw);
        if (inThisRepo(item)) blocking.push(item.number);
        else externalDeps.push({ ...item, kind: "blocking" });
      }
    },
    undefined,
    { operation: "issue-dependencies" },
  );
  return {
    parent: parent ? { number: parent.number, title: parent.title, state: parent.state } : null,
    children,
    blockedBy,
    blocking,
    external: [...externalChildren, ...externalDeps].map((item) => ({
      number: item.number,
      title: item.title,
      state: item.state,
      repoUrl: item.repoUrl,
      htmlUrl: item.html_url,
      kind: item.kind,
    })),
  };
}

export interface GitHubUser {
  id: number;
  username: string;
  name: string;
}

export async function getCurrentUser(apiBase: string, token: string): Promise<GitHubUser> {
  const result = await githubJson<{ id: number; login: string; name?: string | null }>({
    apiBase,
    token,
    path: "user",
    ctx: { operation: "current-user" },
  });
  if (result.notModified) throw errors.upstreamUnavailable("当前用户意外返回 304");
  const raw = result.json;
  return { id: raw.id, username: raw.login, name: raw.name ?? raw.login };
}

/** 参与仓库全集：affiliation=owner,collaborator,organization_member；分页完整跟随。 */
export async function listParticipatingRepos(
  apiBase: string,
  token: string,
  onPage: (page: number) => void = () => {},
): Promise<{ repos: GitHubRepo[]; notModified: boolean }> {
  const out: GitHubRepo[] = [];
  const result = await paginate<GitHubRepo>(
    apiBase,
    token,
    "user/repos?affiliation=owner,collaborator,organization_member&sort=full_name",
    (list) => {
      for (const raw of list) out.push(raw);
    },
    {},
    { operation: "list-participating" },
  );
  onPage(result.pages);
  return { repos: out, notModified: result.notModified };
}
