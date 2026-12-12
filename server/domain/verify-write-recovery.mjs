import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { Backend } from "../lib/api.ts";
import { loadIssueFixture } from "../../fixtures/index.mjs";
import { startReviewWorkspace, hasPrivateGitLab } from "../../acceptance/lib/review-workspace.mjs";

delete process.env.WAYFINDER_REMOTE_WRITES;

function each(name, scenario) {
  for (const side of ["gh", "gl"]) test(side + " " + name, async () => {
    const workspace = await startReviewWorkspace({ isolatedWriteTest: true });
    const mock = workspace[side + "Mock"];
    let backend = workspace[side + "Backend"];
    const project = side === "gh" ? 1001 : 2390;
    const fixture = side === "gh" ? "recorded-github-parking-agents-20261129" :
      hasPrivateGitLab ? "recorded-gitlab-aes-agent-20261129" : "gitlab-unknown-blocks-incoming-open";
    const item = loadIssueFixture(fixture).issues[0];
    const create = { clientRequestId: "create", action: "create-issue", payload: { title: item.title, body: item.body ?? "" } };
    const comment = (iid = item.id) => ({ clientRequestId: "comment-" + iid, action: "create-comment", payload: { iid, body: item.title } });
    const posts = () => mock.calls.filter(c => c.method === "POST").length;
    const call = async (path, payload, status = 200) => {
      const url = "http://127.0.0.1:" + backend.port +
        (path.startsWith("/") ? path : "/api/v2/projects/" + project + "/" + path);
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000),
        ...(payload && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }) });
      const response = await res.json();
      assert.equal(res.status, status, path);
      return response;
    };
    const restart = async () => {
      backend.stop();
      backend = new Backend({ isolatedWriteTest: true, dataDir: backend.dataDir, config: backend.config,
        webRoot: join(process.cwd(), "web"), portOverride: 0 });
      await backend.start();
      await backend.authReady;
    };
    const adapt = change => {
      const [original] = mock.listeners("request");
      mock.removeListener("request", original);
      mock.on("request", (req, res) => {
        const end = res.end.bind(res);
        res.end = chunk => end(JSON.stringify(change(JSON.parse(chunk), req.method)));
        original.call(mock, req, res);
      });
    };
    try {
      assert.equal(mock.address().address, "127.0.0.1");
      const sync = () => call("/api/projects/" + project + "/sync", { reason: "manual" });
      await scenario({ side, call, mock, posts, adapt, restart, create, comment, item, sync });
    } finally {
      if (backend !== workspace[side + "Backend"]) backend.stop();
      await workspace.close();
    }
  });
}

each("equivalent creation cannot bypass an unresolved write after restart", async ({ call, mock, posts, restart, create }) => {
  mock.wrongActor = true;
  const { operation } = await call("commands", create);
  assert.equal(operation.remoteOutcome, "unknown");
  mock.wrongActor = false;
  await restart();
  const retry = { ...create, clientRequestId: "retry", payload: { ...create.payload, labels: [] } };
  assert.equal((await call("commands", retry, 409)).error.code, "TARGET_WRITE_BARRIER_UNKNOWN");
  const replay = await call("commands", { ...create, payload: retry.payload });
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.operation.operationId, operation.operationId);
  const draft = await call("commands", { ...retry, saveAsDraftOnly: true });
  await call("operations/" + draft.operation.operationId + "/submit", {}, 409);
  assert.equal(posts(), 1);
  const changed = { ...create.payload, body: create.payload.body + "!" };
  await call("commands", { ...create, payload: changed }, 409);
  const other = await call("commands", { ...create, clientRequestId: "other", payload: changed });
  assert.equal(other.operation.remoteOutcome, "succeeded");
  assert.equal((await call("operations/" + operation.operationId + "/verify", {})).operation.verificationState, "verified");
  assert.equal(posts(), 2);
});

