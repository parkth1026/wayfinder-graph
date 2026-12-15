# Wayfinder Graph

[English](README.md) | **简体中文**

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Wayfinder Graph 是一个运行在 Windows x64 本机的网页端界面与 Node.js 24 后端，用来阅读 GitHub 和自建 GitLab 的 Issue，并查看跨仓库的阻塞关系。后端运行时没有第三方 npm 依赖。

本机 Hub 会把你选中的仓库汇总到同一个浏览器页面。你可以查看哪些 Issue 被前置卡住，对比单张 Issue 完成后直接放开的数量与下游受影响总数，并单独识别未收录或跨仓库的未知前置。推演模式只在本机计算多张前置完成后的解锁结果，不会改动远端 Issue。阅读页顶部提供父项、前置和下游跳转链接，支持切换渲染后的正文与 Markdown 原文，后退时恢复原先的滚动位置与键盘焦点，也能直接复制带链接和阻塞依据的纯文本交接记录。

## 环境要求

运行环境需要 Windows 10 或 Windows 11 的 `x64` 系统，并提前在 Windows 凭据管理器中保存登录状态：GitHub 运行 `gh auth login`，自建 GitLab 运行 `glab auth login --hostname <实例域名>`。

Windows 发行压缩包内置了 Node.js 24 的 `runtime/node.exe`，解压即可运行，不需要全局安装 Node.js。拉取源码直接运行或开发则需要 Node.js `>=24` 和 `npm`。

## 安装与运行 Windows 发行包

1. 在 [GitHub Releases](https://github.com/parkth1026/wayfinder-graph/releases/latest) 下载 `wayfinder-graph-windows-x64.zip` 和 `SHA256SUMS.txt`。
2. 解压前用 `Get-FileHash` 核对压缩包的 SHA-256 哈希值，若与 `SHA256SUMS.txt` 不一致请停止使用。
3. 若浏览器下载的文件带有 Windows SmartScreen 锁定标记，核对哈希一致后运行 `Unblock-File` 解除锁定。
4. 将压缩包完整解压到新建目录，进入该目录后先运行 `.\WayfinderGraph.cmd --verify` 离线校验文件清单，再运行 `.\WayfinderGraph.cmd` 启动。
5. 需要退出时，运行 `.\Stop-WayfinderGraph.cmd` 关闭 Hub 和已登记的后端进程。

```powershell
Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256
Unblock-File .\wayfinder-graph-windows-x64.zip

# 解压到新建目录并进入该目录后执行：
.\WayfinderGraph.cmd --verify
.\WayfinderGraph.cmd

# 停止服务：
.\Stop-WayfinderGraph.cmd
```

`WayfinderGraph.cmd` 还支持以下命令行参数：

- `--pick` 在终端交互选择 Windows 凭据管理器里的账号。
- `--diagnose` 不启动服务，直接向 `diagnostics/` 目录生成脱敏后的诊断压缩包 `diagnostics/*.zip`。
- `--import-from "<旧版目录>"` 把旧版包目录里的配置导入 `%LOCALAPPDATA%\AES\wayfinder-graph\`。
- `--verify` 离线核对 `MANIFEST.json` 记录的文件哈希与内置运行时哈希后退出。

## 用模拟服务试跑源码

不需要连接真实仓库或准备账号凭据，可以直接用仓库自带的本地模拟 GitHub 与 GitLab 服务跑通界面和后端：

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

启动后在浏览器打开终端输出的 `portfolio` 地址即可操作。想在临时模拟服务上测试新建 Issue 和发表评论时，给 `node scripts/review-product.mjs` 加上 `--test-writes` 参数。按 `Ctrl+C` 停止进程。

## 安全与本地存储

Hub 和所有后端进程只监听 `127.0.0.1`。后端直接读取 Windows 凭据管理器中的令牌，不在磁盘上写入明文令牌，日志与诊断压缩包也会自动脱敏令牌和认证请求头。

本地缓存、配置和日志统一存放在 `%LOCALAPPDATA%\AES\wayfinder-graph\` 目录下，替换发行包目录不会丢失已有数据：

- `identities\{platform}-{host}-{identityId}\` 按平台、主机和账号分开保存本地快照缓存，断网时仍可打开只读界面。
- `logs\backend-YYYY-MM-DD.log` 按天保存后端滚动日志。

远端写入默认关闭。只有在启动后端进程时显式设置环境变量 `WAYFINDER_REMOTE_WRITES=1`，后端才会允许向远端仓库新建 Issue 或发表评论。安全漏洞上报方式见 [SECURITY.md](SECURITY.md)。

## 开发与目录结构

拉取源码后运行类型检查、公开测试夹具校验与领域测试：

```powershell
npm ci
npm test
npm run build:web
git diff --exit-code -- web
```

在本地打包并校验可复现的 Windows x64 发行压缩包：

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

仓库主要目录分工如下：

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

## 参与贡献与许可证

开发协作流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，社区行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)，版本变更记录见 [CHANGELOG.md](CHANGELOG.md)。

Wayfinder Graph 采用 [MIT License](LICENSE) 开源。前端打包涉及的第三方许可证列在 [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt)，Windows 发行压缩包内另附内置 Node.js 运行时的许可证文件 `runtime/LICENSE.txt`。
