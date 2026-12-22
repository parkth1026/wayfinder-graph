# 验证记录: 桌面打开修订版

- 问题：选账号、加入、切换工作树与错误恢复后，目标是否保持一致？规格是否符合宿主协议？
- 阶段与完成：2-prototype / 3-contract，2026-12-17

## 方法
以 31e7b0d87d878d3db37cd9687f37d64de17c86dc 为代码基线。检查 shared/types.ts、server/lib/api.ts、launcher/launcher.ts 和 Hub。复核本机 Orca 命令帮助与实现。用仓库 Playwright 启动无头 Chromium，仅加载本地原型。核验两种视口和真实点击后的可见状态。

## 结论

- 2026-12-17 的 Chromium 本地复审覆盖 16 个场景，820px 和 1440px 各 38 个状态检查点通过。四幅 SVG 在两个视口未发生页面级横向溢出或文字越出图框。检查选 Bob 保留 17601 与连接 8、切回 Alice 再确认、GitHub #7、工作区无阅读器、取消与恢复等。原型的地址、正文占位、账号和计数均为演示，不证明真实浏览器历史栈、真实项目权限或产品可用。
- shared/types.ts 71–99、hub/lib/manager.ts 372–446 使用 hubVersion、running、autoEnter 和 cached-verified 等原字段。server/lib/api.ts 288–298 的 owner 算法决定使用哪个项目清单。launcher/launcher.ts 1374–1385 与 hub/lib/server.ts 192–197 的同版本复用不能单独证明归属。
- 本机 Orca 的 cli/skills/bundled-skill-guides.js 1111、1115 说明 tab current 有短期路由亲和，必须核对选页与 --expect-url。cli/plugins/authoring/plugin-folder-validation.js 115 返回 contentHash，cli/plugins/plugin-install.js 128 消费 approvalFingerprint。两者不能替换。接口示例中 13 个 JSON 块均可解析，安装与卸载指令通过 PowerShell 语法检查。
- 复审发现异步关闭弹窗时过早读取了过渡页，检查改为等待可见终态。补充按身份保存加入状态与检测按钮焦点。旧版原型及其确认记录保留在包外底本。

## 消耗

只使用本机文件、临时无头浏览器和 PowerShell 语法解析。没有安装插件、操作用户窗口、访问业务平台或使用外部额度。

## 处置

结果已用于行为 1–19 和 AC-001 至 AC-007 的八个验证段（隔离与目标一致性同属 AC-006）。复核脚本、截图、结果和底本在宿主仓库 artifacts 下的 workflow-interview 目录，任务同名目录内 reviews/desktop-v2-1797449989892。这些是过程证据，不作为产品验收输入。
