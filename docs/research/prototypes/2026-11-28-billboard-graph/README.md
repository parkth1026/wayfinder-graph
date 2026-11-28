# Billboard → Graph → 返回：交互原型

日期：2026-11-28（Asia/Shanghai）。对应 [Graph 与 Billboard 应怎样协同阅读？](https://github.com/parkth1026/wayfinder-graph/issues/6)。这是可丢弃的交互/状态原型，检验一条已选定旅程，不是不同视觉方向的竞选，也不是产品实现。

## 打开

直接双击 [index.html](./index.html)，无需安装或启动后端。所有 CSS、JS 与合成数据均已内联。也可运行：

```powershell
node docs/research/prototypes/2026-11-28-billboard-graph/serve.mjs
```

然后打开 [本机预览](http://127.0.0.1:4318/)。刷新恢复初始状态。服务器只监听本机回环地址，原型不读取凭据、不调用上游、不修改真实 Issue。

## 建议先点这四步

页面底部“深层筛选”引导：

1. **筛选 security**：3 个子事项命中，另保留 3 个祖先路径节点，显示两条根路径。
2. **展开命中路径**：显示支付能力 → 接入支付渠道 → 签名校验/回调防重放，以及账号目标下的登录安全检查。未命中旁支不加入目录结果。
3. **打开支付 Graph**：显示 5 个目标内事项、3 个直接外部上下文、1 个不可读前置提示。目录筛选不删去 Graph 中的依赖，图内只有 2 个事项命中 security，其余作为关系上下文。
4. **返回 Billboard**：保留筛选、展开与进入时的选择，恢复目录内部滚动。再次进入同一目标保留 Graph 相机。

自由操作支持标题/编号/标签搜索、开闭状态、GitHub 模拟工作流状态、多标签全部/任一、逐层展开、正文与关系证据、Graph 缩放平移、更远关系展开。Graph 使用显式返回按钮，也提供 Alt+左箭头；本原型未接入浏览器后退历史。

另有“返回与恢复”“GitLab 来源”“边界与未知”三个引导。切换引导会重置该次演示；切平台重置浏览状态，避免两平台模拟数据混用。

## 证据与限制

27 个合成事项，16 个根事项；没有真实项目数据。GitHub 用模拟原生父子/依赖，GitLab 用模拟 `Part of` / `Blocked by` / `relates_to` 说明来源，GitLab 未提供的原生工作流字段禁用。**这不代表已经验证 git.51vr.local 的 API、权限或实例兼容。**

本轮人工浏览器检查记录在 [browser-checks.json](./evidence/browser-checks.json)：根项默认收起、security 深层命中与祖先计数、8 个 Graph 节点、扩展后 9 个节点、关系依据、返回后保留 150px 目录滚动与 4 个展开项、再次进入保留 118% 缩放。数值是本轮视口下的观测，不是固定验收阈值。没有写自动化测试，也不把原型手检当产品验收。

浏览器手检使用本机 HTTP 预览。内置浏览器不允许打开 `file:` URL，因此未完成双击路径的浏览器手检；单文件版以资源全部内联的静态结构检查为依据，没有绕过浏览器协议限制。

截图：[根事项](./evidence/billboard-roots.jpg)、[深层命中路径](./evidence/billboard-filtered.jpg)、[Graph 全貌](./evidence/graph-overview.jpg)、[关系依据](./evidence/graph-evidence.jpg)、[返回恢复](./evidence/billboard-restored.jpg)、[GitLab 模拟来源](./evidence/gitlab-relation-source.jpg)。

未覆盖：真实登录/同步、数据更新冲突、持久化命名视图、多窗口、浏览器后退历史、不可读父项的完整目录、复杂大图性能、全流程无障碍验收。阅读器为本原型简化面板；连续跟读的独立历史不是本轮验证重点。筛选后采用显式“展开命中路径”，自动展开策略仍待用户反馈。

## 复用现有 Graph 的方式

产品代码基线及每个源文件 SHA-256 见 [source/manifest.json](./source/manifest.json)。[graph.ts](./source/graph.ts) 与 [styles.css](./source/styles.css) 为未修改的产品源码快照；Graph 的确定性布局、画布缩放和平移来自现有实现。

[build.mjs](./build.mjs) 将快照 TypeScript 转译后内联；仅在原型输出中修改产品用词 Map→目标、返回 Billboard、外部依赖→范围外，并补一处布局 guard：外部后续/普通关联没有 outgoing blocker 时按普通深度放置，避免缺失卡片。源快照及产品源码均未修改。适配器把当前目标范围交给原有分组图渲染路径，不代表事项必须带 `wayfinder:map` 标签。

这一 guard 来自实际预览发现：原有布局将没有 outgoing blocker 的外部节点分配到超出数组索引范围的 lane，导致计数 8 但只画 6。原型中补齐后可见 8；它是后续产品实现需复现处理的代码线索，本轮没有修复产品。

修改原型源文件后重建（Node 24）：

```powershell
node docs/research/prototypes/2026-11-28-billboard-graph/build.mjs
```

重建会重新读取当前产品源码生成快照与 manifest；它不是安装或迁移脚本。保留固定证据时应使用已捕获的原型提交，不对旧证据运行重建。
