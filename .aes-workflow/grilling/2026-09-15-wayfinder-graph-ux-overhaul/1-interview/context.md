# Context Snapshot: 2026-09-15-wayfinder-graph-ux-overhaul

- 创建：2026-09-15T00:59:54+08:00
- 分片来源：无，宿主直接调查（本会话已完成三缺陷的复现与根因定位，证据在下方「已查事实」与聊天记录）

## 任务陈述

> 把前面提到的问题 都需要 完美解决的采访 。（前文三个缺陷：①第一次启动还是要先选身份，不能在前端去选择切换吗；②在前端切换链接也没任何用处，没法真的切换 hostname；③搜索功能慢的要死，根本没法用）

## 用户提出的方案

未提出具体方案；对三缺陷各给了修复方向并带推荐（连接/身份=方向 A 常驻 hub；搜索=R1 快照优先+SSE 增量、R2 配额隔离、R3 发现缓存落盘、R4 裁掉本机 ETag），用户尚未裁决任何一条。

## 意图假设

任务陈述是「修三个 bug」，意图层是「产品对 10 人团队可用」：首启与身份切换不该逼普通成员面对控制台；界面里的「切换连接」必须名副其实；核心交互（搜索/看图）不能因上游网络状态卡死。三件事共同指向同一判断：v1.2.0 把工程约束（一后端=一身份、links 现势性）直接翻译成了用户可见的行为，这一轮要把它们收回到工程层。

## 已查事实

