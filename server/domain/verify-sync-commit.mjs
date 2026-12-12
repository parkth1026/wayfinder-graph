import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { platformApi } from "../../fixtures/index.mjs";
import { Backend } from "../lib/api.ts";
import { startReviewWorkspace } from "../../acceptance/lib/review-workspace.mjs";

const dataset = platformApi.generateDatasets();
const project = "/api/v2/projects/2390";
const list = "/projects/2390/issues";
const sync = "/api/projects/2390/sync";
const board = project + "/billboard?status=all";

function scenario(name, run) {
  test(name, { timeout: 30000 }, async () => {
    const workspace = await startReviewWorkspace();
    const { glBackend, glMock } = workspace;
    let backend = glBackend;
    let base = workspace.glBase;
    const request = async (path, body) => {
      const response = await fetch(base + path, {
        signal: AbortSignal.timeout(15000),
        redirect: "error",
        ...(body && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      return { ...(await response.json()), http: response.status };
    };
    const restart = async () => {
      backend.stop();
      backend = new Backend({
        dataDir: glBackend.dataDir, config: glBackend.config, webRoot: glBackend.webRoot,
        isolatedWriteTest: true, portOverride: 0,
      });
      await backend.start();
      await backend.authReady;
      assert.ok(backend.identity);
      base = "http://127.0.0.1:" + backend.port;
    };
    const intercept = (handler) => {
      const [original] = glMock.listeners("request");
      glMock.removeListener("request", original);
      glMock.on("request", (req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const reply = (code, data, headers = {}) => {
          res.writeHead(code, { "Content-Type": "application/json", ...headers });
          res.end(JSON.stringify(data));
        };
        if (req.method === "GET" && handler(url, req.headers, reply) !== false) return;
        original.call(glMock, req, res);
      });
    };
    try {
      await run({ request, restart, intercept, store: glBackend.store("2390") });
    } finally {
      if (backend !== glBackend) backend.stop();
      await workspace.close();
    }
  });
}

scenario("failed relation checks retain the last edge and its uncertainty across restart", async ({
  request, restart, intercept, store,
}) => {
  const [a, b] = store.issues();
  const reader = project + "/issues/" + a.iid;
  const pair = [a.iid, b.iid].sort((x, y) => x - y);
  const rows = [a, b].map((issue, i) => ({
    ...dataset.issues[101][i], iid: issue.iid, updated_at: issue.updatedAt,
  }));
  const linked = data => [...data.navigation.relates.open, ...data.navigation.relates.closed]
    .some(peer => peer.iid === b.iid);
  let fail = false;
  intercept((url, _, reply) => {
    if (url.pathname.endsWith(list)) return reply(200, rows, { "X-Total": "2" });
    if (!url.pathname.endsWith("/links")) return false;
    if (fail && url.pathname.endsWith("/" + a.iid + "/links")) return reply(503, {});
    const other = url.pathname.endsWith("/" + a.iid + "/links") ? b : a;
    return reply(200, [{ iid: other.iid, link_type: "relates_to" }], { "X-Total": "1" });
  });
  const full = () => request(sync, { reason: "full" });
  const first = await full();
  assert.equal(first.http, 200);
  assert.ok(linked((await request(reader)).data), JSON.stringify({ pair, requests: first.requests }));
  fail = true;
  assert.ok((await request(reader + "?refresh=relations")).refreshHandle);
  const retained = async () => {
    for (let i = 0; i < 100; i++) {
      const { data, refreshHandle } = await request(reader);
      if (!refreshHandle) {
        assert.ok(linked(data));
        assert.equal(data.subResources.relations.coverage, "partial");
        assert.equal(data.subResources.relations.refreshState, "error");
        return;
      }
      await sleep(20);
    }
    assert.fail("relation refresh did not settle");
  };
  await retained();
  await restart();
  await retained();
  fail = false;
  assert.equal((await full()).http, 200);
  assert.equal((await request(reader)).data.subResources.relations.coverage, "complete");
  fail = true;
  assert.ok((await full()).http >= 500);
  await restart();
  await retained();
});

scenario("a failed page cannot prime a 304 across restart", async ({ request, intercept, restart, store }) => {
  const before = store.lastSuccessAt;
  const rows = dataset.issues[104].slice(0, 101).map((raw, i) => ({
    ...raw, updated_at: new Date(Date.parse(store.lastSuccessAt) + 200000 - i * 1000).toISOString(),
  }));
  const codes = [];
  const tag = '"one"';
  intercept((url, headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    if (!url.searchParams.has("updated_after")) return reply(200, [], { "X-Total": "10000" });
    const page = Number(url.searchParams.get("page"));
    const code = headers["if-none-match"] === tag ? 304 : page === 2 && codes.length === 1 ? 503 : 200;
    codes.push(code);
    reply(code, rows.slice((page - 1) * 100, page * 100), { ETag: tag, "X-Total": "101" });
  });
  assert.ok((await request(sync, { reason: "auto" })).http >= 500);
  const failed = await request(board);
  await sleep(260);
  await restart();
  const reopened = await request(board);
  const retried = await request(sync, { reason: "auto" });
  assert.equal(retried.http, 200);
  const result = await request(board);
  const applied = rows.filter(row => result.data.nodes.some(item => item.iid === row.iid && item.title === row.title));
  assert.equal(applied.length, 101, JSON.stringify(codes));
  assert.equal(result.resourceState.coverage, "complete");
  for (const snapshot of [failed, reopened]) {
    assert.equal(snapshot.resourceState.coverage, "partial");
    assert.equal(snapshot.resourceState.lastCheckedAt, before);
  }
});

scenario("a repeated incremental page cannot advance the cursor", async ({ request, intercept, store }) => {
  const before = store.lastSuccessAt;
  const inputs = dataset.issues[104].slice(0, 100).map((raw, i) => ({
    ...raw, updated_at: new Date(Date.parse(before) + 200000 - i * 1000).toISOString(),
  }));
  const cursors = [];
  let retry = false;
  intercept((url, _headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    if (!url.searchParams.has("updated_after")) return reply(200, [], { "X-Total": "10000" });
    cursors.push(url.searchParams.get("updated_after"));
    if (retry) return reply(200, []);
    reply(200, inputs, { "X-Total": "40001", "X-Next-Page": String(cursors.length + 1) });
  });
  const failed = await request(sync, { reason: "auto" });
  assert.ok(failed.http >= 400, JSON.stringify({ http: failed.http, pages: cursors.length }));
  assert.equal(cursors.length, 2);
  const state = (await request(board)).resourceState;
  assert.equal(state.coverage, "partial");
  assert.equal(state.lastCheckedAt, before);
  retry = true;
  assert.equal((await request(sync, { reason: "auto" })).http, 200);
  assert.equal(cursors.at(-1), before);
});

const nextEvent = async event => {
  const timer = AbortSignal.timeout(4000);
  await Promise.race([event.promise, new Promise((_, reject) => {
    timer.addEventListener("abort", () => reject(new Error("upstream did not pause")), { once: true });
  })]);
};

async function createDuringSync(request, key) {
  const { title, description } = dataset.issues[104][0];
  const create = await request(project + "/commands", {
    action: "create-issue", clientRequestId: key, payload: { title, body: description ?? "" },
  });
  assert.equal(create.operation.remoteOutcome, "succeeded");
  assert.equal(create.operation.verificationState, "verified");
  const iid = create.operation.target.displayNumber;
  const path = project + "/issues/" + iid;
  assert.equal((await request(path)).http, 200);
  return { iid, path, revision: create.revision };
}

scenario("failed sync hides staged titles and preserves verified concurrent creates", async ({
  request, restart, intercept, store,
}) => {
  const first = store.issues()[0];
  const changed = {
    ...dataset.issues[104][0], iid: first.iid,
    updated_at: new Date(Date.parse(store.lastSuccessAt) + 10000).toISOString(),
  };
  assert.notEqual(first.title, changed.title);
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  intercept((url, _, reply) => {
    if (url.pathname.endsWith(list) && url.searchParams.has("updated_after")) return reply(200, [changed]);
    if (!url.pathname.endsWith("/" + first.iid + "/links")) return false;
    paused.resolve();
    resume.promise.then(() => reply(503, {}));
  });
  const pending = request(sync, { reason: "auto" });
  let during, created;
  try {
    await nextEvent(paused);
    during = await request(board);
    created = await createDuringSync(request, "during-sync");
  } finally {
    resume.resolve();
  }
  assert.ok((await pending).http >= 500);
  const after = await request(created.path);
  await restart();
  const recovered = await request(created.path);
  const journal = (await request(project + "/operations")).operations;
  assert.deepEqual({
    staged: during.data.nodes.find(item => item.iid === first.iid)?.title === changed.title,
    after: after.http,
    restart: recovered.http,
    monotonic: recovered.revision >= created.revision,
    journal: journal.find(op => op.clientRequestId === "during-sync")?.remoteOutcome,
  }, { staged: false, after: 200, restart: 200, monotonic: true, journal: "succeeded" });
});

scenario("an old full scan cannot remove a newer create", async ({ request, restart, intercept, store }) => {
  store.data.syncCount = 9;
  const rows = dataset.issues[104].slice(0, 101);
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    const page = Number(url.searchParams.get("page"));
    const sendPage = () => reply(200, rows.slice((page - 1) * 100, page * 100), { "X-Total": "101" });
    if (page !== 2) return sendPage();
    paused.resolve();
    resume.promise.then(sendPage);
  });
  const pending = request(sync, { reason: "auto" });
  let created;
  try {
    await nextEvent(paused);
    created = await createDuringSync(request, "during-scan");
  } finally {
    resume.resolve();
  }
  const scan = await pending;
  const read = await request(created.path);
  await restart();
  const recovered = await request(created.path);
  const journal = (await request(project + "/operations")).operations;
  assert.deepEqual({
    rejectedAsStale: scan.http === 409 && scan.error?.code === "SNAPSHOT_CHANGED",
    removed: scan.changes?.removed?.includes(created.iid) ?? false,
    after: read.http,
    restart: recovered.http,
    monotonic: recovered.revision >= created.revision,
    journal: journal.find(op => op.clientRequestId === "during-scan")?.remoteOutcome,
  }, { rejectedAsStale: true, removed: false, after: 200, restart: 200, monotonic: true, journal: "succeeded" });
});

scenario("a later page can replace one item while page one and total are unchanged", async ({
  request, intercept, store,
}) => {
  const source = dataset.issues[104].slice(6000);
  const first = source.slice(0, 100);
  const calls = [];
  const tag = '"front-page"';
  let last = source[100];
  intercept((url, headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    const page = Number(url.searchParams.get("page"));
    const code = headers["if-none-match"] === tag ? 304 : 200;
    calls.push([page, code]);
    reply(code, page === 1 ? first : [last], { "X-Total": "101", ETag: tag });
  });
  store.data.syncCount = 9;
  const initial = await request(sync, { reason: "auto" });
  assert.equal(initial.summary.total, 101);
  store.data.syncCount = 19;
  last = source[101];
  const swap = await request(sync, { reason: "auto" });
  assert.equal(swap.http, 200);
  assert.deepEqual(swap.changes.removed, [source[100].iid], JSON.stringify(calls));
  assert.deepEqual(swap.changes.added, [last.iid]);
  assert.equal(swap.requests.list, 2);
});

scenario("losing the manifest switch keeps the previous publication across restart", async ({
  request, restart, intercept, store,
}) => {
  const initial = await request(board);
  const next = dataset.issues[104].slice(6000, 6001);
  store.data.syncCount = 9;
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    reply(200, next, { "X-Total": "1", ETag: '"pending"' });
  });
  const rename = fs.renameSync;
  let failure;
  try {
    fs.renameSync = (from, to) => {
      if (basename(to) === "manifest.json") throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      return rename(from, to);
    };
    syncBuiltinESMExports();
    failure = await request(sync, { reason: "auto" });
  } finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  }
  const live = await request(board);
  await restart();
  const recovered = await request(board);
  assert.ok(failure.http >= 500);
  for (const result of [live, recovered]) {
    assert.equal(result.revision, initial.revision);
    assert.equal(result.data.totalCount, initial.data.totalCount);
    assert.ok(!result.data.nodes.some(item => item.iid === next[0].iid));
  }
});

