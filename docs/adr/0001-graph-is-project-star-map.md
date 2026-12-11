# ADR-0001: Graph 统一为项目级星图，单 Issue 关系改由 Issue 导航承接

- Status: Accepted
- Date: 2026-12-12
- Related Issues: `#1`, `#4`, `#6`, `#10`

> _Supersedes the single-target Graph definition in issue `#10` (`docs/product/relationship-reading-principles.md` item 1 & 8): Graph is now the project-level constellation star-map alongside Billboard, and single-issue relations live in the top Issue 导航 panel._

## Context

在早期决议（`#10`）中，`Graph` 被定义为「围绕单个选定目标展开全部后代与直接外部关系的局部拓扑图」。在 760×850 桌面半屏上用真实双平台样本（GitHub `parking-agents` 101 单、GitLab `aes-agent` 202 单）迭代原型后，暴露出两处根本问题：

1. **心智冲突**：从列表点进单 Issue 局部 Graph 像是切到项目级页面，但画布又只围绕单张票展开，点邻居再开原文后极易迷失出发点。
2. **半屏空间利用率低**：13 节点、30 条连线的局部图在 760px 宽窗口中难以同时读清标题、标签与阻塞方向；而顶部列表形态的 `Issue 导航` 在同一宽度下可直接读出单号、两行标题、固定色卡标签、开闭计数及可点击的 `blocked by #N` / `blocks #N`。

## Decision

1. **一级视图只保留 `Billboard` 与项目级星图 `Graph`**，两者共享同一顶部筛选栏（默认 `open`、默认 `OR` 多标签、预置 `wayfinder:*` 快捷标签）。`Graph` 默认仅显示未关闭 Issue，`wayfinder:map` 使用金色菱形节点。
2. **取消单 Issue 局部 Graph 渲染视图**。单张 Issue 的父单、子单、`blocked by`、`blocks` 与普通关联统一收归预览与完整页顶部的 `Issue 导航`，支持点击单号多层预览并逐层原路返回。
3. **原型范围模型与冻结黄金基线解耦**：在原型目录 `docs/research/prototypes/2026-11-28-billboard-graph/` 中，保留纯函数 `scopeFor` 以维持冻结 `golden v1` 的 81 场景范围语义验证不破损，仅移除局部 Graph 的界面渲染与进入入口，同时保留旧浏览器会话中 `view: 'graph'` 的向后兼容迁移逻辑。

## Consequences

- `GLOSSARY.md` 同步修订 `Billboard`、`Graph` 并新增 `Issue 导航`、关系来源与状态分离术语；历史归档文件与快照保持原文不改。
- `#4`（关系语义与状态一致表达）可立即独立结案，解除对后端架构 `#9` 与 CLI `#5` 的前置阻塞。
- 后续进入 `to-spec` 与正式前端实现（`web-src/`）时，不再围绕单张 Issue 维护独立拓扑画布，多跳依赖通过项目级星图高亮与 `Issue 导航` 多层预览完成。