| 事实 | 出处 | 分类 |
| --- | --- | --- |
| 首启无 `last-used.json` 必落控制台选择器 `pickerFlow()`，浏览器在选完身份后才开 | `products/graph/launcher/launcher.ts:1266-1300,665-671`（本会话复现） | Fact |
| web UI 由后端进程伺服，后端按身份 spawn——选身份之前不存在任何界面 | `server/index.ts:157,170`；`launcher.ts:575-592` | Fact |
| 前端「切换连接」只能导航到已在跑的其它后端端口；未运行连接仅显示提示；无任何启动/重绑/添加连接端点 | `web-src/app.ts:1479-1513`；api.ts 全路由枚举（本会话） | Fact |
| 图端点 `GET /graph` 内联 `await ensureLinksForScope`，范围内 links 过期节点先打上游再返回 | `server/lib/api.ts:937-951` | Fact |
| 图视图每键搜索防抖后无条件重发 `api.graph` | `web-src/app.ts:308-315,1680-1690` | Fact |
| 实测：列表视图搜索（万条 Issue）p50 16ms/p95 26ms 无问题；图视图 links 全冷 500 节点×150ms 延迟 = 14.1s，热 21ms | 本会话 mock+150ms 延迟注入实测 | Fact |
| 令牌桶全后端共享一个：容量 1000、4s 补 1、并发 6；`Retry-After` 不可绕且落盘 | `server/lib/gateway.ts:56-61,133-138`；diagnostics `rateLimit.bucket=gitlab:host` | Fact |
| 同步轮 updatedAt 变化的节点重新变冷（linksFetchedAtKey!==updatedAt），活跃团队下持续产生内联上游补齐 | `server/lib/sync.ts:409-419` | Fact |
| ~~发现缓存（700 项目）仅内存，后端重启即全量重枚举~~ **2026-09-15 subagent 审计证伪并经宿主复核**：v1.2.0 已落盘（`api.ts:214` 传 `cacheFile=discovery-cache.json`；`client.ts:126-216` fresh/touch 落盘、load 读回、SWR 语义）。原判断误读 `discoverProjects` 的内存字段、未追进 `DiscoveryCache` 类。剩余真实缺口：无版本字段与形状校验（旧形状可致 filter 抛错）、写入非原子（非 tmp+rename）、身份核验闸门未显式绑定缓存命中 | `server/lib/api.ts:214`；`server/lib/client.ts:126-216` | Fact（更正） |
| 确认版 mock ④ 画了「添加连接：粘贴实例地址」输入框并自问「身份选择降级进界面后控制台还留不留」；example-run 场景 2 定换身份=console `--pick`；api-mock.md 未定义任何连接端点——三份确认版互相矛盾，实现取弱口径且 FINAL-REPORT 未披露 | `.aes-workflow/grilling/2026-09-11-…/2-prototype/{mock.html:1109-1135,1425-1436,example-run.md:41-73,api-mock.md}` | Fact |
| api-mock §2/P11 锁定的本机 ETag（projectId-revision-queryHash）完全未实现；If-None-Match 只在上游路径 | `server/lib/outlet.ts:144-166`；全库 grep 无 queryHash | Fact |
| 2026-09-11 契约锁定 K4「一后端=一身份=一数据目录」并把「多身份共用一进程」列入不做 | 该契约 `contract.md` 范围/不变清单 K4 | Fact |
| 数据根布局 `%LOCALAPPDATA%\AES\wayfinder-graph\identities\{platform}-{host}-{identityId}\` | 契约标识符表；launcher.ts:225-231 | Fact |
| 团队场景：10 人、各自机器各自账号、git.51vr.local（GitLab 15.0.5-ee）、成员项目 700 量级 | 2026-09-11 契约 Why/访谈 | Fact（跨边界，来自上游契约而非本仓库） |
| v1.2.0 发行包已构建（09-14），tag 未推送；是否已有团队成员安装使用未确认 | memory graph-backend-productization-state | Blocked（须问，见提问 Q5） |

## 验证基建候选池

| 途径 | 命令/位置 | 代价 |
| --- | --- | --- |
| 产品验收套件（18 个：access/discovery/graph/sync/reading、ux-*5、产品化新 7、性能） | `node products/graph/acceptance/run.mjs --suite <id> --run-id X --output Y` | 低；新行为需新增/扩展 suite |
| 冻结验收资产（五条：credentials/projects/relations/release/performance） | `node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs <path>` | 冻结，改产品不改尺子；新入口进程需同步 ux-release 六类包名 |
| mock GitLab（支持 delay/fail/Retry-After 注入） | `acceptance/lib/mockSource.mjs` | 低；本会话搜索复现已用 |
| 真实浏览器 harness | `acceptance/lib/ux-harness.mjs`、`browser.mjs` | 中；UI 流程（首启/切换）验收要用 |
| 真实 Provider 验收（git.51vr.local） | `docs/operations/real-provider-acceptance.md` | 中；涉及凭据与预算，交互隔离/切换终验要用 |
| 用户本人手测 | 用户机器双击入口 | 零基建；终态 [C] 档证据 |

## 术语冲突

- 用户口中的「切换链接/切换 hostname」≈ 契约与 UI 文案的「切换连接」（平台+实例+身份三元组）。本轮按仓库词「连接」落盘，涵盖用户所指的 hostname 维度。

## 四分类

- **Fact**：上表全部；含复现数据与契约矛盾证据。
- **User decision**：①身份/连接承载架构（hub vs 后端自重启 vs 多身份 vs 最小修补）；②图视图「关系边现势性 vs 即时响应」取舍；③「添加连接」入口形态（含是否允许浏览器输 token，牵动安全立场）；④交互请求上游隔离是硬预算还是尽力而为；⑤已安装面（升级路径权重）；另：P11 本机 ETag 补实现/正式裁掉（改锁定约定）。
- **Agent-owned**：hub 进程形态与端口策略、SSE 事件设计、分桶/分层具体机制、发现缓存落盘格式、防抖时长、UI 文案、测试组织。
- **Blocked**：团队成员实际安装使用情况（仓库外事实，只能问）。

## 决定边界未知项

- （已随访谈落定）「首启零控制台交互」成立：Q1=A1 hub+反代，选择进 hub 首屏。
- （移交契约阶段）双击交出 URL ≤300ms（G1）在 hub 形态下量「hub 就绪并交出首屏」；交互隔离的上限数值、hub 端口占用回退策略同理。

## 未知项

- （已答）团队成员安装面：Q5=A 只本人装过/在测，升级路径按自动迁移+首启提示设计。
- （仍开放，工程实测项）Windows 防火墙对 127.0.0.1 监听是否弹窗——执行 Agent 首步验证；若弹窗则破坏静默双击，需回契约阶段调整。
