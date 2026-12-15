# 不确定的创建结果

新建 Issue 后，平台可能已经收到请求，但用户没有收到结果。再次提交同一请求时，用户应能找回已有操作。只有回读匹配，系统才能报告创建成功。

## Sub-features

- `create-deduplicate` 重交同一请求时复用已有操作。
- `create-confirm` 平台回读必须与创建目标匹配。
- `create-recover` 重启后，未确认的创建仍会阻止重复提交。

## How to get to it (user POV)

- 从项目底栏选「＋ 新建」，填写标题和正文，选「立即创建」。具体步骤和读回命令见[新建 Issue](../../verify-wayfinder-graph/features/create-issue.md)。
- 若响应丢失或应用重启，关注原请求的结果和再次提交的行为。故障由下列本机检查器产生。

## Driving it with check.mjs

Preconditions:

- 从仓库根运行 `node .agents/skills/verify-remote-write-once/scripts/check.mjs --doctor`，要求 `ok: true`。

- **重交与确认。** 运行 `node .agents/skills/verify-remote-write-once/scripts/check.mjs`。两个平台都要显示 `PASS` 和 `cut=0`。重交命中 `returnedExisting`，重复创建受阻命中 `refused`，成功和核验分别命中 `succeeded` 和 `verified`。各计数都要大于 0。
- **重启恢复。** 在同一次输出中核对 `crashRecovered` 大于 0。保留每个平台的磁盘对照结果。若出现 `crash-keeps-barrier` 反例，记录导致它的动作顺序。
- **检查故障能否被发现。** 运行 `node .agents/skills/verify-remote-write-once/scripts/check.mjs --mutants`。缺少去重、跳过回读和丢失恢复保护的变体都要触发指定失败，汇总为 `9/9 killed`。

## Gotchas

- 仅在本机模拟平台上检查。不要在业务仓库尝试重复提交。
- `PARTIAL` 表示仍有顺序未检查。保留截断深度，按默认上限重跑。
- 浏览器中的正常创建只覆盖顺利路径。检查器模拟的崩溃发生在异步动作之间，未覆盖写盘时断电。