test("cold cache eviction keeps an unverified write, its project and barrier", async () => {
  const workspace = await startReviewWorkspace();
  let clone;
  const previous = process.env.WAYFINDER_SNAPSHOT_BUDGET_BYTES;
  try {
    const { ghBackend, ghBase, ghMock } = workspace;
    const { dataDir, webRoot, config } = ghBackend;
    ghMock.failReadback = true;
    const write = await fetch(ghBase + "/api/v2/projects/1001/commands", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        action: "create-issue", clientRequestId: "retain-unknown", payload: { title: dataset.issues[104][0].title, body: "" },
      }),
    });
    const { operation } = await write.json();
    assert.equal(operation.remoteOutcome, "unknown");
    const count = async (base, id) =>
      (await (await fetch(base + "/api/v2/projects/" + id + "/billboard?status=all")).json()).data.totalCount;
    assert.equal(await count(ghBase, 1002), 3);
    ghBackend.stop();
    process.env.WAYFINDER_SNAPSHOT_BUDGET_BYTES = "1";
    clone = new Backend({ dataDir, webRoot, config, isolatedWriteTest: true, portOverride: 0 });
    await clone.start();
    await clone.authReady;
    const base = "http://127.0.0.1:" + clone.port;
    const journal = await (await fetch(base + "/api/v2/projects/1001/operations")).json();
    assert.equal(journal.operations[0].remoteOutcome, "unknown");
    assert.equal(journal.operations[0].blocksTargetWrites, true);
    assert.equal(await count(base, 1001), 101);
    assert.equal(await count(base, 1002), 0);
  } finally {
    if (previous === undefined) delete process.env.WAYFINDER_SNAPSHOT_BUDGET_BYTES;
    else process.env.WAYFINDER_SNAPSHOT_BUDGET_BYTES = previous;
    clone?.stop();
    await workspace.close();
  }
});

