// AC-007 发行：Windows 独立包脱离主仓/前端构建环境启动；两个不同 auth 后端独立端口；
// 停止只影响自己；旧 live 深链映射；原型 mock 数据隔离保持。
import { caseWrap, setupSuite, control, openApp } from "../lib/harness.mjs";
import { waitForProject, waitForRecords, waitForGraphNodes } from "../lib/browser.mjs";
import { PRODUCT_ROOT } from "../lib/product.mjs";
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
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { homedir } from "node:os";

const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
// 仓库根即产品根；下方原型锁定数据集在 docs/uiux/design/graph-prototype/ 下随本仓库携带。
const REPO_ROOT = PRODUCT_ROOT;
// 隔离构建目录：共享 dist-release 可能含真实用户 data（不可覆盖/删除），与 ux-release 同一处置。
const RELEASE_ROOT = resolve(
  process.env.GRAPH_RELEASE_DIR ?? join(PRODUCT_ROOT, "dist-release"),
  "acceptance-release",
);
const PROTOTYPE_DIR = join(REPO_ROOT, "docs", "uiux", "design", "graph-prototype");

function seedBackendConfig(dataDir, sourceBaseUrl, token, backendId, port) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, "backend.json"),
    JSON.stringify(
      {
        backendId,
        source: { platform: "gitlab", baseUrl: sourceBaseUrl },
        auth: { adapter: "static-token", token },
        listen: { host: "127.0.0.1", port },
        sync: { auditBatchSize: 50, fullEvery: 1000 },
      },
      null,
      2,
    ),
    "utf8",
  );
}

