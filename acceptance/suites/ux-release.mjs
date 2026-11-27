// ux-release（M1 AC-004）：预构建 Windows 独立包、原生运行（无 gh/glab）、TS 预构建 web、
// 健康复用、双平台后端并存、未知端口不终止、只停止自身、旧配置兼容与旧快照保留。
import { caseWrap } from "../lib/harness.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { startMockGitHub } from "../lib/mock-github.mjs";
import { PRODUCT_ROOT } from "../lib/product.mjs";
import { writeTestCredential, deleteTestCredential } from "../../server/lib/credentials.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(PRODUCT_ROOT, "..", "..");
// 构建目录固定用 dist-release 下的隔离子目录：共享 dist-release 可能含真实用户 data（不可覆盖/删除）。
const RELEASE_ROOT = join(PRODUCT_ROOT, "dist-release", "acceptance-ux-release");
const STRIPPED_PATH = "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0";
const directoryHash = (dir) => {
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const file = join(current, name);
      if (statSync(file).isDirectory()) walk(file);
      else
        hash
          .update(relative(dir, file).replaceAll("\\", "/"))
          .update("\0")
          .update(readFileSync(file))
          .update("\0");
    }
  };
  walk(dir);
  return hash.digest("hex");
};

function seedBackendConfig(
  dataDir,
  {
    platform = "gitlab",
    baseUrl,
    apiBase,
    adapter = "static-token",
    token,
    host,
    account,
    backendId,
    port = 0,
  },
) {
  mkdirSync(dataDir, { recursive: true });
  const source = { platform, baseUrl };
  if (apiBase) source.apiBase = apiBase;
  const auth =
    adapter === "static-token"
      ? { adapter, token }
      : { adapter, host, ...(account !== undefined ? { account } : {}) };
  writeFileSync(
    join(dataDir, "backend.json"),
    JSON.stringify(
      {
        backendId,
        source,
        auth,
        listen: { host: "127.0.0.1", port },
        sync: { auditBatchSize: 50, fullEvery: 1000 },
      },
      null,
      2,
    ),
    "utf8",
  );
}

function startPackagedBackend(packageDir, dataDir, extraArgs = []) {
  const child = spawn(
    "cmd.exe",
    ["/c", join(packageDir, "WayfinderGraph-Backend.cmd"), dataDir, ...extraArgs],
    {
      cwd: tmpdir(),
      env: { ...process.env, PATH: STRIPPED_PATH },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const stdout = [];
  child.stdout.on("data", (c) => stdout.push(c.toString()));
  child.stderr.on("data", (c) => stdout.push(c.toString()));
  return { child, stdout };
}

function runPackagedLauncher(packageDir, launcherArgs, input = "") {
  return new Promise((resolveRun) => {
    const child = spawn(
      join(packageDir, "runtime", "node.exe"),
      [join(packageDir, "launcher", "launcher.ts"), ...launcherArgs],
      {
        cwd: packageDir,
        env: { ...process.env, PATH: STRIPPED_PATH },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (c) => stdout.push(c.toString("utf8")));
    child.stderr.on("data", (c) => stderr.push(c.toString("utf8")));
    const timer = setTimeout(() => child.kill(), 120000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout: stdout.join(""), stderr: stderr.join("") });
    });
    if (input) for (const line of input.split("\n")) child.stdin.write(`${line}\n`);
    child.stdin.end();
  });
}

async function waitHealthy(getBase, stdout, timeoutMs = 40000) {
  const started = Date.now();
  let base = null;
  while (Date.now() - started < timeoutMs) {
    if (!base) {
      const m = stdout.join("").match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) base = `http://127.0.0.1:${m[1]}`;
    }
    if (base) {
      try {
        const response = await fetch(`${base}/api/health`);
        if (response.ok) return { base, health: await response.json() };
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`packaged backend not healthy; output=${stdout.join("")}`);
}

const api = async (base, path, init) => {
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, json: await response.json().catch(() => null) };
};

