# 新建 Issue

「＋ 新建」在当前项目创建 Issue。默认连接只保存草稿。开启写入后可提交创建请求。平台在提交时检查权限。

## Sub-features

- `create-open` 底栏「＋ 新建」打开「新建 Issue」对话框。目标显示 `parkth1026/parking-agents · parkth1026`。
- `create-policy-disabled` 默认启动（未开写入）：提示「此连接仅保存草稿。远端写入默认关闭。」，「立即创建」不可用。
- `create-policy-isolated` `--test-writes` 启动：首次提示「提交时由平台检查写入权限。 仅创建标题与正文。请在平台原页设置标签与父单。」，「立即创建」可用。
- `create-draft` 「存为离线草稿」后提示「已保存本地草稿，未提交到平台。」，草稿列表出现「载入草稿 · <标题>」。
- `create-submit-isolated` `--test-writes` 下「立即创建」→「远端已确认创建 #9001」，对话框关闭，列表出现 #9001。

## How to get to it (user POV)

- 任意连接页底栏的「＋ 新建」按钮。

## Driving it with wf-verify browser

Preconditions:

- `create-policy-disabled` 和 `create-draft`：默认 `launch`。
- `create-policy-isolated` 和 `create-submit-isolated`：`launch --test-writes`，`doctor` 输出 `writes: true`。写入只到临时的模拟上游。
- 当前项目 1001（parking-agents）。

- **打开对话框。** 运行 `browser reset --url "<portfolio>?project=1001&view=billboard"`，`browser wait --sel ".record"`，`browser click --sel "#newIssueButton"`，`browser wait --sel "#createIssueDialog[open]"`，`browser wait --expr "!document.querySelector('#createIssuePolicy').textContent.includes('正在')"`。`browser text --sel "#createIssueTarget"` 返回 `parkth1026/parking-agents · parkth1026`。
- **对话框取证。** 在两种实例中分别运行 `browser snapshot --path create-issue/dialog.aria.yml` 和 `browser screenshot --path create-issue/dialog.png`。快照含 `dialog "新建 Issue"`。
- **禁写策略。** `browser text --sel "#createIssuePolicy"` 含 `此连接仅保存草稿。远端写入默认关闭。`。`browser read --expr "document.querySelector('#submitCreateIssue').disabled"` 返回 `value: true`。
- **开写策略。** 在全新 `--test-writes` 实例里，运行 `browser wait --sel "#createIssuePolicy" --text "提交时由平台检查写入权限"`。再运行 `browser text --sel "#createIssuePolicy"`，返回 `提交时由平台检查写入权限。 仅创建标题与正文。请在平台原页设置标签与父单。`。字段提示不能证明已有写入权限。运行 `browser read --expr "document.querySelector('#submitCreateIssue').disabled"` 返回 `value: false`。
- **离线草稿。** 用户输入标题，选「存为离线草稿」。运行 `browser fill --sel "#createIssueTitleInput" --value "verify create title"`，`browser click --sel "#saveCreateIssueDraft"`，`browser wait --sel "#createIssueFeedback" --text "已保存本地草稿"`，`browser wait --sel "#createDraftList" --text "载入草稿 · verify create title"`。
- **立即创建（`--test-writes`）。** 在全新开写实例中填写标题和正文，选「立即创建」。运行 `browser fill --sel "#createIssueTitleInput" --value "verify create title"`，`browser fill --sel "#createIssueBodyInput" --value "created by verify-wayfinder-graph"`，`browser click --sel "#submitCreateIssue"`，`browser wait --expr "document.querySelector('#createIssueFeedback').textContent.includes('远端已确认创建')"`，`browser wait --sel "#createIssueDialog" --state hidden`。
- **读回（第二视图）。** 运行 `browser fill --sel "#query" --value "verify create title"`，`browser wait --sel ".record[data-iid='9001']"`。`browser text --sel ".record[data-iid='9001']"` 含 `verify create title`。`browser read --expr "fetch('./api/v2/projects/1001/issues/9001').then(r => r.json()).then(j => j.data.issue.title + ' / ' + j.data.issue.status)"` 返回 `verify create title / open`。
- **Proof.** 禁写实例存为草稿后运行 `browser snapshot --path create-issue/draft.aria.yml` 和 `browser screenshot --path create-issue/draft.png`。快照含「载入草稿 · verify create title」。开写实例创建后运行 `browser snapshot --path create-issue/created.aria.yml` 和 `browser screenshot --path create-issue/created.png`。快照含 `#9001`。

## Gotchas

- `#9001` 是模拟上游的起始编号，只在一次 `launch --test-writes` 里的第一次创建成立。第二次是 `#9002`。
- 禁写实例里「立即创建」是 disabled。`click` 会等到超时。先读 `disabled`，再决定点不点。
- 切换写入策略时先停止原实例，再启动新实例。离线草稿不会跨实例保留。
- 写入只到临时模拟上游，`stop` 后消失。不要对真实平台或用户用启动器打开的实例做这条配方。
- 平台策略文字先显示「正在核对写入权限…」。先等它稳定，再断言。
- 本配方只覆盖顺利路径（一次 201 加一次读回）。响应丢失、崩溃、403 后重交由 [`verify-remote-write-once`](../../verify-remote-write-once/SKILL.md) 穷举；改了写路径代码就跑它。
