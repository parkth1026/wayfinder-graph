// AC-005：发行包边界。构建到带空格路径，从包内 wayfinder.cmd 实跑：参数与退出码透传、标准输入保持打开也不阻塞；
// 包内插件完整、本机 Orca validate 通过、能定位包内可信 CLI（含 Orca 文件夹安装来源）。
// 回归旧启动入口及参数、旧深链（数字项目、dataset=live 映射与选择框）、草稿与写入屏障（运行现行套件）。
// 静态检查四个核心目录（hub、server、shared、web-src）：无宿主导入、无新增命令执行、无对 launcher / integrations 的反向依赖。
import assert from "node:assert/strict";
import { hostCases } from "./portable-desktop.mjs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";
import { launchBrowser } from "./lib/browser.mjs";
import {
  BEFORE_DESKTOP_OPEN,
  GH_IID,
  REAL_ORCA,
  ROOT,
  STANDARD_SPEC,
  cleanEnv,
  issueTitle,
  makeRepo,
  orcaStub,
  removeDir,
  saveEvidence,
  startWorld,
  tmpDir,
} from "./lib/desktop-open.mjs";

const RELEASE_ROOT = join(ROOT, "dist-release", `wf rel ${randomBytes(3).toString("hex")}`);
const PKG = join(RELEASE_ROOT, "wayfinder-graph-windows");
const PKG_PLUGIN = join(PKG, "integrations", "orca-wayfinder");
const PKG_NODE = join(PKG, "runtime", "node.exe");
const CORE_DIRS = ["hub", "server", "shared", "web-src"];
const CODE_FILE = /\.(?:ts|tsx|mts|mjs|cjs|js)$/;
const evidence = { checks: [] };

function gitOutput(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20 });
}

let world;
let browser;
let tmp;

/** 经 cmd.exe 运行包内 .cmd：标准输入为管道且始终不关闭，进程须自行退出。 */
function runCmd(script, args, { env, cwd = PKG, input = null, timeout = 60_000 } = {}) {
  const line = [`"${script}"`, ...args.map((a) => (/[\s&|<>^"]/.test(a) ? `"${a}"` : a))].join(" ");
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
      cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ["pipe", "pipe", "pipe"],
    });
    if (input != null) child.stdin.write(input);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    }, timeout);
    child.on("close", (code) => {
      clearTimeout(timer);
      child.stdin.destroy();
      let json = null;
      for (const l of stdout.trim().split(/\r?\n/).reverse()) {
        try {
          json = JSON.parse(l);
          break;
        } catch {}
      }
      resolve({ code, stdout, stderr, json, timedOut, ms: Math.round(performance.now() - started) });
    });
  });
}

const wayfinderCmd = (args, opts) => runCmd(join(PKG, "wayfinder.cmd"), args, opts);

function processCommandLine(pid) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: "utf8", windowsHide: true });
  return r.stdout.trim();
}

before(async () => {
  tmp = tmpDir("wf-rel-");
  const build = spawnSync(process.execPath, [join(ROOT, "release", "build.mjs")], {
    cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 300_000,
    env: { ...process.env, GRAPH_RELEASE_DIR: RELEASE_ROOT },
  });
  assert.equal(build.status, 0, `发行包构建失败：${build.stderr}`);
  assert.ok(PKG.includes(" "), "包路径须含空格");
  world = await startWorld(STANDARD_SPEC);
  browser = await launchBrowser();
});

after(async () => {
  saveEvidence("release-boundary.json", evidence);
  await browser?.close();
  await world?.close();
  removeDir(tmp);
  removeDir(RELEASE_ROOT);
});