export async function run({ run, fixtures, rootDir }) {
  if (process.platform !== "win32") {
    return {
      cases: [
        "native-runtime-without-gh-glab",
        "prebuilt-typescript-web",
        "independent-windows-package",
        "healthy-identity-reuse",
        "two-platform-backends",
        "unknown-port-not-killed",
        "stop-only-owned",
        "legacy-config-link-snapshot",
      ].map((id) => ({ id, status: "FAIL", message: "Windows-only suite" })),
    };
  }
  const mockGitLab = await startMockGitLab(fixtures.datasets);
  const mockGitHub = await startMockGitHub(fixtures.datasets.github);
  const gitlabHostPort = mockGitLab.baseUrl.replace("http://", "");
  const githubHostPort = mockGitHub.baseUrl.replace("http://", "");
  const tag = `rel${Date.now().toString(36).slice(-5)}`;
  const verifyRoot = join(rootDir, `${run.suite}-isolated`);
  if (!verifyRoot.startsWith(resolve(rootDir) + "\\"))
    throw new Error("release verification outside run root");
  const packageDir = join(verifyRoot, "wayfinder-graph-windows");
  const backends = [];
  const createdTargets = [];
  const launcherDataRoots = [];
  const occupier = { child: null, port: 18176 };
  const cases = [];

  const stopRegistryBackends = async (dataRoot) => {
    const registryFile = join(dataRoot, "backends.json");
    if (!existsSync(registryFile)) return;
    for (const entry of JSON.parse(readFileSync(registryFile, "utf8")).backends ?? []) {
      try {
        await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" });
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  };
  const cleanup = async () => {
    try {
      for (const b of backends) {
        if (b.base) await api(b.base, "/api/backend/shutdown", { method: "POST" }).catch(() => {});
        else b.proc?.child?.kill();
      }
      for (const dataRoot of launcherDataRoots) await stopRegistryBackends(dataRoot);
      for (const target of createdTargets) await deleteTestCredential(target).catch(() => {});
      if (occupier.child) occupier.child.kill();
      await new Promise((r) => setTimeout(r, 1200));
      await new Promise((resolveRm) => {
        const attempt = (left) => {
          try {
            rmSync(verifyRoot, { recursive: true, force: true });
            resolveRm();
          } catch (error) {
            if (left > 0) setTimeout(() => attempt(left - 1), 700);
            else resolveRm(); // 目录被已退出进程短暂占用时不让清理吞掉 case 结果
          }
        };
        attempt(4);
      });
    } finally {
      await mockGitLab.stop().catch(() => {});
      await mockGitHub.stop().catch(() => {});
    }
  };

  try {
    cases.push(
      await caseWrap(run, "independent-windows-package", async () => {
        const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "release", "build.mjs")], {
          encoding: "utf8",
          env: { ...process.env, GRAPH_RELEASE_DIR: RELEASE_ROOT },
        });
        if (build.status !== 0) throw new Error(`build failed: ${build.stderr}`);
        const dir = join(RELEASE_ROOT, "wayfinder-graph-windows");
        for (const required of [
          "WayfinderGraph.cmd",
          "WayfinderGraph-Backend.cmd",
          "Stop-WayfinderGraph.cmd",
          "README.md",
          "MANIFEST.json",
          join("runtime", "node.exe"),
          "server",
          "hub",
          "launcher",
          "web",
        ]) {
          if (!existsSync(join(dir, required))) throw new Error(`package missing ${required}`);
        }
        const zipPath = join(RELEASE_ROOT, "wayfinder-graph-windows-x64.zip");
        const zipInfo = { zipPath, sha256: sha(zipPath), bytes: statSync(zipPath).size };
        run.addJson("package-info.json", zipInfo);
        run.addJson("MANIFEST.json", JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8")));
        // 解压到运行根内的独立目录（无主仓/无构建工具/无 gh/glab 依赖）
        rmSync(verifyRoot, { recursive: true, force: true });
        mkdirSync(verifyRoot, { recursive: true });
        cpSync(zipPath, join(verifyRoot, "wayfinder-graph-windows-x64.zip"));
        const extract = spawnSync("tar", ["-xf", "wayfinder-graph-windows-x64.zip"], {
          cwd: verifyRoot,
          encoding: "utf8",
        });
        if (extract.status !== 0) throw new Error(`extract failed: ${extract.stderr}`);
        if (!existsSync(join(packageDir, "WayfinderGraph.cmd")))
          throw new Error("extracted package incomplete");
        // 包内文件不引用主仓绝对路径
        const offenders = [];
        const walk = (dir) => {
          for (const name of readdirSync(dir)) {
            const file = join(dir, name);
            if (statSync(file).isDirectory()) walk(file);
            else if (/\.(mjs|js|cmd|json|html|css|md|ps1)$/.test(name)) {
              const text = readFileSync(file, "utf8");
              if (/G:[\\/]+GIT|AI_WorkFlow[\\/]aes-agent-manual/.test(text)) offenders.push(file);
            }
          }
        };
        walk(packageDir);
        if (offenders.length)
          throw new Error(`package references main repo: ${offenders.join(", ")}`);
        run.assert(
          "independent-windows-package",
          "包清单锁定全部文件 hash",
          JSON.parse(readFileSync(join(packageDir, "MANIFEST.json"), "utf8")).files.length >= 20,
        );
        return { files: statSync(zipPath).size, zipSha256: zipInfo.sha256 };
      }),
    );

    cases.push(
      await caseWrap(run, "native-runtime-without-gh-glab", async () => {
        if (!existsSync(packageDir)) throw new Error("package not extracted");
        // Windows 原生凭据 + 包内 runtime + PATH 无 glab/gh/主仓 Node
        const target = `glab:${gitlabHostPort}:token:${tag}-native`;
        const written = await writeTestCredential(target, "token-reviewer-fixed", "");
        if (!written.ok) throw new Error("test credential write failed");
        createdTargets.push(target);
        const dataDir = join(packageDir, "data-native");
        seedBackendConfig(dataDir, {
          platform: "gitlab",
          baseUrl: mockGitLab.baseUrl,
          apiBase: `${mockGitLab.baseUrl}/api/v4/`,
          adapter: "windows-glab",
          host: gitlabHostPort,
          account: `${tag}-native`,
          backendId: "release-native",
          port: 0,
        });
        const proc = startPackagedBackend(packageDir, dataDir);
        backends.push({ name: "native", proc, dataDir });
        const { base, health } = await waitHealthy(null, proc.stdout);
        backends[backends.length - 1].base = base;
        const info = (await api(base, "/api/backend")).json;
        run.assert(
          "native-runtime-without-gh-glab",
          "无 glab.exe/gh.exe 时凭原生 Windows 凭据认证就绪",
          info.auth?.status === "ready" && info.auth?.provider === "windows-glab",
        );
        run.assert(
          "native-runtime-without-gh-glab",
          "包内 runtime 进程健康（pid 可对账）",
          Number.isInteger(health?.pid),
        );
        // 包内不包含 gh/glab 可执行
        const executables = [];
        const walk = (dir) => {
          for (const name of readdirSync(dir)) {
            const file = join(dir, name);
            if (statSync(file).isDirectory()) walk(file);
            else if (/^(gh|glab)(\.exe)?$/i.test(name)) executables.push(file);
          }
        };
        walk(packageDir);
        run.assert(
          "native-runtime-without-gh-glab",
          "包不捆绑 gh/glab 可执行文件",
          executables.length === 0,
        );
        // 原生读取真实工作：加入项目并同步（mock GitLab 数据可读）
        const add = await api(base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/alpha` }),
        });
        run.assert(
          "native-runtime-without-gh-glab",
          "原生凭据下业务读取可用",
          add.status === 200 && add.json.project?.path === "team/alpha",
        );
        run.addProcessLog("native-backend.log", proc.stdout);
        return { pid: health.pid, provider: info.auth.provider };
      }),
    );

    cases.push(
      await caseWrap(run, "prebuilt-typescript-web", async () => {
        const webDir = join(packageDir, "web");
        for (const required of ["index.html", "styles.css", "app.js"]) {
          if (!existsSync(join(webDir, required)))
            throw new Error(`web 预构建产物缺失 ${required}`);
        }
        const listing = readdirSync(webDir);
        run.assert(
          "prebuilt-typescript-web",
          "web 目录无 TS 源（仅预构建产物）",
          !listing.some((n) => n.endsWith(".ts")),
        );
        run.assert(
          "prebuilt-typescript-web",
          "包内无 node_modules / 构建链",
          !listing.includes("node_modules") && !listing.includes("tsconfig.json"),
        );
        const manifest = JSON.parse(readFileSync(join(packageDir, "MANIFEST.json"), "utf8"));
        run.assert(
          "prebuilt-typescript-web",
          "MANIFEST.webBuildHash 与包内 web 实际 hash 一致",
          /^[a-f0-9]{64}$/.test(manifest.webBuildHash ?? "") &&
            manifest.webBuildHash === directoryHash(webDir),
        );
        // index.html 引用构建产物（app.js），不引用 .mjs/.ts
        const html = readFileSync(join(webDir, "index.html"), "utf8");
        run.assert(
          "prebuilt-typescript-web",
          "入口加载预构建 app.js",
          /src="\.[/\\]app\.js"/.test(html) && !/\.ts"/.test(html),
        );
        // server 零外部 import；web 纯静态
        const offenders = [];
        const walk = (dir) => {
          for (const name of readdirSync(dir)) {
            const file = join(dir, name);
            if (statSync(file).isDirectory()) walk(file);
            else if (name.endsWith(".mjs") || name.endsWith(".js") || name.endsWith(".ts")) {
              const text = readFileSync(file, "utf8");
              for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
                const spec = m[1];
                if (!spec.startsWith(".") && !spec.startsWith("./") && !spec.startsWith("node:"))
                  offenders.push(`${relative(packageDir, file)}: ${spec}`);
              }
            }
          }
        };
        walk(join(packageDir, "server"));
        walk(join(packageDir, "launcher"));
        if (offenders.length)
          throw new Error(`external imports: ${offenders.slice(0, 5).join("; ")}`);
        return { webFiles: listing.sort(), webBuildHash: manifest.webBuildHash };
      }),
    );

    cases.push(
      await caseWrap(run, "healthy-identity-reuse", async () => {
        if (!backends[0]?.base) throw new Error("native backend missing (previous case failed)");
        const target = `glab:${gitlabHostPort}:token:${tag}-native`;
        const dataRoot = join(packageDir, "data");
        launcherDataRoots.push(dataRoot);
        const first = await runPackagedLauncher(
          packageDir,
          ["--data-root", dataRoot, "--no-open", "--slot-prefix", `${target}`, "--pick"],
          "\n",
        );
        run.assert(
          "healthy-identity-reuse",
          "首次启动（包内 launcher + 原生凭据）成功",
          first.code === 0 && /服务已就绪/.test(first.stdout),
          `code=${first.code} stdout=${first.stdout.slice(0, 280)}`,
        );
        const registry1 = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"))
          .backends[0];
        const second = await runPackagedLauncher(
          packageDir,
          ["--data-root", dataRoot, "--no-open", "--slot-prefix", `${target}`, "--pick"],
          "\n",
        );
        run.assert(
          "healthy-identity-reuse",
          "再次启动复用健康后端（同 pid/端口，不重问）",
          second.code === 0 && /复用健康后端/.test(second.stdout),
          `code=${second.code} stdout=${second.stdout.slice(0, 280)} stderr=${second.stderr.slice(0, 280)}`,
        );
        const registry2 = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"))
          .backends[0];
        run.assert(
          "healthy-identity-reuse",
          "复用保持身份与端口",
          registry2.pid === registry1.pid &&
            registry2.port === registry1.port &&
            registry2.identityUsername === registry1.identityUsername,
        );
        const health = await fetch(`http://127.0.0.1:${registry1.port}/api/health`).then((r) =>
          r.json(),
        );
        run.assert(
          "healthy-identity-reuse",
          "复用后端仍健康且为同一进程",
          health.pid === registry1.pid,
        );
        run.addProcessLog("reuse-first.log", [first.stdout]);
        run.addProcessLog("reuse-second.log", [second.stdout]);
        await stopRegistryBackends(dataRoot);
        return { pid: registry1.pid, port: registry1.port };
      }),
    );

    cases.push(
      await caseWrap(run, "two-platform-backends", async () => {
        // GitLab 原生凭据后端 + GitHub static 后端（受控 mock），双平台并存、端口/数据隔离。
        if (!backends[0]?.base) throw new Error("gitlab backend missing");
        const dataDirB = join(packageDir, "data-github");
        seedBackendConfig(dataDirB, {
          platform: "github",
          baseUrl: `http://${githubHostPort}`,
          apiBase: `${mockGitHub.baseUrl}/`,
          adapter: "static-token",
          token: "token-developer-fixed",
          backendId: "release-github",
          port: 0,
        });
        const procB = startPackagedBackend(packageDir, dataDirB);
        backends.push({ name: "github", proc: procB, dataDir: dataDirB });
        const { base: baseB } = await waitHealthy(null, procB.stdout);
        backends[backends.length - 1].base = baseB;
        const infoA = (await api(backends[0].base, "/api/backend")).json;
        const infoB = (await api(baseB, "/api/backend")).json;
        run.assert(
          "two-platform-backends",
          "两后端平台不同（gitlab / github）",
          infoA.source?.platform === "gitlab" && infoB.source?.platform === "github",
        );
        run.assert(
          "two-platform-backends",
          "端口独立",
          new URL(backends[0].base).port !== new URL(baseB).port,
        );
        // 同名项目路径在各平台语义独立：gitlab team/alpha vs github studio/agent-tools
        const addA = await api(backends[0].base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mockGitLab.baseUrl}/team/alpha` }),
        });
        const addB = await api(baseB, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: "studio/agent-tools" }),
        });
        run.assert(
          "two-platform-backends",
          "各平台各自加入项目并读取",
          addA.status === 200 && addB.status === 200,
        );
        // GitHub 地址发给 GitLab 后端被拒（不跨平台转发）
        const cross = await api(backends[0].base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `http://${githubHostPort}/studio/agent-tools` }),
        });
        run.assert(
          "two-platform-backends",
          "跨平台地址被明确拒绝（不猜、不转发）",
          cross.status !== 200 && cross.json?.error?.code === "INVALID_PROJECT_ADDRESS",
        );
        run.addJson("two-platform.json", {
          a: { platform: infoA.source.platform, port: new URL(backends[0].base).port },
          b: { platform: infoB.source.platform, port: new URL(baseB).port },
        });
        return { a: infoA.source.platform, b: infoB.source.platform };
      }),
    );

    cases.push(
      await caseWrap(run, "unknown-port-not-killed", async () => {
        // 无关进程占用固定端口：后端明确冲突退出，不终止该进程。
        const occupierServer = spawn(
          process.execPath,
          [
            "-e",
            "require('http').createServer((q,s)=>{s.end('occupier')}).listen(" +
              occupier.port +
              ", '127.0.0.1', ()=>console.log('ok'))",
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        occupier.child = occupierServer;
        await new Promise((r) => setTimeout(r, 800));
        const before = await fetch(`http://127.0.0.1:${occupier.port}/`)
          .then((r) => r.text())
          .catch(() => null);
        run.assert("unknown-port-not-killed", "占位进程在测试前健康", before === "occupier");
        const dataDir = join(packageDir, "data-conflict");
        seedBackendConfig(dataDir, {
          platform: "gitlab",
          baseUrl: mockGitLab.baseUrl,
          apiBase: `${mockGitLab.baseUrl}/api/v4/`,
          adapter: "static-token",
          token: "token-reviewer-fixed",
          backendId: "release-conflict",
          port: occupier.port,
        });
        const proc = startPackagedBackend(packageDir, dataDir, ["--port", String(occupier.port)]);
        backends.push({ name: "conflict", proc, dataDir });
        // 等后端因端口冲突退出
        const exited = await new Promise((resolveExit) => {
          const timer = setTimeout(() => resolveExit(false), 20000);
          proc.child.on("exit", () => {
            clearTimeout(timer);
            resolveExit(true);
          });
        });
        run.assert("unknown-port-not-killed", "端口被占时后端明确退出（不占用、不共存）", exited);
        const after = await fetch(`http://127.0.0.1:${occupier.port}/`)
          .then((r) => r.text())
          .catch(() => null);
        run.assert("unknown-port-not-killed", "未知进程未被终止（仍响应）", after === "occupier");
        run.addProcessLog("port-conflict-backend.log", proc.stdout);
        return { occupierPort: occupier.port, backendExited: exited };
      }),
    );

    cases.push(
      await caseWrap(run, "stop-only-owned", async () => {
        if (
          backends.length < 2 ||
          !backends[0].base ||
          !backends.find((b) => b.name === "github")?.base
        )
          throw new Error("two backends required");
        const githubBackend = backends.find((b) => b.name === "github");
        const diagA = (await api(backends[0].base, "/api/diagnostics")).json;
        const stop = spawnSync(
          "cmd.exe",
          ["/c", join(packageDir, "Stop-WayfinderGraph.cmd"), String(diagA.port)],
          { encoding: "utf8", timeout: 30000 },
        );
        let aGone = false;
        for (let i = 0; i < 40 && !aGone; i += 1) {
          await new Promise((r) => setTimeout(r, 250));
          aGone =
            (await api(backends[0].base, "/api/health").catch(() => ({ status: 0 }))).status !==
            200;
        }
        run.assert("stop-only-owned", "Stop 只停止指定后端", aGone);
        const bHealth = await api(githubBackend.base, "/api/health");
        run.assert("stop-only-owned", "另一后端不受影响", bHealth.status === 200);
        const bInfo = (await api(githubBackend.base, "/api/backend")).json;
        run.assert("stop-only-owned", "存活后端身份未变", bInfo.identity?.username === "developer");
        run.addJson("stop-evidence.json", {
          stopped: { backendId: diagA.config?.backendId, pid: diagA.pid, port: diagA.port },
          survivor: { backendId: bInfo.backendId, port: bInfo.listen.port },
        });
        backends[0].base = null;
        return { stoppedPort: diagA.port, survivorPort: bInfo.listen.port };
      }),
    );

    cases.push(
      await caseWrap(run, "legacy-config-link-snapshot", async () => {
        // ① 旧 auth.adapter=glab 配置可读：无 glab.exe 时给 AUTH_ADAPTER_MISSING（不崩、不静默换绑）
        const legacyDir = join(packageDir, "data-legacy");
        seedBackendConfig(legacyDir, {
          platform: "gitlab",
          baseUrl: mockGitLab.baseUrl,
          apiBase: `${mockGitLab.baseUrl}/api/v4/`,
          adapter: "glab",
          host: gitlabHostPort,
          backendId: "release-legacy",
          port: 0,
        });
        const proc = startPackagedBackend(packageDir, legacyDir);
        backends.push({ name: "legacy", proc, dataDir: legacyDir });
        const { base } = await waitHealthy(null, proc.stdout);
        backends[backends.length - 1].base = base;
        const info = (await api(base, "/api/backend")).json;
        run.assert(
          "legacy-config-link-snapshot",
          "旧 glab CLI 配置可读且错误分类明确（无 CLI → AUTH_ADAPTER_MISSING）",
          info.auth?.status === "error" && info.auth?.error?.code === "AUTH_ADAPTER_MISSING",
        );
        // ② 迁移到原生适配器后重启同数据目录，重验身份成功（expectedIdentity 写回）
        await api(base, "/api/backend/shutdown", { method: "POST" }).catch(() => {});
        await new Promise((r) => setTimeout(r, 600));
        const configPath = join(legacyDir, "backend.json");
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        config.auth = { adapter: "windows-glab", host: gitlabHostPort, account: `${tag}-native` };
        writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
        const proc2 = startPackagedBackend(packageDir, legacyDir);
        backends.push({ name: "legacy-native", proc: proc2, dataDir: legacyDir });
        const migrated = await waitHealthy(null, proc2.stdout);
        backends[backends.length - 1].base = migrated.base;
        const recheck = await api(migrated.base, "/api/auth/check", { method: "POST", body: "{}" });
        run.assert(
          "legacy-config-link-snapshot",
          "切原生适配器后重验身份成功",
          recheck.json?.auth?.status === "ready" && recheck.json?.identity?.username === "reviewer",
        );
        const persisted = JSON.parse(readFileSync(configPath, "utf8"));
        run.assert(
          "legacy-config-link-snapshot",
          "expectedIdentity 写回配置（后续身份护栏）",
          persisted.auth?.expectedIdentity?.username === "reviewer",
        );
        const legacyBase = migrated.base;
        // ③ 旧记录非成员不删除，仅限制读取
        const projectsFile = join(legacyDir, "projects.json");
        writeFileSync(
          projectsFile,
          JSON.stringify(
            [
              {
                id: 105,
                path: "team/forbidden",
                name: "受限项目",
                webUrl: `${mockGitLab.baseUrl}/team/forbidden`,
                platform: "gitlab",
                membership: false,
                issueAccess: "unavailable-or-unknown",
                addedAt: "2025-01-01T00:00:00Z",
              },
            ],
            null,
            2,
          ),
          "utf8",
        );
        await api(legacyBase, "/api/backend/shutdown", { method: "POST" }).catch(() => {});
        await new Promise((r) => setTimeout(r, 600));
        await fetch(`${mockGitLab.baseUrl}/__control/setMembership`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ project: 105, user: "reviewer", member: false }),
        });
        const proc3 = startPackagedBackend(packageDir, legacyDir);
        backends.push({ name: "legacy-record", proc: proc3, dataDir: legacyDir });
        const withRecord = await waitHealthy(null, proc3.stdout);
        backends[backends.length - 1].base = withRecord.base;
        const denied = await api(withRecord.base, "/api/project-selection", {
          method: "POST",
          body: JSON.stringify({ projectId: "105" }),
        });
        run.assert(
          "legacy-config-link-snapshot",
          "非成员旧记录保留但读取被限制（PROJECT_NOT_MEMBER）",
          denied.status === 403 && denied.json?.error?.code === "PROJECT_NOT_MEMBER",
          JSON.stringify(denied.json).slice(0, 200),
        );
        await fetch(`${mockGitLab.baseUrl}/__control/setMembership`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ project: 105, user: "reviewer", member: true }),
        });
        const stillThere = (await api(withRecord.base, "/api/projects")).json.projects;
        run.assert(
          "legacy-config-link-snapshot",
          "旧记录未被删除",
          stillThere.some((p) => String(p.id) === "105" && p.membership === false),
        );
        run.addProcessLog("legacy-backend.log", proc.stdout);
        return { legacyCode: info.auth.error.code, migrated: recheck.json.auth.status };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
