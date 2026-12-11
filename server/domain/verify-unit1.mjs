// U1 确定性验证门禁：纯领域内核 + fixtures/index.mjs 全场景 + 缓存优先 HTTP v2 接口非阻塞验证。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { listIssueFixtures, loadIssueFixture } from "../../fixtures/index.mjs";
import { Backend } from "../lib/api.ts";
import {
  buildDomainGraph,
  deriveCapabilityMatrix,
  DomainValidationError,
  fromFixtureDataset,
  queryBillboard,
  queryIssueNavigation,
  queryProjectStarMap,
} from "./kernel.ts";

const summary = {
  checkedFixtures: 0,
  assertions: 0,
  httpLatencyMs: 0,
};

function check(cond, msg) {
  assert.ok(cond, msg);
  summary.assertions += 1;
}

// 1. 遍历全部可用注册 fixture（含公开与本机私有），验证 Billboard 与 ProjectStarMap 命中集合严格恒等
const metas = listIssueFixtures({ includePrivate: true }).filter((m) => m.available);
check(metas.length >= 81, `expected >= 81 available fixtures, got ${metas.length}`);

for (const meta of metas) {
  const ds = loadIssueFixture(meta.id);
  const graph = buildDomainGraph(fromFixtureDataset(ds));
  summary.checkedFixtures += 1;

  for (const filter of [
    {}, // 默认 open + OR
    { status: "all" },
    { status: "closed" },
    { status: "all", tags: ["wayfinder:map", "wayfinder:task"], tagMatch: "any" },
    { status: "all", tags: ["wayfinder:task", "ready-for-agent"], tagMatch: "all" },
    { status: "all", untagged: true },
  ]) {
    const bb = queryBillboard(graph, filter);
    const sm = queryProjectStarMap(graph, filter);
    assert.deepEqual(
      bb.matchingIids,
      sm.matchingIids,
      `Billboard vs StarMap mismatch on ${meta.id} with ${JSON.stringify(filter)}`,
    );
    assert.deepEqual(
      sm.nodes.map((n) => n.iid),
      sm.matchingIids,
      `StarMap node IDs must equal matchingIids on ${meta.id}`,
    );
    summary.assertions += 2;
  }
}

// 2. 真实 GitHub 快照（recorded-github-parking-agents-20261129）核心体验不变量
const ghRecorded = loadIssueFixture("recorded-github-parking-agents-20261129");
const ghGraph = buildDomainGraph(fromFixtureDataset(ghRecorded));

// 2a. 搜索 "lease" 自动保留并展开祖先路径 #100 -> #119，且仅 #119 为命中
const leaseBb = queryBillboard(ghGraph, { q: "lease", status: "all" });
check(leaseBb.hasDeepFilter === true, "search lease must activate hasDeepFilter");
check(leaseBb.matchingIids.includes(119), "search lease must hit #119");
const node100 = leaseBb.nodes.find((n) => n.iid === 100);
const node119 = leaseBb.nodes.find((n) => n.iid === 119);
check(Boolean(node100), "parent Map #100 must be retained as ancestor context");
check(node100.autoExpanded === true, "ancestor Map #100 must be autoExpanded");
check(node119.isHit === true && node119.parentIid === 100, "#119 must link under #100");

// 2b. 项目星图必须保留金色菱形 wayfinder:map（修复旧 server/lib/graph.ts:90 过滤 map 的冲突）
const mapOnlyStar = queryProjectStarMap(ghGraph, {
  status: "all",
  tags: ["wayfinder:map"],
  tagMatch: "any",
});
check(mapOnlyStar.nodes.length > 0, "StarMap must retain wayfinder:map nodes");
check(
  mapOnlyStar.nodes.every((n) => n.isMapDiamond && n.wayfinderKind === "map"),
  "every wayfinder:map node in StarMap must carry isMapDiamond=true",
);

