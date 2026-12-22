# Context Snapshot: 2026-12-17-desktop-agent-seamless-open

- 创建：2026-12-17T00:18:00Z
- 分片来源：`1-interview/facts/orca-and-os-host-probe.md`、`1-interview/facts/hub-and-launcher.md`、`1-interview/facts/spa-routing-and-url-parsing.md`、`1-interview/facts/verification-infra-and-repo-rules.md`

## 任务陈述

> 档案读法：页首“开放歧义 3”来自旧版第 4 轮 C3-Q1、C3-Q2、C3-Q3。原始记录用 user 保存选项 A，导出器仅从 user_choice 等字段读取选择题答案。三项均已决。按结构与状态验收，浏览器连跑三轮并使用受控宿主，热态与冷启上限分别为 1500 和 8000 毫秒。详见交付契约。原始问答保持不变。

2026-12-17 修订指令「按你的建议 重新修订 contract  原型和业务流程图  做完后再复审一遍。」保留原始链接。已收录且无歧义时，聊天经过原页共两次点击，当前工作区一次打开。插件传递意图，启动层独占浏览器导航。仅限本地模拟验证。补充核验见 [修订证据](facts/desktop-v2.md)。

原始讨论
我们来讨论 详细方案 。

（第 1 轮主题确认 `Q0` 锁定目标：Agent 桌面端（Orca 等）无缝打开 Wayfinder Graph——覆盖对话内 Issue 链接直达阅读器/星图，以及当前活跃仓库一键打开项目主页。）

## 用户提出的方案
未在当前会话直接提出；9 分钟前本机关联审查会话（`session://01a27f8e`）曾评估过一份候选草案（常驻固定端口 `17600` 的 `GET /go/<raw-url>` 网关 + 全局 Agent Prompt 链接改写规则 + Orca 状态栏薄插件），本阶段已对照当前仓库源码与本机 Orca `1.4.311` 二进制重新独立核验其全部事实前提。

## 意图假设
用户在日常 AI 协作研发中有两条高频阅读路径存在断点：
1. **路径 1（Issue 链接直达）**：Agent 在对话（主要是 Orca，兼顾其他桌面客户端与外部浏览器）中输出 GitHub 或 GitLab Issue 链接（如 `https://git.51vr.local/group/proj/-/issues/42`），点击后目前只打开原始平台网页，缺少 Wayfinder Graph 的依赖星图上下文与高速阅读器。用户需要快速、自然地将该 Issue 在 Wayfinder Graph 中打开（最好直接呈现在 Orca 右侧内嵌浏览器分栏），且**不能**把 `127.0.0.1` 死链污染进 `git commit`、PR/MR 描述或 Issue 评论，也不能因 Hub 未启动、端口顺延或连接停止而卡死。
2. **路径 2（当前活跃项目一键进主页）**：在 Orca 的某个仓库/worktree 工作时（手头没有现成 Issue 链接），一键在右侧打开该仓库在 Wayfinder Graph 中的项目视图。