describe("发行包内容", () => {
  test("wayfinder.cmd 非交互、退出码透传；双击入口保留 pause；插件三件与 CLI 模块进入清单", () => {
    const cmd = readFileSync(join(PKG, "wayfinder.cmd"), "utf8");
    assert.ok(cmd.endsWith("\r\n") && !/[^\r]\n/.test(cmd), "CRLF 行尾");
    assert.doesNotMatch(cmd, /\bpause\b/i, "非交互入口不得 pause");
    assert.doesNotMatch(cmd, /\bchcp\b/i, "非交互入口不改代码页");
    assert.match(cmd, /"%~dp0runtime\\node\.exe" "%~dp0launcher\\wayfinder\.ts" %\*/);
    assert.match(cmd.trimEnd(), /exit \/b %ERRORLEVEL%$/);
    assert.match(readFileSync(join(PKG, "WayfinderGraph.cmd"), "utf8"), /\r\npause\r\nexit \/b %STATUS%\r\n$/, "双击入口体验不变");
    const manifest = JSON.parse(readFileSync(join(PKG, "MANIFEST.json"), "utf8"));
    const listed = new Set(manifest.files.map((f) => f.path));
    const required = [
      "wayfinder.cmd",
      "launcher/wayfinder.ts",
      "launcher/open-resolver.ts",
      "launcher/open-delivery.ts",
      "launcher/launcher.ts",
      "integrations/orca-wayfinder/orca-plugin.json",
      "integrations/orca-wayfinder/worker.ts",
      "integrations/orca-wayfinder/README.md",
      "server/lib/project-list.ts",
    ];
    for (const path of required) {
      assert.ok(existsSync(join(PKG, path)), `包内缺少 ${path}`);
      assert.ok(listed.has(path), `MANIFEST 未列出 ${path}`);
    }
    assert.deepEqual(readdirSync(PKG_PLUGIN).sort(), ["README.md", "orca-plugin.json", "worker.ts"]);
    evidence.checks.push({ package: relative(ROOT, PKG), files: manifest.files.length });
  });
});

