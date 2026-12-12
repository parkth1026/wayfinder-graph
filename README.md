# wayfinder-graph — Windows 本机 GitLab/GitHub Issue 关系工具

独立仓库：不依赖 aes-agent 的 apps/packages、不属于任何 pnpm workspace、运行时零 npm 依赖。
在一个本机后端里绑定一个平台实例（GitLab 自建实例或 github.com）与一套本机认证，多窗口跨项目
查找 Issue、理解归属与阻塞、连续阅读正文讨论、复制明确目标的 prompt。后端只监听 127.0.0.1。

## 体验产品

1. 运行 `npm run build:web`，然后用 Node 24 运行 `node scripts/review-product.mjs`。
2. 在浏览器打开命令输出的 GitHub 或 GitLab 地址。两个项目都使用隔离数据。按 `Ctrl+K` 查找 `#141`，切到 Graph 核对路径。
3. 默认只保存本地草稿。加 `--test-writes` 可在临时上游演练新建和评论。按 Ctrl+C 结束。请勿对外分享本机私有归档或截图。

常规后端默认关闭远端写入。仅在获授权的测试环境中为后端进程设置 `WAYFINDER_REMOTE_WRITES=1` 可试用普通新建和评论。后端核对身份、平台回执和回读结果。未决时请核对原平台，避免重发。编辑、删除和关系写入未开放。真实平台验证见[验收边界](docs/product/2026-12-13-wayfinder-90.md)。

## 身份与数据位置（一次定死）

