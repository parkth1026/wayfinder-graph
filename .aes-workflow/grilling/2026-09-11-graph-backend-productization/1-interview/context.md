# Context Snapshot: 2026-09-11-graph-backend-productization

- 创建：2026-09-11T16:40:00Z
- 分片来源：`facts/产品身份标识符.md`、`facts/后端代码现状.md`、`facts/验证基建.md`、`facts/前序契约约束.md`

## 任务陈述

> https://claude.ai/code/artifact/c6bd16c4-25e9-4e1b-96d4-4ec11a9b24c2 基于这个 我们开始定 goal contract

上游材料为 Artifact《Graph 后端产品化》（2026-09-10 在 git.51vr.local / GitLab 15.0.5-ee / 700 成员项目 / 样本 157 Issue / Node 24.19.0 上的真实实测诊断）。它给出实测台账、五个根因、R1–R8 改进方向、四步落地顺序、五条明确不做，以及建议产品名 Wayfinder 与安装位 `%LOCALAPPDATA%\AES\Wayfinder\`。

## 用户提出的方案

用户带来的是 artifact 本身，即一份已成型的诊断与改进方案。访谈把其中「建议 / 可以 / 值得」的措辞逐条还原为待裁决项，而非当作既定事实。用户在 Q2 自行提出产品名 `wayfinder-graph`（推翻了三个候选选项），在 Q4 拒绝按工作量选择、要求直接给出针对其处境的最佳实践判断。

## 意图假设

任务陈述是「定 goal contract」，真正要解决的问题是 artifact 结论先行那一段：**products/graph 至今是一个「可验收的交付物」，不是一个「可安装的产品」**。差别在于交付物的单位是「这一次的 ZIP」（自包含、一次性、数据放包里是对的），产品的单位是「别人机器上长期存在的一个东西」（有名字、有固定的家、有升级和卸载、崩了留证据）。

访谈确认了「发给团队 10 人量级、各自机器各自账号」这个前提仍然成立（Q1=A），它同时启用四个维度：第二次打开、第二个版本、第二个小时、第二千个 Issue，外加第五个「第二个人」。第 3 步「分发就绪」整块只因为这个答案而存在。

访谈另外撞出一件 artifact 没看到、但会改变本轮性质的事：**这个产品的验收尺子本身是坏的**（见下表），所以本轮不只是改后端，还必须把尺子修到「绿」这个字有意义。

## 已查事实

完整分片见 `facts/`。下表只列会改变目标、范围、验收或难逆成本的条目。

| 事实                                                                                                                                                                                                                             | 出处                                                                      | 分类                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------ |
| `products/graph` 只有一次提交（M1 双平台接入与 Windows 独立发行），M2/M3 从未实现                                                                                                                                                | `git log -- products/graph` → `38fcead86`                                 | Fact                           |
| 数据根硬编码在包内：生成的 `Graph.cmd` 传 `--data-root "%DIR%data"`                                                                                                                                                              | `products/graph/release/build.mjs:61`                                     | Fact                           |
| 启动器与后端各有一套「包内 data」默认值，无任何 `%LOCALAPPDATA%` 分支                                                                                                                                                            | `launcher/launcher.mjs:14,27`、`server/index.mjs:39`                      | Fact                           |
| `dataDirFor()` 键为 `platform-host-account`，已验证身份 id 不参与命名                                                                                                                                                            | `launcher/launcher.mjs:140-143`                                           | Fact                           |
| 空账号槽因 `?? "default"` 与 `\|\| "default"` 不一致，同一后端得到两个不同串                                                                                                                                                     | `launcher/launcher.mjs:141` vs `:174`                                     | Fact                           |
| `backendId` 有两套互不相同的生成规则                                                                                                                                                                                             | `launcher/launcher.mjs:174`、`server/index.mjs:48`                        | Fact                           |
| 版本号两个源不一致：MANIFEST 取 package.json 的 1.0.0，`/api/diagnostics` 回硬编码 1.1.0                                                                                                                                         | `server/lib/api.mjs`                                                      | Fact                           |
| `User-Agent: graph-local` 只在 1 处设置，另外 3 条上游请求路径根本没带                                                                                                                                                           | `server/lib/client.mjs`                                                   | Fact                           |
| **`wayfinder` 已被产品自己占用**：是它读取的 Issue 标签命名空间 `wayfinder:map/research/prototype/grilling/task`，三处重复实现                                                                                                   | `server/lib/model.mjs:1`                                                  | Fact                           |
| 改名影响约 100 处（产品源码约 40 + 验收/真实检查脚本约 60）                                                                                                                                                                      | `facts/产品身份标识符.md` 附表                                            | Fact                           |
| 冻结的 `verify.mjs` 硬编码的是**代码路径** `products/graph/acceptance/run.mjs` 与环境变量名 `GRAPH_ACCEPTANCE_ROOT`——两者都不是用户可见标识符，代码路径不改名则该冲突不存在                                                      | `2026-09-08-graph-ux-refinement/3-contract/verify.mjs`                    | Fact                           |
| 代码里零迁移逻辑，README 给的升级方案是手工拷 data 文件夹                                                                                                                                                                        | `products/graph/README.md`                                                | Fact                           |
| GitLab 稳态一轮 51 次请求；**GitHub 侧实为 126 次**（`getRelations` 内含 4 个端点），artifact 只实测了 GitLab                                                                                                                    | `server/lib/sync.mjs:12,117`、`github.mjs`                                | Fact                           |
| 每条审计后还跟一次 `reconcileLinks`，稳态一轮是 51 而非 26                                                                                                                                                                       | `server/lib/sync.mjs:117`                                                 | Fact                           |
| `discoverProjects` per_page=**20**、串行翻页、零缓存；每次搜索都是完整成员项目枚举                                                                                                                                               | `server/lib/client.mjs:25,89-95`                                          | Fact                           |
| `gitlab.mjs` 整个 fetch 层无 validator / If-None-Match / 304                                                                                                                                                                     | `server/lib/gitlab.mjs`                                                   | Fact                           |
| **GitHub 侧 ETag 基建不能原样照抄**：三层约 30 行，但键是完整 URL，而增量枚举 URL 带每轮变化的 `updated_after=` / `since=`，照抄会得到只增不减、命中率为零的 map                                                                 | `server/lib/api.mjs:104-128`、`client.mjs:145-150`、`github.mjs:73,84,86` | Fact                           |
| 后端 `setInterval` 零命中；`SYNC_INTERVAL_MS=30000` 在前端；关窗即停止同步而进程常驻                                                                                                                                             | `web-src/app.ts:24`                                                       | Fact                           |
| `launcher.mjs:187` 确为 `["ignore","ignore","ignore"]` + `detached`，全项目无任何 `.log` 落盘，唯一证据是 `synclog.json`                                                                                                         | `launcher/launcher.mjs:187`                                               | Fact                           |
| 缓存身份错位的后果需限定：`expectedIdentity` 会拦截换绑，结果是数据目录被 `IDENTITY_CHANGED` 锁死，而非静默混数据                                                                                                                | `launcher/launcher.mjs`                                                   | Fact                           |
| `ensureLinksForScope` 在**循环体内**逐节点全量 `persist()`                                                                                                                                                                       | `server/lib/sync.mjs:231`                                                 | Fact                           |
| 无 `schemaVersion` 字段                                                                                                                                                                                                          | `server/lib/store.mjs`                                                    | Fact                           |
| 只读边界成立：server/launcher 全部 6 处 fetch 均无 method，默认 GET                                                                                                                                                              | `facts/后端代码现状.md`                                                   | Fact                           |
| 打包 Node 为 v24.19.0，零 npm 运行时依赖；`node:sqlite` 本机实测可直接 import 无需 flag，FTS5 在                                                                                                                                 | `products/graph/package.json`、实测                                       | Fact                           |
| **`store.syncCount` 恒 `undefined`，导致 `initialSync` 永远停在 `"pending"`**（artifact 未提及）                                                                                                                                 | `server/lib/store.mjs`                                                    | Fact                           |
| 每轮同步整份 `structuredClone` 深拷贝；`search` 每请求建两遍阻塞索引且无条件返回全部命中 iid                                                                                                                                     | `server/lib/sync.mjs`、`search.mjs`                                       | Fact                           |
| **`suites/performance.mjs` 内部一条时延阈值断言都没有**，只测量并返回 p95；预算全在 `verify.mjs` 里，直跑 `run.mjs` 即使超标也 PASS                                                                                              | `acceptance/suites/performance.mjs`                                       | Fact                           |
| 现有预算 1000/500/2000ms，最近实测 p95 为 **45/17/62ms**——宽 20–30 倍，退化 10 倍照样绿                                                                                                                                          | `3-contract/verify.mjs`                                                   | Fact                           |
| M1 的 `verification-spec.json` 声明 12 个 suite，**只实现了 4 个**；`sync` 的 22 条 case 全部未实现（含 `persistent-cache-reused`、`api-count-timeline-evidence`）                                                               | `acceptance/`、`verification-spec.json`                                   | Fact                           |
| 「装第二个包，缓存仍在」这类断言核实为**确实一条都没有**                                                                                                                                                                         | `acceptance/regressions.mjs`                                              | Fact                           |
| `sync.mjs:128` 的 `requests.detail === 5` 绑死同 case 的 `auditBatchSize: 5`，是脆断言                                                                                                                                           | `acceptance/suites/sync.mjs:128`                                          | Fact                           |
| 无 CI 门、无覆盖率工具、`run.toml` 无 graph action——全部靠人手跑                                                                                                                                                                 | 仓库根                                                                    | Fact                           |
| 前三轮共 5 份契约、25 条 AC，档位只有 [A]24 段 / [C]14 段，无 [B][D]                                                                                                                                                             | `.aes-workflow/grilling/2026-09-0*/3-contract/`                           | Fact                           |
| 已锁硬约束：只读（不写上游、不调度 Agent、不集成宿主）；一后端 = 一平台一实例一身份、仅本机监听；缓存不得跨实例/身份/项目混用                                                                                                    | 前三轮契约「强约束」节                                                    | Fact                           |
| 已锁硬约束：视觉沿用 aes-agent 设计语言，冻结 V3 双轨（mock SHA 已锁，`verify.mjs` / `verification-spec.json` 不可改）                                                                                                           | `2026-09-08-graph-ux-refinement`                                          | Fact                           |
| M3/AC-003 已锁：30s 可见检查、切回 5s、同项目一轮 inflight、无消费者不轮询、5 窗口共用 inflight、身份级预算、Retry-After 不可绕                                                                                                  | `2026-09-08-graph-ux-refinement/3-contract/contract-m3.md:80`             | Fact                           |
| M3/AC-004 已锁固定规模门槛 20/5/10000/500，1000/500/2000ms p95                                                                                                                                                                   | 同上 `:83`                                                                | Fact                           |
| M1/AC-004 写明「升级丢配置」是拒收后果 → 数据目录搬家**必须带迁移**                                                                                                                                                              | `2026-09-08-graph-ux-refinement/3-contract/contract.md`                   | Fact                           |
| 数据目录搬到 `%LOCALAPPDATA%` 与已锁契约**不冲突**（契约全文无位置规定），但新目录须按实例/身份/项目分层、不落 token                                                                                                             | `facts/前序契约约束.md` 冲突判断节                                        | Fact                           |
| 后端自跑调度与已锁契约**不冲突**，反被「预算不按窗口各算一份、5 窗口共用 inflight」倾向支持；须保留 `hidden-no-consumer-idle`、切回 5s，且每窗口 last-seen/查询/视口/交接目标不得进后端全局状态                                  | 同上                                                                      | Fact                           |
| `node:sqlite` 无禁令，但第二轮把依赖选型划进「自主决定+锁版本」、第三轮把「新外部依赖」划进「必须停下来问」，两轮口径打架                                                                                                        | 同上                                                                      | User decision（已裁决，见 Q4） |
| **整仓主流是 TS，`products/graph` 后端是唯一例外**：`apps/server/src` 673 ts / 5 mjs，`packages/` 217 ts，仓库根 `scripts/` 35 ts / 7 mjs；而 `products/graph` 后端 42 个 mjs（server 15、launcher 1、acceptance 25、release 1） | 全仓文件统计                                                              | Fact                           |
| `products/graph` 前端已是 TS（`web-src/` 6 个 .ts），`tsconfig.json` 只 `include: ["web-src/**/*.ts"]`，编译到 `web/`                                                                                                            | `products/graph/tsconfig.json`                                            | Fact                           |
| 上一轮契约只把 TS 用在前端（自主边界原文「TS前端预构建与实际typecheck」），**后端为何留 mjs 无任何契约记录**，属默认延续而非决定                                                                                                 | `2026-09-08-graph-ux-refinement/3-contract/contract.md:50`                | Fact                           |
| **实测用产品自己打包的 `node.exe` v24.19.0 直接运行 `.ts` 成功**，无需 flag、无需编译、无需依赖（type stripping）——「发行包要零构建直接跑」这个曾经唯一站得住的留 mjs 理由已不成立                                               | 本机实测，`dist-release/*/graph-windows/runtime/node.exe`                 | Fact                           |
| type stripping 只支持可擦除语法（不可用 `enum` / `namespace` / 构造函数参数属性）；现有 7 个 class（`Backend`、`GitLabClient`、`GitHubClient`、`ApiError`、`ProjectStore`、`SyncEngine`、`SyncLog`）**均未使用**这些，不构成障碍 | `products/graph/server/lib/*.mjs`                                         | Fact                           |
| `package.json` `engines` 现为 `node>=20`，而 type stripping 需 22.6+、实际打包 24.19.0                                                                                                                                           | `products/graph/package.json`                                             | Fact                           |
| **存储早已按项目分片**：`this.file = join(dataDir, "snapshots", \`${projectId}.json\`)`，每个项目一份快照文件                                                                                                                    | `server/lib/store.mjs:22`                                                 | Fact                           |
| **配置与缓存已经分离**：配置合计约 1.3KB（`backend.json` 417B + `projects.json` 263B + `backends.json` 623B），缓存是 `snapshots/2130.json` 404KB（157 Issue），`runtime.json` 150B 与 `synclog.json` 2.1KB 可丢                 | `dist-release/*/graph-windows/data/backends/` 实际目录                    | Fact                           |
| 因此**「迁移成本」是不存在的成本**：配置 1.3KB 几行代码搬完，缓存无需搬迁（重拉 157 Issue 只要 6.6 秒）。前两次对 sqlite 的裁决都建立在这个虚构成本上                                                                            | 同上                                                                      | Fact                           |
| M3 锁的 10000 Issue 是 **20 个项目的总量**（门槛 20/5/10000/500），分片后每项目约 500 Issue ≈ 1.3MB，写一次约 5ms                                                                                                                | `contract-m3.md:83` + 分片事实                                            | Fact                           |
| artifact 所称「全量重写 412KB」的痛点实为 `sync.mjs:231` **循环体内逐节点 persist**——是调用时机问题，与存储引擎无关                                                                                                              | `server/lib/sync.mjs:231`                                                 | Fact                           |
| `search.mjs` 的低效是**内存索引每请求重建两遍**，属内存问题非存储问题，加索引缓存即可解决，不需要 FTS5                                                                                                                           | `server/lib/search.mjs`                                                   | Fact                           |

## 验证基建候选池

下一阶段的验收途径从这里选。**这个项目的尺子当前是坏的，任何挂在旧基建上的验收条件都要先说明它落在哪一档。**

| 途径                                                                                   | 能验什么                               | 代价                                                                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A 类：12 条 suite 走两份 `verify.mjs`（旧 8 + M1 的 `ux-` 4），跑 mock + 真实 Chromium | 功能与 UX 主流程                       | 单跑 4–75 秒，全跑 3–5 分钟；**12 个只实现了 4 个**，其余 8 个属「代价含先建」                              |
| A 类内的 `performance.mjs`                                                             | p95 时延                               | **内部零阈值断言**，预算在 `verify.mjs` 里；要当真尺子用必须先把断言下沉到 suite 内部（本轮 Q6=B 已定要做） |
| B 类：`regressions.mjs` 8 条自建回归                                                   | 回归项                                 | 不进任何尺子，要接进 verify 才算数                                                                          |
| C 类：`real-checks/run-real.mjs`                                                       | 真实内网 GitLab 路径                   | 需 glab CLI + 内网 GitLab 可达；不能在无凭据环境跑                                                          |
| C 类：`real-checks/run-real-m1.mjs`                                                    | 真实双平台 + 真打包 + 真跑 `Graph.cmd` | 还需真实 Windows 凭据槽 + github.com 可达；实测 75 秒                                                       |
| D 类：`launcher-check.mjs`                                                             | 启动器路径                             | 需 Windows + 已构建包                                                                                       |
| E 类：`typecheck` / `build:web`                                                        | 类型与构建                             | 无额外代价                                                                                                  |
| 新建：把本轮四条预算做成 suite 内部真断言                                              | 请求量、写盘次数、冷启动、检索时延     | 要改 `performance.mjs` 结构；请求量断言需要一个可计数的上游桩                                               |
| 新建：`regressions.mjs` 加「装第二个包，缓存仍在」                                     | 数据目录搬家的核心收益                 | 需要能模拟两个包路径                                                                                        |
| 人工：干净机器（或干净用户配置）冷装到能看图                                           | 分发就绪整块                           | **无自动化可能**，需第二台机器或干净用户配置；只能挂人工档                                                  |
| 人工：杀掉后端后从日志查得到死因                                                       | 可支持性                               | 同上                                                                                                        |

## 术语冲突

| 用户的词                             | 仓库里的词                                    | 出处                     | 裁决                                                                                                                                 |
| ------------------------------------ | --------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Wayfinder`（artifact 建议的产品名） | `wayfinder:*` 是产品读取的 Issue 标签命名空间 | `server/lib/model.mjs:1` | 用户裁决为产品名 `wayfinder-graph`：`wayfinder:*` 保持指标签空间，`wayfinder-graph` 指「画那个空间关系图的工具」，语义可区分而非双关 |
| `Graph`（现产品名）                  | `products/graph/` 代码路径；UI 里的「关系图」 | 全仓                     | 产品名改为 `wayfinder-graph`；**代码路径 `products/graph/` 不改**；UI 词「关系图」不受影响                                           |

