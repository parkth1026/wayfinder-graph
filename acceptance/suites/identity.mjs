// AC-001 identity：产品身份在全部对外标识符上一致，数据跟身份走。
// 第二个发行包后配置与缓存仍在；换版本时接管同身份的旧后端（僵死则报 PID 不强杀）；两个凭据槽只产生一份缓存；
// 数据根不可写明确报错；新数据根为空时给出 D-05 首启提示；双击入口转发参数（--import-from / --diagnose）；
// 旧包导入的登记不参与复用；上次身份失效回落到选择器并说明是谁失效；package.json / MANIFEST / diagnostics 三处版本逐字一致。
import { caseWrap } from "../lib/harness.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import {
  writeTestCredential,
  deleteTestCredential,
  listCredentialSlots,
} from "../../server/lib/credentials.ts";
import { pidAlive } from "../../server/lib/runtime.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";

const LAUNCHER = join(PRODUCT_ROOT, "launcher", "launcher.ts");
const STRIPPED_PATH = "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0";
const RELEASE_DIR = join(PRODUCT_ROOT, "dist-release", "acceptance-identity");
const PACKAGE_DIR = join(RELEASE_DIR, "wayfinder-graph-windows");

function runLauncher(
  launcherArgs,
  { input = "", timeoutMs = 90000, launcher = LAUNCHER, env = {} } = {},
) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [launcher, ...launcherArgs], {
      cwd: process.cwd(),
      env: { ...process.env, PATH: STRIPPED_PATH, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    child.stdout.on("data", (c) => stdout.push(c.toString("utf8")));
    child.stderr.on("data", (c) => stdout.push(c.toString("utf8")));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout: stdout.join("") });
    });
    if (input) for (const line of input.split("\n")) child.stdin.write(`${line}\n`);
    child.stdin.end();
  });
}

/** 复制产品主体到独立目录，模拟「第二个发行包」（不带 node_modules / dist-release / data）。 */
function copyPackageTo(dir, { version } = {}) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of [
    "server",
    "hub",
    "launcher",
    "shared",
    "web",
    "release",
    "package.json",
    "tsconfig.json",
    "tsconfig.typecheck.json",
  ]) {
    const src = join(PRODUCT_ROOT, name);
    if (existsSync(src)) cpSync(src, join(dir, name), { recursive: true });
  }
  if (version) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    pkg.version = version;
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2), "utf8");
  }
}

function readRegistry(dataRoot) {
  try {
    return JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
  } catch {
    return { backends: [] };
  }
}

async function stopRegistryBackends(dataRoot) {
  for (const entry of readRegistry(dataRoot).backends ?? []) {
    try {
      await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" });
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 700));
}

function ensureRelease() {
  const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "release", "build.mjs")], {
    encoding: "utf8",
    env: { ...process.env, GRAPH_RELEASE_DIR: RELEASE_DIR },
    timeout: 300000,
  });
  if (build.status !== 0)
    throw new Error(`隔离发行构建失败：${(build.stderr || build.stdout || "").slice(0, 400)}`);
}

function runCmd(cmdFile, cmdArgs, env) {
  // 真实双击入口：cmd.exe 执行 .cmd，stdin 关闭让结尾的 pause 立即返回。
  const line = `"${cmdFile}" ${cmdArgs.map((a) => `"${a}"`).join(" ")}`;
  return spawnSync("cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    input: "\r\n",
    timeout: 120000,
    windowsVerbatimArguments: true,
  });
}