scenario("a short full page with outstanding items cannot delete the unseen tail", async ({
  request, intercept, store,
}) => {
  const initial = await request(board);
  store.data.syncCount = 9;
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    return reply(200, [], { "X-Total": "101", "X-Next-Page": "2" });
  });
  const failed = await request(sync, { reason: "auto" });
  assert.ok(failed.http >= 400);
  const observed = await request(board);
  assert.equal(observed.data.totalCount, initial.data.totalCount);
  assert.equal(observed.resourceState.coverage, "partial");
});

scenario("completed relation refresh publishes a new revision and survives restart", async ({
  request, restart, intercept, store,
}) => {
  const item = store.issues()[0];
  item.linksFetchedAtKey = null;
  store.persist();
  const reader = project + "/issues/" + item.iid;
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith("/" + item.iid + "/links")) return false;
    paused.resolve();
    resume.promise.then(() => reply(200, []));
  });
  const first = await request(reader);
  try {
    await nextEvent(paused);
    assert.equal((await request(reader)).revision, first.revision);
  } finally {
    resume.resolve();
  }
  let result;
  for (let i = 0; i < 50; i++) {
    await sleep(20);
    result = await request(reader);
    if (!result.refreshHandle) break;
  }
  assert.equal(result.revision, first.revision + 1);
  await restart();
  const reopened = await request(reader);
  assert.equal(reopened.revision, result.revision);
  assert.equal(reopened.refreshHandle, null);
});

