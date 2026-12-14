import assert from "node:assert/strict";
import { test } from "node:test";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { hasPrivateGitLab, startReviewWorkspace } from "./lib/review-workspace.mjs";

async function get(url, options) {
  const response = await fetch(url, options);
  assert.equal(response.status, 200, new URL(url).pathname);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

const headersFor = access => ({ "x-wayfinder-access": encodeURIComponent(JSON.stringify(access)) });

test("分析入口只补充未传输的关系与命中，焦点和快速筛选不改变原始投影", async t => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(ws.close);
  const url = ws.ghEntry + "api/v2/projects/1001/star-map?";
  const full = await get(url + "status=all");
  const selected = await get(url + "focus=142&status=open");
  const projected = await get(url + "focus=142&status=open&analysis=true");
  assert.equal(selected.data.analysis, undefined);
  assert.notEqual(projected.resourceKey, selected.resourceKey);
  const { analysis, ...original } = projected.data;
  assert.deepEqual(original, selected.data);
  assert.equal(analysis.partial, false);
  assert.equal(projected.commitSerial, full.commitSerial);
  const nodes = [...original.nodes, ...original.contextNodes, ...analysis.nodes].sort((a,b) => a.iid - b.iid);
  assert.deepEqual(nodes, full.data.nodes);
  assert.deepEqual(analysis.matchingIids, nodes.filter(n => n.status === "open").map(n => n.iid));
  const byKey = (a,b) => a.from-b.from || a.to-b.to || a.kind.localeCompare(b.kind);
  assert.deepEqual([...original.edges, ...original.contextEdges, ...analysis.edges].sort(byKey), full.data.edges.sort(byKey));
  assert.equal((await get(url + "status=all&analysis=true")).data.analysis, undefined);
});

test("GitLab 合流边保留首条 Blocked by 原文，阅读与星图用同一组依据", { skip: !hasPrivateGitLab }, async t => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(ws.close);
  const { issues } = loadIssueFixture("recorded-gitlab-aes-agent-20261129");
  const root = ws.glEntry + "api/v2/projects/2390/";
  const { dependencies } = (await get(root + "issues/115")).data;
  const { edges } = (await get(root + "star-map?status=all")).data;
  assert.equal(dependencies.after.count, 7);
  assert.equal(dependencies.edges.length, 16);
  for (const edge of dependencies.edges) {
    const expected = issues.find(i => i.id === edge.to).body.match(/^Blocked by[^\r\n]*/m)?.[0];
    assert.ok(expected && edge.evidence.includes(expected), "缺少前置依据 #" + edge.to);
    assert.deepEqual(edge, edges.find(e => e.from === edge.from && e.to === edge.to && e.kind === "blocks"));
  }
});

test("交接按来源仓库读取锁定目标，拒绝不同授权代次和未确认的读取权限", async t => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(ws.close);
  const { accessContext } = await get(ws.ghEntry + "api/backend");
  const url = ws.ghEntry + "api/v2/projects/1001/issues/142";
  const reader = await get(url, { headers: headersFor(accessContext) });
  assert.equal(reader.data.issue.iid, 142);
  assert.equal(reader.data.issue.projectId, "1001");
  const stale = headersFor({ ...accessContext, authGeneration: accessContext.authGeneration + 1 });
  assert.equal((await fetch(url, { headers: stale })).status, 409);
  assert.equal((await fetch(url.replace("/1001/", "/9999/"), { headers: stale })).status, 409);
  ws.ghBackend.findProject("1001").issueAccess = "unchecked";
  assert.equal((await fetch(url, { headers: headersFor(accessContext) })).status, 403);
});

test("GitLab 工作项原链接保留平台、仓库、编号，旧仓或其他主机的同号链接不命中", async t => {
  const ws = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(ws.close);
  const { accessContext } = await get(ws.glBase + "/api/backend");
  const project = ws.glBackend.findProject("2390");
  const iid = hasPrivateGitLab ? 115 : 1;
  const link = project.webUrl + "/-/work_items/" + iid;
  const store = ws.glBackend.store("2390");
  if (!hasPrivateGitLab) store.issue(iid).webUrl = link;
  const read = async q => (await get(ws.glBase + "/api/v2/portfolio?q=" + encodeURIComponent(q),
    { headers: headersFor(accessContext) })).projects[0];
  const found = await read(link);
  assert.deepEqual(found.matchingIids, [iid]);
  assert.equal(found.nodes.find(n => n.iid === iid).webUrl, link);
  assert.deepEqual((await read(link.replace("work_items", "issues") + "?from=browser#note")).matchingIids, [iid]);
  assert.deepEqual((await read(link.replace(project.path, "other/project"))).matchingIids, []);
  const wrong = link.replace(new URL(link).host, "other.invalid");
  store.issue(iid).webUrl = wrong;
  store.persist();
  assert.deepEqual((await read(wrong)).matchingIids, []);
  const original = await read("#" + iid);
  assert.equal(original.nodes.find(n => n.iid === iid).webUrl, link.replace("work_items", "issues"));
});

test("未核验和未同步项目保留入口，不暴露缓存。已撤权项目退出汇总", async t => {
  const ws = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(ws.close);
  const { accessContext } = await get(ws.ghBase + "/api/backend");
  const read = async () => (await get(ws.ghBase + "/api/v2/portfolio", { headers: headersFor(accessContext) })).projects;
  ws.ghBackend.findProject("1001").issueAccess = "unknown";
  ws.ghBackend.store("1002").data.syncCount = 0;
  const pending = await read();
  assert.equal(pending.length, 2);
  for (const project of pending) {
    assert.equal(project.available, false);
    assert.equal(project.resourceState.permissionState, "unverified");
    assert.equal(project.nodes.length, 0);
    assert.equal(project.overview.topBlocker, null);
  }
  ws.ghBackend.findProject("1001").issueAccess = "readable";
  ws.ghBackend.store("1001").data.syncState = "forbidden";
  ws.ghBackend.markNonMember("1002");
  assert.deepEqual(await read(), []);
});

