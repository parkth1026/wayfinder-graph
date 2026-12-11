# Map #13 本机 CLI 传输、双平台实例能力与快照序列化实测证据

- 执行时间：`2026-12-11T17:44:38Z` 至 `17:47:10Z`（本机香港时间 `2026-12-12`）
- 运行环境：`win32 10.0.26300 (x64)`，`Node.js v22.15.1`，`gh 2.97.0 (2026-07-31)`，`glab 1.123.0 (5686d74)`
- 方法边界：严格只读探针（`GET`、条件 `GET`、只读 GraphQL 查询及本地 `fixtures/index.mjs` 基准序列化），零远端写入、零凭据落盘。

## 1. Windows 子进程启动与有界分页实测

| 测量项 | 实测数据 | 架构结论 |
| --- | --- | --- |
| `gh --version` 连续 5 次空载启动 | `131.61 ~ 187.01 ms`，中位数 **`141.91 ms`** | 每次子进程调用有约 `142 ms` 固定冷启动开销，高频单条轮询不可每条资源盲目拆进程。 |
| `glab --version` 连续 5 次空载启动 | `282.67 ~ 390.74 ms`，中位数 **`288.57 ms`** | 内网单页 REST 总耗时 `593 ~ 774 ms` 中约 `40% ~ 48%` 为本地子进程启动成本。 |
| `github.com` 2 页列表（24 单，`per_page=15`） | `--paginate --slurp`：**`1960.70 ms`**；Node 逐页 2 次调用：**`2488.12 ms`**（单页 `1235.67 ms` / `1252.12 ms`） | `--paginate` 省去约 `263 ms/页` 额外进程与握手开销，但无 `--max-pages` 且无法页间让权或逐页落盘水位；REST 同步必须采用 `per_page=100` 的 Node 有界逐页循环，多子资源读取可用单次有界 GraphQL 查询摊薄启动成本。 |
| `glab api graphql` 参数传递方式 | `-f query=...` 多行参数耗时 `5.12 ~ 7.35 s`；`--input -` 标准输入传 JSON 耗时 **`629.91 ~ 1021.56 ms`** | Windows 下 `glab` GraphQL 与复杂写回载荷统一通过 `stdio`（`--input -` + `Content-Type: application/json`）传入，避免命令行转义与高延迟。 |

## 2. 条件请求 `304`、错误分帧与配额实测

| 平台与请求 | 退出码 `exitCode` | `stdout` 状态行与关键头 | `stderr` | 架构结论 |
| --- | --- | --- | --- | --- |
| `gh api -i` 首次 `200` | `0` | `HTTP/2.0 200 OK`；`ETag: W/"16c3..."`；`x-ratelimit-remaining: 4990`（`used: 10`） | 空 | 返回弱验证器 `ETag`、`Cache-Control: private, max-age=60` 与 `Link` 分页头。 |
| `gh api -i -H If-None-Match` 命中 `304` | **`1`（非零）** | `HTTP/2.0 304 Not Modified`；`x-ratelimit-remaining: 4990`（`used: 10`，**零扣减**）；正文长度 `0` | `gh: HTTP 304` | **关键证据**：`gh` 对 `304` 返回退出码 `1`，传输适配器必须先解析 `-i` 状态行识别 `304`（不可按 `exitCode !== 0` 判失败）；实测 `304` 不扣减 `github.com` 的 `core` 主配额。 |
| `glab api -i` 首次 `200` | `0` | `HTTP/1.1 200 OK`；`ETag: W/"9931..."`；`x-total: 202`；无 `RateLimit-*` 头 | 空 | `glab 1.123.0 -i` 实测包含完整 HTTP 状态行（澄清 help 文档歧义）；内网 `/issues` 与 `/notes` 均返回 `ETag`。 |
| `glab api -i -H If-None-Match` 命中 `304` | **`1`（非零）** | `HTTP/1.1 304 Not Modified`；保留 `ETag` 与分页头；正文长度 `0` | `glab: HTTP 304` | 与 `gh` 一致，`glab` 在 `304` 时退出码同样为 `1`，统一状态行解析器可同时覆盖双平台。 |
| 双平台不存在编号 `999999` | `1` | `HTTP/2.0 404 Not Found` / `HTTP/1.1 404 Not Found` + JSON 错误体 | `gh: Not Found (HTTP 404)` / `glab: 404 Not found (HTTP 404)` | `-i` 模式下 `4xx/5xx` 均可稳定分离 HTTP 状态码、响应头、JSON 错误正文与 `stderr`。 |