## 四分类

### Fact

见上表。全部由仓库或环境证据回答，已告知用户，未占用提问。

### User decision（已裁决）

| #                           | 决定                 | 用户选择                                                                                                                                                                  |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1                          | 使用场景与规模       | A：团队内分发 10 人量级，各自机器各自账号；第 3 步分发就绪整块进范围                                                                                                      |
| Q2                          | 产品身份             | 自定义：产品名 `wayfinder-graph`，数据目录同名（推翻三个候选选项）                                                                                                        |
| Q3                          | 轮询节奏冲突         | A：以 artifact 为准，改写 M3 节奏条款（15s 活跃 / 指数退避到 5min / 切回立刻补一轮）                                                                                      |
| Q4 → Q4R → **Q4R2（最终）** | 存储引擎             | **本轮不换 `node:sqlite`，且不做任何准备**（撤回「预先收窄 store 读写面」）。只把单轮写入字节数记进 `/api/diagnostics` 作为将来换与不换的可观测触发条件。经三次裁决，见下 |
| Q5                          | 与 M3 的契约关系     | A：本轮吸收 M3/AC-003 与 AC-004 并明写替换，M3 缩成 AC-001/AC-002 两条继续独立待做，M2 完全不动                                                                           |
| Q6                          | 验收尺子修到什么程度 | B：新预算做成 suite 内部真断言 + 现有三条时延预算收紧到实测水位 2–3 倍；不含补齐 8 个未实现 suite                                                                         |
| Q7                          | 第四条预算形态       | A：「单轮同步写盘次数 ≤ 1」，另加零成本观测点（单轮写入字节数进 `/api/diagnostics`）                                                                                      |
| Q8 → **Q8R（最终）**        | 后端转 TS 范围       | A：`server/` + `launcher/` 全转共 16 文件，`acceptance/` 保持 mjs。结论两次相同，理由已更换                                                                               |

