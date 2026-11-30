# Frozen golden v1：引用存储

冻结 manifest SHA-256：4416d5883b50ee66a73e83eb35447aefd3dcb346bdba22fb6f8be9520e0522d9。v1 的预期、语义和 oracle 源码均保持原哈希。

## 单份数据，保持原真值

项目入口为 [fixtures/index.mjs](../../../../../../fixtures/index.mjs)，规范见 [fixtures.md](../../../../../../docs/agents/fixtures.md)。本目录的 inputs.refs.json 以 fixture ID 引用规范化 Issue 数据，并引用项目的非法输入与适配报文。原 inputs.json 不再物化保存；读取时展开成原字节，并用 manifest 内原有 SHA-256 验证。

旧 catalog、真实归档、代表集和非法输入的地址由原型根 golden-inventory.mjs 显式映射到统一存储。当前 check-golden.mjs 使用冻结的显式预期和独立小图 oracle，校验原 oracle 的全部文件哈希，检查当前 SUT。它不会调用生成器、计算新预期或覆盖基线。

## 当前命令

~~~powershell
npm run test:golden       # PUBLIC_ONLY
npm run test:golden:full  # FULL，缺私有输入就失败
~~~

回执在 data/test-results/billboard-graph/golden/，含范围、原 manifest 哈希、当前源码哈希和引用布局哈希。

范围仍为 81 场景、1,080 筛选组合、20 非法输入、15 平台转换报文、两平台真实来源及 36,864 次小图范围检查。七个负向控制检查输入/预期/语义/manifest 篡改和 SUT 漏祖先、漏后代、阻塞反向。固定数据门禁不替代浏览器体验、在线一致性、权限、性能或人工产品验收。

本目录旧 inventory.mjs、verify.mjs、freeze.mjs 等文件作为原 oracle 的冻结证据保留，其物理路径假设已归档；当前命令以上述 npm 门禁为准。新数据与规范在项目 fixtures 中显式升版；新 golden 基线需审查新的输入/预期版本，保全旧真值。
