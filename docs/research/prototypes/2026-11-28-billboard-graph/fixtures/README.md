# 原型消费者的场景引用与断言

所有开发、回归、功能与界面测试输入通过 [项目 fixtures](../../../../../fixtures/README.md) 读取。本目录保存消费者场景和冻结的验收依据，业务 Issue 数据只维护在项目 registry。

- catalog.refs.json：原 catalog 的元数据与 Issue fixture ID 引用；无复制的 Issue 列表。
- golden/v1/inputs.refs.json：原 frozen input 的引用模板。
- golden/v1/expected.json、semantics.json、manifest.json：原冻结真值与哈希。
- 原 oracle 的 MJS 文件仅保留为哈希绑定的历史证据；当前验证使用 npm run test:golden / npm run test:golden:full。

旧 catalog.json、inputs.json、invalid.json、real-github.json 与真实归档的物化副本已移出正式目录。golden-inventory.mjs 显式解析历史地址并读取统一数据，展开后的字节仍与原冻结哈希一致。无需重录预期。

浏览器检查从项目 fixtures 获取输入；输出位于 data/test-results/billboard-graph/matrix/。新增数据进入根目录 fixtures/，本目录只增加引用与消费者断言。