describe("从带空格路径实跑 wayfinder.cmd", () => {
  test("成功：参数含空格的仓库目录原样传入，JSON 退出码 0，stdin 不关闭也自行退出", async () => {
    const repo = makeRepo(join(tmp, "my repo dir"), { origin: world.remoteUrl("github", "octo-org/hello-world") });
    const r = await wayfinderCmd(["open", repo, "--target", "print", "--json", "--data-root", world.dataRoot], { env: world.env() });
    assert.equal(r.timedOut, false, "进程被标准输入阻塞");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.resolution, "direct");
    assert.equal(r.json.target.kind, "project");
    assert.equal(r.json.target.projectPath, "octo-org/hello-world");
    assert.equal(r.json.target.projectId, 3001);
    assert.equal(r.json.delivery.action, "printed");
    const dest = new URL(r.json.destinationUrl);
    assert.equal(dest.searchParams.get("project"), "3001");
    assert.equal(dest.searchParams.get("view"), "graph");
    assert.equal(dest.searchParams.has("issue"), false);
    // Hub 与连接都由包内运行时与包内代码启动，不依赖主仓。
    for (const pid of [world.hubPid(), JSON.parse(readFileSync(join(world.dataRoot, "identities", "github-gh-alice", "runtime.json"), "utf8")).pid]) {
      const line = processCommandLine(pid);
      assert.ok(line.toLowerCase().includes(PKG.toLowerCase()), `进程 ${pid} 未从包内启动：${line}`);
      assert.ok(line.toLowerCase().includes(PKG_NODE.toLowerCase()), `进程 ${pid} 未用包内运行时：${line}`);
    }
    evidence.checks.push({ case: "cmd-success", ms: r.ms, destinationUrl: r.json.destinationUrl });
  });

  test("参数错误、非仓库目录 → 2；宿主不可用 → 1；错误 JSON 形态一致，均不阻塞", async (t) => {
    // 仓库内的 data/tmp 属于本仓库，非仓库目录须建在系统临时目录。
    const plainRoot = mkdtempSync(join(tmpdir(), "wf-rel-plain-"));
    t.after(() => removeDir(plainRoot));
    const plain = join(plainRoot, "not a repo");
    mkdirSync(plain, { recursive: true });
    const cases = [
      { args: ["open", "--bogus-flag", "--json"], code: 2, error: "INVALID_ARGS" },
      { args: ["open", plain, "--json", "--data-root", world.dataRoot], code: 2, error: "NOT_A_GIT_REPO" },
      {
        args: ["open", world.issueUrl("github", "octo-org/hello-world", GH_IID), "--target", "orca", "--json", "--data-root", world.dataRoot],
        code: 1,
        error: "ORCA_CLI_FAILED",
        env: { WAYFINDER_ORCA_CLI: join(tmp, "missing orca", "orca.exe") },
      },
    ];
    for (const c of cases) {
      const r = await wayfinderCmd(c.args, { env: world.env(c.env) });
      assert.equal(r.timedOut, false, `${c.error} 阻塞`);
      assert.equal(r.code, c.code, `${c.error}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.code, c.error);
      assert.equal(typeof r.json.error.message, "string");
      assert.equal(typeof r.json.error.retryable, "boolean");
      assert.ok(r.json.error.candidates === null || Array.isArray(r.json.error.candidates));
      evidence.checks.push({ case: c.error, exit: r.code, ms: r.ms });
    }
    // 非 JSON：stderr 带错误码，stdout 为空。
    const text = await wayfinderCmd(["open", "--bogus-flag"], { env: world.env() });
    assert.equal(text.code, 2);
    assert.equal(text.stdout.trim(), "");
    assert.match(text.stderr, /\[INVALID_ARGS\]/);
  });
});

describe("包内 Orca 插件", () => {
  test(hostCases.packagePlugin, () => {
    const v = spawnSync(REAL_ORCA, ["plugin", "validate", PKG_PLUGIN, "--json"], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
    assert.equal(v.status, 0, v.stderr);
    const validated = JSON.parse(v.stdout);
    assert.equal(validated.result.valid, true);
    assert.equal(validated.result.plugin.pluginKey, "local.wayfinder-orca");
  });

  test("包内与 Orca 文件夹安装副本都定位到包内可信 CLI", async () => {
    const { locateCli } = await import(pathToFileURL(join(PKG_PLUGIN, "worker.ts")).href);
    const expected = { node: PKG_NODE, entry: join(PKG, "launcher", "wayfinder.ts") };
    assert.deepEqual(locateCli(PKG_PLUGIN, {}), expected);
    // Orca 文件夹安装：副本位于 <plugins>/<key>/<hash>/，来源记录在 .install-provenance/<hash>.json。
    const installed = join(tmp, "orca plugins", "local.wayfinder-orca", "abc123");
    cpSync(PKG_PLUGIN, installed, { recursive: true });
    mkdirSync(join(installed, "..", ".install-provenance"), { recursive: true });
    writeFileSync(join(installed, "..", ".install-provenance", "abc123.json"), JSON.stringify({ entry: { source: { path: PKG_PLUGIN } } }));
    assert.deepEqual(locateCli(installed, {}), expected);
    // 定位到的可信 CLI 真实可用。
    const run = spawnSync(expected.node, [expected.entry, "open", world.issueUrl("github", "octo-org/hello-world", GH_IID), "--target", "print", "--json", "--data-root", world.dataRoot], {
      encoding: "utf8", windowsHide: true, env: world.env(), timeout: 60_000,
    });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(out.resolution, "direct");
    assert.equal(out.target.iid, GH_IID);
    evidence.checks.push({ case: "plugin-locate", expected });
  });

  test(hostCases.packageSetup, async () => {
    const stub = orcaStub(join(tmp, "orca setup"));
    const r = await wayfinderCmd(["setup", "orca", "--json"], { env: cleanEnv(stub.env, tmp) });
    assert.equal(r.timedOut, false);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.mode, "install-guide");
    assert.equal(r.json.pluginDir.toLowerCase(), PKG_PLUGIN.toLowerCase());
    assert.equal(r.json.validated, true);
    assert.equal(r.json.approveCommand, null);
    const calls = stub.calls();
    assert.ok(calls.length > 0);
    for (const c of calls) {
      const readOnly = c.args[0] === "--version" || ["plugin validate", "plugin inspect", "plugin list"].includes(c.key);
      assert.ok(readOnly, `非只读调用：${c.args.join(" ")}`);
    }
    const missing = await wayfinderCmd(["setup", "orca", "--json"], { env: cleanEnv({ WAYFINDER_ORCA_CLI: join(tmp, "missing orca", "orca.exe") }, tmp) });
    assert.equal(missing.code, 1);
    assert.equal(missing.json.error.code, "ORCA_CLI_FAILED");
  });
});

describe("旧入口与旧深链回归", () => {
  test("WayfinderGraph.cmd --verify 离线通过；启动器帮助保留旧版全部参数；launcher.ts open 转发到新 CLI", async () => {
    const verify = await runCmd(join(PKG, "WayfinderGraph.cmd"), ["--verify"], { env: cleanEnv({}, tmp), input: "\r\n\r\n" });
    assert.equal(verify.timedOut, false);
    assert.equal(verify.code, 0, verify.stdout + verify.stderr);
    const help = spawnSync(PKG_NODE, [join(PKG, "launcher", "launcher.ts"), "--help"], { encoding: "utf8", windowsHide: true, env: cleanEnv({}, tmp) });
    assert.equal(help.status, 0);
    const headSource = gitOutput("show", `${BEFORE_DESKTOP_OPEN}:launcher/launcher.ts`);
    const headFlags = [...new Set([...headSource.matchAll(/^ {2}(--[a-z][a-z-]*)\s/gm)].map((m) => m[1]))];
    assert.ok(headFlags.length >= 8, `旧版帮助参数解析异常：${headFlags}`);
    for (const flag of headFlags) assert.ok(help.stdout.includes(flag), `旧参数 ${flag} 不再出现在帮助中`);
    const forwarded = spawnSync(PKG_NODE, [join(PKG, "launcher", "launcher.ts"), "open", world.issueUrl("github", "octo-org/hello-world", GH_IID), "--target", "print", "--json", "--data-root", world.dataRoot], {
      encoding: "utf8", windowsHide: true, env: world.env(), timeout: 60_000,
    });
    assert.equal(forwarded.status, 0, forwarded.stderr);
    assert.equal(JSON.parse(forwarded.stdout.trim().split(/\r?\n/).at(-1)).resolution, "direct");
    evidence.checks.push({ case: "legacy-entry", headFlags });
  });

  test("包内 Hub 提供的旧深链：数字项目、dataset=live 已收录映射、未收录选择框不猜同号", async () => {
    const id = world.ids["gh-alice"];
    const base = `http://127.0.0.1:${world.hubPort()}/c/${id}/`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const posts = [];
    context.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname.endsWith("/api/projects")) posts.push(req.url());
    });
    try {
      const page = await context.newPage();
      const title = issueTitle("github", "octo-org/hello-world", GH_IID);
      await page.goto(`${base}?project=3001&view=graph&issue=${GH_IID}`);
      await page.waitForFunction(
        (t) => document.querySelector("#reader")?.hasAttribute("open") && document.querySelector("#readerTitle")?.textContent?.includes(t),
        title,
        { timeout: 20_000 },
      );
      assert.equal(await page.evaluate(() => document.body.dataset.projectId), "3001");

      const live = await context.newPage();
      await live.goto(`${base}?dataset=live&repo=octo-org/hello-world&map=${GH_IID}`);
      await live.waitForFunction(() => document.body.dataset.projectId === "3001" && document.body.dataset.view === "graph", null, { timeout: 20_000 });
      assert.equal(await live.locator("#legacyDialog[open]").count(), 0);

      const unknown = await context.newPage();
      await unknown.goto(`${base}?dataset=live&repo=octo-org/side-repo&map=${GH_IID}`);
      await unknown.waitForSelector("#legacyDialog[open]", { timeout: 20_000 });
      assert.match(await unknown.locator("#legacyBody").textContent(), /octo-org\/side-repo/);
      assert.equal(await unknown.evaluate(() => document.body.dataset.projectId), "");
      assert.equal(posts.length, 0, "旧深链未经确认即加入项目");
      evidence.checks.push({ case: "legacy-links", base });
    } finally {
      await context.close();
    }
  });

  test("草稿与写入屏障：现行套件与变异检查通过", () => {
    const checker = ".agents/skills/verify-remote-write-once/scripts/check.mjs";
    const suites = [
      [process.execPath, ["--test", "acceptance/write-recovery.mjs"]],
      [process.execPath, [checker]],
      [process.execPath, [checker, "--mutants"]],
    ];
    for (const [cmd, args] of suites) {
      const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 300_000, env: cleanEnv({ GRAPH_HUB_PORT: null, NODE_TEST_CONTEXT: null }) });
      assert.equal(r.status, 0, `${args.join(" ")} 失败：\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-2000)}`);
      if (args[0] === "--test") assert.match(r.stdout, /ℹ fail 0/);
      else if (args.includes("--mutants")) assert.match(r.stdout, /mutants: ([1-9]\d*)\/\1 killed/);
      else assert.equal((r.stdout.match(/: PASS /g) ?? []).length, 2);
      evidence.checks.push({ case: "regression", suite: args.join(" "), tail: r.stdout.trim().split(/\r?\n/).slice(-3) });
    }
  });
});

