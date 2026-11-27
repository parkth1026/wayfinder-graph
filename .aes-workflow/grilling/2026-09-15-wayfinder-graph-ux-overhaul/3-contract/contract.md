# Goal Contract: 把 wayfinder-graph 的首启、切换与图搜索收回到界面内（hub+反代、快照优先、双池配额）

- Status: Ready
- Target: `products/graph`（发行标识 `wayfinder-graph`）＋ `2026-09-11-graph-backend-productization` 契约的冲突条款标注
- Updated: 2026-09-15

## 原始请求

> 这个需求 现在做的 好像问题很大 。问题：1.第一次启动时候还是要先选身份。不能在前端去选择切换吗？ 2.在前端 切换链接 也没任何用处。没法真的切换 hostname 请你深度调研排查复现现象 我们再讨论怎么修复。

> 还有这里搜索功能 也慢的要死。。 根本没法用。

> 把前面提到的问题 都需要 完美解决的采访。

## 目标

首启选身份、切换连接、添加实例全部在浏览器界面内完成且地址固定；图视图搜索永远即时（上游状态不影响交互）；交互请求的上游配额与后台隔离——让 10 人团队里不碰控制台的成员可以正常使用这个产品。

## Why

- v1.2.0 把两条工程约束直接翻译成了用户可见行为：「一后端=一身份」+「web UI 由后端伺服」使选身份只能发生在控制台（首启必然卡在 TTY 选择器，浏览器在选完后才开）；「图端点内联等上游 links 补齐」使图视图每键搜索实测 14.1s（500 节点 ×150ms 网络延迟），且共享令牌桶（容量 1000、4s 补 1）被打空后每请求等 ≤4s。
- 确认版 mock ④ 曾承诺界面内切换与添加连接，但 api-mock.md 从未定义对应端点、example-run 场景 2 定的是控制台口径——两份确认版对照物互相矛盾，实现取了弱口径且未披露。
- 本轮以常驻 hub（反向代理）承载连接管理，保住「一后端=一身份=一数据目录」（K4）不变，把「选身份发生在哪」从架构约束里解出来。

## 范围

**做**：hub 常驻进程（固定端口、连接首屏、`/c/{connectionId}/` 反代、spawn 编排、接管协议上移）；引导式添加连接（本地凭据检测零上游）；图端点快照优先 + 后台 links 补齐 + SSE 事件；上游配额独立双池（interactive/background）与共享 Retry-After floor；发现缓存加固（版本字段/原子写/身份闸门）；`ratelimit.json` 双池迁移；launcher 瘦身为起 hub（`--pick` 保留为兜底）；Stop 双形态；三个新验收 suite；2026-09-11 契约的 P11 撤销与冲突条款取代的双向标注。

**不做**（执行 Agent 在这些地方停手）：

- 多身份单后端（Q1 裁决排除；K4 保持）
- 后端未绑身份自重启形态（Q1 裁决排除）
- 浏览器内输入 token（Q3=A 前提，安全立场不变）
- `*.localhost` 子域路由（A-1 裁决排除本轮，维持 `/c/{id}/` 路径前缀）
- 图视图的 M2 内容（搜索结果面板、焦点图编辑、Markdown 阅读增强）
- 自动更新 / 开机自启 / 开机保活 watchdog（hub 为 demand-start，双击 cmd 即恢复入口）
- 把 issue detail 的 notes/单点 links 内联拉取改为后台（B8：记录保留现状，归类 interactive）
- 性能优化类（launcher-handoff 重尾等上一轮已知残留继续不追）

## 强约束

### 架构不变量（diagram.html 架构视图为拓扑事实源）

