<!-- draft v1 | published 2026-09-15T02:00:00+08:00
     用户意见：待质疑
     状态：superseded by v2 -->

# 可执行示例: 2026-09-15-wayfinder-graph-ux-overhaul

**草稿 v1。** 报文结构一律指回 api-mock.md，这里只写「怎么用、看到什么」。示例输出写死，不连真实系统。

## 场景 1：全新机器首次双击（含添加连接）

双击 `WayfinderGraph.cmd`：

```text
wayfinder-graph 1.3.0 · hub
  数据    %LOCALAPPDATA%\AES\wayfinder-graph\
  hub     http://127.0.0.1:17600/        [0.21s]

已打开浏览器。此窗口可关；停止全部服务：Stop-WayfinderGraph.cmd
```

浏览器 hub 首屏（无任何连接空态）：「粘贴实例地址添加第一个连接」。
粘贴 `https://git.51vr.local` → 检测到 glab 凭据 → 卡片「piaotonghu (id 143)」→ 点「启动并进入」：

```text
正在启动 piaotonghu@git.51vr.local …
  后端就绪 pid 31204           [2.1s]
  身份已验证（后端完成 /user ×1）
→ http://127.0.0.1:17600/c/wayfinder-graph-gitlab-git.51vr.local-143/
```

对照现在：首启在控制台按序号选身份，选完才见浏览器。

## 场景 2：日常双击（上次连接直入）

```text
wayfinder-graph 1.3.0 · hub
  hub     http://127.0.0.1:17600/        [0.19s]
已打开浏览器 → 上次连接已在运行，直接进入
```

浏览器短暂转场「正在进入 piaotonghu@git.51vr.local」后即主界面。地址栏恒为 `127.0.0.1:17600/c/...`。

## 场景 3：换身份/换实例（界面内完成）

顶部「切换连接…」→ 未运行连接卡片「svc-reader @ git.51vr.local」→「本窗口切换」：

```text
正在启动 svc-reader@git.51vr.local …
  后端就绪 pid 31488           [2.3s]
→ 已切换（本窗口）
```

「新窗口打开」则并排开 `/c/wayfinder-graph-gitlab-git.51vr.local-9182/`，两窗口两个身份互不影响。

对照现在：该卡片只有一行提示「运行 WayfinderGraph.cmd --pick」。

## 场景 4：图视图搜索（修复后体感）

图视图输入「关系图崩溃」，每次按键防抖后：

- 图与列表**立即**按本地快照更新（毫秒级）；角标出现「关系复验中 · 剩 37 条」；
- 数秒后台补齐完成，SSE 推 `links-reconciled`，新增/变化的关系边出现，角标消失。

对照现在（v1.2.0 实测）：每键搜索白等上游 links 补齐，500 节点规模 ×150ms 网络延迟 = **14.1 秒/键**。

## 场景 5：添加全新实例（无凭据引导）

「添加连接」粘贴 `https://gitlab.example.test` → 检测：

```text
未找到该实例的凭据。
请在任意终端运行：
    glab auth login --hostname gitlab.example.test
[我已登录，重新检测]
```

登录后点重检 → 凭据命中 → 启动并进入。hub 全程未打上游（检测只读本机凭据库）。

## 场景 6：关闭全部窗口（整机静默）

关掉最后一个浏览器窗口后：后端 no-consumer idle 停轮询，hub 自身零上游请求——任务管理器可见两进程存活但网络静默。`/api/diagnostics` 的 `upstream.lastHourRequests` 不再增长。

## 场景 7：Stop 与新版本接管

```text
> Stop-WayfinderGraph.cmd
  请求 2 个后端让位 … done
  hub 已停止。数据与登记保留在 %LOCALAPPDATA%\AES\wayfinder-graph\

> WayfinderGraph.cmd          （换新版本解压后双击）
wayfinder-graph 1.4.0 · hub
  检测到 1.3.0 的 hub（pid 1180）在跑，正在请求其让位…
  已接管。数据根沿用，全部连接直接可见。
```

僵死不让位时：报 PID 与 taskkill 命令，不强杀（同既有 D9/P12 协议）。

## 场景 8：后端崩溃（hub 可见）

后端被强杀后，界面顶部横幅：

```text
连接的后端已停止（死因：uncaught exception …，日志 backend-2026-09-15.log）
[重启此连接]
```

点重启 = 场景 3 的启动流程。对照现在：白屏/断连，只能重跑 cmd。

## 场景 9：控制台兜底 `--pick`（保留）

```text
> WayfinderGraph.cmd --pick
wayfinder-graph 1.3.0 · 选择身份（兜底入口；日常直接双击即可）
  1) piaotonghu (id 143) @ git.51vr.local     [上次使用]
…
```

行为与 v1.2.0 一致（K11）：选择后直接起后端并开**该后端端口**（不经 hub）。

## 场景 10：必须逐字节一样能跑的现有用法

1. **直连后端端口**：老书签 `http://127.0.0.1:51733/` 仍打开该身份界面（不经 hub，地址不变）。
2. **独立启动后端**：`node server/index.ts --data-dir <dir> --port N` 无 hub 也完整可用。
3. **验收调用形态**：`node products/graph/acceptance/run.mjs --suite <id> --run-id X --output Y` 与 `verify.mjs` 五条逐字节可跑（ux-release 同步 hub 产物名后）。
4. `--list` / `--diagnose` / `--import-from` / `--data-root` 输出语义不变。
