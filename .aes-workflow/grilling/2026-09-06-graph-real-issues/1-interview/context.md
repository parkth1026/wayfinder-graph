# Context Snapshot: 2026-09-06-graph-real-issues

- 创建：2026-09-06T13:27:52Z
- 分片来源：无，宿主直接调查

## 任务陈述

现在G:\GIT\AI_WorkFlow\aes-agent-manual\docs\uiux\design\graph-prototype 把这个 prototype 要变成 真实的能够读取 issue 不仅是在做 mock数据。之前有一部分参考信息G:\GIT\AI_WorkFlow\aes-agent-manual\.aes-workflow\grilling\2026-09-02-gitlab-graph-viewer\ 在这里，仅供参考不是继续这个 。 你可以先从 双向 steelman 来 问第一个问题开始。

## 用户提出的方案

未提出具体方案，只有方向：prototype 要能真实读取 issue，不再只是 mock 数据；2026-09-02 那轮 grilling 仅作参考。

## 意图假设

已裁决（Q1，round 1，用户选 A）：落点 = **prototype 本体直读真实数据**。prototype 留在 `docs/uiux/design/graph-prototype`，Vite 服务端把静态 JSON 换成实时 GitLab 读取，映射进现有 dataset schema；不改 `apps/*` 与 `extensions/`。用户要的是让设计验证发生在真实 issue 数据上，不是产品切片重启。

## 已查事实

| 事实                                                                                                                                                                                                                                  | 出处                                                                                                      | 分类 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---- |
| prototype 数据面 = Vite middleware 读 `server/data/` 静态 JSON，暴露 `/api/prototype/datasets(/:id)`；React 侧不 import JSON，`graphDataSource.ts` 是唯一适配层                                                                       | `docs/uiux/design/graph-prototype/vite.config.ts:10-67`、`src/graphDataSource.ts:13-21`                   | Fact |
| 现有数据集两个：`sim-journey`（隔离演练）与 `map-73-snapshot`（Map #73 八张真票的 2026-08-31 手工快照，自标「非实时」）；catalog 自带真相分级（ISSUE FACT / SIMULATED GAP / NOT_CONNECTED）与 GitLab issue 链接 base                  | `server/data/index.json`                                                                                  | Fact |
| README 明确 prototype 不调 AesAgent backend、不 mutate 真实 Story/Graph/Issue/Receipt/workflow run；debug 控件（数据集/场景/主题选择器）不进产品界面                                                                                  | `README.md:48-71`                                                                                         | Fact |
| prototype 独立 workspace（自有 package.json/pnpm-lock），宿主唯一依赖是 `~` alias 复用 `apps/web/src` 源码；构建脚本 = `tsgo --noEmit && vite build`，无测试框架                                                                      | `package.json:6-10`、`vite.config.ts:73`                                                                  | Fact |
| 数据模型：RawNode(id/n/title/kind/status/x/y/meta/why/next) + RawEdge(a/b/k)；why/next 是展示层字段，数据源缺省时有兜底文案；布局坐标 x/y 烘在数据里                                                                                  | `src/prototypeModel.ts:86-111`                                                                            | Fact |
| issue 唯一真源 = 自建 GitLab `git.51vr.local`（15.0.5-EE Free）；Map = `wayfinder:map` label；子票 = 正文顶部 `Part of #<map>` + `wayfinder:<type>` label；native blocking 被 license 门禁（403），阻塞关系靠正文 `Blocked by: #n` 行 | `docs/agents/issue-tracker.md:37-50`                                                                      | Fact |
| glab CLI 1.113.0 可用：`-O json` 取结构化输出；无 `--state` 过滤参数                                                                                                                                                                  | 本机实测（上一轮 ops 记录）                                                                               | Fact |
| Host GitLabCarrier 已读正文 `Part of`/`Blocked by`（读写两侧）；native `relates_to` link 只写不读；Host Graph API 全 HTTP（carriers/snapshot/actions），snapshot 边只由正文 `Blocked by` 派生                                         | 2026-09-02 轮影响面扫描事实基线（`carriers/gitlabCarrier.ts:247-281`、`:185-194`、`engine.ts:1516-1518`） | Fact |
| 2026-09-02 轮已为「产品切片」路线完成 1-interview（done）并停在 2-prototype pending，留 5 个待裁决项（SDK seam 形态、现有 /graph 页角色、时延门槛、UI 参考精度、验证深度）                                                            | `2026-09-02-gitlab-graph-viewer/manifest.json`、`2-prototype/impact-surface.md`                           | Fact |
| GitLab 当前 map 分布：open 7 个（#1/#18/#82/#89/#98/#110/#129）+ closed 2 个（#25/#73），共 9 个                                                                                                                                      | `glab issue list --label wayfinder:map -O json`（2026-09-06 实测）                                        | Fact |
| glab issue list 可用 flag：`-A/--all` 全量、`-c/--closed` 仅 closed、`--jq` 过滤 JSON 输出；无 `--paginate`                                                                                                                           | `glab issue list --help` 实测                                                                             | Fact |
| issue 总量约 140：open 54 + closed 86（`-A` 计数在 per_page 处截断失真，弃用该读数，分页计数不可靠）                                                                                                                                  | `glab issue list (-c) -P 100 -O json --jq length`（2026-09-06 实测）                                      | Fact |
| 证据票（evidence issue）与 map 的关联只有 native related link、无正文行；map 对每个子票与证据票都持有 native link（如 #98 ↔ #90）                                                                                                     | `docs/agents/issue-tracker.md:41-43`                                                                      | Fact |

