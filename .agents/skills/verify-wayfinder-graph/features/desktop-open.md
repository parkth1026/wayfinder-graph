# 桌面打开

Hub 保留要打开的项目和事项。用户可选同域账号，也可清除目标。未加入的项目先显示确认框。

## Sub-features

- `open-target` 轮询后保留目标，只允许选择同域连接。
- `open-clear` 清除目标后留在 Hub。
- `open-path` 从账号卡片或连接内链接打开项目和事项。
- `open-decline` 拒绝加入后返回项目列表。

## How to get to it (user POV)

- 在含 `wayfinder.cmd` 的 Windows 构建中，用户用 `wayfinder.cmd open` 打开仓库或事项。也可从 Orca 状态栏或命令面板进入。
- 在 Hub 选择账号或选「清除目标」。连接页也接受 `?project=owner/repo`。项目未加入时可选「暂不加入」、按 Esc 或选「加入并打开」。

## Driving it with wf-verify browser

Preconditions:

- 按[索引](./README.md)启动本轮默认只读实例。使用 `doctor` 的 `<hub>` 和 `<portfolio>`，两个地址均以 `/` 结尾。下文只验证浏览器入口。
- **读取本轮主机。** 运行 `browser reset --url "<portfolio>"`。运行 `browser read --expr "fetch('/api/hub/connections').then(r=>r.json()).then(x=>x.connections.filter(c=>c.connectionId==='u2-gh-binding'&&!c.directOnly).map(c=>encodeURIComponent(c.host)))"`。用返回数组中唯一的值替换下文的 `<host>`。该值应为 `127.0.0.1%3A` 加本轮模拟平台端口。无匹配时停止。不要填 Hub 端口或平台公网域名。
- **保留目标。** 运行 `browser reset --url "<hub>?openHost=<host>&openProject=parkth1026%2Fparking-agents&openIssue=142&openView=graph"`。运行 `browser wait --sel "#cards [data-act=pick][data-id=u2-gh-binding]"`。运行 `browser text --sel "#targetHost"` 和 `browser text --sel "#targetRef"`，核对解码后的主机和 `parkth1026/parking-agents #142`。
- **核对轮询。** Hub 每 4 秒刷新连接。保持页面不动，运行 `browser wait --expr "performance.getEntriesByName(location.origin+'/api/hub/connections').filter(r=>r.responseStatus===200).length>=2" --timeout 12000`。运行 `browser read --expr "performance.getEntriesByName(location.origin+'/api/hub/connections').map(r=>[r.startTime,r.responseEnd,r.responseStatus])"`，记录首载与后续成功回执。再次运行 `browser text --sel "#targetRef"` 并运行 `browser url`，目标和查询参数保持不变。运行 `browser count --sel "#cards [data-act=pick]"` 和 `browser count --sel "#otherCards [data-act=pick]"`，分别为 1 和 0。
- **清除目标。** 运行 `browser click --sel "#clearTarget"`、`browser wait --sel "#targetBanner" --state hidden` 和 `browser wait --sel "#cards [data-card=u2-gh-binding]"`。运行 `browser url`，返回 `<hub>`。运行 `browser count --sel "[data-act=pick]"`，返回 0。
- **选择账号。** 重做「保留目标」。运行 `browser click --sel "#cards [data-act=pick][data-id=u2-gh-binding]"` 和 `browser wait --sel "#reader[open] #readerTitle" --text "#142"`。运行 `browser url`，连接为 `<portfolio>`，项目为 `1001`。运行 `browser text --sel "#readerTitle"`，核对标题包含[事项阅读器](./issue-reader.md)中的 `#142`。
- **直接打开。** 运行 `browser reset --url "<portfolio>?project=parkth1026%2Fparking-agents&view=graph&issue=142"`。运行 `browser wait --sel "#reader[open] #readerTitle" --text "#142"` 和 `browser url`。项目路径应转为 `project=1001`。
- **拒绝加入。** 运行 `browser reset --url "<portfolio>?project=octo-org%2Fside-repo&view=graph"`。这是桌面测试登记的项目路径，本轮连接未加入。运行 `browser wait --sel "#joinDialog[open] #joinDetail" --text "octo-org/side-repo"` 和 `browser read --expr "document.activeElement.id"`，焦点为 `joinCancel`。运行 `browser count --sel "#joinDialog[open] #joinConfirm"`，返回 1。不要点击确认。运行 `browser click --sel "#joinCancel"`、`browser wait --sel "#joinDialog" --state hidden` 和 `browser url`，地址恢复为 `<portfolio>`。重新打开同一链接，用 `browser press --key Escape` 代替点击，核对相同结果。
- **Proof.** 每段操作后运行 `browser snapshot --path desktop-open/<step>.aria.yml` 和 `browser screenshot --path desktop-open/<step>.png`。把 `<step>` 换成唯一动作名。拒绝前后分别运行 `browser read --expr "fetch('./api/projects').then(r=>r.json()).then(x=>x.projects.map(p=>p.id))"`，项目 ID 均为 1001、1002。记录地址、轮询回执、标题、焦点和清单。清单不变不能证明零请求。

## Gotchas

- 本轮只有一个 GitHub 连接。固定连接禁止检测和登记。不要把 `--test-writes` 当作增加账号或项目的入口。不要向浏览器控制器传入其他实例的地址。
- 双账号选择、首次登记、确认加入和取消时的零加入请求见 `acceptance/desktop-open-e2e.test.mjs`。迟到回执与身份归属见 `acceptance/desktop-open-target-consistency.test.mjs`。这些用例使用独立模拟平台和命令输出的地址。执行条件见[技能范围](../SKILL.md)。未执行的路径单列为未验证。