scenario("a truncated comment page retains the previous discussion and reports an error", async ({
  request, intercept, store,
}) => {
  const item = store.issues()[0];
  const reader = project + "/issues/" + item.iid;
  const before = await request(reader);
  const sample = Object.values(dataset.notes)[0][0];
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith("/" + item.iid + "/notes")) return false;
    const note = { ...sample, id: dataset.issues[104][300].iid, author: { username: sample.author } };
    reply(200, [note], { "X-Total": "2", "X-Next-Page": "2" });
  });
  await request(reader + "?refresh=notes");
  let result;
  for (let i = 0; i < 50; i++) {
    await sleep(20);
    result = await request(reader);
    if (!result.refreshHandle) break;
  }
  const state = result.data.subResources.comments;
  assert.equal(state.coverage, "partial");
  assert.equal(state.refreshState, "error");
  assert.ok(result.data.comments[0].id === before.data.comments[0].id);
});

scenario("a committed single-page validator is reusable only with intact payload bytes", async ({
  request, restart, intercept, store,
}) => {
  const calls = [];
  const tag = '"committed"';
  intercept((url, headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    if (!url.searchParams.has("updated_after")) return reply(200, [], { "X-Total": "10000" });
    const code = headers["if-none-match"] === tag ? 304 : 200;
    calls.push(code);
    reply(code, [], { ETag: tag, "X-Total": "0" });
  });
  assert.equal((await request(sync, { reason: "auto" })).http, 200);
  const cached = await request(sync, { reason: "auto" });
  assert.equal(cached.requests.notModified, true);
  assert.equal(cached.requests.upstream, 1);
  fs.appendFileSync(store.file, " ");
  const repair = await request(sync, { reason: "auto" });
  assert.equal(repair.http, 200);
  assert.deepEqual(calls, [200, 304, 200]);
  await restart();
  const restored = await request(sync, { reason: "auto" });
  assert.equal(restored.requests.notModified, true);
  assert.equal(restored.requests.upstream, 1);
});

