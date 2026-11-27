<!-- draft v1 | published 2026-09-06T14:30:00Z
     用户意见：待确认（首轮产出）
     状态：confirmed · 用户确认 2026-09-06（「好的 请继续」） -->

# 可执行示例: graph-real-issues

启动方式不变（报文结构见 `api-mock.md`，此处只写怎么跑、看到什么）。

## 场景 1 · 进入真实模式（变化行 1→2→3）

```text
$ cd docs/uiux/design/graph-prototype && pnpm run dev
  VITE ready — http://127.0.0.1:8174/
浏览器：打开 127.0.0.1:8174 → 右上 debug 面板 → 数据集选「真实 · GitLab」
页面：加载态（拉取 140 票 + links，秒级~十秒级，有进度指示）
     → issue 列表：open 54 优先，closed 86 可筛；9 个 map 行特殊标识
     → 点 map 行 #98 → Map #98 完整图（子票 + 正文边 + native 弱边）
     → 点普通行 #85 → 闭包图（所属 map 节点 + Blocked by 上下游，可跨 map）
     → 点节点 → Inspector（正文摘要 / 兜底文案 / iid·state·labels·assignee·updated / 在 GitLab 打开）
vite 控制台：首次拉取期间可见 glab 子进程调用；失败时出现错误行（含 kind）
```

## 场景 2 · 手动刷新（变化行 6）

```text
图视图点「刷新」→ 全量重拉 → fetchedAt 时间戳更新；焦点与选中保持（若仍存在）
```

## 场景 3 · glab 未认证（变化行 7）

```text
前置：glab auth status 报未登录
进入真实数据集 → 错误面：「glab 未认证 — 运行 glab auth login 后重试」
不出现假数据；debug 面板仍可切回 sim-journey / map-73-snapshot
```

## 场景 4 · mock 数据集回归（不变清单，改完之后必须逐字节一样）

```text
数据集 sim-journey：场景选择、Discovery/Delivery 双相、「认可并续推」按钮与 ratified 状态流转
数据集 map-73-snapshot：快照图、真相分级文案
两数据集的 /api/prototype/datasets* 报文与改动前完全一致
```