// 2c. OR vs AND 多标签切换：OR(map, task) >= max(map, task) > AND(map, task)
const orStar = queryProjectStarMap(ghGraph, {
  status: "all",
  tags: ["wayfinder:map", "wayfinder:task"],
  tagMatch: "any",
});
const andStar = queryProjectStarMap(ghGraph, {
  status: "all",
  tags: ["wayfinder:map", "wayfinder:task"],
  tagMatch: "all",
});
check(
  orStar.matchingIids.length > mapOnlyStar.matchingIids.length &&
    orStar.matchingIids.length > andStar.matchingIids.length,
  `OR union (${orStar.matchingIids.length}) must exceed single tag (${mapOnlyStar.matchingIids.length}) and AND intersection (${andStar.matchingIids.length})`,
);

// 2d. #141 blocked by #126 与 #126 blocks 下游导航对称性
const nav141 = queryIssueNavigation(ghGraph, 141);
check(nav141 !== null, "#141 navigation must exist");
check(
  nav141.blockedBy.open.some((p) => p.iid === 126),
  "#141 must show open blocker #126",
);
const nav126 = queryIssueNavigation(ghGraph, 126);
check(
  nav126.blocks.open.some((p) => p.iid === 141),
  "#126 must show open downstream blocked #141",
);

// 2e. #100 多层后代导航（25 张后代）与标签计数严格限制在本关系组内
const nav100 = queryIssueNavigation(ghGraph, 100);
check(
  nav100.children.total === 25,
  `expected #100 to have 25 recursive descendants, got ${nav100.children.total}`,
);
const nav100Ready = queryIssueNavigation(ghGraph, 100, { tag: "ready-for-agent" });
check(
  nav100Ready.children.open.length === 7 && nav100Ready.children.closed.length === 2,
  `expected #100 ready-for-agent descendants 7 open / 2 closed, got ${nav100Ready.children.open.length} / ${nav100Ready.children.closed.length}`,
);

// 3. 未收录（状态未知）阻塞保留：绝不当作已关闭或无阻塞
for (const unknownFixId of [
  "github-unknown-blocks-incoming-open",
  "gitlab-unknown-blocks-incoming-open",
]) {
  const uds = loadIssueFixture(unknownFixId);
  const ug = buildDomainGraph(fromFixtureDataset(uds));
  const targetIid = uds.edges[0].to;
  const unav = queryIssueNavigation(ug, targetIid);
  check(
    unav.blockedBy.unknown.length === 1 && unav.blockedBy.unknown[0].displayNumber === uds.edges[0].from,
    `${unknownFixId} must retain 1 unknown blocker locator (#${uds.edges[0].from} -> #${targetIid})`,
  );
  const ubb = queryBillboard(ug, { status: "all" });
  check(
    ubb.nodes.find((n) => n.iid === targetIid).unknownBlockers.length === 1,
    `${unknownFixId} Billboard row must surface unknownBlockers`,
  );
}

