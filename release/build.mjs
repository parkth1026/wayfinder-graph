// Windows 发行包组装：runtime(node.exe) + server + launcher + web(预构建) + 文档。
// 产物 dist-release/wayfinder-graph-windows/（目录）与 wayfinder-graph-windows-x64.zip；运行不依赖主仓、前端构建链、全局 Node、gh/glab.exe。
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
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = join(here, "..");
const RELEASE_ROOT = resolve(process.env.GRAPH_RELEASE_DIR ?? join(PRODUCT_ROOT, "dist-release"));
const releaseRelative = relative(resolve(PRODUCT_ROOT, "dist-release"), RELEASE_ROOT);
if (releaseRelative.startsWith("..") || /^[A-Za-z]:/.test(releaseRelative))
  throw new Error("release root must stay within dist-release");
const OUT_DIR = resolve(RELEASE_ROOT, "wayfinder-graph-windows");
if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("Windows x64 packaging requires a Windows x64 runtime");
if (relative(RELEASE_ROOT, OUT_DIR) !== "wayfinder-graph-windows")
  throw new Error("unsafe output path");
if (existsSync(join(OUT_DIR, "data")))
  throw new Error("发行目录含用户 data；请使用独立构建目录，不覆盖用户配置。");

// 前端必须是 TS 预构建产物（无 .ts、无构建工具残留）。
for (const required of ["index.html", "styles.css", "app.js"]) {
  if (!existsSync(join(PRODUCT_ROOT, "web", required)))
    throw new Error(`web 预构建产物缺失：${required}；先运行 npm run build:web`);
}
const webTsLeftovers = readdirSync(join(PRODUCT_ROOT, "web")).filter((name) =>
  name.endsWith(".ts"),
);
if (webTsLeftovers.length) throw new Error(`web 目录存在 TS 源：${webTsLeftovers.join(",")}`);

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

cpSync(join(PRODUCT_ROOT, "server"), join(OUT_DIR, "server"), { recursive: true });
cpSync(join(PRODUCT_ROOT, "hub"), join(OUT_DIR, "hub"), { recursive: true });
cpSync(join(PRODUCT_ROOT, "shared"), join(OUT_DIR, "shared"), { recursive: true });
cpSync(join(PRODUCT_ROOT, "launcher"), join(OUT_DIR, "launcher"), { recursive: true });
cpSync(join(PRODUCT_ROOT, "web"), join(OUT_DIR, "web"), { recursive: true });
mkdirSync(join(OUT_DIR, "runtime"), { recursive: true });
cpSync(process.execPath, join(OUT_DIR, "runtime", "node.exe"));

function directoryHash(dir) {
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
}
const webBuildHash = directoryHash(join(PRODUCT_ROOT, "web"));

function writeCmd(name, lines) {
  // .cmd 必须 CRLF；chcp 65001 保证中文输出。
  const content = ["@echo off", "chcp 65001 >nul", ...lines].join("\r\n") + "\r\n";
  writeFileSync(join(OUT_DIR, name), content, "utf8");
}
writeCmd("WayfinderGraph.cmd", [
  "setlocal",
  'set "DIR=%~dp0"',
  'if not exist "%DIR%runtime\\node.exe" goto INCOMPLETE',
  'if not exist "%DIR%launcher\\launcher.ts" goto INCOMPLETE',
  'if not exist "%DIR%server\\index.ts" goto INCOMPLETE',
  'if not exist "%DIR%web\\index.html" goto INCOMPLETE',
  // %* 转发用户参数：--pick / --import-from / --diagnose / --data-root 都经这个双击入口使用。
  '"%DIR%runtime\\node.exe" "%DIR%launcher\\launcher.ts" --open %*',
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
]);

