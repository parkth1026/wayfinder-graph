# Hub 启动、限流与故障复验

## 复跑

在 Windows x64 的仓库根使用 Node.js 24 运行。测试入口从 `fixtures/index.mjs` 读取平台工厂，在 `data/tmp/` 下创建独立数据根，使用系统分配的回环端口。无需登录。

```powershell
node --test hub/verify-control.mjs
node server/domain/verify-unit4.mjs
```

验证已解压包时，先把 `GRAPH_PACKAGE_DIR` 设为包含 `WayfinderGraph.cmd` 的目录，再运行第一条命令。外部测试驱动会使用包内的 `runtime/node.exe` 和 `launcher/launcher.ts`。独立的 CMD 入口及打包校验见 [发行复验](../README.md#Windows-x64-发行与复验)。

只复验停机时，运行 `node --test --test-name-pattern "正常停机|退出超时|后端退出期间|后端本地入口|旧端口|登记为旧版本|浏览器显示" hub/verify-control.mjs`。GitHub 与 GitLab 各测自然退出和额外延迟 500 毫秒退出，每组 20 轮。延迟只作用于隔离后端的退出阶段。若要同时检查停机、认证拒绝和重试页面，将 `GRAPH_HUB_BROWSER` 设为本机 Chromium 可执行文件的绝对路径。未指定时不运行浏览器测试。

1. 启动器使用 `GRAPH_HUB_PORT=0` 和临时数据根。每个后端单独运行。测试通过 Hub 路由核对身份、实际进程与模拟平台收包次数。
2. 登记测试只替换 Windows 凭据子进程，返回两个合成槽位。其他测试在独立目录配置静态测试令牌。CLI (命令行接口) 测试在临时目录使用独立的 `gh.exe` 和 `glab.exe` 替身。替身解析参数、标准输入并只访问指定回环平台。测试不读取系统凭据或用户 CLI 设置。
3. 只在指定子进程中启用 `WAYFINDER_REMOTE_WRITES=1`。默认禁写。可选 `WAYFINDER_CLI_READS=1` 让标准 API 地址的读取走受控 CLI。默认 HTTP 读取与 CLI 读写均经同一个 Hub 准入端点。测试不证明线上工具版本、权限或实例能力。
4. 验证强制退出时只终止测试数据根的 Hub 或受管后端。核对重启次数、进程标识、写入次数、回读结果和明确停止。正常退出使用 `POST /api/hub/shutdown`。直接启动且未受 Hub 托管的后端仍使用本地网关。

## 行为与诊断

Windows 后端启动时，若系统以 `EPERM` 或 `EBUSY` 拒绝原子替换 `backend.json`，同一进程依次等待 25、50、100、200 毫秒再试。第 5 次失败后保留旧配置，启动失败交由守护处理。其他错误不进入这组重试。用 `node --test --test-name-pattern "Windows 后端配置" hub/verify-control.mjs` 在隔离后端注入文件系统错误，核对进程、配置和日志。

- 同一主体的不同凭据槽分别存放授权缓存和操作日志。首个绑定沿用既有身份目录。新绑定在该名称后附加槽位摘要。Hub 按平台、主机、主体和配额桶分配许可。主体配额用尽只限制该主体。主机过载或次级限流可同时限制同主机的其他主体。
- Hub 在 `runtime/admission-state.json` 保留余额和冷却时间。每次重启更新许可代次。超时和结果未知的调用不退还预算。后端无法向 Hub 申请许可时停止新请求。
- `GET /api/hub/connections/{id}/status` 返回进程状态、身份核验结果、重启次数、下次尝试时间和上游异常。十分钟内最多自动重启三次，退避从 1 秒、2 秒到 4 秒。连续健康 60 秒后重置连续失败计数。达到上限后由用户手动重试。
- 后端接受 `POST /c/{id}/api/backend/shutdown` 后，连接进入 `stopping`。Hub 停止自动重启。原进程退出后，连接变为 `stopped`，此时可立即重启。停机中请求启动，Hub 最多等 3 秒。超时返回 HTTP 409 和 `BACKEND_STOPPING`。看到 `stopped` 后重试即可。
- `POST /api/auth/check` 的并发等待者共用同一授权代次的核验任务。等待者在 2 秒后返回 `CALLER_WAIT_TIMEOUT`。上游核验请求在 20 秒后取消。可通过 `GET /api/backend` 核对最新认证结果。首次核验完成前不发布项目私有数据。
- Hub 托管的后端每五分钟检查已同步且没有窗口订阅的成员项目。连接页从 `GET /c/{id}/api/notifications` 获取与本人有关的变化。按事项合并首位指派人和正文提及，连接页显示最近三项。提醒只保留在本次授权会话内。没有订阅或完整评论提及信息时不推测额外关注关系。
- 本机模拟平台故障演练不能证明线上行为。没有真实授权项目时记录“线上未验证”。
