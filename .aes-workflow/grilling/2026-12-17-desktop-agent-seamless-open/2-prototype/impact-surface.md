# 七维影响面扫描: 2026-12-17-desktop-agent-seamless-open

> 判据：改完之后，这个程序在哪些地方跑起来不一样了？每一处不一样，谁会看见、谁会受影响？

| 影响面 | 判定 | 具体差异 | 谁会看见 / 受影响 | 对应对照物 |
| --- | --- | --- | --- | --- |
| 用户可见界面 | **有** | 1) Orca 底部状态栏新增 `Wayfinder` 按钮与目标消歧、失败后重试（配命令面板 3 项命令，不默认绑定全局快捷键）；2) Hub 首屏（`hub/web/index.html`）新增「带深链目标的连接选择/添加引导态」（按目标 `host` 归组过滤卡片并禁用盲目 `autoEnter`，点选后继续直达目标）；3) SPA（`web-src/`）对标准深链 `?project=<owner/repo>` 未收录项目新增原生 `<dialog>`「加入并打开」确认弹窗（替代静默清空路由）。 | 日常在 Orca 点击状态栏按钮或命令面板、首次打开未收录仓库深链、或同平台多账号切换的用户 | `mock.html` |
| 可观察行为 | **有** | 新增 URL / Git remote 规范化解析、Hub 冷启动与 `runtime/hub.json` 真实端口发现、同 host 本地身份清单 连接优选、`stopped` 连接经 `POST /api/hub/connections/start` 自动唤醒、Orca 右侧内嵌浏览器原页接管与同 worktree 单标签页复用、PR/MR 显式拦截报错、无尾斜杠 `/c/{id}?...` `301` 保留查询串。 | 通过 Orca 插件、终端 CLI 或 Agent 调用打开 Wayfinder Graph 的用户与自动化测试 | `behavior.md` |
| 可运行输出 | **有** | 新增无阻塞命令 `wayfinder open [target]` 与 `wayfinder setup orca [--uninstall]` 的终端标准输出、错误提示与退出码（`0` 成功 / `1` 运行或业务阻断 / `2` 参数或用法错误）。 | 终端用户、Agent 工具调用与 Orca 插件 worker | `example-run.md` |
| 对外接口报文 | **有** | 1) 新增 `wayfinder open --json` 与 `wayfinder setup orca --json` 的机器可读输出报文；2) `GET /api/hub/connections` 的 `HubConnectionCard` 扩展纯本地读取的 `localProjects: Array<{ id: number; path: string }>` 摘要字段（严守 `C4` 零上游不变量）；3) Hub 首屏查询参数契约 `?openHost=&openProject=&openIssue=&openView=`。 | Orca 插件 worker、`--json` 调用脚本及 `hub/web/hub.js` | `api-mock.md` |
| 用户配置 | **有** | 1) 新增 `launcher/wayfinder.ts` CLI 子命令与参数（`open`、`setup orca`、`--cwd`、`--remote`、`--target`、`--new-tab`、`--data-root`、`--json`）；2) 绿色发行包 `release/build.mjs` 新增无末尾 `pause` 的 `wayfinder.cmd`；3) 新增仓内插件配置 `integrations/orca-wayfinder/orca-plugin.json`（不设默认 `keybindings`，含可选 `wayfinderCliPath` 设置项）。 | 命令行调用方、绿色发行包用户、Orca 插件使用者 | `behavior.md`（配置差异节） |
| 历史兼容性 | **有** | 既有 `launcher/launcher.ts` 无子命令参数（`--open`/`--no-open`/`--pick`/`--candidate`/`--verify`/`--diagnose`/`--list`）、双击入口 `WayfinderGraph.cmd`、`WayfinderGraph-Backend.cmd`、`Stop-WayfinderGraph.cmd`、数字 ID 深链 `?project=<id>&view=graph&issue=<iid>`、旧 `?dataset=live` 深链、Hub `originOk()` 与全部 `GET` 纯只读零副作用不变量必须保持不变。 | 现有桌面双击用户、`acceptance/` 全部 23 个回归套件及仓内验证技能 | `behavior.md`（不变清单节） |
| 架构与依赖 | **有** | 新增共享解析编排模块 `launcher/open-resolver.ts` 与无阻塞入口 `launcher/wayfinder.ts`，新增仓内独立插件目录 `integrations/orca-wayfinder/`（只向启动层传意图，由启动层调用 Orca CLI，核心包 `server/`、`hub/`、`web-src/` 零反向依赖 Orca）；`hub/lib/manager.ts` 增加本地身份清单 只读摘要提取。 | 仓库模块边界、`tsconfig.typecheck.json`、`release/build.mjs` 打包清单 | `diagram.html` |

V2 复审补充：不确定页面保留原页，数据根与身份双重隔离。安装权限由宿主发起确认。行为 13–19 覆盖并发和恢复。
