// Windows 发行包组装：runtime(node.exe) + server + launcher + web(预构建) + 文档。
// 产物 dist-release/wayfinder-graph-windows/（目录）与 wayfinder-graph-windows-x64.zip；运行不依赖主仓、前端构建链、全局 Node、gh/glab.exe。
import {
  cpSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { buildWeb } from "../scripts/build-web.mjs";
import { publish } from "../scripts/publish.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = join(here, "..");
const RELEASE_ROOT = resolve(process.env.GRAPH_RELEASE_DIR ?? join(PRODUCT_ROOT, "dist-release"));
const releaseRelative = relative(resolve(PRODUCT_ROOT, "dist-release"), RELEASE_ROOT);
if (releaseRelative.startsWith("..") || /^[A-Za-z]:/.test(releaseRelative))
  throw new Error("release root must stay within dist-release");
const product = "wayfinder-graph-windows";
const archive = product + "-x64.zip";
const destination = join(RELEASE_ROOT, product);
const metadata = JSON.parse(readFileSync(join(PRODUCT_ROOT, "package.json"), "utf8"));
const minimum = /^>=(\d+)$/.exec(metadata.engines.node);
if (!minimum || Number(process.versions.node.split(".")[0]) < Number(minimum[1]))
  throw new Error(`Node ${process.version} does not satisfy engines.node ${metadata.engines.node}. Check node -v.`);
if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("Windows x64 packaging requires a Windows x64 runtime");
if (relative(RELEASE_ROOT, destination) !== "wayfinder-graph-windows")
  throw new Error("unsafe output path");
if (existsSync(join(destination, "data")))
  throw new Error("发行目录含用户 data；请使用独立构建目录，不覆盖用户配置。");
const lock = readFileSync(join(PRODUCT_ROOT, "package-lock.json"));
const locked = JSON.parse(lock);
const typescript = JSON.parse(readFileSync(join(PRODUCT_ROOT, "node_modules/typescript/package.json"))).version;
if (locked.version !== metadata.version || locked.packages["node_modules/typescript"].version !== typescript)
  throw new Error("版本与 package-lock.json 不一致，请核对版本并执行 npm ci。");

// 前端必须是 TS 预构建产物（无 .ts、无构建工具残留）。
for (const required of ["index.html", "styles.css", "app.js"]) {
  if (!existsSync(join(PRODUCT_ROOT, "web", required)))
    throw new Error(`web 预构建产物缺失：${required}；先运行 npm run build:web`);
}
const webTsLeftovers = readdirSync(join(PRODUCT_ROOT, "web")).filter((name) =>
  name.endsWith(".ts"),
);
if (webTsLeftovers.length) throw new Error(`web 目录存在 TS 源：${webTsLeftovers.join(",")}`);
const webBuildHash = directoryHash(join(PRODUCT_ROOT, "web"));
function directoryHash(dir, normalize = false) {
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const file = join(current, name);
      if (statSync(file).isDirectory()) walk(file);
      else
        hash
          .update(relative(dir, file).replaceAll("\\", "/"))
          .update("\0")
          .update(normalize ? readFileSync(file, "utf8").replaceAll("\r\n", "\n") : readFileSync(file))
          .update("\0");
    }
  };
  walk(dir);
  return hash.digest("hex");
}

