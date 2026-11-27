# 验收报告 — Windows 本机独立只读 Graph 工具

- 契约：`.aes-workflow/grilling/2026-09-08-graph-productization/3-contract/contract.md`
- 报告生成：2026-09-08（执行 Agent 生成；本报告与 run 目录证据共同构成 D-05 交付）
- 执行机器：Windows 10.0.26200 x64 · Intel Ultra 9 285K（24 逻辑核）· 127GB RAM · Node v24.19.0 · hostname parking

## 绑定与完整性

| 项 | 值 |
| --- | --- |
| 主仓 HEAD | `2ed041b160b578c4786205fe2106ba1e8a9b6d74`（工作树含本交付新增文件，未提交——契约不授权 git 提交） |
| 产品源码 digest | `d3d5a2f92845eefa8a797dde880faf38d1f04b102916eaaf49f75bfae0c836a2`（server+web+package.json 树 SHA256；**8 个终跑 run 全部一致**） |
| 发行包 hash | `graph-windows-x64.zip` SHA256 `a014d74ba9f16e6c37304858e9950d17f9dbaccf4742c7b47907915aa7768fda`（92,999,680 字节，release 终跑时构建） |
| 终跑 runId | access `f94f2eff…` · windows `7ddf6b5b…` · discovery `4f5bb4e5…` · graph `c4b4b6b1…` · reading `86b91190…` · sync `1879fe1b…` · performance `7dc829e8…` · release `d5a17e99…`（完整 ID 见 `.aes-agents/graph-acceptance/`） |
| 固定数据 | `acceptance/fixtures/datasets.json` + `expectations.json`（mulberry32 种子 0x6a7261 确定性生成；SHA256 随 run 记录） |
| 锁定对照物 | mock.html SHA256 `F82E6374...35CC2` 未变（release suite 内嵌断言）；verify.mjs / measurement-spec.md 未修改（git diff 为空） |
| 证据目录 | `.aes-agents/graph-acceptance/<runId>/`（每 suite 独立 runId，原始截图/JSON/synclog/失败栈；无凭据） |

## 逐 AC 结论

| AC | 档 | 结论 | 证据 |
| --- | --- | --- | --- |
| AC-001 认证与项目访问 | [A] | PASS（8/8 case，verify exit 0） | 终跑 `f94f2eff…/access/` + 截图 missing-adapter.png / issues-disabled-feedback.png / identity-changed.png |
| AC-001 | [C] | PASS（真实 GitLab 两项目只读核对全过） | `.aes-agents/graph-acceptance/real/real-check.json` |
| AC-002 多窗口 | [A] | PASS（6/6 case，verify exit 0） | 终跑 `7ddf6b5b…/windows/`：五窗截图、合并计数、迟到响应截图 |
| AC-003 查找与筛选 | [A] | PASS（7/7 case，verify exit 0） | 终跑 `4f5bb4e5…/discovery/`：10000 条全量计数、树上下文截图 |
| AC-004 图与画布 | [A] | PASS（7/7 case，verify exit 0） | 终跑 `c4b4b6b1…/graph/`：锚点缩放尺寸记录、三视口+85%/125% 截图 |
| AC-004 | [C] | 结构与数值断言完成、截图留档；**像素级人工核对与触控板实测留给用户**（执行 Agent 无图像输入，已按约定不声称视觉确认） | 终跑 `c4b4b6b1…/graph/visual-*.png` |
| AC-005 阅读与交接 | [A] | PASS（7/7 case，verify exit 0） | 终跑 `86b91190…/reading/`：剪贴板实测、A→B→A 恢复、新版本提示截图 |
| AC-005 | [C] | PASS（真实项目旅程：查找→关系→正文讨论→返回→复制 prompt；剪贴板与真实正文/URL 一致） | `.aes-agents/graph-acceptance/real/real-check.json` + real-journey-*.png |
| AC-006 同步 | [A] | PASS（8/8 case，verify exit 0） | 终跑 `1879fe1b…/sync/`：受控时钟周期证明、请求计数、增量 synclog、对账 changes、离线快照截图 |
| AC-006 性能 | [A] | 见下表（verify exit 0 为准） | 终跑 `7dc829e8…/performance/perf-samples.json`（全部原始样本） |
| AC-007 发行 | [A] | PASS（7/7 case，verify exit 0） | 终跑 `d5a17e99…/release/`：包结构、独立运行截图、双后端停止证据、旧深链映射 |
| AC-007 | [C] | PASS（同机隔离验证：解压至 %TEMP%，剥离 PATH 后以包内 runtime 启动并完成真实读取）；独立物理机不在本环境，未声明 | 终跑 `d5a17e99…/release/package-info.json` |

