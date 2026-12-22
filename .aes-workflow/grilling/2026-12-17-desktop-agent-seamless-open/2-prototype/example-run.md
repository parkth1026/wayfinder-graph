# 可执行示例: 2026-12-17-desktop-agent-seamless-open

**修订版 V2 · 锁定。** 2026-12-17。示例值不代表实测。

> JSON 报文完整字段定义唯一以 `api-mock.md` 为准；本文仅规定命令行调用方式、人类可读终端输出、管道衔接与退出码。

前提：前两例可定位本机 Orca 与工作树。第二例还已核实原页与完整地址。

## 场景 1：在活跃仓库内无参一键打开当前项目星图主页（Journey 2）

```powershell
PS G:\GIT\AI_WorkFlow\wayfinder-graph> node launcher/wayfinder.ts open
Wayfinder: 已定位 github.com / parkth1026/wayfinder-graph (#1001)
Wayfinder: 已交给 Orca 右侧浏览器 http://127.0.0.1:17600/c/wayfinder-graph-github-github_com-42109/?project=1001&view=graph
# exit code: 0
```

## 场景 2：打开对话中的平台 Issue 链接（含冷启动 Hub 与唤醒已停止后端，Journey 1）

```powershell
PS G:\GIT\AI_WorkFlow\wayfinder-graph> wayfinder.cmd open "https://git.51vr.local/group/proj/-/issues/42#note_9"
Wayfinder: 正在启动本机 Hub… 就绪 (127.0.0.1:17600, 0.19s)
Wayfinder: 正在唤醒连接 git.51vr.local (@alice)… 就绪 (0.84s)
Wayfinder: 已向 Orca 原标签页提交导航，目标为 group/proj #42
# exit code: 0
```

## 场景 3：只输出目标 URL 供管道或外部脚本消费（`--target print`）

```powershell
PS G:\GIT\AI_WorkFlow\wayfinder-graph> node launcher/wayfinder.ts open "https://github.com/parkth1026/wayfinder-graph/issues/8" --target print
http://127.0.0.1:17600/c/wayfinder-graph-github-github_com-42109/?project=1001&view=graph&issue=8
# exit code: 0（stdout 仅此一行纯 URL，零前缀杂音，可直接赋给变量）
```

## 场景 4：拒绝 PR / MR 链接（零网络请求，退出码 `2`）

```powershell
PS G:\GIT\AI_WorkFlow\wayfinder-graph> node launcher/wayfinder.ts open "https://github.com/parkth1026/wayfinder-graph/pull/106"
wayfinder open: [UNSUPPORTED_PR_MR_URL] Pull Request / Merge Request 链接不在 Wayfinder Issue 阅读范围。
# exit code: 2（输出在 stderr，stdout 为空）
```

## 场景 5：获取安装和定向卸载指引

```powershell
node launcher/wayfinder.ts setup orca
# 显示目录、插件标识、权限和安装命令。返回 0，未安装。
# 以下命令由用户按需单独执行，宿主若要求审批，核对后使用该次返回的授权指令。
# & 'C:\Orca\orca.exe' plugin install 'G:\Wayfinder\integrations\orca-wayfinder' --json
node launcher/wayfinder.ts setup orca --uninstall
# 只展示卸载指引。返回 0。
# & 'C:\Orca\orca.exe' plugin uninstall 'local.wayfinder-orca'
```

## 场景 5a：脚本消费与异常恢复

```powershell
$reply = node launcher/wayfinder.ts open --remote upstream --target print --json | ConvertFrom-Json
if ($LASTEXITCODE -eq 0) { $reply.destinationUrl } else { $reply.error.message }
# 有多个远程仓库且没有 origin 时，不指定 --remote 将返回 2 并列出候选。
# 导航前发现页面已变化时，显式 --target orca 返回 1，保留原页，禁止无保护重试。
```

## 场景 6：必须逐字节保持不变的既有启动器命令（历史兼容基线）

这条现在能跑，改完之后必须逐字节保持相同调用契约与退出码：

```powershell
PS G:\GIT\AI_WorkFlow\wayfinder-graph> node launcher/launcher.ts --verify --data-root "G:\GIT\AI_WorkFlow\wayfinder-graph\data\tmp\verify-check"
# 原有 --verify 自检输出与退出码 0 保持不变；
# 原有 node launcher/launcher.ts --no-open --data-root <dir> 启动 Hub 的交出格式与退出码 0 保持不变；
# 发行包双击入口 WayfinderGraph.cmd 行为保持不变。
```
