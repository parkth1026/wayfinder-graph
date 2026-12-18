# Wayfinder Orca 插件

本插件在 Orca 状态栏加入「✦ Wayfinder」，并提供三条命令。插件不注册快捷键，也不修改 Orca 设置。

| 命令 | 作用 |
| --- | --- |
| Wayfinder: Open Current Issue or Workspace | 智能入口（状态栏点击）。当前工作树的激活页是已确认的平台 Issue 或仓库页时，原位打开对应阅读器或星图；确定没有平台页时，打开工作区项目；无法确认时显示「选择打开目标」。 |
| Wayfinder: Open Active Workspace Project | 打开当前工作区仓库的项目星图。保留平台原页。 |
| Wayfinder: Open Current Browser Tab in Wayfinder | 只接管当前平台页。没有可接管的平台页时提示并停止。 |

插件只传用户意图和 Orca 当前聚焦的本机工作区路径。目标解析、Hub 发现、连接唤醒和页面交付都由 Wayfinder 命令行完成：

```text
wayfinder open --intent smart|workspace|current --cwd <工作区路径> --target orca --json
```

## 「选择打开目标」

页面无法确认或导航前已变化时，插件不覆盖任何页面，并显示「选择打开目标」：

1. 再次点击状态栏：在新标签页打开原目标（仅当原目标可识别）。
2. 运行「Wayfinder: Open Active Workspace Project」：打开工作区项目。
3. 不操作即取消（60 秒后或切换工作区时失效）。原页保持不变。

## 安装

在 Wayfinder 发行包目录运行：

```powershell
.\wayfinder.cmd setup orca
```

该命令只输出指引，不执行安装。请手动执行它给出的 `plugin install` 命令。Orca 会列出插件请求的权限（`workspace:read`，以 trusted-worker 在本机运行），并给出带 `--approve` 的重跑命令。是否授权由你决定。

## 卸载

```powershell
.\wayfinder.cmd setup orca --uninstall
```

按输出的命令卸载 `local.wayfinder-orca`。

## 定位命令行

插件按以下顺序定位可信的 Wayfinder 命令行，不从当前项目执行同名程序：

1. 插件所在的发行包（`<发行包>\integrations\orca-wayfinder` → `<发行包>\launcher\wayfinder.ts`）。
2. Orca 记录的文件夹安装来源。
3. 环境变量 `WAYFINDER_CLI`（指向发行包内 `launcher\wayfinder.ts` 的绝对路径）。

发行包内有 `runtime\node.exe` 时使用它运行命令行。
