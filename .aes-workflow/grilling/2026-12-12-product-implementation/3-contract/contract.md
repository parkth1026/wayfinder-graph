# Goal Contract: 正式落地 Wayfinder Graph 统一阅读器、项目星图、分区原子存储、受控 CLI 传输守护与四层能力写回（U1–U5）

- Status: Ready
- Target: `shared/types.ts`、`server/`、`web-src/`、`hub/` 及 GitHub 实施地图 `#25`（子工单 `#26`、`#27`、`#28`、`#29`、`#30`）
- Updated: 2026-12-12

## 原始请求

> 行 按照 路径 2
> 我可以直接跑 contract.md了吗 ？
> 好 请继续

## 目标

在不引入过渡兼容技术债的前提下，将 `Map #1`（`ADR-0001`）与 `Map #13`（`ADR-0002`）锁定的全部产品体验与后端架构决议正式落入 `shared/`、`server/`、`web-src/` 与 `hub/`：完成终态共享类型与纯领域内核（`U1`）、统一阅读界面与项目星图 `Graph` 及顶部 `Issue 导航`（`U2`）、`AccessContext` 分区原子 JSON 提交与评论稳定身份（`U3`）、受控 `gh / glab` 子进程传输与共享准入及托盘有界退避守护（`U4`）、四层平台能力矩阵驱动的 `Command` 写回与 `unknown` 写入屏障（`U5`），并通过全套确定性验证后收口实施地图 `#25`。

## Why

- 历史产品代码仍停留在单焦点局部图（`server/lib/graph.ts` 过滤掉 `wayfinder:map`）、读详情阻塞等待上游评论、单文件快照与 `ETag` 分离写入、无 `AccessContext` 代次隔离及纯只读状态，与已结案的 `ADR-0001`、`ADR-0002` 存在结构断层。
- 旧契约 `.aes-workflow/grilling/2026-12-11-product-experience-and-prototype/3-contract/contract.md` 仅服务于原型封版且显式禁止修改 `server/`、`web-src/`、`hub/`、`launcher/`；新建本正式实施契约使五阶段产品代码交付具备单一可执行的 `[A]` 档门禁。

## 范围

做什么：
- **U1（`#26`）**：`shared/types.ts` v2 终态契约（保持纯类型空擦除）、零 I/O 纯领域内核 `server/domain/kernel.ts`、非阻塞缓存优先查询服务 `server/lib/query-service.ts` 与 `/api/v2/projects/:id/{billboard,star-map,issues/:iid}`。
- **U2（`#27`）**：`web-src/` 升级为 `Billboard` + 项目级星图 `Graph` 一级双视图（共享默认 `open + OR` 筛选栏、`wayfinder:*` 快捷标签、5 类分诊固定色卡、免费档隐藏原生工作流、`Clear -> open` 恢复手动折叠态），支持右侧浮窗预览与 GitHub 风格独立完整页、顶部 `Issue 导航` 多层 `blocked by #N / blocks #N` 跳转原路返回、四维 `ResourceState` 状态条及 `760×850` 桌面半屏布局。
- **U3（`#28`）**：`server/lib/partition-store.ts` 与存储层支持 `AccessContext (bindingId + Principal + authGeneration)` 分区隔离、评论远端稳定 ID（旧缓存标 `legacy-unmapped`）、先载荷后 `manifest.json` 同单元原子提交（缺少匹配已应用载荷拒绝采信 `304`）、`scanId + CAS` 缺失校准及豁免草稿/`unknown`/失权分区的容量淘汰。
- **U4（`#29`）**：`server/lib/cli-transport.ts`（`windowsHide`、隔离环境绑定凭据、`-i` 解析 `exitCode = 1` 的 `HTTP 304`、`--input -` JSON 标准输入、`per_page = 100` 有界分页让权与调用者/任务双层 deadline）、`hub/lib/admission-authority.ts`（`Principal × 资源桶` 配额与持久化冷却）及 `hub/lib/tray-supervisor.ts`（进程崩溃有界指数退避恢复、稳定观察期重置计数、不对断网/429 重启健康进程、个人相关变化合并去重补提醒）。
- **U5（`#30`）**：`server/lib/command-service.ts`、`/api/v2/projects/:id/{operations,commands}` 与阅读器增量操作入口，执行四层能力矩阵校验（含真实删除、评论 CRUD、`git.51vr.local` 免费档正文规范行路由与不支持项诚实说明）、`operations.json` 持久 `clientRequestId` 幂等去重、离线草稿人工提交、同字段冲突差异返回及 `unknown` 同目标写入屏障。

不做什么：
- 不内嵌 GitHub / GitLab 第三方网页作为正式详情页。
- 首轮不引入 SQLite、PostgreSQL、Redis 或新增第三方运行时 npm 依赖。
- 不修改原型目录冻结的 `golden v1` 基线文件（`docs/research/prototypes/2026-11-28-billboard-graph/fixtures/golden/v1/`），不绕过 `fixtures/index.mjs` 新建第二套固定样本。
- 不在本契约内设计 `Map #8`（`#5`）的 Agent CLI 业务子命令（CLI 直接复用 `server/domain/kernel.ts`）。

## 强约束

