---
name: verify-wayfinder-graph
description: 用真实浏览器验证 Wayfinder Graph 的 Web 界面。复现界面缺陷或验收桌面打开、连接、概览、列表、星图、阅读器和新建 Issue 时使用。仅连接本机模拟平台。
---

# Verify Wayfinder Graph

从仓库根运行命令。先读[测试数据规范](../../../docs/agents/fixtures.md)和[功能索引](./features/README.md)，再读对应的功能文件。

## 验证范围

- 产品：Wayfinder Graph。本机 Issues 阅读器、多仓库工作概览、依赖星图。只支持 Windows x64。
- 使用浏览器操作 Web 界面。一个 Hub 进程托管多个后端连接，每个连接一个入口 `/c/<connectionId>/`。
- 界面操作使用 GitHub 连接（`u2-gh-binding`）。体检同时检查 GitLab。下文的 URL 名字取自 `doctor` 输出的 `urls`：
  - `<hub>` = `urls.hub`：Hub 连接页。
  - `<portfolio>` = `urls.portfolio`：GitHub 连接入口，以 `/` 结尾，直接拼 `?project=1001…`。
  - `<gitlab>` = `urls.gitlab`：GitLab 连接入口。

## Launch

前置（一次性）：

1. Node.js ≥ 24（仓库 `.node-version` 为 24）。
2. 首次安装或锁文件变化时运行 `npm ci`。安装 Playwright 所需的浏览器可执行文件，或使用本机 Chrome / Edge。
3. `npm run build:web`，生成 `web/`。`web/app.js` 缺失时 `launch` 会拒绝启动。
4. 环境变量 `WAYFINDER_CLI_READS` 不能是 `1`。

命令：

```powershell
$wf = '.agents/skills/verify-wayfinder-graph/scripts/wf-verify.mjs'
$instance = node $wf launch | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$instance.ok) { throw $instance.error }
$run = $instance.runId
```

它做什么：

- 以脱离终端的子进程运行仓库自带的沙箱入口 `scripts/review-product.mjs`（README「Try Locally from Source」的同一入口）。
- 沙箱在 `data/tmp/wf-review-XXXXXX/` 建一个空数据根，再从 `fixtures/index.mjs` 登记的 fixture 填充存储：GitHub 项目 1001 `parkth1026/parking-agents`（101 项）、项目 1002 `workflow-lab`（冲突场景）、GitLab 项目 2390。
- 所有端口由系统分配，全部绑定 `127.0.0.1`。上游是两个本机模拟平台。认证用静态测试令牌，不读 Windows 凭据管理器。
- `launch` 等沙箱打印 URL，再跑完九项体检。任何一项不通过就停掉沙箱，退出码 1。

就绪判定：输出一行 JSON，`ok: true`，`report.checks` 九项全为 `true`。

每个工作树只允许一个活动实例。若启动报告已有实例，保留它并停止本轮操作。保存本轮 `$run`。在同一 PowerShell 会话执行后续命令。

写入：默认关闭。验证新建流程时，把上面的 `node $wf launch` 换成 `node $wf launch --test-writes`。该参数只对临时的模拟上游开启写入，`stop` 后消失。不要对真实平台开启写入。

## Doctor

```powershell
$health = node $wf doctor --run $run | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$health.ok) { throw ($health | ConvertTo-Json -Depth 6) }
```

只读检查包括 `product-version`、`isolated-upstream`、`process-alive`、`hub-health-owned`、`github-identity-verified`、`gitlab-identity-verified`、`github-projects-loaded`、`github-auth-ready`、`data-root-owned`。已启动浏览器时还检查 `browser-owned`。输出还带 `urls`、`writes`、`productVersion`、`evidenceDir`、`browser`。退出码 0 表示实例可用。遇到异常先跑 `doctor`。

## Drive

```powershell
node $wf browser start --run $run
node $wf browser reset --run $run --url "$($health.urls.portfolio)?project=1001&view=billboard"
node $wf browser wait --run $run --sel ".record"
node $wf browser text --run $run --sel "#resultSummary"
```

上面演示列表入口。摘要应为 `47 / 101 项`。继续按功能文件逐条执行，每条 `browser` 命令前加 `node $wf`，末尾加 `--run $run`。浏览器操作和停止实例都必须指定本轮运行 ID。命令失败立即转到 Cleanup。

- `browser start` 启动一个常驻无头 Chromium（先用 Playwright 自带 Chromium，缺失时回退本机 Chrome / Edge，见 `acceptance/lib/browser.mjs`）和一个只听 `127.0.0.1` 的控制端点。默认视口 760×850。
- 会话有状态：页面、登录态和工作区存储在多条命令之间保留。
- 每条命令输出一行 JSON。成功退出码为 0。参数或实例选择错误可返回 2，运行失败返回 1。
- 定位方式二选一：`--role <role> [--name <name>] [--partial] [--nth <i>]`（ARIA 角色与可访问名称，默认整串匹配），或 `--sel <css>`。优先 `--role` / `--name` 和 `data-*` 属性。
- 默认超时 6000 ms，`--timeout <ms>` 覆盖。
- `--path` 相对本次运行的证据目录，不能向上逃逸。

