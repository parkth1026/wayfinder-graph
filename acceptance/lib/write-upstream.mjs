import { createServer } from "node:http";

// Loopback platform double. New resources exist only after POST and are read back by their server ID.
export async function startMockPlatformServer(platform) {
  const github = platform === "github";
  const actor = github ? { id: 1026, login: "parkth1026", name: "Park" } : { id: 143, username: "piaotonghu", name: "Park" };
  const resources = new Map();
  const calls = [];
  let sequence = 9000;
  const srv = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1:" + srv.address().port);
    const path = url.pathname.replace(/^\/api\/v4/, "");
    const reply = (status, value, total = Array.isArray(value) ? value.length : 1) => {
      res.writeHead(status, { "Content-Type": "application/json", "X-Page": "1", "X-Per-Page": "100", "X-Next-Page": "", "X-Total-Pages": "1", "X-Total": String(total) });
      res.end(JSON.stringify(value));
    };
    calls.push({ method: req.method, path });
    if (path === "/user") return reply(200, srv.identityMismatch ? { ...actor, id: 0 } : actor);
    const route = path.match(/^\/(?:repositories|projects)\/(\d+)\/issues(?:\/(\d+)\/(?:comments|notes))?$/);
    if (req.method === "GET" && route && !route[2] && srv.snapshotCounts?.has(route[1])) {
      // An unchanged incremental page is empty. The separate unfiltered count still includes the archive.
      if (url.searchParams.has("updated_after") || url.searchParams.has("since")) return reply(200, []);
      const total = srv.snapshotCounts.get(route[1]) +
        [...resources.keys()].filter(key => key.startsWith(path + "/") && /issues\/\d+$/.test(key)).length;
      if (url.searchParams.get("per_page") === "1") return reply(200, [], total);
      return reply(304, [], total);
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
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return srv;
}
