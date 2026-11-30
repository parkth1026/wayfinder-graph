# Fact: 同步、写回与CLI传输现状

- 派遣问题：现场核对PlatformClient、Outlet、模型、API与应用CLI的当前写回、评论身份、关系来源、分页/验证器提交、预算与重试事实，区分已存在代码和v3提案，为写回、同步、CLI及关系承接访谈提供依据。
- 完成：2026-11-30T11:41:24Z（Asia/Hong_Kong：2026-11-30 19:41:24）
- 核验范围：`G:/GIT/AI_WorkFlow/wayfinder-graph-backend`，HEAD `32bcd4252a5e0f82e7fbb7ca5d86fd826a4fe877`；静态读取实际源码，未运行应用、测试、认证或远端请求。
- 已读规则：根AGENTS.md、docs/agents/domain.md与GLOSSARY.md；本分片不读取或改动fixture输入。

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 当前PlatformClient只有枚举、读取正文/评论/关系、发现项目与检查访问；没有Issue/评论/关系的上游写入方法。“完整管理器”的首轮写回不是既有实现事实。 | `server/lib/client.ts:92–122`；`server/index.ts:1–5` |
| API的POST/DELETE当前用于认证检查、诊断、停服务、项目选择/增删及触发同步；项目DELETE删本地常用项目记录，不是删除平台Issue。Issue详情与Graph路由为GET。 | `server/lib/api.ts:605–686`、`:737–880`、`:952–1020`，尤其`:848–854` |
| 业务读取当前仍为Node直接HTTP：GitHub/GitLab调用upstreamFetch，后者最终fetch；不是逐条启动gh/glab api。gh/glab在现有命名中还指Windows原生凭据槽格式，不能据方法名推断传输方式。 | `server/lib/github.ts:92–116`；`server/lib/gitlab.ts:26–43`；`server/lib/outlet.ts:163–173`、`:205–213`；`server/lib/credentials.ts:1–4`、`:15`、`:28–34` |
| 可见应用启动CLI负责启动、选身份、诊断、导入等；已查server/launcher/shared/scripts中只有server入口与launcher解析应用参数，没有查到v3所述Query/Command业务命令族。它与gh/glab原生命令、未来Agent CLI是不同边界。 | `server/index.ts:20–48`；`launcher/launcher.ts:53–64`、`:1117–1131`；本轮对上述目录的process.argv和写入方法搜索 |
| 评论持久模型只保留author、createdAt、body；GitHub评论归一化也丢弃远端comment ID/updatedAt；API再次映射三字段。因此现有模型不能直接证明评论编辑/删除定位与增量校准能力。 | `server/lib/model.ts:30–34`；`server/lib/github.ts:304–335`；`server/lib/api.ts:981–996` |
| 详情路由在无评论缓存、父Issue updatedAt改变或refresh=notes时拉评论，并等单点关系补齐后才返回；缓存先返回正文、评论和关系独立刷新是v3目标，尚不是该详情路径现状。 | `server/lib/api.ts:974–1008`；`server/lib/model.ts:24–27` |
| 正文中的Part of与Blocked by分别派生mapIid、blockers；GitHub原生parent/children另存；不能把正文归属约定与平台原生归属当作同一事实。 | `server/lib/model.ts:106–139` |
| GitHub读取parent、sub_issues及blocked_by/blocking两向依赖，同仓编号与跨仓external分开；GitLab读取原生links，按relates/typed/external归一，不从该接口制造GitHub式parent/children。 | `server/lib/github.ts:381–475`；`server/lib/client.ts:336–348`、`:533–546`；`server/lib/model.ts:159–188` |
| 当前同项目sync并发请求可复用inflight结果；同步以本地watermark/lastSuccessAt为增量起点，并有按轮数的全量兜底。它不是一套持久scanId、captured/applied分页恢复协议。 | `server/lib/sync.ts:60–98`、`:122–177`；v3提案`docs/research/2026-11-30-backend-proposal-v3/proposal.md:120–139` |
| GitHub通用分页跟随Link next，最多400页；到保护上限抛错。全量Issue遍历过滤PR；评论和多页原生关系列表复用分页器。 | `server/lib/github.ts:11`、`:165–219`、`:312–335`、`:414–461` |
| GitLab全量Issue遍历400页耗尽会抛错，links亦会抛“原生关系分页未完成”；但增量Issue枚举和notes枚举在循环上限后直接返回已收集合，没有独立未完成标识。这是静态边界风险，本轮未触发复现。 | `server/lib/gitlab.ts:11`、`:116–175`、`:222–267`，特别`:175`与`:267` |
| 全量非304路径会按本轮present集合retainAll；部分平台增量轮有计数与轮转删除探测，探测NOT_FOUND会removeIssue。现状的缺失删除处理不等于v3推荐的no-longer-observed、负向观察CAS与权限分区校准合同。 | `server/lib/sync.ts:186–189`、`:220–266`；v3提案`proposal.md:109–122` |
| outlet得到成功响应后可立即更新独立EtagStore；同步后续发生异常则把ProjectStore恢复为previousData并persist。两套存储不共享事务，存在“验证器已前进、实体回滚”静态窗口；未运行故障复现，不宣称已证明线上失配。 | `server/lib/outlet.ts:229–234`；`server/lib/outlet.ts:65–84`；`server/lib/sync.ts:124`、`:315–322` |
| ProjectStore单文件采用JSON序列化、tmp写入与rename；它不是跨实体、游标、验证器、操作日志的事务承诺。单文件原子替换也不能单独证明断电耐久。 | `server/lib/store.ts:87–97`；`server/lib/api.ts:226–233` |
| 当前每个Backend在自己的dataDir创建Gateway及验证器；Gateway有interactive/background双池、共享retryAfter冷却并持久化。实际请求在outlet.acquire/release，interactive单工作负载上限16。它不是跨所有身份后端、按真实配额主体/平台资源桶统一协调的已实现能力。 | `server/lib/api.ts:226–233`；`server/lib/gateway.ts:21–37`、`:152`、`:218–274`、`:310–335`；`server/lib/outlet.ts:175–213` |
| outlet明确只处理单次请求、不自行重试；限流下限覆盖429及明示额度/Retry-After的403，解析Retry-After/reset；另有withRetries对网络/5xx做有界指数退避，GitLab成员项目发现调用它。不能把“有重试函数”当作所有读写已有统一重试合同。 | `server/lib/outlet.ts:159–163`、`:219–256`；`server/lib/gateway.ts:363–392`；`server/lib/gitlab.ts:315–343` |
| v3明确自称“尚未实施、尚未运行验收”。持久bindingId/authGeneration、稳定RemoteRef/Locator、版本化Query/Command/Sync封套、clientRequestId、unknown屏障、captured/applied与scan覆盖、CLI优先受控传输均为提案合同，不是本轮从产品代码查到的完成能力。 | `docs/research/2026-11-30-backend-proposal-v3/proposal.md:3`、`:49–85`、`:109–176`；本轮在server/launcher/shared/scripts搜索bindingId/authGeneration/clientRequestId/pending-apply未见产品实现 |

## 未知项

- GitHub/GitLab真实实例和账号当前支持哪些写回端点、scope、套餐能力：未发远端调用，本分片不证明。旧政策研究只提供后续入口。
- `git.51vr.local`当前版本、管理员限流、反向代理限制、负载余量：不能从域名或本地代码查得，本轮未核验。
- gh/glab固定版本下的重定向、内部重试/额外认证、响应头/304/分页/取消和进程成本：现有业务HTTP实现不能替CLI取证，本轮未运行CLI。
- 评论旧编辑/删除、超过分页上限、跨页变动、验证器与实体失配、崩溃/断电恢复的真实表现：上述为静态控制流事实或风险；未执行测试，不给通过结论。
- 用户期望的首轮写回清单、冲突/结果未知后的人工处置、离线是否自动提交、后台完整性覆盖与时限：必须由用户决定，源码不能代答。

## 没查的

- 验证基建、CI、fixture/golden覆盖：由独立validation分片调查，避免重叠；本分片未读私有样本正文。
- Hub/托盘/关窗生命周期、授权缓存留存的完整路径和客户端SSE安装：由runtime分片调查。
- 未改产品、未新增实现设计、未访问凭据或平台、未运行应用和测试、未修改manifest或tracker。