each("concurrent equivalent creations share one unresolved intent for 20 rounds per order", async ({ call, mock, posts, create }) => {
  mock.wrongActor = true;
  let gate;
  const [original] = mock.listeners("request");
  mock.removeListener("request", original);
  mock.on("request", async (req, res) => {
    if (req.method === "POST" && gate) {
      const current = gate;
      gate = null;
      current.entered.resolve();
      await current.release.promise;
    }
    original.call(mock, req, res);
  });
  for (let round = 0; round < 40; round++) {
    const payload = { title: create.payload.title + round, body: create.payload.body + "\r\n" };
    const withDefaults = { ...payload, labels: [], assignees: [], parentIid: null, blockedByIids: [] };
    const requests = [payload, withDefaults].map((p, i) => ({
      ...create, payload: p, clientRequestId: round + "-" + i,
    }));
    if (round % 2) requests.reverse();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    gate = { entered, release };
    const pending = call("commands", requests[0]);
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("POST never paused"))]);
      assert.equal((await call("commands", requests[1], 409)).error.code, "TARGET_WRITE_BARRIER_UNKNOWN");
    } finally {
      release.resolve();
      assert.equal((await pending).operation.remoteOutcome, "unknown");
    }
    const retry = { ...requests[1], payload: { ...requests[1].payload, body: payload.body.replaceAll("\r\n", "\n") } };
    assert.equal((await call("commands", retry, 409)).error.code, "TARGET_WRITE_BARRIER_UNKNOWN");
    assert.equal(posts(), round + 1);
  }
});

each("unverified creation blocks writes to its issue number after restart", async ({ call, adapt, mock, posts, restart, create, comment, item }) => {
  adapt(row => row.title ? { ...row, id: item.id } : row);
  mock.failReadback = true;
  const { operation } = await call("commands", create);
  assert.equal(operation.remoteOutcome, "unknown");
  assert.notEqual(operation.target.displayNumber, item.id);
  mock.failReadback = false;
  await restart();
  await call("commands", comment(operation.target.displayNumber), 409);
  assert.equal((await call("commands", comment())).operation.remoteOutcome, "succeeded");
  assert.equal(posts(), 2);
  const path = "operations/" + operation.operationId + "/verify";
  assert.equal((await call(path, {})).operation.verificationState, "verified");
  assert.equal((await call("commands", comment(operation.target.displayNumber))).operation.remoteOutcome, "succeeded");
  assert.equal(posts(), 3);
});

for (const method of ["POST", "GET", "both"]) {
  each(method + " cannot confirm a resource belonging to another project", async ({ side, call, posts, adapt, create, comment, mock }) => {
    const origin = "http://127.0.0.1:" + mock.address().port;
    adapt((row, verb) => {
      if ((method !== "both" && method !== verb) || !row.created_at) return row;
      return side === "gh"
        ? { ...row, repository_url: origin + "/repositories/1002", html_url: origin + "/parkth1026/workflow-lab/issues/" + row.number }
        : { ...row, web_url: origin + "/parkth1026/workflow-lab/-/issues/" + row.iid };
    });
    for (const command of [create, comment()]) {
      const { operation } = await call("commands", command);
      assert.equal(operation.remoteOutcome, "unknown");
      assert.ok(operation.blocksTargetWrites);
      const check = await call("operations/" + operation.operationId + "/verify", {});
      assert.equal(check.operation.remoteOutcome, "unknown");
    }
    assert.equal(posts(), 2);
  });
}