function startPackagedBackend(packageDir, dataDir) {
  const child = spawn("cmd.exe", ["/c", join(packageDir, "WayfinderGraph-Backend.cmd"), dataDir], {
    cwd: tmpdir(),
    env: {
      ...process.env,
      PATH: "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const stdout = [];
  child.stdout.on("data", (c) => stdout.push(c.toString()));
  child.stderr.on("data", (c) => stdout.push(c.toString()));
  return { child, stdout };
}

async function waitHealthy(getBaseUrl, stdout, timeoutMs = 30000) {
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

export async function run({ run, fixtures }) {
  const { mock, browser, cleanup } = await setupSuite(run);
  const cases = [];
  const verifyRoot = resolve(run.rootDir, "isolated-release");
  if (!verifyRoot.startsWith(resolve(run.rootDir) + "\\"))
    throw new Error("release verification outside run root");
  const packageDir = join(verifyRoot, "wayfinder-graph-windows");
  const backends = [];
  let zipInfo = null;
  const prototypeFiles = [
    join(PROTOTYPE_DIR, "server", "data", "index.json"),
    join(PROTOTYPE_DIR, "server", "data", "sim-journey.json"),
    join(PROTOTYPE_DIR, "server", "data", "map-73-snapshot.json"),
    join(
      REPO_ROOT,
      ".aes-workflow",
      "grilling",
      "2026-09-08-graph-productization",
      "2-prototype",
      "mock.html",
    ),
  ];

  try {
    cases.push(
      await caseWrap(run, "windows-package", async () => {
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
          "web",
        ]) {
          if (!existsSync(join(dir, required))) throw new Error(`package missing ${required}`);
        }
        const zipPath = join(RELEASE_ROOT, "wayfinder-graph-windows-x64.zip");
        zipInfo = { zipPath, sha256: sha(zipPath), bytes: statSync(zipPath).size };
        run.addJson("package-info.json", zipInfo);
        run.addJson("MANIFEST.json", JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8")));
        // 解压到仓库外（真实用户路径）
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
        return { files: 23, zipSha256: zipInfo.sha256 };
      }),
    );

    cases.push(
      await caseWrap(run, "no-main-repo-runtime-dependency", async () => {
        if (!existsSync(packageDir))
          throw new Error("package not extracted (windows-package failed)");
        const dataDir = join(packageDir, "data-a");
        seedBackendConfig(dataDir, mock.baseUrl, "token-reviewer-fixed", "release-a", 0);
        const proc = startPackagedBackend(packageDir, dataDir);
        backends.push({ name: "a", proc, dataDir });
        const { base, health } = await waitHealthy(null, proc.stdout);
        backends[0].base = base;
        // 数据目录在包内；进程 PID 可对账
        const diagnostics = (await api(base, "/api/diagnostics")).json;
        if (!diagnostics.dataDir.includes("wayfinder-graph-windows"))
          throw new Error(`data dir outside package: ${diagnostics.dataDir}`);
        if (!diagnostics.dataDir.startsWith(verifyRoot))
          throw new Error(`data dir outside verify root: ${diagnostics.dataDir}`);
        // 包内文件不引用主仓绝对路径
        const offenders = [];
        const walk = (dir) => {
          for (const name of readdirSync(dir)) {
            const file = join(dir, name);
            if (statSync(file).isDirectory()) walk(file);
            else if (/\.(mjs|js|cmd|json|html|css|md)$/.test(name)) {
              const text = readFileSync(file, "utf8");
              if (/G:[\\/]+GIT|AI_WorkFlow[\\/]aes-agent-manual/.test(text)) offenders.push(file);
            }
          }
        };
        walk(packageDir);
        if (offenders.length)
          throw new Error(`package references main repo: ${offenders.join(", ")}`);
        // 浏览器从该 origin 完成真实读取
        await api(base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
        });
        await api(base, "/api/projects/101/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "manual" }),
        });
        const win = await openApp(browser, { baseUrl: base }, { path: "/" });
        const page = win.page ? win.page : win;
        await page.goto(`${base}/?project=101&view=list`);
        await waitForProject(page, 101);
        await waitForRecords(page, { min: 5 });
        await run.screenshot(page, "release-browser-read.png");
        const records = await page.evaluate(() => document.querySelectorAll(".record").length);
        await win.context.close();
        return {
          pid: diagnostics.pid,
          port: diagnostics.port,
          records,
          dataDir: diagnostics.dataDir,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "no-frontend-build-tools", async () => {
        // 包内无 node_modules / 构建链；server 不 import 任何外部包
        const listing = readdirSync(packageDir);
        if (listing.includes("node_modules")) throw new Error("node_modules shipped");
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
                  offenders.push(`${file}: ${spec}`);
              }
            }
          }
        };
        walk(join(packageDir, "server"));
        walk(join(packageDir, "web"));
        if (offenders.length)
          throw new Error(`external imports: ${offenders.slice(0, 5).join("; ")}`);
        // web 目录是纯静态文件
        for (const required of ["index.html", "styles.css"]) {
          if (!existsSync(join(packageDir, "web", required)))
            throw new Error(`web missing ${required}`);
        }
        return { offenders: 0 };
      }),
    );

    cases.push(
      await caseWrap(run, "two-backends-different-auth", async () => {
        if (!backends[0]?.base) throw new Error("backend A missing");
        // 第二后端：developer 身份、不同端口
        const dataDirB = join(packageDir, "data-b");
        seedBackendConfig(dataDirB, mock.baseUrl, "token-developer-fixed", "release-b", 0);
        const procB = startPackagedBackend(packageDir, dataDirB);
        backends.push({ name: "b", proc: procB, dataDir: dataDirB });
        const { base: baseB } = await waitHealthy(null, procB.stdout);
        backends[1].base = baseB;
        const infoA = (await api(backends[0].base, "/api/backend")).json;
        const infoB = (await api(baseB, "/api/backend")).json;
        if (infoA.identity.username !== "reviewer" || infoB.identity.username !== "developer")
          throw new Error("identities not isolated");
        if (infoA.backendId === infoB.backendId) throw new Error("backendId collision");
        // reviewer 可读 hidden 项目；developer 对同地址拿到 PROJECT_UNAVAILABLE
        const asReviewer = await api(backends[0].base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/team/hidden` }),
        });
        if (asReviewer.status !== 200)
          throw new Error(`reviewer hidden failed: ${JSON.stringify(asReviewer.json)}`);
        const asDeveloper = await api(baseB, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/team/hidden` }),
        });
        if (asDeveloper.json?.error?.code !== "PROJECT_UNAVAILABLE")
          throw new Error(`developer isolation wrong: ${JSON.stringify(asDeveloper.json)}`);
        run.addJson("two-backends.json", {
          a: { id: infoA.backendId, identity: infoA.identity.username, port: infoA.listen.port },
          b: { id: infoB.backendId, identity: infoB.identity.username, port: infoB.listen.port },
        });
        return { a: infoA.identity.username, b: infoB.identity.username };
      }),
    );

    cases.push(
      await caseWrap(run, "stop-only-owned-backend", async () => {
        if (backends.length < 2) throw new Error("two backends required");
        const diagA = (await api(backends[0].base, "/api/diagnostics")).json;
        const diagB = (await api(backends[1].base, "/api/diagnostics")).json;
        const stop = spawnSync(
          "cmd.exe",
          ["/c", join(packageDir, "Stop-WayfinderGraph.cmd"), String(diagA.port)],
          { encoding: "utf8", timeout: 30000 },
        );
        // A 退出
        let aGone = false;
        for (let i = 0; i < 40 && !aGone; i += 1) {
          await new Promise((r) => setTimeout(r, 250));
          aGone =
            (await api(backends[0].base, "/api/health").catch(() => ({ status: 0 }))).status !==
            200;
        }
        if (!aGone) throw new Error(`backend A did not stop; output=${stop.stdout}`);
        // B 不受影响
        const bHealth = await api(backends[1].base, "/api/health");
        if (bHealth.status !== 200) throw new Error("backend B affected by stopping A");
        const bIssues = await api(backends[1].base, "/api/backend");
        if (bIssues.json.identity.username !== "developer") throw new Error("B identity changed");
        run.addJson("stop-evidence.json", {
          stopped: { backendId: diagA.backendId ?? "release-a", pid: diagA.pid, port: diagA.port },
          survivor: { pid: diagB.pid, port: diagB.port },
        });
        return { stoppedPid: diagA.pid, survivorPid: diagB.pid };
      }),
    );

    cases.push(
      await caseWrap(run, "legacy-link-mapping", async () => {
        // 后端 B（developer 可读 neon 项目）：注册后 live 深链打开其 Map #10 图
        await api(backends[1].base, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/neon/TWE/aes-agent` }),
        });
        await api(backends[1].base, "/api/projects/120/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "manual" }),
        });
        const win = await openApp(
          browser,
          { baseUrl: backends[1].base },
          { path: "/?dataset=live&map=10" },
        );
        await waitForProject(win.page, 120);
        await waitForGraphNodes(win.page, { min: 4 });
        const view = await win.page.evaluate(() => document.body.dataset.view);
        const heading = await win.page.locator(".graph-heading").textContent();
        if (view !== "graph" || !heading.includes("#10"))
          throw new Error(`legacy link wrong target: view=${view} heading=${heading.slice(0, 60)}`);
        await run.screenshot(win.page, "legacy-live-map.png");
        await win.context.close();
        // 未注册项目的全新后端：提示选择，不猜同号
        const dataDirC = join(packageDir, "data-c");
        seedBackendConfig(dataDirC, mock.baseUrl, "token-reviewer-fixed", "release-c", 0);
        const procC = startPackagedBackend(packageDir, dataDirC);
        const { base: baseC } = await waitHealthy(null, procC.stdout);
        await api(baseC, "/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: `${mock.baseUrl}/team/beta` }),
        });
        await api(baseC, "/api/projects/102/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "manual" }),
        });
        const winC = await openApp(browser, { baseUrl: baseC }, { path: "/?dataset=live&map=10" });
        await winC.page.waitForSelector("#legacyDialog[open]", { timeout: 15000 });
        const dialogText = await winC.page.locator("#legacyBody").textContent();
        if (!dialogText.includes("neon/TWE/aes-agent"))
          throw new Error(`legacy dialog lost target project: ${dialogText.slice(0, 120)}`);
        const noGraph = await winC.page.evaluate(
          () => document.querySelectorAll(".graph-node").length,
        );
        if (noGraph !== 0) throw new Error("legacy link guessed a same-numbered issue");
        await run.screenshot(winC.page, "legacy-chooser.png");
        await winC.context.close();
        await api(baseC, "/api/backend/shutdown", { method: "POST" });
        await new Promise((r) => setTimeout(r, 500));
        return { mappedView: view, dialogText: dialogText.slice(0, 80) };
      }),
    );

    cases.push(
      await caseWrap(run, "mock-isolation", async () => {
        // 锁定对照物 SHA 与原型数据集保持不变；包内不引用原型 mock 数据
        const expectedMockSha = "F82E637457A72C97F7C6D3BD532BBA894EFD8EE31293F525DDE50F55D2035CC2";
        const mockSha = sha(prototypeFiles[3]).toUpperCase();
        if (mockSha !== expectedMockSha) throw new Error(`locked mock.html changed: ${mockSha}`);
        for (const file of prototypeFiles.slice(0, 3)) {
          if (!existsSync(file)) throw new Error(`prototype dataset missing: ${file}`);
          run.addJson(`prototype-${file.split(/[\\/]/).pop()}.sha.json`, {
            path: file.replaceAll("\\", "/"),
            sha256: sha(file),
          });
        }
        const offenders = [];
        const walk = (dir) => {
          for (const name of readdirSync(dir)) {
            const file = join(dir, name);
            if (statSync(file).isDirectory()) walk(file);
            else if (/\.(mjs|js|json|html)$/.test(name)) {
              const text = readFileSync(file, "utf8");
              if (/sim-journey|map-73-snapshot|graph-prototype/.test(text)) offenders.push(file);
            }
          }
        };
        walk(packageDir);
        if (offenders.length)
          throw new Error(`package references prototype datasets: ${offenders.join(", ")}`);
        // 产品数据目录只包含自己的快照
        for (const b of backends) {
          if (!b.dataDir) continue;
          const snapshots = join(b.dataDir, "snapshots");
          if (existsSync(snapshots)) {
            for (const name of readdirSync(snapshots)) {
              if (!/^\d+\.json$/.test(name)) throw new Error(`unexpected snapshot file: ${name}`);
            }
          }
        }
        return { mockSha, offenders: 0 };
      }),
    );
  } finally {
    for (const b of backends) {
      if (b.base) await api(b.base, "/api/backend/shutdown", { method: "POST" }).catch(() => {});
      else b.proc?.child?.kill();
    }
    await new Promise((r) => setTimeout(r, 800));
    rmSync(verifyRoot, { recursive: true, force: true });
    await cleanup();
  }
  return { cases };
}
