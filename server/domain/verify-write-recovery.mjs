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
      const url = "http://127.0.0.1:" + backend.port + "/api/v2/projects/" + project + "/" + path;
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
      await scenario({ side, call, mock, posts, adapt, restart, create, comment, item });
    } finally {
      if (backend !== workspace[side + "Backend"]) backend.stop();
      await workspace.close();
    }
  });
}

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
