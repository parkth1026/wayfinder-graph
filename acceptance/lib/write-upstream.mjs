import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

function archiveRow(github, issue) {
  const common = {
    title: issue.title, labels: issue.tags, updated_at: issue.updatedAt ?? "2026-12-12T01:00:00Z",
    created_at: issue.createdAt ?? "2026-12-01T00:00:00Z",
  };
  return github ? {
    ...common, number: issue.iid, state: issue.status, body: issue.body, html_url: issue.webUrl,
    assignees: issue.owner ? [{ login: issue.owner }] : [], comments: 1,
  } : {
    ...common, iid: issue.iid, state: issue.status === "closed" ? "closed" : "opened",
    description: issue.body, web_url: issue.webUrl,
    assignees: issue.owner ? [{ username: issue.owner }] : [], user_notes_count: 1,
  };
}

// Loopback platform double. New resources exist only after POST and are read back by their server ID.
export async function startMockPlatformServer(platform, projects, token, snapshots) {
  const github = platform === "github";
  let actor = github ? { id: 1026, login: "parkth1026", name: "Park" } : { id: 143, username: "piaotonghu", name: "Park" };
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
    const authorized = req.headers.authorization === "Bearer " + token ||
      (!github && req.headers["private-token"] === token);
    if (!authorized) return reply(401, { message: "unauthorized" });
    if (path === "/user") return reply(200, srv.identityMismatch ? { ...actor, id: 0 } : actor);
    const member = p => p.membership && p.id !== srv.revokedProject;
    if (github && path === "/user/repos") {
      return reply(200, projects.filter(member).map(p => ({
        id: p.id, name: p.name, full_name: p.path, html_url: p.webUrl, has_issues: true,
      })));
    }
    if (!github && /^\/projects\/\d+$/.test(path)) {
      const project = projects.find(p => "/projects/" + p.id === path);
      if (!project) return reply(404, { message: "not found" });
      return reply(200, {
        id: project.id, name: project.name, path_with_namespace: project.path, web_url: project.webUrl,
        permissions: { project_access: member(project) ? { access_level: 30 } : null, group_access: null },
      });
    }
    const route = path.match(/^\/(?:repositories|projects)\/(\d+)\/issues(?:\/(\d+)\/(?:comments|notes))?$/);
    const scope = path.match(/^\/(?:repositories|projects)\/(\d+)\/issues\b/);
    if (scope) {
      const project = projects.find(p => String(p.id) === scope[1]);
      if (!project || !member(project)) return reply(404, { message: "not found" });
      if (project.id === srv.deniedProject) return reply(403, { message: "denied" });
    }
    if (req.method === "GET" && route && !route[2]) {
      if (url.searchParams.has("updated_after") || url.searchParams.has("since")) return reply(200, []);
      const rows = snapshots[route[1]].map(issue => archiveRow(github, issue));
      for (const [key, record] of resources) {
        if (key.startsWith(path + "/") && /issues\/\d+$/.test(key)) rows.unshift(record);
      }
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
    if (/\/(issues|notes|comments)\/\d+$/.test(path)) return reply(404, { message: "not found" });
    return reply(200, []);
  });
  srv.calls = calls;
  srv.rotateToken = (nextActor = actor) => {
    actor = nextActor;
    token = randomUUID();
    return token;
  };
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return srv;
}
