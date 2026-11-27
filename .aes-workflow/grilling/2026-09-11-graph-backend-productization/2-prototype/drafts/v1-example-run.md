<!-- draft v1 | published 2026-09-11T17:45:00Z
     用户意见：待收集
     状态：待确认 -->

# 可执行示例: 2026-09-11-graph-backend-productization

**草稿 v1，待确认。** 这里定的是**怎么调用、看到什么、退出码怎么用**。
报文结构在 `api-mock.md` 定义一次，本文件只指回去，不重复。

全部输出为写死的示例，不连真实系统。

---

## 场景 1：双击启动（改后的默认路径）

用户双击 `WayfinderGraph.cmd`。

```text
wayfinder-graph 1.2.0

  身份    piaotonghu (id 143) @ git.51vr.local        [上次使用]
  数据    %LOCALAPPDATA%\AES\wayfinder-graph\identities\gitlab-git.51vr.local-143
  日志    %LOCALAPPDATA%\AES\wayfinder-graph\logs\backend-2026-09-11.log

  已打开浏览器 → http://127.0.0.1:51733
  后端启动中…                                              [0.28s]
  后端就绪  pid 24188  port 51733                          [2.11s]

  换身份：WayfinderGraph.cmd --pick
  停止：  Stop-WayfinderGraph.cmd
```

**对照现在**：控制台先列出全部候选让你选，选完才起后端，全程 4.2 秒黑屏，浏览器
在最后才打开。

**两条预算就落在这两行时间戳上**：

- `已打开浏览器` 出现 ≤ **300ms**（不等后端）
- `后端就绪` ≤ **2.5s**

---

## 场景 2：换身份（降级后的次要入口）

```console
WayfinderGraph.cmd --pick
```

```text
wayfinder-graph 1.2.0 · 选择身份

  1) piaotonghu (id 143) @ git.51vr.local     glab      [上次使用]
  2) piaotonghu (id 143) @ git.51vr.local     glab-alt
  3) parking (id 9182734) @ github.com        gh

  回车 = 1，或输入序号：
```

**只有一个候选时直接回车即入**——这是用户在上一轮明确提过的体感要求
（「如果只有一条，就点回车直接选中」）。

**边界：上次身份已失效**

```text
  上次使用的身份 piaotonghu@git.51vr.local 凭据已失效。
  在外部工具运行以下命令后重试：
      glab auth login --hostname git.51vr.local

  或改用其他身份：
  1) parking (id 9182734) @ github.com        gh
```

不静默换到另一个身份——**换了用户会以为自己在看同一批数据**。

---

## 场景 3：出问题时，把证据发给你

```console
WayfinderGraph.cmd --diagnose
```

```text
wayfinder-graph 1.2.0 · 诊断包

  收集中…
    版本与运行时           OK
    identity（不含 token） OK
    最近 20 轮 synclog     OK
    最近 3 天日志          OK   (脱敏 4 处)
    数据目录清单           OK

  已生成：
  C:\Users\parking\Desktop\wayfinder-graph-diag-20260911-0914.zip   (312 KB)

  这个文件不含任何 token 或 Authorization 头，可以直接发出去。
```

**「脱敏 4 处」这一行必须有**——它是用户敢把文件发出去的唯一依据。不显示脱敏计数，
用户就得自己打开翻一遍，那这个功能等于没做。

界面上也要有等价入口，见 `mock.html`。

---

## 场景 4：后端崩了，查死因

**现在**：

```text
后端提前退出（code=1）
```

到此为止。没有日志文件，`stdio` 是 `["ignore","ignore","ignore"]`（`launcher.mjs:187`），
死因**不可恢复**。

**改后**：

```console
type "%LOCALAPPDATA%\AES\wayfinder-graph\logs\backend-2026-09-11.log"
```

```text
2026-09-11T09:12:03.114Z INFO  backend  started pid=24188 port=51733 identity=gitlab:143
2026-09-11T09:12:03.482Z INFO  sync     project=2130 round=1 phase=active requests=1 conditional=1 writes=0
2026-09-11T09:12:18.501Z INFO  sync     project=2130 round=2 phase=active requests=1 conditional=1 writes=0
2026-09-11T09:13:47.902Z WARN  upstream GET /api/v4/projects/2130/issues 429 retry-after=60
2026-09-11T09:14:47.955Z INFO  upstream backoff honored until 09:14:47
2026-09-11T09:16:22.310Z ERROR sync     project=2130 unhandled TypeError: Cannot read properties of undefined (reading 'iid')
    at reconcileLinks (server/lib/sync.ts:117:28)
    at SyncEngine.runOnce (server/lib/sync.ts:64:11)
2026-09-11T09:16:22.318Z ERROR backend  exiting code=1
```

**脱敏在这一行可见**：

```text
2026-09-11T09:12:03.120Z DEBUG upstream GET https://git.51vr.local/api/v4/user
                                  headers={"PRIVATE-TOKEN":"***","User-Agent":"wayfinder-graph/1.2.0"}
```

