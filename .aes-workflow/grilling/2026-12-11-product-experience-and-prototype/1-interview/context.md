# Context Snapshot: 2026-12-11-product-experience-and-prototype

- 创建：2026-12-11T00:00:00Z
- 分片来源：无，宿主直接调查

## 任务陈述
把不确定的赶紧收敛， 同时 快速确定 原型？

## 用户提出的方案
用户在上一会话中已基于 `docs/research/prototypes/2026-11-28-billboard-graph/` 迭代出交互原型，明确要求：
- 仅保留 Issues 相关入口，统一 GitHub 与 GitLab（含 `git.51vr.local`）阅读体验；
- 以 `shadcn/ui` 基础组件实现，视觉沿用 GitHub Issues，交互采用 GitLab 列表加右侧浮窗预览、顶部「完整页面」展开与「Issue 列表」返回；
- 保留项目级星图 Graph（默认不显示已关闭 Issue），单张 Issue 内取消独立小 Graph，改为顶部 Issue 导航（支持按子单、`blocked by`、`blocks`、普通关联与标签筛选，开闭分组，多层点击预览原路返回）；
- `wayfinder:map` 独占亮金色与菱形标记，内置 Matt 分诊标签与 `wayfinder:*` 固定色卡，阻塞提示统一使用英文 `blocked by` / `blocks`；
- Billboard 与 Graph 共用顶部筛选栏与预置 `wayfinder:*` 快捷标签，标签多选默认使用 `OR`。

## 意图假设
用户希望尽快结束 Map `#1`（产品体验）的发散探索：把目前分散在聊天记录、未提交原型与多张开放 Issue（`#3`、`#4`、`#6`、`#7`、`#11`、`#12`）中的未定项一次性问清并落盘，同时迅速锁定确认版原型与验收契约，为后续 `to-spec`、`to-tickets` 及产品代码实施建立清晰移交物。

## 已查事实
| 事实 | 出处 | 分类 |
| --- | --- | --- |
| 当前主仓位于 `dev-parking` 分支（HEAD `4a79b10`），`docs/research/prototypes/2026-11-28-billboard-graph/` 有 10 个已修改文件及新增原型资产未提交，另存在未跟踪 `.playwright-cli/` | `git status --short`、`git branch -v`（2026-12-11 核验） | Fact |
| 仓库产品代码（`server/`、`web-src/`、`hub/`、`launcher/`）未应用本轮原型改动，正式产品仍保持既有实现 | `git status --short`、`issue://14#issuecomment-7268561513` | Fact |
| Map `#1` 仍有 6 张开放子票：`#3`、`#4`、`#12` 无未闭前置；`#11` 被 `#4` 阻塞；`#6` 被 `#3`/`#4`/`#11` 阻塞；`#7` 被 `#6`/`#12` 阻塞；`#4` 同时跨图阻塞 `#9`（Map `#13`）和 `#5`（Map `#8`） | `gh api graphql` 查询（2026-12-11 核验） | Fact |
| Map `#13`（后端与软件架构）在独立工作区 `G:/GIT/AI_WorkFlow/wayfinder-graph-backend` 的 `research/backend-proposal-v3-20261130` 分支（`923e502`）推进，用户于 2026-11-30 在 `#18` 确认首轮后端目标为全量 Issue CRUD，不沿用旧只读定位 | `git worktree list`、`issue://13`、`issue://18`（2026-12-11 核验） | Fact |
| 当前原型已实现共享筛选（默认 `status='open'`、`tagMatch='any'`）、预置 `wayfinder:*` 快捷标签、Billboard 根项折叠与手动「展开命中路径」、星图总览、浮窗预览与完整页、Issue 顶部导航与多层回退；未实现命名视图保存，也未实现写回 UI 与外层多账号/项目连接壳 | `docs/research/prototypes/2026-11-28-billboard-graph/prototype.js:1-123`、`issue-navigation.js:1-116`、`project-graph.js:1-103`、`reading-ui.js:59-103` | Fact |
| 现有测试数据与黄金门禁统一入口为 `fixtures/index.mjs`，包含 GitHub `parking-agents`（101 单、52 关系）与 GitLab `aes-agent`（202 单、238 关系）固定快照，离线快照不含评论正文 | `docs/agents/fixtures.md`、`package.json`、上一会话回归回执 | Fact |
| `GLOSSARY.md` 仍将 `Graph` 定义为「展示所选事项范围内关系的图视图」，与最新原型「项目级星图 Graph + 单 Issue 顶部导航」存在术语偏差 | `GLOSSARY.md:11-13`、`docs/product/relationship-reading-principles.md:7-15`、`issue://4` | Fact |
| 仓库 `.aes-workflow/grilling/.gitignore` 已由 `session.mjs init` 初始化，但根 `.gitignore` 未保护 `artifacts/workflow-interview/`，且历史旧任务有 65 个已跟踪过程输出 | `session.mjs init` 输出（2026-12-11 核验） | Fact |

