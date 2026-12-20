# Wayfinder Graph 验证映射

本目录是 Wayfinder Graph 用户可见行为的维护来源。驾驭应用前先读本索引，再把对应的 feature 文件当配方。

## 基线前置条件

1. 在仓库根运行 `node .agents/skills/verify-wayfinder-graph/scripts/wf-verify.mjs launch`。默认关闭写入；[新建 Issue](./create-issue.md) 的 `create-policy-isolated` 和 `create-submit-isolated` 需要 `launch --test-writes`。
2. `doctor` 返回 `ok: true`。
3. `browser start` 已执行，视口 760×850。
4. 下文的 `<hub>`、`<portfolio>`、`<gitlab>` 取自 `doctor` 输出的 `urls.hub`、`urls.portfolio`、`urls.gitlab`。`<portfolio>` 以 `/` 结尾，直接拼 `?project=1001…`。
5. 数据来自冻结 fixture：GitHub 项目 1001 `parkth1026/parking-agents` 共 101 项，项目 1002 `workflow-lab`，GitLab 项目 2390。本目录的数字都来自这批数据。
6. 只驾驭本次 `launch` 启动的实例。

## 驾驭约定

- 每条配方从基线开始：先 `browser reset --url <url>`，除非前置条件另有说明。
- 优先 ARIA 角色和可访问名称（`--role` / `--name`），其次 `data-*` 属性，最后才是 CSS 类。
- 命令逐字执行。引号、`--partial`、`--nth` 不要改。
- 所有浏览器命令通过 `wf-verify.mjs browser <cmd>` 执行。每条命令末尾加 `--run $run`。下文省略前缀 `node .agents/skills/verify-wayfinder-graph/scripts/wf-verify.mjs`。
- 改动（新建、备注）不用恢复：实例是一次性的，`stop` 会删除它的数据根。证据不要删。
- 每条配方末尾的 **Proof** 必须执行：快照 + 截图 + 可断言的值。

## 证明与跳过的报告格式

- 捕获用户动作和结果状态，不只最终画面。
- 界面证明 = 一份 ARIA 快照 + 一张截图。
- 改动证明 = 第二个只读视图（列表行、API 读回、`reload` 后的值）。
- 每个证据文件旁记录 feature ID 和入口。
- 入口走不通：写出尝试过的命令和未满足的前置条件。
- 不把跳过的入口写成已验证。
- 所有证据标注「本机模拟平台，线上未验证」。

## Feature 文件契约

每个 feature 文件以 H1 标题和一段用户可见行为开始。然后固定四个 H2，顺序如下：

1. `Sub-features`：短 ID 列表，每个行为一行。
2. `How to get to it (user POV)`：列出每个用户入口。
3. `Driving it with wf-verify browser`：以 `Preconditions:` 开始，用带标签的条目把每个用户动作、精确命令和可观察结果配对。
4. `Gotchas`：会浪费或作废一次验证的陷阱。

只写用户路径、稳定句柄、必需状态、命令和可观察的证明。不写实现细节。

## Features

- [桌面打开](./desktop-open.md)：保留和清除目标、选择同域连接、项目路径转 ID、拒绝加入。

- [工作概览](./portfolio-overview.md)：Hub 连接页进入、计数、影响对比、明细、从卡片打开事项、推演入口。
- [事项列表与筛选](./billboard-filters.md)：状态筛选、搜索、清除、高级筛选排序、从行打开阅读器、快捷键。
- [项目星图与推演](./graph-star-map.md)：进入星图、定位事项、假设完成、撤销、推演不改原单。
- [Issue 阅读器](./issue-reader.md)：深链接、正文 / Markdown、复制交接、专注阅读、沿阻塞跳转、返回、本地备注。
- [新建 Issue](./create-issue.md)：禁写策略、离线草稿、隔离创建与读回。
- 写路径代码（`server/lib/command-service.ts`、`server/lib/remote-write.ts`）改动后，另跑穷举检查 [`verify-remote-write-once`](../../verify-remote-write-once/SKILL.md)：`node .agents/skills/verify-remote-write-once/scripts/check.mjs`。它不开浏览器，直接在真实的 `CommandService` 上穷举故障顺序（响应丢失、崩溃、403 后重交）。
