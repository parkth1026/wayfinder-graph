# 事项列表与筛选

事项列表（Billboard）按树形展示一个项目的 Issue。用户用状态段、搜索框和高级筛选缩小范围，再从某一行打开阅读器。

## Sub-features

- `list-open` 打开项目 1001 的未关闭事项：摘要 `47 / 101 项`，15 行。
- `list-status` 状态段切到「已关闭」→ `54 / 101 项`，切到「全部」→ `101 / 101 项`。
- `list-search` 搜索框输入 `lease` → `8 / 101 项`，8 行。
- `list-clear` 「清除筛选」回到 `47 / 101 项`，搜索框为空。
- `list-advanced` 「筛选」打开高级筛选；排序选「编号升序」后第一行是 #11。
- `list-row-open` 点行标题打开阅读器。
- `list-shortcuts` `/` 聚焦搜索框；`Ctrl K` 打开快捷操作。
- `list-navigate` 从概览进入全部仓库的事项列表，搜索 `lease` 命中 9 / 104 条。

## How to get to it (user POV)

- 导航里的「事项」。
- URL `<portfolio>?project=1001&view=billboard`。

## Driving it with wf-verify browser

Preconditions:

- `doctor` 返回 `ok: true`，`browser start` 已执行。
- 当前项目 1001（parking-agents），默认筛选是「未关闭」。

- **打开列表。** 运行 `browser reset --url "<portfolio>?project=1001&view=billboard"`，再 `browser wait --sel ".record"`。`browser text --sel "#resultSummary"` 返回 `47 / 101 项`。`browser count --sel ".record"` 返回 `15`。
- **状态筛选。** 用户选「已关闭」。运行 `browser click --sel "[data-filter-status=closed]"`，再 `browser wait --sel "#resultSummary" --text "54 / 101"`。`browser count --sel ".record"` 返回 `42`。用户选「全部」。运行 `browser click --sel "[data-filter-status=all]"`，再 `browser wait --sel "#resultSummary" --text "101 / 101"`。
- **搜索。** 运行 `browser click --sel "[data-filter-status=open]"`，再 `browser wait --sel "#resultSummary" --text "47 / 101"`。用户在「查找 Issue」输入 `lease`。运行 `browser fill --sel "#query" --value "lease"`，再 `browser wait --sel "#resultSummary" --text "8 / 101"`。`browser count --sel ".record"` 返回 `8`。
- **清除。** 用户选「清除筛选」。运行 `browser click --sel "#clearFiltersBtn"`，再 `browser wait --sel "#resultSummary" --text "47 / 101"`。`browser read --expr "document.querySelector('#query').value"` 返回空字符串。
- **高级筛选。** 用户选「筛选」，排序选「编号升序」，再选「应用筛选」。运行 `browser click --sel "#filtersButton"`，`browser wait --sel "#filtersDialog[open]"`，`browser select --sel "#fSort" --value id`，`browser click --sel "#applyFilters"`。`browser attr --sel ".record-open-btn" --nth 0 --attr aria-label` 以 `#11 ` 开头。
- **从行打开阅读器。** 用户点第一行的标题。运行 `browser click --sel ".record-open-btn" --nth 0`，再 `browser wait --sel "#reader[open] #readerTitle" --text "#11"`。运行 `browser press --key Escape`，再 `browser wait --sel "#reader" --state hidden`。
- **快捷键。** 用户按 `/`。运行 `browser press --key "/"`，再 `browser read --expr "document.activeElement.id"`。返回 `query`。用户按 `Ctrl K`。运行 `browser press --key "Control+k"`，再 `browser wait --sel "#quickActions[open]"`。运行 `browser press --key Escape`，再 `browser wait --sel "#quickActions" --state hidden`。
- **从导航进入。** 用户在概览里选导航的「事项」。运行 `browser goto --url "<portfolio>"`，`browser wait --role heading --name "工作概览"`，`browser click --role button --name "事项"`，再 `browser wait --sel ".record"`。`browser read --expr "document.body.dataset.section + '/' + document.body.dataset.view"` 返回 `project/billboard`。
- **全部仓库搜索。** 运行 `browser fill --sel "#query" --value "lease"`，再运行 `browser wait --sel "#resultSummary" --text "9 / 104"`。运行 `browser snapshot --path billboard-filters/all.aria.yml` 和 `browser screenshot --path billboard-filters/all.png`。快照同时含「全部仓库」和「命中 9 / 104 条」。
- **Proof.** 回到项目 1001。运行 `browser reset --url "<portfolio>?project=1001&view=billboard"`，`browser wait --sel "#resultSummary" --text "47 / 101"`，`browser fill --sel "#query" --value "lease"`，`browser wait --sel "#resultSummary" --text "8 / 101"`，`browser snapshot --path billboard-filters/search.aria.yml`，`browser screenshot --path billboard-filters/search.png`。快照含 `searchbox "查找 Issue"`；`browser count --sel ".record"` 返回 `8`。

## Gotchas

- 摘要有两种格式：事项列表基线是 `N / M 项`；星图和从概览进入的全部仓库范围是 `命中 N / M 条`。断言数字，不断言前缀。
- 行数不等于命中数：列表是树，子项折叠。`count --sel ".record"` 数的是已渲染的行。
- 筛选和排序会存进工作区存储。同一 URL 的 `goto` 不会恢复默认，每条配方先 `reset`。
- 「清除筛选」也重置排序。
- 从阅读器选「返回列表」后，范围可能变成全部仓库（104）。这是返回路径的状态，不是基线。
- 导航按钮有两个副本：侧栏一个、顶部导航一个。760 宽时侧栏那个不可见。用 `--role button --name "事项"` 定位，不要用 `button[data-view=…]` 的 CSS 选择器。
