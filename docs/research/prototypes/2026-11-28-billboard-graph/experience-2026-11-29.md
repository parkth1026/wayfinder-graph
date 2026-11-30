# Billboard → Graph → 返回：golden 基线上的体验迭代

2026-11-29（Asia/Hong_Kong）。继续 [原型票 #6](https://github.com/parkth1026/wayfinder-graph/issues/6)。本轮改动是可运行的原型候选；没有新增产品决策，也没有修改产品源码。

## 发现与修正

| 阅读步骤 | 实际问题 | 本轮原型行为 |
| --- | --- | --- |
| Billboard 进入 Graph | 焦点留在被替换的按钮上，页面仍停在数据说明处 | 焦点移到 Graph 标题，页面定位到关系阅读区；返回恢复页面位置及原入口 |
| 判断范围 | “未命中筛选”和“范围外”共用虚线与弱化；补充上下文计数难以对应 | 虚线只表示范围外；目标内/外、筛选命中、开闭状态分别标注，图例常显 |
| 判断归属 | 卡片的根目标标签不能说明直接父项；图的排布容易被误读成层级 | 标明直接“父事项 #N”；无采集记录时写“未记录父事项”；图例说明归属不由连线推断 |
| 判断依赖与关联 | 同一对事项的绿关联线被红阻塞线完全覆盖 | 分开布线；保留红箭头和绿虚线，增加可展开的关系文字及原始依据 |
| 遇到不可读事项 | 只知道 #99 未知，不知道它影响谁 | 明示“#99（不可读，状态未知）阻塞 → #3”，可直接阅读已知端的依据 |
| 连续阅读正文 | #2 跟读 #10 后没有回到 #2 的入口 | 显式逐级返回，恢复正文位置及跟读入口焦点；关闭由原生 dialog 返回调用入口 |
| 返回再进入 | “更远关系”展开状态丢失，图与保留的相机不一致 | 每个阅读目标分别保留展开状态；筛选、目录展开、选中、滚动和图相机继续恢复 |
| 120 项宽图 | 自动适配到 25%，目标在画布外，卡片几乎不可辨认 | 首次进入大图以可读尺寸定位目标；可“定位阅读目标”或“适配全图”；键盘切换会带回视野外卡片 |
| 空仓库 | 提示“没有匹配的事项”，误导用户清除条件 | 区分“当前数据没有事项”和筛选无匹配 |

关闭事项仍保留关系记录，不推断阻塞已经解除。筛选继续作用于 Billboard 的命中和路径；Graph 的成员与边事实沿用冻结规则。

## 验证结果

| 检查 | 结果 | 实际范围 |
| --- | --- | --- |
| Golden v1 完整回归 | PASS | 81 场景、1,080 筛选组合、20 非法输入、15 适配样例；2,934 断言；36,864 次小图范围检查；7 个负向控制全部被捕获 |
| 浏览器 golden 旅程 | PASS | 81 个样例逐一切换；79 个非空样例核对实际节点及内外范围、打开正文、Esc 关闭、返回 Billboard 的入口焦点；2 个空样例核对空态 |
| 新导航状态回归 | PASS | 使用冻结输入跑 79 条旅程、1,185 断言；检查扩展范围复入、目标间独立状态、页面及目录滚动、筛选、选择、相机和重置 |
| 真实归档浏览器旅程 | PASS | GitHub `lease → #100 → #119 → 返回`；GitLab `Team → #179 → #180 → 返回`；两端页面来源校验均通过 |
| 来源与篡改检查 | PASS | 原始响应与投影哈希/重放；未核验导入、缺少内网证据、篡改和覆盖拒绝 |
| 重点交互与画面 | PASS | red + open 筛选的完整关系、未知端方向、#2→#10→返回、目录滚动 5614px、相机/更远关系复入、混合关系双线、宽图键盘定位、760px 无页面横向溢出 |

冻结 manifest SHA-256 始终为 `4416d5883b50ee66a73e83eb35447aefd3dcb346bdba22fb6f8be9520e0522d9`。没有重生成 expected、输入或真值规则来适配本轮实现。证据 [verification.json](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/verification.json) 绑定当前 HTML 和改动源码哈希；完整逐场景结果另存于同目录。

浏览器检查通过 CUA 操作当前原型完成。全量场景核对的是 DOM、阅读和返回行为；没有把它宣称为 81 张画面的逐像素验收。重点画面已实际查看：

- [修正前：筛选 Graph](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/before-graph.jpg)、[连续跟读缺返回](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/before-reader.jpg)、[混合关系盖线](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/before-mixed.jpg)、[宽图目标不可见](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/before-wide.jpg)。
- [修正后：正文逐级返回](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/after-reader.jpg)、[760px 范围与筛选表达](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/after-narrow.jpg)、[依赖与关联分开显示](../../../../data/test-results/billboard-graph/archive/reading-2026-11-29/after-mixed.jpg)。

## 持续检查

目录整理后使用项目统一门禁；当时的截图和构建哈希作为历史记录保留，当前证据见 [目录整理记录](fixture-layout-2026-11-29.md)。

```powershell
node docs/research/prototypes/2026-11-28-billboard-graph/build.mjs
npm run test:golden:full
node docs/research/prototypes/2026-11-28-billboard-graph/check-reading-state.mjs
node docs/research/prototypes/2026-11-28-billboard-graph/check-data-evidence.mjs
```

浏览器复核时按上述 81 场景旅程及重点检查表执行；当前回执是本轮观测记录。后续源码变化须重跑，旧截图不自动代表新版本通过。

## 仍有边界

密集依赖与循环图仍沿用历史布局，文字关系清单提高了可核对性，但本轮没有重做布线算法或声称所有大图都容易阅读。浏览器工具栏后退历史、屏幕阅读器全流程、触屏手势、性能压测及正式产品验收均未完成。本轮复核真实固定归档，没有重新采集在线数据；在线适配层未改。
