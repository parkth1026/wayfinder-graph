# Wayfinder Graph

[English](README.md) | **简体中文**

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**先完成哪一项，能让更多任务开工？** Wayfinder Graph 在本机汇总 GitHub 和自建 GitLab 的 Issue (事项)。你可以比较不同仓库的任务，推演完成某一项的影响，再把下一项工作连同依赖关系和原单链接交给同事或编程助手。

[Windows 下载](https://github.com/parkth1026/wayfinder-graph/releases/latest) · [免登录试用](#免登录试用)

![两个仓库的事项各影响 3 项下游任务。推演完成搜索接口后，搜索栏和筛选器可以同时开工。右侧展示筛选器的原单和交接入口。](docs/assets/wayfinder-graph.webp)

*应用支持 Windows 10 和 11 x64，默认只读。实际界面为中文。上图用英文展示四个视图，仓库和事项均为虚构。*

1. **比较影响。** 搜索接口和开票规则各影响 3 项工作。先完成搜索接口能让 2 项开工。先确定开票规则能让 1 项开工。
2. **查看目标。** 展开“上线搜索”这个父项，查看搜索接口、搜索栏、筛选器和测试这 4 个子项。
3. **推演依赖。** 假设搜索接口已经完成，搜索栏和筛选器就能并行开发。测试仍需等待筛选器。推演只在本机运行。
4. **阅读与交接。** 沿依赖跳转后，返回原来的阅读位置。可以查看 Markdown 原文，也可以复制带原单链接和阻塞依据的交接文本。

## 免登录试用

在 Windows x64 上安装 Node.js 24 或更高版本。仓库已包含编译好的网页。在 PowerShell 中运行以下命令。

```powershell
git clone https://github.com/parkth1026/wayfinder-graph.git
cd wayfinder-graph
node scripts/demo.mjs
```

打开终端输出的地址。选择**管理仓库范围**，再选择**加入 gitlab**。工作概览会显示两个模拟仓库的 10 个未关闭事项。演示不读取已保存的登录凭据。

在 **Define the search API** 行选择**推演**。`#3` 和 `#4` 现在可以开工，测试仍需等待 `#4`。按[演示步骤](docs/demo.zh-CN.md)追加推演并复制交接文本。回到 PowerShell，按回车键停止演示。

## 安装 Windows 发行包

[Windows x64 发行包](https://github.com/parkth1026/wayfinder-graph/releases/latest)内置 Node.js 24。只需登录你要连接的平台。启动器从 Windows 凭据管理器读取登录凭据。

| 平台 | 连接前执行的命令 |
| --- | --- |
| GitHub.com | `gh auth login` |
| 自建 GitLab | `glab auth login --hostname gitlab.example.com`，请换成你的实例域名 |

当前版本不支持 GitHub Enterprise Server。免登录演示从源码运行，发行包用于连接自己的仓库。

1. 下载同一版本的 [Windows 压缩包](https://github.com/parkth1026/wayfinder-graph/releases/latest/download/wayfinder-graph-windows-x64.zip)和 [SHA256SUMS.txt](https://github.com/parkth1026/wayfinder-graph/releases/latest/download/SHA256SUMS.txt)。
2. 在 PowerShell 中运行 `Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256`。对照 `SHA256SUMS.txt` 核对哈希值。**如果不一致，请停止安装。**
3. 如果 Windows 阻止打开已核对的文件，运行 `Unblock-File .\wayfinder-graph-windows-x64.zip`。将压缩包解压到新目录。
4. 在解压后的 `wayfinder-graph-windows` 目录中运行 `.\WayfinderGraph.cmd --verify`。校验通过后，运行 `.\WayfinderGraph.cmd`。
5. 选择连接。打开**管理仓库范围**并选择仓库。同步后，在**工作概览**中比较各项工作的影响。
6. 运行 `.\Stop-WayfinderGraph.cmd` 停止 Hub (连接管理器) 和它管理的后端。

<details>
<summary>切换账号、诊断问题或导入旧配置</summary>

运行 `WayfinderGraph.cmd` 时可以使用以下参数。

- `--pick` 在终端选择已保存的账号。
- `--diagnose` 不启动服务，直接生成脱敏诊断包。按命令输出的路径找到文件。分享前请检查是否包含私有项目信息。
- `--import-from "<旧版目录>"` 导入旧版配置。
- `--verify` 离线核对文件清单和内置运行时的哈希值。

</details>

## 在 Windows 打开项目或事项（未发布）

以下命令仅适用于包含 `wayfinder.cmd` 的 Windows 构建。旧版下载包仍用 `WayfinderGraph.cmd`。原启动参数、后端脚本、停止脚本、数字项目链接和 `dataset=live` 链接继续可用。

1. 在 PowerShell 中进入解压目录。把 `.\wayfinder.cmd open "<仓库目录或事项网址>"` 中的占位符换成实际路径或链接，再运行命令。要用浏览器打开，请加 `--target browser`。
2. 如果 Hub 提示选择账号，先核对主机和项目。选择匹配的账号，或选**清除目标**取消本次目标。
3. 如果该账号尚未加入项目，选**加入并打开**将项目加入本机清单。选**暂不加入**或按 Esc 取消。加入项目不会授予新建事项或发表评论的权限。

如需使用 [Orca 插件](integrations/orca-wayfinder/README.md)，运行 `.\wayfinder.cmd setup orca` 查看安装指引。加 `--uninstall` 查看卸载指引。两条命令都只显示指引，不安装、授权或卸载插件。状态栏可打开当前事项或工作区。目标不明确时，请选择打开目标。工作区命令保留平台原页。插件不设默认快捷键。

## 常见问题

**为什么解除了阻塞，任务还不能开工？** 工作概览可以跨仓库比较候选事项。每次推演只计算当前项目已收录的关系。应用会把未核实的前置标为未知。未完成的子项或待决策事项也会影响开工。

**推演会关闭远端事项吗？** 不会。远端写入默认关闭。只有显式设置 `WAYFINDER_REMOTE_WRITES=1` 后，后端才允许新建事项或发表评论。推演始终不写入远端。

**开发版何时检查写入权限？** 平台在提交时检查权限。字段提示或可点击的按钮不能证明你有写入权限。未保存的评论只留在当前页面。刷新或离开前，请先存为本地草稿。如果提交结果未决，请先核对平台记录，避免重复提交。

**数据存在哪里？** Hub 和后端只监听 `127.0.0.1`。同步时会访问你选择的平台。本机配置、按账号隔离的快照和滚动日志保存在 `%LOCALAPPDATA%\AES\wayfinder-graph\`。离线时可以阅读已有快照。凭据处理和私密漏洞报告方式见[安全说明](SECURITY.md)。

## 反馈与开发

[报告问题或提出功能建议](https://github.com/parkth1026/wayfinder-graph/issues/new/choose) · [参与贡献](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [版本记录](CHANGELOG.md)

<details>
<summary>开发环境、测试和源码目录</summary>

### 启动开发环境

开发环境需要 Node.js 24 或更高版本和 npm。以下命令启动 GitHub 和 GitLab 模拟服务。开发环境可能读取本机的事项归档。制作公开截图时，请使用[首页演示](docs/demo.zh-CN.md)。

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

启动后在浏览器打开终端输出的 `portfolio` 地址即可操作。想在临时模拟服务上测试新建 Issue 和发表评论时，给 `node scripts/review-product.mjs` 加上 `--test-writes` 参数。按 `Ctrl+C` 停止进程。

### 构建与测试

全量测试需要本机 Orca 校验和检查插件。请使用独立的 Windows x64 环境，确保端口 17600 至 17609 空闲。桌面测试需要 Git 历史中 `BEFORE_DESKTOP_OPEN` 指定的基线，并会构建本地包。没有 Orca 时，可用 `npm run test:desktop-open:portable` 运行桌面子集。它排除 5 项宿主检查。

```powershell
npm ci
npm test
npm run build:web
git diff --exit-code -- web
```

在本地打包并校验可复现的 Windows x64 发行压缩包。

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

### 源码目录

- `server/` 存放零依赖 TypeScript 后端，由 Node.js 24 原生类型擦除直接执行，包含领域内核、HTTP 接口、上游网关、限流令牌桶、轮询调度、日志与诊断。
- `hub/` 存放本机连接管理进程，负责按账号启停后端、协调同一主机的请求限额并汇总多个仓库的数据。
- `launcher/` 存放 Windows 命令行启动器，处理 `--open`、`--pick`、`--verify`、`--diagnose` 和 `--import-from`。
- `shared/` 存放 `server/`、`hub/` 与 `web-src/` 共用的 TypeScript 类型定义。
- `web-src/` 存放前端 TypeScript 源码与 React、Tailwind、shadcn/ui 组件，执行 `npm run build:web` 编译到 `web/`。
- `web/` 存放预编译好的前端静态资源与第三方依赖声明 [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt)。
- `fixtures/` 存放所有测试共用的标准测试数据集与统一入口 `fixtures/index.mjs`。
- `acceptance/` 存放领域逻辑、双平台协议和 Playwright 浏览器自动化验收测试。
- `release/` 存放 Windows x64 发行包打包脚本 `release/build.mjs` 与独立目录复验测试 `release/verify-windows.mjs`。

关键设计决策记录在 [ADR-0001](docs/adr/0001-graph-is-project-star-map.md)、[ADR-0002](docs/adr/0002-layered-node-architecture-and-domain-kernel.md) 和 [ADR-0003](docs/adr/0003-workspace-and-issue-reading.md)。

</details>

## 许可证

Wayfinder Graph 采用 [MIT License](LICENSE) 开源。前端打包涉及的第三方许可证列在 [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt)，Windows 发行压缩包内另附内置 Node.js 运行时的许可证文件 `runtime/LICENSE.txt`。
