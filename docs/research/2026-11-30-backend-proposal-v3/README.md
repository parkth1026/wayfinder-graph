# Wayfinder Graph 完整后端方案 v3

2026-11-30 · 当前架构讨论入口 · 未实施产品代码。

后续用户确认以[四轮需求访谈](../../../.aes-workflow/grilling/2026-11-30-backend-architecture/dossier.html)为准：已选择全量Issue管理、后台轻量检查、个人相关通知、离线人工提交及缓存生命周期。下文和v3正文保留当时提案及审查身份，不把旧“待确认”覆盖成当前未知。

**先看[十八章完整图解方案](./report.html)**，再按需看[文字与来源](./proposal.md)、[对抗审查修订对照](./review-summary.md)、[独立最终复审](./review-verdict.md)与[验证记录](./verification.md)。HTML含三张内嵌SVG、原生语义表格及全文，可离线双击阅读；外部链接仅供按需查看证据。

推荐方向：沿Node演进，一个常驻服务入口、多账号按授权分区；UI/应用CLI共享Query、Command、Sync契约；纯领域内核与平台适配分离；缓存先返回，刷新受预算和实例政策控制；内容、游标、验证器及完整度可恢复提交；SSE提示后重新读取。写回启用前补齐持久意图、去重和结果未知合同。

来源分别为gh-dash的分层查询/任务，Kaneo的应用契约/事务检查点，wayfinder-maps的共享领域规则。保留现有Hub、身份核验、项目SWR、网关与SSE；不照搬参考项目技术栈。三仓研究的固定源码及适用边界见[原始研究](../2026-11-30-backend-capabilities/README.md)，政策依据承接[完整方案v2](../2026-11-30-sync-policy/proposal-v2.md)。

四角色初审提出反例，独立裁决者复审修订稿后认为可继续讨论，未发现阻断讨论版的重大逻辑矛盾；这不证明全局最优、规格冻结或运行验收通过。CLI隐藏请求、内网实际配置、持久化形态、性能与故障恢复仍需技术取证。

仍须与用户讨论：关窗后的维护范围/通知义务、首轮写回范围、新鲜度和规模/资源目标、离线及撤权后的缓存留存。[后端与软件架构地图](https://github.com/parkth1026/wayfinder-graph/issues/13)保持这些grilling开放；本轮只完成[整合研究](https://github.com/parkth1026/wayfinder-graph/issues/24)。
