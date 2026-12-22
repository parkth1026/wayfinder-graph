#!/usr/bin/env node
// D-02 验收入口：node acceptance/run.mjs --suite <name> --run-id <id> --output <file>
// 真实启动产品与确定性数据源，用真实浏览器执行断言；不硬编码 PASS、不读取旧报告。
// ux- 前缀套件（M1 契约）额外执行：前端 TS 构建 + 实际 typecheck，并产出
// runtime-metadata / assertions / process-log 等带 kind 的原始证据。
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { platformApi } from "../fixtures/index.mjs";
const { ensureFixtures } = platformApi;

const here = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = resolve(here, "..");
// 本仓库即产品仓库：仓库根就是产品根（2026-11-27 自 aes-agent 的 products/graph 拆出，不再有上两级的主仓）。
const REPO_ROOT = PRODUCT_ROOT;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i]?.startsWith("--")) out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const suite = args.suite;
const runId = args["run-id"];
const output = args.output;
if (!suite || !runId || !output) {
  console.error("usage: run.mjs --suite <name> --run-id <id> --output <file>");
  process.exit(2);
}

const suiteModules = {
  access: "./suites/access.mjs",
  windows: "./suites/windows.mjs",
  discovery: "./suites/discovery.mjs",
  graph: "./suites/graph.mjs",
  reading: "./suites/reading.mjs",
  sync: "./suites/sync.mjs",
  performance: "./suites/performance.mjs",
  release: "./suites/release.mjs",
  // M1 契约（ux- 前缀，verification-spec.json 冻结命名）
  "ux-credentials": "./suites/ux-credentials.mjs",
  "ux-projects": "./suites/ux-projects.mjs",
  "ux-relations": "./suites/ux-relations.mjs",
  "ux-release": "./suites/ux-release.mjs",
  // D-06（2026-09-11 产品化契约）：verify.mjs performance 的实际载体，受冻结规格约束
  "ux-performance": "./suites/ux-performance.mjs",
  // 2026-09-11 产品化契约七条 AC 的新验收路径
  identity: "./suites/identity.mjs",
  budget: "./suites/budget.mjs",
  latency: "./suites/latency.mjs",
  scheduling: "./suites/scheduling.mjs",
  supportability: "./suites/supportability.mjs",
  ruler: "./suites/ruler.mjs",
  typing: "./suites/typing.mjs",
  // 2026-09-15 wayfinder-graph-ux-overhaul 契约三 suite（D-01/D-02/D-03）
  hub: "./suites/hub.mjs",
  "graph-async": "./suites/graph-async.mjs",
  quota: "./suites/quota.mjs",
};
if (!suiteModules[suite]) {
  console.error(`unknown suite: ${suite}`);
  process.exit(2);
}
const isUxSuite = suite.startsWith("ux-");

const rootDir = resolve(process.env.GRAPH_ACCEPTANCE_ROOT ?? dirname(output));
mkdirSync(rootDir, { recursive: true });

// 源码 digest：产品源树（server/web-src/launcher/release/package 文件）。
function digestTree(dirs) {
  const hash = createHash("sha256");
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    if (!statSync(dir).isDirectory()) {
      if (dirname(dir) === here) hash.update(relative(PRODUCT_ROOT, dir).replaceAll("\\", "/")).update("\0");
      hash.update(readFileSync(dir)).update("\0");
      return;
    }
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name);
      const stat = statSync(file);
      if (stat.isDirectory()) walk(file);
      else
        hash
          .update(relative(PRODUCT_ROOT, file).replaceAll("\\", "/"))
          .update("\0")
          .update(readFileSync(file))
          .update("\0");
    }
  };
  for (const dir of dirs) walk(dir);
  return hash.digest("hex");
}
const webSourceDir = join(PRODUCT_ROOT, "web-src");
const hasWebSource = existsSync(webSourceDir);
const sourceDigest = digestTree([
  join(PRODUCT_ROOT, "server"),
  join(PRODUCT_ROOT, "launcher"),
  join(PRODUCT_ROOT, "hub"),
  join(PRODUCT_ROOT, "shared"),
  join(PRODUCT_ROOT, "integrations"),
  join(PRODUCT_ROOT, "release"),
  ...(hasWebSource ? [webSourceDir] : [join(PRODUCT_ROOT, "web")]),
  join(PRODUCT_ROOT, "package.json"),
  join(PRODUCT_ROOT, "package-lock.json"),
]);
// 回执（receipts/）是验收之后的落盘物，不纳入测试代码 digest——否则回执写入会令 testDigest 漂移。
const testCodeDigest = digestTree([
  join(PRODUCT_ROOT, "acceptance", "lib"),
  join(PRODUCT_ROOT, "acceptance", "suites"),
  join(PRODUCT_ROOT, "acceptance", "fixtures"),
  join(PRODUCT_ROOT, "acceptance", "real-checks"),
  ...readdirSync(here).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(here, name)),
]);

const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
const head = revision.status === 0 ? revision.stdout.trim() : "unknown";

const fixtures = ensureFixtures();

