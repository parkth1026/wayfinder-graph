// 本地确定性 GitLab 兼容数据源：真实 REST 形状 + 控制面（变更/失败/延迟/请求日志）。
// 只为验收基建服务；控制面仅监听 127.0.0.1，供 harness 断言请求计数与注入故障。
import { createServer } from "node:http";
import { createHash } from "node:crypto";

/** 内容寻址 ETag（D-02）：真实 GitLab 对相同响应体返回相同弱 ETag，
 * 据此 updated_after 变化但结果同为空时也能命中 304——与内网实测语义一致。 */
function bodyEtag(body) {
  const json = JSON.stringify(body);
  return `W/"${createHash("sha256").update(json).digest("hex").slice(0, 32)}"`;
}

const LATENCY_MS = 8;

function clone(value) {
  return structuredClone(value);
}

export class MockGitLab {
  constructor(datasets) {
    this.datasets = datasets;
    this.reset();
    this.server = createServer((request, response) => {
      this.inflight += 1;
      this.maxInflight = Math.max(this.maxInflight, this.inflight);
      response.on("close", () => {
        this.inflight -= 1;
      });
      this.handle(request, response).catch((error) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: String(error?.message ?? error) }));
      });
    });
    this.seq = 0;
    this.inflight = 0;
    this.maxInflight = 0;
  }

  reset() {
    this.users = clone(this.datasets.users);
    this.projects = clone(this.datasets.projects);
    this.issues = clone(this.datasets.issues);
    this.notes = clone(this.datasets.notes);
    this.links = clone(this.datasets.links);
    this.expiredTokens = new Set();
    this.tokenUserOverride = new Map();
    this.failures = [];
    this.delays = [];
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
    const key = extra.projectId != null ? `${kind}#${extra.projectId}` : kind;
    this.counts[key] = (this.counts[key] ?? 0) + 1;
    return entry;
  }

  countsSnapshot() {
    return { ...this.counts };
  }

  userForToken(token) {
    if (!token || this.expiredTokens.has(token)) return null;
    const override = this.tokenUserOverride.get(token);
    if (override != null) return this.users.find((u) => u.id === override) ?? null;
    return this.users.find((u) => u.token === token) ?? null;
  }

  findProject(idOrPath) {
    const decoded = decodeURIComponent(String(idOrPath));
    return (
      this.projects.find((p) => String(p.id) === decoded) ??
      this.projects.find((p) => p.path === decoded) ??
      null
    );
  }

  canAccess(project, user) {
    return Boolean(user && project.access?.[user.username] !== false);
  }

  failureFor(pathname, projectId) {
    return this.failures.find(
      (rule) =>
        (!rule.match?.path || pathname.includes(rule.match.path)) &&
        (rule.match?.project == null || String(rule.match.project) === String(projectId)),
    );
  }

  delayFor(pathname) {
    let total = 0;
    for (const rule of this.delays)
      if (!rule.match?.path || pathname.includes(rule.match.path)) total += rule.ms;
    return total;
  }

  async handle(request, response) {
    const url = new URL(request.url, this.baseUrl);
    const pathname = url.pathname;

    if (pathname.startsWith("/__control")) return this.control(request, response, url);

    const token = request.headers["private-token"];
    const projectIdInPath = pathname.match(/\/api\/v4\/projects\/([^/]+)/)?.[1];
    const project = projectIdInPath ? this.findProject(projectIdInPath) : null;
    const projectId = project ? project.id : null;

    const rule = this.failureFor(pathname, projectId);
    if (rule && rule.times > 0) {
      rule.times -= 1;
      this.log(`injected-failure`, request, { projectId, detail: rule.mode });
      if (rule.mode === "network") {
        response.destroy();
        return;
      }
      if (rule.mode === "ratelimit") {
        // retryAfter：秒数、HTTP-date 字符串，或 "none"（不带 Retry-After 头）。
        const retryAfter = rule.retryAfter === "none" ? null : String(rule.retryAfter ?? 60);
        this.log("ratelimit", request, { projectId, retryAfter });
        response.writeHead(429, {
          "content-type": "application/json",
          ...(retryAfter != null ? { "retry-after": retryAfter } : {}),
        });
        response.end(JSON.stringify({ message: "429 Too Many Requests (injected)" }));
        return;
      }
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "503 Service Unavailable (injected)" }));
      return;
    }

    const wait = this.delayFor(pathname);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));

    // D-02：全部业务响应带内容寻址 ETag；If-None-Match 命中即 304 空体（带同一 ETag 与列表头）。
    const extraHeaders = {};
    const send = (status, body, headers = {}) => {
      const etag = bodyEtag(body);
      const all = { "content-type": "application/json", etag, ...extraHeaders, ...headers };
      const inm = request.headers["if-none-match"];
      if (status === 200 && inm && inm === etag) {
        response.writeHead(304, all);
        response.end();
        return;
      }
      response.writeHead(status, all);
      response.end(JSON.stringify(body));
    };

    // /version（origin 探测：无凭据 401 指纹）
    if (pathname === "/api/v4/version" && request.method === "GET") {
      const user = this.userForToken(token);
      this.log(user ? "version" : "version-unauth", request, {});
      if (!user) return send(401, { message: "401 Unauthorized" });
      return send(200, { version: "15.0.5-ee", revision: "mock" });
    }

    // /user（无凭据的请求同样计数：启动期 /user 预算数的是所有打到 /user 的请求）
    if (pathname === "/api/v4/user" && request.method === "GET") {
      const user = this.userForToken(token);
      if (!user) {
        this.log("user-unauth", request, {});
        return send(401, { message: "401 Unauthorized" });
      }
      this.log("user", request, { user: user.username });
      return send(200, {
        id: user.id,
        username: user.username,
        name: user.name,
        state: "active",
        web_url: `${this.baseUrl}/${user.username}`,
      });
    }

    // /projects（成员发现：membership 固定语义 + search + 分页）
    if (pathname === "/api/v4/projects" && request.method === "GET") {
      const user = this.userForToken(token);
      if (!user) return send(401, { message: "401 Unauthorized" });
      const membership = url.searchParams.get("membership") === "true";
      if (!membership) {
        this.log("projects-rejected", request, { user: user.username });
        return send(400, { message: "400 Bad Request (membership required)" });
      }
      this.log("projects-list", request, {
        user: user.username,
        search: url.searchParams.get("search") ?? "",
      });
      let list = this.projects.filter((p) => this.isMember(p, user));
      if (url.searchParams.get("search")) {
        const needle = url.searchParams.get("search").toLowerCase();
        list = list.filter(
          (p) =>
            (p.name ?? "").toLowerCase().includes(needle) ||
            p.path.split("/").pop().toLowerCase().includes(needle),
        );
      }
      list.sort((a, b) => a.path.localeCompare(b.path));
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get("per_page") ?? 20)));
      const start = (page - 1) * perPage;
      extraHeaders["x-total"] = String(list.length);
      extraHeaders["x-total-pages"] = String(Math.max(1, Math.ceil(list.length / perPage)));
      return send(
        200,
        list.slice(start, start + perPage).map((p) => this.projectListPayload(p)),
      );
    }

    if (!project) {
      this.log("project-unknown", request, { projectId: null });
      return send(404, { message: "404 Project Not Found" });
    }
    const user = this.userForToken(token);
    if (!user) return send(401, { message: "401 Unauthorized" });
    if (!this.canAccess(project, user)) {
      this.log("project-denied", request, { projectId, user: user.username });
      const status =
        project.access?.[user.username] === false && project.deniedMode === "forbidden" ? 403 : 404;
      return send(status, { message: status === 403 ? "403 Forbidden" : "404 Project Not Found" });
    }

    // /projects/:id
    if (pathname === `/api/v4/projects/${projectIdInPath}` && request.method === "GET") {
      this.log("project-detail", request, { projectId, user: user.username });
      const member = this.isMember(project, user);
      return send(200, {
        id: project.id,
        name: project.name,
        name_with_namespace: project.name,
        path: project.path.split("/").pop(),
        path_with_namespace: project.path,
        web_url: `${this.baseUrl}/${project.path}`,
        issues_enabled: project.issuesEnabled !== false,
        permissions: member
          ? { project_access: { access_level: 30, developer_access: true }, group_access: null }
          : { project_access: null, group_access: null },
      });
    }

    // /projects/:id/issues
    if (pathname === `/api/v4/projects/${projectIdInPath}/issues` && request.method === "GET") {
      if (project.issuesDenied === true) {
        this.log("issues-denied", request, { projectId, user: user.username });
        return send(403, { message: "403 Forbidden - Issues read denied for this member" });
      }
      if (project.issuesEnabled === false) {
        this.log("issues-disabled", request, { projectId, user: user.username });
        return send(403, { message: "403 Forbidden - Issues are disabled on this project" });
      }
      // 计数对账/权限探测形态（无 order_by/scope 的 per_page=1）单独分类，不与枚举轮混计。
      const listKind = url.searchParams.get("order_by") ? "issues-list" : "issues-count";
      this.log(listKind, request, { projectId, user: user.username });
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get("per_page") ?? 20)));
      const updatedAfter = url.searchParams.get("updated_after");
      let list = [...this.issues[project.id]];
      if (updatedAfter) list = list.filter((i) => i.updated_at >= updatedAfter);
      list.sort((a, b) =>
        (b.updated_at + "#" + (99999 - b.iid)).localeCompare(a.updated_at + "#" + (99999 - a.iid)),
      );
      const start = (page - 1) * perPage;
      extraHeaders["x-total"] = String(list.length);
      return send(
        200,
        list.slice(start, start + perPage).map((issue) => this.issuePayload(project, issue)),
      );
    }

    // /projects/:id/issues/:iid
    const issueMatch = pathname.match(/\/api\/v4\/projects\/([^/]+)\/issues\/(\d+)$/);
    if (issueMatch && request.method === "GET") {
      if (project.issuesEnabled === false)
        return send(403, { message: "403 Forbidden - Issues are disabled" });
      const iid = Number(issueMatch[2]);
      const issue = this.issues[project.id].find((i) => i.iid === iid);
      if (!issue) {
        this.log("issue-detail-miss", request, { projectId, iid });
        return send(404, { message: "404 Issue Not Found" });
      }
      this.log("issue-detail", request, { projectId, iid });
      return send(200, this.issuePayload(project, issue));
    }

    // /projects/:id/issues/:iid/links
    const linksMatch = pathname.match(/\/api\/v4\/projects\/([^/]+)\/issues\/(\d+)\/links$/);
    if (linksMatch && request.method === "GET") {
      const iid = Number(linksMatch[2]);
      const list = this.links[`${project.id}:${iid}`] ?? [];
      this.log("issue-links", request, { projectId, iid });
      const page = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("per_page") ?? 100);
      extraHeaders["x-total"] = String(list.length);
      return send(
        200,
        list.slice((page - 1) * perPage, page * perPage).map((l) => {
          const other = this.issues[project.id].find((i) => i.iid === l.iid);
          return {
            ...l,
            ...(other
              ? { title: other.title, state: other.state, updated_at: other.updated_at }
              : { title: "已删除", state: "closed" }),
          };
        }),
      );
    }

    // /projects/:id/issues/:iid/notes
    const notesMatch = pathname.match(/\/api\/v4\/projects\/([^/]+)\/issues\/(\d+)\/notes$/);
    if (notesMatch && request.method === "GET") {
      const iid = Number(notesMatch[2]);
      const list = this.notes[`${project.id}:${iid}`] ?? [];
      this.log("issue-notes", request, { projectId, iid });
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get("per_page") ?? 20)));
      return send(
        200,
        list.slice((page - 1) * perPage, page * perPage).map((n) => ({
          body: n.body,
          system: false,
          created_at: n.created_at,
          author: { username: n.author, name: n.author },
        })),
      );
    }

    this.log("unknown", request, { projectId });
    return send(404, { message: "404 Not Found" });
  }

  projectListPayload(project) {
    return {
      id: project.id,
      name: project.name,
      path: project.path.split("/").pop(),
      path_with_namespace: project.path,
      web_url: `${this.baseUrl}/${project.path}`,
      issues_enabled: project.issuesEnabled !== false,
    };
  }

  /** 成员判定：member 映射缺省回落 access；permissions 为空表示可见但非成员。 */
  isMember(project, user) {
    if (!user) return false;
    if (project.member && Object.keys(project.member).length > 0)
      return project.member[user.username] === true;
    return this.canAccess(project, user);
  }

  issuePayload(project, issue) {
    return {
      iid: issue.iid,
      title: issue.title,
      state: issue.state,
      labels: issue.labels,
      description: issue.description,
      updated_at: issue.updated_at,
      created_at: issue.created_at,
      user_notes_count: (this.notes[`${project.id}:${issue.iid}`] ?? []).length,
      web_url: `${this.baseUrl}/${project.path}/-/issues/${issue.iid}`,
      assignees: issue.assignees.map((username) => ({ username })),
    };
  }

  async control(request, response, url) {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && url.pathname === "/__control/requests") {
      return send(200, {
        entries: this.entries.slice(-500),
        counts: this.countsSnapshot(),
        maxInflight: this.maxInflight,
        inflight: this.inflight,
      });
    }
    if (request.method === "POST" && url.pathname === "/__control/requests/reset-inflight") {
      this.maxInflight = 0;
      return send(200, { ok: true });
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
        const issue = this.issues[body.project].find((i) => i.iid === body.iid);
        if (!issue) return send(404, { ok: false });
        Object.assign(issue, body.patch, { updated_at: nowIso() });
        return send(200, { ok: true, issue });
      }
      case "addIssue": {
        this.issues[body.project].push({
          state: "opened",
          labels: [],
          assignees: [],
          user_notes_count: 0,
          ...body.issue,
          updated_at: nowIso(),
          created_at: nowIso(),
        });
        return send(200, { ok: true });
      }
      case "deleteIssue": {
        this.issues[body.project] = this.issues[body.project].filter((i) => i.iid !== body.iid);
        for (const key of Object.keys(this.links)) {
          const [pid, iid] = key.split(":");
          if (Number(pid) === Number(body.project) && Number(iid) === Number(body.iid))
            delete this.links[key];
          else this.links[key] = this.links[key].filter((l) => l.iid !== body.iid);
        }
        return send(200, { ok: true });
      }
      case "addLink": {
        const bump = this.issues[body.project].find((i) => i.iid === body.a || i.iid === body.b);
        for (const key of [`${body.project}:${body.a}`, `${body.project}:${body.b}`])
          this.links[key] ??= [];
        this.links[`${body.project}:${body.a}`].push({
          iid: body.b,
          link_type: body.linkType ?? "relates_to",
        });
        this.links[`${body.project}:${body.b}`].push({
          iid: body.a,
          link_type: body.linkType === "blocks" ? "is_blocked_by" : (body.linkType ?? "relates_to"),
        });
        for (const iid of [body.a, body.b]) {
          const issue = this.issues[body.project].find((i) => i.iid === iid);
          if (issue && !body.preserveTimestamp) issue.updated_at = nowIso();
        }
        return send(200, { ok: true, bump: !!bump });
      }
      case "removeLink": {
        for (const key of [`${body.project}:${body.a}`, `${body.project}:${body.b}`]) {
          this.links[key] = (this.links[key] ?? []).filter(
            (l) => l.iid !== (key.endsWith(`:${body.a}`) ? body.b : body.a),
          );
        }
        for (const iid of [body.a, body.b]) {
          const issue = this.issues[body.project].find((i) => i.iid === iid);
          if (issue && !body.preserveTimestamp) issue.updated_at = nowIso();
        }
        return send(200, { ok: true });
      }
      case "addProject": {
        // 上游新增一个成员项目（发现缓存后台复验的真实变化来源）
        this.projects.push({ access: {}, member: {}, ...body.project });
        this.issues[body.project.id] ??= [];
        return send(200, { ok: true });
      }
      case "setMembership": {
        const project = this.projects.find((p) => String(p.id) === String(body.project));
        if (!project) return send(404, { ok: false });
        project.member = { ...project.member };
        if (body.member === true) delete project.member[body.user];
        else project.member[body.user] = false;
        return send(200, { ok: true });
      }
      case "denyIssues": {
        const project = this.projects.find((p) => String(p.id) === String(body.project));
        if (!project) return send(404, { ok: false });
        project.issuesDenied = body.mode !== "off";
        return send(200, { ok: true });
      }
      case "revokeAccess": {
        const project = this.projects.find((p) => String(p.id) === String(body.project));
        if (!project) return send(404, { ok: false });
        project.access = { ...project.access, [body.user]: false };
        project.deniedMode = body.mode === "forbidden" ? "forbidden" : "hidden";
        return send(200, { ok: true });
      }
      case "expireToken": {
        this.expiredTokens.add(body.token);
        return send(200, { ok: true });
      }
      case "switchTokenUser": {
        this.tokenUserOverride.set(body.token, body.userId);
        return send(200, { ok: true });
      }
      case "fail": {
        this.failures.push({
          mode: body.mode ?? "network",
          match: body.match,
          times: body.times ?? 1,
          retryAfter: body.retryAfter,
        });
        return send(200, { ok: true, rules: this.failures.length });
      }
      case "delay": {
        this.delays.push({ match: body.match, ms: body.ms });
        return send(200, { ok: true });
      }
      case "clearFailures": {
        this.failures = [];
        this.delays = [];
        return send(200, { ok: true });
      }
      default:
        return send(404, { ok: false, message: `unknown control ${op}` });
    }
  }
}

/** memberProjects：额外生成 N 个 reviewer 可见的成员项目（700 项目发现预算按真实规模验收）。 */
export async function startMockGitLab(datasets, { memberProjects = 0 } = {}) {
  let effective = datasets;
  if (memberProjects > 0) {
    const extra = [];
    for (let i = 0; i < memberProjects; i += 1) {
      extra.push({
        id: 50000 + i,
        name: `Scale Member ${String(i).padStart(4, "0")}`,
        path: `scale/members/member-${String(i).padStart(4, "0")}`,
        access: {},
        member: {},
      });
    }
    effective = { ...datasets, projects: [...datasets.projects, ...extra] };
  }
  return new MockGitLab(effective).start();
}

export function sha256File(content) {
  return createHash("sha256").update(content).digest("hex");
}