---

## 场景 5：跑验收（尺子修好之后）

```console
node acceptance/run.mjs performance
```

**现在**（`performance.mjs` 内部零阈值断言，只测量不判定）：

```text
performance   PASS
  hot-switch      p95  45 ms
  filter-result   p95  17 ms
  graph-interactive p95  62 ms
```

即使 p95 是 900ms 也照样 `PASS`——预算写在 `verify.mjs` 里，直跑 `run.mjs` 根本不判。

**改后**（断言下沉到 suite 内部，预算从宽 20–30 倍收到实测 2–3 倍）：

```text
performance   PASS
  hot-switch         p95   45 ms   ≤  120 ms   OK
  filter-result      p95   17 ms   ≤   50 ms   OK
  graph-interactive  p95   62 ms   ≤  180 ms   OK
  idle-hour-requests        18     ≤   60      OK
  discovery-cold     p95  2840 ms  ≤ 3500 ms   OK
  discovery-warm     p95    31 ms  ≤   50 ms   OK
  launcher-handoff          268 ms ≤  300 ms   OK
  backend-ready            2110 ms ≤ 2500 ms   OK
  sync-write-count            1    ≤    1      OK
  launcher-user-calls         2    ≤    2      OK
```

**最后一条是分层预算的下半截**：`launcher.mjs:45/59` 与 `credentials.mjs:105` 在后端
进程存在之前就发上游请求，所以「空闲一小时 ≤ 60 次」量不到它们。启动期单独一条
「一次启动 ≤ 2 次 `/user`」——现状是 4 次（4 个槽位并行验身份），身份验证结果缓存
之后应该降到 2 次以内。

**退化时**：

```text
performance   FAIL
  graph-interactive  p95  340 ms   ≤  180 ms   FAIL   (实测基线 62 ms)
  sync-write-count            8    ≤    1      FAIL   (逐节点 persist 回归了)

1 suite failed
```

```console
echo %ERRORLEVEL%
1
```

**退出码 1** 是这条改动的全部意义——现在它永远是 0。

---

## 场景 6：类型检查覆盖后端

```console
npm run typecheck
```

**现在**：只覆盖 `web-src` 的 6 个 `.ts`（`tsconfig.json` 的 `include` 只有它）。

**改后**：同时覆盖 `server/` + `launcher/` 的 16 个 `.ts`。

```text
> tsc -p tsconfig.json --noEmit

server/lib/adapters.ts:88:14 - error TS2339:
  Property 'name_with_namespace' does not exist on type 'GitHubRepo'.
  Did you mean 'full_name'?

88     name: repo.name_with_namespace,
                ~~~~~~~~~~~~~~~~~~~~~

Found 1 error.
```

**这个例子是转 TS 的全部理由**：GitLab 的 `name_with_namespace` 和 GitHub 的
`full_name` 在 `.mjs` 里要跑到那条分支才会炸，在 `.ts` 里 typecheck 就红。
本轮要重写的正是这几个双平台映射文件。

---

## 场景 7：必须逐字节一样能跑的现有用法

**这一条现在能跑，改完之后必须一模一样能跑。**

```console
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs credentials
```

```text
credentials   PASS
0
```

它是**冻结验收资产**，硬编码了 `products/graph/acceptance/run.mjs` 与
`GRAPH_ACCEPTANCE_ROOT`。本轮**代码路径与环境变量名都不改**，正是为了保住它。

同理必须继续绿的还有：

```console
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs projects
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs relations
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs release
```

**注意 `release` 这一条**：它验的是发行包。发行包目录名与 ZIP 名本轮**要改**
（`graph-windows` → `wayfinder-graph-windows`）。

