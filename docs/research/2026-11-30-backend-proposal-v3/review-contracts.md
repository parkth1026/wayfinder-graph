# v3 独立对抗审查：身份、数据与应用契约

2026-11-30。输入固定为 [`fbac45676b9f4f97ea3ddec6c0be99a89f05c403` 的 proposal.md][v3]。结论：Principal / AccessContext / RemoteRef 的职责划分自洽，Query / Command / Sync 及 unknown 方向也成立；以下七处仍需补约束，才能成为可实现、可验收的合同。它们是设计缺口，不能解释为已经复现的产品故障。

本次只读固定提案、本仓源码及固定版本参考源码，未安装、启动、运行测试或连接账号、内网，未读取凭据。未使用或改动 fixtures。写回范围、后台义务、离线及撤权留存仍由用户讨论，不列为错误，也不代为确认。

## 1. 高：授权分区必须有独立存储身份，且不能把核验主体当成核验权限

**事件：** 同一用户先绑定宽权限凭据 A，缓存私有正文；再绑定窄权限 B。两次 `/user` 都正确，但若沿用主体目录，B 会继承 A 的内容和验证器。本仓注册仍以 `platform + host + identity.id` 选目录，再写入凭据槽配置；DiscoveryCache 也只比 user ID。[目录复用][hub]、[缓存身份闸门][cache]证明这是演进必须处理的兼容边界，而非新增概念后自动解决。

**最小补文：** “Principal 的主体种类（user/installation 等）入键，配额主体按端点证据映射。AccessContext 具有不可混同的 bindingId 和持久化 authGeneration；目录、缓存、验证器、在途键均包含其分区身份。凭据替换、主体重绑触发核验和代次更新；核验相同 Principal 不表示权限等价。记录能力/资源权限的核验证据、时间及 unknown 状态；仅凭 `/user` 不证明 scope、仓库授权或组织政策未变。旧代内容不得自动标为新代当前可访问，历史展示按待定政策处理。”不要求每次请求完整枚举所有权限，也不宣称能立即发现远端静默撤权。

**验证：** 同用户 A/B 同时存在，重启和轮换 token 后分区仍不合并；旧响应不能提交到新代；同主体配额协调仍共享。注入资源失权证据后，不继续显示“刚核验可访问”。对应 v3 §4、§9。

## 2. 中：完整 RemoteRef 与未知关系端点之间，需要可表示的过渡状态

**事件：** 正文引用另仓 `#7`，当前授权只能读到 URL；v3 一面要求关系两端完整 RemoteRef，一面要求失权占位。若实现者伪造稳定 ID，可能与本仓 `#7` 合并；若强制丢弃，则关系消失。另一个平台仅有项目作用域键时，转移改变该键，不能只靠“维护别名”确定是否仍为原对象。

**最小补文：** “关系端点为已解析 RemoteRef 或未解析 Locator 的联合类型；后者保留 provider/host、可知的项目定位、number/URL、解析状态和证据，不能用于写入。别名带来源与验证结果；转移后按平台权威证据确认身份，无法确认时保持待映射，不静默合并。legacy 保留本地历史键，重新取数后建立显式映射，不覆盖同编号新对象。”关系还需保留来源记录标识/证据版本，避免正文推导关系与原生关系互相覆盖。现有 DTO 仍以 iid、可选 projectId 表达跨仓关系，迁移要显式升级。[关系 DTO][relations]

**验证：** 两仓同号、URL 未解析、转移后旧路径、失权端点及 legacy 并存时，节点不串联、不猜 ID、不开放写入口。对应 §4、§8。

## 3. 中：Query 的返回表示与 Sync 回执必须能闭合

**事件：** 两窗口读取同一评论集合，但排序/过滤/页不同；返回都有 resourceVersion 和 nextPage。若覆盖、游标及在途键只归属“评论集合”，一页完成可能被当作全量完成，或 B 的 cursor 被 A 接续。首次无缓存时自动排队也可能失败，单独一个 loading 无法说明有无任务。

**最小补文：** “Query 封套携带 contractVersion、AccessContext 代次、资源/表示键、serviceEpoch、资源版本，以及该表示的内容、coverage、错误和刷新状态。表示键包含影响结果的参数；本地游标绑定授权代次、目标、表示及遍历标识，失配返回明确错误。自动排队返回排队状态/刷新句柄；等待通过该句柄观察，同一共享刷新不因一个等待者超时而取消。”这不要求普通 Query 等待上游，也不要求建立持久事件日志。

**验证：** A/B 的页、过滤和上下文互换游标均被拒绝；缓存正文成功时仍可表达评论排队失败；bounded 不变成 complete。对应 §5、§6、§8、§13。

## 4. 高：持久化 operationId 还缺客户端提交去重与分层回执

**事件：** 用户提交评论，服务已保存意图，HTTP 回应丢失；窗口重试，同一点击被分配第二个 operationId。每条记录都遵守 unknown，却仍会创建两条评论。v3 禁止远端盲重试，没有明确同一本地请求如何重取原回执。

