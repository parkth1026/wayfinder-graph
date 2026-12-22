import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadIssueFixture } from "../fixtures/index.mjs";
import { CommandService, UncertainDeliveryError } from "../server/lib/command-service.ts";
import { ApiError } from "../server/lib/errors.ts";
import { startMockPlatformServer } from "./lib/write-upstream.mjs";
import { createRemoteWriter, restrictedWriteCapabilities } from "../server/lib/remote-write.ts";

const sample = loadIssueFixture("recorded-github-parking-agents-20261129").issues.find(i => i.id === 36);
const payload = { title: sample.title, body: sample.body };
const changed = { ...payload, body: sample.title };
const draft = { clientRequestId: "saved", action: "create-issue", payload, saveAsDraftOnly: true };
const edit = { ...draft, action: "edit-issue", payload: { iid: sample.id, title: sample.title } };
const override = { payload: { ...edit.payload, title: sample.title + "!", expectedTitle: "" }, baseVersion: "2" };

for (const platform of ["github", "gitlab"]) {
  function setup(t, { send, disabled, ...options } = {}) {
    mkdirSync("data/tmp", { recursive: true });
    const root = mkdtempSync("data/tmp/draft89-");
    t.after(() => rmSync(root, { recursive: true }));
    const ctx = { platform, bindingId: "local", host: "127.0.0.1", principalId: "7", authGeneration: 1 };
    const calls = [];
    const boot = () => new CommandService({
      partitionDir: join(root, "journal"), projectKey: "local",
      getAccessContext: () => ctx,
      getCapabilityContext: () => ({ platform, hasWritePermission: true, gitlabFreeTier: platform === "gitlab" }),
      executor: async cmd => { calls.push(cmd); return send?.(); },
      restrictCapabilities: (matrix, local) => restrictedWriteCapabilities(matrix, local || !disabled),
      ...options,
    });
    return { svc: boot(), boot, ctx, calls };
  }

  test(platform + " invalid override and duplicate creation preserve the journal", async t => {
    const { svc, boot, calls } = setup(t, { send() { throw new UncertainDeliveryError("unknown"); } });
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    const before = svc.getOperationEntry(id);
    await assert.rejects(svc.submitDraft(id, { payload: { ...changed, title: "" }, baseVersion: "1" }), { code: "BAD_REQUEST" });
    assert.deepEqual(svc.getOperationEntry(id), before);
    await svc.submitCommand({ ...draft, clientRequestId: "pending", payload: changed, saveAsDraftOnly: false });
    await assert.rejects(svc.submitDraft(id, { payload: changed }), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    await svc.submitCommand({ ...draft, clientRequestId: "flush" });
    assert.deepEqual(svc.getOperationEntry(id), before);
    assert.deepEqual(boot().getOperationEntry(id), before);
    assert.equal((await boot().submitCommand(draft)).deduplicated, true);
    assert.equal(calls.length, 1);
  });

  test(platform + " one winner and original key after restart", async t => {
    const { svc, boot, calls } = setup(t);
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    const [winner, loser] = await Promise.allSettled([svc.submitDraft(id, { payload: changed }), svc.submitDraft(id)]);
    assert.equal(winner.value.operation.remoteOutcome, "succeeded");
    assert.equal(loser.reason.code, "OPERATION_NOT_DRAFT");
    assert.equal(calls.length, 1);
    assert.deepEqual(boot().getOperationEntry(id).payload, changed);
    await assert.rejects(boot().submitCommand({ ...draft, payload: changed }), { code: "REQUEST_ID_PAYLOAD_MISMATCH" });
    assert.equal((await boot().submitCommand(draft)).deduplicated, true);
  });

  test(platform + " conflicting edit preserves original draft and same-key concurrent conflict deduplicates", async t => {
    const { svc, boot } = setup(t, { restrictCapabilities: undefined, targetStateReader: { getIssue: () => edit.payload } });
    const { operation: { operationId: id } } = await svc.submitCommand(edit);
    const conflict = await svc.submitDraft(id, override);
    assert.equal(conflict.conflictDiffs[0].draftValue, override.payload.title);
    assert.deepEqual(boot().getOperationEntry(id).payload, edit.payload);
    assert.equal(boot().getOperationEntry(id).record.baseVersion, null);
    assert.equal((await boot().submitCommand(edit)).deduplicated, true);
    const input = { ...edit, ...override, clientRequestId: "race", saveAsDraftOnly: false };
    const results = await Promise.all([svc.submitCommand(input), svc.submitCommand(input)]);
    assert.equal(results[0].operation.operationId, results[1].operation.operationId);
    assert.equal(results[1].deduplicated, true);
  });

  test(platform + " late conflict cannot overwrite a completed edit", async t => {
    const probe = Promise.withResolvers();
    let first = true;
    const { svc, boot, calls } = setup(t, {
      restrictCapabilities: undefined,
      targetStateReader: { getIssue() {
        if (!first) return edit.payload;
        first = false;
        return probe.promise;
      } },
    });
    const { operation: { operationId: id } } = await svc.submitCommand(edit);
    const late = svc.submitDraft(id, override);
    const winner = await svc.submitDraft(id, { payload: edit.payload });
    probe.resolve(edit.payload);
    await assert.rejects(late, { code: "OPERATION_NOT_DRAFT" });
    assert.equal(winner.operation.remoteOutcome, "succeeded");
    assert.equal(calls.length, 1);
    assert.deepEqual(boot().getOperationEntry(id).record, winner.operation);
  });

  test(platform + " new barrier wins over a late conflict", async t => {
    const probe = Promise.withResolvers();
    const { svc, calls, boot } = setup(t, {
      restrictCapabilities: undefined,
      targetStateReader: { getIssue: () => probe.promise },
      send() { throw new UncertainDeliveryError("unknown"); },
    });
    const { operation: { operationId: id } } = await svc.submitCommand(edit);
    const before = svc.getOperationEntry(id);
    const late = svc.submitDraft(id, override);
    const other = await svc.submitCommand({
      action: "create-comment", clientRequestId: "comment", payload: { iid: sample.id, body: sample.title },
    });
    probe.resolve(edit.payload);
    await assert.rejects(late, { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    assert.equal(other.operation.blocksTargetWrites, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(boot().getOperationEntry(id), before);
  });

  test(platform + " authorization changes during probe", async t => {
    const { svc, ctx, calls, boot } = setup(t);
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    const pending = svc.submitDraft(id, { payload: changed });
    const direct = svc.submitCommand({ ...draft, saveAsDraftOnly: false, clientRequestId: "direct" });
    ctx.authGeneration++;
    await Promise.all([pending, direct].map(p => assert.rejects(p, { code: "AUTH_GENERATION_CHANGED" })));
    assert.equal(calls.length, 0);
    assert.deepEqual(boot().getOperationEntry(id).payload, payload);
  });

  test(platform + " failed persistence never installs an entry or sends", async t => {
    const { svc, calls, boot } = setup(t);
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    const before = svc.getOperationEntry(id);
    renameSync(svc.file, svc.file + ".saved");
    mkdirSync(svc.file);
    await assert.rejects(svc.submitDraft(id, { payload: changed }), { code: /EPERM|EISDIR|EACCES/ });
    await assert.rejects(svc.submitCommand({ ...draft, clientRequestId: "other", saveAsDraftOnly: false }), { code: /EPERM|EISDIR|EACCES/ });
    rmSync(svc.file, { recursive: true });
    renameSync(svc.file + ".saved", svc.file);
    assert.equal(calls.length, 0);
    assert.deepEqual(readdirSync(dirname(svc.file)), ["operations.json"]);
    assert.deepEqual(svc.listOperations(), boot().listOperations());
    assert.deepEqual(svc.getOperationEntry(id), before);
  });

  function blockRename(svc) {
    renameSync(svc.file, svc.file + ".saved");
    mkdirSync(svc.file);
    return () => {
      rmdirSync(svc.file);
      renameSync(svc.file + ".saved", svc.file);
    };
  }

  const duplicate = { ...draft, clientRequestId: "again", saveAsDraftOnly: false };
  const uncertain = () => { throw new UncertainDeliveryError("unknown"); };
  const renameError = { code: /EPERM|EISDIR|EACCES/ };

  for (const status of ["succeeded", "not-applied", "inconclusive"]) {
    test(platform + " failed verify persistence retains barrier: " + status, async t => {
      let projections = 0;
      const { svc, boot, calls } = setup(t, { send: uncertain, onProject() { projections++; } });
      const { operation } = await svc.submitCommand({ ...draft, saveAsDraftOnly: false });
      const verify = () => svc.verifyUnknownOperation(operation.operationId, () => ({ status, authUnavailable: true }));
      const restore = blockRename(svc);
      try {
        await assert.rejects(verify(), renameError);
      } finally {
        restore();
      }
      assert.deepEqual(svc.getOperationEntry(operation.operationId).record, operation);
      assert.deepEqual(boot().getOperationEntry(operation.operationId).record, operation);
      await assert.rejects(svc.submitCommand(duplicate), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
      assert.equal(calls.length, 1);
      assert.deepEqual(readdirSync(dirname(svc.file)), ["operations.json"]);
      const result = await verify();
      assert.equal(result.operation.blocksTargetWrites, status === "inconclusive");
      assert.equal(projections, status === "succeeded" ? 1 : 0);
      assert.deepEqual(boot().getOperationEntry(operation.operationId).record, result.operation);
    });
  }

  for (const failReadback of [true, false]) {
    test(platform + " 201 survives journal failure in memory, failed readback=" + failReadback, async t => {
      const mock = await startMockPlatformServer(platform, [{ id: sample.id, membership: true }], "local", {});
      t.after(() => new Promise(resolve => mock.close(resolve)));
      const host = "127.0.0.1:" + mock.address().port;
      const writer = createRemoteWriter({
        projectId: String(sample.id), enabled: true, isolatedWriteTest: true,
        apiBase: "http://" + host + "/", getToken: () => "local", current: () => ctx,
      });
      let restore;
      let projections = 0;
      const { svc, boot, ctx } = setup(t, {
        async executor(...args) {
          try { return await writer.execute(...args); }
          finally { restore = blockRename(svc); }
        },
        onProject() { projections++; },
      });
      ctx.host = host;
      ctx.principalId = platform === "github" ? "1026" : "143";
      mock.failReadback = failReadback;
      const { operation: { operationId: id } } = await svc.submitCommand(draft);
      try {
        await assert.rejects(svc.submitDraft(id), renameError);
      } finally {
        restore();
      }
      const { record } = svc.getOperationEntry(id);
      assert.equal(record.remoteOutcome, "unknown");
      assert.equal(record.blocksTargetWrites, true);
      assert.ok(record.target.displayNumber > 0);
      const [durable] = JSON.parse(readFileSync(svc.file, "utf8")).entries;
      assert.equal(durable.record.remoteOutcome, "pending");
      assert.equal(durable.record.blocksTargetWrites, true);
      assert.equal(durable.record.target.kind, "new-issue");
      assert.deepEqual(readdirSync(dirname(svc.file)), ["operations.json"]);
      assert.equal((await svc.submitCommand(draft)).deduplicated, true);
      await assert.rejects(svc.submitDraft(id), { code: "OPERATION_NOT_DRAFT" });
      await assert.rejects(svc.submitCommand(duplicate), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
      mock.failReadback = false;
      const verified = await svc.verifyUnknownOperation(id, writer.verify);
      assert.equal(verified.operation.remoteOutcome, "succeeded");
      assert.deepEqual(boot().getOperationEntry(id).record, JSON.parse(JSON.stringify(verified.operation)));
      assert.equal(projections, 1);
      assert.equal(mock.calls.filter(c => c.method === "POST").length, 1);
    });
  }

  test(platform + " verification rechecks generation after read and projection", async t => {
    const { svc, ctx, boot } = setup(t, { send: uncertain, onProject() { ctx.authGeneration++; } });
    const { operation: { operationId: id } } = await svc.submitCommand({ ...draft, saveAsDraftOnly: false });
    for (const status of ["not-applied", "succeeded"]) {
      const result = await svc.verifyUnknownOperation(id, () => {
        if (status === "not-applied") ctx.authGeneration++;
        return { status };
      });
      assert.equal(result.operation.verificationState, "verification-blocked");
      assert.equal(result.operation.blocksTargetWrites, true);
      assert.deepEqual(boot().getOperationEntry(id).record, result.operation);
      ctx.authGeneration--;
    }
  });

  test(platform + " concurrent verification cannot duplicate projection or downgrade success", async t => {
    const started = Promise.withResolvers();
    const projection = Promise.withResolvers();
    const late = Promise.withResolvers();
    let count = 0;
    const { svc, boot } = setup(t, { send: uncertain, onProject() {
      count++;
      started.resolve();
      return projection.promise;
    } });
    const { operation: { operationId: id } } = await svc.submitCommand({ ...draft, saveAsDraftOnly: false });
    const pending = svc.verifyUnknownOperation(id, () => late.promise);
    const verify = () => svc.verifyUnknownOperation(id, () => ({ status: "succeeded" }));
    const winner = verify();
    await started.promise;
    const concurrent = verify();
    await assert.rejects(svc.submitCommand(duplicate), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    projection.resolve();
    const result = await winner;
    await concurrent;
    late.resolve({ status: "inconclusive", authUnavailable: true });
    assert.deepEqual((await pending).operation, result.operation);
    assert.equal(count, 1);
    assert.equal(result.operation.remoteOutcome, "succeeded");
    assert.deepEqual(boot().getOperationEntry(id).record, result.operation);
  });

  test(platform + " failed refusal persistence keeps attempted content blocked and verifiable", async t => {
    let restore;
    const { svc, calls } = setup(t, { send() {
      restore = blockRename(svc);
      throw new ApiError(403, "WRITE_FORBIDDEN", "403");
    } });
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    try {
      await assert.rejects(svc.submitDraft(id, { payload: changed }), renameError);
    } finally {
      restore();
    }
    assert.deepEqual(svc.getOperationEntry(id).payload, changed);
    await assert.rejects(svc.submitCommand({ ...duplicate, payload: changed }), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    const result = await svc.verifyUnknownOperation(id, () => ({ status: "inconclusive" }));
    assert.equal(result.operation.remoteOutcome, "unknown");
    assert.equal(result.operation.blocksTargetWrites, true);
    assert.equal(calls.length, 1);
  });

  test(platform + " projection failure retains proof against a late negative, then recovers", async t => {
    let count = 0;
    const late = Promise.withResolvers();
    const { svc, boot, calls } = setup(t, { send: uncertain, onProject() {
      if (++count === 1) throw new Error("projection");
    } });
    const { operation: { operationId: id } } = await svc.submitCommand({ ...draft, saveAsDraftOnly: false });
    const pending = svc.verifyUnknownOperation(id, () => late.promise);
    const verify = () => svc.verifyUnknownOperation(id, () => ({ status: "succeeded" }));
    const first = await verify();
    assert.equal(first.operation.error.code, "PROJECTION_PENDING");
    assert.equal(first.operation.blocksTargetWrites, true);
    late.resolve({ status: "not-applied" });
    assert.deepEqual((await pending).operation, first.operation);
    await assert.rejects(svc.submitCommand(duplicate), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    const result = await verify();
    assert.equal(result.operation.remoteOutcome, "succeeded");
    assert.deepEqual(boot().getOperationEntry(id).record, result.operation);
    assert.equal(count, 2);
    assert.equal(calls.length, 1);
  });

  test(platform + " initial permission, explicit refusal and read-only drafts", async t => {
    const { svc, boot } = setup(t, { send() { throw new ApiError(403, "WRITE_FORBIDDEN", "403"); } });
    for (const cap of [svc.evaluateCapabilities().createIssue, svc.evaluateCapabilities().createComment]) {
      assert.equal(cap.status, "supported");
      assert.equal(cap.authorized, "unknown");
    }
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    await assert.rejects(svc.submitDraft(id, { payload: changed }), { code: "WRITE_FORBIDDEN" });
    assert.equal(boot().evaluateCapabilities().createIssue.authorized, false);
    assert.deepEqual(boot().getOperationEntry(id).payload, payload);
    assert.equal((await boot().submitCommand(draft)).deduplicated, true);
    await svc.recheckWriteRefusals(async () => true);
    assert.equal(svc.evaluateCapabilities().createIssue.authorized, "unknown");
    await assert.rejects(svc.submitDraft(id), { code: "WRITE_FORBIDDEN" });
    assert.equal(boot().evaluateCapabilities().createIssue.authorized, false);
    const disabled = setup(t, { disabled: true });
    assert.equal(disabled.svc.evaluateCapabilities().createIssue.implemented, false);
    assert.equal(disabled.svc.evaluateCapabilities().createIssue.authorized, "unknown");
    const saved = await disabled.svc.submitCommand(draft);
    await assert.rejects(disabled.svc.submitDraft(saved.operation.operationId), { code: "CAPABILITY_UNIMPLEMENTED" });
    assert.equal(disabled.calls.length, 0);
  });

  test(platform + " unknown receipt after a refusal keeps the attempted payload", async t => {
    const project = { id: sample.id, membership: true };
    const mock = await startMockPlatformServer(platform, [project], "local", {});
    t.after(() => new Promise(resolve => mock.close(resolve)));
    const host = "127.0.0.1:" + mock.address().port;
    const current = () => ctx;
    const writer = createRemoteWriter({
      projectId: String(project.id), enabled: true, isolatedWriteTest: true,
      apiBase: "http://" + host + "/", getToken: () => "local", current,
    });
    const { svc, boot, ctx } = setup(t, { executor: writer.execute });
    ctx.host = host;
    ctx.principalId = platform === "github" ? "1026" : "143";
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    mock.rejectWrite = true;
    await assert.rejects(svc.submitDraft(id, { payload: changed }), { code: "WRITE_FORBIDDEN" });
    assert.deepEqual(boot().getOperationEntry(id).payload, payload);
    mock.rejectWrite = false;
    await svc.recheckWriteRefusals(writer.checkProjectRole);
    mock.once("request", () => { ctx.authGeneration++; });
    await assert.rejects(svc.submitDraft(id, { payload: changed }), { code: "AUTH_GENERATION_CHANGED" });
    assert.equal(mock.calls.filter(c => c.method === "POST").length, 1);
    ctx.authGeneration--;
    mock.failReadback = true;
    await svc.submitDraft(id, { payload: changed });
    assert.equal(mock.calls.filter(c => c.method === "POST").length, 2);
    const restarted = boot();
    assert.deepEqual(restarted.getOperationEntry(id).payload, changed);
    assert.equal(restarted.getOperationEntry(id).record.remoteOutcome, "unknown");
    await assert.rejects(restarted.submitDraft(id), { code: "OPERATION_NOT_DRAFT" });
    assert.equal((await restarted.submitCommand(draft)).deduplicated, true);
  });

  test(platform + " failed projection retains sent content and barrier", async t => {
    const projection = Promise.withResolvers();
    const started = Promise.withResolvers();
    const { svc, boot } = setup(t, { onProject() { started.resolve(); return projection.promise; } });
    const { operation: { operationId: id } } = await svc.submitCommand(draft);
    const submitting = svc.submitDraft(id, { payload: changed });
    await started.promise;
    await assert.rejects(svc.submitCommand({
      ...draft, saveAsDraftOnly: false, clientRequestId: "concurrent", payload: changed,
    }), { code: "TARGET_WRITE_BARRIER_UNKNOWN" });
    projection.reject(new Error("projection"));
    await submitting;
    const saved = boot().getOperationEntry(id);
    assert.equal(saved.record.remoteOutcome, "unknown");
    assert.equal(saved.record.blocksTargetWrites, true);
    assert.deepEqual(saved.payload, changed);
    await assert.rejects(boot().submitDraft(id), { code: "OPERATION_NOT_DRAFT" });
    const negative = await svc.verifyUnknownOperation(id, () => ({ status: "not-applied" }));
    assert.equal(negative.operation.blocksTargetWrites, true);
  });
}
