// Decision views must use full-project evidence even when the query hides that evidence.
import assert from "node:assert/strict";
import { loadIssueFixture } from "../../fixtures/index.mjs";
import { buildDomainGraph, fromFixtureDataset, queryBillboard, queryProjectStarMap } from "./kernel.ts";

function load(id) {
  return buildDomainGraph(fromFixtureDataset(loadIssueFixture(id)));
}

for (const platform of ["github", "gitlab"]) {
  const ring = load(platform + "-dependency-cycle");
  const cyclic = queryBillboard(ring, { action: "cycle" });
  assert.deepEqual(cyclic.matchingIids, [1, 2, 3]);
  assert(cyclic.nodes.every(n => n.decision.impact === 2 && !n.decision.ready));

  const diamond = load(platform + "-diamond");
  const ranked = queryBillboard(diamond, { action: "impact", sort: "impact" });
  const first = ranked.nodes.filter(n => n.isHit)[0];
  assert.equal(first.iid, 2);
  assert.equal(first.decision.impact, 3, "shared downstream endpoint counts only once");
  assert.equal(ranked.overview.topBlocker.count, 3);

  const unknown = load(platform + "-unknown-blocks-incoming-open");
  const risk = queryBillboard(unknown, { blocked: "unknown" });
  assert(risk.matchingIids.length);
  for (const query of [{ blocked: "no" }, { action: "ready" }]) {
    const ids = queryBillboard(unknown, query).matchingIids;
    assert(risk.matchingIids.every(i => !ids.includes(i)), "unknown must not be treated as clear");
  }
}

const graph = load("recorded-github-parking-agents-20261129");
const list = queryBillboard(graph);
assert.equal(list.matchingIids.length, 47);
assert.equal(list.rootIids.length, 15);
assert.equal(list.overview.topBlocker.iid, 142);
assert.equal(list.overview.topBlocker.count, 4);
const full = queryBillboard(graph, { status: "all" });
const issue = queryBillboard(graph, { q: "#141" });
assert.deepEqual(issue.matchingIids, [141]);
assert.deepEqual(issue.visibleIids, [100, 141]);
const root = issue.nodes.find(n => n.iid === 100);
assert(root.isAncestorContext && root.autoExpanded);
assert.deepEqual(root.decision, full.nodes.find(n => n.iid === 100).decision);
assert.equal(root.decision.progress.total, 25);
assert.equal(root.decision.progress.closed, 5);
assert.equal(root.decision.activity.iid, 100, "the goal itself has the latest update");
assert.equal(list.nodes.find(n => n.iid === 15).decision.activity.iid, 125);
assert.equal(list.nodes.find(n => n.iid === 103).decision.activity.iid, 103, "goal without children");
const gl = load("recorded-gitlab-aes-agent-20261129");
const goal18 = () => queryBillboard(gl, { q: "#18" }).nodes.find(n => n.iid === 18);
const closed46 = gl.issuesById.get(46).input;
assert.equal(closed46.status, "closed");
assert.deepEqual(goal18().decision.activity, { iid: 46, updatedAt: closed46.updatedAt },
  "a filtered-out closed child can be the most recent activity");
closed46.updatedAt = null;
assert.equal(goal18().decision.activity, null, "incomplete dates must not imply a stale goal");
assert.deepEqual(queryBillboard(graph, { q: "lease", scope: "title" }).matchingIids, [119]);
const searched = queryBillboard(graph, { q: "lease" });
assert.equal(searched.nodes[0].iid, 119);
assert(searched.nodes.some(n => n.match?.source === "正文" && /lease/i.test(n.match.excerpt)));
const url = graph.issuesById.get(141).input.webUrl;
assert.deepEqual(queryBillboard(graph, { q: url + "#comment" }).matchingIids, [141]);
assert.deepEqual(queryBillboard(graph, { q: url.replace("github.com", "example.com") }).matchingIids, []);

const star = queryProjectStarMap(graph, { q: "141" });
assert.deepEqual(star.matchingIids, [141]);
assert.deepEqual(star.nodes.map(n => n.iid), [141]);
for (const [from, to] of [[142, 126], [126, 141]]) {
  assert(star.contextNodes.some(n => n.iid === from));
  assert(star.contextEdges.some(e => e.kind === "blocks" && e.from === from && e.to === to));
}

for (const f of [
  { type: "map" }, { map: "100" }, { map: "none", owner: "none" },
  { blocked: "yes" }, { blocked: "no" }, { owner: "parkth1026" }, { q: "lease" },
  ...Object.keys(list.overview.actions).map(action => ({ action, status: action === "recent" ? "all" : "open" })),
]) {
  const bb = queryBillboard(graph, f);
  assert.deepEqual(bb.matchingIids, queryProjectStarMap(graph, f).matchingIids);
  if (f.action) assert.equal(bb.matchingIids.length, list.overview.actions[f.action]);
  assert.deepEqual(bb.overview, list.overview);
}
assert.equal(queryBillboard(graph, { type: "map" }).matchingIids.length, 11);
assert.equal(queryBillboard(graph, { blocked: "yes" }).matchingIids.length, 7);
assert.deepEqual(queryBillboard(graph, { sort: "id" }).nodes.map(n => n.iid), list.matchingIids);
for (const field of ["map", "sort", "action", "blocked", "scope", "type"]) {
  assert.throws(() => queryBillboard(graph, { [field]: "invalid" }), /非法/);
}
console.log("PASS · project signals, hierarchy, filtering, query provenance, graph context, cycles and unknowns");
