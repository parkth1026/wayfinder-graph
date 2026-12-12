import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "node:test";
import { platformApi, verifyIssueFixtureInventory } from "../fixtures/index.mjs";

// The baseline must exhibit the specific wrong result. A timeout, setup failure or unrelated assertion never counts.
const cases = [];
function scenario(group, prefix, reproduce, kind = "timing") {
  cases.push({ group, prefix, reproduce, kind });
}
function both(prefix, reproduce, kind) {
  for (const side of ["gh", "gl"]) scenario("write", side + " " + prefix, reproduce, kind);
}
scenario("switch", "GitLab switch", a => a?.clickable && a.requests?.includes("/api/v2/projects/102/issues/10"));
scenario("switch", "switch isolates", (a, b) => a === 1 && b === 0);
scenario("parent", "GitHub 跨仓父项", (a, b) => a === 20 && b === null, "static");
scenario("parent", "external parent handoff", (a, b) => a === false && b === true, "static");
scenario("coverage", "a failed page", (a, b, msg) => a === 0 && b === 101 && msg.includes("[200,503,304]"));
scenario("coverage", "a repeated incremental", (_, __, msg) => msg.includes('{"http":200,"pages":400}'));
scenario("rollback", "failed sync hides", a => a?.staged && a.after === 404 && a.restart === 404 && a.journal === "succeeded");
scenario("rollback", "an old full scan", a => a?.removed && a.after === 404 && a.restart === 404);
both("lost verified receipt", a => a?.posts === 2 && a.keys === 2 && a.operations === 2);
both("unverified creation", (a, b) => a === 200 && b === 409);
for (const method of ["POST", "GET", "both"]) {
  both(method + " cannot confirm", (a, b) => a === "succeeded" && b === "unknown", "static");
}
for (const order of ["immediately", "after online reload"]) {
  scenario("access", "revoked membership removes cached rows even offline " + order, (a, b) => a > 0 && b === 0);
}
scenario("access", "授权代次在后端", a => a?.[0] === 1 && a[2] === 1 && a[3] === 1 && a[4] === 2, "static");

// Additional interleavings and controls, with no assumption that every control failed in the original review.
scenario("access", "同账号更换凭据");
scenario("access", "同一目录改绑");
scenario("access", "membership denial clears");
scenario("access", "generation changes reject");
scenario("access", "offline reload cannot restore");
scenario("switch", "history resets project");
scenario("coverage", "a later page can replace");
scenario("coverage", "the 400 page limit");
both("an in-flight comment");
both("undelivered comment");
both("reload reconciles lost published");
both("reload reconciles lost unknown");
both("saving a comment survives");

const files = [
  "acceptance/project-state.mjs", "acceptance/write-recovery.mjs",
  "server/domain/verify-sync-commit.mjs", "server/domain/verify-identity.mjs", "server/domain/verify-write-recovery.mjs",
];
const baseline = "d482649ac38d84c7e4436a306cbe61c84ed03b28";
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const root = resolve("data/test-results");
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "fault-56-"));
const descriptor = {
  baseline, candidate, node: process.version, created: new Date().toISOString(),
  fixtures: verifyIssueFixtureInventory({ includePrivate: true }),
  platform: platformApi.verifyPlatformApiFixtures(),
  online: "NOT_RUN", iterations: 20,
};
const rows = [];
const started = performance.now();
delete process.env.WAYFINDER_REMOTE_WRITES;
console.log(out, descriptor);
if (descriptor.fixtures.status !== "PASS" || descriptor.platform.status !== "PASS") {
  writeFileSync(join(out, "report.json"), JSON.stringify({ ...descriptor, status: "NOT_RUN" }, null, 2));
  throw new Error("The original #61 sample requires the full fixture inventory.");
}