## 性能（本地确定性数据源；同一 Windows 机器，预热 1 次后各 20 次独立操作；p95=排序第 19 项）

| 指标 | 门槛 | 实测 p95 | 样本 |
| --- | --- | --- | --- |
| 热项目切换 | ≤1000ms | 9 ms（终跑 `7dc829e8…`） | 20 |
| 列表筛选（10000 Issue 全量计数+首屏） | ≤500ms | 18 ms | 20 |
| 500 节点图可交互 | ≤2000ms | 39 ms | 20 |

三档 p95 均大幅低于门槛（本地确定性数据源、同机预热后 20 次独立操作，原始样本在 run 目录 `performance/perf-samples.json` 与报告 `measurements`）。

固定规模实测：20 可用项目（fixture 共 21，1 个为访问样例禁用 Issue）、5 常驻窗口、单项目 10000 Issue、单图 500 节点（`five-hundred-nodes` case 断言 shownNodes=500）。

真实 GitLab 网络耗时（另报，不外推为本地指标；`.aes-agents/graph-acceptance/real/cold-load.json`）：

| 项 | 实测 |
| --- | --- |
| 身份验证（凭据已缓存） | 4ms |
| 添加项目（含访问检测） | 410ms |
| 冷全量同步 149 Issue（2 页枚举 + 25 审计探测） | 4352ms |
| 无变化增量轮（1 页枚举 + 25 审计探测） | 2957ms |
| 命中缓存的详情 | 14ms |

## 真实项目核对（AC-001[C]/AC-005[C]）

- 实例 `http://git.51vr.local`，身份 `piaotonghu`（id=143，经 glab 适配器，token 仅后端内存）。
- 项目 A `neon/TWE/aes-agent`（149 Issue 全量）、项目 B `neon/TWE/AesMetaTool`（38 Issue 全量）；读取时间与证据见 `real-check.json.startedAt/endedAt`。
- 编号/标题/状态全量集合与 glab 原样零差异；正文、讨论（条数与内容）、原生 links 一致；同号 #1 在两项目并存，产品按项目身份各自返回（标题、prompt 载荷、深链互不串用）。
- 只读：全程仅 GET 语义调用，未创建/修改/评论/关闭任何 Issue；未执行 git 提交/推送。

## 强约束保持声明

- 确认版 mock.html / behavior.md / api-mock.md / example-run.md / diagram.html / verify.mjs / measurement-spec.md 均未修改（锁定 SHA 断言嵌入 release suite）。
- 一后端一实例一身份：`backend.json` 绑定；外部身份变化 → `IDENTITY_CHANGED` 拒绝服务旧缓存（access case `identity-change-no-fallback` 实测）。
- 凭据只经 glab 适配器进后端内存；不进 URL/前端/日志/提交（release 包扫描无凭据；run 目录无 token）。
- 仅监听 127.0.0.1；`capabilities.write=false`；GitLab 侧仅 GET。
- 所有业务请求携带 projectId；快照缓存按数据目录×项目隔离；窗口状态仅 sessionStorage。
- 原型目录与两个 mock 数据集未动（release case `mock-isolation` 前后哈希留档）；旧 live 深链按唯一项目映射打开、无映射时提示选择（case `legacy-link-mapping`）。
- 测试/开发状态全部写入 `.aes-agents/graph-acceptance/` 与系统临时目录；未触碰开发者活动数据库；未终止任何非本次启动进程（各 suite 仅 stop 自己 spawn 的 PID / shutdown 端点）。

## 遗留与建议

- AC-004[C] 的像素级人工对照与触控板实测需用户执行（截图已按 480×900 / 640×900 / 930×1066 及 85%/125% 留档）。
- 真实物理隔离机的发行验证未执行（环境不可得）；已在同机以 %TEMP% 解压 + 剥离 PATH 方式验证独立性。
- 自动化环境的 Chromium 不产生真实 tab 可见性切换，AC-006 的隐藏/切回检查以「受控可见性垫片 + 真实 visibilitychange 处理路径」执行（与受控时钟同类，产品代码无测试分支）。
