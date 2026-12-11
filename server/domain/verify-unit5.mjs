// U5 确定性验证门禁：四层平台能力矩阵、GitLab 免费档正文规范行 + relates_to 路由、legacy: 评论保护、
// clientRequestId 幂等去重/载荷冲突/过期、离线草稿非自动提交与显式人工提交、同字段并发冲突保留草稿、
// 崩溃/超时 unknown 同目标写入屏障（锁 #11 放行 #12）、失权 verification-blocked 与权威核验收敛。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { parseBodyBlockedBy, parseBodyPartOf } from "./kernel.ts";
import {
  CommandService,
  formatCanonicalRelationBody,
  UncertainDeliveryError,
} from "../lib/command-service.ts";
import { ApiError } from "../lib/errors.ts";

const summary = {
  assertions: 0,
  scenariosPassed: [],
};

function check(cond, msg) {
  assert.ok(cond, msg);
  summary.assertions += 1;
}

async function expectApiError(fn, expectedStatus, expectedCodeSubstr, label) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  check(caught instanceof ApiError, `${label}: expected ApiError, got ${caught}`);
  check(
    caught.status === expectedStatus,
    `${label}: expected HTTP ${expectedStatus}, got ${caught.status} (${caught.code}: ${caught.message})`,
  );
  if (expectedCodeSubstr) {
    check(
      caught.code.includes(expectedCodeSubstr),
      `${label}: expected code containing '${expectedCodeSubstr}', got '${caught.code}'`,
    );
  }
  return caught;
}

const rootTmp = mkdtempSync(join(os.tmpdir(), "wf-u5-verify-"));

