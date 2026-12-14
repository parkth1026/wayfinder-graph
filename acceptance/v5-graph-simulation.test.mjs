import assert from "node:assert/strict";
import { test } from "node:test";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { buildDomainGraph, fromFixtureDataset, queryProjectStarMap } from "../server/domain/kernel.ts";
import { simulate } from "../web-src/graph-simulation.ts";
import { workflowConflictInput } from "./lib/review-workspace.mjs";

function project(id) {
  const input = fromFixtureDataset(loadIssueFixture(id));
  const data = queryProjectStarMap(buildDomainGraph(input), { status: "all" });
  return new Map(data.nodes.map((n) => [n.iid, n]));
}

const github = "recorded-github-parking-agents-20261129";
test("推演按本仓去重，区分历史、待办和解除阻塞，不改变原关系", () => {
  const nodes = project(github);
  const before = structuredClone(nodes);
  const partial = simulate(nodes, [135, 136, 137, 137]);
  assert.deepEqual(partial.selected, [136, 137]);
  assert.deepEqual(partial.remaining.get(139), [138]);
  assert.deepEqual(partial.ready, []);
  const result = simulate(nodes, [136, 137, 138]);
  assert.deepEqual(result.freed, [139]);
  assert.deepEqual(result.ready, [139]);
  const dependency = simulate(nodes, [142]);
  assert.deepEqual(dependency.freed, [126]);
  assert.deepEqual(dependency.ready, []);
  assert.deepEqual(dependency.downstream, [126, 114, 134, 141]);
  assert.ok(dependency.reasons.get(126).some((x) => x.includes("下级事项未完成")));
  assert.deepEqual(nodes, before);
});

test("未核验、冲突、环和未收录的前置均不能算作可开始", () => {
  const cycle = project("github-dependency-cycle");
  assert.deepEqual(simulate(cycle, [1]).ready, []);
  const nodes = project(github);
  const unknown = project("github-unknown-blocks-incoming-open").get(2);
  const conflict = queryProjectStarMap(buildDomainGraph(workflowConflictInput)).nodes.find(
    (n) => n.conflicts?.length,
  );
  const original = nodes.get(139);
  for (const change of [
    { ready: undefined, human: undefined, uncertain: undefined },
    { uncertain: true },
    { relationsIncomplete: true },
    { unknownBlockers: unknown.unknownBlockers, unknownBlockerCount: unknown.unknownBlockerCount },
    { conflicts: conflict.conflicts },
  ]) {
    nodes.set(139, { ...original, ...change });
    const result = simulate(nodes, [136, 137, 138]);
    assert.deepEqual(result.ready, [], JSON.stringify(change));
    assert.ok(result.reasons.get(139).length);
  }
});
