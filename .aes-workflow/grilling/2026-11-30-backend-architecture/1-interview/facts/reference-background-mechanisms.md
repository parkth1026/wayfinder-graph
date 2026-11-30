# Fact: 三仓后台更新触发与生命周期

- 派遣问题：现场复核三仓前台、定时、手动、webhook、导入及无消费者/进程关闭后的更新行为，区分可借机制和适用边界。
- 完成：2026-11-30T11:57:07Z（香港19:57）。先以既有三仓报告找路径，再读实际源码；未联网、运行服务/测试或读取凭据。
- 固定HEAD（本次git rev-parse已核对，三个工作区均干净）：gh-dash=`90bfd6865347efa5a23922c38289dddb2fcd11f3`；Kaneo=`8f71e6468b6499f80f7aa07fce31df70b75a2e79`；wayfinder-maps=`c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0`。下列链接均绑定相应SHA。

## 查到的

| 来源 | 触发与范围 | 没有消费者或进程关闭后 |
| --- | --- | --- |
| gh-dash | TUI启动取当前视图的各section；手动刷新当前section或当前视图全部section；可配置定时，默认30分钟、设0关闭。定时不是只刷新当前选中Issue，也不是维护所有已连接仓库。[G1]、[G2]、[G5]、[G6]、[G7] | timer归Bubble Tea事件循环；退出走tea.Quit，程序Run返回。没有由这些路径支持的独立托盘守护/退出后同步。[G3] |
| Kaneo浏览器 | task列表进入时读取、窗口focus再取；详情hook进入时取，可选refreshWhileVisible的30秒轮询。项目WebSocket消息局部更新/失效；重连时重读，连续失败后30秒失效重读本地API。[K1]、[K2]、[K7] | hook卸载清理socket、ping、fallback及重连timer。浏览器取数结束不代表API服务结束；这些请求读取Kaneo自有任务库，不等于每次都拉GitHub/GitLab。 |
| Kaneo服务 | 平台webhook经签名/secret验证后分发更新本地库；API服务自有scheduler和worker，不以浏览器订阅人数为启动条件。[K3]、[K4]、[K8] | API存活且接收端可达时可处理入站；关API则停止scheduler、plugin jobs和worker。源码无“浏览器关闭就关API”绑定，也不证明桌面托盘监督。 |
| Kaneo导入 | GitHub由POST触发，每请求有界页量，实体/分页/待通知持久提交；Web fetcher收到202后带runId循环POST续页。GitLab另有编号分页导入。[K5] | GitHub“浏览器关后稍后调用可续”不等于脱离调用者自动跑完整个导入；不能把持久检查点称为持续后台全量同步。 |
| wayfinder-maps | GitHub更新需另行执行wayfinder-pull，用gh api生成本地.plan；阅读UI只在打开某图时每1.5秒查本地文件版本，变化才重读graph。HTTP graph每请求重新Load本地文件。[W1]、[W2]、[W4] | 离开图将currentEffort清空，poll不再发请求。Windows原生窗Run返回后主函数os.Exit；serve/浏览器fallback可保留HTTP进程，但服务本身没有GitHub同步循环。[W3]、[W5]、[W6] |

### 缓存、增量与预算的真实边界

- **gh-dash**：section保存PageInfo、TaskId与内存行；周期刷新将PageInfo清空，重新取列表起页，不是按updated水位持久增量。PR详情选中后富化并标IsEnriched；cachedClient仅设置/清除，不参与实际查询，不能据它声称HTTP实体缓存。已查internal/cmd未见按主体/主机统一预算协调代码。[G4]、[G8]、[G9]
- **Kaneo**：本地DB是自身任务事实；浏览器query cache与WS降低本地API读取，不替代上游镜像完整性。GitHub导入有持久cursor；普通webhook是事件驱动。scheduler每分钟的deferred edits/labels重放处理待恢复写入，不是周期拉取所有Issue；一秒worker发送的是实例outgoing webhook，不能说是平台入站轮询。[K4]、[K10]
- **Kaneo额度处理**：bounded GitHub import显式关闭Octokit throttle/retry，以readProviderPage解析限流等待；最多一次短等待重试，未知/过长等待返回暂停错误。普通Octokit走另一路；不能泛化为无重试或已有跨账号统一调度。[K6]、[K9]
- **wayfinder-maps**：pull先删旧目录再逐票取数，是重建文件缓存；不是原子增量提交。1.5秒本地version由mtime/文件数构成，UI还会在graph成功读取前推进lastVersion。已查采集脚本/阅读服务未见平台预算协调、条件验证器或持续远端重试协议。[W1]、[W2]、[W4]

## 可借鉴与不能借的边界

可提取：gh-dash的视图工作集、手动/定时同一入口、列表详情分层；Kaneo的事件失效、focus/重连补读、有界导入检查点、服务与浏览器生命周期分离；wayfinder-maps的廉价本地变化探测与采集/领域读取分离。

“额度有余量时尽量正常体验”可指导我们的候选调度：用户当前需要的资源优先、去重合批、事件/失效后局部补读，余量允许时及时维护约定后台工作集；收紧时延后冷任务。**这是本项目推论，三仓没有证明该组合的周期、完整度、预算协调或托盘常驻。**不能照抄30分钟/30秒/1.5秒作为我们的上游同步频率，后台范围及承诺仍由访谈决定。

## 未知项与没查的

- 未运行参考应用，未验证真实断线、后台窗口节流、关窗或崩溃恢复；以上是静态控制流，不是运行验收。
- 未检查外部部署、操作系统服务管理、webhook公网可达性及平台重投策略；不证明生产环境无人浏览时的最终送达。
- 未查SDK内部实现、实际额度/负载；未核验git.51vr.local配置，不把“有余量”当已取证事实。
- 不决定用户后台范围/通知义务、固定刷新周期或选型；不修改产品、manifest或tracker。

[G1]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L711-L735
[G2]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1767-L1779
[G3]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/cmd/root.go#L258-L266
[G4]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/issuessection/issuessection.go#L291-L395
[K1]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/queries/task/use-get-tasks.ts#L5-L21
[K2]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/use-project-websocket.ts#L180-L263
[K3]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/webhook-handler.ts#L13-L101
[K4]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/scheduler/index.ts#L49-L121
[K5]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/fetchers/github-integration/import-github-issues.ts#L10-L30
[K6]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/import/read-provider-page.ts#L4-L58
[W1]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/scripts/wayfinder-pull#L26-L95
[W2]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/web/js/screens.js#L44-L80
[W3]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/app_windows.go#L13-L42
[G5]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/config/parser.go#L360
[G6]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L328-L343
[G7]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/ui.go#L1529-L1553
[G8]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/data/prapi.go#L486-L602
[G9]: https://github.com/dlvhdr/gh-dash/blob/90bfd6865347efa5a23922c38289dddb2fcd11f3/internal/tui/components/prview/prview.go#L572-L585
[K7]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/web/src/hooks/queries/task/use-get-task.ts#L4-L14
[K8]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/index.ts#L437-L509
[K9]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/plugins/github/utils/github-app.ts#L33-L72
[K10]: https://github.com/usekaneo/kaneo/blob/8f71e6468b6499f80f7aa07fce31df70b75a2e79/apps/api/src/admin/webhooks/start-webhook-worker.ts#L1-L23
[W4]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/server.go#L95-L139
[W5]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/app.go#L12-L37
[W6]: https://github.com/rengwu/wayfinder-maps/blob/c252110ee01e36f4e17e4c9b0c6fc8cd1beb7aa0/cmd/wayfinder-maps/main.go#L60-L64
