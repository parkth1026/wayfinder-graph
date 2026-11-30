# Fixture 使用与维护规范

## 统一入口与职责

开发、回归、功能测试、接口测试和界面测试使用同一套 fixture 规范，从仓库根 `fixtures/index.mjs` 读取。`fixtures/README.md` 提供 API 与命令导航。

1. 先按场景查找登记的 fixture ID，复用规范化 Issue 数据或已登记的平台报文工厂。
2. 测试需要修改输入时，修改加载器返回的独立副本。原型、测试文件和验收目录只保存 fixture 引用、适配代码与断言。
3. 缺少可复用场景时，在 `fixtures/` 内补充数据或确定性工厂，并登记来源、版本、覆盖目标与校验。合成内容明确标记；真实内容保持原文。
4. 固定输入、规范和预期随版本冻结。运行测试只读取基线、验证哈希；改变事实或预期时显式升版并审查差异。

运行产物不回流成测试真值。需要验证线上数据时显式使用在线测试，并记录采集窗口及来源；确定性测试使用登记的固定输入。

## 两个根目录

以下路径由 `fixtures/issues/paths.mjs` 定义；消费者通过加载器或该路径模块访问，避免自行拼接旧路径。

| 目录 | 内容与处理方式 |
| --- | --- |
| `fixtures/` | 所有测试输入、规范、预期与哈希清单；包括公开/私有、真实/合成、开发采样 |
| `data/` | 仅运行产物：回执、截图、诊断、迁移审计及可弃的隔离工作副本 |

来源、私有性和冻结状态由清单记录，不再按这些属性另建根目录。私有 GitLab 归档与公开归档同在 `fixtures/issues/v1/recorded/`，私有代表集同在 `v1/representative/`；通过 `.gitignore` 精确排除私有文件。新增私有输入时同步更新忽略规则。候选采样写入 `fixtures/issues/captures/`，默认忽略，审查后再登记为固定版本。

审计旧开发数据时先分类与核对哈希；独特输入保全到 `fixtures/`，再判断是否晋升新基线。只清理确认已保存在权威来源中的重复文件或可弃产物，迁移记录保留原路径、目标、SHA-256 和理由。`data/` 中的隔离旧副本只作回退产物，不得作为新的 fixture 来源。

## 一份数据，多种消费者

规范化 Issue 场景在 `fixtures/issues/`；受控平台 API、分页、身份和容量输入由 `fixtures/platform-api/` 的固定工厂提供。它们共同遵守本规范，并由根入口导出。测试层级不再各自维护一份业务 Issue 列表。

平台工厂的版本、源码与确定性输出哈希均固定。`ensureFixtures()` 只在 `data/tmp/` 创建独立工作副本，供既有模拟服务消费；它不会覆盖仓库基线或接纳新的预期。

界面构建可以从登记数据生成本机运行 bundle；生成的 Issue 数据 bundle 被 Git 忽略。版本库中的页面入口和消费者元数据保持不含复制的 Issue 列表。

## 历史 golden 的读取

Billboard/Graph 的 v1 manifest、预期、语义和 oracle 源码保持原哈希。原型的场景目录和冻结输入使用 `.refs.json` 引用项目 fixtures；读取时在内存中还原原输入字节，并与原冻结哈希比较。它不计算新预期，也不重录当前输出。

旧 manifest 中的路径是历史逻辑地址，由显式映射解析到唯一物理存储。旧 oracle 源码只作冻结证据；当前门禁通过 `npm run test:golden` / `npm run test:golden:full` 执行。新增业务样例进入项目 registry，不修改历史 oracle 生成器。

## 完成条件

- 数据、加载器或存储布局变更：运行 `npm run test:fixtures`；具备本机私有基线时另跑 `npm run test:fixtures:full`。
- 影响关系、规范化或 Billboard/Graph 消费者：运行 `npm run test:golden`，具备私有基线时跑 `npm run test:golden:full`，并执行改动对应的行为检查。
- 报告 FULL / PUBLIC_ONLY 与缺失情况；缺少私有输入不能报告 FULL 通过。
- 提交前确认：消费者没有复制的 Issue JSON，固定输入目录没有运行回执，生成 bundle、私有数据和临时副本均不在 Git 提交范围。
