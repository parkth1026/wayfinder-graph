# Wayfinder Graph

[English](README.md) | **简体中文**

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](#环境要求)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](#开发与验证)

**本机优先（local-first）的 Windows x64 GitHub / GitLab Issue 阅读器、多仓工作概览与依赖星图工具。**

Wayfinder Graph 运行时**零 npm 依赖**。每个本机后端绑定一个平台实例（`github.com` 或自建 GitLab）与一套本机凭据；通过本机 Hub（连接管理器）在同一窗口汇总已选仓库，对比阻塞影响、推演解除阻塞路径、连续阅读正文与讨论，并复制可核验的交接内容。所有服务只监听 `127.0.0.1`，不经过任何第三方中转服务器。

---

## 界面预览

### 工作概览与影响对比
![工作概览](docs/assets/portfolio-overview.png)

### 依赖星图与假设推演
![依赖星图](docs/assets/star-map.png)

### 连续阅读器与交接复制
![Issue 阅读器](docs/assets/issue-reader.png)

---

## 核心能力

- **多仓工作概览**：在同一视图对比「新增可开工」与「共影响」，展开查看被挡原因，并通过「推演」模拟同时完成多项前置后的下游变化（不修改远端工单）。
- **依赖星图**：追踪前置阻塞与下游间接影响路径，支持按层对比完整标题，明确隔离未收录及跨仓未知前置。
- **连续阅读与交接**：沿顶部关系箭头连续跳转父项、前置和下游，支持渲染正文与 Markdown 原文切换、专注阅读、逐层返回恢复滚动与焦点，以及一键复制带关系依据的交接摘要。
- **本机优先与默认只读**：直接复用 Windows 凭据管理器中的 `gh` / `glab` 登录凭据，按身份隔离本地缓存并支持离线只读壳；远端写入默认关闭，仅在显式设置 `WAYFINDER_REMOTE_WRITES=1` 时启用受控新建与评论。

架构与设计取舍见 [ADR-0001](docs/adr/0001-graph-is-project-star-map.md)、[ADR-0002](docs/adr/0002-layered-node-architecture-and-domain-kernel.md) 与 [ADR-0003](docs/adr/0003-workspace-and-issue-reading.md)。

---

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（`win32` `x64`） |
| 发行包运行 | 内置 Node.js 24 运行时（`runtime/node.exe`），无需预装全局 Node.js |
| 平台凭据 | 已通过 `gh auth login`（GitHub）或 `glab auth login --hostname <实例>`（GitLab）写入 Windows 凭据管理器 |
| 源码开发 | Node.js `>=24`、`npm` |

---

## 快速上手（Windows x64 发行包）

1. 前往 [GitHub Releases](https://github.com/parkth1026/wayfinder-graph/releases/latest) 下载 `wayfinder-graph-windows-x64.zip` 与 `SHA256SUMS.txt`。
2. 解压前核对压缩包 SHA-256 哈希（哈希不一致时停止使用）：
   ```powershell
   Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256
   ```
3. 如浏览器下载触发 Windows `Mark-of-the-Web`（SmartScreen 提示），确认哈希一致后解除锁定再解压：
   ```powershell
   Unblock-File .\wayfinder-graph-windows-x64.zip
   ```
4. 完整解压到新目录，离线校验清单后启动：
   ```powershell
   .\WayfinderGraph.cmd --verify
   .\WayfinderGraph.cmd
   ```
5. 停止 Hub 与全部已登记后端：
   ```powershell
   .\Stop-WayfinderGraph.cmd
   ```

常用启动器参数：
- `--pick`：在控制台交互选择本机凭据槽。
- `--diagnose`：无需启动服务，直接生成脱敏诊断包（`diagnostics/*.zip`）。
- `--import-from "<旧包目录>"`：从早期版本导入配置到 `%LOCALAPPDATA%\AES\wayfinder-graph\`。
- `--verify`：离线核对 `MANIFEST.json` 所列文件与内置运行时哈希。

---

## 从源码体验（隔离沙盒）

无需真实仓库或凭据，直接用确定性模拟 GitHub / GitLab 上游体验完整界面与本机后端：

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

在浏览器打开命令输出的 `portfolio` 地址即可体验。添加 `--test-writes` 可在临时模拟上游演练新建和评论。按 `Ctrl+C` 退出。

---

## 安全与数据存储

- **仅限回环监听**：Hub 与所有后端严格绑定 `127.0.0.1`。
- **不落盘明文令牌**：凭据从 Windows 凭据管理器读取；日志与诊断包自动脱敏令牌和认证头。
- **本地数据目录**：`%LOCALAPPDATA%\AES\wayfinder-graph\`（不随发行包走，升级不丢数据）。
  - 身份缓存：`identities\{platform}-{host}-{identityId}\`
  - 滚动日志：`logs\backend-YYYY-MM-DD.log`
- **默认只读**：常规运行禁止远端写回，仅在受控测试或显式开启 `WAYFINDER_REMOTE_WRITES=1` 时开放普通新建与评论。

漏洞私密上报方式见 [SECURITY.md](SECURITY.md)。

---

## 仓库结构

- `server/` — 零依赖 TypeScript 后端（Node 24 原生类型擦除直跑）：领域内核、HTTP API、上游网关、限流令牌桶、轮询调度、滚动日志与诊断包。
- `hub/` — 本机连接管理器：管理多身份后端生命周期、共享主机限额与多仓聚合。
- `launcher/` — Windows 启动入口（`--open`、`--pick`、`--verify`、`--diagnose`、`--import-from`）。
- `shared/` — 前后端共享 TypeScript 类型源。
- `web-src/` — 前端 TypeScript 源码与 React + shadcn/ui 组件（运行 `npm run build:web` 预构建到 `web/`）。
- `web/` — 确定性预构建前端静态产物与 `THIRD-PARTY-NOTICES.txt`。
- `fixtures/` — 统一测试数据规范与唯一入口（`fixtures/index.mjs`）。
- `acceptance/` — 领域逻辑、双平台协议与 Playwright 真实浏览器验收套件。
- `release/` — 可复现 Windows x64 发行包构建器（`release/build.mjs`）与隔离复验测试（`release/verify-windows.mjs`）。

---

## 开发与验证

```powershell
npm ci
npm test                 # 运行 typecheck + 公开夹具门禁 + 核心领域测试
npm run build:web        # 从 web-src/ 重建 web/
git diff --exit-code -- web
```

### 构建并复验 Windows x64 发行包

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

---

## 贡献与开源许可证

- **参与贡献**：见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- **变更记录**：见 [CHANGELOG.md](CHANGELOG.md)。
- **开源许可证**：本项目采用 [MIT License](LICENSE)；前端打包依赖声明见 [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt)，Windows 发行包另附内置 Node.js 运行时许可证 `runtime/LICENSE.txt`。