each("manual sync rechecks a refused action without posting any draft", async ({ call, mock, posts, sync, restart, create }) => {
  mock.rejectWrite = true;
  assert.equal((await call("commands", create, 403)).error.code, "WRITE_FORBIDDEN");
  const status = async () => (await call("operations")).capabilities.createIssue;
  assert.equal((await call("/api/auth/check", {})).auth.status, "ready");
  assert.equal((await status()).status, "forbidden");
  await restart();
  await sync();
  assert.equal((await status()).status, "forbidden");
  mock.rejectWrite = false;
  mock.identityMismatch = true;
  await sync();
  assert.equal((await status()).status, "forbidden");
  mock.identityMismatch = false;
  await sync();
  assert.equal((await status()).status, "supported");
  assert.equal((await status()).authorized, "unknown");
  await restart();
  assert.equal((await call("operations")).drafts.length, 1);
  assert.equal(posts(), 1);
  const retry = { ...create, clientRequestId: "restored" };
  assert.equal((await call("commands", retry)).operation.remoteOutcome, "succeeded");
  assert.equal(posts(), 2);
  mock.rejectWrite = true;
  await call("commands", { ...create, clientRequestId: "denied-again" }, 403);
  assert.equal((await status()).status, "forbidden");
  assert.equal((await call("commands", { ...create, clientRequestId: "blocked" }, 403)).error.code, "CAPABILITY_FORBIDDEN");
  assert.equal(posts(), 3);
});

each("project role recovery preserves unresolved writes and requires matching evidence", async ({ call, mock, posts, adapt, sync, create, comment }) => {
  mock.wrongActor = true;
  const { operation } = await call("commands", create);
  mock.wrongActor = false;
  mock.rejectWrite = true;
  await call("commands", comment(), 403);
  mock.rejectWrite = false;
  let change;
  adapt(row => row.permissions && mock.calls.at(-2)?.path === "/user" ? { ...row, ...change } : row);
  for (change of [{ id: -1 }, { archived: true }, { permissions: {} }]) {
    await sync();
    assert.equal((await call("operations")).capabilities.createComment.status, "forbidden");
  }
  change = {};
  await sync();
  const ledger = await call("operations");
  assert.equal(ledger.capabilities.createComment.status, "supported");
  assert.equal(ledger.operations.find(op => op.operationId === operation.operationId).blocksTargetWrites, true);
  await call("commands", { ...create, clientRequestId: "retry" }, 409);
  assert.equal(posts(), 2);
  const submitted = await call("operations/" + ledger.drafts[0].operationId + "/submit", {});
  assert.equal(submitted.operation.verificationState, "verified");
  assert.equal(posts(), 3);
});

each("a permission refusal survives restart and still allows local drafts", async ({ call, mock, posts, restart, comment }) => {
  mock.rejectWrite = true;
  await call("commands", comment(), 403);
  await restart();
  const { capabilities, drafts } = await call("operations");
  assert.equal(capabilities.createComment.status, "forbidden");
  assert.equal(capabilities.createComment.authorized, false);
  assert.equal(capabilities.createIssue.status, "supported");
  assert.equal(drafts.length, 1);
  await call("operations/" + drafts[0].operationId + "/submit", {}, 403);
  await call("commands", { ...comment(), clientRequestId: "local", saveAsDraftOnly: true });
  assert.equal((await call("operations")).drafts.length, 2);
  assert.equal(posts(), 1);
});

each("an older role check cannot override a later refusal", async ({ call, mock, posts, sync, comment }) => {
  mock.rejectWrite = true;
  await call("commands", comment(), 403);
  const [original] = mock.listeners("request");
  mock.removeListener("request", original);
  let checking = false;
  const paused = Promise.withResolvers(), release = Promise.withResolvers();
  mock.on("request", (req, res) => {
    if (req.url.endsWith("/user")) checking = true;
    if (checking && /\/(projects|repositories)\/\d+$/.test(req.url)) {
      const end = res.end.bind(res);
      res.end = chunk => {
        paused.resolve();
        release.promise.then(() => end(chunk));
      };
      mock.removeAllListeners("request");
      mock.on("request", original);
    }
    original.call(mock, req, res);
  });
  mock.rejectWrite = false;
  const first = sync();
  try {
    await Promise.race([paused.promise, first.then(() => assert.fail("role check never paused"))]);
    mock.rejectWrite = true;
    await sync();
  } finally {
    release.resolve();
    await first;
  }
  assert.equal((await call("operations")).capabilities.createComment.status, "forbidden");
  assert.equal(posts(), 1);
});

