// U3 确定性故障注入验证门禁（ADR-0002 / #28）：
// 1. AccessContext 目录与代次隔离 + 过期代次延迟写入拦截（STALE_AUTH_GENERATION）
// 2. 评论远端稳定 ID 保留 vs 旧快照无 ID 评论标 legacyUnmapped=true（禁止写回猜测远端 ID）
// 3. captured vs applied 两阶段原子提交（manifest.json + 载荷文件）、崩溃重放恢复、canAccept304 四重门禁（缺文件/篡改/pendingApply/代次不符全部返回 false）
// 4. scanId + querySignature + authGeneration 有界遍历防拼接 complete + observedRevision CAS 负向校准（保留并发正向新观测且不硬删历史）
// 5. 普通缓存容量淘汰严格豁免 hasDrafts / hasUnknownOperations / retainedOnRevocation / retainedOnRemoval
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { loadIssueFixture } from "../../fixtures/index.mjs";
import {
  AccessContextPartitionStore,
  evictOrdinaryPartitions,
  normalizeLegacyNotes,
  PartitionStoreError,
} from "../lib/partition-store.ts";
import { accessContextDirName, identityDirName } from "../lib/registry.ts";

const summary = {
  assertions: 0,
  scenariosPassed: [],
};

function check(cond, msg) {
  assert.ok(cond, msg);
  summary.assertions += 1;
}

function checkThrowsCode(fn, expectedCode, msg) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  check(caught instanceof PartitionStoreError, `${msg}: expected PartitionStoreError`);
  check(
    caught.code === expectedCode,
    `${msg}: expected error code ${expectedCode}, got ${caught?.code}`,
  );
}

// 从统一 fixtures/index.mjs 读取真实录制样本作为载荷来源（禁止另建第二套固定样本）
const ghFixture = loadIssueFixture("recorded-github-parking-agents-20261129");
check(Array.isArray(ghFixture.issues) && ghFixture.issues.length > 0, "fixture issues must load");

const sampleIssuesRecord = {};
for (const item of ghFixture.issues.slice(0, 6)) {
  const iid = Number(item.iid ?? item.number);
  sampleIssuesRecord[String(iid)] = {
    iid,
    title: String(item.title ?? `Issue ${iid}`),
    state: item.state === "closed" ? "closed" : "opened",
    labels: Array.isArray(item.labels) ? item.labels.map(String) : [],
    assignee: String(item.assignee ?? ""),
    updatedAt: String(item.updatedAt ?? "2026-12-12T00:00:00.000Z"),
    createdAt: String(item.createdAt ?? "2026-12-11T00:00:00.000Z"),
    description: String(item.description ?? item.body ?? ""),
    webUrl: String(item.webUrl ?? `https://github.com/example/repo/issues/${iid}`),
    mapIid: null,
    blockers: [],
    nativeParent: null,
    nativeChildren: [],
    nativeLinks: [],
    externalLinks: [],
    notesCount: 0,
    notes: null,
    notesFetchedAtKey: null,
  };
}

const tmpRoot = mkdtempSync(join(os.tmpdir(), "wf-u3-verify-"));

