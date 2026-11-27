# Fact: GitLab 数据架构与刷新性能

- 派遣问题：只读调查真实 GitLab 链路、缓存、并发、刷新、增量与失败恢复；不触发刷新，不写 GitLab，不修改产品或 manifest。
- 完成：2026-09-08（本地）
- 检查基线：HEAD `2ed041b160b578c4786205fe2106ba1e8a9b6d74` 的当前工作目录文件；未据此声称工作目录无改动。
- 下述路径均相对仓库根目录；`P` = `docs/uiux/design/graph-prototype`。

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| live 确实有真实 GitLab 读取实现：浏览器访问同源 `/api/prototype/live`，Vite middleware 调用服务端函数，服务端 spawn `glab api`。这里是代码链路事实，不是本轮真实网络成功证明。 | `P/src/graphDataSource.ts:15-20,103-107,131-142`；`P/vite.config.ts:77-134`；`P/server/liveGitlab.ts:58-60,113-116` |
| 项目固定为 `neon/TWE/aes-agent`，source 展示固定主机 `git.51vr.local`；glab 调用参数没有显式 hostname，因此实际目标主机仍依赖运行时 glab 配置/环境/仓库上下文。尚未现场核对运行中进程的解析结果。 | `P/server/liveGitlab.ts:5-7,60,114` |
| 真实数据接口由 Vite dev 与 preview 插件提供；仅部署静态 dist 不会自带这些 API。开发监听固定回环地址 127.0.0.1:8174。 | `P/vite.config.ts:126-149` |
| 有进程内 Snapshot 缓存；普通 index/map/issue 读取复用缓存。无缓存时普通读取复用 inflight Promise。没有磁盘缓存、过期 TTL 或后台更新逻辑。 | `P/server/liveGitlab.ts:229-245,259-260,443-444,527-528` |
| 首次读取与手动刷新都是全项目拉取 issue，然后对每个 issue 单独读取 native links；没有 updated_after、ETag、变更游标或差量合并。issue 分页串行每页 100；上限 100 页。 | `P/server/liveGitlab.ts:126-162,206-226` |
| links 单轮最多 8 个并发 glab 子进程，每个 glab 调用 30 秒后 kill；没有全轮 deadline、重试退避或 429 专用处理。 | `P/server/liveGitlab.ts:8-11,58-109,143-162` |
| force refresh 绕过 cached 和 inflight 两个判断，所以多个刷新会并行启动全量轮次；inflight 是单一可覆盖变量，每轮 finally 都置空。 | `P/server/liveGitlab.ts:233-244,289-291` |
| 只有完整 fetchSnapshot 成功后才替换 cached；读取失败不会清除旧缓存。Promise.all 任一 links worker 失败后没有取消其余 worker 的逻辑。 | `P/server/liveGitlab.ts:143-162,206-243` |
| 前端挂载先取 index，再取初始深链图；无周期 polling。手动刷新按 refresh → index → 当前 graph 串行执行。刷新按钮 busy 时禁用，但不是服务端跨标签页/客户端互斥。 | `P/src/GraphIntegrationPrototypePage.tsx:1030-1079,1198-1199,1328` |
| 当前错误状态整页返回 LiveErrorPanel，旧 graph/index 状态即使保留也不展示；重试再次强制全量刷新。 | `P/src/GraphIntegrationPrototypePage.tsx:1070-1078,1096-1106` |
| 客户端 fetch 没有 AbortSignal、timeout、缓存或请求去重；readLiveJson 仅处理 HTTP 非成功响应，底层 fetch 抛错交给页面处理。 | `P/src/graphDataSource.ts:103-142` |
| refresh 客户端使用 POST，但服务端没有校验 request.method，也没有刷新限流/冷却检查。 | `P/src/graphDataSource.ts:139-142`；`P/vite.config.ts:79-105` |
| 图坐标在服务端派生，画布最小宽 640；每次 map 请求重新过滤/排序并布局，issue 请求重新构建全项目反向 blocker 索引并 BFS。没有按快照版本缓存派生图。 | `P/server/liveGitlab.ts:342-363,443-483,527-608` |
| 关系语义不是都同方向：blocks 为 blocker → 被阻塞票；derived 为子票 → map；relates 是无序对规范化后输出。map 节点固定顶层，子票指向 map 的箭头因此语义上向上。最终箭头锚点由渲染层决定，未由此断言其正确。 | `P/server/liveGitlab.ts:154-157,391-413,474-483` |
| live delivery 执行图明确 NOT_CONNECTED，只返回空节点/边。真实支持的当前产品面是 discovery map/issue 图。 | `P/server/liveGitlab.ts:381-388,521,649` |

## 判断与风险（不是实测）

- 当前不是高频自动轮询模式；缓存命中时不会重复请求 GitLab。但缓存无限期保留，数据新鲜度完全依赖手动刷新与进程重启。
- 冷启动/刷新成本是约 `floor(N/100)+1+N` 次 glab API 调用（N<10000 且列表完整），其中 N 次逐票 links 是主要扩展风险；即使只打开一个小 map，仍支付全项目成本。未测当前 N、耗时、资源峰值。
- 并发强制刷新可能导致请求放大，且较早发起但较晚完成的快照可覆盖较新发起轮次结果；单一 inflight 的覆盖/清空也不具备完整 single-flight 保证。此为源码控制流推断，未复现。
- 失败可保留服务端旧快照是积极基础，但 UI 目前隐藏旧内容，缺少 stale/error/refreshing 并存的用户状态。
- 项目、主机与数据类型固定，当前仍是 Vite 承载的单项目 prototype，不能从现有代码推定已具备多项目连接管理或独立产品服务能力。

## 未知项

- 本轮不触发 live 请求，故没有 GitLab 实际响应、项目规模、首次/缓存命中/刷新耗时、API 请求数与并发复现证据。
- 缺少产品级 freshness SLO、目标项目数量/issue 规模、刷新频率、离线与失败保留时长、多客户端共享策略。
- 没有验证 issue native links 更新是否可靠推进 issue.updated_at；因此不能直接认定只用 updated_after 即可正确增量同步所有关系。
- 没有核对当前 glab 主机选择、权限与运行中 Vite 进程环境。需要与宿主运行时证据合并。

## 没查的

- 半屏渲染、箭头锚点与详情弹层截图由其他调查承担。
- 产品代码、GitLab、manifest 均未修改；未执行刷新、性能压测或进程操作。
- 验证基建由宿主/另一个调查分片统一负责，本分片不重复展开。