writeCmd("WayfinderGraph-Backend.cmd", [
  "setlocal",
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

const readme = `# wayfinder-graph — Windows 本机只读 GitLab/GitHub Issue 关系工具

## 这是什么
在一个本机后端里绑定一个平台实例（GitLab 或 github.com）与一套本机认证，多窗口跨项目查找 Issue、理解归属与阻塞、连续阅读正文讨论、复制明确目标的 prompt。只读：不创建、不编辑、不评论、不关闭任何 Issue。

## 运行要求
- Windows x64。不需要安装 Node、gh、glab 或任何前端构建工具（运行时已内置 runtime\\node.exe）。
- 认证复用本机 Windows 凭据管理器中已实测的 glab / gh 格式凭据；首次选择后身份固定，不在本工具内输入 token 或登录。

## 启动
1. 先将 ZIP **全部解压**，进入解压后的 \`wayfinder-graph-windows\` 文件夹，确认 \`WayfinderGraph.cmd\` 旁边有 \`runtime\`、\`server\`、\`launcher\`、\`hub\`、\`web\` 五个文件夹，再双击 \`WayfinderGraph.cmd\`。
2. 双击会启动 hub（固定地址 \`http://127.0.0.1:17600/\`）并打开浏览器连接首屏：首启选身份、切换连接、添加实例全部在界面内完成，全程零控制台输入。
3. 首次使用：在首屏粘贴实例地址（如 \`https://git.51vr.local\`）→ 只检测本机凭据（不访问网络）→ 命中即「启动并进入」。本机无该实例凭据时给出精确的 glab 登录命令，登录后点「重新检测」。
4. 日常双击：上次连接仍在跑则经 \`/c/<连接>/\` 自动直入（地址栏保持 hub 地址）；多身份多窗口并行互不影响。
5. 非 hub 启动的后端（\`--pick\`、直接跑 server）在连接列表呈「直连模式」，从卡片跳其自身端口打开。
6. 停止：\`Stop-WayfinderGraph.cmd\`（无参：停 hub + 请求全部后端让位，僵死报 PID 不强杀）；\`Stop-WayfinderGraph.cmd <端口>\` 只停该端口后端（与旧版语义一致）。
7. 控制台兜底：\`WayfinderGraph.cmd --pick\` 保留控制台身份选择器（日常直接双击即可）。

## 凭据与安全
- 支持的来源格式：glab 写入的 \`glab:<实例>:token:<账号>\` 与 gh 写入的 \`gh:github.com:<账号>\`（generic credential）。其他格式（含 GHES 实例的 gh 槽）不在支持范围，会明示而不猜测。
- token 只在后端进程内存中使用；不进 URL、不写入前端、不写日志、不随包分发、不显示在候选列表。
- 无可用凭据或凭据失效时，给出对应外部工具的更新指引，按 **R** 重新检测；不在本工具内输入 token。
- 外部账号切换后，已绑定后端以 IDENTITY_CHANGED 拒绝静默换绑；用原身份重新登录或另启后端。
- 后端只监听 127.0.0.1；不支持、不暴露远程访问。

## 项目发现
- GitLab：仅成员项目（membership），按名称与完整命名空间检索；GitHub：当前凭据可访问的自有、协作、组织参与仓库。同名项目以完整路径区分。
- 成员身份不等于 Issue 读取权限：加入项目时独立核验 Issue API，权限失败按错误分类提示（PROJECT_NOT_MEMBER / ISSUE_ACCESS_DENIED），不当作空项目。
- 也可直接粘贴本实例项目 URL 或 owner/repo。

## 同步语义（增量与配额）
- 调度在后端：窗口只订阅。无变化时 15s → 30s → 60s → 120s → 300s 逐级拉长；窗口切回前台立刻补一轮；关掉全部窗口后不轮询；多个窗口看同一项目只算一份请求。
- 条件请求（ETag/304）：空闲一轮以 1 次请求收工。稳态预算每项目每小时 ≤ 60 次上游请求，自动轮预计超出时顺延；启动期每次启动 ≤ 2 次 /user。
- 上游限流（429，或 GitHub 带限流头的 403）的 Retry-After 是下限，令牌桶状态落盘，重启不能绕过。
- 原生关系（GitHub parent/sub-issues、dependencies；GitLab links）按需拉取；删除经计数对账与定期全量兜底轮移除。实际请求计数记录在数据目录 synclog.json。

## 数据位置与升级
- 配置、项目列表与快照都在 \`%LOCALAPPDATA%\\AES\\wayfinder-graph\\\` 下，**不在发行包里**：换版本、换解压位置都不清零。
  - \`identities\\<平台>-<实例>-<身份id>\\\`：backend.json、projects.json、snapshots\\、synclog.json、runtime.json、ratelimit.json
  - \`logs\\\`：后端滚动日志（token 与 Authorization 头写盘前脱敏）
  - \`backends.json\`：在跑后端的登记（含 productVersion，用于版本接管）
- 升级：解压新包到任意目录，双击新包的 WayfinderGraph.cmd。同身份的旧版本后端还在跑时，新版本请求它让位并接管同一份数据；旧后端 3 秒内不响应时报出 PID 与端口，不自动强杀。
- 从更名前的 Graph 升级：新包解压到旧包目录会自动搬走旧 data\\ 里的配置；解压到新目录时运行 \`WayfinderGraph.cmd --import-from <旧包路径>\`。缓存不搬，首次打开项目时重新拉取。
- 完整性校验：MANIFEST.json 列出包内每个文件的 SHA256 与 webBuildHash；可用 certutil -hashfile wayfinder-graph-windows-x64.zip SHA256 对比发布渠道提供的哈希后再解压。

## 诊断
- 一条命令生成诊断包：\`WayfinderGraph.cmd --diagnose\`（桌面上生成 zip，屏幕上报出脱敏了几处；不需要后端在跑）。界面「显示 → 诊断」有同一个入口。
- 后端崩了查死因：看 \`%LOCALAPPDATA%\\AES\\wayfinder-graph\\logs\\\` 下当天的 backend-*.log；被强制结束的进程会在下次启动时补记一条「上一次运行没有退出记录」。
- \`http://127.0.0.1:<端口>/api/diagnostics\`：版本、PID、端口、Node 版本、数据目录、调度与限流状态、单轮写盘、日志路径。
- 认证失败分类：AUTH_ADAPTER_MISSING / AUTH_REQUIRED（外部登录）/ AUTH_EXPIRED（外部更新后重新检测）/ IDENTITY_CHANGED（身份决策）/ RATE_LIMITED（等待额度恢复）。
- 命令行：\`WayfinderGraph.cmd --list\` 列出候选与已登记后端；\`WayfinderGraph.cmd --pick\` 换身份。

## 目录
- \`server/\` 后端（TypeScript 源码，由内置 Node 直接运行，零依赖）；\`hub/\` 常驻入口（连接首屏、反代 /c/{id}/、spawn 编排）；\`launcher/\` 启动器（默认起 hub；--pick 控制台兜底）；\`web/\` 前端（TypeScript 预构建产物，运行无需构建工具）；\`runtime/node.exe\` 内置运行时。
- web 构建哈希（MANIFEST.webBuildHash）：${webBuildHash}
`;
writeFileSync(join(OUT_DIR, "README.md"), readme, "utf8");

// 版本锁定清单
const manifest = {
  builtAt: new Date().toISOString(),
  nodeRuntime: process.version,
  productName: "wayfinder-graph",
  productVersion: JSON.parse(readFileSync(join(PRODUCT_ROOT, "package.json"), "utf8")).version,
  webBuildHash,
  files: [],
};
function walk(dir, base) {
  for (const name of readdirSync(dir)) {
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

const zipPath = join(RELEASE_ROOT, "wayfinder-graph-windows-x64.zip");
rmSync(zipPath, { force: true });
const tar = spawnSync(
  "tar",
  ["-a", "-c", "-f", "wayfinder-graph-windows-x64.zip", "wayfinder-graph-windows"],
  { cwd: RELEASE_ROOT },
);
if (tar.status !== 0) throw new Error(`zip failed: ${tar.stderr}`);

const zipSha = createHash("sha256").update(readFileSync(zipPath)).digest("hex");
console.log(`release package: ${OUT_DIR}`);
console.log(`zip: ${zipPath}`);
console.log(`zip sha256: ${zipSha}`);
console.log(`web build hash: ${webBuildHash}`);
console.log(`files: ${manifest.files.length}`);
