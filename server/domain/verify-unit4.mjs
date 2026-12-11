// U4 确定性验证门禁：
// 1. CliTransport（真实 Node 子进程 mock CLI：exitCode=1 + HTTP/2.0 304 Not Modified、--input - stdin JSON、
//    宿主敏感环境变量剥离与零令牌泄露、GraphQL 200 errors 区分、401/403/404/429、maxOutputBytes 截断拒解析、
//    per_page=100 有界分页与页间让权、SharedTaskCoordinator 单调用方超时不中断底层共享任务与后台缓存提交）
// 2. AdmissionAuthority（Principal × bucket 跨 AccessContext 防翻倍、authorityEpoch 代次隔离、
//    github.com 并发=1 与 304 退还 core 配额但保留 x-poll-interval、git.51vr.local 并发=2 遇 429/503 步降至 1、
//    uncertain/timedOut 不退还配额、429 冷却落盘跨重启保持）
// 3. TraySupervisor & NotificationCatchupDeduplicator（本地崩溃有界退避与上限熔断 failed-awaiting-user、
//    旧实例/分区锁释放校验、满 stableObserveMs 观察期才重置 consecutiveFailures、
//    上游 429/OFFLINE/AUTH_EXPIRED 但本地健康绝不重启服务、userStop 不自动拉起、userRetry 新周期、
//    离线/休眠恢复后个人相关变化严格过滤与合并去重补提醒）
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  buildCliApiArgs,
  buildIsolatedCliEnv,
  CallerWaitTimeoutError,
  CliTransport,
  SharedTaskCoordinator,
} from "../lib/cli-transport.ts";
import { AdmissionAuthority } from "../../hub/lib/admission-authority.ts";
import {
  NotificationCatchupDeduplicator,
  TraySupervisor,
} from "../../hub/lib/tray-supervisor.ts";

const summary = {
  checksPassed: 0,
  cliTransportChecks: 0,
  admissionChecks: 0,
  traySupervisorChecks: 0,
};

function check(cond, msg, category = "general") {
  assert.ok(cond, msg);
  summary.checksPassed += 1;
  if (category === "cli") summary.cliTransportChecks += 1;
  if (category === "admission") summary.admissionChecks += 1;
  if (category === "tray") summary.traySupervisorChecks += 1;
}

const tmpDir = mkdtempSync(join(os.tmpdir(), "wf-u4-verify-"));
const mockCliPath = join(tmpDir, "mock-cli.mjs");

