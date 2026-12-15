# Which issue should you finish first?

[Back to Wayfinder Graph](../README.md) · [简体中文](demo.zh-CN.md) · [Download the 40-second MP4](assets/wayfinder-demo.mp4?raw=true)

![A recording of Wayfinder Graph comparing two repositories. Simulating issue 2 lets tasks 3 and 4 start. Adding issue 4 lets testing start. Undoing that step blocks testing again.](assets/wayfinder-demo.webp)

The recording uses the Chinese interface with English captions. Both repositories run on local simulators. The issue links use example domains.

## Run the same example

On Windows x64, install Node.js 24 or later. Open PowerShell in a checkout of the [source repository](https://github.com/parkth1026/wayfinder-graph). The repository includes the built web app. You can skip `npm install`.

```powershell
node scripts/demo.mjs
```

1. Open the local URL that the command prints. The overview shows the five issues in **storefront**.
2. Choose **管理仓库范围** (Manage repositories), then **加入 gitlab** (Add GitLab). You should now see **billing** and **storefront**. Six of the ten open issues have blockers.
3. Compare the two rows under **先完成哪一项？** (Which issue first?). Both issues affect three downstream tasks. Finishing the search API lets two start. Finishing the invoice rules lets one start.
4. In the **Define the search API** row, choose **明细** (Details). Issue `#5` still needs the filters in `#4`. Choose **在星图中推演** (Simulate in the graph).
5. On the `#4` card, select **+ 推演** (Add to simulation). Now `#5` can start. Select **撤销上一步** (Undo) to see it blocked again.
6. On the `#4` card, select **原文** (Original issue). Check **交接预览** (Preview handoff), then select **复制交接 #4** (Copy handoff). The text includes the issue link, its open blocker `#2`, and the task it blocks, `#5`.

The original issue still lists `#2` as open. The simulation changes only the graph.

Press Enter in PowerShell to stop the demo and remove its temporary data. To use your own repositories, [install the Windows release](../README.md#install-on-windows).