test("AI 可接手和风险目标的统计都能精确筛出原事项", async t => {
  const ws = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(ws.close);
  const { accessContext } = await get(ws.ghBase + "/api/backend");
  const read = async (query = "") => (await get(ws.ghBase + "/api/v2/portfolio" + query,
    { headers: headersFor(accessContext) })).projects[0];
  const all = await read();
  assert.ok(all.available && !all.truncated && all.aiReady > 0 && all.atRisk > 0);
  const ai = await read("?aiReady=true");
  assert.equal(ai.matchingIids.length, all.aiReady);
  assert.ok(ai.nodes.filter(n => n.isHit).every(n => n.decision.ready && n.tags.includes("ready-for-agent")));
  const risk = await read("?risk=true");
  assert.equal(risk.matchingIids.length, all.atRisk);
  assert.ok(risk.nodes.filter(n => n.isHit).every(n => n.status === "open" && n.wayfinderKind === "map" &&
    n.decision.progress.blocked > 0));
});

test("隔离 Hub 经正式反代访问两个身份，拒绝错误身份和过期代次", async (t) => {
  const ws = await startReviewWorkspace({ hub: true, isolatedWriteTest: false });
  t.after(ws.close);
  assert.ok(ws.hubBase && ws.ghEntry && ws.glEntry);
  const cards = await get(ws.hubBase + "/api/hub/connections");
  assert.equal(cards.connections.filter(c => c.running && !c.directOnly).length, 2);
  const gh = await get(ws.ghEntry + "api/backend");
  const gl = await get(ws.glEntry + "api/backend");
  assert.equal(gh.auth.status, "ready");
  assert.equal(gl.auth.status, "ready");
  const url = ws.glEntry + "api/v2/portfolio?q=%23142";
  const correct = { headers: headersFor(gl.accessContext) };
  const results = await get(url, correct);
  assert.deepEqual(results.projects.map(p => p.projectId), ["2390"]);
  assert.deepEqual(results.projects[0].matchingIids, hasPrivateGitLab ? [142] : []);
  const reject = await fetch(url, { headers: headersFor(gh.accessContext) });
  assert.equal(reject.status, 409);
  assert.equal((await reject.json()).backendId, gl.backendId);
  assert.equal((await fetch(url)).status, 400);
  ws.reset(2);
  assert.equal((await fetch(url, correct)).status, 409);
});

test("同一连接一次读取已加入仓库的统计和搜索结果，无正文或评论全集", async (t) => {
  const ws = await startReviewWorkspace();
  t.after(ws.close);
  const { accessContext } = await get(ws.ghBase + "/api/backend");
  const portfolio = ws.ghBase + "/api/v2/portfolio";
  const options = { headers: headersFor(accessContext) };
  const all = await get(portfolio, options);
  assert.deepEqual(all.accessContext, accessContext);
  assert.equal(all.backendId, accessContext.bindingId);
  assert.deepEqual(all.projects.map(p => [p.projectId, p.totalCount]), [["1001", 101], ["1002", 3]]);
  const [project] = all.projects;
  assert.equal(project.resourceState.permissionState, "verified");
  assert.equal(project.overview.open, project.nodes.filter(n => n.status === "open").length);
  assert.ok(project.nodes.every(n => n.decision && !("body" in n) && !("comments" in n) && !("description" in n)));
  assert.ok(project.nodes.find(n => n.iid === 142).decision.impact > 0);
  const number = await get(portfolio + "?q=%23142", options);
  assert.deepEqual(number.projects.map(p => p.matchingIids), [[142], []]);
  const body = await get(portfolio + "?q=outbox.jsonl", options);
  const hit = body.projects[0].nodes.find(n => n.iid === 142);
  assert.equal(hit.match.source, "正文");
  assert.match(hit.match.excerpt, /outbox\.jsonl/);
  assert.ok(hit.match.excerpt.length < 100);
  const titleOnly = await get(portfolio + "?q=outbox.jsonl&scope=title", options);
  assert.ok(!titleOnly.projects[0].matchingIids.includes(142));
});

test("星图和阅读器沿用同一份快照的决策，保留无法核验的关系", async (t) => {
  const ws = await startReviewWorkspace();
  t.after(ws.close);
  const root = ws.ghBase + "/api/v2/projects/";
  const graph = (await get(root + "1001/star-map?status=all")).data;
  const blocker = graph.nodes.find(n => n.iid === 142);
  assert.equal(blocker.ready, true);
  assert.equal(blocker.human, false);
  assert.equal(blocker.uncertain, false);
  assert.ok(blocker.impact > 0);
  const reader = (await get(root + "1001/issues/126")).data;
  const peer = reader.navigation.blockedBy.open.find(n => n.iid === 142);
  assert.equal(peer.ready, true);
  assert.equal(peer.impact, blocker.impact);
  const conflict = (await get(root + "1002/star-map?status=all")).data;
  assert.ok(conflict.nodes.some(n => n.human && n.uncertain && !n.ready && n.unknownBlockerCount));
  assert.ok(conflict.nodes.some(n => n.conflicts?.length && n.uncertain && !n.ready));
});
