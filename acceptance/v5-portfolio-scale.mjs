import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { platformApi } from "../fixtures/index.mjs";
import { buildDomainGraph, queryBillboard } from "../server/domain/kernel.ts";
import { startMockGitLab } from "./lib/mockSource.mjs";
import { startBackend } from "./lib/product.mjs";
import { addAndSync } from "./lib/harness.mjs";

test("多仓截断后保留排序较晚的祖先，每个摘要都能从树根抵达", () => {
  const source = platformApi.generateDatasets().issues[104].slice(0, 492);
  const issues = source.map(row => ({
    iid: row.iid, title: row.title, body: row.description, tags: row.labels,
    owner: row.assignees[0] || "", status: row.state === "opened" ? "open" : "closed",
    nativeParentIid: null, nativeBlockedBy: [], bodyBlockedBy: [], workflowStatus: null, webUrl: "",
    updatedAt: row.updated_at, createdAt: row.created_at,
    bodyPartOfIid: row.iid === 1 ? null : row.iid === 2 ? 492 : 1,
  }));
  const graph = buildDomainGraph({ platform: "gitlab", repo: "scale/mega", issues, edges: [] });
  const result = queryBillboard(graph, { sort: "id", status: "all" }, undefined, { portfolio: true });
  const nodes = new Map(result.nodes.map(node => [node.iid, node]));
  assert.equal(nodes.get(2)?.parentIid, 492);
  const visible = new Set(result.rootIids.filter(iid => nodes.has(iid)));
  for (const iid of visible) for (const child of nodes.get(iid).childIids) if (nodes.has(child)) visible.add(child);
  assert.equal(visible.size, result.nodes.length);
});

test("万单仓库的概览保留准确总数，限制摘要传输量，支持直接搜索结果之外的编号", async t => {
  const tmp = join(process.cwd(), "data", "tmp");
  mkdirSync(tmp, { recursive: true });
  const dataDir = mkdtempSync(join(tmp, "v5-portfolio-"));
  const mock = await startMockGitLab(platformApi.generateDatasets());
  let backend;
  t.after(async () => {
    await backend?.stop();
    await mock.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  backend = await startBackend({
    sourceBaseUrl: mock.baseUrl, dataDir, token: "token-reviewer-fixed", backendId: "portfolio-capacity",
    env: { ...process.env, WAYFINDER_REMOTE_WRITES: "0", WAYFINDER_CLI_READS: "0" },
  });
  const { sync } = await addAndSync(backend, mock, "scale/mega");
  assert.equal(sync.json.summary.total, 10000);
  const { accessContext } = (await backend.api("/api/backend")).json;
  async function sample(search = "") {
    const start = performance.now();
    const response = await fetch(backend.baseUrl + "/api/v2/portfolio" + search, {
      headers: { "x-wayfinder-access": encodeURIComponent(JSON.stringify(accessContext)) },
    });
    assert.equal(response.status, 200);
    const raw = await response.text();
    const [project] = JSON.parse(raw).projects;
    const bytes = Buffer.byteLength(raw);
    const ms = Math.round(performance.now() - start);
    t.diagnostic(JSON.stringify({ search, rows: project.nodes.length, matches: project.matchingIids.length, bytes, ms }));
    return { project, bytes };
  }
  const first = await sample();
  const warm = await sample();
  const number = await sample("?q=%239999");
  assert.equal(first.project.totalCount, 10000);
  assert.equal(first.project.matchingIids.length, 10000);
  assert.deepEqual(number.project.matchingIids, [9999]);
  assert.equal(number.project.nodes.find(n => n.iid === 9999).match.source, "编号");
  assert.ok(first.project.nodes.length <= 320 && first.bytes < 512 * 1024);
  assert.ok(warm.project.truncated && warm.bytes < 512 * 1024);
  assert.ok(!number.project.truncated && number.bytes < 32 * 1024);
  const url = backend.baseUrl + "/api/v2/projects/104/star-map?compact=true&analysis=true";
  const initial = await (await fetch(url)).text();
  const { data } = JSON.parse(initial);
  t.diagnostic(JSON.stringify({ summaryBytes: Buffer.byteLength(initial), projected: data.analysis?.nodes.length }));
  assert.equal(data.matchingCount, 6763);
  assert.ok(Buffer.byteLength(initial) < 50000 && data.analysis?.partial);
  const visible = [...data.nodes, ...data.contextNodes, ...data.analysis.nodes];
  assert.equal(data.analysis.focusIid, data.overview.topBlocker.iid);
  const center = visible.find(node => node.iid === data.analysis.focusIid);
  assert.ok(center?.openBlockingIids.length > 0);
  assert.ok(center.openBlockingIids.every(iid => visible.some(node => node.iid === iid)));
  const next = await (await fetch(url + "&focus=9999")).json();
  assert.equal(next.data.analysis.focusIid, 9999);
  assert.equal(next.data.focusIid, 9999);
});
