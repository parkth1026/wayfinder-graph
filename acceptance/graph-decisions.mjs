import assert from "node:assert/strict";
import { test } from "node:test";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { buildDomainGraph, fromFixtureDataset, queryBillboard, queryDependencies, queryProjectStarMap } from "../server/domain/kernel.ts";

function sample(id) {
  return fromFixtureDataset(loadIssueFixture(id));
}

test("A filtered diamond exposes the same unique impact and first checks across views", () => {
  const graph = buildDomainGraph(sample("github-diamond"));
  const filter = { q: "#2" };
  const stars = queryProjectStarMap(graph, filter);
  const board = queryBillboard(graph, filter).nodes.find(n => n.iid === 2).decision;
  const reader = queryDependencies(graph, 2);
  assert.deepEqual(stars.matchingIids, [2]);
  assert.equal(stars.path?.impact, 3);
  assert.equal(stars.path.noOpenPrerequisite, true);
  assert.equal(stars.path.impact, board.impact);
  assert.equal(stars.path.impact, reader.after.count);
  assert.deepEqual(stars.path.tiers, [[0, [2]], [1, [3, 4]], [2, [5]]]);
  const end = queryProjectStarMap(graph, { ...filter, focus: 5 }).path;
  assert.equal(end.beforeCount, 3);
  assert.deepEqual(end.actionable, [2]);
  assert.equal(end.cycle, false);
  assert.equal(queryProjectStarMap(graph).path, undefined);
});

test("Cycles and unresolved upstream evidence never suggest an unsafe first check", async () => {
  const { workflowConflictInput } = await import("./lib/review-workspace.mjs");
  const uncertain = buildDomainGraph(workflowConflictInput);
  const unresolved = queryProjectStarMap(uncertain, { focus: 171 });
  assert.deepEqual(unresolved.path.unknown, [171]);
  assert.equal(unresolved.path.unknownCount, 2);
  assert.deepEqual(unresolved.path.actionable, []);
  assert.equal(unresolved.path.noOpenPrerequisite, false);
  assert.ok(unresolved.unknownEndpoints.some(u => u.projectLocator === "parkth1026/external-core"));
  assert.deepEqual(queryProjectStarMap(uncertain, { focus: 161 }).path.disputed, [161]);
  const input = sample("github-two-hop");
  input.issues.find(i => i.iid === 12).relationsIncomplete = true;
  const path = queryProjectStarMap(buildDomainGraph(input), { focus: 2 }).path;
  assert.deepEqual(path.incomplete, [12]);
  assert.deepEqual(path.actionable, []);
  for (const platform of ["github", "gitlab"]) {
    const graph = buildDomainGraph(sample(platform + "-dependency-cycle"));
    const { path } = queryProjectStarMap(graph, { q: "#1" });
    assert.equal(path.cycle, true);
    assert.equal(path.impact, 2);
    assert.equal(path.beforeCount, 2);
    assert.equal(path.cycle, queryDependencies(graph, 1).cycle);
    assert.deepEqual(path.actionable, []);
    assert.equal(path.tiers.flatMap(([, ids]) => ids).length, 3);
  }
});