#### Q4 的三次裁决与依据变化

这一项被裁决三次，是整份访谈里判断偏移最大的地方，下一个改这份契约的人应从这里开始重新验证。

1. **第一次（不换 + 预先收窄接口）**——依据里有一条是「一次只改一样」。用户质疑其来源，核实结果：**仓库、CLAUDE.md、docs、前三轮契约、三份技能文件全部 0 命中**。唯一来源是 artifact 第六节第 4 步的一句具体论证（「同时改数据格式和数据位置会让迁移出问题时无法二分定位」）。它被错误地一般化成通用原则并被命名，然后用来覆盖用户明确要求的判断。
2. **第二次（换 sqlite）**——依据换成「数据目录搬家与换引擎共用同一次迁移，分两轮等于同一件事做两遍」。
3. **第三次（不换，且不做准备）**——补查 `store.mjs:22` 发现存储早已按项目分片、配置与缓存早已分离，**「迁移成本」根本不存在**（配置 1.3KB、缓存可重拉）。前两次共用的论证轴同时被证伪。最终依据：分片设计已把规模问题切开，今天不存在可感知的痛（每项目一轮约 1.3MB / 约 5ms）；artifact 所指的痛实为 `sync.mjs:231` 的调用时机问题；FTS5 想解决的是内存索引问题；WAL 被版本接管协议覆盖。

