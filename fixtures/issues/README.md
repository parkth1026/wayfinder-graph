# 规范化 Issue fixtures

这是 Wayfinder Graph 的**项目级数据资产**。产品测试、平台转换器、接口、原型和后续视图都可复用。输入描述 Issue 与关系，不包含画布坐标、DOM、目录展开、相机、返回路径或界面验收结论。

## 入口

```js
import {
  listIssueFixtures,
  loadIssueFixture,
  loadIssueFixtureEvidence,
  loadIssueAdapterFixtures,
  loadInvalidIssueFixtures,
  validateDataset,
} from './fixtures/index.mjs';

const choices = listIssueFixtures({platform: 'gitlab', kind: 'synthetic'});
const dataset = loadIssueFixture('gitlab-mixed-edge-kinds');
// dataset.issues：规范化事项；dataset.edges：依赖或关联。
// 每次读取得到独立对象，消费者可在自己的副本上测试修改。
const recorded = loadIssueFixture('recorded-github-parking-agents-20261129');
const evidence = loadIssueFixtureEvidence('recorded-github-parking-agents-20261129');
```

`listIssueFixtures()` 默认列出公开集；`includePrivate: true` 同时列出内网集，并用 `available` 说明本机是否具备文件。未知 ID、文件哈希变化或结构不合法会报错。加载器和默认校验均不依赖原型、浏览器、产品服务、凭据或网络。

## 数据规范 v1

[schema-v1.json](schema-v1.json) 定义字段，[validate.mjs](validate.mjs) 额外检查跨记录约束。

| 层级 | 字段 | 含义 |
| --- | --- | --- |
| 数据集 | `platform`, `repo` | 一个平台、一个仓库的命名空间；`id` 是该仓库的 number/iid |
| 数据集 | `mode`, `capturedAt`, `provenance`, `coverage`, `warnings` | 合成/固定采集标识、时间、来源、覆盖范围及缺失说明 |
| Issue | `id`, `title`, `body`, `url`, `updatedAt` | 编号、内容、原始链接与更新时间；后两项可未采集 |
| Issue | `parent`, `parentEvidence` | 直接父事项及依据；`null` 表示本数据中未记录父项，不证明平台上不存在父项 |
| Issue | `status`, `workflow` | `open/closed` 与工作流分别保存；未采集工作流用 `null` |
| Issue | `tags`, `owner` | 去重标签列表；负责人沿用采集时的字符串表示，未采集身份对象 |
| 关系 | `from`, `to`, `kind`, `evidence` | `blocks` 为前置 → 后续；`relates` 是无向关联；依据与关系一起保留 |

约束：ID 唯一；已记录的父事项必须在数据集中，归属无环；依赖可以有环；不允许自边或重复边，无向关联反向录入也视为重复。关系可以只有一端可读，缺失端仍是未知；不能为方便渲染而伪造它的状态。Issue 关闭不自动删除关系，也不等价于阻塞解除。真实正文保持原文，不为凑组合改写。

当前命名空间覆盖单仓库，不支持直接合并跨平台、跨仓库的同号 Issue。将来扩展身份模型时需升版。

## 资产内容

| 内容 | 数量 | 保存方式 |
| --- | ---: | --- |
| 规范化合成数据集 | 81 | [v1/synthetic/](v1/synthetic/)，逐份 JSON，显式 synthetic 来源 |
| GitHub 完整真实归档 | 101 Issue / 52 关系 | [v1/recorded/](v1/recorded/)，保留 dataset、raw、原始 manifest |
| GitLab 完整真实归档 | 202 Issue / 238 关系 | 同在 `v1/recorded/gitlab-aes-agent-2026-11-29/`，该私有目录被 Git 忽略 |
| 真实数据代表集 | GitHub 69 / GitLab 150 Issue | 同在 [v1/representative/](v1/representative/)，私有 `gitlab.json` 被 Git 忽略 |
| 非法规范化输入 | 20 | [v1/invalid.json](v1/invalid.json)，明确拒绝 |
| 平台转换输入与固定预期 | 15 | [v1/adapter-cases.json](v1/adapter-cases.json)，包含拒绝及父项/关系事实预期 |

合计 85 份有效数据集，公开 83 份、本机私有 2 份。[coverage.json](v1/coverage.json) 保留真实归档的特征、共现组合、去重和补齐依据。代表集用于缩小样本；完整原始归档保留供溯源。它不宣称覆盖任意规模、身份权限或所有可能图结构。

## 冻结与校验

```powershell
npm run test:fixtures       # PUBLIC_ONLY：公开数据，可在干净 checkout 离线执行
npm run test:fixtures:full  # FULL：包含本机 GitLab；缺失就失败
```

项目数据基线为 [v1/manifest.json](v1/manifest.json) + [manifest.sha256](v1/manifest.sha256)。校验覆盖逐文件哈希、字段和关系约束、真实来源时间/条数/采集哈希、消费者副本隔离、20 份非法输入，以及篡改和私有证据缺失负向检查。另补查模式、时间和依据类型，合计 28 次非法输入拒绝。

回执在本机 `data/test-results/issues/`，明确标注 FULL 或 PUBLIC_ONLY。命令提供 15 份转换报文及预期，转换器测试应把它们交给被测适配器执行；项目数据门禁本身不调用线上 API 或界面。

v1 来源于 2026-11-29 已冻结 golden 输入，数据值逐份保持一致，原始归档保持字节一致。来源 manifest SHA-256 为 `4416d5883b50ee66a73e83eb35447aefd3dcb346bdba22fb6f8be9520e0522d9`；新的项目数据 manifest SHA-256 为 `3b13e5e76a3e097240a4300b91e91d09cd042c287dd46661844339a4cfe9f421`。新 manifest 记录项目资产位置与数据哈希，原来的 golden 真值和预期没有重录。

增补数据或修改规范时建立 v2 并审查差异；校验命令不会生成或更新基线。真实在线读取应另存新的时间戳归档，经审查后再纳入新版本。

## 消费者职责

Billboard/Graph 通过项目统一入口读取规范化数据、公开归档和校验器。原型与 golden 仅保存场景引用和断言；旧 catalog、inputs 和真实归档的重复数据已移出正式目录。引用展开结果仍由原冻结哈希校验。筛选、视图范围、相机及返回行为的预期归消费者维护。

项目其他测试通过统一入口取数据，再按其接口显式适配。既有受控平台 API/容量工厂已统一至 `fixtures/platform-api/`；验收旧路径仅保留转发。存储与维护原则见 [项目规范](../../docs/agents/fixtures.md)。

v1 manifest 中 `data/fixtures/issues/...` 保留为冻结的历史逻辑地址；`paths.mjs` 将其解析到本目录对应的 `v1/...` 文件。实际输入全部位于 fixtures，路径整理没有修改数据或原清单哈希。真实开发采样写入本目录 `captures/`（默认忽略），不写入 data。
