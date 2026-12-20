---
name: verify-remote-write-once
description: 验证 Wayfinder Graph 新建 Issue 的防重复写入、回读确认和崩溃恢复。修改 CommandService、远端写入、操作日志或传输层后使用。检查 GitHub 和 GitLab 的本机模拟协议。
---

# verify-remote-write-once

本技能是一个 `bounded model checking (有界模型检查)` 循环：在**真实的产品代码**上穷举事件顺序。只有上游平台被脚本化的 `fetch` 取代。

## 何时运行

改动以下任一处，改完就跑：

1. `server/lib/command-service.ts`（`load` / `commitEntry` / `persistEntries` / `submitCommand` / `submitDraft` / `recheckWriteRefusals` / `dispatchPersistedEntry` / `verifyUnknownOperation` / 屏障与重复创建守卫）。
2. `server/lib/remote-write.ts`（`createRemoteWriter` 的 `targetFrom` / `confirm` / `execute` / `verify`）。
3. `server/domain/kernel.ts`，或任何写路径的 `transport (传输层)`。
4. `operations.json` 的格式或分区目录布局。

只改界面、只读接口、CLI 展示层时不需要跑。

## Launch

在仓库根使用 Node.js 24 或更高版本。缺少依赖时运行 `npm ci`。每条命令启动一个独立进程，无需启动服务、登录平台或开启远端写入。先读[测试数据规范](../../../docs/agents/fixtures.md)。检查器从 `fixtures/index.mjs` 加载公开样本 `recorded-github-parking-agents-20261129`，复用 #36 的标题和正文。

## Doctor

```powershell
node .agents/skills/verify-remote-write-once/scripts/check.mjs --doctor
```

只读加载被测模块和样本。要求退出码为 0、`ok: true`、`version` 与仓库根 `package.json` 一致、`issue: 36`。失败时先检查运行环境与样本。

## Drive

按[功能索引](./features/README.md)选择路径。用户入口和界面断言见[新建 Issue](../verify-wayfinder-graph/features/create-issue.md)。验证用户操作时按[浏览器技能](../verify-wayfinder-graph/SKILL.md)执行该路径。只检查写入逻辑时可单独执行下列命令。

```bash
# 默认检查两个平台
node .agents/skills/verify-remote-write-once/scripts/check.mjs

# 8 个变体，9 次运行，每次都要检测到指定故障
node .agents/skills/verify-remote-write-once/scripts/check.mjs --mutants

# 打印全部状态（排查失败、确认某个场景有没有被覆盖）
node .agents/skills/verify-remote-write-once/scripts/check.mjs --list
```

