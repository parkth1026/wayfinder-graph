# Fixture 目录整理与统一规范

2026-11-29。项目入口为 [fixtures/index.mjs](../../../../fixtures/index.mjs)，所有开发、回归、功能与界面测试共用。规范已写入 [AGENTS.md](../../../../AGENTS.md) 并指向 [详细流程](../../../../docs/agents/fixtures.md)。

## 数据与目录

规范化 Issue 只在项目 fixtures 登记；原型和 golden 的输入改为引用模板，不再保存第二套 Issue 列表。既有受控平台 API/容量工厂也统一到项目入口，原始输出与预期哈希保持一致，验收目录仅保留兼容转发。

- fixtures/：所有测试输入，包括公开/私有、真实/合成及开发采样。私有文件和候选采样由 .gitignore 控制。
- data/：仅回执、截图、临时工作副本与隔离清理产物。

最终简化时，4 份私有输入从此前的分区移回 fixtures/issues/v1/，逐文件哈希不变。旧输入目录已退出活动布局；fixtures 和 golden 的冻结清单与预期保持原值。

对 data 的审计发现 171 份规范化数据文件和 5 份原始响应，均已有正式 fixture 对应，没有未登记的独特 Issue 来源。旧验收数据和预期也与登记工厂输出逐字节一致。来源路径、哈希及处置记录保存在 data/test-results/fixture-layout/。

此前去重阶段共迁移 34 份文件；199 份相同副本、16 份临时文件及 5 份可精确还原的物化输入移出正式目录。直接删除被自动审批拒绝，采用可回退隔离：data/tmp/fixture-layout-20261129/quarantine/。未永久删除。

版本库中的 index.html 为 2.4 KB 左右的页面入口；Issue 数据运行 bundle 从统一 fixtures 生成并被 Git 忽略。构建后仍可本机 HTTP 使用，或与两个 bundle 一起离线打开。

## 验证

- 项目 fixtures：PUBLIC_ONLY / FULL 均 PASS；85 份有效 Issue 数据集，28 次非法输入拒绝，受控平台工厂输出哈希通过。
- 目录门禁：活动消费者 JSON 已检查，复制的 Issue 输入为 0；旧混用目录已退出活动布局。
- 原 golden v1 FULL：2,934 断言、36,864 次小图范围检查、七个负向控制全部通过。原 manifest SHA-256 始终为 4416d5883b50ee66a73e83eb35447aefd3dcb346bdba22fb6f8be9520e0522d9。
- 浏览器：81 场景逐一校验数据、进入 Graph、阅读及返回；两平台真实归档来源和阅读旅程均通过；页面未捕获异常为 0。
- 独立复制整个 fixtures 目录后，公开门禁通过；验收工厂隔离工作副本的哈希读回通过；类型检查通过。

[机器回执与源码哈希](../../../../data/test-results/billboard-graph/archive/fixture-layout-2026-11-29/verification.json)。本轮没有重新采集线上数据，也没有运行完整产品验收；不据此声称产品已验收。
