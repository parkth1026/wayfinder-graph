import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { platformApi } from "../../fixtures/index.mjs";
import { startReviewWorkspace } from "../../acceptance/lib/review-workspace.mjs";
import { injectExternalParent } from "../../acceptance/lib/fault-parent.mjs";

async function workspace(t) {
  const env = await startReviewWorkspace({ isolatedWriteTest: false });
  t.after(() => env.close());
  return env;
}

async function request(url, body, expected = 200) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const response = await fetch(url, {
    signal: AbortSignal.timeout(4_000), redirect: "error",
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  assert.equal(response.status, expected);
  return response.json();
}

function intercept(mock, handler) {
  const [original] = mock.listeners("request");
  mock.removeListener("request", original);
  mock.on("request", (req, res) => {
    const reply = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    handler(new URL(req.url, "http://127.0.0.1"), reply, () => original.call(mock, req, res));
  });
}

async function settled(url) {
  for (let n = 0; n < 50; n++) {
    await delay(20);
    const reader = await request(url);
    if (!reader.refreshHandle) return reader.data;
  }
  assert.fail("资源刷新未结束");
}

test("GitHub 跨仓父项与本仓同号，保留定位符，三个视图均不连错", async t => {
  const { ghMock, ghBase, ghBackend } = await workspace(t);
  const { child, outside, repository_url } = injectExternalParent({ ghMock, ghBackend });
  const base = ghBase + "/api/v2/projects/1001/";
  const { navigation } = await settled(base + "issues/" + child.iid);
  assert.equal(navigation.parent?.iid ?? null, null);
  assert.equal(navigation.unknownParent.platform, "github");
  assert.equal(navigation.unknownParent.projectLocator, repository_url);
  assert.equal(navigation.unknownParent.displayNumber, outside.number);
  assert.equal(navigation.parentConflict.kind, "parent-mismatch");
  const board = (await request(base + "billboard?status=all")).data;
  const item = board.nodes.find(row => row.iid === child.iid);
  assert.equal(item.parentIid, null);
  assert.equal(item.decision.ready, false);
  const graph = (await request(base + "star-map?status=all")).data;
  assert.ok(!graph.edges.some(edge => edge.kind === "parent" && edge.to === child.iid));
  assert.ok(graph.unknownEndpoints.some(loc => loc.projectLocator === repository_url));
  const legacy = ghBase + "/api/projects/1001/issues";
  const row = (await request(legacy + "?state=all&q=%23" + child.iid)).items[0];
  assert.equal(row.iid, child.iid);
  assert.equal(row.mapIid, null);
  assert.equal(row.mapTitle, null);
  const { issue } = await request(legacy + "/" + child.iid);
  assert.equal(issue.mapIid, null);
  assert.ok(issue.relations.some(r => r.kind === "native-parent" && r.crossProject && r.iid === outside.number));
  assert.ok(issue.relations.some(r => r.evidence.includes("Part of #" + outside.number)));
});

test("授权代次在后端、列表、星图、阅读器和操作日志一致", async t => {
  const { reset, ghBase } = await workspace(t);
  reset(2);
  const base = ghBase + "/api/v2/projects/1001/";
  const board = await request(base + "billboard");
  const endpoints = [ghBase + "/api/backend", base + "star-map",
    base + "issues/" + board.data.nodes[0].iid, base + "operations"];
  const responses = [board, ...await Promise.all(endpoints.map(url => request(url)))];
  assert.deepEqual(responses.map(r => r.accessContext?.authGeneration), [2, 2, 2, 2, 2]);
});

async function probeUser(backend, token) {
  const user = new URL("user", backend.apiBase);
  assert.equal(user.hostname, "127.0.0.1");
  const headers = backend.config.source.platform === "github"
    ? { Authorization: "Bearer " + token } : { "Private-Token": token };
  const res = await fetch(user, { headers, redirect: "error", signal: AbortSignal.timeout(4000) });
  return [res.status, (await res.json()).id];
}

for (const side of ["gh", "gl"]) {
  test(side + " 同账号轮换后只接受新令牌，旧令牌和随机令牌均返回 401", async t => {
    const env = await workspace(t);
    const backend = env[side + "Backend"];
    const probe = token => probeUser(backend, token);
    const old = backend.config.auth.token;
    const expected = [200, backend.identity.id];
    assert.deepEqual(await probe(old), expected);
    const next = env[side + "Mock"].rotateToken();
    assert.deepEqual(await Promise.all([probe(next), probe(old), probe(randomUUID())]),
      [expected, [401, undefined], [401, undefined]]);
  });
}

test("同账号更换凭据后，旧快照和在途刷新不得进入新分区，重开保持代次", async t => {
  const { ghBackend, ghBase, ghMock } = await workspace(t);
  const api = ghBase + "/api/v2/projects/1001/";
  const item = (await request(api + "billboard")).data.nodes[0];
  const reader = api + "issues/" + item.iid;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  intercept(ghMock, (url, reply, pass) => {
    if (!url.pathname.endsWith("/comments")) return pass();
    started.resolve();
    release.promise.then(() => reply([]));
  });
  await request(reader + "?refresh=notes");
  await started.promise;
  ghBackend.config.auth.token = ghMock.rotateToken();
  const auth = await request(ghBase + "/api/auth/check", {});
  release.resolve();
  assert.equal(auth.auth.status, "ready");
  const board = await request(api + "billboard");
  assert.equal(board.accessContext.authGeneration, 2);
  assert.equal(board.data.nodes.length, 0);
  await request(reader, undefined, 404);
  ghBackend.stop();
  const { Backend } = await import("../lib/api.ts");
  const { config, dataDir, webRoot } = ghBackend;
  const clone = new Backend({ config, dataDir, webRoot, portOverride: 0, isolatedWriteTest: false });
  try {
    await clone.start();
    const reopened = await request("http://127.0.0.1:" + clone.port + "/api/v2/projects/1001/billboard");
    assert.deepEqual(reopened.accessContext, board.accessContext);
    assert.equal(reopened.data.totalCount, 0);
  } finally {
    clone.stop();
  }
});

test("v1 与 v2 的未阻塞、未知及阻塞集合相同", async t => {
  const { ghBase } = await workspace(t);
  for (const blocked of ["no", "unknown", "yes"]) {
    const v1 = await request(ghBase + "/api/projects/1002/issues?state=open&blocked=" + blocked);
    const v2 = await request(ghBase + "/api/v2/projects/1002/billboard?status=open&blocked=" + blocked);
    assert.deepEqual(v1.matchingIids.sort(), v2.data.matchingIids.sort());
    assert.deepEqual(v1.items.map(row => row.iid).sort(), v2.data.matchingIids);
    assert.equal(v1.total, v2.data.matchingIids.length);
  }
});

test("v1 列表与筛选、星图按原生父项归属，缺少原生父项时采纳正文", async t => {
  const { ghBase } = await workspace(t);
  for (const [project, iid, goal] of [[1002, 161, 171], [1001, 110, 101]]) {
    const list = ghBase + "/api/projects/" + project + "/issues?state=all";
    const rows = (await request(list + "&limit=500")).items;
    const item = rows.find(row => row.iid === iid);
    const filtered = await request(list + "&map=" + goal);
    const graph = await request(ghBase + "/api/v2/projects/" + project + "/star-map?status=all");
    assert.ok(filtered.matchingIids.includes(iid));
    assert.equal(graph.data.nodes.find(node => node.iid === iid).map, goal);
    assert.equal(item.mapIid, goal);
    assert.equal(item.mapTitle, rows.find(row => row.iid === goal).title);
    const { issue } = await request(ghBase + "/api/projects/" + project + "/issues/" + iid);
    assert.equal(issue.mapIid, goal);
    if (project === 1002) {
      assert.ok(issue.relations.some(r => r.kind === "native-parent" && r.iid === 171));
      assert.ok(issue.relations.some(r => r.kind === "map" && r.evidence.includes("Part of #160")));
    }
  }
});

test("GitHub 改用原生父项后，旧正文目标不再列出该子项", async t => {
  const { ghBase, ghMock, ghBackend } = await workspace(t);
  const legacy = ghBase + "/api/projects/1001/issues/";
  const hasChild = async () => (await request(legacy + 101)).issue.relations
    .some(r => r.kind === "child" && r.iid === 110);
  assert.ok(await hasChild());
  const repository_url = new URL("/repositories/1001", ghBackend.apiBase).href;
  const parent = (await request(legacy + 15)).issue;
  intercept(ghMock, (url, reply, pass) => url.pathname.endsWith("/110/parent")
    ? reply({ number: parent.iid, title: parent.title, repository_url }) : pass());
  const { issue } = await request(legacy + "110?refresh=relations");
  assert.equal(issue.mapIid, 15);
  assert.ok(issue.relations.some(r => r.evidence.includes("Part of #101")));
  assert.equal(await hasChild(), false);
  assert.ok((await request(legacy + 15)).issue.relations.some(r => r.kind === "native-child" && r.iid === 110));
});

test("双平台评论刷新保留平台编号与修改时间，旧版详情也能读取", async t => {
  const env = await workspace(t);
  const data = platformApi.generateDatasets();
  const note = Object.values(data.notes)[0][0];
  const id = data.issues[104][300].iid;
  const updated_at = data.issues[104][300].updated_at;
  for (const [side, project, path] of [["gh", "1001", "/comments"], ["gl", "2390", "/notes"]]) {
    const root = env[side + "Base"];
    const api = root + "/api/v2/projects/" + project;
    const iid = (await request(api + "/billboard")).data.nodes[0].iid;
    const url = api + "/issues/" + iid;
    intercept(env[side + "Mock"], (u, reply, pass) => u.pathname.endsWith(path)
      ? reply([{ ...note, id, updated_at, author: { username: note.author }, user: { login: note.author } }])
      : pass());
    await request(url + "?refresh=notes");
    const { comments } = await settled(url);
    assert.equal(comments[0].id, String(id));
    assert.equal(comments[0].legacyUnmapped, false);
    assert.equal(comments[0].updatedAt, updated_at);
    const legacy = await request(url.replace("/v2", "") + "?refresh=notes");
    assert.equal(legacy.issue.notes[0].id, String(id));
  }
});

test("刷新失败保留旧评论，独立标记部分、错误与检查时间，重试恢复", async t => {
  const { glBase, glMock } = await workspace(t);
  const base = glBase + "/api/v2/projects/2390/";
  const iid = (await request(base + "billboard")).data.nodes[0].iid;
  const url = base + "issues/" + iid;
  const original = (await request(url)).data;
  const release = Promise.withResolvers();
  let calls = 0;
  intercept(glMock, (u, reply, pass) => {
    if (!u.pathname.endsWith("/notes")) return pass();
    if (++calls === 1) release.promise.then(() => reply({}, 503));
    else reply([]);
  });
  const refresh = () => request(url + "?refresh=notes");
  const first = await refresh();
  const shared = await refresh();
  release.resolve();
  assert.equal(first.refreshHandle.handleId, shared.refreshHandle.handleId);
  assert.equal(first.data.subResources.comments.refreshState, "queued");
  assert.equal(shared.data.subResources.comments.refreshState, "refreshing");
  const failure = await settled(url);
  const { comments, body, relations } = failure.subResources;
  assert.deepEqual(failure.comments, original.comments);
  assert.equal(comments.coverage, "partial");
  assert.equal(comments.refreshState, "error");
  assert.equal(comments.error.code, "UPSTREAM_UNAVAILABLE");
  assert.ok(comments.lastCheckedAt);
  assert.notEqual(comments.lastCheckedAt, body.lastCheckedAt);
  assert.equal(body.error, null);
  assert.equal(relations.error, null);
  await refresh();
  const retry = await settled(url);
  assert.equal(calls, 2);
  assert.equal(retry.subResources.comments.error, null);
  assert.equal(retry.subResources.comments.coverage, "complete");
  assert.equal(retry.comments.length, 0);
});

test("关系刷新失败只降低关系覆盖度，保留检查状态并可单独重试", async t => {
  const { glBackend, glBase, glMock } = await workspace(t);
  const store = glBackend.store("2390");
  const row = store.issues()[0];
  row.linksFetchedAtKey = null;
  store.persist();
  const api = glBase + "/api/v2/projects/2390/";
  const url = api + "issues/" + row.iid;
  let calls = 0;
  intercept(glMock, (u, reply, pass) => u.pathname.endsWith("/links")
    ? reply([], ++calls === 1 ? 503 : 200) : pass());
  const first = await request(url);
  assert.equal(first.data.subResources.relations.refreshState, "queued");
  const failure = await settled(url);
  const { relations, comments } = failure.subResources;
  assert.equal(relations.coverage, "partial");
  assert.equal(relations.error.code, "UPSTREAM_UNAVAILABLE");
  assert.ok(relations.lastCheckedAt);
  assert.equal(comments.error, null);
  assert.equal(calls, 1);
  await request(url + "?refresh=relations");
  const retry = await settled(url);
  assert.equal(calls, 2);
  assert.equal(retry.subResources.relations.coverage, "complete");
  assert.equal(retry.subResources.relations.error, null);
});

test("后台评论接口返回 401 后阻止旧数据读取，重新验证后使用新代次", async t => {
  const { ghBase, ghMock } = await workspace(t);
  const base = ghBase + "/api/v2/projects/1001/";
  const before = await request(base + "billboard");
  const reader = base + "issues/" + before.data.nodes[0].iid;
  intercept(ghMock, (u, reply, pass) => u.pathname.endsWith("/comments") ? reply({}, 401) : pass());
  await request(reader + "?refresh=notes");
  for (let i = 0; i < 12; i++) {
    await delay(20);
    if ((await request(ghBase + "/api/backend")).auth.status === "error") break;
  }
  const rejected = await request(base + "billboard", undefined, 401);
  assert.equal(rejected.error.code, "AUTH_EXPIRED");
  const recovered = await request(ghBase + "/api/auth/check", {});
  assert.equal(recovered.auth.status, "ready");
  const after = await request(base + "billboard");
  assert.equal(after.accessContext.authGeneration, 2);
  assert.equal(after.data.totalCount, 0);
});

test("上一代发起的项目发现响应不得返回给下一代", async t => {
  const { ghBase, ghMock, ghBackend } = await workspace(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  intercept(ghMock, (url, reply, pass) => {
    if (url.pathname !== "/user/repos") return pass();
    started.resolve();
    release.promise.then(() => reply([]));
  });
  const pending = fetch(ghBase + "/api/project-discovery", { signal: AbortSignal.timeout(4000) });
  await started.promise;
  ghBackend.config.auth.token = ghMock.rotateToken();
  await request(ghBase + "/api/auth/check", {});
  release.resolve();
  const res = await pending;
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "AUTH_GENERATION_CHANGED");
  assert.equal((await request(ghBase + "/api/backend")).auth.status, "ready");
});

test("GitHub 评论分页指向另一项目时保留旧页，不能把结果记为完整", async t => {
  const { ghBase, ghMock, ghBackend } = await workspace(t);
  const base = ghBase + "/api/v2/projects/1001/";
  const iid = (await request(base + "billboard")).data.nodes[0].iid;
  const url = base + "issues/" + iid;
  const before = await request(url);
  const [original] = ghMock.listeners("request");
  ghMock.removeListener("request", original);
  const next = new URL("/repositories/1002/issues/" + iid + "/comments?page=2", ghBackend.apiBase);
  let unexpected = false;
  ghMock.on("request", (req, res) => {
    if (req.url.startsWith("/repositories/1002/")) unexpected = true;
    if (req.url.startsWith("/repositories/1001/")) {
      res.setHeader("Link", "<" + next.href + ">; rel=\"next\"");
      return res.end(JSON.stringify([Object.values(platformApi.generateGitHubDatasets().comments)[0][0]]));
    }
    original.call(ghMock, req, res);
  });
  await request(url + "?refresh=notes");
  const after = await settled(url);
  assert.equal(unexpected, false);
  assert.deepEqual(after.comments, before.data.comments);
  assert.equal(after.subResources.comments.coverage, "partial");
});

test("v1 与 v2 同一条评论刷新共享一次调用", async t => {
  const { ghBase, ghMock } = await workspace(t);
  const api = ghBase + "/api/v2/projects/1001/";
  const iid = (await request(api + "billboard")).data.nodes[0].iid;
  const url = api + "issues/" + iid + "?refresh=notes";
  let calls = 0;
  intercept(ghMock, (u, reply, pass) => {
    if (!u.pathname.endsWith("/comments")) return pass();
    calls++;
    setTimeout(() => reply([]), 150);
  });
  const modern = await request(url);
  const legacy = await request(url.replace("/v2", ""));
  assert.equal(modern.refreshHandle.status, "queued");
  assert.equal(calls, 1);
  assert.deepEqual(legacy.issue.notes, []);
});

test("授权记录丢失时不能自动复用旧分区", async t => {
  const { ghBackend } = await workspace(t);
  const { renameSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { Backend } = await import("../lib/api.ts");
  const { config, dataDir, webRoot } = ghBackend;
  ghBackend.stop();
  const file = join(dataDir, "access-binding.json");
  renameSync(file, file + ".backup");
  const clone = new Backend({ config, dataDir, webRoot, portOverride: 0, isolatedWriteTest: false });
  try {
    await clone.start();
    const base = "http://127.0.0.1:" + clone.port + "/api/v2/projects/1001/";
    const board = await request(base + "billboard");
    assert.ok(board.accessContext.authGeneration > 1);
    assert.equal(board.data.totalCount, 0);
  } finally {
    clone.stop();
  }
});

test("同一目录改绑另一个主体时不泄露原项目名称、成员状态或正文", async t => {
  const { ghBackend, glBackend, ghMock, ghBase } = await workspace(t);
  const previous = await request(ghBase + "/api/projects");
  assert.ok(previous.projects.length > 0);
  const identity = glBackend.identity;
  const old = ghBackend.config.auth.token;
  ghBackend.config.auth.expectedIdentity = identity;
  ghBackend.config.auth.token = ghMock.rotateToken({ id: identity.id, login: identity.username });
  assert.deepEqual(await probeUser(ghBackend, old), [401, undefined]);
  const auth = await request(ghBase + "/api/auth/check", {});
  assert.equal(auth.auth.status, "ready");
  assert.equal(auth.identity.id, identity.id);
  const current = await request(ghBase + "/api/projects");
  assert.equal(current.projects.length, 0);
  await request(ghBase + "/api/v2/projects/1001/billboard", undefined, 404);
});

test("GitHub 首页 304 仍有后续页时拒绝把整个列表记为已检查", async t => {
  const { ghBase, ghBackend, ghMock } = await workspace(t);
  const [original] = ghMock.listeners("request");
  ghMock.removeListener("request", original);
  const codes = [];
  ghMock.on("request", (req, res) => {
    const url = new URL(req.url, ghBackend.apiBase);
    if (url.pathname !== "/repositories/1001/issues" || !url.searchParams.has("since"))
      return original.call(ghMock, req, res);
    const tag = '"unchanged-front"';
    const code = req.headers["if-none-match"] === tag ? 304 : 200;
    codes.push(code);
    url.searchParams.set("page", "2");
    if (code === 304) res.setHeader("Link", "<" + url.href + ">; rel=\"next\"");
    res.writeHead(code, { ETag: tag });
    res.end("[]");
  });
  const sync = ghBase + "/api/projects/1001/sync";
  await request(sync, { reason: "auto" });
  const second = await fetch(sync, { method: "POST", body: JSON.stringify({ reason: "auto" }) });
  assert.deepEqual(codes, [200, 304]);
  assert.ok(second.status >= 400);
  const board = await request(ghBase + "/api/v2/projects/1001/billboard");
  assert.equal(board.resourceState.coverage, "partial");
});