## 已查事实
| 事实 | 出处 | 分类 |
| --- | --- | --- |
| 本机安装并运行 Orca `1.4.311`，环境变量已暴露 `ORCA_CLI_COMMAND`；CLI 原生支持 `orca tab current --json`、`orca tab list --json`、`orca goto --page <id> --url <url>` 与 `orca tab create --url <url> --split right --focus --worktree <selector>`（右侧已有浏览器分栏时自动复用分栏，不切换当前 worktree）。 | `1-interview/facts/orca-and-os-host-probe.md` | Fact |
| Orca 聊天 Markdown 渲染器（`CommentMarkdown` + `MarkdownPreview`）使用 `rehype-sanitize` 与 `defaultUrlTransform`，仅放行 `http`、`https`、`mailto`、`irc(s)`、`xmpp`、`file`；**任何 `wayfinder://` 自定义协议链接在 Orca 聊天气泡中都会被直接剥离 `href` 失效**。 | `app.asar.unpacked/out/renderer/assets/CommentMarkdown-N4pzD4eM.js`、`MarkdownPreview-BPOwOsbi.js` | Fact |
| Orca Plugin Manifest v2（Host API `1.10`）无右键上下文菜单与浏览器导航拦截钩子，Host RPC 也无浏览器标签 API；但其 `trusted-worker` 运行在真实独立 Node 进程（`plugin-host-entry.js`）中，**不封禁** `node:child_process`，可直接 `execFile` 调 `orca.exe` CLI 与本地 `wayfinder` CLI（首次启用需用户执行一次 `--approve <fingerprint>`）。 | `app.asar.unpacked/out/main/plugin-host-entry.js`、`orca-plugin-authoring` SKILL.md | Fact |
| Orca 内嵌 Chromium 浏览器当前已开启未打包扩展支持（`orca extension list --json` 返回 `active: true`），支持 `orca extension reload --path <dir>`；Windows 注册表 `HKCU\Software\Classes\wayfinder` 当前未注册。 | `1-interview/facts/orca-and-os-host-probe.md` | Fact |
| 仓库当前无全局 CLI `bin` 字段，绿色发行包根目录仅有 `WayfinderGraph.cmd`（末尾写死 `pause`，外部程序调用会阻塞）、`WayfinderGraph-Backend.cmd` 与 `Stop-WayfinderGraph.cmd`；`launcher/launcher.ts` 当前不接受目标 URL 或仓库路径参数，Hub 模式固定打开 `http://127.0.0.1:${port}/`。 | `package.json:1-42`、`release/build.mjs:130-188`、`launcher/launcher.ts:63-74,1386,1415` | Fact |
| Hub 绑定 `127.0.0.1` 的 `17600..17609` 动态顺延端口（可由 `GRAPH_HUB_PORT` 覆盖），实际端口原子写入 `<dataRoot>/runtime/hub.json`；`originOk()` 强制要求 `Host === 127.0.0.1:${port}` 且非空 `Origin` 严格同源；全部 `GET` 端点零副作用，进程启动唯一收口在 `POST /api/hub/connections/start`。 | `hub/lib/server.ts:171-284,318-332`、`server/lib/registry.ts:51-60,174-186` | Fact |
| 当连接处于 `stopped` 时，访问 `/c/{connectionId}/...` 返回 `hub/web/starting.html`，该页面显示「连接的后端已停止」且**必须人工点击 `#restartBtn`** 才发送 `POST /api/hub/connections/start`，不会自动拉起后端；就绪后通过 `location.replace(location.pathname + location.search)` 保留深链参数进入 SPA。 | `hub/lib/server.ts:437-461`、`hub/web/starting.html:116-158,194-196` | Fact |
| 无尾斜杠访问 `/c/{connectionId}` 的 `301` 重定向会丢弃 `url.search`；未知路径回落 `hub/web/index.html` 时，`hub.js` 的 `autoEnter` 会直接跳 `/c/{id}/` 抹掉原路径与查询参数。 | `hub/lib/server.ts:400-409,587-615`、`hub/web/hub.js:250-265` | Fact |
| SPA 已具备深链契约 `?project=<id-or-path>&view=graph&issue=<iid>`（展开星图背景 + 全屏阅读器；加 `focus=` 会额外激活推演路径模式）；但当 `?project=` 未在当前连接 `ctx.projects` 收录时，`applyRoute()` 立即 `resetForProject(null)` 并提前返回静态无项目空页面，静默丢弃项目名与 Issue 号（仅旧版 `?dataset=live&repo=...` 有「加入并打开」确认弹窗）。 | `web-src/app.ts:332-463,986-1005` | Fact |
| 仓库目前没有从完整 GitHub/GitLab Issue URL 反向提取 `{ host, platform, projectPath, iid }` 的通用解析器；后端 `parseProjectPath()` 若收到带 `/issues/12` 后缀的 URL 会把整段路径当作仓库名打上游导致 `404 PROJECT_UNAVAILABLE`。 | `server/lib/api.ts:1430-1444,1778-1799` | Fact |
| 按身份选择的项目清单（及运行态 `GET /api/projects`）为纯本地读取、零上游请求；而添加新项目 `POST /api/projects` 必然触发交互级上游请求（`getProject` + 权限与 Issue 访问核验）并持久化写入对应身份的清单。 | `server/lib/api.ts:1354-1372,1425-1505`、`hub/lib/manager.ts:1-3` | Fact |
| 阅读器 `reader.ts` 已提供「打开原页」能力（点击元数据栏 `{projectName} ↗` 展开 `#gitlabOriginal` 外链，以 `target="_blank"` 打开 `data.issue.webUrl`）。 | `web-src/reader.ts:1358,1505-1520` | Fact |
| 根 `.gitignore:9` 直接整目录忽略 `.aes-workflow/` 且无 `!.aes-workflow/grilling/` 取反，导致 `session.mjs` 报告 `FORMAL_FILE_IGNORED`。 | `.gitignore:9`、`1-interview/facts/verification-infra-and-repo-rules.md` | Fact |