- **单一类型源与零运行时擦除**：`shared/types.ts` 只能包含 TypeScript 类型声明，`npm run typecheck` 与 `npm run build:web` 必须零错误，且编译后 `web/` 不得生成 `types.js` 运行时冗余。
- **真实浏览器 E2E 三件套防护（`AC-002`）**：`server/domain/verify-unit2.mjs` 启动真实后端与 Playwright Chromium，在 `1440×900` 宽屏与 `760×850` 桌面半屏下连续运行 **3 次独立 `BrowserContext`** 全部通过才返回退出码 `0`；禁止 `skip`、放宽断言或静默吞掉 `pageerror`。
- **冻结样本与黄金基线保护**：`npm run test:fixtures:full` 与 `npm run test:golden:full` 必须保持全绿，`consumerIssueCopies` 必须为 `0`。
- **读路径零上游阻塞不变量**：`/api/v2/projects/:id/issues/:iid` 必须立即返回已提交缓存正文与顶部 `Issue 导航`，子资源刷新合并转后台执行。
- **写回安全屏障不变量**：离线草稿恢复网络后禁止自动提交；同字段并发冲突保留草稿并返回差异；`unknown` 操作持久化后阻止同目标冲突写入，同时放行无关资源操作。

## 自主边界

不用问，直接定：
- `server/domain/`、`server/lib/`、`hub/lib/` 与 `web-src/` 内部不改变对外 wire 契约的模块拆分与辅助类型命名。
- 零依赖确定性星座力导布局参数、固定色卡对比度微调与退避默认阈值（如窗口上限次数与稳定观察期秒数）。

必须停下来问：
- 引入新的运行时 npm 依赖、原生数据库或改变 OS 系统服务自启动行为。
- 触碰冻结 `golden v1` 真值文件或删减四层能力矩阵中的目标能力。

## 读什么

- `docs/product/2026-12-12-implementation-spec.md`
- `docs/adr/0001-graph-is-project-star-map.md`
- `docs/adr/0002-layered-node-architecture-and-domain-kernel.md`
- `docs/research/2026-12-12-map13-cli-and-instance-probe.md`
- `GLOSSARY.md`
- `docs/agents/fixtures.md`

## 验收条件

- AC-001: `U1` 终态共享类型、零 I/O 纯领域内核与缓存优先 `Query` v2 接口对全部 85 组注册 fixture 保持 `Billboard` 与项目星图命中集合恒等、保留金色菱形 `wayfinder:map`、保留未收录未知阻塞与原生/正文冲突诊断，且慢速上游下读详情接口非阻塞立即返回。
  - Verify: [A] `npm run typecheck && node --experimental-strip-types server/domain/verify-unit1.mjs` → 退出码 0
- AC-002: `U2` 新版 `web-src/` 正式构建产物在连续 3 次独立 Chromium 浏览器上下文（含 `1440×900` 宽屏与 `760×850` 半屏）中走通共享筛选栏（默认 `open + OR`、`wayfinder:*` 快捷标签、免费档隐藏工作流、`Clear -> open` 恢复折叠）、`Billboard` 派生自动展开、项目星图缩放平移点星预览恢复、右侧预览切独立完整页及顶部 `Issue 导航` 多层 `blocked by / blocks` 跳转逐层返回，且零 `pageerror`。
  - Verify: [A] `npm run build:web && node --experimental-strip-types server/domain/verify-unit2.mjs` → 退出码 0
- AC-003: `U3` 分区原子提交模块按 `AccessContext (bindingId + Principal + authGeneration)` 隔离缓存与验证器、保留评论稳定 ID（旧数据标 `legacy-unmapped`）、先写载荷后原子替换 `manifest.json`、在载荷缺失或 `pending-apply` 时拒绝采信 `304`、执行 `scanId + CAS` 负向对账，且容量淘汰豁免草稿/`unknown`/失权保留分区。
  - Verify: [A] `node --experimental-strip-types server/domain/verify-unit3.mjs` → 退出码 0
- AC-004: `U4` 受控 `CliTransport` 通过隔离环境变量绑定身份、`-i` 解析将 `exitCode = 1` 的 `HTTP 304` 判为缓存命中、`--input -` 传递 JSON 载荷、`per_page = 100` 有界循环让权且单个等待者超时不取消共享任务；共享准入权威跨重启持久化冷却；`TraySupervisor` 对进程崩溃执行有界退避重启并在上限停机，对断网/429 不误重启健康进程，且恢复后合并去重补提醒。
  - Verify: [A] `node --experimental-strip-types server/domain/verify-unit4.mjs` → 退出码 0
- AC-005: `U5` 四层平台能力矩阵驱动的 `Command` 写回服务与前端操作入口正确执行 `clientRequestId` 持久化幂等去重、免费档不支持项拦截与正文规范行路由、离线草稿人工提交、同字段并发冲突差异返回，以及超时/崩溃后的 `unknown` 同目标写入屏障（无关资源照常可写）与核验收敛；全仓类型、构建、fixture 与 golden 门禁全绿。
  - Verify: [A] `node --experimental-strip-types server/domain/verify-unit5.mjs && npm run typecheck && npm run build:web && npm run test:fixtures:full && npm run test:golden:full` → 退出码 0

## 交付后人工复核

- 启动本机服务并在 `760×850` 桌面半屏窗口打开真实 GitHub / GitLab 连接，抽检 `Billboard` 筛选自动展开、项目星图 `Graph` 点星预览、顶部 `Issue 导航` 多层 `blocked by #N` 跳转返回及阅读器新增草稿/评论体验。

## 设计取舍

### D-1 一次锁定终态 `Query / Command` 契约 vs 先基于旧快照拼过渡只读界面

选择先锁定 `ADR-0002` 的终态 `shared/types.ts` 与纯领域内核（`U1`），再并行推进新版前端（`U2`）与后端存储/传输/写回（`U3–U5`），避免在即将淘汰的单时间戳 `ProjectSnapshot` 与单焦点 `graphScope` 上编写注定二次推翻的前端绑定代码。
