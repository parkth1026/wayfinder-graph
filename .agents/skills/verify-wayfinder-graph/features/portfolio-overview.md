# 工作概览

工作概览让负责人在一个页面看到多个仓库的进展：未关闭数、目标、受阻、待决策、AI 可接手，比较「先完成哪一项？」的影响，并从这里进入事项或推演。

## Sub-features

- `overview-open` 从 Hub 连接页进入 GitHub 连接的工作概览。
- `overview-counts` 显示计数按钮：未关闭 50 / 104、目标 12、受阻 7、待决策 6、AI 可接手 8。
- `overview-impact` 「先完成哪一项？」表列出可推进的上游，每行有「明细」和「推演」。
- `overview-details` 「明细」打开假设完成对话框，列出新增可开工、解除前置和仍受阻的事项。
- `overview-tabs` 「待决策」/「AI 可接手」页签切换下方列表。
- `overview-open-issue` 点事项卡片打开阅读器。
- `overview-navigate` 从其他视图的导航回到概览。
- `overview-simulate` 「推演」进入星图的推演模式，由 [项目星图与推演](./graph-star-map.md) 验证。

## How to get to it (user POV)

- 启动器打开的 Hub 页 `<hub>`：在 GitHub 卡片上选「进入」。
- 直接打开 `<portfolio>`。
- 在任意视图选导航里的「概览」。

## Driving it with wf-verify browser

Preconditions:

- `doctor` 返回 `ok: true`，`browser start` 已执行。
- 当前连接是 GitHub。概览只显示它的 2 个仓库。

- **从 Hub 进入。** 用户在 Hub 页的 GitHub 卡片上选「进入」。运行 `browser reset --url "<hub>"`，再 `browser wait --sel "[data-card]"`。运行 `browser text --sel "#cards"`：含 `GitHub · 运行中` 和 `GitLab · 运行中`。运行 `browser click --role button --name "进入" --nth 0`，再 `browser wait --role heading --name "工作概览"`。`browser url` 返回 `<portfolio>`。
- **直接进入。** 运行 `browser reset --url "<portfolio>"`，再运行 `browser wait --role heading --name "工作概览"`。页面显示工作概览。
- **读取计数。** 运行 `browser wait --role button --name "未关闭 50 / 104"` 、`browser wait --role button --name "目标 12"` 和 `browser wait --role button --name "受阻 7"`。各返回 `count: 1`。
- **切换页签。** 用户选「AI 可接手 8」页签。运行 `browser click --role tab --name "AI 可接手 8"`，再 `browser attr --role tab --name "AI 可接手 8" --attr aria-selected`。返回 `value: "true"`。
- **打开明细。** 用户在影响表第一行选「明细」。运行 `browser click --role button --name "明细" --nth 0`，再 `browser wait --sel "#workDialog[open]"`。运行 `browser text --sel "#workDialog"`：以 `parking-agents #142 · 假设完成` 开头，含 `新增可开工 0`。运行 `browser press --key Escape`，再 `browser wait --sel "#workDialog" --state hidden`。
- **从卡片打开事项。** 用户选 #142 的标题卡片。运行 `browser click --role button --name "aes-worktree-board: 通用出站队列与 close/GitHub 解耦（入队 → flush → abandoned → 签收） parking-agents #142"`，再 `browser wait --sel "#reader[open] #readerTitle" --text "#142"`。阅读器的后续步骤见 [Issue 阅读器](./issue-reader.md)。运行 `browser press --key Escape`，再 `browser wait --sel "#reader" --state hidden`。
- **从导航回到概览。** 用户在事项列表里选导航的「概览」。运行 `browser goto --url "<portfolio>?project=1001&view=billboard"`，`browser wait --sel ".record"`，`browser click --role button --name "概览"`，再 `browser wait --role heading --name "工作概览"`。
- **进入推演。** 用户在影响表第一行选「推演」。运行 `browser click --role button --name "推演" --nth 0`，再 `browser wait --sel "#mainContent" --text "推演后"`。`browser url` 为 `<portfolio>?project=1001&view=graph`。
- **Proof.** 运行 `browser goto --url "<portfolio>"`，`browser wait --role button --name "未关闭 50 / 104"`，`browser snapshot --path portfolio-overview/overview.aria.yml`，`browser screenshot --path portfolio-overview/overview.png`。快照含 `heading "工作概览"` 和 `table "完成后的影响对比"`。

## Gotchas

- `<portfolio>?project=1001` 打开的也是概览，不是事项列表。列表要 `view=billboard` 或选「事项」。
- 计数（50 / 104、12、7、6、8）来自冻结 fixture。`doctor` 的 `productVersion` 或 fixture 登记变化后，先核对数字再改本文件。
- 概览只显示当前连接的仓库。Hub 里的 GitLab 连接不会自动出现。
- 阅读器和明细都是模态对话框，打开时页面其余部分不可交互。先按 Esc 关闭，再点概览控件。
- 影响表里的「推演」跳到星图并直接假设完成该行事项。它不是只读导航。
- 私有 GitLab fixture 不在本机时，`launch` 输出 `gitlabScope: "synthetic"`。GitHub 概览的数字不受影响。