**最小补文：** “调用者在第一次提交前生成 clientRequestId；应用服务按原上下文与该键原子建立唯一意图，同键同载荷返回原 operation，不同载荷冲突。重试 attempt 不新建意图。回执区分意图已接纳、远端结果、缓存投影/核验进度；accepted 不等于远端成功，远端成功也不保证关联读模型已刷新。”这是本机入口的去重，不创造远端幂等能力，也不确认任何首轮写回功能。

**验证：** 响应丢失后重复提交同键只产生一个可执行意图；异载荷被拒；权威成功而缓存提交失败时仍能解释两个阶段。对应 §5、§10。

## 5. 中：运行时 schema 的具体边界应涵盖响应与事件解码

**事件：** 托盘更新服务后旧窗口继续工作；响应字段或状态枚举变化，生成客户端仍将 JSON 当旧类型。当前 `call<T>` 仅 `JSON.parse` 后 `as T`；Kaneo 的 `hc<AppType>` 也提供静态调用类型，不能据此获得线上的运行时响应校验。[本仓解码][decode]、[Kaneo typed client][typed]

**最小补文：** “请求、响应、事件共享可版本化 wire schema；在不可信边界解码未知数据，覆盖 CLI 上游归一化、持久缓存加载、本地 API 响应/SSE 消费。未知契约版本或非法载荷进入协议错误/需重载状态，不安装进缓存，不转为空结果。错误采用可判别结构，并明确部分结果可携带内容。”不强制某个库，也无需对每个内部函数重复解析。Kaneo 路由将请求 schema 与授权分别声明，可借分层，不能用 schema 取代授权。[Kaneo 路由][route]

**验证：** 缺 Ref、错误代次类型、未知事件版本和 HTML 200 均不能污染客户端；UI 与 CLI 能辨识相同错误代码。对应 §5、§11、§13。

## 6. 高：服务端防晚到不能替代客户端安装前检查

**事件：** 窗口先发 Query 得到 revision 10 的延迟响应，另窗口完成更新至 11，前者先重读安装 11，随后把旧 10 装回。全部服务端提交都合法，SSE applied 规则仍无法单独阻止倒退。本仓 `fetchDetail` 在 `openReader` 检查 projectEpoch 前已写 detailCache，显示目标检查并未覆盖缓存安装。[读取顺序][reader]

**最小补文：** “所有响应在写客户端缓存之前核对 context/generation、serviceEpoch、表示键及资源版本；同一 epoch/表示内不降版。服务重启换 epoch 时废止旧在途结果，再建立基准；切项目/目标另有 viewRequestGeneration，阻止旧结果改当前视图。窗口 ID 只关联发起者，不代表身份或授权。”gh-dash 的 TaskId 和当前 URL 检查可借，但只保护其对应目标，不是完整多账号协议。[TaskId][task]、[URL 检查][url]

**验证：** 两窗口 10→11→迟到10、A→B→A、同号换项目、账号切换及服务重启乱序，都不降版、不串缓存。对应 §9、§13。

## 7. 高：退出/撤权后，“拒绝旧数据提交”与“保存旧操作证据”必须分流

**事件：** 评论已发送，用户注销或授权换代；旧成功回执随后到达。若统一按代次丢弃，则丢失远端成功证据；若允许旧处理器继续提交，则可能把旧账号正文装进新分区。进程强退后再登录另账号，也不能拿新身份替旧操作核验。

**最小补文：** “Operation 分别记录 dispatchState（未发/可能已发）、remoteOutcome、projectionState、verificationState；原目标/原授权不可变。换代使旧任务失去资源提交及再次 dispatch 权限，但权威晚到证据仍可按 operationId 更新独立回执，不能借机写当前资源缓存。显式退出停止准入，将可能发出的未决操作持久化为待核验；无可用原授权时保持 unknown/verification-blocked，重新授权须显式验证绑定，不能借其他连接代行。”最小操作恢复记录与正文历史留存分开，不能以此替用户批准正文保留。Kaneo 导入提交前复查 integration/config，可借这一关口；它不替我们定义注销后的回执通道。[提交复查][recheck]

**验证：** dispatch 前退出无副作用；dispatch 后退出/撤权不重发；旧成功只能收敛原回执；403/404 或无法再核验不被改成明确失败/已删除。对应 §9、§10、§15。

[v3]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/docs/research/2026-11-30-backend-proposal-v3/proposal.md
[hub]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/hub/lib/manager.ts#L770-L803
[cache]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/server/lib/client.ts#L182-L191
[relations]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/shared/types.ts#L198-L210
[decode]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/web-src/api.ts#L75-L106
[typed]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/packages/libs/src/hono.ts#L3-L31
[route]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/task/index.ts#L457-L486
[reader]: https://github.com/parkth1026/wayfinder-graph/blob/fbac45676b9f4f97ea3ddec6c0be99a89f05c403/web-src/reader.ts#L6-L27
[task]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prssection/prssection.go#L201-L205
[url]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prview/prview.go#L771-L779
[recheck]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/github-integration/controllers/import-issues.ts#L235-L290