可选参数：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--platform github\|gitlab\|all` | `all` | 两个平台并行探索 |
| `--draft N` `--verify N` `--crash N` | 1 / 2 / 2 | 动作次数上限。提交固定为每个请求键最多 2 次 |
| `--depth N` | 40 | 安全阀。被它截断的运行报 `PARTIAL`，退出码 3 |
| `--workers N` | `min(8, 核数-2)` | 每个平台的工作线程数 |
| `--real-fs` | 关 | 整个探索都写真实磁盘。慢，而且会被环境打断，见下文 |

参数拼错、缺值、多余，一律退出码 2。拼错的参数不会被当成默认值：否则检查范围会变小，却照样报通过。

退出码：

| 码 | 含义 |
| --- | --- |
| 0 | 默认运行中两个平台均 `PASS` 且已穷尽。其他模式只代表所选检查成功 |
| 1 | 有反例；或场景没到齐；或内存文件系统与真实磁盘不等价；或坏变体存活 |
| 2 | 用法错误、检查脚本自身出错、坏变体已不再匹配产品代码 |
| 3 | 没有发现问题，但顺序被 `--depth` 截断，没有穷尽 |

## Evidence

保留命令、标准输出、标准错误和退出码。以下 PowerShell 命令为每次运行创建独立目录，并在任一步失败时停止。

```powershell
$check = '.agents/skills/verify-remote-write-once/scripts/check.mjs'
$out = New-Item -ItemType Directory -Path ("data/verify-remote-write-once/" + [guid]::NewGuid().ToString('N'))
foreach ($mode in 'doctor','default','mutants') {
  [string[]]$options = if ($mode -eq 'default') { @() } else { "--$mode" }
  $log = Join-Path $out.FullName "$mode.txt"
  "node $check $options" | Set-Content -LiteralPath $log -Encoding utf8
  node $check @options 2>&1 | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  "exit=$code" | Add-Content -LiteralPath $log -Encoding utf8
  if ($code) { throw "$mode failed ($code)" }
}
```

默认运行要按下面四项核对两个平台。变体检查还要求 `mutants: 9/9 killed`。记录本机模拟平台、线上未验证。界面操作和正式命令行故障演练另行取证。

### PASS 的四个条件

输出里的 `PASS` 同时满足下面四条。任何一条不满足都不会打印 `PASS`。

1. **没有反例**：每一步之后六条不变式都成立，见下文。
2. **已穷尽**：输出里是 `cut=0`。`cut` 大于 0 表示还有顺序被深度上限截断。
3. **场景到齐**：输出里「场景到达次数」一行的七项都大于 0。缺任何一项都报 `FAIL coverage`。这一条防止「没有走到出问题的地方」被当成通过：一个平台上一条操作都成功不了，不变式也不会被违反。
4. **磁盘对照**：默认模式下，探索在内存文件系统里进行。收尾时把探索用到的全部浅层顺序（本版 52 条）在真实磁盘上再回放一遍，每一步的状态和文字都必须与内存里一致。不一致报 `FAIL disk-equivalence`。

同一次运行的数字必须可以复现。产品没改而数字变了，先怀疑检查脚本，不要先下结论。

## 检查什么

被测对象是真实的 `CommandService` 和真实的 `createRemoteWriter`，通过真实的 `submitCommand` → `submitDraft` → `dispatchPersistedEntry` → `execute` → `confirm` 调用链运行。`operations.json` 通过产品自己的 `writeFileSync` + `renameSync` 写入。

六条不变式（代码里的名字）：

| 不变式 | 一句话 | 代码里怎么核对 |
| --- | --- | --- |
| `persist-before-send` | POST 一到上游，磁盘上该请求键已恰有一条 `dispatched/pending/blocksTargetWrites=true` 的记录 | `receivePost` 在 POST 离开进程的那一刻读盘 |
| `no-second-post-while-unresolved` | 同内容操作在途或 unknown 时，第二个 POST 不会发出；第二次提交被 `TARGET_WRITE_BARRIER_UNKNOWN` 拒绝 | POST 时刻读盘 + 每次提交调用的返回值 |
| `one-post-per-request-key` | 同一 `clientRequestId` 的上一个 POST 没定论前，不再发第二个 | 上游账本按请求键计数 |
| `retry-same-key-is-deduplicated` | 重交已有请求键返回已有操作（`deduplicated: true`），不抛错、不重发；一次动作里 `submitCommand` 重入不超过 4 次 | `submitCommand` 的返回值 + 重入计数 |
| `success-requires-matching-readback` | 操作变为 `succeeded` 的那一步，必有一次 200 回读与它的 `target (远端目标)` 一致（同 stable id、同编号、同标题），且上游账本里有这个事项 | 每步比对响应记录与账本 |
| `crash-keeps-barrier` | 重启后，磁盘上每条 `dispatched/pending` 变成 `unknown + blocksTargetWrites=true + verifying`；每条 unknown 或在途操作都有屏障；`succeeded` 的操作屏障已撤 | 崩溃前后比对内存记录与磁盘记录 |

每条不变式至少对应一个坏变体，另外有一个坏变体专门检验第 3 条（场景到齐）。坏变体只在内存里改写模块源码，不动磁盘上的产品代码。改了被覆盖的代码后 `--mutants` 报退出码 2，说明变体的匹配式失效：先更新变体，再下结论。

### 上游被脚本化成什么

| 请求 | 可选结果 |
| --- | --- |
| `GET user` | 200，当前身份 |
| `POST` 新建 | 201 且是我们的事项；上游创建了但响应丢失；201 但回执指向别人的同号事项（我们的内容没有创建）；403 |
| `GET` 按编号回读 | 我们的事项；别人的同号事项；404；网络失败 |

交给产品的响应对象只有 `status` 和 `json()` 两个成员。`json()` 仍由真实的 `Response` 解析。产品在这条路径上只用到这两个成员。

其他动作（评论、标签、关闭等）不在本检查内。

## 失败了怎么读

输出先给结论行，再给到达反例的完整事件顺序。读法：

1. 看 `FAIL` 后面是哪一类：`invariants=`（反例）、`coverage 缺少=`（场景没到齐）、`disk-equivalence`（替身不等价）。
2. `invariants`：先读每条 `[不变式名] detail`。它写明哪个 `clientRequestId`、那一刻磁盘或内存里的状态。再读顺序行：` › ` 分隔每一步，`; ` 之后是该步的结果标注，例如 `k1: pending → unknown`。
3. `check harness error` 是检查脚本自己出错，不是反例。退出码 2。带着输出里的现场去找脚本原因。
4. 用 `--list` 确认场景是否本来就在覆盖范围内。每个 `[n]` 是一个状态，`n` 是深度。被拒绝的提交不改变状态，所以不会出现在列表里；它到达了多少次看「场景到达次数」里的 `refused`。

反例通常是产品代码的问题。先用反例复现，再改产品代码。不要改不变式去迁就反例；要改不变式，先改 Map #43 的验收条目。

## `--real-fs` 的限制

`--real-fs` 让整个探索都写真实磁盘。它比默认模式慢十倍以上，而且在这台机器上会被环境打断：16 个线程同时做 `renameSync` 覆盖已存在的文件时，系统以 `EPERM` 拒绝。2026-12-15 的 14 次压力运行（深度 12）里 12 次被打断。

检查脚本对这类故障是 `fail-closed (故障即停)` 的：落盘失败、或产品抛出 `ApiError` 以外的异常，整次检查以退出码 2 中止，不把故障之后的走向当成被测行为。看到 `EPERM` / `EBUSY`，重跑或去掉 `--real-fs`。

修改 `commitEntry`、`persistEntries` 或 `load` 后，另跑 `--real-fs --workers 1`。保留中断记录。用 `--mutants` 分别核对新建和重交草稿。检查器通过 TypeScript 语法树定位 `CommandService.commitEntry`，只允许该方法内有一次直接持久化调用。缺失或不唯一时退出 2。两条路径都须命中 `persist-before-send`。新建漏写时磁盘上没有该请求键。重交漏写时磁盘上仍是旧草稿。

## 建模假设

**已验证**（检查本身证明，范围见「穷尽记录」）：

- GitHub 和 GitLab 两个平台在六条不变式上行为一致。`--mutants` 里的 `no-author-check` 在两个平台上都被杀死，说明 GitLab 的作者字段分支确实被执行。
- 请求键 2 个、提交 ≤ 2、重交草稿 ≤ 1、核验 ≤ 2、崩溃 ≤ 2 的范围内，状态空间已穷尽。

**假设**（有依据，没有被本检查证明）：

- 崩溃 = 进程在任意两个 `await` 之间丢失全部内存；`operations.json` 已落盘的内容不丢。落盘本身的崩溃一致性（写到一半断电）没有建模。每次落盘都成功。
- 上游只有上表列出的行为。真实平台的超时、限流、5xx 没有建模。
- 单进程。检查器不证明多个进程写同一分区时的安全性。
- 默认模式下 `operations.json` 在内存文件系统里（`memfs.mjs`，接管 5 个同步调用）。它与真实磁盘的等价性由第 4 条（磁盘对照）在 52 条浅层顺序上见证，不是全面证明。
- 两个状态按下面这些字段判等：磁盘上的操作日志、内存里的记录、上游账本、仍可响应的在途请求，加上到达它所用的动作次数。行为不同但字段相同的两个状态会被合并。没有证明这种合并不存在。
- 回读时的身份是 `principalId = 7`，写权限为真。

**未建模**：真实网络与 `gh` / `glab` CLI、界面流程、非新建类动作、多进程、磁盘半写。

## 动作次数上限与穷尽记录

上限不是拍脑袋定的：每条上限对应验收条目里的一个故障。加一上限，状态数大约翻倍。

| 上限 | 默认 | 覆盖的故障 | 超过默认值新增的状态 |
| --- | --- | --- | --- |
| 提交（每个请求键） | 2 | 第二次提交撞上未定论的同内容操作 | 固定值 |
| `retryDraft` | 1 | 403 → 手动复核 → 重交草稿 | 2 时 GitHub 状态数不变（1075） |
| `verify` | 2 | 第一次核验无结论，第二次成功；核验在途时再次核验 | 1 时 560 个状态 |
| `crash` | 2 | 核验在途时再次崩溃 | 小 |

穷尽记录（2026-12-15，HEAD `deb25da`，默认上限）。产品没改时，你的输出应当与下表一致：

| 项 | GitHub | GitLab |
| --- | --- | --- |
| 状态 / 回放 / 无变化 | 1075 / 6278 / 2729 | 1075 / 6278 / 2729 |
| 最大深度 / `cut` | 23 / 0 | 23 / 0 |
| `accepted` | 10560 | 10560 |
| `refused` | 86 | 86 |
| `returnedExisting` | 2053 | 2053 |
| `succeeded` | 736 | 736 |
| `verified` | 6346 | 6346 |
| `crashRecovered` | 468 | 468 |
| `rechecked` | 3737 | 3737 |
| 磁盘对照的顺序数 | 52 | 52 |

什么时候要重新推导上限：新增一种上游结果、新增一个动作、或 `operations.json` 多了字段。做法是把上限加一跑一次，状态数不涨就停。改了产品代码后数字变了是正常的，这时更新上表。

## 已知但不在不变式里的行为

读列表时会遇到，它们不是检查脚本的缺陷：

- **收到 201 之后、回读完成之前崩溃**：回执（事项编号）只存在于内存。重启后操作是 unknown 且没有 `target`，`verifyUnknownOperation` 永远无结论。这个行为是安全的（不会重复创建，不会报成功），但相同内容的新建会被一直拒绝。要不要在收到 201 时立即落盘回执，是产品决定。
- **发送前落盘失败**。用 `node --test acceptance/draft-atomicity.test.mjs` 另行核对。新建和重交草稿都应保留原操作集合，不得发送请求。默认模型假定落盘成功，不能替代这组测试。
- **发送后或核验时落盘失败**。同一测试还检查回执、写入屏障、临时文件清理和并发投影。发送后结果未能落盘时，当前服务保留已有回执和 `unknown`，仅通过核验恢复。核验结果落盘成功后才能解除屏障。进程退出或断电会丢失尚未落盘的回执。若磁盘只留下 `pending`，重启后恢复为 `unknown`。缺少回执时，平台回读可能一直没有结论，不能据此重发。

## Cleanup

检查器在退出前停止工作线程并删除本轮 `data/tmp/wf-write-once-*` 临时目录。失败后同样检查 `cleanup warning`，只处理日志明确标出的本次目录。保留 `$out`，用 `Get-ChildItem -LiteralPath $out.FullName` 核对三份记录。

## Helpers

- [scripts/check.mjs](./scripts/check.mjs) 是检查入口（世界、事件、不变式、坏变体、磁盘对照）。
- [scripts/memfs.mjs](./scripts/memfs.mjs) 由默认命令自动加载，无需单独运行。
- 需要状态明细时运行 `node $check --list > "$($out.FullName)/states.txt"`。