export async function run({ run, fixtures, rootDir }) {
  if (process.platform !== "win32")
    return { cases: [{ id: "windows-only", status: "FAIL", message: "Windows-only suite" }] };
  const mock = await startMockGitLab(fixtures.datasets);
  const verifyRoot = resolve(rootDir, `${run.suite}-isolated`);
  rmSync(verifyRoot, { recursive: true, force: true });
  mkdirSync(verifyRoot, { recursive: true });
  const dataRoot = join(verifyRoot, "data-root");
  const hostPort = mock.baseUrl.replace("http://", "");
  const tag = `id${Date.now().toString(36).slice(-5)}`;
  const created = [];
  const cases = [];
  const extraChildren = [];
  const extraBackends = [];
  const roots = [dataRoot];
  const cleanup = async () => {
    for (const root of roots) await stopRegistryBackends(root).catch(() => {});
    for (const b of extraBackends) await b.stop().catch(() => {});
    for (const child of extraChildren) if (child.exitCode == null) child.kill();
    for (const target of created) await deleteTestCredential(target).catch(() => {});
    await mock.stop().catch(() => {});
  };

  try {
    const target = `glab:${hostPort}:token:${tag}-main`;
    await writeTestCredential(target, "token-reviewer-fixed", "");
    created.push(target);

    cases.push(
      await caseWrap(run, "second-package-keeps-data", async () => {
        const first = await runLauncher([
          "--data-root",
          dataRoot,
          "--no-open",
          "--slot-prefix",
          target,
          "--candidate",
          "1",
        ]);
        if (first.code !== 0 || !/后端就绪/.test(first.stdout))
          throw new Error(`first launch failed: ${first.stdout.slice(0, 400)}`);
        const entryA = readRegistry(dataRoot).backends[0];
        const apiA = async (path, init) => {
          const r = await fetch(`http://127.0.0.1:${entryA.port}${path}`, init);
          return { status: r.status, json: await r.json().catch(() => null) };
        };
        await apiA("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
        });
        await apiA("/api/projects/101/sync", { method: "POST", body: "{}" });
        const identityDir = entryA.dataDir;
        if (!existsSync(join(identityDir, "snapshots", "101.json")))
          throw new Error("snapshot not persisted in identity dir");
        await stopRegistryBackends(dataRoot);
        const packageB = join(verifyRoot, "package-b");
        copyPackageTo(packageB);
        // 新默认路径起 hub（界面内接管）；此处验证控制台兜底 --pick 的跨包接管（K11 语义不变）。
        const runB = await runLauncher(
          ["--data-root", dataRoot, "--no-open", "--slot-prefix", target, "--pick"],
          { launcher: join(packageB, "launcher", "launcher.ts"), input: "\n" },
        );
        if (runB.code !== 0)
          throw new Error(`package B launch failed: ${runB.stdout.slice(0, 400)}`);
        if (!existsSync(join(identityDir, "snapshots", "101.json")))
          throw new Error("snapshot lost after second package");
        const entryB = readRegistry(dataRoot).backends.find((b) => b.dataDir === identityDir);
        if (!entryB || entryB.packageDir !== packageB)
          throw new Error(`identity dir not taken by package B: ${JSON.stringify(entryB)}`);
        const projects = await (await fetch(`http://127.0.0.1:${entryB.port}/api/projects`)).json();
        if (!projects.projects.some((p) => String(p.id) === "101" && p.snapshot?.lastSuccessAt))
          throw new Error("project config/cache lost in package B");
        await stopRegistryBackends(dataRoot);
        return { identityDir: identityDir.slice(dataRoot.length), packageDirB: entryB.packageDir };
      }),
    );

    cases.push(
      await caseWrap(run, "version-takeover-and-zombie", async () => {
        // D4：同身份后端在跑、本包版本不同 → 请求让位并接管同一数据目录；同包同版本 → 复用。
        const root = join(verifyRoot, "takeover-root");
        roots.push(root);
        const a = await runLauncher([
          "--data-root",
          root,
          "--no-open",
          "--slot-prefix",
          target,
          "--candidate",
          "1",
        ]);
        if (a.code !== 0) throw new Error(`launch A failed: ${a.stdout.slice(0, 300)}`);
        const entryA = readRegistry(root).backends[0];
        const reuse = await runLauncher(
          ["--data-root", root, "--no-open", "--slot-prefix", target, "--pick"],
          { input: "\n" },
        );
        if (!/复用健康后端/.test(reuse.stdout))
          throw new Error(`同包同版本未复用：${reuse.stdout.slice(0, 300)}`);
        const packageNew = join(verifyRoot, "package-new-version");
        copyPackageTo(packageNew, { version: "1.2.99-takeover" });
        const b = await runLauncher(
          ["--data-root", root, "--no-open", "--slot-prefix", target, "--pick"],
          {
            launcher: join(packageNew, "launcher", "launcher.ts"),
            input: "\n",
          },
        );
        if (b.code !== 0 || !/已让位/.test(b.stdout))
          throw new Error(`版本接管失败：${b.stdout.slice(0, 400)}`);
        await new Promise((r) => setTimeout(r, 300));
        if (pidAlive(entryA.pid)) throw new Error("旧版本后端未让位");
        const entryB = readRegistry(root).backends.find((e) => e.dataDir === entryA.dataDir);
        if (
          !entryB ||
          entryB.productVersion !== "1.2.99-takeover" ||
          entryB.packageDir !== packageNew
        )
          throw new Error(`接管后登记不对：${JSON.stringify(entryB)}`);
        await stopRegistryBackends(root);

        // D9：同身份目录上登记着一个活着但不让位的进程 → 等 3s 报 PID 与端口，不强杀。
        const zombie = spawn(
          process.execPath,
          [
            "-e",
            "const h=require('http');const s=h.createServer((q,r)=>{if(q.url==='/api/health'){r.setHeader('content-type','application/json');r.end(JSON.stringify({ok:true,pid:process.pid}))}else{/* 不响应让位 */}});s.listen(0,'127.0.0.1',()=>console.log(s.address().port))",
          ],
          { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
        );
        extraChildren.push(zombie);
        const zombiePort = await new Promise((r) =>
          zombie.stdout.once("data", (c) => r(Number(String(c).trim()))),
        );
        const registry = readRegistry(root);
        registry.backends = [
          {
            ...entryB,
            pid: zombie.pid,
            port: zombiePort,
            productVersion: "0.9.0",
            packageDir: join(verifyRoot, "old-somewhere"),
          },
        ];
        writeFileSync(join(root, "backends.json"), JSON.stringify(registry, null, 2), "utf8");
        const started = Date.now();
        const z = await runLauncher(
          ["--data-root", root, "--no-open", "--slot-prefix", target, "--pick"],
          { input: "\n" },
        );
        const waited = Date.now() - started;
        if (z.code !== 1) throw new Error(`僵死处置退出码 ${z.code}：${z.stdout.slice(0, 300)}`);
        if (
          !z.stdout.includes(`pid ${zombie.pid}`) ||
          !z.stdout.includes(`port ${zombiePort}`) ||
          !/taskkill \/PID/.test(z.stdout)
        )
          throw new Error(`僵死报错缺 PID/端口/处置：${z.stdout.slice(0, 400)}`);
        if (waited < 3000) throw new Error(`没有等待让位就报错（${waited}ms）`);
        if (zombie.exitCode != null) throw new Error("启动器杀掉了不属于它的进程");
        zombie.kill();
        return { takeoverVersion: entryB.productVersion, zombieWaitedMs: waited };
      }),
    );

    cases.push(
      await caseWrap(run, "two-slots-one-cache", async () => {
        // D3：同一身份（同 token）两个凭据槽 → 同一个 identities/<platform>-<host>-<identityId> 目录。
        // 两次启动之间停掉后端：第二个槽必须自己算出同一个目录，而不是靠复用在跑的后端碰巧对上。
        const target2 = `glab:${hostPort}:token:${tag}-alt`;
        await writeTestCredential(target2, "token-reviewer-fixed", "");
        created.push(target2);
        const root1 = join(verifyRoot, "slots-root");
        roots.push(root1);
        const first = await runLauncher([
          "--data-root",
          root1,
          "--no-open",
          "--slot-prefix",
          target,
          "--candidate",
          "1",
        ]);
        if (first.code !== 0) throw new Error("slot1 launch failed");
        await stopRegistryBackends(root1);
        const second = await runLauncher([
          "--data-root",
          root1,
          "--no-open",
          "--slot-prefix",
          target2,
          "--candidate",
          "1",
        ]);
        if (second.code !== 0)
          throw new Error(`slot2 launch failed: ${second.stdout.slice(0, 300)}`);
        if (/复用健康后端/.test(second.stdout))
          throw new Error("第二个槽走了复用路径，没有验证目录键");
        const dirs = readdirSync(join(root1, "identities"));
        if (dirs.length !== 1) throw new Error(`identity dirs: ${dirs.join(",")} (expected 1)`);
        if (!dirs[0].endsWith("-1")) throw new Error(`dir not keyed by identityId: ${dirs[0]}`);
        const entries = readRegistry(root1).backends;
        if (entries.length !== 1 || entries[0].account !== `${tag}-alt`)
          throw new Error(`registry: ${JSON.stringify(entries)}`);
        await stopRegistryBackends(root1);
        return { identityDirs: dirs };
      }),
    );

    cases.push(
      await caseWrap(run, "auth-failure-falls-back-to-picker", async () => {
        // G4（新承载面）：hub 启动连接后凭据失效 → 终态 auth-failed，说明是谁失效、给 glab 命令，
        // 不静默换身份，也不留下半启动的后端（hub 关掉刚起的后端并摘牌）。控制台兜底 --pick 语义不变。
        const gone = `glab:${hostPort}:token:${tag}-gone`;
        await writeTestCredential(gone, "token-reviewer-fixed", "");
        const root = join(verifyRoot, "g4-root");
        roots.push(root);
        const launch = await runLauncher(["--data-root", root, "--no-open"], {
          env: { GRAPH_HUB_PORT: "0" },
        });
        if (launch.code !== 0) throw new Error(`hub 启动失败：${launch.stdout.slice(0, 300)}`);
        const portMatch = launch.stdout.match(/127\.0\.0\.1:(\d+)/);
        const hubPort = Number(portMatch?.[1] ?? 0);
        if (!hubPort) throw new Error(`未取到 hub 端口：${launch.stdout.slice(0, 300)}`);
        const hubApi = async (path, init) => {
          const r = await fetch(`http://127.0.0.1:${hubPort}${path}`, {
            ...init,
            headers: { "content-type": "application/json", ...init?.headers },
          });
          return { status: r.status, json: await r.json().catch(() => null) };
        };
        try {
          const register = await hubApi("/api/hub/connections", {
            method: "POST",
            body: JSON.stringify({ origin: mock.baseUrl, slotTarget: gone }),
          });
          if (register.status !== 200)
            throw new Error(`register: ${JSON.stringify(register.json).slice(0, 200)}`);
          const connectionId = register.json.connectionId;
          for (let i = 0; i < 150; i += 1) {
            const st = await hubApi(
              `/api/hub/connections/${encodeURIComponent(connectionId)}/status`,
            );
            if (
              ["ready", "auth-failed", "takeover-refused", "start-failed"].includes(st.json?.status)
            )
              break;
            await new Promise((r) => setTimeout(r, 200));
          }
          // 凭据此刻有效：连接 ready。停掉后端、删除凭据，再走 start → 应得 auth-failed 终态。
          const ready = await hubApi(
            `/api/hub/connections/${encodeURIComponent(connectionId)}/status`,
          );
          if (ready.json?.status !== "ready")
            throw new Error(`前置未就绪：${JSON.stringify(ready.json).slice(0, 200)}`);
          // 停后端并真等 PID 消亡：否则 hub 的复用路径（A2）会在退出滞后窗口直接回 ready。
          for (const entry of readRegistry(root).backends ?? []) {
            await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, {
              method: "POST",
            }).catch(() => {});
            for (let i = 0; i < 150 && pidAlive(entry.pid); i += 1)
              await new Promise((r) => setTimeout(r, 30));
          }
          await deleteTestCredential(gone);
          // 凭据删除偶发滞后：复核槽位确已消失，未消失则重删（防伪 ready 终态）。
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const slots = await listCredentialSlots();
            const stillThere = slots.ok && slots.slots.some((slot) => slot.target === gone);
            if (!stillThere) break;
            await new Promise((r) => setTimeout(r, 400));
            await deleteTestCredential(gone);
          }
          const restart = await hubApi("/api/hub/connections/start", {
            method: "POST",
            body: JSON.stringify({ connectionId }),
          });
          if (restart.status !== 200)
            throw new Error(`restart: ${JSON.stringify(restart.json).slice(0, 200)}`);
          let terminal = null;
          for (let i = 0; i < 150; i += 1) {
            const st = await hubApi(
              `/api/hub/connections/${encodeURIComponent(connectionId)}/status`,
            );
            if (
              ["auth-failed", "takeover-refused", "start-failed", "ready"].includes(st.json?.status)
            ) {
              terminal = st.json;
              break;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
          if (terminal?.status !== "auth-failed")
            throw new Error(`终态非 auth-failed：${JSON.stringify(terminal).slice(0, 300)}`);
          // 失效说明的可接受口径：凭据失效/不在本机/账号槽已不存在（同实例其它槽仍在时）。
          if (!/失效|不在本机|rejected|账号槽/i.test(terminal.error?.message ?? ""))
            throw new Error(`G4 未说明失效原因：${terminal.error?.message}`);
          if (!/glab auth login --hostname/.test(terminal.error?.action?.label ?? ""))
            throw new Error("缺外部处置命令");
          await new Promise((r) => setTimeout(r, 800));
          const leftovers = readRegistry(root).backends.filter((e) => pidAlive(e.pid));
          if (leftovers.length) throw new Error(`留下了半启动的后端：${JSON.stringify(leftovers)}`);
          run.addJson("g4-hub-terminal.json", terminal);
          return { authFailed: true, action: terminal.error.action.label };
        } finally {
          await hubApi("/api/hub/shutdown", { method: "POST" }).catch(() => {});
          await new Promise((r) => setTimeout(r, 600));
          await stopRegistryBackends(root);
        }
      }),
    );

    cases.push(
      await caseWrap(run, "unwritable-root-errors", async () => {
        const blocker = join(verifyRoot, "blocker-file");
        writeFileSync(blocker, "not a dir", "utf8");
        const result = await runLauncher(["--data-root", join(blocker, "sub"), "--no-open"]);
        if (result.code !== 1) throw new Error(`exit code ${result.code} (expected 1)`);
        if (!/无法写入数据目录/.test(result.stdout)) throw new Error("missing explicit error");
        if (!/--data-root/.test(result.stdout)) throw new Error("missing --data-root guidance");
        return { code: result.code };
      }),
    );

    cases.push(
      await caseWrap(run, "first-start-hint", async () => {
        const freshRoot = join(verifyRoot, "fresh-root");
        // 隔离：钉临时 hub 端口并在结束后回收——避免默认端口的 hub 存活污染后续用例的复用探测。
        const result = await runLauncher(
          ["--data-root", freshRoot, "--no-open", "--slot-prefix", `glab:no-such-${tag}.test:`],
          { input: "esc", env: { GRAPH_HUB_PORT: "0" } },
        );
        try {
          const hubRuntime = JSON.parse(
            readFileSync(join(freshRoot, "runtime", "hub.json"), "utf8"),
          );
          await fetch(`http://127.0.0.1:${hubRuntime.port}/api/hub/shutdown`, {
            method: "POST",
          }).catch(() => {});
        } catch {}
        if (!/首次运行/.test(result.stdout)) throw new Error("first-run hint missing");
        if (!/旧发行包的 data\\/.test(result.stdout)) throw new Error("旧配置位置缺失");
        if (!/WayfinderGraph\.cmd --import-from/.test(result.stdout))
          throw new Error("import-from guidance missing");
        return { hint: "seen" };
      }),
    );

    cases.push(
      await caseWrap(run, "version-three-way-consistent", async () => {
        // package.json 的 name/version、发行包 MANIFEST 的产品名与版本、发行包内后端 /api/diagnostics 的 product/productVersion。
        // 发行包内没有 package.json，后端读 MANIFEST——这条分支必须真的跑到。
        const pkg = JSON.parse(readFileSync(join(PRODUCT_ROOT, "package.json"), "utf8"));
        ensureRelease();
        const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, "MANIFEST.json"), "utf8"));
        if (
          manifest.productName !== pkg.name ||
          String(manifest.productVersion) !== String(pkg.version)
        )
          throw new Error(
            `MANIFEST ${manifest.productName}@${manifest.productVersion} != ${pkg.name}@${pkg.version}`,
          );
        if (existsSync(join(PACKAGE_DIR, "package.json")))
          throw new Error("发行包里有 package.json，MANIFEST 分支没被验证");
        const packaged = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: join(verifyRoot, "version-backend"),
          backendId: `${run.suite}-version`,
          packageDir: PACKAGE_DIR,
        });
        extraBackends.push(packaged);
        const diag = (await packaged.api("/api/diagnostics")).json;
        await packaged.stop();
        if (diag.product !== pkg.name || diag.productVersion !== pkg.version)
          throw new Error(
            `diagnostics ${diag.product}@${diag.productVersion} != ${pkg.name}@${pkg.version}`,
          );
        run.addJson("version-sources.json", {
          package: `${pkg.name}@${pkg.version}`,
          manifest: `${manifest.productName}@${manifest.productVersion}`,
          diagnostics: `${diag.product}@${diag.productVersion}`,
        });
        return { version: pkg.version };
      }),
    );

    cases.push(
      await caseWrap(run, "import-from-old-package-via-cmd", async () => {
        // D8a：经真实双击入口 WayfinderGraph.cmd 转发 --import-from；旧包登记只留档不复用，旧后端不被接管（D8b）。
        const oldPackage = join(verifyRoot, "old-package");
        const oldBackendDir = join(
          oldPackage,
          "data",
          "backends",
          `gitlab-${hostPort.replace(/\W/g, "-")}-main`,
        );
        mkdirSync(oldBackendDir, { recursive: true });
        const oldBackend = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: oldBackendDir,
          backendId: "graph-old-style",
          expectedIdentity: { id: 1, username: "reviewer" },
        });
        extraBackends.push(oldBackend);
        writeFileSync(
          join(oldBackendDir, "backend.json"),
          JSON.stringify(
            {
              backendId: "graph-old-style",
              source: { platform: "gitlab", baseUrl: mock.baseUrl },
              auth: {
                adapter: "windows-glab",
                host: hostPort,
                account: `${tag}-main`,
                expectedIdentity: { id: 1, username: "reviewer" },
              },
              listen: { host: "127.0.0.1", port: oldBackend.port },
            },
            null,
            2,
          ),
          "utf8",
        );
        writeFileSync(
          join(oldPackage, "data", "backends.json"),
          JSON.stringify(
            {
              backends: [
                {
                  backendId: "graph-old-style",
                  platform: "gitlab",
                  host: hostPort,
                  identityId: "1",
                  identityUsername: "reviewer",
                  pid: oldBackend.pid,
                  port: oldBackend.port,
                  dataDir: oldBackendDir,
                  packageDir: oldPackage,
                },
              ],
            },
            null,
            2,
          ),
          "utf8",
        );
        const importRoot = join(verifyRoot, "import-root");
        roots.push(importRoot);
        const cmd = runCmd(
          join(PACKAGE_DIR, "WayfinderGraph.cmd"),
          ["--import-from", oldPackage, "--data-root", importRoot, "--no-open"],
          { PATH: `${STRIPPED_PATH}` },
        );
        const identities = existsSync(join(importRoot, "identities"))
          ? readdirSync(join(importRoot, "identities"))
          : [];
        if (identities.length !== 1 || !identities[0].endsWith("-1"))
          throw new Error(
            `WayfinderGraph.cmd 未转发 --import-from（identities=${identities.join(",")}）：${(cmd.stdout ?? "").slice(0, 300)}`,
          );
        const registry = readRegistry(importRoot);
        if ((registry.backends ?? []).length)
          throw new Error(`旧包登记混进了在用登记：${JSON.stringify(registry.backends)}`);
        if (!(registry.legacyBackends ?? []).length) throw new Error("旧包登记没有留档");
        const launch = await runLauncher([
          "--data-root",
          importRoot,
          "--no-open",
          "--slot-prefix",
          target,
          "--candidate",
          "1",
        ]);
        if (launch.code !== 0)
          throw new Error(`launch after import failed: ${launch.stdout.slice(0, 300)}`);
        const entry = readRegistry(importRoot).backends[0];
        if (
          !entry ||
          entry.pid === oldBackend.pid ||
          !entry.dataDir.startsWith(join(importRoot, "identities"))
        )
          throw new Error(`导入后复用了旧包后端：${JSON.stringify(entry)}`);
        if (!pidAlive(oldBackend.pid)) throw new Error("首次升级不做接管，但旧后端被关掉了");
        const again = runCmd(
          join(PACKAGE_DIR, "WayfinderGraph.cmd"),
          ["--import-from", oldPackage, "--data-root", importRoot, "--no-open"],
          { PATH: STRIPPED_PATH },
        );
        if (readdirSync(join(importRoot, "identities")).length !== 1)
          throw new Error("re-import duplicated");
        if (!/没有可导入的配置/.test(again.stdout ?? ""))
          throw new Error(`二次导入未说明：${(again.stdout ?? "").slice(0, 200)}`);
        // --diagnose 同样经 .cmd 转发（USERPROFILE 指向隔离目录，不写真实桌面）
        const profile = join(verifyRoot, "profile");
        mkdirSync(profile, { recursive: true });
        const diag = runCmd(
          join(PACKAGE_DIR, "WayfinderGraph.cmd"),
          ["--diagnose", "--data-root", importRoot],
          { USERPROFILE: profile, PATH: STRIPPED_PATH },
        );
        if (!/脱敏 \d+ 处/.test(diag.stdout ?? ""))
          throw new Error(
            `WayfinderGraph.cmd 未转发 --diagnose：${(diag.stdout ?? "").slice(0, 300)}`,
          );
        return { imported: identities, legacy: registry.legacyBackends.length };
      }),
    );
  } finally {
    await cleanup();
  }
  return { cases };
}