| 命令 | 作用 | 返回字段 |
| --- | --- | --- |
| `goto --url <url>` | 打开页面，等到应用就绪 | `url`、`title` |
| `reset [--url <url>]` | 清掉当前源的工作区状态（筛选、阅读位置、本地备注）并重新打开 | `url`、`title` |
| `reload` | 重新加载当前页 | `url`、`title` |
| `click` | 点击 | `clicked` |
| `fill --value <v>` | 填写输入框 | `filled` |
| `select --value <v>` | 选择下拉项 | `selected` |
| `press --key <k>` | 按键；带定位参数时在目标上按，否则按当前焦点 | `pressed` |
| `wait [--text <regex>] [--state visible\|hidden\|attached]` | 等到定位目标出现；`--text` 按文本过滤 | `count`、`state` |
| `wait --expr <js>` | 等到页面表达式为真 | `value` |
| `count` | 匹配数量 | `count` |
| `text [--all]` | innerText；`--all` 返回每个匹配项 | `text` 或 `texts` |
| `attr --attr <name>` | 属性值 | `value` |
| `input` | 输入框当前值 | `value` |
| `read --expr <js>` | 读页面表达式的值。只用来读状态 | `value` |
| `snapshot --path <file>` | ARIA 快照（YAML）写入文件 | `path`、`bytes` |
| `screenshot --path <file> [--full-page]` | 截图 PNG | `path`、`bytes` |
| `viewport --width <w> --height <h>` | 改视口 | `width`、`height` |
| `errors [--clear]` | 页面异常与 console 错误 | `pageErrors`、`consoleErrors` |
| `url` | 当前 URL | `url` |
| `close` | 关闭浏览器会话 | `closed` |

## Evidence

位置：`data/verify-wayfinder-graph/<run-id>/`（`data/` 已被 Git 忽略）。`launch` 写 `instance.json`、`server.log`；`browser start` 写 `browser.json`、`browser.log`。你写的快照和截图放在该目录的子目录里，例如 `issue-reader/`。

证明标准：

1. 走真实用户路径：只用界面上的控件和 URL。不用 `read --expr` 改应用状态。
2. 证据成对：动作 + 结果状态。每条旅程至少一张 ARIA 快照和一张截图，并用 `text` / `attr` / `wait` 记录可断言的值。
3. 副作用要有第二视图：复制交接 → `read --expr "window.__copied"`；新建 Issue → 列表出现新行，再用 `fetch` 读回 API；本地备注 → `reload` 后值不变。
4. 模拟只在平台边界：沙箱把 GitHub / GitLab 换成模拟上游，其余都是产品代码。证据里注明「本机模拟平台，线上未验证」（仓库验收规则 Map #43）。
5. 推演（dry-run）不能靠名字相信：推演后用列表或 API 核对原单没变。
6. 在功能子目录的 `actions.jsonl` 记录功能 ID、入口、命令、退出码和返回值。检查 `browser errors` 并记录异常。
7. 入口走不通：写出尝试过的命令和未满足的前置条件。不把跳过的入口写成「已验证」。

## Cleanup

```powershell
node $wf stop --run $run
if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $instance.dataRoot)) { throw "清理未完成" }
Get-ChildItem -LiteralPath $instance.evidenceDir -Recurse -File
```

脚本核对临时目录、端口、进程和运行身份。它先关闭浏览器，再请求 Hub 正常退出。浏览器等待 5 秒，Hub 等待 8 秒。身份不符或超时会报错。确认退出后只删除本次临时目录及匹配的 `current.json`。检查截图、快照和动作记录仍在证据目录。

规则：

- 只停自己启动的实例。把 `stop` 放在 `finally` 中。不要 `taskkill /IM node.exe`，不要按进程名杀进程。
- `current.json` 丢了：`stop --run <run-id>` 会读 `data/verify-wayfinder-graph/<run-id>/instance.json`。
- 机器重启后残留的 `data/tmp/wf-review-*`：对应 `instance.json` 还在就用 `stop --run <run-id>`。找不到来源的目录不删，报告给用户。
- 每次失败的尝试之后也跑 `stop`，不让进程和端口滞留。

## 不覆盖的范围

- [桌面打开](./features/desktop-open.md) 只验证本轮 Hub 和连接页。此技能不运行发行打包、发布、插件安装或授权，不读真实数据，不连接真实平台。
- 不驾驭用户用启动器打开的真实实例。
- 独立回归入口有 `node acceptance/run.mjs --suite <name> --run-id <id> --output <file>`（名称见 `suiteModules`）和 `node --test acceptance/v5-*.test.mjs`。
- 桌面套件另需隔离的 Windows x64 环境、浏览器和本机空闲端口 17600 至 17609。Git 历史须包含 `acceptance/lib/desktop-open.mjs` 的 `BEFORE_DESKTOP_OPEN` 基线。测试会构建临时 Windows 包，部分用例使用测试凭据。端口占用或无权使用时，记录缺项。不要停止用户 Hub 或并行跑两套命令。
- `npm run test:desktop-open` 包含本机 Orca 的只读 `plugin validate` 和 `plugin inspect`。窗口交互由受控宿主命令模拟。`npm run test:desktop-open:portable` 仅排除 `acceptance/portable-desktop.mjs` 列出的 5 项宿主检查。它仍需上述环境，不能证明真实宿主通过。

## Helpers

入口为 [scripts/wf-verify.mjs](./scripts/wf-verify.mjs)。全部调用方式已在上面列出。它从自身位置解析仓库根。
