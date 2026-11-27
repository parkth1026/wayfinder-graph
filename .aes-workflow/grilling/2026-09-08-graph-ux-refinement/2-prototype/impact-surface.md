# 影响面扫描：Graph UX V3

用户确认：2026-09-08T17:53:24.907Z；原话：通过验收，请继续workflow-interview流程。确认对象为V3；原型通过不等于正式产品通过。

| 影响面 | 有/无 | 差异与受影响者 | 对照物 |
|---|---|---|---|
| 用户可见界面 | 有 | Windows Graph用户的候选连接、项目搜索、三视图、居中阅读器和恢复反馈 | mock.html |
| 可观察行为 | 有 | 同一身份下发现项目、全量查询、图导航、连续阅读与复制 | behavior.md |
| 可运行输出 | 有 | Graph.cmd候选/回车/取消/重试和健康后端复用 | example-run.md |
| 对外接口报文 | 有 | 双平台身份、参与范围、来源、部分完成和错误语义 | api-mock.md |
| 用户配置 | 有 | 原生读取已知凭据来源，兼容旧GitLab配置，不静默换身份 | behavior.md |
| 历史兼容性 | 有 | 旧快照和明确映射深链保留；非成员范围统一，原只读及隔离继续 | behavior.md |
| 架构与依赖 | 有 | 原生凭据与平台适配分离，TS预构建，独立发行 | diagram.html |

视觉源为用户确认V3，沿用docs/uiux/design/graph-prototype与aes-agent设计语言；正式验收精度在3-contract单独裁决。原型顶部场景选择器是评审工具，正式产品不复制该调试入口。

适用：独立Web、Windows启动/发行、多窗口多后端。宿主chat/Settings/command palette、AesAgent desktop shell、coding-agent Provider、mobile、relay/tunnel均不新增能力；Graph自己的设置/快捷键仍需验证。