const zipPath = join(RELEASE_ROOT, archive);
await publish(RELEASE_ROOT, [[product, destination], [archive, zipPath]], stage => {
  const web = buildWeb(stage);
  if (directoryHash(web) !== webBuildHash)
    throw new Error("web 与源码构建结果不一致，请运行 npm run build:web 再打包。");
  const output = join(stage, product);
  for (const dir of ["server", "hub", "shared", "launcher"]) {
    const source = join(PRODUCT_ROOT, dir);
    for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const name = relative(source, file).replaceAll("\\", "/");
      if (!/^(?:(?:lib|domain)\/)?[\w-]+\.ts$/.test(name) &&
          !["lib/wincred.ps1", "stop-all.ps1", "web/index.html", "web/starting.html", "web/hub.js", "web/hub.css"].includes(name)) continue;
      const dest = join(output, dir, name);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
    }
  }
  // Orca 薄插件：只携带清单、worker 与说明；插件经包根 launcher\wayfinder.ts 定位可信 CLI。
  for (const name of ["orca-plugin.json", "worker.ts", "README.md"]) {
    const dest = join(output, "integrations", "orca-wayfinder", name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(join(PRODUCT_ROOT, "integrations", "orca-wayfinder", name), "utf8").replaceAll("\r\n", "\n"));
  }
  cpSync(web, join(output, "web"), { recursive: true });
  const runtime = join(output, "runtime", "node.exe");
  cpSync(process.execPath, runtime);
  const projectLicense = join(PRODUCT_ROOT, "LICENSE");
  if (!existsSync(projectLicense)) throw new Error("缺少根目录 LICENSE 文件，禁止构建发行包。");
  writeFileSync(join(output, "LICENSE"), readFileSync(projectLicense, "utf8").replaceAll("\r\n", "\n"));
  const upstreamNodeLicense = join(dirname(process.execPath), "LICENSE");
  const nodeLicenseSource = existsSync(upstreamNodeLicense)
    ? upstreamNodeLicense
    : join(here, "NODE-LICENSE.txt");
  writeFileSync(
    join(output, "runtime", "LICENSE.txt"),
    readFileSync(nodeLicenseSource, "utf8").replaceAll("\r\n", "\n"),
  );
  assemble(output);
  for (const entry of ["launcher/launcher.ts", "launcher/wayfinder.ts", "hub/hub.ts", "server/index.ts"]) {
    const result = spawnSync(runtime, [entry, "--help", "--data-root", stage], {
      cwd: output, windowsHide: true, timeout: 10000, encoding: "utf8",
      env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: stage, USERPROFILE: stage, TEMP: stage, TMP: stage },
    });
    if (result.status !== 0) throw new Error(`${entry} 启动失败: ${result.error ?? result.stderr}`);
  }
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const zip = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", join(here, "archive.ps1"), product, archive], { cwd: stage, windowsHide: true });
  if (zip.status !== 0) throw new Error(`zip failed: ${zip.error ?? zip.stderr}`);
});

console.log(`release package: ${destination}`);
console.log(`zip: ${zipPath}`);
console.log(`zip sha256: ${createHash("sha256").update(readFileSync(zipPath)).digest("hex")}`);
console.log(`web build hash: ${webBuildHash}`);

