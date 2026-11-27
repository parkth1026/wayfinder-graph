# v2 prototype 实际操作反例

- 时间：2026-09-09，Asia/Hong_Kong。
- 目标：既有预览 http://127.0.0.1:55276/；产品源码未修改，没有启动/停止后端，没有读取真实凭据或访问真实项目。
- 稿件：2-prototype/drafts/v2-mock.html；SHA256 `45c6ff0b5b3bb23c220dd0cf62db07f47b87df2aed219cd4412f827355941205`。
- Browser：当前已有Codex In-app Browser标签；使用可见AX/控件操作，截图原样保存并读回检查。审计结束关闭阅读器、清除查询并恢复列表。
- 注意：这里审查的是原型承诺能否被用户质疑，不是拿mock来证明生产代码通过。

## 1. 搜索与图的状态不一致 — 已复现

进入关系图，搜索`unmatched-audit-query`。命中计数变成0/6，但同样四个节点、三条父子连接与两条依赖箭头仍显示，没有命中/上下文的视觉或语义区分。

![搜索零命中而图不变](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-gap-audit-20260909/01-zero-results-static-graph.png)

不能仅因零命中却保留节点就断言错误：已确认需求允许保留解释依赖的上下文。错误在于此图实际是固定HTML，查询不会改变命中/上下文/范围或焦点，用户无法验证筛选在图中的既定语义。源码闭合见prototype-coverage-audit.md对renderIssues、setView及固定canvas的调查。

原始AX：.aes-agents/graph-ux-gap-audit-20260909/01-zero-results-ax.txt。

## 2. GitHub交接文本仍写GitLab — 已复现

当前平台为GitHub.com，点击#86后进入“复制交接”。阅读器外链标为GitHub原文，但交接预览包含“范围：只读 GitLab；保留完整项目身份和来源。”

![GitHub交接平台错误](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-gap-audit-20260909/02-github-handoff-gitlab-text.png)

未点击复制按钮，没有修改用户剪贴板。结论只针对可见交接预览；源码显示copyPrompt复制此预览的textContent，详见覆盖审计。

原始AX：.aes-agents/graph-ux-gap-audit-20260909/02-handoff-ax.txt。

## 覆盖界限

本次直接复现两个关键反例，不把未跑的全部场景统称FAIL。项目间共用数组、无拖拽/滚轮处理、多窗口未持久化、详情通用文本等为其他分片的源码事实。错误缓存、多窗口回访漏变化等产品风险为静态时序推导，尚未进行真实运行复现。

截图不证明完整可访问性合规；键盘图导航、辅助技术、实体半屏、500节点规模和真实平台异常均未在本次审计执行。