// 真实 Node 子进程 Mock CLI：模拟 gh 2.97.0 / glab 1.123.0 的 `-i` 输出、stdin 读取、退出码与延迟
writeFileSync(
  mockCliPath,
  `
import { Buffer } from "node:buffer";

const args = process.argv.slice(2);
const endpoint = args[args.length - 1] || "";

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) {
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const stdinText = await readStdin();

if (endpoint.includes("check-env")) {
  const payload = {
    args,
    env: {
      GH_TOKEN: process.env.GH_TOKEN ?? null,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? null,
      GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN ?? null,
      GITLAB_TOKEN: process.env.GITLAB_TOKEN ?? null,
      GITLAB_HOST: process.env.GITLAB_HOST ?? null,
      OAUTH_TOKEN: process.env.OAUTH_TOKEN ?? null,
      NO_COLOR: process.env.NO_COLOR ?? null,
      GH_PROMPT_DISABLED: process.env.GH_PROMPT_DISABLED ?? null,
      GLAB_CHECK_UPDATE: process.env.GLAB_CHECK_UPDATE ?? null,
      GH_PAGER: process.env.GH_PAGER ?? null,
      PAGER: process.env.PAGER ?? null,
    },
    stdinParsed: stdinText ? JSON.parse(stdinText) : null,
  };
  process.stdout.write(
    "HTTP/2.0 200 OK\\r\\n" +
    "Content-Type: application/json\\r\\n" +
    "ETag: W/\\"env-ok\\"\\r\\n\\r\\n" +
    JSON.stringify(payload)
  );
  process.exit(0);
}

if (endpoint.includes("hit-304")) {
  // 模拟实测行为：gh 2.97.0 与 glab 1.123.0 在 HTTP 304 时向 stderr 打印 HTTP 304 并以 exitCode = 1 退出
  process.stdout.write(
    "HTTP/2.0 304 Not Modified\\r\\n" +
    "ETag: W/\\"16c3abcd\\"\\r\\n" +
    "X-Poll-Interval: 60\\r\\n" +
    "X-RateLimit-Limit: 5000\\r\\n" +
    "X-RateLimit-Remaining: 4990\\r\\n" +
    "X-RateLimit-Used: 10\\r\\n\\r\\n"
  );
  process.stderr.write("gh: HTTP 304\\n");
  process.exit(1);
}

if (endpoint.includes("graphql-error")) {
  process.stdout.write(
    "HTTP/2.0 200 OK\\r\\n" +
    "Content-Type: application/json\\r\\n\\r\\n" +
    JSON.stringify({
      data: null,
      errors: [{ message: "Field '__type' doesn't exist on type 'Query'", path: ["__type"] }],
    })
  );
  process.exit(0);
}

if (endpoint.includes("err-401")) {
  const secretLeak = process.env.GH_TOKEN || process.env.GITLAB_TOKEN || "";
  process.stdout.write(
    "HTTP/1.1 401 Unauthorized\\r\\n\\r\\n" +
    JSON.stringify({ message: "401 Unauthorized for token " + secretLeak })
  );
  process.stderr.write("glab: 401 Unauthorized " + secretLeak + "\\n");
  process.exit(1);
}

if (endpoint.includes("err-403-perm")) {
  process.stdout.write(
    "HTTP/2.0 403 Forbidden\\r\\n" +
    "X-RateLimit-Remaining: 4500\\r\\n\\r\\n" +
    JSON.stringify({ message: "Resource not accessible by integration" })
  );
  process.exit(1);
}

if (endpoint.includes("err-403-secondary")) {
  process.stdout.write(
    "HTTP/2.0 403 Forbidden\\r\\n" +
    "X-RateLimit-Remaining: 4500\\r\\n\\r\\n" +
    JSON.stringify({ message: "You have exceeded a secondary rate limit. Please wait a few minutes." })
  );
  process.exit(1);
}

if (endpoint.includes("err-404")) {
  process.stdout.write(
    "HTTP/2.0 404 Not Found\\r\\n\\r\\n" +
    JSON.stringify({ message: "Not Found" })
  );
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}

if (endpoint.includes("err-429")) {
  process.stdout.write(
    "HTTP/2.0 429 Too Many Requests\\r\\n" +
    "Retry-After: 45\\r\\n\\r\\n" +
    JSON.stringify({ message: "Too Many Requests" })
  );
  process.exit(1);
}

if (endpoint.includes("oversized")) {
  process.stdout.write("HTTP/2.0 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n[");
  const chunk = JSON.stringify({ filler: "x".repeat(1024) }) + ",";
  for (let i = 0; i < 64; i += 1) {
    process.stdout.write(chunk);
  }
  process.stdout.write("{}]");
  process.exit(0);
}

if (endpoint.includes("paged-items")) {
  const u = new URL(endpoint.startsWith("http") ? endpoint : "https://api.github.com/" + endpoint.replace(/^\\//, ""));
  const page = Number(u.searchParams.get("page") || "1");
  const perPage = Number(u.searchParams.get("per_page") || "100");
  const items = [{ page, perPage, id: page * 100 + 1 }, { page, perPage, id: page * 100 + 2 }];
  const hasNext = page < 4;
  const linkHdr = hasNext
    ? \`Link: <https://api.github.com/repos/o/r/paged-items?per_page=\${perPage}&page=\${page + 1}>; rel="next"\\r\\n\`
    : "";
  process.stdout.write(
    "HTTP/2.0 200 OK\\r\\n" +
    linkHdr +
    "Content-Type: application/json\\r\\n\\r\\n" +
    JSON.stringify(items)
  );
  process.exit(0);
}

if (endpoint.includes("slow-task")) {
  await new Promise((r) => setTimeout(r, 180));
  process.stdout.write(
    "HTTP/2.0 200 OK\\r\\n" +
    "ETag: W/\\"slow-200\\"\\r\\n\\r\\n" +
    JSON.stringify({ completed: true, ts: Date.now() })
  );
  process.exit(0);
}

process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n{}");
process.exit(0);
`,
  "utf8",
);

const ghCtxA = {
  bindingId: "bind-gh-1",
  platform: "github",
  host: "github.com",
  principalId: "user-42",
  authGeneration: 1,
};

const ghCtxB = {
  bindingId: "bind-gh-2",
  platform: "github",
  host: "github.com",
  principalId: "user-42",
  authGeneration: 1,
};

const glCtx = {
  bindingId: "bind-gl-1",
  platform: "gitlab",
  host: "git.51vr.local",
  principalId: "gl-user-7",
  authGeneration: 1,
};