try {
  // ───────────────────────────────────────────────────────────────────────────
  // 1. 四层能力矩阵门禁、真实删除保护、GitLab 免费档正文规范行 + relates_to (targetProjectId) 路由
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s1-capabilities");
    let nowMs = Date.parse("2026-12-12T08:00:00.000Z");
    let platform = "gitlab";
    let gitlabFreeTier = true;
    let hasWritePermission = true;
    let hasDeletePermission = false;
    const dispatchedCommands = [];
    const issueState = new Map([
      [
        10,
        {
          iid: 10,
          title: "GitLab Free Tier Task",
          body: "Part of #2\n\nExisting specification details.\nMore body lines.",
          version: "v1",
        },
      ],
    ]);

    const svc = new CommandService({
      partitionDir: dir,
      projectKey: "neon/TWE/aes-agent",
      targetProjectId: 2390,
      now: () => new Date(nowMs),
      getAccessContext: () => ({
        bindingId: "gl-51vr-piao",
        platform,
        host: platform === "gitlab" ? "git.51vr.local" : "github.com",
        principalId: "u-50",
        authGeneration: 1,
      }),
      getCapabilityContext: () => ({
        platform,
        gitlabFreeTier,
        hasWritePermission,
        hasDeletePermission,
      }),
      targetStateReader: {
        getIssue: (_pk, iid) => issueState.get(iid) ?? null,
        getComment: () => null,
      },
      executor: async (cmd) => {
        // 核验：在 executor 被调用的瞬间，operations.json 必须已经原子持久化 dispatched + pending！
        check(existsSync(svc.file), "operations.json must exist on disk BEFORE remote dispatch");
        const diskDuringDispatch = JSON.parse(readFileSync(svc.file, "utf8"));
        const latestOnDisk = diskDuringDispatch.entries[diskDuringDispatch.entries.length - 1];
        check(
          latestOnDisk.record.dispatchState === "dispatched" &&
            latestOnDisk.record.remoteOutcome === "pending",
          "operation must be persisted as dispatched+pending BEFORE upstream execution",
        );
        dispatchedCommands.push(cmd);
        return {};
      },
    });

    // 1a. delete-issue 缺少 confirmPermanentDelete -> 422 拒绝，绝不伪装成 close-issue
    await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-del-no-confirm",
          action: "delete-issue",
          payload: { iid: 10, confirmPermanentDelete: false },
        }),
      422,
      "DELETE_CONFIRMATION_REQUIRED",
      "delete-issue without confirmPermanentDelete",
    );
    check(dispatchedCommands.length === 0, "rejected delete-issue must never dispatch close-issue");

    // 1b. delete-issue 在无删除权限（forbidden）时 -> 403 CAPABILITY_FORBIDDEN，携带准确 tier 状态与原因
    const forbiddenDelErr = await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-del-forbidden",
          action: "delete-issue",
          payload: { iid: 10, confirmPermanentDelete: true },
        }),
      403,
      "CAPABILITY_FORBIDDEN",
      "delete-issue without delete permission",
    );
    check(
      forbiddenDelErr.message.includes("[forbidden]") && forbiddenDelErr.message.includes("DELETE issue"),
      "403 capability error must include [forbidden] tier status and GitLab delete reason",
    );
    check(dispatchedCommands.length === 0, "forbidden delete-issue must not dispatch anything");

    // 1c. 开启删除权限后，真实永久删除成功派发 delete-issue（绝非 close-issue）
    hasDeletePermission = true;
    const realDelRes = await svc.submitCommand({
      clientRequestId: "req-del-real",
      action: "delete-issue",
      payload: { iid: 10, confirmPermanentDelete: true },
    });
    check(realDelRes.operation.remoteOutcome === "succeeded", "authorized delete-issue must succeed");
    check(
      dispatchedCommands.length === 1 &&
        dispatchedCommands[0].kind === "delete-issue" &&
        dispatchedCommands[0].confirmPermanentDelete === true,
      "dispatched command must be authentic delete-issue",
    );

    // 1d. GitLab Free Tier 尝试写回不支持的原生 workflowStatus -> 422 CAPABILITY_UNSUPPORTED
    const wfErr = await expectApiError(
      () =>
        svc.submitCommand(
          {
            clientRequestId: "req-gl-workflow",
            action: "edit-issue",
            payload: { iid: 10, title: "Updated" },
          },
          { workflowStatus: "In progress" },
        ),
      422,
      "CAPABILITY_UNSUPPORTED",
      "GitLab Free-tier native workflow writeback rejection",
    );
    check(
      wfErr.message.includes("unsupported_by_plan"),
      "workflow rejection must carry exact tier status unsupported_by_plan",
    );

    // 1e. GitLab Free Tier update-relations：原生 blocks 为 unsupported_by_plan，
    // 自动路由至正文规范行 `Part of #5` + `Blocked by: #7, #8` 并派发必带 targetProjectId=2390 的 relates_to 链接！
    const relRes = await svc.submitCommand({
      clientRequestId: "req-gl-free-relations",
      action: "update-relations",
      payload: {
        iid: 10,
        parentIid: 5,
        blockedByIids: [7, 8, 7],
        relatesToIids: [9],
        expectedBody: "Part of #2\n\nExisting specification details.\nMore body lines.",
      },
    });
    check(relRes.operation.remoteOutcome === "succeeded", "GitLab Free-tier update-relations must succeed");
    const lastCmd = dispatchedCommands[dispatchedCommands.length - 1];
    check(
      lastCmd.kind === "update-relations" && lastCmd.routingMode === "body-convention-and-relates",
      "GitLab Free-tier relations must route via body-convention-and-relates",
    );
    check(
      parseBodyPartOf(lastCmd.updatedBody) === 5,
      `updatedBody must contain canonical Part of #5, got: ${lastCmd.updatedBody}`,
    );
    check(
      JSON.stringify(parseBodyBlockedBy(lastCmd.updatedBody)) === JSON.stringify([7, 8]),
      `updatedBody must contain canonical Blocked by: #7, #8, got: ${lastCmd.updatedBody}`,
    );
    check(
      lastCmd.updatedBody.includes("Existing specification details.\nMore body lines."),
      "updatedBody must preserve non-header markdown content verbatim",
    );
    check(
      Array.isArray(lastCmd.gitlabRelatesToLinks) &&
        lastCmd.gitlabRelatesToLinks.length === 4 &&
        lastCmd.gitlabRelatesToLinks.every(
          (l) => l.targetProjectId === 2390 && l.linkType === "relates_to",
        ),
      "all GitLab 19.x relates_to links must carry mandatory numeric targetProjectId=2390",
    );

    // 补充检查 formatCanonicalRelationBody 清除归属与阻塞行的确定性
    const clearedBody = formatCanonicalRelationBody(lastCmd.updatedBody, {
      parentIid: null,
      blockedByIids: [],
    });
    check(
      clearedBody === "Existing specification details.\nMore body lines.",
      `clearing canonical headers must leave clean body, got: ${JSON.stringify(clearedBody)}`,
    );

    // 1f. 只读权限下所有写回门禁返回 403 CAPABILITY_FORBIDDEN
    hasWritePermission = false;
    await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-readonly-create",
          action: "create-issue",
          payload: { title: "Should fail", body: "" },
        }),
      403,
      "CAPABILITY_FORBIDDEN",
      "read-only user create-issue rejection",
    );

    summary.scenariosPassed.push("1-four-tier-capability-gate-and-gitlab-free-routing");
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2. legacy-unmapped 历史缓存评论编辑/删除拒绝（proposal.md §4）
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s2-legacy-comment");
    let dispatchCount = 0;
    const svc = new CommandService({
      partitionDir: dir,
      projectKey: "parkth1026/wayfinder-graph",
      getAccessContext: () => ({
        bindingId: "gh-park",
        platform: "github",
        host: "github.com",
        principalId: "parkth1026",
        authGeneration: 1,
      }),
      getCapabilityContext: () => ({
        platform: "github",
        hasWritePermission: true,
        hasDeletePermission: true,
      }),
      executor: async () => {
        dispatchCount += 1;
        return {};
      },
    });

    const editLegacyErr = await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-legacy-edit",
          action: "edit-comment",
          payload: {
            iid: 13,
            commentId: "legacy:13:0",
            body: "Attempted edit on legacy unmapped note",
          },
        }),
      409,
      "LEGACY_UNMAPPED_COMMENT",
      "edit-comment on legacy: commentId",
    );
    check(
      editLegacyErr.message ===
        "历史缓存评论缺少远端稳定 ID，需先刷新获取真实评论 ID 后才能编辑或删除",
      "legacy edit rejection must match exact required message",
    );

    await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-legacy-del",
          action: "delete-comment",
          payload: {
            iid: 13,
            commentId: "legacy:13:2",
          },
        }),
      409,
      "LEGACY_UNMAPPED_COMMENT",
      "delete-comment on legacy: commentId",
    );
    check(dispatchCount === 0, "legacy: comment mutations must never hit upstream");

    // 真实稳定 ID 评论编辑正常通过
    const okComment = await svc.submitCommand({
      clientRequestId: "req-real-comment-edit",
      action: "edit-comment",
      payload: {
        iid: 13,
        commentId: "IC_kwDORealComment99",
        body: "Updated with stable comment ID",
      },
    });
    check(okComment.operation.remoteOutcome === "succeeded" && dispatchCount === 1, "stable commentId edit must succeed");

    summary.scenariosPassed.push("2-legacy-unmapped-comment-protection");
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3. clientRequestId 幂等受理窗口：同载荷零重复派发、异载荷 409、超窗 409
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s3-idempotency");
    let clockMs = Date.parse("2026-12-12T09:00:00.000Z");
    let upstreamCalls = 0;
    const dedupWindowMs = 60 * 60 * 1000; // 1h 测试窗口

    const svc = new CommandService({
      partitionDir: dir,
      projectKey: "parkth1026/wayfinder-graph",
      dedupWindowMs,
      now: () => new Date(clockMs),
      getAccessContext: () => ({
        bindingId: "gh-park",
        platform: "github",
        host: "github.com",
        principalId: "parkth1026",
        authGeneration: 1,
      }),
      getCapabilityContext: () => ({
        platform: "github",
        hasWritePermission: true,
        hasDeletePermission: true,
      }),
      executor: async () => {
        upstreamCalls += 1;
        return {
          target: {
            platform: "github",
            host: "github.com",
            projectKey: "parkth1026/wayfinder-graph",
            kind: "issue",
            stableId: "101",
            displayNumber: 101,
          },
        };
      },
    });

    const first = await svc.submitCommand({
      clientRequestId: "idem-key-001",
      action: "create-issue",
      payload: { title: "Idempotent Issue", body: "Hello", labels: ["wayfinder:task"] },
    });
    check(first.deduplicated === false && upstreamCalls === 1, "first submission must dispatch once");

    // 10 分钟内相同 clientRequestId + 等价载荷 -> deduplicated: true，零额外上游调用
    clockMs += 10 * 60 * 1000;
    const second = await svc.submitCommand({
      clientRequestId: "idem-key-001",
      action: "create-issue",
      payload: { body: "Hello", labels: ["wayfinder:task"], title: "Idempotent Issue" },
    });
    check(second.deduplicated === true, "identical retry within window must return deduplicated=true");
    check(
      second.operation.operationId === first.operation.operationId,
      "deduplicated response must return original operationRecord",
    );
    check(upstreamCalls === 1, "deduplicated retry must execute ZERO duplicate upstream dispatches");

    // 窗口内相同 clientRequestId + 不同载荷 -> 409 REQUEST_ID_PAYLOAD_MISMATCH
    const mismatchErr = await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "idem-key-001",
          action: "create-issue",
          payload: { title: "Mutated Title!", body: "Hello", labels: ["wayfinder:task"] },
        }),
      409,
      "REQUEST_ID_PAYLOAD_MISMATCH",
      "same clientRequestId with different payload",
    );
    check(mismatchErr.message === "clientRequestId 已绑定不同操作载荷", "exact payload mismatch message");
    check(upstreamCalls === 1, "payload mismatch must not dispatch");

    // 超过保留窗口后重交旧 clientRequestId -> 409 REQUEST_ID_EXPIRED
    clockMs += dedupWindowMs + 1000;
    const expiredErr = await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "idem-key-001",
          action: "create-issue",
          payload: { title: "Idempotent Issue", body: "Hello", labels: ["wayfinder:task"] },
        }),
      409,
      "REQUEST_ID_EXPIRED",
      "expired clientRequestId replay",
    );
    check(
      expiredErr.message === "过期的 clientRequestId 重交已拒绝，请生成新请求键",
      "exact expired request id message",
    );
    check(upstreamCalls === 1, "expired replay must not dispatch");

    summary.scenariosPassed.push("3-client-request-id-dedup-mismatch-expiry");
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 4. 离线草稿：恢复在线绝不自动提交，仅显式 submitDraft 且校验 authGeneration 一致才派发
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s4-offline-drafts");
    let offline = true;
    let authGeneration = 1;
    let upstreamCalls = 0;

    const makeService = () =>
      new CommandService({
        partitionDir: dir,
        projectKey: "parkth1026/wayfinder-graph",
        isOffline: () => offline,
        getAccessContext: () => ({
          bindingId: "gh-park",
          platform: "github",
          host: "github.com",
          principalId: "parkth1026",
          authGeneration,
        }),
        getCapabilityContext: () => ({
          platform: "github",
          hasWritePermission: true,
          hasDeletePermission: false,
        }),
        executor: async () => {
          upstreamCalls += 1;
          return {};
        },
      });

    const svc = makeService();

    // 离线态提交自动落为 draft
    const offlineDraft = await svc.submitCommand({
      clientRequestId: "draft-offline-1",
      action: "create-comment",
      payload: { iid: 21, body: "Drafted while offline" },
    });
    check(
      offlineDraft.operation.dispatchState === "draft" &&
        offlineDraft.operation.remoteOutcome === "pending" &&
        offlineDraft.operation.projectionState === "pending" &&
        offlineDraft.operation.verificationState === "not-needed" &&
        offlineDraft.operation.blocksTargetWrites === false,
      "offline submission must persist exact draft state tuple",
    );
    check(upstreamCalls === 0, "offline draft must not call executor");

    // 恢复在线（甚至重启实例）绝不自动发送草稿
    offline = false;
    const reloadedSvc = makeService();
    const listedAfterOnline = reloadedSvc.listOperations();
    check(
      listedAfterOnline.operations.length === 1 &&
        listedAfterOnline.operations[0].dispatchState === "draft" &&
        upstreamCalls === 0,
      "transitioning online or restarting must NEVER auto-submit any draft",
    );

    // 在线态显式 saveAsDraftOnly: true 同样只存草稿不发送
    const explicitDraft = await reloadedSvc.submitCommand({
      clientRequestId: "draft-explicit-2",
      action: "close-issue",
      payload: { iid: 22 },
      saveAsDraftOnly: true,
    });
    check(
      explicitDraft.operation.dispatchState === "draft" && upstreamCalls === 0,
      "saveAsDraftOnly=true while online must stay draft",
    );

    // 若 authGeneration 已变更（账号重绑/切换代次），submitDraft 必须 409 拒绝跨代提交
    authGeneration = 2;
    await expectApiError(
      () => reloadedSvc.submitDraft(offlineDraft.operation.operationId),
      409,
      "AUTH_GENERATION_CHANGED",
      "submitDraft across changed authGeneration",
    );
    check(upstreamCalls === 0, "authGeneration mismatch must block draft dispatch");

    // 切回原 authGeneration = 1，显式人工调用 submitDraft -> 成功派发
    authGeneration = 1;
    const submitted = await reloadedSvc.submitDraft(offlineDraft.operation.operationId);
    check(
      submitted.operation.dispatchState === "dispatched" &&
        submitted.operation.remoteOutcome === "succeeded" &&
        submitted.operation.projectionState === "applied" &&
        upstreamCalls === 1,
      "explicit submitDraft under matching authGeneration must dispatch and apply",
    );

    summary.scenariosPassed.push("4-offline-draft-no-autosubmit-and-authgen-guard");
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 5. 同字段并发编辑冲突检测：绝不覆盖远端新值，保留用户草稿并返回结构化 conflictDiffs
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s5-conflict-detection");
    let upstreamCalls = 0;
    const remoteIssue = {
      iid: 30,
      title: "Remote Title Modified By Teammate",
      body: "Remote Body v2",
      version: "etag-v2",
    };

    const svc = new CommandService({
      partitionDir: dir,
      projectKey: "parkth1026/wayfinder-graph",
      getAccessContext: () => ({
        bindingId: "gh-park",
        platform: "github",
        host: "github.com",
        principalId: "parkth1026",
        authGeneration: 1,
      }),
      getCapabilityContext: () => ({
        platform: "github",
        hasWritePermission: true,
      }),
      targetStateReader: {
        getIssue: (_pk, iid) => (iid === 30 ? remoteIssue : null),
        getComment: () => null,
      },
      executor: async (cmd) => {
        upstreamCalls += 1;
        if (cmd.kind === "edit-issue") {
          if (cmd.title !== undefined) remoteIssue.title = cmd.title;
          if (cmd.body !== undefined) remoteIssue.body = cmd.body;
        }
        return {};
      },
    });

    const conflictRes = await svc.submitCommand({
      clientRequestId: "edit-conflict-30",
      action: "edit-issue",
      payload: {
        iid: 30,
        title: "My Local Draft Title",
        expectedTitle: "Original Base Title v1",
      },
    });

    check(upstreamCalls === 0, "concurrent conflict must NOT overwrite remote state");
    check(
      conflictRes.operation.dispatchState === "draft",
      "conflicting edit must remain saved as dispatchState='draft'",
    );
    check(
      Array.isArray(conflictRes.conflictDiffs) &&
        conflictRes.conflictDiffs.length === 1 &&
        conflictRes.conflictDiffs[0].field === "title" &&
        conflictRes.conflictDiffs[0].baseValue === "Original Base Title v1" &&
        conflictRes.conflictDiffs[0].draftValue === "My Local Draft Title" &&
        conflictRes.conflictDiffs[0].remoteValue === "Remote Title Modified By Teammate",
      `conflictDiffs must carry exact base/draft/remote values, got ${JSON.stringify(conflictRes.conflictDiffs)}`,
    );

    // 验证用户草稿载荷在磁盘上完整保留，未丢失
    const savedEntry = svc.getOperationEntry(conflictRes.operation.operationId);
    check(
      savedEntry !== null && savedEntry.payload.title === "My Local Draft Title",
      "user's draft payload must be durably preserved on disk after conflict",
    );

    // 用户审阅差异后，基于最新远端基线显式人工提交草稿 -> 成功收敛
    const resolvedRes = await svc.submitDraft(conflictRes.operation.operationId, {
      payload: {
        iid: 30,
        title: "Merged Title After Diff Review",
        expectedTitle: "Remote Title Modified By Teammate",
      },
    });
    check(
      resolvedRes.operation.dispatchState === "dispatched" &&
        resolvedRes.operation.remoteOutcome === "succeeded" &&
        upstreamCalls === 1 &&
        remoteIssue.title === "Merged Title After Diff Review",
      "re-submitting draft with updated expectedTitle must succeed cleanly",
    );

    summary.scenariosPassed.push("5-same-field-concurrent-conflict-diff-preservation");
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 6. 超时/崩溃 -> unknown 状态、同目标写入屏障（拦 #11 放行 #12）、失权 verification-blocked 与权威核验收敛
  // ───────────────────────────────────────────────────────────────────────────
  {
    const dir = join(rootTmp, "s6-unknown-barrier-and-recovery");
    let authAvailable = true;
    let shouldTimeout = true;
    let projectedCount = 0;

    const makeBarrierSvc = () =>
      new CommandService({
        partitionDir: dir,
        projectKey: "parkth1026/wayfinder-graph",
        isAuthAvailable: () => authAvailable,
        getAccessContext: () => ({
          bindingId: "gh-park",
          platform: "github",
          host: "github.com",
          principalId: "parkth1026",
          authGeneration: 1,
        }),
        getCapabilityContext: () => ({
          platform: "github",
          hasWritePermission: true,
        }),
        executor: async (cmd) => {
          if (shouldTimeout && cmd.kind === "edit-issue" && cmd.iid === 11) {
            throw new UncertainDeliveryError("gh subprocess timed out after stdin write");
          }
          return {};
        },
        onProject: () => {
          projectedCount += 1;
        },
      });

    const svc = makeBarrierSvc();

    // 6a. Issue #11 写回遭遇传输超时（uncertainDelivery） -> 立即落盘为 unknown + blocksTargetWrites: true
    const timeoutRes = await svc.submitCommand({
      clientRequestId: "req-timeout-11",
      action: "edit-issue",
      payload: { iid: 11, title: "Uncertain Title on #11" },
    });
    check(
      timeoutRes.operation.remoteOutcome === "unknown" &&
        timeoutRes.operation.verificationState === "verifying" &&
        timeoutRes.operation.blocksTargetWrites === true,
      "uncertain delivery timeout must persist unknown + verifying + blocksTargetWrites=true",
    );

    // 6b. 同目标屏障：对同一个 Issue #11 的新写回（编辑或评论）必须以 409 TARGET_WRITE_BARRIER_UNKNOWN 拦截！
    const barrierErr = await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-blocked-on-11",
          action: "close-issue",
          payload: { iid: 11 },
        }),
      409,
      "TARGET_WRITE_BARRIER_UNKNOWN",
      "write to same issue #11 under unknown barrier",
    );
    check(
      barrierErr.message === "该目标存在结果未知的前置写入，核验完成前暂停同目标修改",
      "exact target write barrier message",
    );

    await expectApiError(
      () =>
        svc.submitCommand({
          clientRequestId: "req-comment-blocked-on-11",
          action: "create-comment",
          payload: { iid: 11, body: "Comment on #11 should also pause while #11 is unknown" },
        }),
      409,
      "TARGET_WRITE_BARRIER_UNKNOWN",
      "comment on issue #11 under unknown barrier",
    );

    // 6c. 目标隔离：对无关 Issue #12 的写回必须完全畅通成功！
    const issue12Res = await svc.submitCommand({
      clientRequestId: "req-unrelated-12",
      action: "edit-issue",
      payload: { iid: 12, title: "Issue #12 Unblocked Write" },
    });
    check(
      issue12Res.operation.remoteOutcome === "succeeded" && projectedCount === 1,
      "writes to unrelated issue #12 must succeed while issue #11 is blocked by unknown barrier",
    );

    // 6d. 核验 inconclusive -> 保持 unknown 与屏障，绝不盲目重发
    const inconclusiveRes = await svc.verifyUnknownOperation(
      timeoutRes.operation.operationId,
      async () => ({ status: "inconclusive" }),
    );
    check(
      inconclusiveRes.operation.remoteOutcome === "unknown" &&
        inconclusiveRes.operation.blocksTargetWrites === true,
      "inconclusive verification must keep unknown and target barrier active",
    );

    // 6e. 原授权失权/移除（authUnavailable） -> verificationState = "verification-blocked"，严禁借其他账号核验
    authAvailable = false;
    const authBlockedRes = await svc.verifyUnknownOperation(
      timeoutRes.operation.operationId,
      async () => {
        throw new Error("verifier must not even run with wrong/unavailable auth");
      },
    );
    check(
      authBlockedRes.operation.verificationState === "verification-blocked" &&
        authBlockedRes.operation.remoteOutcome === "unknown" &&
        authBlockedRes.operation.blocksTargetWrites === true,
      "revoked auth must transition unknown op to verification-blocked while keeping barrier",
    );

    // 6f. 恢复原账号授权后，权威核验发现远端已生效 -> 收敛为 succeeded + verified，应用本地投影并解除 #11 屏障！
    authAvailable = true;
    shouldTimeout = false;
    const prevProjected = projectedCount;
    const convergedRes = await svc.verifyUnknownOperation(
      timeoutRes.operation.operationId,
      async () => ({ status: "succeeded" }),
    );
    check(
      convergedRes.operation.remoteOutcome === "succeeded" &&
        convergedRes.operation.verificationState === "verified" &&
        convergedRes.operation.projectionState === "applied" &&
        convergedRes.operation.blocksTargetWrites === false &&
        projectedCount === prevProjected + 1,
      "authoritative match must converge to succeeded+verified, run projection, and lift barrier",
    );

    // 屏障解除后，Issue #11 的后续写回立即恢复畅通！
    const afterLiftRes = await svc.submitCommand({
      clientRequestId: "req-after-lift-11",
      action: "edit-issue",
      payload: { iid: 11, title: "Issue #11 Write After Barrier Lifted" },
    });
    check(
      afterLiftRes.operation.remoteOutcome === "succeeded",
      "issue #11 writes must succeed once unknown verification converges",
    );

    // 6g. 模拟进程在 dispatched + pending 半途崩溃（直接落盘一条未决记录），重启 load() 必须立即转 unknown 并锁住同目标；
    //     随后权威核验证明远端未发生（not-applied） -> 收敛为 failed + verified，保留原载荷并解除屏障！
    const diskRaw = JSON.parse(readFileSync(svc.file, "utf8"));
    diskRaw.entries.push({
      record: {
        clientRequestId: "req-crashed-inflight-15",
        operationId: "op_crashed_15",
        accessContext: {
          bindingId: "gh-park",
          platform: "github",
          host: "github.com",
          principalId: "parkth1026",
          authGeneration: 1,
        },
        target: {
          platform: "github",
          host: "github.com",
          projectKey: "parkth1026/wayfinder-graph",
          kind: "issue",
          stableId: "15",
          displayNumber: 15,
        },
        action: "create-comment",
        baseVersion: null,
        dispatchState: "dispatched",
        remoteOutcome: "pending",
        projectionState: "pending",
        verificationState: "not-needed",
        blocksTargetWrites: false,
        createdAt: "2026-12-12T10:00:00.000Z",
        updatedAt: "2026-12-12T10:00:00.000Z",
        error: null,
      },
      payloadHash: "simulated-crash-hash",
      payload: { iid: 15, body: "Non-idempotent comment in flight during crash" },
      resolvedCommand: {
        kind: "create-comment",
        platform: "github",
        projectKey: "parkth1026/wayfinder-graph",
        iid: 15,
        body: "Non-idempotent comment in flight during crash",
      },
    });
    writeFileSync(svc.file, JSON.stringify(diskRaw, null, 2), "utf8");

    // 重启新实例 -> load() 自动将 dispatched+pending 落盘转为 unknown + verifying + blocksTargetWrites=true
    const restartedSvc = makeBarrierSvc();
    const recoveredEntry = restartedSvc.getOperationEntry("op_crashed_15");
    check(
      recoveredEntry !== null &&
        recoveredEntry.record.remoteOutcome === "unknown" &&
        recoveredEntry.record.verificationState === "verifying" &&
        recoveredEntry.record.blocksTargetWrites === true,
      "startup load() must immediately transition crashed dispatched+pending entry to unknown+verifying+blocksTargetWrites",
    );
    // 确认磁盘文件已被同步改写（而非仅在内存中）
    const persistedAfterRestart = JSON.parse(readFileSync(restartedSvc.file, "utf8"));
    const onDiskCrashed = persistedAfterRestart.entries.find((e) => e.record.operationId === "op_crashed_15");
    check(
      onDiskCrashed.record.remoteOutcome === "unknown" && onDiskCrashed.record.blocksTargetWrites === true,
      "crash recovery transition to unknown must be durably persisted on disk during load()",
    );

    // 核验前 Issue #15 被屏障锁定，Issue #16 正常放行
    await expectApiError(
      () =>
        restartedSvc.submitCommand({
          clientRequestId: "req-15-blocked-after-crash",
          action: "close-issue",
          payload: { iid: 15 },
        }),
      409,
      "TARGET_WRITE_BARRIER_UNKNOWN",
      "issue #15 blocked after crash recovery",
    );
    const ok16 = await restartedSvc.submitCommand({
      clientRequestId: "req-16-allowed-after-crash",
      action: "close-issue",
      payload: { iid: 16 },
    });
    check(ok16.operation.remoteOutcome === "succeeded", "issue #16 must remain writable after crash on #15");

    // 权威核验证实该评论从未写入远端（not-applied） -> 收敛为 failed + verified + 解除屏障 + 保留用户原载荷
    const notAppliedRes = await restartedSvc.verifyUnknownOperation("op_crashed_15", async () => ({
      status: "not-applied",
      reason: "Confirmed via GitHub issue comments list: comment never landed",
    }));
    check(
      notAppliedRes.operation.remoteOutcome === "failed" &&
        notAppliedRes.operation.verificationState === "verified" &&
        notAppliedRes.operation.blocksTargetWrites === false,
      "not-applied verification must converge to failed+verified and lift target barrier",
    );
    const preservedFailed = restartedSvc.getOperationEntry("op_crashed_15");
    check(
      preservedFailed.payload.body === "Non-idempotent comment in flight during crash",
      "failed convergence must preserve original user payload for explicit retry decision",
    );

    // 屏障解除后 Issue #15 写回恢复正常
    const ok15AfterVerify = await restartedSvc.submitCommand({
      clientRequestId: "req-15-unblocked",
      action: "close-issue",
      payload: { iid: 15 },
    });
    check(ok15AfterVerify.operation.remoteOutcome === "succeeded", "issue #15 writable after not-applied verification");

    summary.scenariosPassed.push("6-crash-timeout-unknown-barrier-and-verification-convergence");
  }
} finally {
  rmSync(rootTmp, { recursive: true, force: true });
}

console.log(
  JSON.stringify(
    {
      status: "PASS",
      unit: "U5",
      ...summary,
    },
    null,
    2,
  ),
);