- 浏览器**只连 hub** 一个入口（反代路由 `/c/{id}/`）；身份后端仍各自监听本机端口，直连形态保持 v1.2.0 行为（含切换对话框，不降级）。
- **hub 零上游请求**（C4 裁决）：不枚举验证、不打 `/user`；身份验证始终由选定后 spawn 的后端完成（G5 语义）。
- **hub 只代理自己 spawn 的后端**（K13）：`--pick`、`node server/index.ts`、旧 hub 启动的后端在连接列表呈 `directOnly`，动作为跳转其端口；hub 不代理、不重启它们。
- **一后端 = 一平台一实例一身份一数据目录**（K4）与数据根/`identities\` 布局（K5）不变；hub 不是数据后端。

### 安全面（不变量，全部新端点适用）

- hub 的 Host/Origin 来源校验覆盖**全部入口**——`/api/hub/*`、`/` 静态首屏、`/c/{id}/*` 反代路由、hub health、SSE 透传——无任何端点绕过（H1，与后端既有基线同款）。
- 直连通道的 Host/Origin 校验语义逐字不变（K7）；代理通道 = trustProxy + `X-Wayfinder-Proxy` 密钥头（CSPRNG ≥128bit、每次 spawn 新值、hub 剥离浏览器侧同名头、后端精确字符串比较）；声称代理 token 不符 → 403。
- **后端任何回写 backend.json 的路径不得触碰 `trustProxy` 段**（K14）。
- `slotTarget` 服务端绑定 origin：hub 从 detect 结果集内校验归属，`baseUrl`/`apiBase` 一律由 hub 派生，拒绝客户端自报上游地址（P0-1 闭合）。
- token/凭据不进 URL/日志/诊断包（K3）；代理 token 值注册进 redactor 运行时规则；诊断收集断言不含 `trustProxy`。
- registry（backends.json）原子写（tmp+rename）+ 进程级互斥；hub 与 `--pick` 共用。

### SSE 与存储隔离

- SSE 反代透传：无缓冲直通；浏览器断开时 hub 立即中止上游连接（后端 consumer 归零语义不被中继架空）；hub 侧空闲超时不得小于 15s 心跳（H9 契约 §9）。
- 同 origin 隔离实现义务（A-1 裁决）：SW「API 不缓存」闸门按注册 scope 相对计算；窗口状态键与离线快照键按 connectionId 分键；单 origin XSS 跨身份读面为 accepted risk（记入残留风险）。
- `links-reconciled` 仅在真有补齐完成时发；`links-reconcile-blocked` 仅在受阻时发；links 队列无变化**静默**（不复用 heartbeat——heartbeat 语义属同步轮）。

### 配额与预算（数值锁死，判定程序见下）

- 配额为**独立双池**（结构不变量：interactive 令牌/并发位不被 background 占用）；**批量（>N 请求）工作负载永不进 interactive**；Retry-After floor 为两池共享单例（P8 不可绕保持；恢复期 AIMD——到期后 interactive 首 burst 限个位数再线性放开）。
- 图端点即返：500 节点 stale 场景 p95 ≤ **50ms**；interactive acquire 等待：饱和 background 且无 floor 生效期间 p99 ≤ **100ms**；双击到 hub 交出首屏 ≤ **300ms**、后端 health 就绪 ≤ **2.5s**（原 G1/G-health 沿用）。
- **尺子锁定**：三条统计预算的样本量下限 ≥100（预热不计），判定程序为基准机连跑 3 次取 ≥2 绿、三次原始报告落盘（沿用 2026-09-14 契约追记先例）；样本量与离群处理只能变严不能变松，阈值不属于自主边界。interactive 池三元组数值为自主边界（只能变严），suite 断言行为不断言参数。
- ratelimit.json 双池迁移：旧 schema 读入折算为两池满桶，不得借迁移重新领桶（K8「重启不得重新领桶」延续）。

### 冻结资产与兼容（K1/K11/K12 等）

- `2026-09-08-graph-ux-refinement/3-contract/verify.mjs` 五条逐字节可跑；`Stop-WayfinderGraph.cmd` **带端口参数形态语义逐字节不变**（冻结 case `stop-only-owned` 保绿），无参形态才停 hub+请求全部后端让位。
- 代码路径 `products/graph/` 与 `GRAPH_ACCEPTANCE_ROOT` 不改名；发行包名/入口沿用 wayfinder-graph 体系，**不新增 cmd**（`WayfinderGraph.cmd` 默认即起 hub；包内新增 `hub/` 目录），ux-release `independent-windows-package` required 清单同步 `hub/`。
- launcher 全部既有参数（`--pick` `--candidate` `--slot-prefix` `--data-root` `--import-from` `--diagnose` `--list` `--open` `--no-open`）语义不变；`--diagnose` 输出可增 hub 段。
- 上一轮已锁语义全部延续：只读边界、单轮写盘 ≤1、Retry-After 不可绕、全量兜底轮、structuredClone 回滚、snapshots 分片 JSON、SSE heartbeat/revision 语义、窗口私有状态在前端、`wayfinder:*` 标签解析、运行时零 npm 依赖、`verbatimModuleSyntax`。
- **确认版对照物不可修改**：执行 Agent 改的是产品，不是 `../2-prototype/` 下的任何一份（behavior/api-mock/example-run/mock/diagram/diagram-detail）。界面复刻精度口径为**状态级**：mock 的 9 个状态都要存在且可达，布局不逐像素对照。

## 自主边界

**不用问，直接定**：

- hub 进程内部结构（静态伺服/连接管理/反代/spawn 编排的模块划分）、端口探测实现、`runtime/hub.json` 字段细节
- SSE 事件实现细节（重连策略、心跳间隔沿用 15s）、`staleIids` 有界数组上限（≤64 量级）
- interactive 池三元组数值（只能变严）、双池实现形态、AIMD 参数
- 前端各状态文案、角标样式、转场实现；直连模式卡片的呈现
- 三个新 suite 的内部组织（命令形态必须与既有 suite 一致：run.mjs 带 `--suite`、`--run-id`、`--output` 三参数，退出码 0/1/2 语义同既有 suite）
- 发现缓存加固的 version 字段取值与形状校验实现
- 日志措辞、诊断包 hub 段的字段选择（不泄露 token/trustProxy）

**必须停下来问**：

- 改动本契约强约束里的任何门槛值或不变量
- 引入任何 npm 运行时依赖
- 删除任何既有能力（含直连形态的任何 UI 能力）
- 触碰 `verify.mjs` 或 `verification-spec.json` 中本契约未明确授权的部分
- 修改确认版对照物
- 动 `identities\` 目录布局或数据迁移语义

## 读什么

- `../2-prototype/behavior.md` — 行为对照表（确认版）：A1–A15/B1–B8/C1–C4/D0–D2 变化行、K1–K14 不变清单、配置差异、风险清单
- `../2-prototype/api-mock.md` — 接口报文对（确认版）：§0–§9 与 H1–H11 锁定约定
- `../2-prototype/example-run.md` — 可执行示例（确认版）：12 个场景含必须逐字节不变的现有用法
- `../2-prototype/mock.html` — 界面 mock（确认版）：9 个可切换状态
- `../2-prototype/diagram.html` 与 `../2-prototype/diagram-detail.html` — 架构拓扑事实源（浏览器只连 hub、hub 零上游、代理信任通道）与首启流程视图
- `../../2026-09-11-graph-backend-productization/3-contract/contract.md` — 需回写撤销/取代标注的旧契约（P11 与冲突条款）
- 仓库 `AGENTS.md` 安全边界节；`products/graph/acceptance/lib/`（mockSource/harness/ux-harness，新 suite 复用）

## 要落盘的东西

- D-01: `products/graph/acceptance/suites/hub.mjs` — hub 套件：零控制台首启、单候选直入、异步进入、切换/添加报文（§1–§4）、slotTarget 绑定、directOnly、来源校验（evil Origin/伪造 token）、SSE 断开归零、trustProxy 回写不触碰、registry 原子写、双 hub 接管回收 17600、同版本防二启、Stop 双形态、hub 崩溃恢复
- D-02: `products/graph/acceptance/suites/graph-async.mjs` — 快照优先套件：150ms 延迟注入 + ≥500 stale 节点下 graph 即返 p95 ≤50ms、links 段/staleIids、links-reconciled/blocked 事件序列、followUps 含入 staleRemaining、多窗口引用计数
- D-03: `products/graph/acceptance/suites/quota.mjs` — 双池套件：饱和 background 下 interactive acquire p99 ≤100ms（样本 ≥100）、批量进 interactive 被拒、429 共享 floor 两类同停、ratelimit.json 迁移不重新领桶
- D-04: `2026-09-11-graph-backend-productization/3-contract/contract.md` 的修订标注 — P11（本机 ETag）撤销与 C5 冲突条款取代，双向可见（旧契约标 Superseded/P11 撤销，本契约吸收）

## 验收条件

- AC-001: 全新数据根双击 `WayfinderGraph.cmd` → hub 就绪并 ≤300ms 交出首屏 URL，浏览器打开 hub 首屏，全程零控制台输入；单已验证候选自动直入；进入不等后端就绪（start 立即返回 entry，状态回填）。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite hub --run-id ac001 --output .aes-agents/wayfinder-verify/ac001.json` → 退出码 0 ; [C] 真实环境手测：隔离 LOCALAPPDATA 双击→粘贴 `https://git.51vr.local`→检测→启动并进入，全程不碰控制台（可观察结果截图或口述落盘）
- AC-002: 界面内可「启动并进入」任意已登记未运行连接；非 hub 自启的连接呈 directOnly（跳端口，无启动按钮）；粘贴新实例地址走本地凭据检测（零上游请求），无凭据给精确 glab 命令引导；slotTarget 与 origin 不匹配被 400 拒绝。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite hub --run-id ac002 --output .aes-agents/wayfinder-verify/ac002.json` → 退出码 0（含 detect 零上游断言与 400/409 边界） ; [C] 真实环境手测：切换到另一凭据身份并在界面内添加一个新实例地址
- AC-003: 反代通道安全闭合——伪造 `X-Wayfinder-Proxy` 头 403；带 `Origin: http://evil.local` 的 hub 写端点（start/shutdown/登记）被拒且 hub 存活；SSE 经反代无缓冲透传且浏览器断开后后端 consumer 归零；后端回写 backend.json 不触碰 trustProxy 段；registry 并发写不撕裂。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite hub --run-id ac003 --output .aes-agents/wayfinder-verify/ac003.json` → 退出码 0
- AC-004: 图视图搜索即时——graph 端点在 ≥500 stale 节点 + 150ms/请求上游延迟下本地即返（p95 ≤50ms，样本 ≥100），响应含 `links.staleCount/staleIids/reconciling`；补齐完成推 `links-reconciled`（前端幂等 refetch）、受阻推 `links-reconcile-blocked`；后台补齐消费 followUps，`staleRemaining` 归零等价关系验证完整；多窗口不同 focus 不互踩（引用计数）。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite graph-async --run-id ac004 --output .aes-agents/wayfinder-verify/ac004.json` → 退出码 0 ; [C] 真实环境手测：图视图连续输入搜索词，每键即时响应且角标最终归零
- AC-005: 交互配额硬隔离——独立双池结构不变量成立（interactive 令牌/并发位不被 background 占用）；批量工作负载进 interactive 被拒；上游 429 时两类同停（共享 floor）且迁移 ratelimit.json 不得重新领桶；饱和 background 且无 floor 期间 interactive acquire 等待 p99 ≤100ms（样本 ≥100）。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite quota --run-id ac005 --output .aes-agents/wayfinder-verify/ac005.json` → 退出码 0
- AC-006: hub 生命周期正确——新版本 hub 对旧版本让位后**回收 17600**；17600 被外部进程占用才顺延；同版本 hub 在跑时双击直接复用不二启；Stop 带端口参数语义逐字节不变、无参停 hub+请求全部后端让位（僵死报 PID 不强杀）；hub 崩溃后浏览器给出重启指引且重启回收 17600。
  - Verify: [A] `node products/graph/acceptance/run.mjs --suite hub --run-id ac006 --output .aes-agents/wayfinder-verify/ac006.json` → 退出码 0 ; [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs release` → 退出码 0（含 stop-only-owned 带参保绿）
- AC-007: 兼容与契约面——冻结五条逐字节可跑；既有 suites 全绿回归；直连形态（老书签、`node server/index.ts`、切换对话框）行为不降级；launcher 全参数语义不变；发现缓存加固（version/形状校验/原子写/身份闸门）落地；2026-09-11 契约含 P11 撤销与冲突条款取代的双向标注。
  - Verify: [A] `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs credentials && node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs projects && node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs relations && node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs release && node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs performance` → 各退出码 0 ; [A] `node products/graph/acceptance/run.mjs --suite scheduling --run-id ac007 --output .aes-agents/wayfinder-verify/ac007.json` → 退出码 0 ; [D] `2026-09-11-graph-backend-productization/3-contract/contract.md` 含「P11 撤销」「冲突条款取代」标注（D-04）

**界面复刻精度口径：状态级。** mock.html 的 9 个状态都要存在且可达，布局不逐像素对照。样式细节属于自主边界。

## 挡着的事

- **Windows 防火墙对 127.0.0.1 监听是否弹窗未实测**——执行第一个动作：在干净环境起 hub 监听并确认无防火墙弹窗；若弹窗则破坏静默双击，回契约阶段调整（AC-001 的前提）。
- 真实干净 Windows 账户冷装（AC-001 [C] 档的最强形态）需管理员权限——沿用上一轮等价模拟先例（全新 USERPROFILE/LOCALAPPDATA/TEMP），或等管理员环境补跑。

## 残留风险

- v2 对照物以用户「请继续」口头指令确认，未逐份复核修订细节 — 错了会怎样：安全 P0 修法或 Stop 双形态细节与用户预期有偏差，最终把关只能靠本契约强约束与验收条件兜住。
- 单 origin XSS 跨身份读面为 accepted risk（A-1 裁决） — 错了会怎样：任一连接页 XSS 可读全部在跑身份数据并调 hub 写端点；缓解=issue 正文渲染维持现有转义+slotTarget 已闭合洗出通道+只读产品无写扩散面。
- hub 单点（A-1/Q1 裁决的必然代价） — 错了会怎样：hub 崩溃影响全部连接全部窗口，以崩溃指引+端口回收兜底。
- 每 origin HTTP/1.1 6 连接上限 — 错了会怎样：≥5-6 个 tab 各持 SSE 后普通 fetch 排队，记为已知限制。
- 发现缓存「仅内存」系访谈期事实错误、更正后未在隔离环境重新实测重启路径 — 错了会怎样：若 v1.2.0 落盘实现另有缺陷，D 组加固行可能低估工作量（不改变本轮加固内容）。

## 访谈记录

> 表内百分比是提问当时的主观置信度，记录倾向强度，不是校准概率。

### 第 1 轮（需求，2026-09-15，1-interview）

| 问题 | 候选（当时给的百分比） | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| 身份/切换承载架构 | A hub+跳转 60 / B 自重启 15 / C 多身份单后端 15 / D 最小修补 10 | A | **澄清后细化重问** |
| 图视图取舍 | A 快照优先+后台补齐 55 / B 首开阻塞+进度条 30 / C 混合 15 | A | A |
| 新实例入口 | A 引导式添加 45 / B 只切已有 40 / C 浏览器输 token 15 | A | A |
| 交互隔离 | A 硬预算 65 / B 尽力而为 35 | A | A |
| 团队安装面 | A 仅本人 55 / B 已有他人 30 / C 未分发 15 | A | A |

### 第 2 轮（架构澄清后）

| 问题 | 候选 | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| 承载架构细化 | A1 hub+反向代理 40 / A2 hub+端口跳转 25 / C 多身份单后端 20 / B 自重启 15 | A1 | **A1**（触发：用户问「端口是否固定、与多身份单后端的区别」） |

### 第 3 轮（4 个 subagent 对抗审查后，2026-09-15）

| 问题 | 候选 | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| 同 origin 隔离 | A 维持 /c/ + 工程修隔离 50 / B *.localhost 子域 35 / C 先 /c/ 后迁 15 | A | A |
| Stop 语义共存 | A 带参保留原语义 65 / B 停全部+改冻结 case 35 | A | A |
| 启动节奏 | A 异步先进入 70 / B 同步等就绪 30 | A | A |
| 发现缓存事实更正 | A 确认更正+改加固项 85 / B 先复现实测 15 | A | A |

### 第 4 轮（验收口径，3-contract）

| 问题 | 候选 | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| mock 复刻精度 | A 状态级 70 / B 结构对照 20 / C 双轨 10 | A | A |
| 图即返门槛 | A 新预算 50ms 50 / B 沿用 180ms 35 / C 100ms 15 | A | A |
| acquire 等待上限 | A p99≤100ms 60 / B ≤1s 25 / C ≤50ms 15 | A | A |
| interactive 池参数 | A 自主边界+只能变严 65 / B 锁死三元组 35 | A | A |
| [C] 真实验收范围 | A 三条核心手测 60 / B 全部七条 15 / C 仅自动化 25 | A | A |
| suite 组织 | A 三新 suite 60 / B 七 suite 20 / C 单 suite 20 | A | A |
| G1 口径 | A 沿用 300ms 75 / B 收紧 200ms 25 | A | A |
| 七条后果句 | A 确认 80 / B 改写 20 | A | A |

### 走默认区与确认区定下的（未占提问轮）

| 定了什么 | 档 | 为什么这么定 | 用户 |
| --- | --- | --- | --- |
| 数据根与 identities 布局不变、v1.2.0 数据零迁移 | 默认 | Q5=A 兼容面小 | 未反对 |
| 只读边界与不在浏览器输 token 不变 | 默认 | Q3=A 前提 | 未反对 |
| Host/Origin 校验覆盖全部新端点 | 默认 | 2026-09-11 契约不变量延续 | 未反对 |
| 发行包名/入口沿用，不新增 cmd，包内 hub/ 目录 | 默认 | K1 冻结资产同步义务最小化 | 未反对 |
| P11 撤销（C1）/发现缓存落盘→后更正为加固（C2→A-4）/单候选直入（C3）/hub 零上游（C4）/新契约取代冲突条款（C5） | 确认 | 见第 1 轮前分诊 | 各回确认 |
| 全部裁决、确认与默认项逐轮留痕于访谈过程并聚合为本节 | — | 过程记录是素材，结论在此 | — |

### 值得留痕的判断偏差

- 访谈期把发现缓存判为「仅内存、重启重枚举」（置信写成事实行），被配额审查 subagent 证伪——教训已记：判缓存是否落盘先追类的 file 字段。
- v1 草稿 §2b 把启动写成同步等就绪，被架构审查指出重新串行化了 v1.2.0 既有流水线（冷启动回退 ~2s），轮 3 改异步。
- v1 mock 状态⑧顺手把直连形态切换对话框降级为提示语，被一致性审查按「删除既有能力」拦截，v2 撤回。

## 设计取舍

### D-1 多身份的路由与隔离载体（三轮裁决）

| 方案 | 怎么做 | 代价 | 为什么没选 |
| --- | --- | --- | --- |
| A2 hub+端口跳转 | 入口固定，选定后跳各身份端口 | 每身份地址不同，书签/离线壳按端口分开 | 用户要单一固定地址 |
| C 多身份单后端 | 一进程管多身份 | 隔离边界降到进程内，K4/预算/缓存隔离/接管全重写 | 破坏契约家族核心不变量 |
| B 后端自重启 | 未绑身份启动，选定后自重启 | Windows 生命周期复杂度最高，切换断连 | 复杂度不匹配收益 |
| `*.localhost` 子域 | 每身份一个子域，per-origin 存储天然隔离 | Host 校验/大规模改；离「单一固定地址」远一步 | 轮 3：结构收益真实但推翻已裁决的 A1 形态，记为可复议项 |
| A1（选定）hub+反代 /c/{id}/ | 单一固定地址，进程隔离保留 | 三层存储隔离靠实现义务+XSS 记 accepted risk | — |

选定 A1。存储隔离是本方案最贵的一部分，subdomain 是它的结构性解，若本轮实现中发现三条隔离义务的验收成本失控，回契约阶段复议。

### D-2 启动节奏（异步先进入）

| 方案 | 怎么做 | 代价 | 为什么没选 |
| --- | --- | --- | --- |
| 同步等就绪 | start 等后端就绪+认证才返回 entry（v1 草稿 §2b） | 冷启动回退 ~2s，弃用既有 boot 2×2 异步 UX | 与「即时响应优先」的 Q2 裁决精神相悖 |
| 异步（选定） | start 立即返回 entry，就绪/认证经 status 端点回填 | 认证失败在进入后才呈现 | — |

### D-3 Stop 双形态（冻结资产保绿）

带参保留 v1.2.0 逐字节语义（`stop-only-owned` 不红），无参扩展停全部。唯一消解路径，无候选竞争。

### D-4 配额双池 vs 优先级通道

独立双池（per-class reservation）优于 strict priority：双向结构性防饥饿、可作性质测试断言；priority lane 有理论饥饿且需要调参维持。聚合预算按跨类总和核算（interactive 不豁免 P14）。
