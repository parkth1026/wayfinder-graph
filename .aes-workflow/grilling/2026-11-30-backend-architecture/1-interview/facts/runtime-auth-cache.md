# Fact: 运行生命周期、授权分区与缓存读取

- 派遣问题：现场核对launcher/Hub/身份后端生命周期、托盘与关窗行为、账号隔离、缓存首读/SWR、SSE及客户端重读；区分已有实现和v3推荐。
- 完成：2026-11-30T19:42:00+08:00
- 核验版本：`32bcd4252a5e0f82e7fbb7ca5d86fd826a4fe877`。仅静态读源码、规则与提案；未启动进程、测试、网络或真实认证，未读取凭据和运行数据。下列行号以该版本为准。

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 术语表将Graph定义为主要关系视图、Billboard定义为层级浏览筛选入口；Map是讨论地图，不是产品视图名。 | `GLOSSARY.md:7`、`GLOSSARY.md:12` |
| 默认启动流程探测并复用同版本Hub；需要新建时以detached、windowsHide、ignore stdio启动Hub并unref。启动器和Hub不是同一生命周期。 | `launcher/launcher.ts:1217`–`1258` |
| Hub按连接启动身份后端，也使用detached/unref、独立端口。统一启动入口不等于目前只有一个OS进程。 | `hub/lib/manager.ts:372`–`409` |
| 经Hub的应用路径由`/c/{connectionId}/`反代，前端API也据此构造基址；Hub整体退出时这条入口不可达，即使detached后端可能仍活着。 | `hub/lib/server.ts:343`–`351`、`hub/lib/server.ts:360`、`web-src/api.ts:62`–`73`、`hub/hub.ts:53`–`61` |
| 当前后台自动同步把活跃SSE订阅当消费者。最后订阅消失即清定时器、进入idle；前端在document隐藏和关闭时断开。因此“关窗后还在进程中”不代表“关窗后持续自动维护项目”，窗口仅最小化/隐藏也可能停止订阅。 | `server/lib/scheduler.ts:121`–`168`、`web-src/events.ts:1`–`4`、`web-src/app.ts:797`–`805`、`web-src/app.ts:1953` |
| 在本次所查launcher、hub、server及package.json中，未找到tray/Tray/electron/Notification/托盘等实现入口；目前能证明的是后台Node进程与浏览器入口，不能把托盘图标和系统通知说成已实现。 | `launcher/launcher.ts:1217`–`1258`、`hub/hub.ts:3`–`4`；限定检索`rg -n 'tray|Tray|electron|Notification|notifyIcon|托盘|右下角' launcher hub server package.json`无命中 |
| 身份数据目录为platform-host-identityId；代码明确同一人的多个凭据槽共享目录，不按独立授权scope分区。 | `launcher/launcher.ts:3`、`launcher/launcher.ts:413`–`414`、`server/lib/registry.ts:188`–`198` |
| Windows凭据选择可精确绑定sourceKind、host、account槽，不跟随外部工具active槽；读取的是所选槽。启动认证通过/user等当前身份结果核对expectedIdentity.id；身份一致并不能证明scope或每个资源权限一致。 | `server/lib/credentials.ts:243`–`285`、`server/lib/adapters.ts:78`–`88`、`server/lib/api.ts:386`–`424` |
| 业务路由会等待首次认证完成；项目路由遇authError、已标记非成员或forbidden同步状态会拒绝读取，而不是任何情况下无条件返回磁盘历史。 | `server/lib/api.ts:497`–`520` |
| 已确认非成员时保留项目记录并拒绝继续读取；选择/同步可重验，GitHub参与集合与GitLab membership有各自路径。403/404会尝试再核验；无法判明时不能由此证明资源删除。 | `server/lib/api.ts:1133`–`1205` |
| GitLab成员项目发现已有磁盘缓存SWR：无缓存阻塞枚举；缓存到期时启动background复验并立即返回旧列表和cache元数据。缓存记录identityId，不记录独立授权bindingId/authGeneration。 | `server/lib/client.ts:128`–`263`、`server/lib/client.ts:351`–`432` |
| 详情读取仍会内联等待comments与links：打开阅读器传preferFresh=true，对应refresh=notes；后端在返回正文前await getNotes及ensureLinksForScope。不能把项目发现SWR概括为所有详情已实现缓存先返。 | `web-src/reader.ts:6`–`27`、`web-src/api.ts:140`–`143`、`server/lib/api.ts:966`–`1006` |
| 浏览器有受限离线首屏快照：localStorage按connectionId分键（直连用旧固定键）、backendId匹配后写入；保留最多6项目、每项目无筛选首屏至多100条。后端未就绪时可展示“上次身份，正在校验”的离线列表。这不是完整正文/全部评论/全部关系的离线镜像。 | `web-src/app.ts:1983`–`2052`、`web-src/app.ts:2080`–`2110` |
| SSE已有hello、revision、heartbeat、schedule、links-reconciled等；API在连接close时取消订阅。发送形状为event/data及ping，本路径无持久事件日志或Last-Event-ID回放机制。 | `server/lib/api.ts:525`–`555`、`web-src/events.ts:6`–`96` |
| SSE断线后浏览器EventSource自动重连，应用在标记backendDropped的重连hello时调用refreshData；links-reconciled先更新appliedLinksRevision，再触发异步refreshData。现状不能保证所有“已应用版本”都只在取数安装成功后推进。 | `web-src/app.ts:738`–`778`、`web-src/events.ts:89`–`96` |
| 阅读器fetchDetail先安装detailCache，openReader后检查projectEpoch与选择目标；该检查不能证明旧响应未提前写入缓存。HTTP和SSE客户端主要JSON.parse后类型断言，不是共享wire schema运行时校验。 | `web-src/reader.ts:6`–`27`、`web-src/api.ts:103`–`112`、`web-src/events.ts:70`–`88` |
| v3将Query/Command/Sync共享契约、持久bindingId/authGeneration、详情非阻塞缓存读取、关窗维护义务、SSE带服务代次与每次安装前版本检查列为推荐/待确认。上述现场现状表明这些不能整体当成当前已实现能力。 | `docs/research/2026-11-30-backend-proposal-v3/proposal.md:11`–`16`、`:54`、`:77`–`85`、`:101`–`107`、`:194`–`204`；对照本表实际路径 |

## 未知项

- 仍须用户决定：关窗维护哪些资源、通知义务、可接受延迟/规模与资源占用优先级，以及离线、凭据失效、确认撤权、注销后的历史展示/保留政策。源码已有行为是现状证据，不代替新产品决策。
- 仅确认静态实现路径，未验证浏览器隐藏后各类窗口的实际调度、Hub崩溃时子进程存活、自动重连或缓存隔离的运行结果。
- 未对同一用户不同scope的真实凭据、静默撤权检测周期或内网权限模型做实验；没有据此承诺即时感知撤权。
- 本次受限检索未发现托盘/通知入口，不代表检查过发布包中的所有第三方二进制或外部宿主集成；其来源/要求需在运行场景决定后明确。

## 没查的

- 写回能力、同步提交故障与CLI真实请求计费由其他限定事实问题覆盖，本分片不重复取证。
- 未读token、凭据槽内容、私有Issue正文或任何运行态data；未调用上游或宿主进程API。
- 未改产品、现有方案、manifest或其他分片；未提出界面布局、技术栈迁移、进程合并或留存政策决定。