Q4R2 与 Q8R 结论相反，但用的是同一条标准：**它今天解决一个真实存在的痛吗？** sqlite 不解决（收益全在未来，且因分片设计那个未来可能不来），TS 解决（本轮要重写的正是双平台字段映射最密集的文件）。第二条标准：**做一半的准备总是错的**——sqlite 的「预先收窄接口」错，TS 的「只转 6 个」也错（边界 `any`），各自要么做全要么不做。

### Agent-owned

- ETag 键的具体设计（只要满足「增量 URL 的变动参数不进键」）
- 有界并发的具体并发数（4–6 路区间内）
- 令牌桶限流器的实现形态
- 日志滚动策略与脱敏实现细节
- `search.mjs` 索引缓存的实现形态（只要满足「不再每请求重建两遍」）
- 配置迁移代码的实现方式（只要满足「首次运行自动搬走 1.3KB 配置、老用户无感；缓存不搬，重拉」）
- 后端 tsconfig 段的具体配置（`allowImportingTsExtensions` / `noEmit` / strict 程度）
- 前端「正在连接」状态的呈现形式

### Blocked

无。凭据、内网 GitLab、Windows 环境在本机均可用。

## 决定边界未知项

无。全部待定项已归类并裁决。

## 未知项

- **GitLab 15.0.5-ee 的 detail / links 接口是否也返回可用 ETag**：artifact 只实测了**列表**接口的 `If-None-Match` → 304，detail/links 未测。实现时必须实测，测不通则 R2 的收益只覆盖列表路径。不阻塞契约。
- **团队 10 人各自的上游环境**：是否都是 git.51vr.local 同一实例、是否有人用 github.com、各自成员项目数量级是否也在 700 量级。跨出仓库边界，代码里读不出来。影响的是预算数字的适用范围，不影响本轮范围。已作为残留风险候选。
