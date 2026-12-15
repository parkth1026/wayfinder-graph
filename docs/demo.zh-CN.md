# 先完成哪张 Issue？

[返回 Wayfinder Graph](../README.zh-CN.md) · [English](demo.md) · [下载 40 秒 MP4](assets/wayfinder-demo.mp4?raw=true)

![录屏展示两个仓库的任务。推演完成第 2 项后，第 3 项和第 4 项可以开工。追加第 4 项后，测试可以开始。撤销后，测试恢复受阻状态。](assets/wayfinder-demo.webp)

录屏使用中文界面和英文字幕。两个仓库都运行在本机模拟平台上。示例链接指向保留的示例域名。

## 复现录屏中的操作

在 Windows x64 上安装 Node.js 24 或更高版本。在[源码仓库](https://github.com/parkth1026/wayfinder-graph)根目录打开 PowerShell。仓库已包含编译好的网页，可以跳过 `npm install`。

```powershell
node scripts/demo.mjs
```

1. 打开终端输出的本机地址。**工作概览**先显示 **storefront** 的 5 张 Issue (事项)。
2. 选择**管理仓库范围**，再选择**加入 gitlab**。此时 **billing** 和 **storefront** 共显示 10 个未关闭事项，其中 6 个受阻。
3. 查看**先完成哪一项？** 下的两行数据。两项工作各影响 3 项下游任务。完成搜索接口能让 2 项开工，完成开票规则能让 1 项开工。
4. 在 **Define the search API** 行选择**明细**。测试 `#5` 仍需等待筛选器 `#4`。选择**在星图中推演**。
5. 在 `#4` 卡片上选择 **+ 推演**。此时 `#5` 可以开工。选择**撤销上一步**，确认 `#5` 恢复受阻状态。
6. 在 `#4` 卡片上选择**原文**。打开**交接预览**，然后选择**复制交接 #4**。交接文本包含原单链接、尚未关闭的前置 `#2` 和受阻的下游 `#5`。

原单仍显示前置 `#2` 未关闭。推演只改变星图中的假设结果。

在 PowerShell 中按回车键停止演示并清理临时数据。需要连接自己的仓库时，请[安装 Windows 发行包](../README.zh-CN.md#安装-windows-发行包)。
