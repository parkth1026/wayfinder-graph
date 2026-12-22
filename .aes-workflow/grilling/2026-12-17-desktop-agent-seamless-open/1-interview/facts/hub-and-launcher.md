# Fact: Hub 服务边界、反代转场与 Launcher 发行入口

- 派遣问题：核实 Launcher / 发行包当前入口形态（CLI 参数、`startHubFlow` 与 `runtime/hub.json` 契约、`release/build.mjs` 产物、全局命令或自定义 URI 协议现状）、Hub HTTP 服务边界（端口策略、`originOk()` 校验、`GET`/`POST` 副作用不变量、SPA 回落行为）以及连接状态与反代转场（`/c/{connectionId}/` 各状态行为、`starting.html` 对 `stopped` 是否自动启动、`ConnectionManager` 多账号/多连接选择与零上游原则 `C4`）。
- 完成：2026-12-17T00:52:00+08:00

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 仓库根下无 `.bat`/`.cmd`/`bin` 启动脚本；`package.json` 标记 `"private": true` 且无 `"bin"` 字段，`scripts` 仅含开发/测试/打包命令（`"start": "node server/index.ts"`、`"release": "node release/build.mjs"`）。 | `package.json:1-42` |
| 全仓无任何自定义 URI 协议（如 `wayfinder://`、`URL Protocol`、`HKEY_CLASSES_ROOT`）或全局 PATH 命令注册；发行形态为免安装绿色目录 `dist-release/wayfinder-graph-windows/` 与 `wayfinder-graph-windows-x64.zip`，内置 `runtime/node.exe`（Node >=24）直接执行 `.ts` 源码。 | `release/build.mjs:1-2`、`release/build.mjs:25-31`、`release/build.mjs:78-93` |
| `release/build.mjs` 的 `assemble()` 在发行包根目录生成 3 个批处理入口：`WayfinderGraph.cmd`、`WayfinderGraph-Backend.cmd`、`Stop-WayfinderGraph.cmd`，无独立编译的 `.exe` 启动器壳。 | `release/build.mjs:124-188` |
| `WayfinderGraph.cmd` 校验包文件后执行 `"%DIR%runtime\node.exe" "%DIR%launcher\launcher.ts" --open %*`，但 `:INCOMPLETE` 与正常结束 `:END` 分支末尾均写死 `pause`，外部程序若直接调用该 `.cmd` 会在退出前阻塞等待按键。 | `release/build.mjs:130-159` |
| `WayfinderGraph-Backend.cmd` 直连运行 `server/index.ts`（最多转发 `%2..%6`）；`Stop-WayfinderGraph.cmd` 带端口参数时仅 POST 停该端口后端，无参时调用 `hub\stop-all.ps1` 请求全部已登记后端让位（等 ≤3s 不强杀）并停 Hub。 | `release/build.mjs:161-187`、`hub/stop-all.ps1:17-44` |
| `launcher/launcher.ts` 支持 `--data-root <dir>`、`--open`、`--no-open`、`--pick`、`--candidate <n>`、`--slot-prefix <p>`、`--import-from <dir>`、`--diagnose`、`--verify`、`--list`、`--help`；当前无任何接收目标 URL、仓库或 Issue 深链的 CLI 参数。 | `launcher/launcher.ts:63-74`、`launcher/launcher.ts:104-110`、`launcher/launcher.ts:1246-1259` |
| 浏览器打开条件为 `shouldOpen = Boolean(args.open) && !args["no-open"]`（`--no-open` 优先于 `--open`），Win32 下经 `spawn("explorer.exe", [url])` 调起默认浏览器；Hub 模式下交出的地址固定为根路径 `http://127.0.0.1:${port}/`。 | `launcher/launcher.ts:73-74`、`launcher/launcher.ts:647-662`、`launcher/launcher.ts:1386`、`launcher/launcher.ts:1415` |
| 数据根默认 `%LOCALAPPDATA%\AES\wayfinder-graph`（可由 `--data-root` 覆盖），非 `--verify` 模式下启动即写入并删除 `.write-probe` 验证可写性，不可写直接 `process.exit(1)`，不回退包内目录。 | `launcher/launcher.ts:82-110` |
| 未指定 `--pick` / `--candidate` 时默认走 `startHubFlow()`；指定 `--pick` / `--candidate` 时走控制台 `pickerFlow()` 启动直连后端，其 `writeBackendConfig()` 不写 `trustProxy` 段，该后端在 Hub 中会被识别为 `directOnly`。 | `launcher/launcher.ts:586-616`、`launcher/launcher.ts:1344-1351` |
| `runtime/hub.json`（`HubRuntime`）位于 `<dataRoot>/runtime/hub.json`，通过 `tmp+rename` 原子落盘，包含 `schemaVersion`、`port`、`pid`、`productVersion`、`startedAt`、`phase`（`starting \| yielding \| ready \| reused \| failed`）与 `message`。 | `server/lib/registry.ts:51-60`、`server/lib/registry.ts:70-79`、`server/lib/registry.ts:174-186` |
| `startHubFlow()` 先读 `runtime/hub.json`：未设 `GRAPH_HUB_PORT` 时并发探测 `[recorded?.port, 17600]` 的 `/api/hub/health`（1200ms 超时），设了 `GRAPH_HUB_PORT` 时仅探测本数据根登记的同 PID/端口实例（不回退 17600）；命中同版本健康 Hub 即直接复用退出。 | `launcher/launcher.ts:1356-1391` |
| `startHubFlow()` 冷启动时以 `detached: true, stdio: "ignore", windowsHide: true` 拉起 `hub/hub.ts --data-root <dataRoot>`，随后每 `15ms` 轮询 `runtime/hub.json`（上限 30s），转述新 PID 的 `message`，见 `phase === "ready" \|\| "reused"` 即打开浏览器并退出（省去二次 health 请求）。 | `launcher/launcher.ts:1393-1436`、`hub/hub.ts:80-136` |
| Hub HTTP 服务仅绑定 `127.0.0.1` 且 `server.timeout = 0`；默认端口候选为 `17600..17609`（`HUB_BASE_PORT = 17600, HUB_PORT_SPAN = 10`），`hub/hub.ts --port <n>` 或环境变量 `GRAPH_HUB_PORT` 钉死单候选端口（`fixedConnections` 模式监听随机端口 `0`）。 | `hub/lib/errors.ts:4-5`、`hub/hub.ts:34-38`、`hub/hub.ts:69`、`hub/lib/server.ts:171-180`、`hub/lib/server.ts:257-262` |
| `HubServer.bind()` 遇到端口占用时调 `probeHub(port)`：同版本健康返回 `{ port, reused: true }`；旧版本健康则调 `requestHubYield(port)` 发 `POST /api/hub/shutdown` 并等最多 3s 回收原端口（未让位则抛错终止，不顺延）；外部进程占用才顺延至下一端口，候选全满则抛错退出。 | `hub/lib/server.ts:180-236`、`hub/lib/manager.ts:1145-1179` |
| `originOk()` 在 `handle()` 最顶层拦截全部请求（含静态页、`/api/hub/*`、`/c/{id}/*`，无豁免）：要求 `Host` 头严格等于 `127.0.0.1:${this.port}`（访问 `localhost` 会被拒），且 `Origin` 头只要不为 `undefined`（含空串、`"null"` 或外部桌面端 WebView 源）就必须严格等于 `http://127.0.0.1:${this.port}`，否则返 `403 PERMISSION_DENIED`。 | `hub/lib/server.ts:267-284` |
| Hub 所有 `GET` 路由均无进程启动或写盘副作用：`GET /api/hub/health`（不触发 `ConnectionManager` 懒加载）、`GET /api/hub/connections`（只读本地配置与缓存拼装卡片）、`GET /api/hub/connections/:id/status`（只查内存状态与本机 `/api/health`）、`GET /c/:id/*`（绝不在 `GET` 中自动 spawn 后端）。 | `hub/lib/server.ts:148-159`、`hub/lib/server.ts:287-294`、`hub/lib/server.ts:309-312`、`hub/lib/server.ts:333-351`、`hub/lib/server.ts:417-461` |
| Hub 所有状态变更与进程编排均收口于 `POST` 路由：`POST /api/hub/admission`（需 `x-wayfinder-control` 签名）、`POST /api/hub/connections/start`（唯一启动既有连接并写 `last-used.json` 的端点）、`POST /api/hub/connections/detect`、`POST /api/hub/connections`（登记并调 `start()`）、`POST /api/hub/shutdown`；`fixedConnections` 下拒绝 `detect` 与登记。 | `hub/lib/server.ts:296-308`、`hub/lib/server.ts:313-332`、`hub/lib/server.ts:352-397` |
| 访问无尾斜杠 `/c/{connectionId}` 返回 `301` 到 `/c/${encodeURIComponent(connectionId)}/`，该重定向未拼接原请求的 `url.search`（查询参数会丢失）；带尾斜杠 `/c/{connectionId}/...` 则保留完整子路径与 `url.search` 传入 `proxy()`。 | `hub/lib/server.ts:400-409` |
| 未命中 `/api/hub/*` 与 `/c/{id}/*` 的任何路径（不区分 HTTP 方法）均进入 `serveStatic(response, path)`；若 `hub/web` 下无对应文件，一律以 `200 text/html` 回落返回 `hub/web/index.html`。 | `hub/lib/server.ts:413`、`hub/lib/server.ts:587-615` |
| `hub/web/index.html` 用相对路径 `./hub.css` 与 `./hub.js` 加载静态资源（未知多段路径如 `/a/b` 回落时相对资源会再次落入 `index.html` 失效）；`hub.js` 不解析 `location.pathname`（仅认 `?add=1`），且标签页首次加载遇到 `autoEnter` 连接会直接跳 `/c/{id}/` 丢弃原路径与查询串。 | `hub/web/index.html:7`、`hub/web/index.html:79`、`hub/web/hub.js:150-159`、`hub/web/hub.js:250-265` |
| `/c/{connectionId}/*` 遇到 `directOnly`（`backend.json` 缺 `trustProxy.proxyToken`）或未知 `connectionId` 时，`isProxiable()` 为 `false`，无论页面或 API 请求均直接返回 `409 DIRECT_ONLY` JSON，不进 `starting.html`。 | `hub/lib/server.ts:424-430`、`hub/lib/server.ts:462-469`、`hub/lib/manager.ts:301-323`、`hub/lib/manager.ts:779-782` |
| `/c/{connectionId}/*` 在后端 `ready` 时：经本机 `/api/health`（1500ms 超时）校验 `ok && pid === target.pid` 通过后，剥离客户端 `x-wayfinder-proxy` 与 hop-by-hop 头、重写 `Host` 并注入本连接 `x-wayfinder-proxy` token，透传请求及长连 SSE（浏览器中途断开时 abort 上游请求）。 | `hub/lib/server.ts:437-570`、`hub/lib/manager.ts:768-776` |
| `/c/{connectionId}/*` 在后端 `stopping` 时：`/api/*` 返回 `409 BACKEND_STOPPING` JSON，非 `/api/*` 页面返回 `200 starting.html`（注入 `__INITIAL_STATUS__ = "stopping"`）。 | `hub/lib/server.ts:431-436`、`hub/lib/manager.ts:227-234` |
| `/c/{connectionId}/*` 在后端 `starting` 时分两段：端口未就绪前 `/api/health` 失败，`/api/*` 返 `502 BACKEND_UNREACHABLE`，页面返 `starting.html`（初始注入字面量 `"stopped"`，由前端首轮 `poll()` 修正为 `"starting"`）；一旦端口响应 `/api/health`（即使 `/api/backend` 上游认证未完成），`proxy()` 已直接反代进后端。 | `hub/lib/server.ts:442-461`、`hub/lib/manager.ts:549-559`、`hub/lib/manager.ts:582-617`、`hub/web/starting.html:198-203` |
| `/c/{connectionId}/*` 在后端 `stopped` 时：若 `proxyTargetOf()` 为 `null`（`backends.json` 与 `spawns` 均无记录），页面与 `/api/*` 均返回 `200 starting.html`（`initial = "stopped"`）；若 `backends.json` 留有死进程条目致 `/api/health` 失败，则 `/api/*` 返 `502 BACKEND_UNREACHABLE`（带 `runtime.json` 死因），页面返 `200 starting.html`（`initial = "stopped"`）。 | `hub/lib/server.ts:437-461`、`hub/lib/server.ts:573-585` |
| `/c/{connectionId}/*` 在 `auth-failed`（及 `takeover-refused` / `start-failed`）时：`watchStartup` 认证失败会关闭刚起的后端并从 `backends.json` 摘牌，仅在内存 `spawns` 保留错误态；访问页面先得 `initial = "stopped"` 的 `starting.html`，随即首轮 `poll()` 查 `/status` 切换为“身份验证未通过”及外部重登提示。 | `hub/lib/manager.ts:619-659`、`hub/lib/manager.ts:801-805`、`hub/web/starting.html:171-219` |
| `hub/web/starting.html` 在 `stopped` 状态下不会自动发起 `POST /api/hub/connections/start`，而是渲染错误态“连接的后端已停止”并等待用户人工点击 `#restartBtn`（全文件仅 `#restartBtn` 点击回调会发 `/start`）；轮询到 `ready` 后调 `location.replace(location.pathname + location.search)` 原地进入（保留路径与 query，不含 `location.hash`）。 | `hub/web/starting.html:116-136`、`hub/web/starting.html:151-158`、`hub/web/starting.html:194-196`、`hub/web/starting.html:235-236` |
| `ConnectionManager` 严格执行零上游原则（`C4`）：`connections()` 与 `detect()` 只读本地磁盘文件与本机 Windows 凭据槽列表，零上游网络请求；身份核验交由选定连接后 spawn 的后端完成，仅首次 `register()` 添加无缓存凭据槽时用一次性子进程 `server/index.ts --probe-identity` 做单次 `/user` 探测。 | `hub/lib/manager.ts:1-3`、`hub/lib/manager.ts:334-447`、`hub/lib/manager.ts:825-909`、`hub/lib/manager.ts:967-979`、`hub/lib/manager.ts:1027-1097` |
| 多账号与多凭据槽隔离：主目录键为 `${platform}-${safeHost}-${safeId}`（同 host 不同 `identity.id` 天然分目录）；同 host 同 `identity.id` 登记不同 `account` 或 `adapter` 凭据槽时追加 `-slot-${sha256(slotTarget).slice(0, 20)}` 独立建目录，`connectionId` 统一为 `wayfinder-graph-${dirName}`。 | `server/lib/registry.ts:190-198`、`hub/lib/manager.ts:980-992` |
| `ConnectionManager` 现有选择逻辑仅服务首页 `autoEnter`：`runtime/last-used.json` 存全局唯一一条最近使用记录，优先选 `lastUsed && !directOnly` 的卡片；无 `lastUsed` 时仅当总连接数恰为 `1` 且 `credentialState !== "unknown" && !directOnly` 才选该卡；`ConnectionManager` 不读各连接下的 `projects.json`，无按 `host`、仓库路径或 Issue URL 匹配连接的方法。 | `server/lib/registry.ts:30-37`、`hub/lib/manager.ts:301-319`、`hub/lib/manager.ts:436-445`、`hub/lib/manager.ts:712-726` |

## 未知项

- 本分片限定范围内的源码事实已全部查清，无代码层面的未知项（外部 Agent 桌面端如 Orca 如何配置外部打开器、用户机器上发行包解压位置如何被外部工具发现，取决于外部环境与产品决策，仓库内目前无约定或注册机制）。

## 没查的

- 单个连接后端（`server/index.ts`、`server/lib/api.ts`）与前端工作区（`web-src/`）内部的 URL 查询参数路由（如 `?project=...&issue=...` 的具体解析、未收录仓库同步行为、单后端自身的 `Origin`/`X-Wayfinder-Proxy` 校验）：超出本分片（Hub 与 Launcher 边界）范围，归后端与前端路由调查分片负责。
- 项目门禁脚本、CI 工作流、验收套件（`acceptance/`、`release/verify-windows.mjs`）：归 `FactGatesAndInfra` 分片负责。
