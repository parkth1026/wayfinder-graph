# Graph 首轮入口体验检查

本报告服务于需求访谈，仅覆盖首次进入→项目选择→路径错误恢复→首次同步。不是完整产品验收或旧prototype视觉匹配验收。

## 本轮证据与载体

- 产品：当前工作区 products/graph；HEAD 2ed041b160b578c4786205fe2106ba1e8a9b6d74，但产品当前未跟踪。具体源码摘要见 evidence.json。
- 浏览器：Codex In-app Browser；当前截图1280×720。现有 Browser 无页面，使用新临时页；不是用户实体半屏。
- 数据源：现有 acceptance MockGitLab + fixtures/datasets.json；后端使用原 startBackend harness，固定测试身份 reviewer。没有复制开发者活动数据库或访问真实Issue进行写入。
- 隔离目录：G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-audit-20260908。
- 启动捕获PID：launcher 38176、backend 84620；后端55368、fixture64454端口来自本次运行。测试后仅停止这两个捕获PID，监听端口复查无条目；临时页已关闭。
- 主仓userdata/server-runtime.json不存在；本次是独立产品受控数据源检查，不是AesAgent配对栈。未终止或重启既有用户开发栈。
- 图像均为本次 Browser 原截图，写盘后读回检查，未采用历史截图。

## 步骤1：首次进入 — 引导可达，接入体验不足

![首次进入](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-audit-20260908/01-first-entry.png)

- 正向：明确只读、当前身份与未选项目；存在选择仓库按钮。
- UX：未选项目时仍展示Issue查询/筛选/视图区域；主内容说明后端身份和手填项目，没有可发现的项目候选。
- Accessibility风险：AX中空同步按钮仅暴露syncButton，缺有意义名称；本轮未测屏幕阅读器与完整键盘顺序。

## 步骤2：选择仓库 — 缺关键词发现

![项目选择](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-audit-20260908/02-project-picker.png)

- 正向：使用居中模态，当前身份边界可见，项目地址有标签。
- UX：空常用仓库时唯一接入方式是手填地址；无项目列表发现、关键词搜索或最近访问来源。
- 可见焦点初始在关闭按钮；是否应落在主要搜索控件交给下一版具体交互确认，不能仅凭截图判键盘完全不可用。

## 步骤3：填写相对路径 — FAIL，恢复提示与实现矛盾

![路径错误](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-audit-20260908/03-path-error.png)

- 动作：在项目地址填team/alpha，点击检测访问。
- 结果：拒绝，文案为“地址不是合法 URL；也可直接填 team/project 形式的项目路径”。用户照提示操作仍失败。
- 原因有源码闭合：server/lib/api.mjs:292-298使用new URL失败即抛错；web/app.mjs:1007-1015原样提交。
- 判断：属于需要修复的可观察缺陷，不是要求用户提供更多地址知识。错误信息未设专门live region的风险需完整辅助技术验证。

## 步骤4：填写完整地址并首次同步 — 正常载入，变化提示需重定义

![首次同步](G:/GIT/AI_WorkFlow/aes-agent-manual/.aes-agents/graph-ux-audit-20260908/04-first-sync.png)

- 动作：填受控实例完整项目地址，点击检测访问。
- 正向：弹窗关闭、进入Alpha、读取18条Issue，标题/状态/标签/关系入口可见。
- 观察：首次同步即出现“22项变化待查看 · 当前视图未重排”。这是本轮真实可见状态，不是模拟截图。
- 判断：应区分首次建立基线与用户回来后的外部变化，避免用户刚进入就承担核对变化的任务。最终行为需要写进新对照物，不能把本观察直接当旧契约违规。
- 该状态证明正常接入样例可工作；不证明真实GitLab权限、搜索、网络恢复、首启发行或完整性能。

## 限制与后续候选

- 本轮未检查完整Graph画布、Markdown渲染、评论、复制、刷新恢复、同名仓库、失权、真实半屏、辅助技术、升级或实体Graph.cmd。
- 新CSS与原prototype的区别由facts/style-contract.md提供源码证据；没有将本报告说成两版视觉对照通过。
- 后续完整产品化清单、测试候选池与待问项见context.md。这里只报告已经观察到的路径，其余使用NOT_RUN或静态风险。
