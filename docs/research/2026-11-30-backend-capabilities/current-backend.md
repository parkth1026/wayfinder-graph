# 对照基线：Wayfinder Graph 当前 Node 后端

2026-11-30，静态复核。代码基线 `3b6e834ab56657293986c0685606b9a7092ac4a1`；该提交只归档文档，产品源码未因前轮研究改变。本篇用于比较三个参考仓库，不把本仓既有代码当作目标已经达成。

## 已有的基础

1. **统一入口与身份后端。** 启动器复用/启动Hub，Hub按连接复用或启动独立后端；每后端有自己的数据目录和上游上下文。多窗口共用数据服务，不要求一个OS进程容纳所有账号。[后端启动](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/hub/lib/manager.ts#L380-L402)
2. **身份选择不只是hostname。** 凭据读取支持期望身份；认证调用当前用户接口核对身份，拒绝错账号。Backend业务路由有authReady门槛。未来CLI子进程仍需另验环境隔离，不能说已经覆盖。[凭据](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/credentials.ts#L241-L274)、[身份验证](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/api.ts#L387-L425)
3. **平台接口与统一出口。** GitHub/GitLab归一到PlatformClient，读取经outlet/gateway；已有interactive/background双池、并发、共享冷却和持久预算。不能因外部项目有队列就提议从零补队列；当前仍缺跨身份后端的主机协调。[平台接口](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/client.ts#L92-L125)、[网关](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/gateway.ts#L1-L96)
4. **项目发现已有SWR。** DiscoveryCache带身份归属、格式校验、TTL和后台复验，临时文件rename持久化；已有可供详情读取复用或提炼的本仓机制。它服务项目发现，不能据此称Issue正文/评论/关系全部已缓存优先。[DiscoveryCache](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/client.ts#L128-L280)
5. **项目快照、增量与通知。** ProjectStore内存数据加项目JSON快照；SyncEngine基于watermark增量并有周期全量；SSE按项目发变化通知，浏览器再查本地接口。[存储](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/store.ts#L14-L96)、[同步](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/sync.ts#L112-L148)、[通知](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/api.ts#L357-L380)

## 两条真实读取链与缺口

### 项目发现

本地请求 → Backend认证/身份 → PlatformClient发现 → 身份匹配的DiscoveryCache → 缓存过滤或后台复验 → 上游出口。缓存不是统一欠缺，欠缺在于不同资源的读取契约尚不一致。

### Issue详情

`web-src/reader.ts`打开时选择preferFresh → 详情接口请求`refresh=notes` → Backend可能完整读取评论、写盘并补关系 → 返回已有正文与所有详情。因此缓存正文仍可能等待本次上游；这是沿Node演进要解开的实际边界。[阅读入口](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/web-src/reader.ts#L9-L32)、[详情接口](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/api.ts#L970-L1008)

评论还有一个会影响完整管理的结构缺口：`NoteEntry`只保留author、createdAt、body，详情映射丢弃上游评论ID与更新时间。若要增量合并、稳定去重、编辑或删除远端评论，必须先保留远端身份，不能只增加写入按钮或刷新频率。[评论模型](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/model.ts#L30-L34)、[映射](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/api.ts#L980-L997)

## 不能让参考方案掩盖的契约

| 当前事实 | 比较参考实现时要验证的具体问题 |
|---|---|
| PlatformClient当前只读；API中的项目配置POST不等于上游Issue写回 | 参考的写操作是否保留远端ID、明确失败和未知结果，是否真正经过统一权限与预算 |
| 评论和关系的新鲜度仍依赖Issue时间等缓存键 | 参考是否真的覆盖子资源编辑/删除，还是仅取最近若干条或只作首次导入 |
| 项目JSON整体写入；验证器另存，失败回滚边界未统一 | 参考的事务是否把实体、游标、待通知状态共同保存；发布失败如何恢复 |
| SSE按项目通知；没有据此获得持久事件日志 | 参考的EventEmitter、WebSocket是否仅是进程内提醒，还是可重放的可靠交付 |
| scheduler由窗口订阅驱动，已有15/30/60/120/300秒阶梯 | 参考是否有独立后台维护承诺；固定timer不等于政策感知调度 |
| shared/types.ts提供编译类型，部分入口已有手工运行时校验 | 参考的请求/响应schema、授权和typed client能怎样减少契约分叉；不等于必须迁移框架 |
| Graph范围仍有Wayfinder正文语义，已存原生父子关系 | 参考是否将远端事实与产品派生分离，跨仓身份和缺失状态是否清楚 |

验证器先推进、后续失败只回滚实体的路径仍是**静态风险**，不是本轮复现结果。[outlet](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/outlet.ts#L229-L236)、[回滚](https://github.com/parkth1026/wayfinder-graph/blob/3b6e834ab56657293986c0685606b9a7092ac4a1/server/lib/sync.ts#L315-L322)

## 证据限度

本轮只读源码与现有测试定义，未运行应用、fixtures、测试、网络限流或性能验收。现有acceptance目录中的测试口径不是当前性能达标证明。三个参考项目的局部机制也不能自动解决以上所有契约。

用户尚未回答关窗后台范围、新鲜度目标、规模、首轮写回及撤权留存；本比较不代为确认。对应问题继续在[运行与质量目标](https://github.com/parkth1026/wayfinder-graph/issues/14)、[写入承诺](https://github.com/parkth1026/wayfinder-graph/issues/18)、[缓存权限](https://github.com/parkth1026/wayfinder-graph/issues/19)、[同步恢复](https://github.com/parkth1026/wayfinder-graph/issues/20)、[CLI调度](https://github.com/parkth1026/wayfinder-graph/issues/21)和[服务边界](https://github.com/parkth1026/wayfinder-graph/issues/22)收敛。