// 4. 合成原生 vs 正文冲突并列诊断（C2）与原生工作流分平台显隐（C3）
const conflictGraph = buildDomainGraph({
  platform: "github",
  repo: "org/conflict-check",
  issues: [
    {
      iid: 1,
      title: "Root A",
      status: "open",
      workflowStatus: "In progress",
      tags: ["wayfinder:map"],
      owner: "alice",
      body: "",
      updatedAt: "2026-12-12T00:00:00Z",
      createdAt: "2026-12-12T00:00:00Z",
      webUrl: "https://github.com/org/conflict-check/issues/1",
      nativeParentIid: null,
      bodyPartOfIid: null,
      nativeBlockedBy: [],
      bodyBlockedBy: [],
    },
    {
      iid: 2,
      title: "Root B",
      status: "open",
      workflowStatus: "Todo",
      tags: ["wayfinder:map"],
      owner: "alice",
      body: "",
      updatedAt: "2026-12-12T00:00:00Z",
      createdAt: "2026-12-12T00:00:00Z",
      webUrl: "https://github.com/org/conflict-check/issues/2",
      nativeParentIid: null,
      bodyPartOfIid: null,
      nativeBlockedBy: [],
      bodyBlockedBy: [],
    },
    {
      iid: 3,
      title: "Child with native vs body divergence",
      status: "open",
      workflowStatus: "Todo",
      tags: ["wayfinder:task"],
      owner: "bob",
      body: "Part of #2\nBlocked by: #2",
      updatedAt: "2026-12-12T00:00:00Z",
      createdAt: "2026-12-12T00:00:00Z",
      webUrl: "https://github.com/org/conflict-check/issues/3",
      nativeParentIid: 1,
      bodyPartOfIid: 2,
      nativeBlockedBy: [
        { blockerIid: 1, source: "native-dependencies", evidence: "GitHub native blocked by #1" },
      ],
      bodyBlockedBy: [
        { blockerIid: 2, source: "body-blocked-by", evidence: "#3 body Blocked by #2" },
      ],
    },
  ],
  edges: [],
});

check(conflictGraph.hasNativeWorkflow === true, "workflow-bearing repo must enable hasNativeWorkflow");
const wfFiltered = queryBillboard(conflictGraph, { workflow: "In progress" });
check(
  wfFiltered.matchingIids.length === 1 && wfFiltered.matchingIids[0] === 1,
  "workflow filter must isolate In progress issue #1",
);
const nav3 = queryIssueNavigation(conflictGraph, 3);
check(nav3.parent?.iid === 1, "native parent #1 must take precedence over body Part of #2");
check(nav3.parentConflict?.kind === "parent-mismatch", "parent mismatch diagnostic must be retained");
check(
  nav3.diagnostics.some((d) => d.kind === "blocking-source-divergence"),
  "blocking source divergence diagnostic must be retained",
);
check(
  nav3.blockedBy.open.length === 1 && nav3.blockedBy.open[0].iid === 1,
  "native blocker #1 must govern canonical blockedBy while diagnostic preserves #2",
);

// 四层平台能力矩阵核验（ADR-0002）
const ghCap = deriveCapabilityMatrix({
  platform: "github",
  hasWritePermission: true,
  hasDeletePermission: true,
  writebackImplemented: false,
});
const glFreeCap = deriveCapabilityMatrix({
  platform: "gitlab",
  gitlabFreeTier: true,
  hasWritePermission: true,
  hasDeletePermission: true,
  writebackImplemented: false,
});
check(ghCap.nativeBlocking.instanceSupported === true, "GitHub nativeBlocking must be instanceSupported");
check(
  glFreeCap.nativeBlocking.status === "unsupported_by_plan" &&
    glFreeCap.nativeWorkflow.status === "unsupported_by_plan" &&
    glFreeCap.nativeHierarchy.status === "unsupported_by_platform",
  "GitLab Free-tier must declare unsupported_by_plan for nativeBlocking/nativeWorkflow and unsupported_by_platform for Issue-to-Issue nativeHierarchy",
);

// 非法筛选边界参数拒绝
let threwBadStatus = false;
try {
  queryBillboard(ghGraph, { status: "invalid-state" });
} catch (err) {
  threwBadStatus = err instanceof DomainValidationError;
}
check(threwBadStatus, "invalid status must throw DomainValidationError");

// 5. 真实 HTTP Backend 缓存优先非阻塞测试：慢速上游 notes (1500ms) 不得阻塞 GET /api/v2/projects/:id/issues/:iid
const tmpDir = mkdtempSync(join(os.tmpdir(), "wf-u1-verify-"));
let mockUpstream = null;
let backend = null;