> **已实跑查清，不是冻结冲突，但有一个必须做的动作。**
>
> `verify.mjs` 的冻结范围（`spec.frozenInputs`）**只有 5 个文件**，全是上一轮的对照物：
> `2-prototype/` 下的 `mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、
> `diagram.html`。**产品源码和 `acceptance/suites/*.mjs` 都不在冻结范围内**，可以改。
>
> 但 `acceptance/suites/ux-release.mjs` **硬编码了 6 类包名**：
> `join(RELEASE_ROOT, "graph-windows")`（:169）、`"Graph.cmd"` / `"Graph-Backend.cmd"` /
> `"Stop-Graph.cmd"`（:170, :50, :183, :356）、`"graph-windows-x64.zip"`（:173, :180, :181）。
>
> **改名时必须同步改这 6 类，否则 `verify.mjs release` 当场变红。** 这不是冻结冲突，
> 是改名影响面的一部分（访谈估的「约 60 处验收脚本」就包括它们）。`verification-spec.json`
> 里 `suites.release.cases` 那 8 个 case ID 保持不变即可，`verify.mjs` 只按 ID 匹配。

---

## 场景 8：边界 —— `%LOCALAPPDATA%` 不可写

```text
wayfinder-graph 1.2.0

  错误：无法写入数据目录
        C:\Users\parking\AppData\Local\AES\wayfinder-graph
        EPERM: operation not permitted

  这个目录是 wayfinder-graph 存放配置与缓存的固定位置。
  请检查该路径的权限，或用 --data-root 显式指定另一个可写目录。
```

```console
echo %ERRORLEVEL%
1
```

**不静默退回包内目录。** 静默退回会让「换版本不清零」这条承诺随机失效——用户以为
数据在新位置，实际还在包里，下次换版本又清零一次，而且查不出原因。

---

## 场景 9：边界 —— 旧后端僵死，不响应让位请求

```text
wayfinder-graph 1.2.0

  同身份的旧后端未响应让位请求：
      pid 24188   port 51733   productVersion 1.1.0
      已等待 3.0s

  它可能已僵死。请手动结束该进程后重试：
      taskkill /PID 24188

  或改用其他身份启动：
      WayfinderGraph.cmd --pick
```

```console
echo %ERRORLEVEL%
1
```

**已裁决：不自动强杀。** 按仓库 `AGENTS.md` 的安全边界，只能用启动时捕获的 PID、或
确认端口所属进程且其工作目录属于当前 worktree 后才可终止；本轮不引入按名字杀进程的
路径。被否掉的是「确认端口归属后自动终止」——更顺手，但它引入一条会杀进程的代码
路径，判断错一次就是杀错别人的进程。

**注意这个场景在首次升级时不会出现**，因为那时接管协议根本还没生效：旧 registry 在
包内、新的在 `%LOCALAPPDATA%`，两份互不相见。首次升级走的是 `api-mock.md` §5c 那条
一次性向后兼容路径。

---

---

## 场景 10：收紧预算 —— 这一步动了冻结资产，契约必须明写

**这是扫描时撞出的、会改变契约写法的一条。**

`verify.mjs` 的 performance 分支**确实做了 p95 断言并且会 FAIL**：

```js
const p95 = [...values].sort((a, b) => a - b)[18];
if (p95 > limit) fail(metric + " p95 exceeds " + limit + "ms");
```

所以「预算宽 20–30 倍」的问题不是**没人判**，是**判得太松**。走 `verify.mjs` 会判，
直跑 `run.mjs` 不判——两句话都对，但意思不同，契约里要写准确。

而 `limit` 来自 `verification-spec.json` 的 `performance.budgets`：

```json
{
  "fixture": { "projects": 20, "windows": 5, "issues": 10000, "graphNodes": 500 },
  "budgets": { "hot-switch": 1000, "filter-result": 500, "graph-interactive": 2000 }
}
```

**这个文件是冻结验收资产。** 上一轮契约原文：

> verify.mjs 和 verification-spec.json 为冻结验收资产，**基准替换必须回契约阶段，
> 不降低条件**。

于是有两条结论：

1. **收紧是允许的**——收紧不是降低。但它属于「基准替换」，**必须在本轮契约里明写这次
   替换及其依据**（实测 p95 45 / 17 / 62 ms → 新预算 120 / 50 / 180 ms），不能当作
   实现细节顺手改掉。
2. **本轮四条新预算不能挂进这个 `performance` 段**——`fixture` 也是冻结的
   （20 项目 / 5 窗口 / 10000 Issue / 500 节点），而「700 项目的发现耗时」「空闲一小时
   请求量」用的不是这个 fixture。新预算只能落在 `performance.mjs` **suite 内部断言** +
   本轮自己的 verify 脚本上。

**已裁决**：本轮契约**明写一次基准替换**——`1000 / 500 / 2000` → `120 / 50 / 180`，
依据是实测 p95 `45 / 17 / 62 ms`（约 2–3 倍余量）。

被否掉的两个方案：保留旧预算只加 suite 内部断言（那样 `verify.mjs` 那三条继续宽
20–30 倍，跑 verify 时退化 10 倍照样绿）；收到实测 5 倍即 `225 / 85 / 310`（同样要动
冻结资产，却仍让 3 倍退化悄无声息通过）。

**契约里这一节必须写清三件事**：替换了哪三个值、依据的实测数据、以及「收紧不是降低
条件」这个判断——否则下一个人看到冻结资产被改，无从判断这是合规替换还是违规绕过。

---

## 待办：必须实跑确认，不能靠推断

| #      | 要确认什么                                                     | 状态                                                                                                                                      |
| ------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ~~R1~~ | ~~`verify.mjs release` 是否绑死发行包名~~                      | **已查清**，见场景 7。不是冻结冲突；`ux-release.mjs` 6 处硬编码必须同步改                                                                 |
| R2     | GitLab 15.0.5-ee 的 **detail / links** 接口是否也返回可用 ETag | **未测**。artifact 只实测了**列表**接口。测不通则收益只覆盖列表路径，`api-mock.md` §6b 的假设要缩小。需真实内网请求，留到实现阶段第一步做 |