## 3. 双平台实例与当前授权能力矩阵实测

### 3.1 `github.com`（当前账号 `parkth1026`，仓库 `parkth1026/wayfinder-graph`）

- **配额与权限**：`core` 限额 `5000/h`，`graphql` `5000/h`，`search` `30/min`；令牌 `x-oauth-scopes: gist, read:org, repo, workflow`；本仓 `viewerPermission = ADMIN`。
- **API 版本兼容**：默认 `X-GitHub-Api-Version: 2022-11-28` 与显式请求 `2026-03-10` 均实测 `200 OK`。
- **已证实可用端点与 Schema**：
  - REST `GET /issues/:n/sub_issues`、`GET /issues/:n/dependencies/blocked_by`、`GET /issues/:n/dependencies/blocking` 均 `200 OK` 并返回原生父子与阻塞图。
  - GraphQL `Issue` 对象已暴露：`blockedBy`、`blocking`、`relatesTo`、`parent`、`subIssues`、`subIssuesSummary`、`issueDependenciesSummary`、`issueType`、`status`、`issueFieldValues`、`viewerCanSetStatus`、`viewerCanSetFields`。
  - GraphQL `Mutation` 已暴露全部 22 项核心写回：`createIssue`、`updateIssue`、`deleteIssue`（真实删除，受仓库 Admin/Owner 策略约束）、`closeIssue`、`reopenIssue`、`addComment`、`updateIssueComment`、`deleteIssueComment`、`addSubIssue`、`removeSubIssue`、`reprioritizeSubIssue`、`addBlockedBy`、`removeBlockedBy`、标签、负责人、锁定、置顶与迁移。

### 3.2 `git.51vr.local`（当前账号 `piaotonghu`，项目 `neon/TWE/aes-agent` `#2390`）

- **实例身份与套餐**：`GitLab 19.4.1-ee`（revision `26212baacad`），`namespaces/neon` 实测 `plan = "default"`（EE 二进制未挂载付费 License，按免费档运行），纯 `http` 协议，响应不含 `RateLimit-*` 头（按未知限流保守有界并发调度，不作无限额假设）。当前账号在 `neon/TWE/aes-agent` 拥有 `group_access.access_level = 50`（Owner）。
- **生产 GraphQL 限制**：实测 `Field '__type' doesn't exist on type 'Query'`（生产环境禁用 GraphQL `__type` 自省），因此运行时能力探测必须基于版本/套餐元数据与确定类型查询，禁止依赖 GraphQL Introspection。
- **WorkItem 组件与平台差异实测**：
  - `project.workItems` 实测 `Issue` 类型包含 19 个组件（`ASSIGNEES`、`AWARD_EMOJI`、`DESCRIPTION`、`HIERARCHY`、`LABELS`、`LINKED_ITEMS`、`MILESTONE`、`NOTES`、`NOTIFICATIONS`、`START_AND_DUE_DATE`、`TIME_TRACKING` 等），**不含 `WorkItemWidgetStatus`**（实证支撑 `Map #1` 规则：免费档 GitLab 无原生工作流字段，界面必须隐藏该筛选且不伪造状态）。
  - 免费档下 `/issues/:iid/links` 仅支持 `relates_to`（`19.x` 写入必带 `target_project_id`，且须用 JSON 输入避开 `glab api -f` 丢参怪癖）；原生 `blocks / is_blocked_by` 受付费 License 限制不可用，阻塞关系与 Issue 间归属继续以正文独占行 `Blocked by:` / `Part of #` 为读写权威路径。
  - 跨项目 `/api/v4/search` 在含中文关键词时返回 `HTTP 500`，项目内搜索必须走 `GET /projects/:id/issues?search=<词>`。

## 4. 本地快照序列化与持久化基准（`fixtures/index.mjs`）

- 真实注册固定样本（`170` 条完整双平台 Issue，`415,237 bytes`）：`JSON.stringify` 耗时 **`0.87 ms`**。
- 合成 `2,000` 条完整字段 Issue（`4,890,207 bytes`，约 `4.89 MB`）：`JSON.stringify` 耗时 **`9.06 ms`**，`JSON.parse` 耗时 **`8.94 ms`**。
- **持久化结论**：在单项目千级 Issue 规模下，按 `AccessContext` 与项目分区的原子 JSON 文件（实体载荷 + 同提交单元 `manifest.json` 验证器/水位 + 独立 `operations.json` 写回日志）主线程序列化开销低于 `10 ms`，足以在不引入原生数据库依赖的前提下消除现有 `ETag` 与快照跨文件失配风险。
