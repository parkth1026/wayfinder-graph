# 受控平台 API fixtures

通过项目入口 `import {platformApi} from './fixtures/index.mjs'` 使用。与规范化 Issue fixtures 共用 [项目规范](../../docs/agents/fixtures.md)。

原有 `acceptance/lib/fixtures.mjs` 的确定性工厂已迁到 [factory.mjs](factory.mjs)，原调用路径仅保留兼容转发。既有数据和预期均与迁移前哈希一致。

`manifest.json` / `manifest.sha256` 固定 v4 工厂源码、GitLab 容量数据及预期、GitHub 受控数据的哈希。`verifyPlatformApiFixtures()` 检查确定性输出；`ensureFixtures()` 验证后在 `data/tmp/platform-api-*` 创建隔离工作文件，供模拟 API 服务读取。测试不再向验收目录生成或覆盖固定 JSON。

工厂提供独特的分页、身份、协议和容量场景；它不会从线上采集数据。新增或修改工厂场景时显式升版并审查预期；不得通过重录输出消除回归失败。