// ux- 套件：先实际执行全量 typecheck（server+launcher+shared+web-src）与前端构建
// （证据不是「有构建脚本」，而是本次真实产物）。
let buildHash = digestTree([join(PRODUCT_ROOT, "web")]);
if (isUxSuite && hasWebSource && process.env.GRAPH_ACCEPTANCE_SKIP_WEB_BUILD !== "1") {
  // Node 安全限制不允许无 shell 直接 spawn .cmd；直接以 node 运行 tsc 入口。
  const tscEntry = join(PRODUCT_ROOT, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tscEntry) && !existsSync(`${tscEntry}.js`)) {
    console.error("typescript devDependency missing; run npm install");
    process.exit(1);
  }
  const tsc = existsSync(tscEntry) ? tscEntry : `${tscEntry}.js`;
  const typecheck = spawnSync(
    process.execPath,
    [tsc, "-p", join(PRODUCT_ROOT, "tsconfig.typecheck.json"), "--noEmit"],
    { encoding: "utf8" },
  );
  if (typecheck.status !== 0) {
    console.error("typecheck failed:\n" + (typecheck.stdout ?? "") + (typecheck.stderr ?? ""));
    process.exit(1);
  }
  const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "scripts", "build-web.mjs")], {
    encoding: "utf8",
  });
  if (build.status !== 0) {
    console.error("web build failed:\n" + (build.stdout ?? "") + (build.stderr ?? ""));
    process.exit(1);
  }
  buildHash = digestTree([join(PRODUCT_ROOT, "web")]);
  mkdirSync(join(rootDir, suite), { recursive: true });
  writeFileSync(
    join(rootDir, suite, "web-build.log"),
    `typecheck:\n${typecheck.stdout ?? ""}\nbuild:\n${build.stdout ?? ""}\n`,
    "utf8",
  );
}

const machine = {
  platform: os.platform(),
  osRelease: os.release(),
  arch: os.arch(),
  cpus: os.cpus().length,
  cpuModel: os.cpus()[0]?.model ?? "",
  totalMemGB: Math.round(os.totalmem() / 1024 / 1024 / 1024),
  nodeVersion: process.version,
  hostname: os.hostname(),
};

const { Run } = await import("./lib/report.mjs");
const run = new Run(suite, runId, rootDir);
run.fixtures = fixtures;
run.addJson("meta.json", {
  runId,
  suite,
  head,
  sourceDigest,
  testCodeDigest,
  buildHash,
  machine,
  fixtures: {
    datasetSha256: fixtures.datasetSha256,
    expectationsSha256: fixtures.expectationsSha256,
  },
  startedAt: run.startedAt,
});

let status = "PASS";
let cases = [];
let extra = {};
try {
  const module = await import(suiteModules[suite]);
  const result = await module.run({ run, fixtures, rootDir, machine, buildHash });
  cases = result.cases;
  extra = result.extra ?? {};
} catch (error) {
  status = "FAIL";
  cases = [{ id: "suite-crash", status: "FAIL", message: String(error?.stack ?? error) }];
}

for (const c of cases) {
  if (c.status !== "PASS") status = "FAIL";
}

// ux- 套件固定证据：runtime-metadata（含 completedAt）与逐条 assertions 明细。
if (isUxSuite) {
  const completedAt = new Date().toISOString();
  run.addJson(
    "runtime-metadata.json",
    {
      runId,
      suite,
      head,
      sourceDigest,
      testDigest: testCodeDigest,
      buildHash,
      platform: machine.platform,
      nodeVersion: process.version,
      startedAt: run.startedAt,
      completedAt,
      machine,
      fixtures: {
        datasetSha256: fixtures.datasetSha256,
        expectationsSha256: fixtures.expectationsSha256,
      },
    },
    "runtime-metadata",
  );
  run.addJson(
    "assertions.json",
    {
      runId,
      suite,
      assertions: run.assertions,
      cases: cases.map(({ id, status }) => ({ id, status })),
    },
    "assertions",
  );
  if (hasWebSource && existsSync(join(rootDir, suite, "web-build.log")))
    run.registerExisting(join(rootDir, suite, "web-build.log"), "build-log");
}

const report = {
  runId,
  suite,
  head,
  sourceDigest,
  buildHash,
  startedAt: run.startedAt,
  endedAt: new Date().toISOString(),
  status,
  cases: cases.map(({ id, status: s, message, evidence, where }) => ({
    id,
    status: s,
    ...(message ? { message } : {}),
    ...(where ? { where } : {}),
    ...(evidence ? { evidence } : {}),
  })),
  artifacts: run.artifacts,
  machine,
  product: {
    version: JSON.parse(readFileSync(join(PRODUCT_ROOT, "package.json"), "utf8")).version,
    sourceDigest,
  },
  ...extra,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(report, null, 1), "utf8");
console.log(
  `suite ${suite}: ${status} (${cases.filter((c) => c.status === "PASS").length}/${cases.length} cases pass)`,
);
process.exit(status === "PASS" ? 0 : 1);
