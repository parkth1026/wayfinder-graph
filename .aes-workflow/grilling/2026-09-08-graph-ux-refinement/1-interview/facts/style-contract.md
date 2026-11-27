# Fact: Graph 样式来源与契约边界

- 派遣问题：比较 products/graph/web、旧 graph-prototype 和 graph-productization 原访谈/原型/契约；查 mjs 选择记录、视觉约束及可证实的体验差异。
- 完成：2026-09-08（本轮只读源码调查；未运行浏览器、未复验历史验收）。

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 原 prototype 是 React + TypeScript + Vite：构建为 tsgo --noEmit && vite build，包含 React、Base UI、Lucide、Tailwind；不是 mjs 前端。 | `docs/uiux/design/graph-prototype/package.json:7-28` |
| 新产品前端直接载入 app.mjs；package scripts 只有 start、acceptance、release，没有类型检查或前端构建命令，devDependency 只有 Playwright。 | `products/graph/web/index.html:126`; `products/graph/package.json:7-17` |
| mjs 路线有实现侧书面理由：“对照物本身即 vanilla”“前端无构建步骤”“发行=复制文件”；零运行时 npm 依赖、自带 Node、独立 npm 包也写入 README。 | `products/graph/README.md:54-57` |
| 在原访谈 rounds.jsonl、context.md、原型 behavior.md 与最终 contract.md 中搜索 TypeScript/typescript/vanilla/ES modules/无构建/技术栈，未找到用户对前端 JavaScript 取代 TypeScript 的单独决定。契约只要求发行包脱离用户的前端构建环境运行，不等于开发过程不能使用 TS 构建。 | `products/graph/README.md:56`; `.aes-workflow/grilling/2026-09-08-graph-productization/3-contract/contract.md:108-109`; 调查搜索范围如本行说明 |
| 原契约把旧 prototype 定为“仅作来源与历史兼容载体”，把 v5 mock 定为“锁定界面及核心交互方向”，又要求固定样例对照 mock.html。未指定旧 prototype 作为视觉系统权威。 | `.aes-workflow/grilling/2026-09-08-graph-productization/3-contract/contract.md:4,49,53,72,99` |
| 原访谈确实记录用户“好 锁定 请继续”和双轨视觉验收选择；不能推测为实现者私自忽略了已经存在的“旧 prototype 定视觉”契约。这次用户的新说明明确了此前未单列的两类对照物职责。 | `.aes-workflow/grilling/2026-09-08-graph-productization/1-interview/rounds.jsonl:38-42` |
| 手填项目不是孤立实现遗漏：当时 Agent 推荐“添加GitLab项目地址并保存常用仓库”，把“搜索GitLab可访问项目”列为 B；用户选了 A。该记录与当前用户期待冲突，应标记这项推荐被新反馈推翻。 | `.aes-workflow/grilling/2026-09-08-graph-productization/1-interview/rounds.jsonl:11,14`; `2-prototype/behavior.md:9`; `3-contract/contract.md:36` |
| 当前仓库选择对话框只显示 ctx.projects 按钮和手填地址；常用仓库按钮文本只有 project.name，没有 namespace/path；项目地址为空时提示先填写。没有项目关键字搜索输入。 | `products/graph/web/index.html:92-104`; `products/graph/web/app.mjs:894-916,1006-1027` |
| 原 prototype 样式直接 import 主仓 apps/web/src/index.css，并通过 Tailwind source 纳入主仓 UI 组件；页面 import Badge、Button、Input、Select、Sheet 与 Lucide 图标。新产品使用一套重新声明的纯 CSS token。 | `docs/uiux/design/graph-prototype/src/prototype.css:1-8`; `src/GraphIntegrationPrototypePage.tsx:1-42`; `products/graph/web/styles.css:1-6` |
| 新样式文件自注“v5锁定视觉token（与对照物mock.html同源）”，且颜色、节点 184×100、圆角 9px、标题 13px 等与 mock 来源一致；因此“外观来源改为 mock”有直接源码证据。 | `products/graph/web/styles.css:1-4,67-71`; `.aes-workflow/grilling/2026-09-08-graph-productization/2-prototype/mock.html:6` |
| 旧节点颜色按 kind 区分 Map/contract/decision/review/gate/receipt/story；新节点类只有 graph-node + focus/hit/context，使用统一背景，不再沿用 kind 到节点色的映射。属于可证实的视觉语义差异；能否称退化需按用户新视觉要求裁决，不能只凭代码判审美。 | `docs/uiux/design/graph-prototype/src/PrototypeGraphCanvas.tsx:121-142,175-181`; `products/graph/web/graph.mjs:201-216`; `products/graph/web/styles.css:67-71` |
| 旧 LIVE 列表是表格并有 Lucide 搜索/刷新等图标、组件式控件；新列表是 record 卡片/行并采用纯文本按钮。两者信息密度和控件风格已经变化，但此前用户明确要求改列表筛选及窄屏空间分配，因此不能把布局变化本身全判为不合规。 | `docs/uiux/design/graph-prototype/src/GraphIntegrationPrototypePage.tsx:1315-1370`; `products/graph/web/styles.css:47-58`; `products/graph/web/index.html:19-33`; `.aes-workflow/grilling/2026-09-08-graph-productization/1-interview/rounds.jsonl:34-35` |
| 旧 prototype 有 Light/Dark 切换，但该入口在明确标为“非产品界面，不得提升为产品要求”的 debug chrome 内；当前产品 dark-only 是事实，尚不能判定为漏做产品能力。 | `docs/uiux/design/graph-prototype/src/GraphIntegrationPrototypePage.tsx:134-148,520-522,603-612`; `products/graph/web/styles.css:2` |

