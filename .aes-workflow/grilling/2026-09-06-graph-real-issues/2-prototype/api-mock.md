<!-- draft v1 | published 2026-09-06T14:30:00Z
     用户意见：待确认（首轮产出）
     状态：confirmed · 用户确认 2026-09-06（「好的 请继续」） -->

# 接口报文对: graph-real-issues（prototype 内部 API）

范围：Vite middleware 对浏览器暴露的 `/api/prototype/*`。既有两个端点**逐字节不变**；以下只定义新增 `/live/*`。报文结构是裁决对象；字段名微调属执行 Agent 自由。

## 1. `GET /api/prototype/live/index` — 全量列表（变化行 1）

成功：

```json
{
  "fetchedAt": "2026-09-06T14:05:12Z",
  "source": "git.51vr.local/neon/TWE/aes-agent",
  "counts": { "total": 140, "open": 54, "closed": 86, "maps": 9 },
  "issues": [
    {
      "iid": 98,
      "title": "feat(space): 中心服务器联结多机 agent 共享空间——…",
      "state": "opened",
      "labels": ["wayfinder:map"],
      "isMap": true,
      "mapIid": null,
      "mapTitle": null,
      "updatedAt": "2026-09-05T09:41:00Z"
    },
    {
      "iid": 100,
      "title": "…子票…",
      "state": "closed",
      "labels": ["wayfinder:task"],
      "isMap": false,
      "mapIid": 98,
      "mapTitle": "feat(space): 中心服务器联结多机 agent 共享空间…",
      "updatedAt": "2026-09-02T11:20:00Z"
    }
  ]
}
```

失败（glab 未认证 / 网络 / GitLab 错误共用一形，`kind` 区分）：

```json
{ "error": "glab not authenticated", "kind": "glab-auth", "hint": "运行 glab auth login 后重试" }
```

HTTP 502（上游失败）；不返回 200 包错误。

## 2. `GET /api/prototype/live/map/:iid` — map 完整图（变化行 2）

成功：复用 `PrototypeDataset` 既有 schema（`prototypeModel.ts:63-111`），保证 UI 组件零改动复用：

```json
{
  "id": "live-map-98",
  "label": "实时 · Map #98",
  "truth": "LIVE",
  "truthLine": "实时读取 git.51vr.local · 手动刷新",
  "initialSelection": "I-98",
  "story": {
    "title": "#98 · feat(space): 中心服务器联结多机 agent 共享空间…",
    "badges": [
      ["MAP OPEN", "info"],
      ["子票 12 · open 5", "warn"],
      ["LIVE", "ok"]
    ]
  },
  "phases": {
    "discovery": {
      "title": "Map #98 完整图",
      "subtitle": "9 子票 · Part of/Blocked by 正文边 + native 关联 · 拉取于 2026-09-06 14:05",
      "height": 720,
      "nodes": [
        {
          "id": "I-98",
          "n": "#98",
          "title": "…map 标题…",
          "kind": "map",
          "status": "OPEN",
          "x": 224,
          "y": 16,
          "meta": "wayfinder:map · updated 09-05",
          "why": "正文摘要前 N 字…",
          "next": "在 GitLab 打开查看全文"
        }
      ],
      "edges": [
        { "a": "I-100", "b": "I-98", "k": "derived" },
        { "a": "I-101", "b": "I-100", "k": "blocks" },
        { "a": "I-102", "b": "I-98", "k": "relates" }
      ]
    },
    "delivery": {
      "title": "Delivery · 执行图",
      "subtitle": "NOT_CONNECTED · 契约未锁定",
      "height": 320,
      "nodes": [],
      "edges": []
    }
  }
}
```

业务失败（iid 不是 map）：`404 {"error":"issue #85 is not a wayfinder map","kind":"not-a-map"}`。上游失败同端点 1 错误形。

## 3. `GET /api/prototype/live/issue/:iid` — issue 上下游闭包图（变化行 3、4）

成功：同端点 2 的 schema；`phases.discovery.nodes` = 所属 map 节点（若有）+ 闭包内全部节点（含跨 map 外部节点，meta 前缀 `external ·`）；`edges` = 闭包内 `Blocked by` 边（`blocks`）+ 已入图节点间 `Part of`（`derived`）与 native（`relates`）弱边。

业务失败：map 的 iid 走此端点 → `404 {"error":"issue #98 is a map, use /live/map/:iid","kind":"is-a-map"}`（或服务端直接重定向语义，执行 Agent 定，报文形不变）。

## 4. `GET /api/prototype/live/refresh`（或 POST，执行 Agent 定动词）— 手动刷新（变化行 6）

成功：`{ "ok": true, "fetchedAt": "2026-09-06T14:09:44Z" }`，此后 index/map/issue 端点返回新数据。失败：同端点 1 错误形。

## 已锁定的约定

| 约定                                                                                                                      | 来源                                   |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------ | --------- | --------- | -------------- |
| 真实图复用 `PrototypeDataset/RawNode/RawEdge` schema，React 图组件不改数据面                                              | Q1=A + 本轮设计（ui-change-list E 节） |
| 边类型闭集扩展为 5：`derived/dependency/gate/blocks` + `relates`（native 弱边）；`relates` 不参与闭包传递                 | Q5=B + round 4 默认 1                  |
| `why` = 正文摘要、`next` = 兜底文案、`meta` = `iid · state · labels · assignee · updated`（外部节点加 `external ·` 前缀） | round 2 默认 5 + Q4 确认               |
| 坐标 `x/y` 由服务端自动布局生成，客户端不做布局计算                                                                       | round 2 默认 4                         |
| 错误一律非 200 + `{error,kind,hint}`，`kind` ∈ `glab-auth                                                                 | network                                | gitlab | not-a-map | is-a-map` | round 4 默认 2 |
| 既有 `/api/prototype/datasets*` 端点与两份 mock JSON 不变                                                                 | 历史兼容面（behavior 不变清单）        |
