# 研究证据与未运行项

2026-11-30（Asia/Hong_Kong）。本轮是源码调查与比较，没有产品实现。

## 源码身份

| 对象 | 本地目录 | 固定提交 |
|---|---|---|
| gh-dash | `G:/GIT/AI_WorkFlow_ref/1-wayfinder/gh-dash` | `90bfd6865347efa5a23922c38289dddb2fcd11f3` |
| Kaneo | `G:/GIT/AI_WorkFlow_ref/1-wayfinder/kaneo` | `8f71e6468b6499f80f7aa07fce31df70b75a2e79` |
| wayfinder-maps | `G:/GIT/AI_WorkFlow_ref/1-wayfinder/wayfinder-maps` | `c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0` |
| 本仓代码基线 | `G:/GIT/AI_WorkFlow/wayfinder-graph-backend` | `3b6e834ab56657293986c0685606b9a7092ac4a1` |

三个参考仓均为main且初始干净；调查期间只读，最终工作区仍干净、HEAD未改变。本仓以独立研究分支归档，未修改产品源码。

## 执行的检查

- 三个独立研究角色分别追踪本地主要调用链；主审对照本仓并独立复核核心代码，包括Kaneo的提交/通知边界、gh-dash客户端和评论模型、wayfinder-maps采集/本地服务分离。
- 三个固定提交分别经 `gh api repos/{owner}/{repo}/commits/{sha}` 核验远端存在，返回SHA与本地一致。没有fetch/pull更新参考仓。
- 公开页面读取遇到工具侧503/URL限制，未据此声称全部在线文件已读取。主证据为干净的固定本地Git对象；报告提供匹配的固定GitHub链接。go-gh依赖的额外来源固定到v2.13.0，不冒充本地已安装版本。
- 引用检查覆盖194个固定40位SHA源码引用，涉及131个不同的Git对象文件：用 `git show SHA:path` 确认文件存在，核对所引行号范围；本地文档和文件链接另行检查。这个检查证明可定位，不代替每项语义论证。
- 报告区分源码事实、推论、测试定义与运行事实；现有测试只静态读取，没有汇报通过率。
- `git diff --check`检查研究文档空白错误。

临时引用检查程序与JSON回执位于忽略的 `data/tmp/backend-capabilities-research/`，不是产品测试输入或长期性能验收程序。

## 没有执行的检查

- 未安装三个参考项目依赖，未运行Go/Node测试、构建、UI、服务或脚本。
- 未运行Kaneo数据库迁移、PostgreSQL、Redis、Webhook或平台集成。
- 未读取真实env、token、凭据存储、数据库；未使用真实账号操作Issue。
- 未访问 `git.51vr.local`；未测API配额、CLI开销、Windows常驻、离线恢复或真实多账号。
- 未执行具有删除/目录重建行为的 `wayfinder-pull`，相关分页和失败路径均为静态分析，没有冒充复现结果。
- 未复制参考项目的测试输入到本仓，未修改fixtures，未运行本仓fixture/golden gate：本轮无产品或测试输入改动。

能力矩阵的“有”只指固定版本存在实现；“未发现”限于报告列出的调用链与检索范围；“风险”若无运行复现即保持静态判断。机制适配仍须进入本仓既有grilling与后续验证，不能把关闭研究票等同于方案采纳。
