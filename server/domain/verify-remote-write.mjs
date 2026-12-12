import assert from "node:assert/strict";
import { loadIssueFixture } from "../../fixtures/index.mjs";
import { startReviewWorkspace } from "../../acceptance/lib/review-workspace.mjs";

const env = await startReviewWorkspace();
try {
  for (const [platform, backend, upstream, port, projectId, fixtureId] of [
    ["github", env.ghBackend, env.ghMock, env.ghBase, "1001", "recorded-github-parking-agents-20261129"],
    ["gitlab", env.glBackend, env.glMock, env.glBase, "2390", "recorded-gitlab-aes-agent-20261129"],
  ]) {
    const issue = loadIssueFixture(fixtureId).issues[0];
    const base = port + "/api/v2/projects/" + projectId;
    const call = async (path, request, status = 200) => {
      const res = await fetch(base + path, request ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
      } : {});
      const json = await res.json();
      assert.equal(res.status, status, JSON.stringify(json.error));
      return json;
    };
    const countPosts = () => upstream.calls.filter(c => c.method === "POST").length;
    const create = { clientRequestId: "create", action: "create-issue", payload: { title: issue.title, body: issue.body ?? "" } };
    upstream.identityMismatch = true;
    await call("/commands", { ...create, clientRequestId: "wrong-identity" }, 403);
    assert.equal(countPosts(), 0);
    upstream.identityMismatch = false;
    const { operation } = await call("/commands", create);
    assert.equal(operation.verificationState, "verified");
    assert.equal(operation.remoteOutcome, "succeeded");
    assert.equal(operation.projectionState, "applied");
    const iid = operation.target.displayNumber;
    assert.equal(backend.store(projectId).issue(iid).title, issue.title);
    assert.ok(upstream.calls.some(c => c.method === "GET" && c.path.endsWith("/issues/" + iid)));
    await call("/commands", create);
    assert.equal(countPosts(), 1);

    const caps = (await call("/operations")).capabilities;
    assert.equal(caps.deleteIssue.implemented, false);
    assert.equal(caps.commentCrud.implemented, false);
    assert.equal(caps.createComment.status, "supported");
    await call("/commands", { clientRequestId: "delete", action: "delete-issue", payload: { iid, confirmPermanentDelete: true } }, 422);
    await call("/commands", { ...create, clientRequestId: "parent", payload: { ...create.payload, parentIid: issue.id } }, 422);
    assert.equal(countPosts(), 1);

    const comment = { clientRequestId: "draft", action: "create-comment", payload: { iid, body: issue.title } };
    const saved = await call("/commands", { ...comment, saveAsDraftOnly: true });
    assert.equal(saved.operation.dispatchState, "draft");
    assert.ok((await call("/operations")).drafts.some(d => d.operationId === saved.operation.operationId && d.payload.body === issue.title));
    assert.equal(countPosts(), 1);
    upstream.corruptReadback = true;
    const sendPath = "/operations/" + saved.operation.operationId + "/submit";
    const { operation: pending } = await call(sendPath, {});
    assert.equal(pending.remoteOutcome, "unknown");
    assert.equal(pending.blocksTargetWrites, true);
    assert.equal(backend.store(projectId).issue(iid).notes.length, 0);
    assert.equal(countPosts(), 2);
    const verify = "/operations/" + pending.operationId + "/verify";
    for (const forceOutcome of ["succeeded", "not-applied"]) {
      assert.equal((await call(verify, { forceOutcome })).operation.remoteOutcome, "unknown");
    }
    await call("/commands", { ...comment, clientRequestId: "blocked" }, 409);
    upstream.corruptReadback = false;
    for (const flag of ["wrongActor", "wrongContent", "failReadback"]) {
      upstream[flag] = true;
      assert.equal((await call(verify, {})).operation.remoteOutcome, "unknown");
      upstream[flag] = false;
    }
    const { operation: confirmed } = await call(verify, {});
    assert.equal(confirmed.remoteOutcome, "succeeded");
    assert.equal(confirmed.verificationState, "verified");
    assert.equal(confirmed.blocksTargetWrites, false);
    assert.equal(countPosts(), 2);
    await call(verify, {});
    assert.equal(backend.store(projectId).issue(iid).notes.length, 1);
    assert.equal(confirmed.target.stableId, iid + ":" + backend.store(projectId).issue(iid).notes[0].id);
    upstream.rejectWrite = true;
    await call("/commands", { ...comment, clientRequestId: "deny" }, 403);
    assert.equal(backend.store(projectId).issue(iid).notes.length, 1);
    upstream.rejectWrite = false;
    const failed = (await call("/operations")).operations.find(o => o.clientRequestId === "deny");
    assert.equal(failed.dispatchState, "draft");
    assert.equal(failed.remoteOutcome, "failed");
    upstream.missingReceipt = true;
    const lost = (await call("/commands", { ...create, clientRequestId: "no-receipt" })).operation;
    assert.equal(lost.remoteOutcome, "unknown");
    assert.equal(lost.target.kind, "new-issue");
    assert.equal((await call("/operations/" + lost.operationId + "/verify", {forceOutcome:"succeeded"})).operation.remoteOutcome, "unknown");
    await call("/commands", { ...create, clientRequestId: "no-receipt-duplicate" }, 409);
    assert.equal(countPosts(), 4);
    console.log("PASS", platform, "create, readback, dedup, unsupported, draft, mismatch, unknown, real verification, reject");
  }
} finally {
  await env.close();
}

delete process.env.WAYFINDER_REMOTE_WRITES;
const locked = await startReviewWorkspace({ isolatedWriteTest: false });
try {
  for (const [platform, base, id, mock, fixture] of [
    ["github", locked.ghBase, "1001", locked.ghMock, "recorded-github-parking-agents-20261129"],
    ["gitlab", locked.glBase, "2390", locked.glMock, "recorded-gitlab-aes-agent-20261129"],
  ]) {
    const issue = loadIssueFixture(fixture).issues[0];
    const url = base + "/api/v2/projects/" + id;
    const post = (path, payload) => fetch(url + path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)});
    assert.equal((await (await fetch(base + "/api/backend")).json()).capabilities.write, false);
    const { capabilities } = await (await fetch(url + "/operations")).json();
    assert.equal(capabilities.createIssue.implemented, false);
    assert.equal(capabilities.createComment.implemented, false);
    for (const [action, payload] of [
      ["create-issue", {title: issue.title, body: issue.body ?? ""}],
      ["create-comment", {iid: issue.id, body: issue.title}],
    ]) {
      const denied = await post("/commands", {clientRequestId: action + "-direct", action, payload});
      assert.equal(denied.status, 422);
      const saved = await (await post("/commands", {clientRequestId: action + "-draft", action, payload, saveAsDraftOnly:true})).json();
      assert.equal(saved.operation.dispatchState, "draft");
      assert.equal((await post("/operations/" + saved.operation.operationId + "/submit", {})).status, 422);
    }
    assert.equal((await (await fetch(url + "/operations")).json()).drafts.length, 2);
    assert.equal(mock.calls.filter(c => c.method === "POST").length, 0);
    console.log("PASS", platform, "disabled by default, draft-only allowed, zero upstream writes");
  }
} finally {
  await locked.close();
}