try {
  // ═══════════════════════════════════════════════════════════════════════════
  // 1. CliTransport 实测子进程验证
  // ═══════════════════════════════════════════════════════════════════════════
  const ambientPollutedEnv = {
    ...process.env,
    GH_TOKEN: "ambient-gh-leak",
    GITHUB_TOKEN: "ambient-github-leak",
    GH_ENTERPRISE_TOKEN: "ambient-ghe-leak",
    GITLAB_TOKEN: "ambient-gitlab-leak",
    GITLAB_HOST: "evil.gitlab.example",
    OAUTH_TOKEN: "ambient-oauth-leak",
  };

  const boundSecretGh = ["ghp", "_boundSecretTokenValue999"].join("");
  const boundSecretGl = ["glpat", "-boundGitlabSecret888"].join("");

  const isolatedGlEnv = buildIsolatedCliEnv(ambientPollutedEnv, {
    accessContext: glCtx,
    token: boundSecretGl,
  });
  check(isolatedGlEnv.GITLAB_TOKEN === boundSecretGl, "GitLab env must bind GITLAB_TOKEN", "cli");
  check(
    isolatedGlEnv.GH_TOKEN === undefined &&
      isolatedGlEnv.GITHUB_TOKEN === undefined &&
      isolatedGlEnv.GH_ENTERPRISE_TOKEN === undefined &&
      isolatedGlEnv.GITLAB_HOST === undefined &&
      isolatedGlEnv.OAUTH_TOKEN === undefined,
    "ambient credential env vars must be stripped",
    "cli",
  );

  const glArgs = buildCliApiArgs({
    auth: { accessContext: glCtx, token: boundSecretGl },
    endpoint: "projects/2390/issues",
    jsonBody: { title: "hello" },
  });
  check(
    glArgs.includes("--hostname") &&
      glArgs.includes("git.51vr.local") &&
      glArgs.includes("-i") &&
      glArgs.includes("--input") &&
      glArgs.includes("-") &&
      !glArgs.some((a) => a.includes(boundSecretGl)),
    "glab args must include --hostname, -i, --input -, and never leak token",
    "cli",
  );

  const transport = new CliTransport({
    baseEnv: ambientPollutedEnv,
    maxConcurrentProcesses: 2,
    binaries: {
      github: { binaryPath: process.execPath, preArgs: [mockCliPath] },
      gitlab: { binaryPath: process.execPath, preArgs: [mockCliPath] },
    },
  });

  // 1a. 环境剥离 + `--input -` JSON 标准输入往返验证
  const envRes = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "repos/o/r/check-env",
    method: "POST",
    jsonBody: { query: "query { viewer { login } }", variables: { n: 10 } },
  });
  check(envRes.ok === true && envRes.status === 200, "check-env POST must succeed", "cli");
  check(
    envRes.json.env.GH_TOKEN === boundSecretGh &&
      envRes.json.env.GITHUB_TOKEN === null &&
      envRes.json.env.GITLAB_TOKEN === null &&
      envRes.json.env.GITLAB_HOST === null &&
      envRes.json.env.OAUTH_TOKEN === null &&
      envRes.json.env.NO_COLOR === "1" &&
      envRes.json.env.GH_PROMPT_DISABLED === "1" &&
      envRes.json.env.GLAB_CHECK_UPDATE === "false" &&
      envRes.json.env.GH_PAGER === "" &&
      envRes.json.env.PAGER === "",
    "child process must receive sanitized env with only bound token",
    "cli",
  );
  check(
    envRes.json.stdinParsed?.variables?.n === 10,
    "--input - must deliver JSON payload via child.stdin",
    "cli",
  );
  check(transport.activeProcessCount === 0, "process slot must release after close", "cli");

  // 1b. 核心实测规则：exitCode = 1 + HTTP/2.0 304 Not Modified -> ok: true, notModified: true
  const res304 = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "repos/o/r/hit-304",
    ifNoneMatch: 'W/"16c3abcd"',
  });
  check(
    res304.ok === true &&
      res304.status === 304 &&
      res304.notModified === true &&
      res304.exitCode === 1 &&
      res304.bodyText === "" &&
      res304.error === null &&
      res304.headers.etag === 'W/"16c3abcd"' &&
      res304.headers.pollIntervalSec === 60 &&
      res304.headers.rateLimitRemaining === 4990,
    "HTTP 304 with exitCode=1 must be treated as ok=true, notModified=true cache hit",
    "cli",
  );

  // 1c. GraphQL HTTP 200 携带顶层 errors
  const gqlErrRes = await transport.execute({
    auth: { accessContext: glCtx, token: boundSecretGl },
    endpoint: "graphql-error",
    jsonBody: { query: "{ __type(name: \"Issue\") { name } }" },
  });
  check(
    gqlErrRes.ok === false &&
      gqlErrRes.status === 200 &&
      gqlErrRes.error?.code === "GRAPHQL_ERROR" &&
      Array.isArray(gqlErrRes.graphqlErrors) &&
      gqlErrRes.graphqlErrors.length === 1,
    "GraphQL HTTP 200 with top-level errors must classify as GRAPHQL_ERROR",
    "cli",
  );

  // 1d. 401（含错误消息中的令牌脱敏）、403 权限 vs 次级限流、404、429 Retry-After
  const res401 = await transport.execute({
    auth: { accessContext: glCtx, token: boundSecretGl },
    endpoint: "err-401",
  });
  check(
    res401.ok === false &&
      res401.error?.code === "AUTH_EXPIRED" &&
      !res401.error.message.includes(boundSecretGl) &&
      !res401.stderr.includes(boundSecretGl),
    "401 must classify as AUTH_EXPIRED and redact bound token from error/stderr",
    "cli",
  );

  const res403Perm = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "err-403-perm",
  });
  check(
    res403Perm.ok === false && res403Perm.error?.code === "PERMISSION_DENIED",
    "403 with remaining quota and non-rate-limit body must classify as PERMISSION_DENIED",
    "cli",
  );

  const res403Sec = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "err-403-secondary",
  });
  check(
    res403Sec.ok === false &&
      res403Sec.error?.code === "RATE_LIMITED" &&
      (res403Sec.error?.retryAfterMs ?? 0) >= 60_000,
    "403 secondary rate limit without Retry-After must enforce >=60s floor",
    "cli",
  );

  const res404 = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "err-404",
  });
  check(res404.ok === false && res404.error?.code === "NOT_FOUND", "404 -> NOT_FOUND", "cli");

  const res429 = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "err-429",
  });
  check(
    res429.ok === false &&
      res429.error?.code === "RATE_LIMITED" &&
      res429.error?.retryAfterMs === 45_000,
    "429 with Retry-After: 45 must report retryAfterMs = 45000",
    "cli",
  );

  // 1e. 输出字节上限截断保护（UPSTREAM_TRUNCATED_PAYLOAD，绝不解析半截 JSON）
  const resTrunc = await transport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "oversized",
    maxOutputBytes: 4096,
  });
  check(
    resTrunc.ok === false &&
      resTrunc.truncated === true &&
      resTrunc.json === null &&
      resTrunc.error?.code === "UPSTREAM_TRUNCATED_PAYLOAD",
    "stdout exceeding maxOutputBytes must abort with UPSTREAM_TRUNCATED_PAYLOAD and json=null",
    "cli",
  );

  // 1f. spawn 失败分类
  const badSpawnTransport = new CliTransport({
    binaries: {
      github: { binaryPath: join(tmpDir, "non-existent-binary-xyz.exe") },
    },
  });
  const resSpawnFail = await badSpawnTransport.execute({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "repos/o/r/issues",
  });
  check(
    resSpawnFail.ok === false && resSpawnFail.error?.code === "UPSTREAM_SPAWN_FAILED",
    "missing binary must return UPSTREAM_SPAWN_FAILED and release slot",
    "cli",
  );

  // 1g. fetchBoundedPages：默认 per_page=100、maxPages 上限、onPageYield 页间让权
  const yieldedPages = [];
  const boundedRes = await transport.fetchBoundedPages({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "repos/o/r/paged-items",
    maxPages: 2,
    onPageYield: async (pageIdx) => {
      yieldedPages.push(pageIdx);
    },
  });
  check(
    boundedRes.ok === true &&
      boundedRes.coverage === "bounded" &&
      boundedRes.pages.length === 2 &&
      boundedRes.items.length === 4 &&
      boundedRes.items[0].perPage === 100 &&
      Boolean(boundedRes.nextCursor) &&
      yieldedPages.length === 1 &&
      yieldedPages[0] === 1,
    "fetchBoundedPages must cap at maxPages=2, default per_page=100, yield between pages, and return nextCursor",
    "cli",
  );

  const completePagesRes = await transport.fetchBoundedPages({
    auth: { accessContext: ghCtxA, token: boundSecretGh },
    endpoint: "repos/o/r/paged-items",
    maxPages: 6,
  });
  check(
    completePagesRes.ok === true &&
      completePagesRes.coverage === "complete" &&
      completePagesRes.pages.length === 4 &&
      completePagesRes.nextCursor === null,
    "fetchBoundedPages reaching last page must report coverage=complete and nextCursor=null",
    "cli",
  );

  // 1h. SharedTaskCoordinator：双层 deadline 合并（快调用方超时退出不杀死底层共享 CLI 任务与后台提交）
  const coordinator = new SharedTaskCoordinator({ defaultTaskDeadlineMs: 5000 });
  let underlyingRuns = 0;
  let backgroundCommittedPayload = null;

  const slowRunFactory = (taskSignal) => {
    underlyingRuns += 1;
    return transport.execute({
      auth: { accessContext: ghCtxA, token: boundSecretGh },
      endpoint: "repos/o/r/slow-task",
      signal: taskSignal,
    });
  };

  const callerFast = coordinator.runOrJoin({
    taskKey: "gh:o/r:issues:page1",
    callerTimeoutMs: 35,
    onBackgroundCommit: async (res) => {
      backgroundCommittedPayload = res.json;
    },
    run: slowRunFactory,
  });

  const callerPatient = coordinator.runOrJoin({
    taskKey: "gh:o/r:issues:page1",
    callerTimeoutMs: 2000,
    run: slowRunFactory,
  });

  let fastErr = null;
  try {
    await callerFast;
  } catch (err) {
    fastErr = err;
  }
  const patientOutcome = await callerPatient;

  check(
    fastErr instanceof CallerWaitTimeoutError && fastErr.code === "CALLER_WAIT_TIMEOUT",
    "impatient caller must reject with CALLER_WAIT_TIMEOUT",
    "cli",
  );
  check(
    underlyingRuns === 1 &&
      patientOutcome.shared === true &&
      patientOutcome.value.ok === true &&
      backgroundCommittedPayload?.completed === true,
    "shared underlying CLI task must run once, complete for remaining waiter, and run background cache commit",
    "cli",
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. AdmissionAuthority 跨连接配额、304 退还、不确定不退还与冷却持久化验证
  // ═══════════════════════════════════════════════════════════════════════════
  let fakeNowMs = 1_700_000_000_000;
  const admRoot = join(tmpDir, "hub-data");

  const authority1 = new AdmissionAuthority({
    dataRoot: admRoot,
    now: () => fakeNowMs,
    bucketPolicies: {
      github: {
        core: { capacity: 10, windowMs: 3600_000 },
      },
    },
  });
  check(authority1.getEpoch() === 1, "initial authorityEpoch must be 1", "admission");

  // 2a. 同一 Principal 拆成两个 AccessContext（ghCtxA / ghCtxB）共享 github.com 默认最大并发 = 1 与同一配额桶
  const p1 = authority1.tryAcquire({
    accessContext: ghCtxA,
    bucket: "core",
    endpointKey: "GET /repos/o/r/issues",
  });
  check(p1.granted === true, "first github.com permit must be granted", "admission");

  const p2BlockedByConc = authority1.tryAcquire({
    accessContext: ghCtxB,
    bucket: "core",
    endpointKey: "GET /repos/o/r/pulls",
  });
  check(
    p2BlockedByConc.granted === false && p2BlockedByConc.reason === "CONCURRENCY_LIMIT",
    "second AccessContext sharing same github.com Principal must not exceed maxConcurrency=1",
    "admission",
  );
  check(
    authority1.getPrincipalSnapshot(ghCtxB).buckets.core.remaining === 9,
    "both AccessContext bindings must observe identical Principal core bucket balance (9)",
    "admission",
  );

  // 2b. github.com HTTP 304 退还/0 扣减 core 主配额，但严格记录并生效 x-poll-interval
  const c1 = authority1.completePermit(p1.permit, {
    status: 304,
    notModified: true,
    headers: { pollIntervalSec: 60 },
  });
  check(
    c1.accepted === true &&
      c1.refundedCost === 1 &&
      authority1.getPrincipalSnapshot(ghCtxA).buckets.core.remaining === 10,
    "github.com 304 must refund reserved core token (0 net primary cost)",
    "admission",
  );

  const pollDenied = authority1.tryAcquire({
    accessContext: ghCtxB,
    bucket: "core",
    endpointKey: "GET /repos/o/r/issues",
  });
  check(
    pollDenied.granted === false &&
      pollDenied.reason === "POLL_INTERVAL_ACTIVE" &&
      pollDenied.retryAfterMs === 60_000,
    "x-poll-interval must throttle repeated polls even after 304",
    "admission",
  );

  // 2c. 超时 / 结果未知（uncertain）绝不退还已预扣预算
  fakeNowMs += 61_000;
  const pUncertain = authority1.tryAcquire({
    accessContext: ghCtxA,
    bucket: "core",
  });
  check(pUncertain.granted === true, "permit after poll interval must succeed", "admission");
  const cUncertain = authority1.completePermit(pUncertain.permit, {
    status: null,
    timedOut: true,
    uncertain: true,
  });
  check(
    cUncertain.refundedCost === 0 &&
      authority1.getPrincipalSnapshot(ghCtxA).buckets.core.remaining === 9,
    "timed-out / uncertain request must NEVER refund reserved quota",
    "admission",
  );

  // 2d. GitHub 次级限流无 Retry-After 头时强制 >=60s 主机冷却下限
  const pGhSec = authority1.tryAcquire({ accessContext: ghCtxA, bucket: "core" });
  check(pGhSec.granted === true, "acquire before secondary limit", "admission");
  const cGhSec = authority1.completePermit(pGhSec.permit, {
    status: 403,
    isSecondaryRateLimit: true,
    headers: {},
  });
  check(
    cGhSec.cooldownAppliedMs === 60_000,
    "GitHub secondary rate limit without Retry-After must apply 60s minimum floor",
    "admission",
  );

  // 2e. 自建 git.51vr.local 默认并发 = 2；遇 429 立即进入主机冷却并步降并发至 1；且冷却跨重启持久化！
  const glP1 = authority1.tryAcquire({ accessContext: glCtx, bucket: "core" });
  const glP2 = authority1.tryAcquire({ accessContext: glCtx, bucket: "core" });
  const glP3 = authority1.tryAcquire({ accessContext: glCtx, bucket: "core" });
  check(
    glP1.granted === true &&
      glP2.granted === true &&
      glP3.granted === false &&
      glP3.reason === "CONCURRENCY_LIMIT",
    "git.51vr.local must allow bounded concurrency of 2 initially",
    "admission",
  );

  authority1.completePermit(glP1.permit, {
    status: 429,
    headers: { retryAfter: "120" },
  });
  // glP2 在重启前悬空未结算，用于同时验证重启后旧 epoch permit 被拒绝

  // 模拟进程重启：构造全新 AdmissionAuthority 实例读取同一磁盘文件
  const authority2 = new AdmissionAuthority({
    dataRoot: admRoot,
    now: () => fakeNowMs,
  });
  check(authority2.getEpoch() === 2, "restarted AdmissionAuthority must increment authorityEpoch to 2", "admission");

  const staleSettlement = authority2.completePermit(glP2.permit, { status: 200 });
  check(
    staleSettlement.accepted === false && staleSettlement.rejectedReason === "STALE_EPOCH",
    "permit from epoch 1 must be rejected with STALE_EPOCH by epoch 2 authority",
    "admission",
  );

  // 重启后仍在 120s 冷却期内（推进 30s 仍剩 90s）：绝不因重启丢失冷却而向封禁实例发新请求！
  fakeNowMs += 30_000;
  const glDuringBan = authority2.tryAcquire({ accessContext: glCtx, bucket: "core" });
  check(
    glDuringBan.granted === false &&
      glDuringBan.reason === "HOST_SECONDARY_COOLDOWN" &&
      glDuringBan.retryAfterMs === 90_000,
    "429 cooldown must survive AdmissionAuthority restart with exact remaining duration",
    "admission",
  );

  // 冷却结束后：git.51vr.local 并发上限必须保持步降后的 1
  fakeNowMs += 91_000;
  const glAfterBan1 = authority2.tryAcquire({ accessContext: glCtx, bucket: "core" });
  const glAfterBan2 = authority2.tryAcquire({ accessContext: glCtx, bucket: "core" });
  check(
    glAfterBan1.granted === true &&
      glAfterBan2.granted === false &&
      glAfterBan2.reason === "CONCURRENCY_LIMIT" &&
      authority2.effectiveMaxConcurrencyFor(glCtx) === 1,
    "git.51vr.local concurrency must remain stepped down to 1 after 429 cooldown",
    "admission",
  );
  authority2.completePermit(glAfterBan1.permit, { status: 200 });

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. TraySupervisor & NotificationCatchupDeduplicator 验证
  // ═══════════════════════════════════════════════════════════════════════════
  let trayNowMs = 1_800_000_000_000;
  let nextPid = 5000;
  let localHealthy = true;
  let oldLockReleased = true;

  const supervisor = new TraySupervisor({
    baseDelayMs: 1000,
    maxDelayMs: 8000,
    maxRestartsInWindow: 3,
    windowMs: 600_000,
    stableObserveMs: 30_000,
    maxJitterRatio: 0,
    now: () => trayNowMs,
    spawnService: async () => {
      nextPid += 1;
      return { instanceId: `inst-${nextPid}`, pid: nextPid, port: 17601 };
    },
    probeLocalHealth: async () => ({
      healthy: localHealthy,
      reason: localHealthy ? undefined : "ECONNREFUSED /api/health",
    }),
    verifyOldInstanceReleased: async () => oldLockReleased,
  });

  // 3a. 正常启动 + 上游 429 / OFFLINE / AUTH_EXPIRED 降级时本地健康绝不重启进程
  let snap = await supervisor.start();
  check(snap.state === "running" && snap.totalSpawnCount === 1, "initial start -> running", "tray");
  const initialInstanceId = snap.activeInstance.instanceId;

  await supervisor.reportUpstreamIssue({
    connectionId: "conn-gh",
    kind: "RATE_LIMITED",
    message: "429 Retry-After 60s",
    retryAtMs: trayNowMs + 60_000,
  });
  await supervisor.reportUpstreamIssue({
    connectionId: "conn-gl",
    kind: "OFFLINE",
    message: "VPN disconnected",
  });
  snap = await supervisor.reportUpstreamIssue({
    connectionId: "conn-gh-2",
    kind: "AUTH_EXPIRED",
    message: "PAT expired",
  });
  check(
    snap.state === "running" &&
      snap.totalSpawnCount === 1 &&
      snap.activeInstance?.instanceId === initialInstanceId &&
      snap.upstreamDiagnostics["conn-gh"].kind === "RATE_LIMITED" &&
      snap.upstreamDiagnostics["conn-gl"].kind === "OFFLINE" &&
      snap.upstreamDiagnostics["conn-gh-2"].kind === "AUTH_EXPIRED",
    "upstream RATE_LIMITED / OFFLINE / AUTH_EXPIRED must record diagnostics and NEVER restart healthy local service",
    "tray",
  );

  // 3b. 崩溃 -> 退避重启（校验旧分区锁未释放前等待，释放后才拉起）+ 稳定运行观察期重置
  oldLockReleased = false;
  snap = supervisor.onProcessExit("worker crashed segfault");
  check(
    snap.state === "backing-off" &&
      snap.consecutiveFailures === 1 &&
      snap.nextRestartAtMs === trayNowMs + 1000,
    "first crash must schedule 1000ms backoff",
    "tray",
  );

  trayNowMs += 1000;
  snap = await supervisor.tick();
  check(
    snap.state === "backing-off" && snap.totalSpawnCount === 1,
    "must defer replacement spawn while old partition lock is not yet released",
    "tray",
  );

  oldLockReleased = true;
  trayNowMs += 500;
  snap = await supervisor.tick();
  check(
    snap.state === "running" &&
      snap.totalSpawnCount === 2 &&
      snap.consecutiveFailures === 1 &&
      snap.stableWindowReached === false,
    "after lock release, replacement spawns but consecutiveFailures stays 1 until stableObserveMs elapses",
    "tray",
  );

  // 仅运行 10s（未满 30s 观察期）不重置；满 30s 后清零 consecutiveFailures
  trayNowMs += 10_000;
  snap = await supervisor.tick();
  check(snap.consecutiveFailures === 1, "10s < 30s stableObserveMs must not reset failures", "tray");

  trayNowMs += 20_000;
  snap = await supervisor.tick();
  check(
    snap.stableWindowReached === true && snap.consecutiveFailures === 0,
    "reaching 30s stableObserveMs must reset consecutiveFailures to 0",
    "tray",
  );

  // 3c. 连续快速崩溃达到 maxRestartsInWindow=3 后熔断进入 failed-awaiting-user（绝不无限重启死循环）
  // 推进时间滑出上一轮窗口以精确测试连续崩溃熔断
  trayNowMs += 601_000;
  for (const expectedDelay of [1000, 2000, 4000]) {
    localHealthy = false;
    snap = await supervisor.tick();
    check(
      snap.state === "backing-off" && snap.nextRestartAtMs === trayNowMs + expectedDelay,
      `crash backoff must follow exponential schedule (${expectedDelay}ms)`,
      "tray",
    );
    trayNowMs += expectedDelay;
    localHealthy = true;
    snap = await supervisor.tick();
    check(snap.state === "running", "scheduled backoff restart must enter running", "tray");
  }

  // 窗口内已重启 3 次，第 4 次崩溃必须进入 failed-awaiting-user
  snap = supervisor.onProcessExit("crash #4 in window");
  check(
    snap.state === "failed-awaiting-user" && snap.nextRestartAtMs === null,
    "exceeding maxRestartsInWindow must transition to terminal failed-awaiting-user",
    "tray",
  );

  const spawnsAtLimit = snap.totalSpawnCount;
  trayNowMs += 60_000;
  snap = await supervisor.tick();
  check(
    snap.state === "failed-awaiting-user" && snap.totalSpawnCount === spawnsAtLimit,
    "failed-awaiting-user must never auto-restart without user action",
    "tray",
  );

  // 3d. 手动 userRetry() 开启全新有界周期；显式 userStop() 进入 stopped-by-user 且退出不拉起
  snap = await supervisor.userRetry();
  check(
    snap.state === "running" &&
      snap.consecutiveFailures === 0 &&
      snap.totalSpawnCount === spawnsAtLimit + 1,
    "userRetry() must start a fresh bounded cycle",
    "tray",
  );

  snap = await supervisor.userStop();
  const spawnsAfterStop = snap.totalSpawnCount;
  supervisor.onProcessExit("exited after userStop");
  trayNowMs += 10_000;
  snap = await supervisor.tick();
  check(
    snap.state === "stopped-by-user" && snap.totalSpawnCount === spawnsAfterStop,
    "userStop() must remain stopped-by-user and never auto-restart",
    "tray",
  );

  // 3e. NotificationCatchupDeduplicator：仅保留个人相关变化，同一 (projectKey, issueIid) 多次离线变更合并为单条补提醒
  const dedup = new NotificationCatchupDeduplicator();
  dedup.ingest([
    // 无关噪音单（未提及、未指派、未关注）-> 必须忽略
    {
      eventId: "ev-noise-1",
      platform: "github",
      host: "github.com",
      projectKey: "parkth1026/wayfinder-graph",
      issueIid: 99,
      issueTitle: "Unrelated chore",
      changeKind: "updated",
      observedAt: "2026-12-12T01:00:00Z",
      actor: "bot",
      mentionedUser: false,
      assignedToUser: false,
      watchedIssue: false,
    },
    // 同一单 #29 休眠期间连续发生指派 + 评论提及 + 状态变更 + 重复上报
    {
      eventId: "ev-29-1",
      platform: "github",
      host: "github.com",
      projectKey: "parkth1026/wayfinder-graph",
      issueIid: 29,
      issueTitle: "U4 Transport & Daemon",
      changeKind: "assigned",
      observedAt: "2026-12-12T01:10:00Z",
      actor: "alice",
      mentionedUser: false,
      assignedToUser: true,
      watchedIssue: false,
    },
    {
      eventId: "ev-29-2",
      platform: "github",
      host: "github.com",
      projectKey: "parkth1026/wayfinder-graph",
      issueIid: 29,
      issueTitle: "U4 Transport & Daemon (Updated)",
      changeKind: "mentioned",
      observedAt: "2026-12-12T01:25:00Z",
      actor: "bob",
      mentionedUser: true,
      assignedToUser: true,
      watchedIssue: false,
    },
    // 同一 eventId 重复扫描上报，不应虚增 mergedUpdateCount
    {
      eventId: "ev-29-2",
      platform: "github",
      host: "github.com",
      projectKey: "parkth1026/wayfinder-graph",
      issueIid: 29,
      issueTitle: "U4 Transport & Daemon (Updated)",
      changeKind: "mentioned",
      observedAt: "2026-12-12T01:25:00Z",
      actor: "bob",
      mentionedUser: true,
      assignedToUser: true,
      watchedIssue: false,
    },
    // 另一关注单 #13
    {
      eventId: "ev-13-1",
      platform: "gitlab",
      host: "git.51vr.local",
      projectKey: "neon/TWE/aes-agent",
      issueIid: 13,
      issueTitle: "Map #13 Architecture",
      changeKind: "commented",
      observedAt: "2026-12-12T01:20:00Z",
      actor: "carol",
      mentionedUser: false,
      assignedToUser: false,
      watchedIssue: true,
    },
  ]);

  const catchup1 = dedup.flushSummary();
  check(
    catchup1.ignoredIrrelevantEvents === 1 &&
      catchup1.totalRelevantIssues === 2 &&
      catchup1.totalMergedEvents === 3,
    "catchup summary must filter irrelevant noise, deduplicate duplicate eventIds, and merge per issue",
    "tray",
  );
  const item29 = catchup1.items.find((i) => i.issueIid === 29);
  check(
    item29 !== undefined &&
      item29.mergedUpdateCount === 2 &&
      item29.issueTitle === "U4 Transport & Daemon (Updated)" &&
      item29.relevanceReasons.includes("assignedToUser") &&
      item29.relevanceReasons.includes("mentionedUser") &&
      item29.actors.length === 2 &&
      item29.firstObservedAt === "2026-12-12T01:10:00Z" &&
      item29.latestObservedAt === "2026-12-12T01:25:00Z",
    "issue #29 catchup item must merge reasons, actors, and timestamps accurately without fabricating history",
    "tray",
  );

  // 已投递过的事件在下一轮同步重复看到时绝不二次提醒
  dedup.ingest([
    {
      eventId: "ev-29-2",
      platform: "github",
      host: "github.com",
      projectKey: "parkth1026/wayfinder-graph",
      issueIid: 29,
      issueTitle: "U4 Transport & Daemon (Updated)",
      changeKind: "mentioned",
      observedAt: "2026-12-12T01:25:00Z",
      actor: "bob",
      mentionedUser: true,
      assignedToUser: true,
      watchedIssue: false,
    },
  ]);
  const catchup2 = dedup.flushSummary();
  check(
    catchup2.totalRelevantIssues === 0 && catchup2.totalMergedEvents === 0,
    "previously delivered catchup events must not trigger duplicate notifications",
    "tray",
  );
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(JSON.stringify({ status: "PASS", unit: "U4", ...summary }, null, 2));