## 已裁决形态（rounds 1–3）

- **Q1=A**：prototype 本体直读，留在 `docs/uiux/design/graph-prototype`，`apps/*`/`extensions/` 不动。
- **Q2=自定义**：真实模式 = 全量 issue 列表（约 140 票）+ 两种图入口——点 map 看该 map 完整图谱；点任意 issue 看它的上下文与上下游。「平台」按「图谱」理解。
- **Q3=A**：加载时实时拉取 + 手动刷新按钮；无轮询、无 webhook。
- **Q4=自定义（语义待一轮确认）**：统一机制 = 以被点开实体为中心的完整上下游；map 特殊对待（其图 = 完整 map 图）；常规 issue 显示完整上下游。候选读法：所属 map 节点 + 沿 `Blocked by` 的上下游传递闭包（可跨 map），无关兄弟票不出现。
- **Q5=B（翻推荐）**：native related links 全量读取进图（含 issue↔issue），成本 = 进入真实模式多约 140 次调用，靠并发与缓存压时延（Agent-owned）。

## 验证基建候选池

- prototype `pnpm run build`（tsgo typecheck + vite build）：现成，零代价。
- node 语法检查 + 真实浏览器渲染核对：用户既有交付标准（DOM/结构级断言，不做像素级视觉声称）。
- 真实 GitLab 数据旅程核对：以真实 Map（如 #73）在浏览器核对节点/边/状态与 GitLab 实际一致；代价 = 需要凭据与真实票样本。
- glab CLI 命令级验证：读取链可用 `glab issue view <n> -O json` 直接比对；代价低。
- 若走产品切片：宿主 `./run` 门禁 + 插件 bundle 验收；代价含先处理本 checkout 预存在失败基线（全量 5 败）。
- 新建基建：prototype 数据映射层自动化测试需先引入测试框架（代价含先建）。

## 术语冲突

- 「真实读取」：可指 (a) 实时/live 读 GitLab，(b) 从真实来源取数但允许快照/手动刷新，(c) 接入 Host graph snapshot。prototype 的 map-73-snapshot 自称「真实快照·非实时」，说明本项目语境里「真实」已与「实时」分离。按哪个意思走 = 用户决定（Q1 落地后下一轮问）。

## 四分类

- **Fact**：上表全部。
- **User decision**：仅剩 Q4 语义确认（confirm 区 round 4）：issue 视图 = 所属 map 节点 + `Blocked by` 上下游传递闭包（可跨 map），还是所属 map 完整图 + 定位高亮。Q1/Q2/Q3/Q5 已裁决。
- **Agent-owned**：glab 调用与解析实现、并发与缓存策略、错误态展示细节、自动布局算法、列表排序筛选实现、深链 URL 格式、组件内部组织（不改变用户决定的前提下）。
- **Blocked**：无。

## 决定边界未知项

- Q4 语义确认后无已知未定项；默认 3（正文边派生）已被 Q5=B 修订为「正文行 + 全量 native links 双来源」。

## 未知项

- 用户是否要 GitHub 等其他 issue 源：已按默认区排除（仅 GitLab），用户未否决即成立。