| 标识符                       | 值                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| 产品名 / package.json `name` | `wayfinder-graph`                                                                             |
| 数据根                       | `%LOCALAPPDATA%\AES\wayfinder-graph\`（不随发行包走，换版本不清零）                           |
| 身份子目录                   | `identities\{platform}-{host}-{identityId}\`（键是已验证身份 id；同一人多凭据槽共享一份缓存） |
| `backendId` 前缀             | `wayfinder-graph-`                                                                            |
| HTTP User-Agent              | `wayfinder-graph/{version}`（全部上游请求路径）                                               |
| 发行包 / ZIP                 | `wayfinder-graph-windows` / `wayfinder-graph-windows-x64.zip`                                 |
| 双击入口                     | `WayfinderGraph.cmd` / `Stop-WayfinderGraph.cmd` / `WayfinderGraph-Backend.cmd`               |
| 版本号唯一源                 | `package.json`（MANIFEST 与 /api/diagnostics 与之逐字一致）                                   |
| 日志                         | `%LOCALAPPDATA%\AES\wayfinder-graph\logs\backend-YYYY-MM-DD.log`（按天滚动、token 脱敏）      |

## 结构

- `server/` — TypeScript 后端（node 24 type stripping 直接运行，无需构建；运行时零依赖）：
  一后端 = 一平台实例 + 一套本机认证 + 一个数据目录。
  - `lib/credentials.ts` + `wincred.ps1` — Windows 原生凭据（`glab:<实例>:token:<账号>`、`gh:github.com:<账号>`）
  - `lib/outlet.ts` + `lib/gateway.ts` — 上游收口：条件请求（ETag 键排除每轮变动参数）、令牌桶（落盘跨重启）、
    并发上限、Retry-After 下限
  - `lib/scheduler.ts` — 后端调度（退避阶梯、SSE 消费者追踪、no-consumer idle）
  - `lib/logger.ts` / `lib/diagnose.ts` — 滚动日志（脱敏）与一键诊断包
- `shared/types.ts` — 前后端单一类型源
- `web-src/` — TypeScript 前端源；`web/` — 预构建产物（`npm run build:web`）
- `launcher/` — 启动器：默认复用上次身份（G3），`--pick` 选择器，`--import-from` 旧包配置导入，`--diagnose` 诊断包
- `acceptance/` — 验收（确定性双平台 mock + Playwright 真实浏览器）；`lib/fs-audit.mjs` 是独立写盘审计预加载，
  只在验收里经 `node --import` 挂上，不进产品
- `fixtures/` — [统一测试数据入口与规范](fixtures/README.md)：规范化 Issue 数据及受控平台 API/容量工厂；开发、回归、功能和界面测试共用
- `release/` — Windows 发行包构建（内置 node.exe v24）
- `.aes-workflow/grilling/` — 设计记录（访谈、原型、契约）。2026-11-27 产品自 aes-agent 的 `products/graph`
  拆出为独立仓库时一并带入；其中两份冻结尺子在「验收」一节调用
- `docs/uiux/design/graph-prototype/server/data/` — `release` 套件的 `mock-isolation` 用例锁定的三个原型
  数据集；原型本体仍在 aes-agent 仓库

## 运行（开发）

```bash
npm run test:fixtures      # 规范化 Issue fixtures 的公开数据门禁（离线）
npm run test:fixtures:full # 加本机 GitLab 归档；缺失则失败
npm run typecheck          # 前后端全部 TS 类型检查
npm run build:web          # 前端预构建
node server/index.ts --data-dir <dir> [--port N] [--init-glab-native <url>|--init-github]
node launcher/launcher.ts  # 默认数据根 %LOCALAPPDATA%\AES\wayfinder-graph
```

## 使用要点

- 双击 `WayfinderGraph.cmd`（它把后面的参数原样转发给启动器）：默认直接复用上次身份，不枚举凭据、
  不打 `/user`，身份交给后端验证；从双击到交出 URL ≤300ms，后端 health 就绪 ≤2.5s。
  上次身份失效时说明是哪个身份失效、给出外部处置命令，并回落到选择器，不静默换身份。
- 启动器优先沿用该身份上次的端口，窗口地址稳定。浏览器装有离线壳（Service Worker）并按身份缓存首屏快照：
  后端没跑或还没就绪时，窗口先显示「离线数据 · 正在连接」的快照，后端就绪后自动更新。
- 首屏状态：骨架 → 连接中 → 超过 2.5s 转超时 → 15s 转失败（带日志位置与 `--diagnose` 命令，仍在后台重试）；
  接上早已在跑的后端且有快照时直接就绪，并提示没有重演首次同步。
- 顶部「切换连接…」列出本机登记的连接（平台 + 实例 + 身份），在跑的可本窗口切换或新窗口打开；
  未启动的连接用 `WayfinderGraph.cmd --pick`。选择器只重新验证选中的那一个槽。
- 升级：覆盖解压自动迁移旧 `data\` 配置；解压到新目录用 `--import-from <旧包路径>`；缓存不迁移自动重拉。
  同身份上跑着其他版本或其他包的后端时请求让位（≤3s），不响应报 PID 与端口，不强杀；
  从旧包导入的登记只留档（`backends.json` 的 `legacyBackends`），不参与复用或接管。
- 同步：窗口经 SSE 订阅，后端按 15s→300s 退避阶梯轮询；列表只有第 1 页带条件请求，空闲轮 304 以 1 次请求收工；
  删除用 X-Total 计数对账，兜底轮第 1 页 304 且总数一致时 1 次请求收工，否则无条件枚举全部页对账。
  自动轮按项目核算最近一小时的上游请求，预计超过 60 次时顺延；手动刷新不受顺延。
  限流（429，或 GitHub 带限流头的 403）的 Retry-After 按秒数或 HTTP-date 生效，缺省时保守等 60s；
  令牌桶落盘，重启读回最多补 5 分钟的量。
- 诊断：`WayfinderGraph.cmd --diagnose` 不需要后端在跑，产出脱敏 zip 并自报脱敏计数（桌面，没有桌面时在
  `diagnostics\`）；界面「显示 → 诊断」等价入口，包放在数据根 `diagnostics\`。
- 死因：日志器先于业务模块就位，配置损坏、端口被占、模块加载失败都以 `startup failed` 落盘；
  被外部强制结束的进程在下次启动时补记「上一次运行没有退出记录」（带 PID 与最后心跳）。
- `--slot-prefix <p>` 只收窄凭据发现范围（受控验收用），不强制进入选择器。

## 验收（2026-09-11 产品化契约，七条 AC）

以下命令都在仓库根目录执行。

```bash
node acceptance/run.mjs --suite identity       --run-id ac001 --output .aes-agents/wayfinder-verify/ac001.json
node acceptance/run.mjs --suite budget        --run-id ac002 --output .aes-agents/wayfinder-verify/ac002.json
node acceptance/run.mjs --suite latency       --run-id ac003 --output .aes-agents/wayfinder-verify/ac003.json
node acceptance/run.mjs --suite scheduling    --run-id ac004 --output .aes-agents/wayfinder-verify/ac004.json
node acceptance/run.mjs --suite supportability --run-id ac005 --output .aes-agents/wayfinder-verify/ac005.json
node acceptance/run.mjs --suite ruler         --run-id ac006 --output .aes-agents/wayfinder-verify/ac006.json
node acceptance/run.mjs --suite typing        --run-id ac007 --output .aes-agents/wayfinder-verify/ac007.json
```

`typing`（ac007）在本仓库不可运行：它对比 aes-agent 里 `.mjs` 时代的父提交 `e16aa68a1` 与转 TypeScript 的
提交 `1c407caec`，这两个提交只存在于 aes-agent 仓库。

冻结验收资产（2026-09-08 契约；performance 预算已按 2026-09-11 契约合规收紧为 120/50/180ms）：

```bash
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs credentials
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs projects
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs relations
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs release
node .aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs performance
```
