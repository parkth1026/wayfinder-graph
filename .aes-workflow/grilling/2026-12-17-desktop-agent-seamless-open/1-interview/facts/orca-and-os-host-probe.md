# Fact: Orca 1.4.311 与 Windows 本机宿主能力实测边界

- 派遣问题：直接核验本机已安装 Orca 桌面端（CLI、Plugin Host API、Worker 运行时、Chat Markdown 链接清洗规则、内嵌浏览器扩展接口）与 Windows `HKCU` 自定义协议注册现状。
- 完成：2026-12-17T00:08:00Z

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 本机运行中的 Orca 版本为 `1.4.311`，会话环境变量已注入 `ORCA_CLI_COMMAND=C:\Users\parking\AppData\Local\Programs\orca\resources\bin\orca.exe` 与 `ORCA_APP_VERSION=1.4.311`。 | 本机进程环境变量；`orca.exe --version` 输出 `1.4.311` |
| Orca CLI 提供完整的内嵌浏览器控制命令：`orca tab current --json`、`orca tab list --json`、`orca goto --page <id> --url <url> --json`、`orca tab create --url <url> --split right --focus --worktree <selector> --json`（右侧已有浏览器分栏时复用该分栏，不重复切分，且 `--focus` 不切换当前 worktree）。 | `orca.exe tab create --help`；`orca.exe skills get orca-cli --reference references/browser.md` |
| Orca Plugin Manifest v2（`pluginApi: 1` / Host API `1.10`）支持 16 类贡献点（含 `panels`、`commands`、`events`、`hooks`、`keybindings`、`statusBarItems`、`mcpServers` 等），**不存在**右键上下文菜单（`menus` / `contextMenus`）与浏览器导航拦截贡献点。 | `orca.exe skills get orca-plugin-authoring --reference references/manifest.md` |
| Orca Plugin Host API `1.10` 的 `worker` 面提供 `workspace.readContext`、`workspace.list`、`project.list`、`statusBar.update`、`terminal.create` 等，**不提供**浏览器标签页读取或导航的 Host RPC；`panel`/`editor` 面的 `shell.openExternal` 仅打开系统默认浏览器且需要帧内点击手势，不能操作 Orca 内嵌浏览器。 | `orca.exe skills get orca-plugin-authoring --reference references/host-api.md` |
| Orca `trusted-worker` 插件在独立的真实 Node 子进程中运行（`out/main/plugin-host-entry.js`），`module.registerHooks` 仅拦截 `orca` / `orca/*` 运行时导入并转译插件目录内 `.ts` 文件，**不封禁** `node:child_process`、`node:fs`、`fetch` 等 Node 内置模块；因此 `trusted-worker` 插件可直接通过 `execFile` 调用 `orca.exe` CLI 与本地 `wayfinder` CLI（代码型插件首次启用需用户通过 `--approve <fingerprint>` 一次性授权）。 | `C:/Users/parking/AppData/Local/Programs/orca/resources/app.asar.unpacked/out/main/plugin-host-entry.js`；`orca-plugin-authoring` SKILL.md |
| **关键否定事实**：Orca 聊天面板 Markdown 渲染器（`CommentMarkdown`）使用 `rehype-sanitize` 默认协议白名单加 `file`（`http`、`https`、`irc`、`ircs`、`mailto`、`xmpp`、`file`）以及 `defaultUrlTransform`；`MarkdownPreview` 仅放行 `http:`、`https:` 与本地 `file:`。**任何自定义 URI Scheme（如 `wayfinder://open?...` 形式链接）在 Orca 聊天气泡中都会被直接清洗剥离 `href`，无法左键点击触发**。 | `C:/Users/parking/AppData/Local/Programs/orca/resources/app.asar.unpacked/out/renderer/assets/CommentMarkdown-N4pzD4eM.js`；`MarkdownPreview-BPOwOsbi.js` |
| Orca 内嵌 Chromium 浏览器原生支持加载未打包浏览器扩展（Settings › Browser › Extensions 当前状态为 `active: true`，已装扩展列表为空），CLI 支持 `orca extension list --json` 与 `orca extension reload --path <dir>`。 | `orca.exe extension list --json`；`app.asar.unpacked/out/cli/browser/browser-extension.js` |
| 当前 Windows 注册表 `HKCU\Software\Classes\wayfinder` 未注册任何自定义协议处理器。 | `reg query "HKCU\Software\Classes\wayfinder"` 返回不存在 |

## 未知项

- ChatGPT Desktop（本机未单独核验渲染源码）对非 `http(s)` 自定义协议的 Markdown 清洗规则属于「仅行业惯例推断·未实机核实」，但已知主流基于 `react-markdown`/`rehype-sanitize` 的桌面聊天客户端默认均剥离未知 scheme，不能将聊天内自定义 scheme 可点击作为默认前提。
- Orca 内嵌浏览器在普通网页 DOM 内触发 `wayfinder://` OS 自定义协议时是否弹确认框，尚未做有副作用的注册表写入实测（`1-interview` 只读阶段不写注册表）。

## 没查的

- Wayfinder Graph 仓库内部的 Hub、Launcher、SPA 路由与验收基建源码细节，由三个并行子任务分别写入各自 `facts/*.md` 分片。
