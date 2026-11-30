# 统一 fixtures 上的第二轮阅读迭代

继续原型票 #6。输入通过 fixtures/index.mjs 加载，81 个样例逐一操作；原 golden 输入、预期、关系方向和范围规则保持不变。

## 阅读步骤与发现

| 步骤 | 本轮现场问题 | 实际修正 |
| --- | --- | --- |
| 1 Billboard 筛选进入 Graph | red + open 的深层命中可进入完整关系；继续跟读时图与正文范围容易混淆 | 进入/返回的筛选、目录展开和入口焦点继续保留 |
| 2 图中 #2 → 正文 #10 → #12 | #12 尚未绘制，却只写“范围外”，容易误以为关闭后能直接在图中找到它 | 明示“未在当前图中显示”；在既定扩展范围内提供“展开更远关系并定位”；已绘制事项提供“在 Graph 中定位” |
| 3 关闭或收回范围 | 关闭图外事项后选择停在不可见 #12；收回后没有任何选中卡片，键盘焦点落到 BODY | 普通关闭回到原可见阅读项；收回隐藏选择时恢复目标，焦点留在范围按钮，并给出状态说明 |
| 4 读关系依据并返回 | 切换更远关系会把已经展开的关系文字清单收起 | 按阅读目标保留依据清单的展开状态，跨范围和返回复入均复用 |

“展开并定位”是用户显式动作，不因跟读自动改变 Graph 范围。超出既定一层扩展的事项仍可沿正文阅读，并说明当前图未显示。归属、阻塞、关联、关闭状态和未知端的含义未改变。

## 现场证据

截图均捕获于本轮并打开核对，位于运行产物目录：

- [修正前：图外正文没有说明](../../../../data/test-results/billboard-graph/reading-iteration-2/before-off-canvas-reader.jpg)
- [修正前：收回后仍选 #12，焦点落空](../../../../data/test-results/billboard-graph/reading-iteration-2/before-collapse-lost-selection.jpg)
- [修正后：范围说明与展开定位入口](../../../../data/test-results/billboard-graph/reading-iteration-2/after-off-canvas-reader.jpg)
- [修正后：依据清单和范围按钮焦点保留](../../../../data/test-results/billboard-graph/reading-iteration-2/after-collapse-state.jpg)
- [760px：完整阅读器与可见关闭按钮](../../../../data/test-results/billboard-graph/reading-iteration-2/after-narrow-reader.png)

一张 CDP 窄屏截图存在像素裁切不一致，已拒用。实际 DOM 边界和原生截图确认阅读器、关闭按钮均在 760px 视口内，没有据裁切图误报界面缺陷。

## 验证

- 81 个浏览器场景：数据校验、Graph 成员、正文打开、原生关闭及目录返回均 PASS。
- 两平台针对性路径：图外说明、展开定位、Esc 返回原卡片、收回后的可见选择、范围按钮焦点、依据清单保留、筛选目录返回均 PASS。
- GitHub lease → #100、GitLab Team → #179 的真实归档来源校验、正文定位与返回 PASS。
- Golden FULL：2,934 断言、36,864 次小图范围检查、7 个负向控制通过。manifest SHA-256 仍为 4416d5883b50ee66a73e83eb35447aefd3dcb346bdba22fb6f8be9520e0522d9。
- 导航状态：79 条非空旅程、1,193 断言通过；新增收回可见选择与依据展开状态检查，直接使用冻结输入。
- 项目 fixtures FULL、类型检查通过；页面无未捕获异常。

[本轮回执及源码哈希](../../../../data/test-results/billboard-graph/reading-iteration-2/verification.json)。没有新增或复制业务 Issue 数据。

## 边界

本轮保持历史 Graph 布线。密集与循环图的全局易读性仍需后续专门迭代；未完成屏幕阅读器全流程、触屏手势、浏览器工具栏后退、性能或正式产品验收。完整场景循环验证 DOM 与交互，不宣称逐像素验收。
