# 项目 fixtures

开发、回归、功能、接口和界面测试共用的固定测试输入，统一从 [index.mjs](index.mjs) 访问。使用和维护前阅读 [项目规范](../docs/agents/fixtures.md)。

```js
import {loadIssueFixture, listIssueFixtures, platformApi} from './fixtures/index.mjs';

const input = loadIssueFixture('gitlab-mixed-edge-kinds');
// input.issues / input.edges：独立副本，可供产品、服务或界面测试适配。
const environment = platformApi.ensureFixtures();
// 受控 API/容量测试的固定工厂；工作文件位于 data/tmp/，每次调用独立。
```

| 模块 | 内容 |
| --- | --- |
| [issues](issues/README.md) | 81 份合成 Issue 集、两平台真实归档及代表集、非法输入和平台转换报文 |
| [platform-api](platform-api/README.md) | 既有验收的受控 API、分页、身份和容量数据工厂；固定 v4 输出哈希 |

这是一套规范与入口，按数据契约组织内容。消费者保存场景引用与断言；数据缺口在这里补齐。

```powershell
npm run test:fixtures       # 公开输入 + 受控平台工厂
npm run test:fixtures:full  # 加本机私有基线
npm run test:golden         # 原型关系/筛选 frozen golden，PUBLIC_ONLY
npm run test:golden:full    # 同一 golden，包含私有来源
```

## 首页演示

通过 `fixtures/index.mjs` 的 `loadDemoProjects()` 取得两份公开合成数据。版本 `readme-v1` 从 `github-diamond` 和 `gitlab-two-hop` 的独立副本生成。它使用首页插图中的仓库名、标题和示例域名。为匹配插图，`storefront #5` 仅依赖 `#4`。原始菱形样例中，`#5` 同时依赖 `#3` 和 `#4`。

执行 `npm run test:fixtures` 核对演示输出的 SHA-256。修改场景时，先核对推演结果和演示内容，再显式更新版本和哈希。保留原始样例及其清单。

## 数据保存

所有测试输入均在 `fixtures/`：私有数据与公开数据使用相同目录结构，私有文件和候选采样由 `.gitignore` 控制。`data/` 仅保存运行产物（回执、截图、临时工作副本）。开发旧数据先审计，有价值的输入归入 fixtures，重复副本按哈希去重。