describe("核心目录边界", () => {
  const codeFiles = (dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && CODE_FILE.test(e.name))
      .map((e) => relative(ROOT, join(e.parentPath, e.name)).replaceAll("\\", "/"));
  const usesProcess = (text) => /["'](?:node:)?child_process["']/.test(text);

  test("四个核心目录无宿主导入、无对 launcher / integrations 的反向依赖", () => {
    const offenders = [];
    for (const dir of CORE_DIRS)
      for (const file of codeFiles(dir)) {
        const text = readFileSync(join(ROOT, file), "utf8");
        for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g))
          if (/orca|integrations|(?:^|\/)launcher(?:\/|$)/i.test(m[1])) offenders.push(`${file} → ${m[1]}`);
        if (/\borca\b/i.test(text)) offenders.push(`${file} 引用宿主 orca`);
      }
    assert.deepEqual(offenders, []);
  });

  test("命令执行面不扩大：child_process 使用文件集合与旧版一致，改动行不新增 spawn / exec", () => {
    const now = CORE_DIRS.flatMap(codeFiles).filter((f) => usesProcess(readFileSync(join(ROOT, f), "utf8"))).sort();
    const headList = gitOutput("ls-tree", "-r", "--name-only", BEFORE_DESKTOP_OPEN, "--", ...CORE_DIRS).trim().split(/\r?\n/).filter((f) => CODE_FILE.test(f));
    const head = headList.filter((f) => usesProcess(gitOutput("show", `${BEFORE_DESKTOP_OPEN}:${f}`))).sort();
    assert.deepEqual(now, head);
    const diff = gitOutput("diff", BEFORE_DESKTOP_OPEN, "--unified=0", "--", ...CORE_DIRS);
    const untracked = gitOutput("ls-files", "--others", "--exclude-standard", "--", ...CORE_DIRS).trim().split(/\r?\n/).filter((f) => CODE_FILE.test(f));
    const added = [
      ...diff.split(/\r?\n/).filter((l) => l.startsWith("+") && !l.startsWith("+++")),
      ...untracked.flatMap((f) => readFileSync(join(ROOT, f), "utf8").split(/\r?\n/)),
    ];
    const risky = added.filter((l) => /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(|child_process/.test(l));
    assert.deepEqual(risky, []);
    evidence.checks.push({ case: "boundary", childProcessFiles: now, addedLines: added.length, untracked });
  });
});