## 验证基建候选池
1. **`npm run typecheck`（`tsc -p tsconfig.typecheck.json`）** — 覆盖 `server/`、`launcher/`、`hub/`、`shared/`、`web-src/` 全部 TS/TSX 类型检查；秒级完成，零外部依赖，适合作为静态门禁。
2. **新增/扩展 `node --test` 定向单测与受控子进程集成测试（复用 `acceptance/lib/mockSource.mjs` + `mock-github.mjs` + `--data-root` 临时目录 + `GRAPH_HUB_PORT=0`）** — 直接实测 URL/Git remote 解析器、多连接匹配、冷启动 Hub 端口发现、`stopped` 连接通过 `POST /api/hub/connections/start` 唤醒及伪造 `orca` CLI 可执行文件的参数回执断言；秒级完成，完全隔离 `%LOCALAPPDATA%` 与真实网络。
3. **Playwright 无头浏览器端到端验收（复用 `acceptance/lib/review-workspace.mjs` / `acceptance/lib/browser.mjs`）** — 验证未收录项目深链确认流、多连接选择流及 `?project=<id>&view=graph&issue=<iid>` 落入星图+阅读器终态；耗时约 5–15s，需遵守 `fixtures/index.mjs` 唯一测试数据源规范（`npm run test:fixtures` 防复制漂移）。
4. **`npm run build:web` + `git diff --exit-code -- web`** — 若修改 `web-src/`，CI 强制要求重新构建前端产物并保持零未提交差异；耗时约 3–5s。
5. **`orca.exe plugin validate <dir> --json` 与 `orca.exe plugin test / check <dir> --json`** — 若交付包含 Orca 插件，本机 `orca.exe`（`1.4.311`）自带无沙盒插件 manifest 校验、Host 调用静态校验与单测运行器；耗时 1–3s（注：GitHub Hosted CI 环境未装 Orca，CI 内跑纯 Node 单测，本机交接门禁可跑 `orca.exe plugin validate/test`）。
6. **重量级发行包验证 `node --test release/verify-windows.mjs`** — 若修改 `release/build.mjs`（如新增无阻塞 `wayfinder.cmd`），该测试会完整复制源码与 `node_modules` 组装绿色包并验证启动器闭环；I/O 代价高（数十秒级），仅在触及 `release/build.mjs` 时按需运行。

## 术语冲突
- **「连接（Connection）」vs「身份目录（Identity Directory）」**：在 Hub API（`GET /api/hub/connections`）与 URL `/c/<connectionId>/` 中称为 `connectionId`（格式 `wayfinder-graph-${dirName}`），在 `server/lib/registry.ts` 中对应单个 `AccessContext` 数据目录。本文档统一称 `connectionId (连接标识)`。
- **`WayfinderGraph.cmd` vs `wayfinder` CLI**：现有绿色包双击入口 `WayfinderGraph.cmd` 末尾含阻塞式 `pause`（面向资源管理器双击看报错），不能直接作为供程序/终端调用的 CLI；本文档将面向终端、插件与协议调用的无阻塞命令行入口统称为 `wayfinder CLI`。

## 四分类
- **Fact**：
  - Orca `1.4.311` 聊天渲染器剥离 `wayfinder://` 自定义协议，`trusted-worker` 插件支持 `node:child_process` 调用 `orca.exe` 与本地 CLI，内嵌浏览器支持未打包 MV3 扩展。
  - Hub 端口在 `17600..17609` 动态顺延并记录于 `runtime/hub.json`；`GET` 路由零副作用；`starting.html` 对 `stopped` 连接不自动发 `POST /start`。
  - SPA `?project=&view=graph&issue=` 在项目未收录时会静默重置为空状态页；全仓尚无通用 Issue URL 反向解析器。
  - 根 `.gitignore:9` 当前遮蔽 `.aes-workflow/grilling/`。
