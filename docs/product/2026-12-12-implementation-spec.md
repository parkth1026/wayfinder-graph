# Wayfinder Graph 正式产品实施规格与可验证交付契约（v1）

- Status: Ready for Execution
- Date: 2026-12-12
- Authority: [Map `#1` 结案回执](https://github.com/parkth1026/wayfinder-graph/issues/1#issuecomment-7628874037)、[Map `#13` 结案回执](https://github.com/parkth1026/wayfinder-graph/issues/13#issuecomment-7629604417)、[`ADR-0001`](../adr/0001-graph-is-project-star-map.md)、[`ADR-0002`](../adr/0002-layered-node-architecture-and-domain-kernel.md)、[`GLOSSARY.md`](../../GLOSSARY.md)、[双平台 CLI 与实例实测报告](../research/2026-12-12-map13-cli-and-instance-probe.md)

## 1. 目标与架构不变量

本规格将 `Map #1`（产品体验）与 `Map #13`（后端与软件架构）的全部已锁定决议转化为正式产品代码的可执行契约与分批交付单元。所有实现必须遵守以下 6 条全局不变量：

1. **单一类型源与零运行时擦除（`shared/types.ts`）**：跨进程与前后端共享类型统一定义在 `shared/types.ts`，保持纯类型声明（`interface` / `type`），满足 `verbatimModuleSyntax` 与 `scripts/build-web.mjs` 空模块擦除约束。
2. **纯领域内核零 I/O 隔离（`server/domain/`）**：归属树推导、关系权威合并与冲突诊断、`blocked by / blocks` 派生、筛选祖先路径保留、项目星图 `Graph` 投影与单票 `Issue 导航` 分组全部收敛至无网络、无文件依赖的纯函数模块，同时服务自有界面与 `Map #8` Agent CLI。
3. **缓存优先与四维 `ResourceState`**：`Query` 接口只读本地已提交缓存并立即返回，严禁在读详情接口内同步阻塞等待上游评论或关系请求。正文、评论、关系各自独立返回可用性、遍历覆盖（`complete | partial | bounded | none`）、检查与变更时间戳、刷新与权限状态；未缓存或需补鲜时返回共享刷新句柄。
4. **一级视图与关系语义一致性（`ADR-0001`）**：项目一级视图仅保留 `Billboard` 与项目级关系星图 `Graph`，共用顶部筛选栏（默认 `status = "open"`、多标签默认 `tagMatch = "any"`、预置 `wayfinder:*` 快捷标签及 5 类分诊色卡，`Clear` 复位 `status = "open"` 与手动折叠态）。`Graph` 保留金色菱形 `wayfinder:map` 节点；单票内部不设局部拓扑画布，关系阅读统一由顶部 `Issue 导航` 承接。未收录跨仓或失权前置必须显式标为 `未收录 / 状态未知`，严禁视为已关闭。
5. **授权分区与原子可恢复提交（`ADR-0002`）**：数据目录、验证器、在途合并与写回日志按 `AccessContext (bindingId + Principal + authGeneration)` 隔离；实体载荷与对应 `ETag` 验证器、集合水位在同一 `manifest.json` 原子替换单元提交，缺少匹配已应用载荷时拒绝采信 `304`。草稿、未决 `unknown` 操作与失权/移除保留分区豁免普通容量淘汰。
6. **受控 CLI 传输与四层能力矩阵（`ADR-0002`）**：`gh / glab` 子进程通过隔离环境变量绑定凭据、启用 `-i` 解析状态行并将 `exitCode = 1` 的 `HTTP 304` 判为缓存命中、复杂载荷走 `--input -` JSON 标准输入、REST 分页按 `per_page = 100` 有界循环并页间让权。写回按「官方有 API / 本实例版本套餐支持 / 当前授权可执行 / 本软件已实现」四层声明；`git.51vr.local`（`19.4.1-ee` 免费档）隐藏不存在的原生工作流筛选，避免全局中文 `/search` `HTTP 500`，并将阻塞与 Issue 级父子写回路由至正文规范行加 `relates_to`。

## 2. 模块与接口契约

| 层级 | 目标路径 | 核心职责与公开契约 |
| --- | --- | --- |
| 共享类型契约 | `shared/types.ts` | 定义 `AccessContextRef`、`RemoteRef`、`UnresolvedLocator`、`ResourceState`、`QueryEnvelope<T>`、`BillboardQueryData`、`ProjectStarMapData`、`IssueReaderQueryData`、`CapabilityMatrix`、`OperationRecord`。 |
| 纯领域内核 | `server/domain/kernel.ts` | 输入平台归一后的 `DomainIssueInput[]`、筛选参数与注入时钟；纯函数输出 `buildDomainGraph()`、`queryBillboard()`、`queryProjectStarMap()`、`queryIssueNavigation()` 与来源冲突诊断。 |
| 边界校验与查询服务 | `server/lib/query-service.ts` | 校验 URL 查询参数运行时边界，将快照映射为 `DomainIssueInput[]`，组装四维 `ResourceState` 与 `QueryEnvelope<T>`，并在子资源未就绪时异步触发后台补齐而不阻塞已缓存正文返回。 |
| 分区存储与同步引擎 | `server/lib/registry.ts`、`store.ts`、`sync.ts` | 升级 `AccessContext` 分区目录、评论远端稳定 ID（旧数据标 `legacy-unmapped`）、`captured / applied` 两阶段 `manifest.json` 原子提交、`scanId + CAS` 负向校准与受保护容量淘汰。 |
| 受控 CLI 传输与守护 | `server/lib/cli-transport.ts`、`hub/`、`launcher/` | 封装 `gh / glab` 隔离执行器、控制面跨连接共享准入权威（`Principal × bucket` 配额与持久化冷却）、`Tray Manager` 有界指数退避恢复与个人相关变化合并提醒。 |
| 写回命令服务与前端 | `server/lib/command-service.ts`、`web-src/` | 实现 `clientRequestId` 幂等受理、`operations.json` 持久化、离线草稿人工提交、同字段冲突差异对比、`unknown` 同目标写入屏障，以及 `shadcn/ui` 基础组件化的新版 `Billboard / Graph / 阅读器 / Issue 导航`。 |

## 3. 五阶段可验证交付单元（DAG）

所有测试数据统一从 `fixtures/index.mjs` 读取，禁止新建第二套固定样本或触碰原型目录冻结的 `golden v1` 真值。

1. **`U1`（无前置）：终态共享类型契约、纯领域内核与缓存优先 `Query` 服务**
   - 交付：`shared/types.ts` v2 契约、`server/domain/kernel.ts`、`server/lib/query-service.ts`、`/api/v2/projects/:id/{billboard,star-map,issues/:iid}` 只读缓存优先路由（保留 v1 路由兼容在途前端，待 `U2` 切换后清理旧局部图路由）。
   - 验证：`node server/domain/verify-unit1.mjs`（覆盖双平台注册快照、递归祖先展开、`OR/AND/无标签`、原生与正文冲突并列、未收录未知阻塞、`wayfinder:map` 星图保留、详情读接口非阻塞立即返回）+ `npm run typecheck` + `npm run build:web` + `npm run test:fixtures:full` + `npm run test:golden:full`。
2. **`U2`（依赖 `U1`）：`web-src/` 统一阅读器、项目星图 `Graph` 与 `Issue 导航` 正式前端落地**
   - 交付：重写 `web-src/` 消费 `/api/v2/projects/:id/*` 与四维 `ResourceState`，落地共享筛选栏、派生自动展开与 `Clear -> open`、项目星图、右侧预览 + 独立完整页 + 顶部 `Issue 导航` 多层跳转返回与 `760px` 半屏适配；同步迁移 `acceptance/suites/graph.mjs`、`reading.mjs` 至 `ADR-0001` 契约并删除旧单焦点 `server/lib/graph.ts` 路由。
   - 验证：`npm run typecheck` + `npm run build:web` + 7 档宽度（`375px ~ 1440px`）真实 Chromium E2E 连续 3 次通过 + 更新后的 `acceptance` 阅读与星图套件全绿。
3. **`U3`（依赖 `U1`，可与 `U2` 并行）：`AccessContext` 分区原子 JSON 提交与评论稳定身份迁移**
   - 交付：`AccessContext` 目录与代次隔离、评论稳定 ID 与 `legacy-unmapped` 兼容、载荷加 `manifest.json` 原子提交、`304` 匹配载荷校验、`scanId + CAS` 缺失校准及豁免保护分区的容量淘汰。
   - 验证：故障注入测试（`200` 落盘中断后重启 / `304` 缺载荷强制重取 / 跨轮游标失效不拼 `complete` / 同主机双授权不串缓存）+ `identity` / `sync` 验收套件。
4. **`U4`（依赖 `U3`）：受控 `gh / glab` 子进程传输、共享准入权威与 `Tray Manager` 守护恢复**
   - 交付：`CliTransport`（`-i` 解析 `304` 非零退出、`--input -` JSON、`per_page = 100` 有界让权、双层 deadline 取消）、Hub 共享准入权威与持久化冷却、`Tray Manager` 有界退避重启与恢复后合并去重补提醒。
   - 验证：子进程 `304/404/429/timeout` 契约测试、多连接配额与冷却持久化测试、工作进程崩溃有界重启与上限停止故障注入验证。
5. **`U5`（依赖 `U2`、`U3`、`U4`）：四层平台能力矩阵驱动的 `Command` 写回、`unknown` 屏障与增量交互**
   - 交付：双平台四层能力声明与写回执行器（含真实删除、评论 CRUD、关系/正文规范行写回、免费档诚实禁用提示）、`operations.json` 受理去重、离线草稿人工提交、同字段冲突差异视图与 `unknown` 同目标写入屏障。
   - 验证：确定性 mock 双平台写回状态机全路径测试（成功 / 明确失败保草稿 / 超时转 `unknown` 拦同目标放行无关资源 / 重启核验收敛 / 并发同字段冲突）与前端交互 E2E。