function prepare(version) {
  const cwd = join(out, version);
  mkdirSync(cwd);
  const tar = execFileSync("git", ["archive", version, "--", "package.json", "server", "hub", "web", "shared"],
    { maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-", "-C", cwd], { input: tar, windowsHide: true });
  return cwd;
}

function sha256(files) {
  const hash = createHash("sha256");
  for (const file of files.sort()) hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  return hash.digest("hex");
}

async function sample(cwd, round, list) {
  const seen = new Set();
  const testNamePatterns = list.map(({ prefix }) => new RegExp("^" + prefix));
  const stream = run({ cwd, files: files.map(path => join(cwd, path)), testNamePatterns, timeout: 30000, concurrency: 4 });
  const record = entry => {
    rows.push(entry);
    appendFileSync(join(out, "samples.jsonl"), JSON.stringify(entry) + "\n");
    if (!entry.ok) console.error(entry);
  };
  for await (const { type, data } of stream) {
    if (type === "test:diagnostic" && data.message.startsWith('{"name":')) {
      appendFileSync(join(out, "clicks.jsonl"), JSON.stringify({ round, ...JSON.parse(data.message) }) + "\n");
    }
    if (type !== "test:pass" && type !== "test:fail") continue;
    const test = list.find(t => data.name.startsWith(t.prefix));
    const { error, duration_ms } = data.details;
    const cause = error?.cause ?? error;
    const reproduced = cause?.code === "ERR_ASSERTION" &&
      test?.reproduce?.(cause.actual, cause.expected, cause.message) === true;
    const ok = !!test && !seen.has(test) && !data.skip && !data.todo &&
      (round === 0 ? reproduced : type === "test:pass");
    seen.add(test);
    record({ round, group: test?.group, kind: test?.kind, name: data.name, ms: duration_ms,
      result: type === "test:pass" ? "PASS" : "FAIL", ok, error: cause?.stack,
      actual: cause?.actual, expected: cause?.expected });
  }
  for (const test of list) {
    if (!seen.has(test)) record({ round, name: test.prefix, result: "NOT_RUN", ok: false });
  }
  console.log(round ? "candidate " + round : "baseline", rows.length, "samples,", rows.filter(r => !r.ok).length, "unexpected");
}

try {
  const oldRoot = prepare(baseline);
  const newRoot = prepare(candidate);
  for (const file of ["acceptance/lib", "fixtures", ...files]) {
    cpSync(file, join(oldRoot, file), { recursive: true, filter: path => !path.endsWith("captures") });
    cpSync(join(oldRoot, file), join(newRoot, file), { recursive: true });
  }
  descriptor.harnessHash = sha256(["acceptance/fault-gate.mjs", ...files,
    ...readdirSync("acceptance/lib").map(f => join("acceptance/lib", f))]);
  writeFileSync(join(out, "run.json"), JSON.stringify(descriptor, null, 2));
  await sample(oldRoot, 0, cases.filter(t => t.reproduce));
  for (let round = 1; round <= descriptor.iterations; round++) {
    await sample(newRoot, round, cases.filter(t => round === 1 || t.kind === "timing"));
  }
} finally {
  for (const version of [baseline, candidate]) {
    rmSync(join(out, version), { recursive: true, force: true, maxRetries: 3 });
  }
}

const summaries = Object.entries(Object.groupBy(rows.filter(r => r.round > 0), r => r.name)).map(([name, samples]) => ({
  name, group: samples[0].group, kind: samples[0].kind, count: samples.length,
  failed: samples.filter(s => !s.ok).length, totalMs: Math.round(samples.reduce((sum, r) => sum + (r.ms ?? 0), 0)),
}));
const status = rows.every(r => r.ok) ? "PASS" : "FAIL";
const report = { ...descriptor, status, elapsedMs: Math.round(performance.now() - started),
  baselineReproduced: rows.filter(r => !r.round && r.ok).length,
  failures: rows.filter(r => !r.ok), summaries };
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.table(summaries);
console.log(status, out);
if (status !== "PASS") process.exitCode = 1;
