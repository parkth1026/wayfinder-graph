import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

function archiveRow(github, issue) {
  const common = {
    title: issue.title, labels: issue.tags, updated_at: issue.updatedAt ?? "2026-12-12T01:00:00Z",
    created_at: issue.createdAt ?? "2026-12-01T00:00:00Z",
  };
  return github ? {
    ...common, number: issue.id, state: issue.status, body: issue.body, html_url: issue.url,
    assignees: issue.owner ? [{ login: issue.owner }] : [], comments: 1,
  } : {
    ...common, iid: issue.id, state: issue.status === "closed" ? "closed" : "opened",
    description: issue.body || (issue.parent ? "Part of #" + issue.parent : ""), web_url: issue.url,
    assignees: issue.owner ? [{ username: issue.owner }] : [], user_notes_count: 1,
  };
}

// Loopback platform double. New resources exist only after POST and are read back by their server ID.
// options.accounts: additional [{ token, actor }] identities sharing the same project set.
export async function startMockPlatformServer(platform, projects, token, snapshots, options = {}) {
  const github = platform === "github";
  let actor = github ? { id: 1026, login: "parkth1026", name: "Park" } : { id: 143, username: "piaotonghu", name: "Park" };
  const accounts = new Map((options.accounts ?? []).map(account => [account.token, account.actor]));
  const resources = new Map();
  const calls = [];
  let sequence = 9000;
  const srv = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1:" + srv.address().port);
    const path = url.pathname.replace(/^\/api\/v4/, "");
    const reply = (status, value, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(value));
    };
    calls.push({ method: req.method, path });
    const presented = req.headers["private-token"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    const authorized = req.headers.authorization === "Bearer " + token ||
      (!github && req.headers["private-token"] === token) || (accounts.has(presented) && !srv.expiredTokens?.has(presented));
    if (!authorized) return reply(401, { message: "unauthorized" });
    const caller = accounts.get(presented) ?? actor;
    if (path === "/user") return reply(200, srv.identityMismatch ? { ...caller, id: 0 } : caller);
    const member = p => p.membership && p.id !== srv.revokedProject && (!p.members || p.members.includes(caller.id));
    const byPath = github
      ? path.match(/^\/repos\/([^/]+\/[^/]+)$/)?.[1]
      : path.match(/^\/projects\/([^/]+)$/)?.[1];
    if (req.method === "GET" && byPath && !/^\d+$/.test(byPath)) {
      const wanted = decodeURIComponent(byPath).toLowerCase();
      const project = projects.find(p => p.path.toLowerCase() === wanted);
      if (!project || !member(project)) return reply(404, { message: "not found" });
      if (github) return reply(200, {
        id: project.id, name: project.name, full_name: project.path, html_url: project.webUrl,
        has_issues: true, archived: false, permissions: { push: !srv.rejectWrite },
      });
      return reply(200, {
        id: project.id, name: project.name, path_with_namespace: project.path, web_url: project.webUrl,
        name_with_namespace: project.path, archived: false, issues_enabled: true,
        permissions: { project_access: { access_level: srv.rejectWrite ? 10 : 30 }, group_access: null },
      });
    }
    if (github && path === "/user/repos") {
      return reply(200, projects.filter(member).map(p => ({
        id: p.id, name: p.name, full_name: p.path, html_url: p.webUrl, has_issues: true,
      })));
    }
    const projectPrefix = github ? "/repositories/" : "/projects/";
    if (req.method === "GET" && path.startsWith(projectPrefix) && /^\d+$/.test(path.slice(projectPrefix.length))) {
      const project = projects.find(p => projectPrefix + p.id === path);
      if (!project) return reply(404, { message: "not found" });
      const canWrite = member(project) && !srv.rejectWrite;
      if (github) return reply(200, {
        id: project.id, archived: false, has_issues: true, permissions: { push: canWrite },
      });
      return reply(200, {
        id: project.id, name: project.name, path_with_namespace: project.path, web_url: project.webUrl,
        archived: false, issues_enabled: true,
        permissions: { project_access: member(project) ? { access_level: canWrite ? 30 : 10 } : null, group_access: null },
      });
    }
    const route = path.match(/^\/(?:repositories|projects)\/(\d+)\/issues(?:\/(\d+)\/(?:comments|notes))?$/);
    const scope = path.match(/^\/(?:repositories|projects)\/(\d+)\/issues\b/);
    if (scope) {
      const project = projects.find(p => String(p.id) === scope[1]);
      if (!project || !member(project)) return reply(404, { message: "not found" });
      if (project.id === srv.deniedProject) return reply(403, { message: "denied" });
    }
    const paginate = rows => {
      const size = Number(url.searchParams.get("per_page") || 100);
      const page = Number(url.searchParams.get("page") || 1);
      const next = page * size < rows.length ? String(page + 1) : "";
      const batch = rows.slice((page - 1) * size, page * size);
      if (github) {
        url.searchParams.set("page", next);
        return reply(200, batch, next ? { Link: '<' + url.href + '>; rel="next"' } : {});
      }
      return reply(200, batch, {
        "X-Page": String(page), "X-Per-Page": String(size), "X-Next-Page": next,
        "X-Total-Pages": String(Math.ceil(rows.length / size)), "X-Total": String(rows.length),
      });
    };
    if (req.method === "GET" && route && !route[2]) {
      // 500 而非 503：自建主机遇 503 会进入准入冷却，此处只模拟一次同步失败
      if (srv.failIssueList?.has(Number(route[1])) && url.searchParams.get("per_page") !== "1") return reply(500, { message: "internal error" });
      if (url.searchParams.has("updated_after") || url.searchParams.has("since")) return reply(200, []);
      const rows = snapshots[route[1]].issues.map(issue => archiveRow(github, issue));
      for (const [key, record] of resources) {
        if (key.startsWith(path + "/") && /issues\/\d+$/.test(key)) rows.unshift(record);
      }
      return paginate(rows);
    }
    const relation = github
      ? path.match(/^\/repositories\/(\d+)\/issues\/(\d+)\/(parent|sub_issues|dependencies\/(?:blocked_by|blocking))$/)
      : path.match(/^\/projects\/(\d+)\/issues\/(\d+)\/(links)$/);
    if (req.method === "GET" && relation) {
      const [, project, number, resource] = relation;
      const { issues, edges } = snapshots[project];
      const iid = Number(number);
      const issue = issues.find(row => row.id === iid) ?? resources.get(path.slice(0, -resource.length - 1));
      if (!issue) return reply(404, { message: "not found" });
      if (github) {
        const ref = (id, repository = url.origin + "/repositories/" + project) =>
          ({ number: id, repository_url: repository });
        if (resource === "parent") {
          return issue.parent ? reply(200, ref(issue.parent)) : reply(404, { message: "no parent" });
        }
        if (resource === "sub_issues") {
          return paginate(issues.filter(row => row.parent === iid).map(row => ref(row.id)));
        }
        const incoming = resource === "dependencies/blocked_by";
        return paginate(edges.filter(e => e.kind === "blocks" && (incoming ? e.to : e.from) === iid)
          .map(e => ref(incoming ? e.from : e.to, e.repository)));
      }
      const links = [];
      for (const edge of edges) {
        if (edge.from !== iid && edge.to !== iid) continue;
        if (edge.kind === "blocks" && /Blocked by/i.test(edge.evidence)) continue;
        const outgoing = edge.from === iid;
        links.push({
          project_id: Number(project), iid: outgoing ? edge.to : edge.from,
          link_type: edge.kind === "relates" ? "relates_to" : outgoing ? "blocks" : "is_blocked_by",
        });
      }
      return paginate(links);
    }
    if (req.method === "POST" && route) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      if (srv.rejectWrite) return reply(403, { message: "denied" });
      const id = ++sequence;
      const iid = route[2] ? Number(route[2]) : id;
      const record = { ...payload, id, project_id: Number(route[1]), created_at: new Date().toISOString(),
        ...(github ? { user: actor, number: iid, issue_url: url.origin + "/repositories/" + route[1] + "/issues/" + iid }
                   : { author: actor, iid, noteable_iid: iid }) };
      const readPath = (github ? path.replace(/\/\d+\/comments$/, "/comments") : path) + "/" + id;
      resources.set(readPath, record);
      return reply(201, srv.missingReceipt ? {} : record);
    }
    if (resources.has(path)) {
      if (srv.failReadback) return reply(503, {});
      const item = resources.get(path);
      if (srv.wrongActor) return reply(200, { ...item, user: {id:0}, author: {id:0} });
      if (srv.wrongContent) return reply(200, { ...item, body: "", description: "" });
      return reply(200, srv.corruptReadback ? { ...item, id: 1 } : item);
    }
    if (req.method === "GET" && route && route[2]) return paginate([]);
    return reply(404, { message: "not found" });
  });
  srv.calls = calls;
  srv.seedIssue = (project, row) => {
    const prefix = github ? "/repositories/" : "/projects/";
    resources.set(prefix + project + "/issues/" + (github ? row.number : row.iid), row);
  };
  srv.rotateToken = (nextActor = actor) => {
    actor = nextActor;
    token = randomUUID();
    return token;
  };
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return srv;
}