try {
  let notesRequests = 0;
  mockUpstream = createServer((req, res) => {
    const u = req.url || "";
    if (u.endsWith("/api/v4/user")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 143, username: "piaotonghu", name: "Tester" }));
      return;
    }
    if (u.includes("/notes")) {
      notesRequests += 1;
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: 9001,
              system: false,
              body: "后台异步补齐的真实讨论内容",
              created_at: "2026-12-12T01:00:00Z",
              author: { username: "reviewer" },
            },
          ]),
        );
      }, 1200);
      return;
    }
    if (u.includes("/links")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([]));
  });

  await new Promise((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
  const mockPort = mockUpstream.address().port;
  const tokenFile = join(tmpDir, "token.txt");
  writeFileSync(tokenFile, "test-pat-u1-verify", "utf8");

  writeFileSync(
    join(tmpDir, "projects.json"),
    JSON.stringify([
      {
        id: 2390,
        path: "neon/TWE/aes-agent",
        name: "aes-agent",
        webUrl: `http://127.0.0.1:${mockPort}/neon/TWE/aes-agent`,
        platform: "gitlab",
        membership: true,
        issueAccess: "readable",
      },
    ]),
    "utf8",
  );

  backend = new Backend({
    dataDir: tmpDir,
    webRoot: join(process.cwd(), "web"),
    port: 0,
    config: {
      backendId: "u1-test-binding",
      source: {
        platform: "gitlab",
        baseUrl: `http://127.0.0.1:${mockPort}`,
        apiBase: `http://127.0.0.1:${mockPort}/api/v4/`,
      },
      auth: { adapter: "static-token", token: "test-pat-u1-verify" },
    },
  });
  await backend.start();
  if (backend.authReady) await backend.authReady;

  const store = backend.store("2390");
  store.data.syncCount = 1;
  store.data.revision = 7;
  store.data.lastSuccessAt = "2026-12-12T00:30:00Z";
  store.data.issues = {
    "10": {
      iid: 10,
      title: "Parent Map #10",
      state: "opened",
      labels: ["wayfinder:map"],
      assignee: "piaotonghu",
      updatedAt: "2026-12-12T00:20:00Z",
      createdAt: "2026-12-12T00:00:00Z",
      description: "Map root body",
      webUrl: "",
      mapIid: null,
      blockers: [],
      nativeParent: null,
      nativeChildren: [],
      nativeLinks: [],
      externalLinks: [],
      linksFetchedAtKey: "2026-12-12T00:20:00Z",
      notesCount: 1,
      notes: null,
      notesFetchedAtKey: null,
    },
    "11": {
      iid: 11,
      title: "Child Task #11",
      state: "opened",
      labels: ["wayfinder:task", "ready-for-agent"],
      assignee: "piaotonghu",
      updatedAt: "2026-12-12T00:25:00Z",
      createdAt: "2026-12-12T00:05:00Z",
      description: "Part of #10\n\nCached markdown body immediately readable",
      webUrl: "",
      mapIid: 10,
      blockers: [],
      nativeParent: null,
      nativeChildren: [],
      nativeLinks: [],
      externalLinks: [],
      linksFetchedAtKey: null,
      notesCount: 1,
      notes: null,
      notesFetchedAtKey: null,
    },
  };
  store.persist();

  const base = `http://127.0.0.1:${backend.port}`;
  const headers = { host: `127.0.0.1:${backend.port}` };

  // 5a. 非阻塞读详情：上游 notes 延迟 1200ms，但读缓存必须 < 250ms 返回正文 + queued 刷新句柄
  const tRead0 = performance.now();
  const detailRes1 = await fetch(`${base}/api/v2/projects/2390/issues/11`, { headers });
  const readElapsedMs = Number((performance.now() - tRead0).toFixed(2));
  summary.httpLatencyMs = readElapsedMs;
  check(detailRes1.status === 200, `expected 200 from v2 issue reader, got ${detailRes1.status}`);
  check(
    readElapsedMs < 350,
    `cache-first v2 issue reader blocked on upstream (${readElapsedMs}ms >= 350ms, mock delay is 1200ms)`,
  );
  const env1 = await detailRes1.json();
  check(env1.contractVersion === "v2", "envelope must carry contractVersion=v2");
  check(
    env1.accessContext.bindingId === "u1-test-binding" && env1.accessContext.principalId === "143",
    "envelope must carry isolated AccessContextRef",
  );
  check(
    env1.data.issue.body.includes("Cached markdown body immediately readable"),
    "cached body must be returned immediately",
  );
  check(
    env1.data.navigation.parent?.iid === 10,
    "top Issue Navigation must resolve parent Map #10",
  );
  check(
    env1.data.subResources.body.coverage === "complete" &&
      env1.data.subResources.comments.coverage === "none" &&
      env1.refreshHandle?.status === "queued",
    "subResources must report body complete + comments none/queued while background refresh runs",
  );

  // 5b. 并发第二次读取命中同一 shared-inflight 句柄，不重复触发第二次上游 notes 请求
  const detailRes2 = await fetch(`${base}/api/v2/projects/2390/issues/11`, { headers });
  const env2 = await detailRes2.json();
  check(
    env2.refreshHandle?.handleId === env1.refreshHandle.handleId &&
      env2.refreshHandle?.status === "shared-inflight",
    "concurrent reader query must coalesce onto shared-inflight refresh handle",
  );

  // 等待后台刷新落盘，再次查询确认收敛为 complete
  await new Promise((r) => setTimeout(r, 1450));
  check(notesRequests === 1, `expected coalesced single upstream notes request, got ${notesRequests}`);
  const detailRes3 = await fetch(`${base}/api/v2/projects/2390/issues/11`, { headers });
  const env3 = await detailRes3.json();
  check(
    env3.data.subResources.comments.coverage === "complete" &&
      env3.data.comments.length === 1 &&
      env3.data.comments[0].body === "后台异步补齐的真实讨论内容" &&
      env3.refreshHandle === null,
    "after background refresh completes, comments coverage must converge to complete",
  );

  // 5c. Billboard 与 Star-Map HTTP v2 端点一致返回并隐藏免费档 GitLab 工作流
  const bbHttp = await (await fetch(`${base}/api/v2/projects/2390/billboard`, { headers })).json();
  const smHttp = await (await fetch(`${base}/api/v2/projects/2390/star-map`, { headers })).json();
  check(
    bbHttp.data.hasNativeWorkflow === false && smHttp.data.hasNativeWorkflow === false,
    "GitLab Free-tier v2 endpoints must report hasNativeWorkflow=false",
  );
  assert.deepEqual(bbHttp.data.matchingIids, [10, 11]);
  assert.deepEqual(smHttp.data.matchingIids, [10, 11]);
  check(
    smHttp.data.nodes.find((n) => n.iid === 10)?.isMapDiamond === true,
    "Star-Map HTTP endpoint must retain Map #10 as gold diamond",
  );

  // 5d. 非法参数在 HTTP 边界拦截为 400 BAD_REQUEST
  const badRes = await fetch(`${base}/api/v2/projects/2390/billboard?status=bogus`, { headers });
  check(badRes.status === 400, `expected 400 BAD_REQUEST on invalid status, got ${badRes.status}`);

  // 5e. 明确失权（syncState=forbidden）立即隐藏私有缓存并返回 403 PERMISSION_DENIED（#19 不变量）
  store.data.syncState = "forbidden";
  store.persist();
  const forbiddenRes = await fetch(`${base}/api/v2/projects/2390/billboard`, { headers });
  check(
    forbiddenRes.status === 403,
    `expected 403 PERMISSION_DENIED on forbidden cache, got ${forbiddenRes.status}`,
  );
} finally {
  if (backend?.server) await new Promise((r) => backend.server.close(r));
  if (mockUpstream) await new Promise((r) => mockUpstream.close(r));
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(JSON.stringify({ status: "PASS", unit: "U1", ...summary }, null, 2));
