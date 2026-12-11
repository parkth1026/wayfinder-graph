# 影响面扫描: 2026-12-11-product-experience-and-prototype

扫描依据：`1-interview/context.md`、`1-interview/rounds.jsonl`（Round 1 全部裁决：D1–D5、C1–C3、Q1=A、Q2=A、Q3=A、Q4=A、Q5=A）。

核心判据：改完之后，程序与项目交付物在哪些地方跑起来不一样了？每一处不一样，谁会看见、谁会受影响？

| 影响面 | 有 / 无 | 具体差异 | 谁受影响 | 对照物 |
| --- | --- | --- | --- | --- |
| 用户可见界面 | 有 | 确认版只读阅读原型（`docs/research/prototypes/2026-11-28-billboard-graph/`）新增「有搜索词或标签筛选时自动展开命中路径、清除后恢复筛选前折叠态」（Q4=A），并收口取消单 Issue 局部 Graph 入口（C1）；整体锁定 Billboard + 项目星图 + 右侧预览/完整页 + 顶部 Issue 导航 + 固定色卡与英文 `blocked by` / `blocks` | 日常在 760px 半屏与宽屏阅读 GitHub/GitLab Issue 的人类用户，及后续按对照物实施前端的 Agent | `mock.html` |
| 可观察行为 | 有 | 筛选自动展开与清除恢复（Q4=A）、仅切换开闭状态保持根项折叠、取消单 Issue 局部 Graph 改用顶部 Issue 导航（C1）、双平台来源冲突与不可读兜底（C2）、状态/工作流/标签/`blocked by` 分离（C3）、入口优先级（D5）、不设自定义命名视图（Q3=A）、以及按依赖顺序更新 `GLOSSARY.md` 并关闭 Map `#1` 6 张决策票（Q5=A） | 使用原型与后续正式客户端的用户、维护领域术语的开发者、以及消费 Map `#1` 结论的下游 `#9`（架构）与 `#5`（CLI） | `behavior.md` |
| 可运行输出 | 无 | 不改动正式产品 CLI 或后端服务终端输出；既有验证脚本（`test:golden:full`、`test:fixtures:full`、`regression.mjs`）输出格式保持不变 | 无新增差异 | 无 |
| 对外接口报文 | 无 | 本次只定版只读原型、修订 `GLOSSARY.md` 并关闭 Map `#1` 决策票，不修改 `server/`、`hub/` 的 HTTP/SSE 接口或 CLI 机器报文（接口归 Map `#13` 与 Map `#8`） | 无新增差异 | 无 |
| 用户配置 | 无 | 不新增或变更配置文件、环境变量或命令行参数；首期不做自定义命名视图配置（Q3=A），仅保持现有项目级会话筛选记忆 | 无新增差异 | 无 |
| 历史兼容性 | 有 | `fixtures/golden/v1/` 冻结输入/预期/manifest 与 `npm run test:golden:full`（81 场景 / 1080 筛选向量 / 20 非法 / 15 适配器）必须保持原样全绿；既有原型深链（`?project=...&issue=N`、`?show=N`、`?view=graph`）与双平台回归保持兼容；正式产品源码（`server/`、`web-src/`、`hub/`、`launcher/`）及并行架构工作区（`wayfinder-graph-backend`）零改动；`GLOSSARY.md` 更新不改写历史归档与旧快照 | 依赖 golden 门禁与既有产品运行的开发者，以及并行推进架构的 `wayfinder-graph-backend` 工作区 | `behavior.md` 的「不变清单」 |
| 架构与依赖 | 有 | 1）视图边界调整（C1）：废弃单 Issue 局部 Graph，确立 `Billboard` 与项目级星图 `Graph` 并列为一级视图，单 Issue 关系收归顶部 `Issue 导航`；2）规划收口依赖（Q5=A）：锁定原型固定哈希并修订 `GLOSSARY.md` 后，按 `#4` + `#3` → `#11` → `#6` + `#12` → `#7` 顺序关闭 Map `#1` 6 票，解除对 `#9` 与 `#5` 的前置阻塞 | 后续按 `to-spec` 承接体验的前端/后端实施者，以及依赖 `#4` 语义定稿的 `#9` 与 `#5` | `diagram.html`（架构视图 + 流程视图） |
