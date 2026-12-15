# Issue 阅读器

阅读器在一个对话框里连续读 Issue：正文与 Markdown 切换、沿父项 / 阻塞 / 下游跳转、复制交接、专注阅读、本地备注。目标可以锁定，跳转后仍能返回。

## Sub-features

- `reader-open` 深链接 `<portfolio>?project=1001&issue=142` 打开 #142 的阅读器。
- `reader-graph` 从星图的「查看原文」打开 #142。
- `reader-tabs` 页签：正文、Markdown、关系依据、讨论 1、备注与操作。Markdown 显示原始源码。
- `reader-copy` 「复制交接」写入剪贴板，文本含 `#142 blocks #126`。
- `reader-focus` 「专注阅读」隐藏关系面板，按钮变为「退出专注」。
- `reader-jump` 沿「阻塞 #126」跳到 #126，顶部显示「交接已锁定 parking-agents #142」。
- `reader-back` 「返回」回到 #142。
- `reader-memo` 「本地备注」保存到本机，重新加载后仍在。
- `reader-return` 「返回列表」关闭阅读器，回到事项列表。

## How to get to it (user POV)

- URL 深链接 `<portfolio>?project=1001&issue=142`。
- 事项列表里点某一行的标题（[事项列表与筛选](./billboard-filters.md) 的 `list-row-open`）。
- 工作概览里点事项卡片（[工作概览](./portfolio-overview.md) 的 `overview-open-issue`）。
- 星图里点「查看原文 …」按钮。

## Driving it with wf-verify browser

Preconditions:

- `doctor` 返回 `ok: true`，`browser start` 已执行。
- 当前项目 1001（parking-agents）。#142 阻塞 #126，是 #100 的子项。

- **从星图进入。** 运行 `browser reset --url "<portfolio>?project=1001&view=graph"`，`browser wait --role button --name "假如完成 #142" --timeout 15000`，`browser click --role button --name "查看原文 parkth1026/parking-agents #142" --partial --nth 0`，`browser wait --sel "#reader[open] #readerTitle" --text "#142"`。列表和概览的入口分别执行上面链接的两条路径。
- **打开。** 运行 `browser reset --url "<portfolio>?project=1001&issue=142"`，再 `browser wait --sel "#reader[open] #readerTitle" --text "#142"`。`browser text --sel "#readerProject"` 返回 `parking-agents`。
- **页签。** `browser text --sel "#readerTabs [role=tab]" --all` 返回 `正文`、`Markdown`、`关系依据`、`讨论 1`、`备注与操作`。
- **复制交接。** 用户选「复制交接」。运行 `browser click --sel "#readerCopy"`，再 `browser wait --expr "window.__copied && window.__copied.includes('#142 blocks #126')"`。返回 `value: true`。`browser read --expr "window.__copied"` 是交接全文。
- **Markdown 与正文。** 用户选「Markdown」页签。运行 `browser click --role tab --name "Markdown"`，再 `browser wait --sel ".md-raw"`。用户选「正文」。运行 `browser click --role tab --name "正文"`，再 `browser wait --sel "#readerBody article"`。
- **专注阅读。** 用户选「专注阅读」。运行 `browser click --role button --name "专注阅读"`，再 `browser wait --role button --name "退出专注"`。用户选「退出专注」。运行 `browser click --role button --name "退出专注"`，再 `browser wait --role button --name "专注阅读"`。
- **沿阻塞跳转。** 用户在「事项关系」里选「阻塞 #126」。运行 `browser click --role button --name "阻塞 #126" --partial --nth 0`，再 `browser wait --sel "#readerTitle" --text "#126"`。`browser text --sel "#readerLock"` 返回两行：`交接已锁定 parking-agents #142` 和 `切换至 parking-agents #126`。
- **返回。** 用户选「返回」。运行 `browser click --sel "#readerBack"`，再 `browser wait --sel "#readerTitle" --text "#142"`。
- **本地备注。** 用户选「备注与操作」，在「本地备注」输入文字。运行 `browser click --sel "[data-reader-tab=actions]"`，`browser fill --role textbox --name "本地备注" --value "verify note"`，`browser reload`，`browser wait --sel "#reader[open]"`，`browser click --sel "[data-reader-tab=actions]"`。`browser input --role textbox --name "本地备注"` 返回 `value: "verify note"`。
- **返回列表。** 用户选「返回列表」。运行 `browser click --sel "#readerReturnList"`，`browser wait --sel "#reader" --state hidden`。`browser count --sel ".record"` ≥ `1`。
- **Proof.** 运行 `browser goto --url "<portfolio>?project=1001&issue=142"`，`browser wait --sel "#reader[open] #readerTitle" --text "#142"`，`browser snapshot --path issue-reader/reader-142.aria.yml`，`browser screenshot --path issue-reader/reader-142.png`。快照含 `dialog "… #142"`、`navigation "事项关系"` 和 `tablist "阅读器视图"`。

## Gotchas

- 标题先显示「正在读取…」，再换成真实标题。用 `wait --sel "#readerTitle" --text "#142"` 等文本，不要用固定等待。
- 阅读器是模态对话框。打开时列表不可点。先选「返回列表」或按 Esc。
- 无头 Chromium 的系统剪贴板不稳定。会话把 `navigator.clipboard.writeText` 的真实写入镜像到 `window.__copied`。用 `read --expr "window.__copied"` 取证。
- 本地备注存在浏览器的工作区存储里。`reset` 会清掉它。备注持久化的证明用 `reload`。
- 「返回列表」后，列表的范围可能变成全部仓库（摘要 104）。这是返回路径的状态，不是基线。
- 关系面板的按钮名含完整标题，很长。用 `--partial` 加编号前缀定位，例如 `阻塞 #126`。