try {
  // ───────────────────────────────────────────────────────────────────────────
  // 1. AccessContext 目录与代次隔离 & 旧代次延迟提交拒绝
  // ───────────────────────────────────────────────────────────────────────────
  const ctxAccountA = {
    bindingId: "slot-gh-a",
    platform: "github",
    host: "github.com:443",
    principalId: "user-101",
    authGeneration: 1,
  };
  const ctxAccountB = {
    bindingId: "slot-gh-b",
    platform: "github",
    host: "github.com:443",
    principalId: "user-202",
    authGeneration: 1,
  };
  const ctxSamePrincipalAltBinding = {
    bindingId: "slot-gh-pat2",
    platform: "github",
    host: "github.com:443",
    principalId: "user-101",
    authGeneration: 1,
  };
  const ctxAccountAGen2 = {
    ...ctxAccountA,
    authGeneration: 2,
  };

  // 保持既有 identityDirName 向后兼容未受破坏
  check(
    identityDirName("gitlab", "git.51vr.local:8080", 42) === "gitlab-git.51vr.local-8080-42",
    "existing identityDirName must remain untouched",
  );

  const dirA = accessContextDirName(ctxAccountA);
  const dirB = accessContextDirName(ctxAccountB);
  const dirAltBinding = accessContextDirName(ctxSamePrincipalAltBinding);
  const dirAGen2 = accessContextDirName(ctxAccountAGen2);

  check(
    !/[<>:"/\\|?*]/.test(dirA) && !dirA.endsWith("."),
    `accessContextDirName must be Windows-safe: ${dirA}`,
  );
  const uniqueDirsMap = { [dirA]: true, [dirB]: true, [dirAltBinding]: true, [dirAGen2]: true };
  check(
    Object.keys(uniqueDirsMap).length === 4,
    "same-host dual accounts, different bindingId, and bumped authGeneration must resolve to 4 distinct partition dirs",
  );

  const storeA = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: ctxAccountA,
    projectId: "parkth1026/wayfinder-graph",
  });
  const storeB = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: ctxAccountB,
    projectId: "parkth1026/wayfinder-graph",
  });
  const storeAGen2 = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: ctxAccountAGen2,
    projectId: "parkth1026/wayfinder-graph",
  });

  check(storeA.projectDir !== storeB.projectDir, "account A & B project dirs must not collide");
  check(storeA.projectDir !== storeAGen2.projectDir, "gen1 & gen2 project dirs must not collide");

  storeA.commitResource({
    resourceKey: "issues",
    payload: { issues: sampleIssuesRecord, marker: "account-A-only" },
    etag: 'W/"etag-a-1"',
    coverage: "complete",
    now: "2026-12-12T01:00:00.000Z",
  });
  check(
    storeB.readResourcePayload("issues") === null,
    "account B on same host must never read account A cached issues",
  );
  check(
    storeAGen2.readResourcePayload("issues") === null,
    "bumped authGeneration directory must start isolated from stale generation",
  );

  // 同一实例推进 authGeneration 后，在途旧代次（gen=1）延迟提交必须被 STALE_AUTH_GENERATION 拒绝
  storeA.advanceAuthGeneration(2, "2026-12-12T01:05:00.000Z");
  checkThrowsCode(
    () =>
      storeA.commitResource({
        resourceKey: "issues",
        payload: { issues: {}, marker: "late-stale-writer" },
        etag: 'W/"stale"',
        coverage: "complete",
        authGeneration: 1,
      }),
    "STALE_AUTH_GENERATION",
    "late commit Resource from stale authGeneration=1",
  );
  checkThrowsCode(
    () =>
      storeA.captureResponse({
        resourceKey: "issues",
        etag: 'W/"stale-cap"',
        payload: { issues: {} },
        authGeneration: 1,
      }),
    "STALE_AUTH_GENERATION",
    "late captureResponse from stale authGeneration=1",
  );
  // 磁盘上一代已提交载荷未被污染
  check(
    storeA.readResourcePayload("issues")?.marker === "account-A-only",
    "rejected stale generation write must leave committed payload intact",
  );
  summary.scenariosPassed.push("1-directory-and-generation-isolation");

  // ───────────────────────────────────────────────────────────────────────────
  // 2. 评论远端稳定身份保留与旧快照 legacyUnmapped 降级兼容
  // ───────────────────────────────────────────────────────────────────────────
  const mixedNotes = [
    {
      // 旧版无远端 id 的评论快照
      author: "alice",
      createdAt: "2026-12-10T09:00:00.000Z",
      body: "旧缓存里没有保存远端 comment_id 的历史讨论",
    },
    {
      // 新版携带真实远端稳定 ID 的评论
      id: "IC_kwDOExample998877",
      author: "bob",
      createdAt: "2026-12-11T10:30:00.000Z",
      updatedAt: "2026-12-11T11:00:00.000Z",
      body: "新版带 GitHub/GitLab 远端稳定 ID 的评论",
    },
    {
      // 空白 ID 也必须安全归入 legacyUnmapped
      id: "   ",
      author: "carol",
      createdAt: "2026-12-11T12:00:00.000Z",
      body: "空白 ID 防御样本",
    },
  ];

  const normalized = normalizeLegacyNotes(119, mixedNotes);
  check(normalized.length === 3, "normalizeLegacyNotes must preserve comment count");
  check(
    normalized[0].id === "legacy:119:0" &&
      normalized[0].legacyUnmapped === true &&
      normalized[0].updatedAt === null,
    "missing remote ID must map to deterministic legacy:119:0 with legacyUnmapped=true",
  );
  check(
    normalized[1].id === "IC_kwDOExample998877" &&
      normalized[1].legacyUnmapped === false &&
      normalized[1].updatedAt === "2026-12-11T11:00:00.000Z",
    "present remote ID must be preserved verbatim with legacyUnmapped=false",
  );
  check(
    normalized[2].id === "legacy:119:2" && normalized[2].legacyUnmapped === true,
    "whitespace-only ID must degrade safely to legacyUnmapped=true",
  );

  const { comments: persistedComments } = storeB.commitIssueComments({
    iid: 119,
    notes: mixedNotes,
    etag: 'W/"notes-119-v1"',
    now: "2026-12-12T02:00:00.000Z",
  });
  check(
    existsSync(join(storeB.projectDir, "comments-119.json")),
    "comments payload must be stored separately in comments-119.json",
  );
  assert.deepEqual(
    storeB.readIssueComments(119),
    persistedComments,
    "readIssueComments must round-trip StoredComment[] losslessly",
  );
  summary.scenariosPassed.push("2-comment-stable-identity-and-legacy-fallback");

  // ───────────────────────────────────────────────────────────────────────────
  // 3. 两阶段 captured vs applied 原子提交 + 崩溃恢复 + canAccept304 故障注入
  // ───────────────────────────────────────────────────────────────────────────
  const crashCtx = {
    bindingId: "slot-gitlab-main",
    platform: "gitlab",
    host: "git.51vr.local",
    principalId: "77",
    authGeneration: 1,
  };
  const storeCrash = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: crashCtx,
    projectId: 2390,
  });

  // 3a. 初始提交 v1 完整载荷 -> canAccept304 对匹配 etag 返回 true，不匹配返回 false
  storeCrash.commitResource({
    resourceKey: "issues",
    payload: { issues: sampleIssuesRecord, versionTag: "v1" },
    etag: '"etag-issues-v1"',
    coverage: "complete",
    now: "2026-12-12T03:00:00.000Z",
  });
  storeCrash.commitResource({
    resourceKey: "relations",
    payload: { relates: [[1, 2]] },
    etag: '"etag-rel-v1"',
    coverage: "complete",
    now: "2026-12-12T03:00:00.000Z",
  });
  check(
    existsSync(join(storeCrash.projectDir, "issues.json")) &&
      existsSync(join(storeCrash.projectDir, "relations.json")) &&
      existsSync(storeCrash.manifestPath),
    "separate payload files (issues.json, relations.json) and manifest.json must exist on disk",
  );
  check(
    storeCrash.canAccept304("issues", '"etag-issues-v1"') === true,
    "canAccept304 must accept matching etag when applied payload file matches SHA-256",
  );
  check(
    storeCrash.canAccept304("issues", '"etag-other"') === false,
    "canAccept304 must reject mismatched etag",
  );

  // 3b. 故障注入 1：captureResponse 已落盘（pendingApply = true），模拟在 applyCaptured 之前进程崩溃！
  const capturedV2 = storeCrash.captureResponse({
    captureId: "cap-issues-v2",
    resourceKey: "issues",
    etag: '"etag-issues-v2"',
    payload: { issues: sampleIssuesRecord, versionTag: "v2-replayed-after-crash" },
    coverage: "complete",
    now: "2026-12-12T03:10:00.000Z",
  });
  check(capturedV2.pendingApply === true, "staging capture must mark pendingApply=true");
  check(
    existsSync(join(storeCrash.stagingDir, "cap-issues-v2.json")),
    "staging/<captureId>.json must exist on disk after captureResponse",
  );
  // 此时存在 pendingApply：无论是旧 etag 还是新 etag，canAccept304 都必须返回 false！
  check(
    storeCrash.canAccept304("issues", '"etag-issues-v1"') === false,
    "canAccept304 must return false for old etag while pendingApply capture exists",
  );
  check(
    storeCrash.canAccept304("issues", '"etag-issues-v2"') === false,
    "canAccept304 must return false for unapplied captured etag",
  );

  // 模拟进程重启：重新实例化 AccessContextPartitionStore
  const restartedStore = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: crashCtx,
    projectId: 2390,
  });
  check(
    restartedStore.canAccept304("issues", '"etag-issues-v1"') === false &&
      restartedStore.canAccept304("issues", '"etag-issues-v2"') === false,
    "after crash before apply, restarted store must still refuse 304 until pending capture is applied",
  );
  check(
    restartedStore.listPendingCaptures("issues").length === 1,
    "restarted store must discover pending capture in staging/",
  );

  // 执行恢复重放：将暂存响应原子应用至 issues.json + manifest.json
  const recovery = restartedStore.recoverPendingCaptures({
    now: "2026-12-12T03:11:00.000Z",
  });
  assert.deepEqual(recovery.appliedCaptureIds, ["cap-issues-v2"]);
  check(
    restartedStore.listPendingCaptures("issues").length === 0,
    "staging capture file must be cleared after apply",
  );
  check(
    restartedStore.readResourcePayload("issues")?.versionTag === "v2-replayed-after-crash",
    "recovered store must serve replayed v2 payload",
  );
  check(
    restartedStore.canAccept304("issues", '"etag-issues-v2"') === true,
    "after recovery replay, canAccept304 must return true for v2 etag",
  );

  // 3c. 故障注入 2：载荷文件损坏/被篡改（SHA-256 不匹配）-> canAccept304 必须返回 false 强制重取
  const issuesPayloadPath = restartedStore.payloadFilePath("issues");
  const originalIssuesBytes = readFileSync(issuesPayloadPath, "utf8");
  writeFileSync(issuesPayloadPath, '{"issues":{},"tampered":true}', "utf8");
  check(
    restartedStore.canAccept304("issues", '"etag-issues-v2"') === false,
    "corrupted/tampered payload file (SHA-256 mismatch) must force canAccept304=false",
  );
  check(
    restartedStore.recordValidated304({
      resourceKey: "issues",
      etag: '"etag-issues-v2"',
      now: "2026-12-12T03:15:00.000Z",
    }) === false,
    "recordValidated304 must refuse to advance watermark when payload SHA-256 mismatches",
  );

  // 3d. 故障注入 3：载荷文件丢失（但 manifest.json 仍在）-> canAccept304 必须返回 false
  unlinkSync(issuesPayloadPath);
  check(
    restartedStore.canAccept304("issues", '"etag-issues-v2"') === false,
    "missing payload file on disk must force canAccept304=false",
  );

  // 恢复原载荷文件后，canAccept304 恢复为 true
  writeFileSync(issuesPayloadPath, originalIssuesBytes, "utf8");
  check(
    restartedStore.canAccept304("issues", '"etag-issues-v2"') === true,
    "restored intact payload file matching appliedPayloadSha256 must pass canAccept304",
  );
  summary.scenariosPassed.push("3-two-phase-atomic-commit-and-304-verification");

  // ───────────────────────────────────────────────────────────────────────────
  // 4. 有界遍历 scanId + querySignature/authGeneration 校验 + observedRevision CAS 负向校准
  // ───────────────────────────────────────────────────────────────────────────
  const scanStore = new AccessContextPartitionStore({
    dataRoot: tmpRoot,
    accessContext: {
      bindingId: "slot-scan",
      platform: "github",
      host: "github.com",
      principalId: "scanner-1",
      authGeneration: 1,
    },
    projectId: "org/scan-repo",
  });

  // 初始观测表（在 revision = 1 时观测到 #10, #20, #30）
  scanStore.commitResource({
    resourceKey: "issues",
    payload: { issues: {} },
    etag: '"scan-init"',
    coverage: "partial",
    now: "2026-12-12T04:00:00.000Z",
  });
  const baseRev = scanStore.revision;
  const initialObservations = {
    "10": {
      id: "10",
      observedRevision: baseRev,
      noLongerObserved: false,
      lastSeenAt: "2026-12-12T04:00:00.000Z",
      missingSinceAt: null,
      value: { title: "Issue 10" },
    },
    "20": {
      id: "20",
      observedRevision: baseRev,
      noLongerObserved: false,
      lastSeenAt: "2026-12-12T04:00:00.000Z",
      missingSinceAt: null,
      value: { title: "Issue 20 (will disappear remotely)" },
    },
    "30": {
      id: "30",
      observedRevision: baseRev,
      noLongerObserved: false,
      lastSeenAt: "2026-12-12T04:00:00.000Z",
      missingSinceAt: null,
      value: { title: "Issue 30 (concurrently touched)" },
    },
  };

  // 4a. 中途 querySignature 漂移的扫描：绝不允许拼成 complete，且绝不误标未扫到的 #20/#30 缺失
  scanStore.beginScan({
    scanId: "scan-sig-drift",
    resourceKey: "issues",
    querySignature: "state=all&per_page=100",
    now: "2026-12-12T04:01:00.000Z",
  });
  scanStore.recordScanPage({
    scanId: "scan-sig-drift",
    pageNumber: 1,
    nextCursor: "page=2",
    observedIds: [10],
    querySignature: "state=all&per_page=100",
  });
  const driftedPage = scanStore.recordScanPage({
    scanId: "scan-sig-drift",
    pageNumber: 2,
    nextCursor: null,
    observedIds: [],
    querySignature: "state=open&per_page=100", // 筛选口径中途改变！
  });
  check(driftedPage.status === "invalidated", "mid-scan querySignature change must invalidate scan");

  const driftResult = scanStore.completeScanAndCalibrateMissing({
    scanId: "scan-sig-drift",
    currentObservations: initialObservations,
    now: "2026-12-12T04:02:00.000Z",
  });
  check(
    driftResult.completed === false &&
      driftResult.coverage !== "complete" &&
      driftResult.markedMissingIds.length === 0 &&
      driftResult.observations["20"].noLongerObserved === false &&
      driftResult.observations["30"].noLongerObserved === false,
    "invalidated scan must refuse complete coverage and refuse missing calibration",
  );

  // 4b. 有界分页提前停止（nextCursor !== null 未到底）：拒绝 complete，拒绝缺失校准
  scanStore.beginScan({
    scanId: "scan-bounded-stop",
    resourceKey: "issues",
    querySignature: "state=all&per_page=100",
    now: "2026-12-12T04:03:00.000Z",
  });
  scanStore.recordScanPage({
    scanId: "scan-bounded-stop",
    pageNumber: 1,
    nextCursor: "cursor-page-2-remaining",
    observedIds: [10],
  });
  const boundedResult = scanStore.completeScanAndCalibrateMissing({
    scanId: "scan-bounded-stop",
    currentObservations: initialObservations,
    now: "2026-12-12T04:04:00.000Z",
  });
  check(
    boundedResult.completed === false &&
      boundedResult.coverage === "bounded" &&
      boundedResult.markedMissingIds.length === 0,
    "unterminated cursor scan must degrade to bounded coverage without missing calibration",
  );

  // 4c. 中途 authGeneration 变化：拒绝拼接 complete，拒绝缺失校准
  scanStore.beginScan({
    scanId: "scan-gen-mismatch",
    resourceKey: "issues",
    querySignature: "state=all&per_page=100",
    now: "2026-12-12T04:05:00.000Z",
  });
  scanStore.recordScanPage({
    scanId: "scan-gen-mismatch",
    pageNumber: 1,
    nextCursor: "page=2",
    observedIds: [10],
  });
  scanStore.advanceAuthGeneration(2, "2026-12-12T04:05:30.000Z");
  const genMismatchResult = scanStore.completeScanAndCalibrateMissing({
    scanId: "scan-gen-mismatch",
    currentObservations: initialObservations,
    now: "2026-12-12T04:06:00.000Z",
  });
  check(
    genMismatchResult.completed === false && genMismatchResult.markedMissingIds.length === 0,
    "scan started under older authGeneration must not complete or calibrate missing",
  );

  // 4d. 完整连续扫描 + CAS 正向并发观测保护：
  // 扫描启动于 startRevision；分页遍历只看到 #10（未看到 #20 和 #30）；
  // 但在扫描完成前，单票详情/写回收到 #30 的更新正向观测（#30.observedRevision > scan.startRevision）！
  // 预期：#20 被软标为 noLongerObserved=true（保留记录本身不硬删），#30 被 CAS 保护仍保持 noLongerObserved=false！
  const liveObservations = structuredClone(initialObservations);
  const fullScan = scanStore.beginScan({
    scanId: "scan-complete-cas",
    resourceKey: "issues",
    querySignature: "state=all&per_page=100",
    now: "2026-12-12T04:10:00.000Z",
  });
  scanStore.recordScanPage({
    scanId: "scan-complete-cas",
    pageNumber: 1,
    nextCursor: "page=2",
    observedIds: [10],
  });
  // 并发正向单点观测推进 #30 的 observedRevision > fullScan.startRevision
  const bumped30 = scanStore.recordPositiveObservation(
    liveObservations,
    "30",
    { title: "Issue 30 freshly observed mid-scan" },
    "2026-12-12T04:10:20.000Z",
  );
  check(
    bumped30.observedRevision > fullScan.startRevision,
    "positive observation must advance entity observedRevision past scan.startRevision",
  );
  // 扫描跑完最后一页（nextCursor: null），依然只见到 #10
  scanStore.recordScanPage({
    scanId: "scan-complete-cas",
    pageNumber: 2,
    nextCursor: null,
    observedIds: [],
  });

  const casResult = scanStore.completeScanAndCalibrateMissing({
    scanId: "scan-complete-cas",
    currentObservations: liveObservations,
    etag: '"scan-complete-etag"',
    now: "2026-12-12T04:11:00.000Z",
  });
  check(
    casResult.completed === true && casResult.coverage === "complete",
    "continuous terminal scan under consistent authGeneration & querySignature must complete",
  );
  assert.deepEqual(casResult.markedMissingIds, ["20"]);
  assert.deepEqual(casResult.protectedByCasIds, ["30"]);
  check(
    casResult.observations["20"] !== undefined &&
      casResult.observations["20"].noLongerObserved === true &&
      casResult.observations["20"].value?.title === "Issue 20 (will disappear remotely)",
    "#20 must be soft-marked noLongerObserved=true without hard-deleting historical record",
  );
  check(
    casResult.observations["30"].noLongerObserved === false &&
      casResult.observations["30"].missingSinceAt === null,
    "#30 with newer observedRevision must survive negative calibration via CAS",
  );
  check(
    casResult.observations["10"].noLongerObserved === false,
    "#10 observed in scan must remain active",
  );
  summary.scenariosPassed.push("4-bounded-scan-and-cas-negative-calibration");

  // ───────────────────────────────────────────────────────────────────────────
  // 5. 受保护分区的普通缓存容量淘汰（豁免草稿 / unknown 操作 / 失权保留 / 移除保留）
  // ───────────────────────────────────────────────────────────────────────────
  const evictRoot = join(tmpRoot, "eviction-pool");
  function makeCachedDir(name, sizeBytes) {
    const dir = join(evictRoot, name);
    const store = new AccessContextPartitionStore({
      dataRoot: evictRoot,
      accessContext: {
        bindingId: `bind-${name}`,
        platform: "github",
        host: "github.com",
        principalId: "u1",
        authGeneration: 1,
      },
      projectId: name,
    });
    store.commitResource({
      resourceKey: "issues",
      payload: { filler: "x".repeat(sizeBytes) },
      etag: `"etag-${name}"`,
      coverage: "complete",
    });
    check(existsSync(store.projectDir), `created partition dir for ${name}`);
    return { dir: store.projectDir, label: dir };
  }

  const pDraft = makeCachedDir("oldest-with-drafts", 4000);
  const pUnknown = makeCachedDir("oldest-with-unknown-op", 4000);
  const pRevoked = makeCachedDir("oldest-retained-revocation", 4000);
  const pRemoved = makeCachedDir("oldest-retained-removal", 4000);
  const pOrdOld1 = makeCachedDir("ordinary-old-1", 3000);
  const pOrdOld2 = makeCachedDir("ordinary-old-2", 3000);
  const pOrdNewest = makeCachedDir("ordinary-newest", 2500);

  // 预算设为 19000 bytes：4 个受保护分区本身已占 ~16000 bytes（且它们的访问时间故意设为最老！）
  // 普通分区共 3 个（~8500 bytes），应按最老顺序淘汰 ordinary-old-1 与 ordinary-old-2，仅留 ordinary-newest，4 个受保护分区全部无损保留！
  const eviction1 = evictOrdinaryPartitions(
    [
      {
        key: "oldest-with-drafts",
        dirPath: pDraft.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-01T00:00:00.000Z",
        hasDrafts: true,
      },
      {
        key: "oldest-with-unknown-op",
        dirPath: pUnknown.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-02T00:00:00.000Z",
        hasUnknownOperations: true,
      },
      {
        key: "oldest-retained-revocation",
        dirPath: pRevoked.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-03T00:00:00.000Z",
        retainedOnRevocation: true,
      },
      {
        key: "oldest-retained-removal",
        dirPath: pRemoved.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-04T00:00:00.000Z",
        retainedOnRemoval: true,
      },
      {
        key: "ordinary-old-1",
        dirPath: pOrdOld1.dir,
        byteSize: 3000,
        lastAccessedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        key: "ordinary-old-2",
        dirPath: pOrdOld2.dir,
        byteSize: 3000,
        lastAccessedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        key: "ordinary-newest",
        dirPath: pOrdNewest.dir,
        byteSize: 2500,
        lastAccessedAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    19000,
  );

  assert.deepEqual(eviction1.evictedKeys, ["ordinary-old-1", "ordinary-old-2"]);
  assert.deepEqual(eviction1.retainedOrdinaryKeys, ["ordinary-newest"]);
  check(
    eviction1.retainedProtectedBytes === 16000 && eviction1.budgetExceededByProtected === false,
    "protected byte accounting must equal 16000 without exceeding 19000 budget",
  );
  check(
    !existsSync(pOrdOld1.dir) && !existsSync(pOrdOld2.dir) && existsSync(pOrdNewest.dir),
    "evicted ordinary directories must be removed on disk while newest ordinary remains",
  );
  check(
    existsSync(pDraft.dir) &&
      existsSync(pUnknown.dir) &&
      existsSync(pRevoked.dir) &&
      existsSync(pRemoved.dir),
    "all 4 protected partition categories must remain intact on disk",
  );

  // 极端紧缩预算（byteBudget = 1000 < 16000 受保护总量）：淘汰剩余全部普通分区，但绝不触碰 4 类受保护分区，并如实报告 budgetExceededByProtected = true
  const evictionTight = evictOrdinaryPartitions(
    [
      {
        key: "oldest-with-drafts",
        dirPath: pDraft.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-01T00:00:00.000Z",
        hasDrafts: true,
      },
      {
        key: "oldest-with-unknown-op",
        dirPath: pUnknown.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-02T00:00:00.000Z",
        hasUnknownOperations: true,
      },
      {
        key: "oldest-retained-revocation",
        dirPath: pRevoked.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-03T00:00:00.000Z",
        retainedOnRevocation: true,
      },
      {
        key: "oldest-retained-removal",
        dirPath: pRemoved.dir,
        byteSize: 4000,
        lastAccessedAt: "2026-11-04T00:00:00.000Z",
        retainedOnRemoval: true,
      },
      {
        key: "ordinary-newest",
        dirPath: pOrdNewest.dir,
        byteSize: 2500,
        lastAccessedAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    1000,
  );
  assert.deepEqual(evictionTight.evictedKeys, ["ordinary-newest"]);
  check(
    evictionTight.retainedProtectedBytes === 16000 &&
      evictionTight.budgetExceededByProtected === true,
    "under tight budget < protected bytes, eviction must report budgetExceededByProtected=true and spare all protected dirs",
  );
  check(
    !existsSync(pOrdNewest.dir) &&
      existsSync(pDraft.dir) &&
      existsSync(pUnknown.dir) &&
      existsSync(pRevoked.dir) &&
      existsSync(pRemoved.dir),
    "protected partition directories must survive even when budget is tighter than protected total",
  );
  summary.scenariosPassed.push("5-protected-ordinary-cache-eviction");
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(JSON.stringify({ status: "PASS", unit: "U3", ...summary }, null, 2));
