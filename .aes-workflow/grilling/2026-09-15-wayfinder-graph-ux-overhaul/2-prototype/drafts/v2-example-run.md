<!-- draft v2 | published 2026-09-15T03:42:00+08:00
     用户意见：v1 + 审查折入（异步先进入、Stop 双形态、参数枚举补全、hub 崩溃、直连模式连接、D 组更正）
     状态：draft（supersedes v1） -->

# 可执行示例: 2026-09-15-wayfinder-graph-ux-overhaul

**草稿 v2。** 报文结构指回 api-mock.md（v2）。示例输出写死。

## 场景 1：全新机器首次双击（添加连接，异步先进入 [v2]）

```text
wayfinder-graph 1.3.0 · hub
  数据    %LOCALAPPDATA%\AES\wayfinder-graph\
  hub     http://127.0.0.1:17600/        [0.21s]
已打开浏览器。此窗口可关；停止全部服务：Stop-WayfinderGraph.cmd
```

hub 首屏空态 → 粘贴 `https://git.51vr.local` → 检测到凭据 → 「启动并进入」：

```text
→ 立即进入 http://127.0.0.1:17600/c/wayfinder-graph-gitlab-git.51vr.local-143/
  页面骨架即刻可见；状态条：连接就绪中…
  [2.1s] 后端就绪 pid 31204 · 身份已验证（后端完成 /user ×1）
  状态条消失，数据出现。
```

对照现在：首启控制台按序号选身份，选完才见浏览器；且新设计的进入不等待就绪（v1.2.0 同为「URL 先交」，保持）。

## 场景 2：日常双击（上次连接直入）

```text
wayfinder-graph 1.3.0 · hub
  hub     http://127.0.0.1:17600/        [0.19s]
已打开浏览器 → 上次连接已在运行，直接进入
```

## 场景 3：换身份/换实例（未运行连接，异步 [v2]）

「切换连接…」→「svc-reader @ git.51vr.local」→「本窗口切换」：

```text
→ 立即切换到 /c/wayfinder-graph-gitlab-git.51vr.local-9182/
  骨架 + 「连接就绪中…」 [2.3s] 后端就绪，数据出现。
```

「新窗口打开」并排开另一连接，两窗口两身份互不影响。

## 场景 3a：直连模式的在跑连接 [v2 新增]

`WayfinderGraph.cmd --pick` 启动的后端在 hub 连接列表显示：

```text
parking @ github.com        GitHub · 运行中 · 直连模式
                            [直连打开 ↗]     （无「启动并进入」，hub 不代理不重启它）
```

## 场景 4：图视图搜索（修复后体感）

输入「关系图崩溃」每键防抖后：图与列表**立即**按本地快照更新（热路径实测 21ms 量级）；角标「关系复验中 · 剩 37 条」且未验证节点有视觉区分（虚化/halo）；补齐完成 SSE 推 `links-reconciled`，前端幂等 refetch，新边出现、角标消失。上游限流时角标转「复验受阻 · 稍后重试」。

对照现在：每键白等上游补齐（实测 500 节点 ×150ms = 14.1s）。

## 场景 5：添加全新实例（无凭据引导）

粘贴 `https://gitlab.example.test` → 「未找到该实例的凭据」→ `glab auth login --hostname gitlab.example.test` → 「我已登录，重新检测」→ 命中 → 启动。hub 全程零上游请求。

## 场景 6：关闭全部窗口（整机静默）

后端 no-consumer idle 停轮询；hub 零上游；反代在浏览器断开 SSE 时立即中止上游连接，consumer 归零语义保持。`upstream.lastHourRequests` 不再增长。

## 场景 7：Stop 与新版本接管 [v2 双形态]

```text
> Stop-WayfinderGraph.cmd 51733
  已停止 127.0.0.1:51733 的后端（其余连接不受影响）。        ← 带参形态：与 v1.2.0 逐字节同语义

> Stop-WayfinderGraph.cmd
  请求 2 个后端让位 … done
  hub 已停止。数据与登记保留在 %LOCALAPPDATA%\AES\wayfinder-graph\

> WayfinderGraph.cmd          （新版本解压后双击）
wayfinder-graph 1.4.0 · hub
  检测到 1.3.0 的 hub（pid 1180）占用 17600，正在请求让位…
  已让位，回收 17600。数据根沿用，全部连接直接可见。
```

僵死不让位时报 PID 与 taskkill 命令，不强杀（同 D9/P12）。

## 场景 8：后端崩溃（hub 可见）

界面横幅：「连接的后端已停止 · 死因 uncaught exception · 日志 backend-2026-09-15.log · [重启此连接]」。

## 场景 8a：hub 自身崩溃 [v2 新增]

hub 被强杀后全部窗口转离线态：「hub 未运行。双击 WayfinderGraph.cmd 重启（数据不丢）」。重启后 hub 优先回收 17600，刷新即恢复。

## 场景 9：控制台兜底 `--pick`（保留）

与 v1.2.0 行为一致；选择后直接起后端并开**该后端端口**（不经 hub，呈直连模式）。首行提示「兜底入口；日常直接双击即可」。

## 场景 10：必须逐字节一样能跑的现有用法

1. 直连后端端口老书签 `http://127.0.0.1:51733/` 界面与切换对话框**原样**（v1.2.0 形态，不降级）。
2. `node server/index.ts --data-dir <dir> --port N` 无 hub 完整可用。
3. `node products/graph/acceptance/run.mjs --suite <id> --run-id X --output Y` 与 `verify.mjs` 五条逐字节可跑（ux-release required 清单同步 `hub/` 目录后；冻结 case `stop-only-owned` 在带参形态下保绿）。
4. launcher 全部既有参数语义不变：`--pick` `--candidate` `--slot-prefix` `--data-root` `--import-from` `--diagnose` `--list` `--open` `--no-open`（`--diagnose` 输出可增 hub 段）。