## 判断（不是已验收事实）

- 契约混淆了 visual reference（视觉参考）与 interaction mock（交互样稿）的职责。实现遵循 v5 mock 外观有明确契约依据，但该依据没有承载用户现在明确的“旧 prototype 决定整体风格”。此次应修订对照物权威及冲突优先级，不能只补一句“更像原型”。
- “独立发行、最终用户不用安装构建工具”不能推出“开发时不能使用 TS/React”；README 中的发行理由不足以证明 mjs 是不可替代的工程约束。是否迁移 TS 是需结合未来宿主集成、类型边界和组件复用裁决的方案问题，当前证据没有特殊运行限制强迫 mjs。
- 已发现的具体产品化缺口候选：已授权项目发现/搜索、常用项目搜索及同名项目区分、非手填首启、视觉 token/组件状态继承。当前仓库名按钮只展示 name，存在 namespace 不同而同名项目难区分的判断依据；本轮没有造同名项目运行复现。
- 旧原型的 debug 开关、模拟 Agent 区、Discovery/Delivery 演示不能自动全部搬回新产品；需要区分用户要求继承的视觉与原本就排除的演示行为。

## 未知项

- 未获得实现者当时 TS/JS 选择的讨论记录，只能引用当前 README，不能猜测动机。
- 旧 prototype 的视觉属性哪些必须逐项继承（色彩、字体层级、控件、图标、节点语义色、间距、明暗主题等）尚未逐项裁决。
- 未跑两套界面实际 screenshot 对照，本报告只是源码和历史合同证据，不宣称真实 UI PASS 或 FAIL。
- 新产品在窄屏、键盘、长项目名、同名项目、失权恢复等真实体验未由本分片执行；宿主可结合本轮浏览器调查收口。

## 没查的

- 启动器认证与实例发现机制由其他事实分片负责；没有读取凭据。
- 原契约验收报告仅作历史材料，未重跑性能/发布/真实 GitLab 验收。
- 未修改产品或 manifest，只写本分片。

## Memory provenance

- 仅用 `MEMORY.md:32-54`（历史 Graph prototype 目录与验证入口）帮助定位，所有本文结论均已从当前仓库文件重新调查；对应 rollout id `01a07c52-8044-7240-b649-c77f07474033`。