## 验证基建候选池
1. `npm run test:fixtures` / `npm run test:fixtures:full`（`node fixtures/check.mjs`）：校验统一 fixture 注册表与哈希，秒级本地执行；`--full` 依赖本机私有 GitLab 快照，代价极低。
2. `npm run test:golden` / `npm run test:golden:full`（`node docs/research/prototypes/2026-11-28-billboard-graph/check-golden.mjs`）：校验 81 个原型场景、1080 组筛选向量、20 个非法输入、15 个适配器及 v1 冻结哈希，本地数秒完成，代价极低。
3. 原型浏览器回归 `node docs/research/prototypes/2026-11-28-billboard-graph/regression.mjs`（依赖本机 Playwright 1.56.1 与本地 `serve.mjs`）：验证 375–1440px 七档宽度、760px 半屏交互、滚动与焦点恢复、双平台导航，本地运行约数十秒，代价低。
4. `npm run typecheck`（`tsc -p tsconfig.typecheck.json`）与 `npm run build:web`（`node scripts/build-web.mjs`）：正式前端与服务端 TypeScript 静态校验与构建，本地数秒完成，代价极低。
5. `npm run acceptance`（`node acceptance/run.mjs`）：正式产品全链路与性能预算验收套件，运行时间较长，用于产品实施阶段，不用于纯原型阶段。
6. 人工半屏交互验收（760×850 桌面半屏实操与视觉抽检）：对信息密度、长标题可读性、视觉一致性做最终判定，需人工投入几分钟。

## 术语冲突
- **Graph**：`GLOSSARY.md:11-13` 与 `issue://10` 决议定义为「展示所选事项范围内关系的图视图（含目标全部后代及直接外部关系）」；最新原型（`project-graph.js` + `reading-ui.js`）将其演进为「项目级星图总图」，并把单张 Issue 的子单与阻塞关系迁入「Issue 导航」列表。需在确认区明确是否以此新定义为权威并修订 `GLOSSARY.md`。
- **只读阅读器 vs 完整 Issue 管理**：`package.json:5`、Map `#1` 与当前原型按「只读阅读器」设计；Map `#13` / `#18`（2026-11-30）已改为「首轮覆盖全量 Issue 增删改查」。需在提问区明确本次原型与体验定版的覆盖边界。

## 四分类
- **Fact**：仓库分支与未提交原型现状、24 张 GitHub Issue 的父子与阻塞关系、现有验证基建清单、原型已落地与未落地能力清单、`GLOSSARY.md` 与现状的术语冲突。
- **User decision**：
  1. 本次确认版原型是否纳入 Issue 写回 UI 或只锁只读阅读流（Q1）；
  2. 本次确认版原型是否纳入外层应用壳（多账号/项目切换、URL 直达、缓存状态条）（Q2）；
  3. 首期 Billboard 是否包含自定义命名视图保存（Q3）；
  4. Billboard 筛选命中深层子项时祖先路径的默认展开策略（Q4）；
  5. 确认废弃单 Issue 局部 Graph 并更新 `GLOSSARY.md`（C1）、双平台关系来源与冲突规则（C2）、状态/工作流/标签/`blocked by` 分离规则（C3）。
- **Agent-owned**：原型内部组件拆分、CSS 变量与无障碍键盘焦点实现细节、回归脚本组织方式、对照物文件归档与目录结构细节。
- **Blocked**：当前无环境阻塞；若后续选择需要实测在线 GitLab 实例权限或原生 Saved Views 能力，将需要本机 `git.51vr.local` 有效凭据授权。

## 未知项
- 用户对首期交付节奏的真实偏好：先锁只读体验快速落地，还是与后端全量写回目标同步补齐写回 UI 原型（跨出仓库边界，必须问）。
- 用户在半屏高频搜单时，对「搜索即展开命中路径」与「宽标签筛选列表过长」两者的实际容忍度（必须问）。
- 用户是否真需要自定义命名视图，还是预置 `wayfinder:*` 快捷标签已满足日常使用（必须问）。
