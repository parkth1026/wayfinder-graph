# 新建 Issue 的写入验证

1. 从仓库根执行 [Launch 和 Doctor](../SKILL.md#launch)。检查器使用本机模拟平台，每次运行独立创建操作日志。
2. 按[不确定的创建结果](./uncertain-create.md)核对两个平台。界面操作复用[新建 Issue](../../verify-wayfinder-graph/features/create-issue.md)。
3. 在 [Evidence](../SKILL.md#evidence) 指定的目录保留命令、输出和退出码。按功能 ID 记录平台、故障和结果。未覆盖的入口要说明原因。
4. 分开报告浏览器和有界模型检查的结果。两者都只验证本机，线上未验证。