scenario("a failed relation probe cannot masquerade as a deleted issue", async ({
  request, intercept, store,
}) => {
  const first = store.issues()[0];
  const path = list + "/" + first.iid;
  intercept((url, _, reply) => {
    if (url.pathname.endsWith(list)) return reply(200, [], { "X-Total": "0" });
    if (url.pathname.endsWith(path)) return reply(200, {
      ...dataset.issues[104][0], iid: first.iid, title: first.title, updated_at: first.updatedAt,
    });
    if (url.pathname.endsWith(path + "/links")) return reply(404, {});
    return false;
  });
  const failed = await request(sync, { reason: "auto" });
  const reader = await request(project + "/issues/" + first.iid);
  assert.equal(reader.http, 200);
  assert.ok(failed.http >= 400);
});

scenario("an incremental 304 advertising another page cannot finish traversal", async ({
  request, intercept,
}) => {
  const tag = '"unchanged-front"';
  const codes = [];
  intercept((url, headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    if (!url.searchParams.has("updated_after")) return reply(200, [], { "X-Total": "10000" });
    const code = headers["if-none-match"] === tag ? 304 : 200;
    codes.push(code);
    reply(code, [], code === 304 ? { ETag: tag, "X-Next-Page": "2", "X-Total": "101" }
      : { ETag: tag, "X-Total": "0" });
  });
  await request(sync, { reason: "auto" });
  const next = await request(sync, { reason: "auto" });
  assert.deepEqual(codes, [200, 304]);
  assert.ok(next.http >= 400);
  assert.equal((await request(board)).resourceState.coverage, "partial");
});

scenario("the 400 page limit never advances a cursor when every page is distinct", async ({
  request, intercept, store,
}) => {
  const before = store.lastSuccessAt;
  let pages = 0;
  intercept((url, _, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    if (!url.searchParams.has("updated_after")) return reply(200, [], { "X-Total": "10000" });
    const page = Number(url.searchParams.get("page"));
    pages++;
    reply(200, [dataset.issues[104][page - 1]], { "X-Next-Page": String(page + 1) });
  });
  const failed = await request(sync, { reason: "auto" });
  assert.ok(failed.http >= 400);
  assert.equal(pages, 400);
  const { resourceState } = await request(board);
  assert.equal(resourceState.coverage, "partial");
  assert.equal(resourceState.lastCheckedAt, before);
});

scenario("on-disk corruption is visible after restart and forces a fresh full traversal", async ({
  request, intercept, restart, store,
}) => {
  fs.appendFileSync(store.file, " ");
  await restart();
  const prior = await request(board);
  assert.equal(prior.resourceState.available, false);
  assert.equal(prior.resourceState.error?.code, "SNAPSHOT_CORRUPT");
  const calls = [];
  intercept((url, headers, reply) => {
    if (!url.pathname.endsWith(list)) return false;
    calls.push([url.searchParams.has("updated_after"), !!headers["if-none-match"]]);
    reply(200, dataset.issues[104].slice(0, 2), { "X-Total": "2" });
  });
  const fresh = await request(sync, { reason: "auto" });
  assert.deepEqual(calls, [[false, false]]);
  assert.equal(fresh.summary.total, 2);
  assert.equal((await request(board)).resourceState.error, null);
});
