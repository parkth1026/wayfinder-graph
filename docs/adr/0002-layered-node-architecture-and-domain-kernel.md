# ADR-0002: 沿 Node 分层演进后端架构，隔离授权上下文、纯领域内核与可恢复 JSON 提交

- Status: Accepted
- Date: 2026-12-12
- Related Issues: `#9`, `#13`, `#14`, `#18`, `#19`, `#20`, `#21`, `#22`

## Context

`Map #1` 已锁定统一只读阅读与导航体验（`ADR-0001`），用户进一步在 `Map #13` 确认四大架构目标：
1. 自有界面通过 API 获取并缓存正文、评论与关系，缓存优先返回并分资源标清检查时间、完整度与延期状态，拒绝内嵌平台网页。
2. 统一启动入口加托盘后台常驻（`Tray Manager (托盘守护)`），支持多账号同时可用、已加入项目自动轻量后台变化检查、个人相关变化合并补提醒，以及异常退出时的有界退避恢复。
3. 首轮目标覆盖全量 Issue `CRUD (增删改查)`，按平台、实例版本与当前授权如实声明能力矩阵；离线草稿人工提交，同字段冲突展示差异，已发结果未知（`unknown`）保持同目标写入屏障且不盲目重发。
4. 上游访问优先使用本机 `gh` 与 `glab`，`github.com` 与内网 `git.51vr.local` 按各自政策与实测余量调度，同时为自有前端与 `Map #8` Agent CLI 提供同一套领域能力。

现有代码（`server/`、`hub/`、`launcher/`、`web-src/`）已具备 `Hub` 多连接反代、双配额池与每项目单文件 JSON 快照，但存在四处结构性缺口：`ProjectStore` 将所有子资源混入单时间戳且与 `ETag` 验证器分文件写入；评论缺少远端稳定 ID；关系与筛选耦合在后端 store 上且仍是旧单焦点局部图；`Outlet` 为单进程全局单例。

2026-12-12 本机实测（`docs/research/2026-12-12-map13-cli-and-instance-probe.md`）进一步确认：
- Windows 下 `gh 2.97.0` 空载启动中位数为 `141.91 ms`，`glab 1.123.0` 为 `288.57 ms`；两者在 `HTTP 304 Not Modified` 时均以 `exitCode = 1` 退出，搭配 `-i` 可从 `stdout` 解析完整状态行与响应头，且 `github.com` 的 `304` 实测消耗 `0` 点 `core` 主配额。
- `git.51vr.local` 实测为 `GitLab 19.4.1-ee` 免费档（`namespace plan = default`，纯 HTTP，无 `RateLimit-*` 响应头，生产环境关闭 GraphQL `__type` 自省，`/api/v4/search` 含中文稳定返回 `HTTP 500`，Issue 工作项不含 `WorkItemWidgetStatus`，原生 `blocks` 链接受付费档限制）。
- 170 条真实双平台 Issue 快照（`415 KB`）在 Node `v22.15.1` 下 `JSON.stringify` 耗时 `0.87 ms`；合成 2000 条完整 Issue（`4.89 MB`）序列化耗时 `9.06 ms`、反序列化耗时 `8.94 ms`。

## Decision

1. **进程与职责拓扑保留 Node 渐进分层，不跨语言重写、不强制单进程合并**。`Tray Manager / Hub` 承担单入口复用、连接目录、进程健康监督（有界指数退避加稳定运行观察期重置）及跨连接共享的逻辑 `admission authority (准入权威)`；每个连接继续按 `AccessContext (授权上下文)`（`bindingId + Principal + authGeneration`）隔离数据目录与运行上下文。
2. **抽出无 I/O 的 `pure domain kernel (纯领域内核)` 与 `Query / Command / Sync` 应用服务契约**。平台 `Provider` 负责把 GitHub 与 GitLab 原始报文归一为稳定 `RemoteRef (远端资源引用)` 或未解析 `Locator (定位符)`；纯领域内核统一计算递归父子层级（原生优先、冲突并列诊断）、`blocked by / blocks` 派生提示、项目级星图 `Graph` 投影与 `Issue 导航` 分组，供 `web-src/` 与 Agent CLI 直接共用。
3. **采用分区原子 JSON 加持久操作日志的可恢复提交，首轮不引入 SQLite、PostgreSQL 或 Redis**。按 `AccessContext` 与项目划分持久化目录，将实体载荷、匹配该响应的 `ETag` 验证器与遍历水位写入同一 `manifest.json` 原子提交单元（先落载荷文件，再原子替换 `manifest.json`，严禁 `304` 跳过 `pending-apply` 或无匹配正文推进水位）；写回意图与 `unknown` 屏障独立持久化在 `operations.json`，不受普通容量淘汰影响。
4. **确立受控 `gh / glab` 子进程传输与实例四层能力声明**。传输层通过显式参数数组、`-i` 响应头解析、`--input -` 标准输入载荷与子进程隔离环境变量绑定身份，将 `exitCode = 1` 且状态行为 `304` 的响应识别为缓存命中，由 Node 按 `per_page = 100` 执行有界分页与页间让权（不用无限 `--paginate`）。`Provider` 按「官方有 API、本实例支持、当前授权可执行、本软件已实现」四层声明能力；针对 `git.51vr.local` 免费档如实关闭原生工作流筛选与全局中文 `/search`，将阻塞与 Issue 级归属写入路由至正文规范行加 `relates_to`。

## Considered Options

- **全量迁移至 SQLite / PostgreSQL 或 Go 后端**：在 2000 Issue 规模下 Node JSON 序列化与解析均低于 `10 ms`，引入原生数据库或跨语言重写会增加构建分发复杂度与迁移成本，且无法消除上游 API 分页与 `unknown` 写入的本质分布式一致性问题，故拒绝。
- **单进程合并所有身份后端**：需要将现有进程级网关与存储全部改造为多租户内存隔离，且单个连接崩溃会影响全部账号；保持 `Hub` 控制面加隔离工作上下文更符合故障隔离与渐进演进。
- **直接内嵌 GitHub / GitLab 网页或退回最低公共字段**：用户已明确拒绝内嵌网页与能力缩水；四层能力矩阵既保留双平台原生完整能力，又避免在免费档实例上伪造不可用入口。

## Consequences

- `Map #13` 下属 `#14`、`#18`、`#20`、`#21`、`#9`、`#22` 六张架构决策票可基于统一实测证据链依次结案。
- 正式产品代码实施可按无返工顺序分批推进：先落地终态 `shared/types.ts`、纯领域内核与新版只读查询/界面，再落地 `CLI` 传输准入与托盘守护恢复，最后开启四层能力矩阵驱动的写回 `Command` 操作。
