# V3 数据和纯模型说明

本文件只记录原型数据的来源及局限，不构成产品验收。产品和原始数据文件均未修改。

## 来源与标识

| 来源 | 仓库数 | Issue 数 | 处理 |
| --- | ---: | ---: | --- |
| 2026-09-08T17:09 三库列表快照 | 3 | 441 | 120 / 170 / 151；保留各自完整 description、身份、更新时间、原文 URL |
| products/graph/acceptance/fixtures/datasets.json | 21 | 10,178 | 完整复用全部项目与正文、notes、links；未引入 users/token 数据 |
| map-73-snapshot.json | 1 | 9 | 独立历史快照，只含原文件已有摘要；明确不是完整正文 |
| sim-journey.json | 1 | 3 | 只将原文件内 Issue 映射成 Issue；会话桥和执行变体保留在 legacy 原始数据，未伪装为真实 Issue |
| GitHub 场景 | 2 | 26 | 映射既有 alpha / beta 独立夹具；sourceKind=fixture；非 GitHub 实时数据 |
| 合计 | 28 | 10,657 | 跨平台、跨仓、历史样本均有不同 key |

真实列表快照为逐页只读采集，不声称事务一致性。三个原始文件 SHA-256、原路径及旧原型原始对象保留于 data.legacy。评论与原生关联按父 agent 产出的 enrichment.json 合入；未抓评论为 null、commentsComplete=false。完整性仅指当次采集，不等同实时数据。

旧快照使用 fixture.gitlab.test 作为原型内身份命名空间，防止历史 #73 与当前 #73 被合并；原文 URL 仍指向真实旧项目。旧快照完整正文缺失不以当前正文拼接补造。

GitHub 补充的受控关系包括：两级原生子 Issue、跨仓同号 Issue、跨仓原生父子与阻塞、未知受限引用、循环阻塞、异常导入的父子环、正文 Part of 与原生父项冲突。父子环是异常输入诊断样本，不代表 GitHub API 允许创建该结构。原文 URL 留空，防止制造并不存在的真实仓库。

## 关系与查询规则

- 正文仅识别独立 Part of / Blocked by 行；跳过 fenced code。保存原始行作为 sourceText。支持本仓 #iid、namespace/path#iid 与完整 Issue URL。
- 原生 relates 作为独立关系保留，不由相同端点推断为父子或阻塞；去重时仍区分 origin。
- key 始终包含 platform、host、repositoryId 和 iid。未采集目标保持独立 key；relationships 返回 null，graph 返回 unavailable stub。
- query 搜索整个仓库数据的 title / iid / labels / assignees；不会只搜索可见列表。纯数字及 #数字精确匹配 iid，600 / #600 / 0600 都只命中 #600。筛选排序不修改输入。
- tree 保留命中项的祖先上下文。环的回边生成 cycle=true 行，避免无限递归；多父项在 relationships 中完整保留，树按第一次遇到的路径展开。
- scope 图以命中为起点，补必要祖先和上游 blocker；focus 图根据方向和 depth 实际遍历。无命中 scope 不返回固定节点。
- 图最大显示 500 个节点，totalNodes / omitted 反映截断。既有 Mega Map #1 在完整闭包中含根节点共 501 个，本原型显示 500 并明确省略 1，不修改源数据伪造恰好 500。Mega 全仓 scope 为 10,000 节点，省略 9,500。
- 旧 fixtures 中禁用 Issue 的项目维持 denied；developer 无访问权的项目 member=false。受控源文件虽含那些测试记录，真实产品不能预取失权内容。

## 已执行纯模型验证

Node.js VM 加载与浏览器相同 model.js / data.json，首轮以下 17 项断言通过：

1. 三个真实项目数分别 120、170、151。
2. aes-agent #73 与 AntAgent2 #73 标题不同。
3. Mega 总数 10,000。
4. expectations 中独特关键词命中 #600，证明查询超出首页。
5. Mega opened 和 unassigned 数分别与原 expectations 一致。
6. 不存在的标签组合返回空。
7. Mega Map 图展示 500、总数至少 500。
8. Mega 全仓图 totalNodes=10,000、omitted=9,500。
9. 真实仓库 matchKeys=[] 返回空图。
10. GitHub #21 的树保留 #10 祖先且标 context。
11. 异常父子环返回 cycle 行并终止。
12. GitHub #13 上游实际包含 Beta #10，未误用 Alpha #10。
13. GitHub #15 上游包含 unavailable stub。
14. 真实 #73 与 #1 的 focus 结果不同。

上述是原型纯模型断言，不替代真实浏览器、认证、同步、后端或生产规模性能验收。后续 enrichment 更新不会改变三库 Issue 正文身份，但会增加原生关联和评论覆盖，父 agent 需重建单 HTML 后复核。

第二轮额外核对 Alpha 的 opened / closed / unassigned / blocked / task / map 结果均与原 expectations 完全一致；全数据 Issue key 唯一，原型数据没有引入原夹具 users 中的固定 token。第三轮精确编号 600 / #600 / 0600 均仅返回 #600，未把 #6000..#6009 当成编号命中。

## 最终补采合入

- enrichment 时间：2026-09-08T17:28:22.929Z；父 agent 完成 798 / 798 只读采集任务、0 失败。
- 441 个真实 Issue 均 commentsComplete=true、nativeLinksComplete=true；合入 596 条非 system 评论。未计入 GitLab 自动系统记录。
- 最终 data.json：28 个仓库、10,657 个 Issue、1,271 条区分来源的边、6,688,169 bytes。
- 逐条核验全部 441 个真实 Issue 的 title、bodyMd、sourceUrl 与原始列表快照完全一致；评论和关联完整性逐条通过。Mega 10,000、500 节点图、#600 精确查询、异常树环终止再次通过。
- 这是列表与后续评论/关联的分批快照，时间窗口不同；没有声称它们是某一个时刻的事务快照，也没有将原型操作写回真实 GitLab。
