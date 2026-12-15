# 项目星图与推演

项目星图（Graph）展示一个项目的依赖关系。用户定位一个事项，看它的前置、下游影响和阻塞原因，再用「假如完成」做推演。推演不改原单。

## Sub-features

- `graph-open` 打开项目 1001 的星图：导航「星图」为按下状态，摘要 `命中 47 / 101 条`。
- `graph-navigate` 从事项列表选「星图」，进入当前项目的依赖星图。
- `graph-locate` 在「在星图定位事项」输入编号，焦点切到该事项。
- `graph-simulate` 「假如完成 #142」后显示「推演后 · #126 解除阻塞」，并列出解除阻塞 1、现在可开始 0、仍受阻 3。
- `graph-undo` 「撤销假设 #142」后回到原始关系，「假如完成 #142」按钮重新出现。
- `graph-dry-run` 推演后摘要不变，列表里 #142 仍是「未关闭」。

## How to get to it (user POV)

- 导航里的「星图」。
- URL `<portfolio>?project=1001&view=graph`。
- 工作概览影响表里的「推演」，直接进入推演模式（见 [工作概览](./portfolio-overview.md)）。

## Driving it with wf-verify browser

Preconditions:

- `doctor` 返回 `ok: true`，`browser start` 已执行。
- 当前项目 1001（parking-agents），默认焦点事项是 #142。

- **从导航进入。** 运行 `browser reset --url "<portfolio>?project=1001&view=billboard"`，`browser wait --sel ".record"`，`browser click --role button --name "星图"`，`browser wait --role button --name "假如完成 #142" --timeout 15000`。运行 `browser attr --role button --name "星图" --attr aria-pressed`，返回 `true`。
- **打开星图。** 运行 `browser reset --url "<portfolio>?project=1001&view=graph"`，再 `browser wait --role button --name "假如完成 #142" --timeout 15000`。关系面板异步渲染，要等这个按钮。`browser attr --sel "button[data-view=graph]" --nth 0 --attr aria-pressed` 返回 `value: "true"`。`browser text --sel "#resultSummary"` 返回 `命中 47 / 101 条`。
- **定位事项。** 用户在「在星图定位事项」输入 `139`。运行 `browser fill --role textbox --name "在星图定位事项" --value "139"`，再 `browser wait --role button --name "聚焦 parkth1026/parking-agents #139" --partial`。返回 `count: 1`。
- **假设完成。** 先回到基线：`browser reset --url "<portfolio>?project=1001&view=graph"`，`browser wait --role button --name "假如完成 #142" --timeout 15000`。用户选「假如完成 #142」。运行 `browser click --role button --name "假如完成 #142"`，`browser wait --sel "#mainContent" --text "推演后"`，`browser wait --role button --name "撤销假设 #142"`。`browser text --sel "#mainContent"` 含 `解除阻塞`、`现在可开始`、`仍受阻`。
- **推演不改原单。** `browser text --sel "#resultSummary"` 仍是 `命中 47 / 101 条`。运行 `browser goto --url "<portfolio>?project=1001&view=billboard"`，`browser wait --sel ".record"`，`browser fill --sel "#query" --value "#142"`，`browser wait --sel ".record[data-iid='142']"`。`browser text --sel ".record[data-iid='142']"` 含 `未关闭` 和 `阻塞 #126`。
- **撤销。** 运行 `browser reset --url "<portfolio>?project=1001&view=graph"`，`browser wait --role button --name "假如完成 #142" --timeout 15000`，`browser click --role button --name "假如完成 #142"`，`browser wait --role button --name "撤销假设 #142"`。用户选「撤销假设 #142」。运行 `browser click --role button --name "撤销假设 #142"`，再 `browser wait --sel "#mainContent" --text "完成后，#126 解除阻塞"`。`browser count --role button --name "撤销假设 #142"` 返回 `0`。
- **Proof.** 运行 `browser click --role button --name "假如完成 #142"`，`browser wait --sel "#mainContent" --text "推演后"`，`browser snapshot --path graph-star-map/simulated.aria.yml`，`browser screenshot --path graph-star-map/simulated.png`。快照含 `button "撤销假设 #142"` 和 `button "重置全部推演"`。

## Gotchas

- 定位到别的编号后，关系面板切到该事项，「假如完成 #142」按钮消失。要推演 #142，先 `reset`。
- 760 宽时星图是卡片布局，没有 `.star-node` 节点。用可访问名称定位，不要依赖节点 class。
- 摘要 `命中 N / M 条` 随共享筛选变化，推演不改变它。
- 从概览的「推演」进来时，页面已经处于假设完成状态，没有「原始关系」的起点。
- 推演只在本机模拟平台验证。证据里写明线上未验证。
- 列表基线不渲染 #142（它是 #100 的折叠子项）。核对原单要先用搜索框查 `#142`。