each("verified projection uses platform timestamps and tolerates project path case", async ({ side, call, adapt, create, comment, item, mock }) => {
  const project = side === "gh" ? "PARKTH1026/parking-agents" : "neon/twe/AES-agent";
  const origin = "http://127.0.0.1:" + mock.address().port;
  const time = item.createdAt ?? "2026-12-12T02:00:00.000Z";
  adapt((row, method) => {
    if (!row.created_at || method !== "GET") return row;
    const url = side === "gh" ? { html_url: origin + "/" + project + "/issues/" + row.number } :
      { web_url: origin + "/" + project + "/-/issues/" + row.iid };
    return { ...row, ...url, created_at: time, updated_at: time };
  });
  const { operation } = await call("commands", create);
  assert.equal(operation.verificationState, "verified");
  const iid = operation.target.displayNumber;
  const read = () => call("issues/" + iid);
  assert.equal((await read()).data.issue.createdAt, time);
  mock.failReadback = true;
  const { operation: pending } = await call("commands", comment(iid));
  mock.failReadback = false;
  assert.equal((await call("operations/" + pending.operationId + "/verify", {})).operation.verificationState, "verified");
  assert.equal((await read()).data.comments[0].createdAt, time);
});

each("failed local projection during verification never drops the barrier", async ({ call, posts, comment, item }) => {
  const orphan = comment(item.id + 1000000);
  const { operation } = await call("commands", orphan);
  assert.equal(operation.remoteOutcome, "unknown");
  const check = await call("operations/" + operation.operationId + "/verify", {});
  assert.equal(check.operation.remoteOutcome, "unknown");
  assert.equal(check.operation.blocksTargetWrites, true);
  await call("commands", { ...orphan, clientRequestId: "orphan-retry" }, 409);
  assert.equal(posts(), 1);
});

each("a stale browser cannot issue a command after authorization rotates", async ({ call, comment, posts }) => {
  const { accessContext } = await call("operations");
  const expectedAccess = { ...accessContext, authGeneration: accessContext.authGeneration + 1 };
  const rejected = await call("commands", { ...comment(), expectedAccess }, 409);
  assert.equal(rejected.error.code, "AUTH_GENERATION_CHANGED");
  assert.equal(posts(), 0);
  const saved = await call("commands", { ...comment(), saveAsDraftOnly: true, expectedAccess: accessContext });
  const path = "operations/" + saved.operation.operationId;
  await call(path + "/submit", { expectedAccess }, 409);
  await call(path + "/verify", { expectedAccess }, 409);
  assert.equal(posts(), 0);
});

each("another port cannot verify a comment on the same path", async ({ side, call, posts, adapt, comment }) => {
  adapt(row => row.created_at ? {
    ...row,
    ...(side === "gh"
      ? { issue_url: new URL(row.issue_url).href.replace(/:\d+\//, ":1/") }
      : { web_url: "http://127.0.0.1:1/neon/TWE/aes-agent/-/issues/" + row.iid }),
  } : row);
  assert.equal((await call("commands", comment())).operation.remoteOutcome, "unknown");
  assert.equal(posts(), 1);
});

each("an in-flight comment blocks competing writes before verification", async ({ call, mock, posts, comment, item }) => {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let first = true;
  const [original] = mock.listeners("request");
  mock.removeListener("request", original);
  mock.on("request", async (req, res) => {
    if (req.method === "POST" && first) {
      first = false;
      entered.resolve();
      await gate.promise;
    }
    original.call(mock, req, res);
  });
  const pending = call("commands", comment());
  try {
    await entered.promise;
    const { operation } = await call("commands", comment());
    assert.ok(operation.blocksTargetWrites);
    await call("commands", { ...comment(), clientRequestId: "competing",
      payload: { iid: item.id, body: item.title + "!" } }, 409);
  } finally {
    gate.resolve();
    await pending;
  }
  assert.equal(posts(), 1);
});