- **User decision（第 1–2 轮已全部锁定）**：
  - `Q0=A`：锁定「Agent 桌面端（Orca 等）无缝打开 Wayfinder Graph（对话内 Issue 链接直达 + 当前活跃仓库一键打开项目主页）」详细方案。
  - `D1–D6=ok`：单一本地解析器状态机（读 `runtime/hub.json` 发现端口、冷态复用 `startHubFlow()`、经 `POST /api/hub/connections/start` 唤醒 `stopped` 连接、无常驻守护）；保持 Hub `GET` 纯只读零副作用；不设全局 Agent 聊天链接改写规则；URL 解析支持 GitHub 与 GitLab 多级子组及 `/-/work_items/N` 并显式拦截 PR/MR；单 Issue 跳 `?project=<numericId>&view=graph&issue=<iid>`、项目主页跳 `?project=<numericId>&view=graph`；Git remote 优先取 `origin`、单 remote 兜底、多 remote 无 `origin` 显式报错并支持 `--remote <name>`。
  - `C1=confirm`：新增无阻塞 `wayfinder` CLI 子命令入口（含 `open`、`setup orca`）及绿色发行包无 `pause` 的 `wayfinder.cmd`，保留双击入口 `WayfinderGraph.cmd` 不变。
  - `C2=confirm`：授权迁移仓库根 `.gitignore` 放行 `.aes-workflow/grilling/` 正式交付物（保留过程目录与 `artifacts/workflow-interview/` 忽略）。
  - `Q1=A`（经 `2-prototype` 第 3 轮修订移除默认快捷键）：交付 `wayfinder open` CLI 核心 + Orca 状态栏与命令面板薄插件（不默认注册全局快捷键；智能识别当前内嵌浏览器平台标签页或活跃 worktree 仓库）；**不做** Windows 注册表 `wayfinder://` 协议，**不做** Chromium 浏览器扩展。
  - `Q2=A`：优先零上游扫描同实例各连接的身份归属清单 匹配连接；单连接未收录项目时保留深链参数进入前端弹「加入并打开」确认框（点击才调 `POST /api/projects`），多账号连接无法本地唯一裁决时展示带目标上下文的连接选择页供显式点选（绝不静默猜账号或自动落库）。
  - `Q3=A`：Orca 薄插件源码与测试统一收口在本仓库 `integrations/orca-wayfinder/` 随版本库与绿色发行包共管，由显式 `wayfinder setup orca` 命令检查状态并输出安装/卸载指引，授权指纹仅取自宿主安装请求（日常 `open` 不静默写宿主）。
  - `Q4=A`：Orca 内嵌浏览器采用「原页接管 + 同 worktree 单 Wayfinder 标签页复用」策略（当前激活页是被接管的平台原页则原位跳转保留后退栈；否则复用当前 worktree 已有 Wayfinder 标签页；皆无才 `--split right --focus` 新建；CLI 另留 `--new-tab` 参数）。
- **Agent-owned**：
  - URL 与 Git remote 解析器的内部正则/状态机结构、错误码枚举与单元测试组织。
  - CLI 到 Hub/Backend 的本地健康轮询间隔、超时阈值与内部模块拆分路径。
  - 在保持现有视觉 token 前提下，未收录项目确认弹窗与多连接选择视图的具体 DOM 实现细节。
- **Blocked**：
  - 当前无硬阻塞项（注：若最终启用 Orca 代码型插件，根据 Orca 安全模型，实际安装进用户正在运行的 Orca 实例时需带 `--approve <fingerprint>` 指纹确认，构建与 `plugin validate/test` 验收本身不阻塞）。

## 明确不做什么（Out of Scope）
- 不新建开机自启常驻后台服务，不假设固定 `17600` 端口。
- 不在 Hub 新增触发进程启动或任意外部跳转的 `GET /go/...` 端点。
- 不设置要求 Agent 在聊天、commit、PR 或文档中改写原始 `https://` 链接的全局 Prompt 规则。
- 不写 Windows 注册表 `wayfinder://` 自定义 URI 协议，不开发 Chromium 浏览器扩展。
- 不支持读取 Pull Request / Merge Request 正文（识别 `/pull/N` 与 `/-/merge_requests/N` 后明确报错提示）。
- 不在未获用户界面确认前静默调用 `POST /api/projects` 把陌生仓库写入本地项目清单，不在日常 `open` 时静默安装/修改宿主 Orca 配置。

## 未知项
真实宿主焦点、安装和线上平台未实测。无法证明用户当前页面时保留原页，进入显式选择。
