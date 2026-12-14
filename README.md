# wayfinder-graph — Windows 本机 GitHub / GitLab Issue 阅读器与项目星图

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](#环境要求)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](#运行开发)

本机优先（local-first）的 Windows x64 Issue 关系工具，运行时零 npm 依赖。
每个本机后端绑定一个平台实例（GitHub 或自建 GitLab）与一套本机认证，通过 Hub（连接管理器）在同一窗口汇总已选仓库，查找 Issue，比较依赖影响，连续阅读正文与讨论，复制交接内容。后端只监听 `127.0.0.1`，不经过任何第三方中转服务器。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（`win32` `x64`） |
| 发行包运行 | 内置 Node.js 24 运行时，无需预装 Node.js 或构建工具 |
| 平台凭据 | 已通过 `gh auth login`（GitHub）或 `glab auth login --hostname <实例>`（GitLab）登录并写入 Windows 凭据管理器 |
| 源码开发 | Node.js `>=24`、`npm` |

## 下载与安装（Windows x64 发行包）

1. 前往 [GitHub Releases](https://github.com/parkth1026/wayfinder-graph/releases) 下载 `wayfinder-graph-windows-x64.zip` 与 `SHA256SUMS.txt`。
2. 校验文件哈希（哈希不匹配时停止使用）：
   ```powershell
   Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256
   ```
3. 如浏览器下载触发 Windows `Mark-of-the-Web`（SmartScreen 提示），核对哈希无误后可执行 `Unblock-File .\wayfinder-graph-windows-x64.zip` 再解压。
4. 完整解压到新目录，运行 `.\WayfinderGraph.cmd --verify` 离线核对内置运行时与 `MANIFEST.json`，随后双击 `WayfinderGraph.cmd` 启动。

## 从工作概览进入原单

1. 双击 `WayfinderGraph.cmd`，选择连接。首次使用时先选择或添加项目。点击仓库名称可切换范围。通过 Hub 打开时，在“管理仓库范围”中加入其他运行中的连接，即可汇总查看。选择只对当前窗口生效。
2. 在“工作概览”比较“新增可开工”和“共影响”。一张单子可能影响多项下游，但完成它后，其他未完成的前置仍可能挡住所有下游。点击“明细”查看原因。点击“推演”检查同时完成多项前置后的结果。推演不会关闭工单。
3. 按 `/` 搜索标题、正文、编号或平台链接。跨仓出现相同编号时，先核对平台与仓库。打开一张单子，沿顶部箭头查看前置和下游。展开“全部关系”核对历史关系，进入“完整星图”追踪多跳路径。
4. 在“正文”和“Markdown”之间切换可核对排版和原文。点击“专注阅读”收起辅助信息。返回上一张单子、回到原列表、回到概览有独立入口。旧的 `?project=…&show=…` 预览链接和 `?project=…&issue=…` 完整页链接仍可使用。
5. 复制交接前核对目标仓库、单号及讨论范围。本地备注和决策保存在此浏览器，可能随交接内容一起复制。请在对外分享前检查正文和备注。草稿需单独提交。

设计取舍见 [ADR-0003](docs/adr/0003-workspace-and-issue-reading.md)。

## 体验产品

1. 开发环境使用 Node 24。首次运行先执行 `npm ci`，再执行 `npm run build:web` 和 `node scripts/review-product.mjs`。
2. 在浏览器打开命令输出的 `portfolio` 地址。选择 GitHub 的 parking-agents，搜索 `#142`，沿箭头打开 `#126`，再返回原单。`github` 和 `gitlab` 地址直接进入单仓。`gitlabScope` 为 `synthetic` 时只提供合成样本。该入口运行正式前端和本机后端，平台与数据均已隔离。
3. 默认只保存本地草稿。加 `--test-writes` 可在临时上游演练新建和评论。按 Ctrl+C 结束。请勿对外分享本机私有归档或截图。

常规后端默认关闭远端写入。仅在获授权的测试环境中为后端进程设置 `WAYFINDER_REMOTE_WRITES=1` 可试用普通新建和评论。后端核对身份、平台回执和回读结果。未决时请核对原平台，避免重发。编辑、删除和关系写入未开放。真实平台验证见[验收边界](docs/product/2026-12-13-wayfinder-90.md)。

## 身份与数据位置（一次定死）

| 标识符                       | 值                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| 产品名 / package.json `name` | `wayfinder-graph`                                                                             |
| 数据根                       | `%LOCALAPPDATA%\AES\wayfinder-graph\`（不随发行包走，换版本不清零）                           |
| 身份子目录                   | `identities\{platform}-{host}-{identityId}\`（键是已验证身份 id；同一人多凭据槽共享一份缓存） |
| `backendId` 前缀             | `wayfinder-graph-`                                                                            |
| HTTP User-Agent              | `wayfinder-graph/{version}`（全部上游请求路径）                                               |
| 发行包 / ZIP                 | `wayfinder-graph-windows` / `wayfinder-graph-windows-x64.zip`                                 |
| 双击入口                     | `WayfinderGraph.cmd` / `Stop-WayfinderGraph.cmd` / `WayfinderGraph-Backend.cmd`               |
| 版本号唯一源                 | `package.json`（MANIFEST 与 /api/diagnostics 与之逐字一致）                                   |
| 日志                         | `%LOCALAPPDATA%\AES\wayfinder-graph\logs\backend-YYYY-MM-DD.log`（按天滚动、token 脱敏）      |

## 结构

- `server/` — TypeScript 后端（node 24 type stripping 直接运行，无需构建；运行时零依赖）：
  一后端 = 一平台实例 + 一套本机认证 + 一个数据目录。
  - `lib/credentials.ts` + `wincred.ps1` — Windows 原生凭据（`glab:<实例>:token:<账号>`、`gh:github.com:<账号>`）
  - `lib/outlet.ts` + `lib/gateway.ts` — 上游收口：条件请求（ETag 键排除每轮变动参数）、令牌桶（落盘跨重启）、
    并发上限、Retry-After 下限
  - `lib/scheduler.ts` — 后端调度（退避阶梯、SSE 消费者追踪、no-consumer idle）
  - `lib/logger.ts` / `lib/diagnose.ts` — 滚动日志（脱敏）与一键诊断包
- `shared/types.ts` — 前后端单一类型源
- `web-src/` 包含 TypeScript 前端和 `studio/` 下的 React、shadcn/ui 组件。运行 `npm run build:web` 将组件、样式和 Markdown 解析器打包到 `web/`。使用发行包无需安装开发依赖。
- `launcher/` — 默认启动或复用 Hub。`--pick` 选择身份，`--import-from` 导入旧包配置，`--verify` 核对发行清单，`--diagnose` 生成诊断包。
- `acceptance/` — 验收（确定性双平台 mock + Playwright 真实浏览器）；`lib/fs-audit.mjs` 是独立写盘审计预加载，
  只在验收里经 `node --import` 挂上，不进产品
- `fixtures/` — [统一测试数据入口与规范](fixtures/README.md)：规范化 Issue 数据及受控平台 API/容量工厂；开发、回归、功能和界面测试共用
- `release/` — Windows x64 发行包构建（内置 `node.exe` v24、本仓库 `LICENSE` 与 `runtime/LICENSE.txt`）
- `docs/` — 架构决策记录（ADR）、产品验收规则与研究原型数据

## 运行（开发）

```bash
npm run test:fixtures      # 规范化 Issue fixtures 的公开数据门禁（离线）
npm run test:fixtures:full # 加本机 GitLab 归档；缺失则失败
npm run typecheck          # 前后端全部 TS 类型检查
npm run build:web          # 前端预构建
node server/index.ts --data-dir <dir> [--port N] [--init-glab-native <url>|--init-github]
node launcher/launcher.ts  # 默认数据根 %LOCALAPPDATA%\AES\wayfinder-graph
```

## Windows x64 发行与复验

在同一份源码的独立目录运行以下 PowerShell 命令。先用 `node -v` 确认 Node ≥24。重建同一 ZIP 需使用相同的 Node 二进制和 Windows 压缩环境。本轮使用 Node 24.19.0。打包前请对照仓库中的 `web/`，确认没有未提交的构建差异。

```powershell
npm ci
npm run typecheck
npm run build:web
git diff --exit-code -- web
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
$env:GRAPH_PACKAGE_DIR = (Resolve-Path dist-release/wayfinder-graph-windows).Path
node --test hub/verify-control.mjs
```

1. 任一命令失败时停止交付。构建重编前端并核对文件内容。若发行目录已经存有 `data/`，请把 `GRAPH_RELEASE_DIR` 指向 `dist-release/` 下的空子目录，并相应修改上述两个路径。
2. 发行测试会从两个工作副本重建 ZIP，比较 SHA-256，并在解压副本核对清单、启动、复用、停机与故障诊断。省略 `GRAPH_RELEASE_ZIP` 时只验证临时构建。
3. Hub 测试用包内运行时启动正式启动器、Hub 和后端。它使用本机模拟的 GitHub、GitLab 与 CLI，不使用真实凭据。此结果不代表线上验证。
4. 使用发行包时，先核对 ZIP 与交付回执的 SHA-256。完整解压后运行 `WayfinderGraph.cmd --verify`，离线核对清单所列文件。请妥善保管包含本机路径和身份信息的诊断包。

## 使用要点

- 双击 `WayfinderGraph.cmd`，启动或复用本机 Hub。浏览器打开连接页，后端验证身份。需要在控制台选择身份时用 `--pick`。
- 启动器优先沿用该身份上次的端口，窗口地址稳定。浏览器装有离线壳（Service Worker）并按身份缓存首屏快照：
  后端没跑或还没就绪时，窗口先显示「离线数据 · 正在连接」的快照，后端就绪后自动更新。
- 首屏状态：骨架 → 连接中 → 超过 2.5s 转超时 → 15s 转失败（带日志位置与 `--diagnose` 命令，仍在后台重试）；
  接上早已在跑的后端且有快照时直接就绪，并提示没有重演首次同步。
- 顶部「切换连接…」列出本机登记的连接（平台 + 实例 + 身份），在跑的可本窗口切换或新窗口打开；
  未启动的连接用 `WayfinderGraph.cmd --pick`。选择器只重新验证选中的那一个槽。
- 升级时先备份数据，再解压到新目录。早期包可用 `--import-from <旧包路径>` 导入配置。遇到同名身份时保留现有配置，可用 `--data-root <独立目录>` 单独核对。缓存会重新拉取。
  同身份上跑着其他版本或其他包的后端时请求让位（≤3s），不响应报 PID 与端口，不强杀；
  从旧包导入的登记只留档（`backends.json` 的 `legacyBackends`），不参与复用或接管。
- 同步：窗口经 SSE 订阅，后端按 15s→300s 退避阶梯轮询；列表只有第 1 页带条件请求，空闲轮 304 以 1 次请求收工；
  删除用 X-Total 计数对账，兜底轮第 1 页 304 且总数一致时 1 次请求收工，否则无条件枚举全部页对账。
  自动轮按项目核算最近一小时的上游请求，预计超过 60 次时顺延；手动刷新不受顺延。
  限流（429，或 GitHub 带限流头的 403）的 Retry-After 按秒数或 HTTP-date 生效，缺省时保守等 60s；
  令牌桶落盘，重启读回最多补 5 分钟的量。
- 诊断：`WayfinderGraph.cmd --diagnose` 不需要后端在跑，产出脱敏 zip 并自报脱敏计数（桌面，没有桌面时在
  `diagnostics\`）；界面「显示 → 诊断」等价入口，包放在数据根 `diagnostics\`。
- 死因：日志器先于业务模块就位，配置损坏、端口被占、模块加载失败都以 `startup failed` 落盘；
  被外部强制结束的进程在下次启动时补记「上一次运行没有退出记录」（带 PID 与最后心跳）。
- `--slot-prefix <p>` 只收窄凭据发现范围（受控验收用），不强制进入选择器。

## 验收（七条产品化契约）

以下命令都在仓库根目录执行：

```bash
node acceptance/run.mjs --suite identity       --run-id ac001 --output data/verify/ac001.json
node acceptance/run.mjs --suite budget         --run-id ac002 --output data/verify/ac002.json
node acceptance/run.mjs --suite latency        --run-id ac003 --output data/verify/ac003.json
node acceptance/run.mjs --suite scheduling     --run-id ac004 --output data/verify/ac004.json
node acceptance/run.mjs --suite supportability --run-id ac005 --output data/verify/ac005.json
node acceptance/run.mjs --suite ruler          --run-id ac006 --output data/verify/ac006.json
```

## 安全、贡献与许可证

- **安全披露**：请勿公开提交安全漏洞，详见 [SECURITY.md](SECURITY.md)。
- **参与贡献**：开发环境、构建一致性与测试规范见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- **变更记录**：见 [CHANGELOG.md](CHANGELOG.md)。
- **开源许可证**：本项目采用 [MIT License](LICENSE)；前端打包依赖声明见 [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt)，Windows 发行包另附内置 Node.js 运行时许可证 `runtime/LICENSE.txt`。
