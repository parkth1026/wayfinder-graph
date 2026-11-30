# GitHub 客户端的 API 与账号缓存约束

核查日期：2026-11-30（Asia/Hong_Kong）。本页是同类项目调研的补充输入，未进行平台负载测试；下列设计含义是研究判断，不是已采纳架构。

## 已核实的第一手约束

1. **缓存与同步**：GitHub 官方优先建议 webhook；无法使用时应降低轮询频率、遵守 `x-poll-interval` 并使用条件请求。正确带 Authorization 的条件 GET 返回 304 时，不计入主配额；这不表示完全不消耗网络或不受其他限流影响。官方建议用队列降低并发风险，并按 Retry-After / rate-limit reset 等信号等待。

   来源：[GitHub REST API best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)；核查范围：Avoid polling、Avoid concurrent requests、Handle rate limit errors、Use conditional requests。

2. **多账号的请求预算**：GitHub 对 REST、GraphQL、搜索等有不同限额规则。PAT、OAuth 用户 token、GitHub App 用户 token 的相关请求会计入用户身份的额度，不能把同一人的不同 token 当作独立配额来源。客户端需要使用响应头获知额度，不应把一个固定值套到所有账号、接口和认证方式。

   来源：[GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)；核查范围：Primary rate limit for authenticated users、GitHub App installations、OAuth apps、secondary rate limits。

3. **可借鉴的账号隔离实践**：GitHub Desktop 的当前开发文档描述同 endpoint 保留多个账号，账号以 endpoint 与大小写归一的 login 标识；凭据会话各自更新，仓库元数据按 owner/repo/account login 分区，后台任务不弹账号选择器、不静默改用其他账号。该文档也明确 authenticated images/avatars 尚有按 endpoint 取凭据的限制；不能把它概括成全部账号相关缓存均已完善隔离。

   来源：[固定提交 OAuth / repository account assignments 文档](https://github.com/desktop/desktop/blob/b668ecbac86e2b73a393c3ea1c45ef4044159a17/docs/technical/oauth.md)。核查的是 development 分支源码文档，未验收已发布安装包，不据此声称用户当前安装版本已支持。

## 对 Wayfinder Graph 的含义（研究判断）

- “统一启动一个后台服务”与“只允许一个 OS 进程”是不同要求；Electron/Tauri 的主进程、渲染进程和工作进程数量不能仅凭托盘图标数推定。
- 多账号需要覆盖凭据、缓存、权限、请求队列和错误状态；账号 A 授权失效，不应借账号 B 的缓存或 token 让请求看起来成功。
- 有本地缓存不等于完整离线阅读；正文、评论分页、事件、关系以及受权限保护的图片等资源都需要分别核实覆盖范围。
- 常驻后台与打开窗口是不同生命周期；现有 Wayfinder Graph 由活跃 SSE 订阅决定轮询的策略，需要结合用户期望重新决定，不能自动照搬通知工具的轮询频率。

## 本轮未决事项

是否采用 webhook、认证方式、进程拓扑、数据库、同步频率、离线能力及写回功能尚未决定。三条来源用于解释架构约束，不代表某种技术方案已被选定。