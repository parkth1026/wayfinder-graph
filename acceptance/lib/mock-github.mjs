// 本地确定性 GitHub 兼容数据源：真实 REST 形状（Bearer、/repositories/{id}、Link 分页、
// ETag/304、PR 混入、parent/sub_issues/dependencies）+ 控制面（变更/失权/延迟/限流/请求日志）。
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const LATENCY_MS = 8;

function clone(value) {
  return structuredClone(value);
}

export class MockGitHub {
  constructor(datasets) {
    this.datasets = datasets;
    this.reset();
    this.server = createServer((request, response) => {
      this.handle(request, response).catch((error) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: String(error?.message ?? error) }));
      });
    });
    this.seq = 0;
  }

  reset() {
    this.users = clone(this.datasets.users);
    this.repos = clone(this.datasets.repos);
    this.issues = clone(this.datasets.issues);
    this.comments = clone(this.datasets.comments);
    this.parents = clone(this.datasets.parents);
    this.subIssues = clone(this.datasets.subIssues);
    this.dependencies = clone(this.datasets.dependencies);
    this.expiredTokens = new Set();
    this.failures = [];
    this.delays = [];
    this.rateLimits = [];
    this.entries = [];
    this.counts = {};
  }

  async start() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = this.server.address().port;
    this.baseUrl = `http://127.0.0.1:${this.port}`;
    return this;
  }

  async stop() {
    this.server.closeAllConnections?.();
    await new Promise((resolve) => this.server.close(resolve));
  }

  log(kind, request, extra = {}) {
    const entry = {
      seq: ++this.seq,
      at: new Date().toISOString(),
      method: request.method,
      path: extra.cleanPath ?? request.url,
      kind,
      ...extra,
    };
    this.entries.push(entry);
    if (this.entries.length > 5000) this.entries.splice(0, this.entries.length - 5000);
    const key = extra.repoId != null ? `${kind}#${extra.repoId}` : kind;
    this.counts[key] = (this.counts[key] ?? 0) + 1;
    return entry;
  }

  userForToken(token) {
    if (!token || this.expiredTokens.has(token)) return null;
    return this.users.find((u) => u.token === token) ?? null;
  }

  findRepo(idOrFullName) {
    const decoded = decodeURIComponent(String(idOrFullName));
    return (
      this.repos.find((r) => String(r.id) === decoded) ??
      this.repos.find((r) => r.fullName === decoded) ??
      null
    );
  }

  affiliationOf(repo, user) {
    return repo.affiliations?.[user?.login] ?? null;
  }

  issueAccessOf(repo, user) {
    return repo.issueAccess?.[user?.login] ?? "readable";
  }

  failureFor(pathname, repoId) {
    return this.failures.find(
      (rule) =>
        (!rule.match?.path || pathname.includes(rule.match.path)) &&
        (rule.match?.repo == null || String(rule.match.repo) === String(repoId)),
    );
  }

  delayFor(pathname) {
    let total = 0;
    for (const rule of this.delays)
      if (!rule.match?.path || pathname.includes(rule.match.path)) total += rule.ms;
    return total;
  }

  repoPayload(repo) {
    return {
      id: repo.id,
      name: repo.name,
      full_name: repo.fullName,
      html_url: `${this.baseUrl}/${repo.fullName}`,
      private: repo.private === true,
      has_issues: repo.hasIssues !== false,
      owner: { login: repo.ownerLogin, id: repo.id },
      url: `${this.baseUrl}/repos/${repo.fullName}`,
    };
  }

  issuePayload(repo, issue) {
    const depSummary = this.dependencies[`${repo.id}:${issue.number}`];
    const base = {
      id: repo.id * 100000 + issue.number,
      number: issue.number,
      title: issue.title,
      state: issue.state,
      body: issue.body ?? "",
      labels: (issue.labels ?? []).map((l) => (typeof l === "string" ? { name: l } : l)),
      assignees: (issue.assignees ?? []).map((a) => (typeof a === "string" ? { login: a } : a)),
      created_at: issue.created_at,
      updated_at: issue.updated_at,
      comments: (this.comments[`${repo.id}:${issue.number}`] ?? []).length,
      html_url: `${this.baseUrl}/${repo.fullName}/issues/${issue.number}`,
      repository_url: `${this.baseUrl}/repositories/${repo.id}`,
      user: { login: "fixture" },
      sub_issues_summary: {
        total: (this.subIssues[`${repo.id}:${issue.number}`] ?? []).length,
        completed: 0,
        percent_completed: 0,
      },
      issue_dependencies_summary: depSummary
        ? {
            blocked_by: depSummary.blockedBy.length,
            blocking: depSummary.blocking.length,
            total_blocked_by: depSummary.blockedBy.length,
            total_blocking: depSummary.blocking.length,
          }
        : { blocked_by: 0, blocking: 0, total_blocked_by: 0, total_blocking: 0 },
    };
    if (issue.isPullRequest)
      base.pull_request = { url: `${this.baseUrl}/repos/${repo.fullName}/pulls/${issue.number}` };
    return base;
  }

  relationItem(repoId, ref) {
    // ref 归一：纯数字 或 {number} 或 {number, repoId}（跨仓库）
    const number = typeof ref === "number" ? ref : ref.number;
    const targetRepoId = typeof ref === "object" && ref.repoId != null ? ref.repoId : repoId;
    const targetRepo = this.findRepo(targetRepoId);
    const issue = this.issues[targetRepoId]?.find((i) => i.number === number);
    return {
      id: targetRepoId * 100000 + number,
      number,
      title: issue?.title ?? "已删除",
      state: issue?.state ?? "closed",
      html_url: issue ? `${this.baseUrl}/${targetRepo.fullName}/issues/${number}` : null,
      repository_url: `${this.baseUrl}/repositories/${targetRepoId}`,
    };
  }

  async handle(request, response) {
    const url = new URL(request.url, this.baseUrl);
    const pathname = url.pathname;

    if (pathname.startsWith("/__control")) return this.control(request, response, url);

    const token = (request.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const repoMatch = pathname.match(
      /^\/(?:repositories\/(\d+)|repos\/([^/]+\/[^/]+))((?:\/.*)?)$/,
    );
    const repo = repoMatch ? this.findRepo(repoMatch[1] ?? repoMatch[2]) : null;
    const repoId = repo?.id ?? null;

    const rule = this.failureFor(pathname, repoId);
    if (rule && rule.times > 0) {
      rule.times -= 1;
      this.log("injected-failure", request, { repoId, detail: rule.mode });
      if (rule.mode === "network") {
        response.destroy();
        return;
      }
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "503 Service Unavailable (injected)" }));
      return;
    }

    const rl = this.rateLimits.find(
      (r) =>
        (!r.match?.path || pathname.includes(r.match.path)) &&
        (r.match?.repo == null || String(r.match.repo) === String(repoId)) &&
        r.times > 0,
    );
    if (rl) {
      rl.times -= 1;
      this.log("rate-limited", request, { repoId });
      const headers = {
        "content-type": "application/json",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + (rl.resetInSec ?? 60)),
      };
      if (rl.mode === "429" || rl.retryAfter) headers["retry-after"] = String(rl.retryAfter ?? 30);
      response.writeHead(rl.mode === "429" ? 429 : 403, headers);
      response.end(
        JSON.stringify({
          message: rl.mode === "429" ? "Secondary rate limit exceeded" : "API rate limit exceeded",
        }),
      );
      return;
    }

    const wait = this.delayFor(pathname);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));

    // ETag/304：对 GET 列表与详情统一支持
    const send = (status, body, extraHeaders = {}) => {
      const payload = JSON.stringify(body);
      const headers = { "content-type": "application/json", ...extraHeaders };
      if (status === 200 && request.method === "GET") {
        const etag = `"${createHash("sha256").update(payload).digest("hex").slice(0, 16)}"`;
        headers.etag = etag;
        const ifNoneMatch = request.headers["if-none-match"];
        if (ifNoneMatch === etag) {
          this.log("not-modified", request, { repoId, cleanPath: pathname });
          response.writeHead(304, { etag });
          response.end();
          return;
        }
      }
      response.writeHead(status, headers);
      response.end(payload);
    };

    const pageParams = () => ({
      page: Math.max(1, Number(url.searchParams.get("page") ?? 1)),
      perPage: Math.min(100, Math.max(1, Number(url.searchParams.get("per_page") ?? 30))),
    });
    const linkHeader = (list, page, perPage, url) => {
      if (list.length === 0 || list.length <= page * perPage) return {};
      const next = new URL(`${this.baseUrl}${url.pathname}`);
      for (const [key, value] of url.searchParams)
        if (key !== "page") next.searchParams.set(key, value);
      next.searchParams.set("page", String(page + 1));
      next.searchParams.set("per_page", String(perPage));
      return { link: `<${next.href}>; rel="next"` };
    };

    // /user
    if (pathname === "/user" && request.method === "GET") {
      const user = this.userForToken(token);
      if (!user) return send(401, { message: "Bad credentials" });
      this.log("user", request, { user: user.login });
      return send(200, { id: user.id, login: user.login, name: user.name, type: "User" });
    }

    // /user/repos（参与集合）
    if (pathname === "/user/repos" && request.method === "GET") {
      const user = this.userForToken(token);
      if (!user) return send(401, { message: "Bad credentials" });
      this.log("repos-list", request, { user: user.login });
      const affiliations = (
        url.searchParams.get("affiliation") ?? "owner,collaborator,organization_member"
      ).split(",");
      let list = this.repos.filter((r) => affiliations.includes(this.affiliationOf(r, user)));
      list.sort((a, b) => a.fullName.localeCompare(b.fullName));
      const { page, perPage } = pageParams();
      const slice = list.slice((page - 1) * perPage, page * perPage);
      return send(
        200,
        slice.map((r) => this.repoPayload(r)),
        linkHeader(list, page, perPage, url),
      );
    }

    const user = this.userForToken(token);
    if (!user) return send(401, { message: "Bad credentials" });

    if (!repo) {
      this.log("repo-unknown", request, { repoId: null });
      return send(404, { message: "Not Found" });
    }
    if (!this.affiliationOf(repo, user)) {
      this.log("repo-denied", request, { repoId, user: user.login });
      return send(404, { message: "Not Found" }); // 参与集合之外：404 不可区分不存在/失权
    }

    // /repositories/{id} 或 /repos/{owner}/{name}
    if (!repoMatch[3] && request.method === "GET") {
      this.log("repo-detail", request, { repoId, user: user.login });
      return send(200, this.repoPayload(repo));
    }

    const issuesMatch = repoMatch[3].match(/^\/issues(?:\/(\d+))?((?:\/.*)?)$/);
    if (issuesMatch) {
      const number = issuesMatch[1] ? Number(issuesMatch[1]) : null;
      const rest = issuesMatch[2];

      if (number == null && request.method === "GET" && rest === "") {
        const access = this.issueAccessOf(repo, user);
        if (repo.hasIssues === false) {
          this.log("issues-disabled", request, { repoId, user: user.login });
          return send(422, { message: "Issues are disabled for this repository" });
        }
        if (access === "denied") {
          this.log("issues-denied", request, { repoId, user: user.login });
          return send(403, { message: "403 Must have push access to view issues" });
        }
        this.log("issues-list", request, { repoId, user: user.login });
        const { page, perPage } = pageParams();
        const since = url.searchParams.get("since");
        let list = [...this.issues[repo.id]];
        if (since) list = list.filter((i) => i.updated_at >= since);
        list.sort((a, b) =>
          (b.updated_at + "#" + (99999 - b.number)).localeCompare(
            a.updated_at + "#" + (99999 - a.number),
          ),
        );
        const slice = list.slice((page - 1) * perPage, page * perPage);
        return send(
          200,
          slice.map((i) => this.issuePayload(repo, i)),
          linkHeader(list, page, perPage, url),
        );
      }

      if (number != null && request.method === "GET" && rest === "") {
        const issue = this.issues[repo.id].find((i) => i.number === number);
        if (!issue) {
          this.log("issue-detail-miss", request, { repoId, number });
          return send(404, { message: "Not Found" });
        }
        this.log("issue-detail", request, { repoId, number });
        return send(200, this.issuePayload(repo, issue));
      }

      if (number != null && request.method === "GET" && rest === "/parent") {
        const parentNumber = this.parents[`${repo.id}:${number}`];
        if (parentNumber == null) {
          this.log("issue-parent-miss", request, { repoId, number });
          return send(404, { message: "Not Found" });
        }
        this.log("issue-parent", request, { repoId, number });
        return send(200, this.relationItem(repo.id, { number: parentNumber }));
      }

      if (number != null && request.method === "GET" && rest === "/sub_issues") {
        this.log("issue-sub-issues", request, { repoId, number });
        const { page, perPage } = pageParams();
        const list = this.subIssues[`${repo.id}:${number}`] ?? [];
        const slice = list
          .slice((page - 1) * perPage, page * perPage)
          .map((ref) => this.relationItem(repo.id, ref));
        return send(200, slice, linkHeader(list, page, perPage, url));
      }

      const depMatch = rest.match(/^\/dependencies\/(blocked_by|blocking)$/);
      if (number != null && request.method === "GET" && depMatch) {
        this.log("issue-dependencies", request, { repoId, number, direction: depMatch[1] });
        const { page, perPage } = pageParams();
        const list =
          this.dependencies[`${repo.id}:${number}`]?.[
            depMatch[1] === "blocked_by" ? "blockedBy" : "blocking"
          ] ?? [];
        const slice = list
          .slice((page - 1) * perPage, page * perPage)
          .map((ref) => this.relationItem(repo.id, ref));
        return send(200, slice, linkHeader(list, page, perPage, url));
      }

      if (number != null && request.method === "GET" && rest === "/comments") {
        this.log("issue-comments", request, { repoId, number });
        const { page, perPage } = pageParams();
        const list = this.comments[`${repo.id}:${number}`] ?? [];
        const slice = list.slice((page - 1) * perPage, page * perPage).map((c) => ({
          body: c.body,
          created_at: c.created_at,
          user: { login: c.author },
        }));
        return send(200, slice, linkHeader(list, page, perPage, url));
      }
    }

    this.log("unknown", request, { repoId });
    return send(404, { message: "Not Found" });
  }

  async control(request, response, url) {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && url.pathname === "/__control/requests") {
      return send(200, { entries: this.entries.slice(-5000), counts: { ...this.counts } });
    }
    if (request.method === "POST" && url.pathname === "/__control/requests/reset") {
      this.counts = {};
      this.entries = [];
      return send(200, { ok: true });
    }
    let body = {};
    if (request.method === "POST") {
      body = await new Promise((resolve) => {
        let data = "";
        request.on("data", (c) => (data += c));
        request.on("end", () => resolve(data ? JSON.parse(data) : {}));
      });
    }
    const nowIso = () => new Date().toISOString();
    const op = url.pathname.replace("/__control/", "");
    switch (op) {
      case "reset":
        this.reset();
        return send(200, { ok: true });
      case "updateIssue": {
        const issue = this.issues[body.repo].find((i) => i.number === body.number);
        if (!issue) return send(404, { ok: false });
        Object.assign(issue, body.patch, { updated_at: nowIso() });
        return send(200, { ok: true });
      }
      case "addIssue": {
        this.issues[body.repo].push({
          state: "open",
          labels: [],
          assignees: [],
          comments: 0,
          ...body.issue,
          updated_at: nowIso(),
          created_at: nowIso(),
        });
        return send(200, { ok: true });
      }
      case "deleteIssue": {
        this.issues[body.repo] = this.issues[body.repo].filter((i) => i.number !== body.number);
        for (const key of Object.keys(this.parents))
          if (key === `${body.repo}:${body.number}`) delete this.parents[key];
        for (const key of Object.keys(this.subIssues)) {
          this.subIssues[key] = this.subIssues[key].filter(
            (ref) => (typeof ref === "number" ? ref : ref.number) !== body.number,
          );
          if (!this.subIssues[key].length) delete this.subIssues[key];
        }
        for (const key of Object.keys(this.dependencies)) {
          const dep = this.dependencies[key];
          dep.blockedBy = dep.blockedBy.filter((r) => r.number !== body.number);
          dep.blocking = dep.blocking.filter((r) => r.number !== body.number);
          if (!dep.blockedBy.length && !dep.blocking.length) delete this.dependencies[key];
        }
        return send(200, { ok: true });
      }
      case "addDependency": {
        const key = `${body.repo}:${body.number}`;
        this.dependencies[key] ??= { blockedBy: [], blocking: [] };
        const ref =
          body.targetRepo != null
            ? { number: body.targetNumber, repoId: body.targetRepo }
            : { number: body.targetNumber };
        this.dependencies[key][body.direction === "blocking" ? "blocking" : "blockedBy"].push(ref);
        const issue = this.issues[body.repo].find((i) => i.number === body.number);
        if (issue && !body.preserveTimestamp) issue.updated_at = nowIso();
        return send(200, { ok: true });
      }
      case "removeDependency": {
        const key = `${body.repo}:${body.number}`;
        const dep = this.dependencies[key];
        if (dep) {
          dep.blockedBy = dep.blockedBy.filter(
            (r) =>
              !(
                r.number === body.targetNumber &&
                (body.targetRepo == null || r.repoId === body.targetRepo)
              ),
          );
          dep.blocking = dep.blocking.filter(
            (r) =>
              !(
                r.number === body.targetNumber &&
                (body.targetRepo == null || r.repoId === body.targetRepo)
              ),
          );
        }
        const issue = this.issues[body.repo].find((i) => i.number === body.number);
        if (issue && !body.preserveTimestamp) issue.updated_at = nowIso();
        return send(200, { ok: true });
      }
      case "removeSubIssue": {
        const list = this.subIssues[`${body.repo}:${body.parent}`];
        if (list)
          this.subIssues[`${body.repo}:${body.parent}`] = list.filter(
            (ref) => (typeof ref === "number" ? ref : ref.number) !== body.number,
          );
        delete this.parents[`${body.repo}:${body.number}`]; // 子项侧父关系同步移除（双向一致）
        const parent = this.issues[body.repo]?.find((i) => i.number === body.parent);
        if (parent && !body.preserveTimestamp) parent.updated_at = nowIso();
        return send(200, { ok: true });
      }
      case "setParent": {
        if (body.parentNumber == null) delete this.parents[`${body.repo}:${body.number}`];
        else this.parents[`${body.repo}:${body.number}`] = body.parentNumber;
        return send(200, { ok: true });
      }
      case "revokeParticipation": {
        const repo = this.findRepo(body.repo);
        if (!repo) return send(404, { ok: false });
        delete repo.affiliations[body.user];
        return send(200, { ok: true, affiliations: repo.affiliations });
      }
      case "denyIssueAccess": {
        const repo = this.findRepo(body.repo);
        if (!repo) return send(404, { ok: false });
        repo.issueAccess = { ...repo.issueAccess, [body.user]: body.mode ?? "denied" };
        return send(200, { ok: true });
      }
      case "expireToken": {
        this.expiredTokens.add(body.token);
        return send(200, { ok: true });
      }
      case "fail": {
        this.failures.push({
          mode: body.mode ?? "network",
          match: body.match,
          times: body.times ?? 1,
        });
        return send(200, { ok: true, rules: this.failures.length });
      }
      case "delay": {
        this.delays.push({ match: body.match, ms: body.ms });
        return send(200, { ok: true });
      }
      case "rateLimit": {
        this.rateLimits.push({
          mode: body.mode ?? "403",
          match: body.match,
          times: body.times ?? 1,
          retryAfter: body.retryAfter,
          resetInSec: body.resetInSec,
        });
        return send(200, { ok: true, rules: this.rateLimits.length });
      }
      case "clearFailures": {
        this.failures = [];
        this.delays = [];
        this.rateLimits = [];
        return send(200, { ok: true });
      }
      default:
        return send(404, { ok: false, message: `unknown control ${op}` });
    }
  }
}

export async function startMockGitHub(datasets) {
  return new MockGitHub(datasets).start();
}