function assemble(OUT_DIR) {
  function writeCmd(name, lines) {
    // .cmd 必须 CRLF；chcp 65001 保证中文输出。
    const content = ["@echo off", "chcp 65001 >nul", ...lines].join("\r\n") + "\r\n";
    writeFileSync(join(OUT_DIR, name), content, "utf8");
  }
  writeCmd("WayfinderGraph.cmd", [
    "setlocal",
    'set "NODE_OPTIONS="',
    'set "NODE_PATH="',
    'set "DIR=%~dp0"',
    'if not exist "%DIR%runtime\\node.exe" goto INCOMPLETE',
    'if not exist "%DIR%launcher\\launcher.ts" goto INCOMPLETE',
    'if not exist "%DIR%server\\index.ts" goto INCOMPLETE',
    'if not exist "%DIR%MANIFEST.json" goto INCOMPLETE',
    'if not exist "%DIR%hub\\hub.ts" goto INCOMPLETE',
    'if not exist "%DIR%hub\\web\\index.html" goto INCOMPLETE',
    'if not exist "%DIR%web\\index.html" goto INCOMPLETE',
    'if not exist "%DIR%web\\app.js" goto INCOMPLETE',
    'if not exist "%DIR%web\\styles.css" goto INCOMPLETE',
    // %* 转发用户参数：--pick / --import-from / --diagnose / --data-root 都经这个双击入口使用。
    '"%DIR%runtime\\node.exe" "%DIR%launcher\\launcher.ts" --open %*',
    'set "STATUS=%ERRORLEVEL%"',
    "goto END",
    ":INCOMPLETE",
    "echo wayfinder-graph package files are missing. GitLab/GitHub has not been contacted.",
    "echo Extract the entire ZIP, then run WayfinderGraph.cmd from the wayfinder-graph-windows folder.",
    "echo Do not run inside the ZIP or copy WayfinderGraph.cmd alone.",
    "echo Required sibling folders: runtime, server, launcher, hub, web.",
    "echo Current folder: %DIR%",
    "pause",
    "exit /b 2",
    ":END",
    "pause",
    "exit /b %STATUS%",
  ]);

  // 非交互 CLI 入口（wayfinder open / setup orca）：无 pause、不改代码页，退出码原样透传。
  writeFileSync(join(OUT_DIR, "wayfinder.cmd"), [
    "@echo off",
    "setlocal",
    'set "NODE_OPTIONS="',
    'set "NODE_PATH="',
    '"%~dp0runtime\\node.exe" "%~dp0launcher\\wayfinder.ts" %*',
    "exit /b %ERRORLEVEL%",
  ].join("\r\n") + "\r\n", "utf8");

  writeCmd("WayfinderGraph-Backend.cmd", [
    "setlocal",
    'set "NODE_OPTIONS="',
    'set "NODE_PATH="',
    'set "DIR=%~dp0"',
    'set "DATA_DIR=%~1"',
    'if "%DATA_DIR%"=="" (',
    "  echo 用法：WayfinderGraph-Backend.cmd ^<数据目录^> [--init-gitlab URL ^|--init-github ^|--init-glab-native URL ^|--init-token TOKEN] [--port N]",
    "  exit /b 2",
    ")",
    '"%DIR%runtime\\node.exe" "%DIR%server\\index.ts" --data-dir "%DATA_DIR%" --web-root "%DIR%web" %2 %3 %4 %5 %6',
  ]);

  writeCmd("Stop-WayfinderGraph.cmd", [
    "setlocal",
    'set "PORT=%~1"',
    // 带端口参数：与 v1.2.0 语义逐字节不变（同一行 powershell 命令，只停该端口后端，其余连接不受
    // 影响；冻结 case stop-only-owned）。cmd 的 `&` 右侧无条件执行，不能用 `... & goto END` 行内
    // 分支——那会让无参形态跳过 stop-all.ps1，必须用标签块分组。
    'if "%PORT%"=="" goto STOP_ALL',
    'powershell -NoProfile -Command "try { Invoke-RestMethod -Method Post -Uri http://127.0.0.1:%PORT%/api/backend/shutdown | Out-Null; Write-Host 已请求停止端口 %PORT% 的后端 } catch { Write-Host 停止失败：$_ }"',
    "goto END",
    ":STOP_ALL",
    // 无参（A14 双形态）：停 hub + 请求全部已登记后端让位（等 ≤3s 不强杀，僵死报 PID）。实现在 hub\stop-all.ps1。
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0hub\\stop-all.ps1"',
    ":END",
  ]);

  const readme = `# Wayfinder Graph ${metadata.version} · Windows x64

## 核对和启动

1. 先用 PowerShell 运行 \`Get-FileHash .\\wayfinder-graph-windows-x64.zip -Algorithm SHA256\`。对照交付回执。哈希不同请停止使用。
2. 将 ZIP 完整解压到一个新目录。进入 \`wayfinder-graph-windows\`，运行 \`.\\WayfinderGraph.cmd --verify\`。此命令离线核对内置 Node ${process.version} 和 MANIFEST.json 所列文件。它不能证明发布者身份。
3. 双击 \`WayfinderGraph.cmd\`。启动器打开本机连接页。默认使用 127.0.0.1 的 17600 端口。若端口被其他应用占用，以启动器输出为准。
4. 选择连接或添加实例。使用 Windows 凭据管理器里的 GitHub CLI 或 GitLab CLI 凭据。无可用凭据时，请先使用对应的外部工具登录，再重新检测。请勿把令牌粘贴到本工具。
5. 打开“工作概览”。在“管理仓库范围”中选择仓库。用“事项”查找工单，用“星图”核对依赖。打开工单后，在阅读页顶部沿箭头查看前置和下游。离线和权限失效时，先核对数据状态。未收录的事项状态未知。
6. 运行 \`Stop-WayfinderGraph.cmd\` 请求停止连接管理进程和已登记的后端。指定端口时只请求停止该端口的后端。

本包内置 Node。启动和查看连接页无需安装 Node 或构建工具。诊断使用 Windows 自带的 tar.exe。默认仅保存本地草稿。经授权开启远端写入后，新建和评论还需要对应的 gh 或 glab 命令。遇到未决操作，先去原平台核对，避免重发。

## 桌面打开

- 在解压目录运行 \`.\\wayfinder.cmd open "仓库目录或事项网址"\`。多个账号都能访问目标时，请选择账号。首次加入项目需要确认。
- 运行 \`.\\wayfinder.cmd setup orca\` 查看安装步骤。此命令只显示指引。核对 Orca 列出的权限后再决定是否授权。
- 运行 \`.\\wayfinder.cmd setup orca --uninstall\` 查看卸载步骤。插件命令见 \`integrations/orca-wayfinder/README.md\`。

## 数据与恢复

- 升级时，先保存编辑内容并关闭旧页面。启动新包后，旧版连接管理进程会收到退出请求。重新打开连接，核对连接卡片的版本为 ${metadata.version}。再次运行同一包会复用当前服务。
- 配置、快照和日志存放在 \`%LOCALAPPDATA%\\AES\\wayfinder-graph\\\`。升级前请备份此目录，解压新包到独立位置。从早期包导入配置可用 \`WayfinderGraph.cmd --import-from "旧包目录"\`。
- 不启动服务也可以运行 \`WayfinderGraph.cmd --diagnose\`。诊断包写入桌面或数据目录的 diagnostics 子目录。分享前检查身份、项目和本机路径。后端启动失败时，查看数据目录 logs 子目录中的 backend 日志。
- 如需更换身份，用 \`WayfinderGraph.cmd --pick\`。凭据失效时，请在外部工具更新原身份，再重新检测。
- Web 构建 SHA-256 为 ${webBuildHash}。

## 从桌面端打开

- \`wayfinder.cmd open [链接或目录] --json\` 解析目标并打开对应连接。它不暂停，退出码 0 表示成功，2 表示参数或目标无效，1 表示启动或宿主失败。
- \`wayfinder.cmd setup orca\` 只读检查 \`integrations\\orca-wayfinder\` 插件并打印安装命令。安装和授权由你在 Orca 中手动完成。\`wayfinder.cmd setup orca --uninstall\` 打印定向卸载命令。
`;
  writeFileSync(join(OUT_DIR, "README.md"), readme, "utf8");

  // 版本锁定清单
  const manifest = {
    nodeRuntime: process.version,
    typescript,
    lockHash: createHash("sha256").update(lock).digest("hex"),
    webSourceHash: directoryHash(join(PRODUCT_ROOT, "web-src"), true),
    productName: "wayfinder-graph",
    productVersion: metadata.version,
    webBuildHash,
    files: [],
  };
  function walk(dir, base) {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name);
      if (statSync(file).isDirectory()) walk(file, base);
      else
        manifest.files.push({
          path: relative(base, file).replaceAll("\\", "/"),
          sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
          bytes: statSync(file).size,
        });
    }
  }
  walk(OUT_DIR, OUT_DIR);
  writeFileSync(join(OUT_DIR, "MANIFEST.json"), JSON.stringify(manifest, null, 1), "utf8");
}
