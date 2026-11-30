# Fact: CLI优先传输的可确认合同与验证门

- 派遣问题：仅凭本机无凭据version/help及官方公开文档，核对gh/glab作为API传输的能力和未证实边界。
- 完成：2026-11-30T20:26:54.1705446+08:00
- 实际版本：`gh 2.97.0 (2026-07-31)`；`glab 1.123.0 (5686d74)`。宿主HEAD：`32bcd4252a5e0f82e7fbb7ca5d86fd826a4fe877`。
- 方法：执行上述version、api --help、gh help environment/exit-codes、glab --help；浏览以下一手文档。未调用auth、业务API或读取凭据。公开文档是滚动版本，不能据此把最新行为绑定到已安装二进制。

## 查到的

| 可确认事实 | 证据及边界 |
| --- | --- |
| 两者api都支持REST和graphql、显式--hostname、-X方法、-H头、JSON/stdin输入。添加field会改变默认方法为POST，不能省略方法后假设仍为GET。 | 本地api --help；[gh api][G]、[glab api][L]。只证明入口存在，不证明目标实例支持每个端点。 |
| 显式host不是显式账号。两者所查api选项没有账号选择参数。gh记录token环境变量优先于存储凭据；glab api文档列GITLAB_TOKEN、OAUTH_TOKEN优先次序。 | [gh环境][E]、[glab api环境][L]。子进程可隔离环境/配置的方向有依据；实际授权绑定、冲突变量清除、同主体不同grant隔离仍须验证，不能切全局active账号代替。 |
| gh -i承诺输出状态行和响应头；glab -i文字只承诺响应头。gh的一般退出码为0成功、1错误、2取消、4需认证，并提醒具体命令可另有代码。 | 本地help；[gh api][G]、[glab api][L]、[gh退出码][X]。不能仅据exitCode判304或写入结果；两者304/429/非JSON错误的实际stdout/stderr/退出码组合尚未核验。 |
| --paginate都是顺序拉到末页，不是固定页数批量；GraphQL要求endCursor与pageInfo。gh每页为独立JSON对象/数组，可--slurp外包；glab支持json/ndjson。 | 本地help；[G]、[L]。所查api没有max-pages选项。可由Node逐页控制页参数/游标；端点分页限制和每页成本仍须取证，不能把slurp当完整性证明。 |
| gh暴露--cache duration；glab所查api帮助未列同类flag。 | [G]与本地帮助。这不证明glab内部完全无缓存，也不证明CLI缓存与Node授权分区、ETag、强制刷新一致。是否采用需比较，不能叠两套不透明缓存。 |
| 当前glab公开api文档新增明确说失败不自动重试、429报等待指令；本机1.123.0帮助未出现这段保证。 | [L]。这是版本差异证据，不能推导本机所有路径无重试。gh所查api文档未给所有尝试的总上界；redirect、认证附加请求、底层重试仍未知。 |
| gh环境文档还列更新检查、扩展更新和遥测开关；本机help可见这些项。 | [E]。后台出口须考虑业务外流量，不能把一次CLI调用等同一次HTTP尝试。本轮未抓包，因此不声称本地help实际发了或没发后台网络包。 |
| Node支持windowsHide、AbortSignal；close在进程结束且stdio关闭后发生，exit时管道可能仍开着，kill成功不代表进程已退出。 | [Node进程文档][N]；现有`server/lib/adapters.ts:16`–`38`有windowsHide、kill计时和close回调，只是旧凭据适配执行器，不证明新传输合同已实现。 |

## 未知项与实施前验证门

- 绑定固定CLI版本，验证条件GET/304、HTTP错误与GraphQL errors、输出分帧、头/二进制/截断、stdin及非零退出；帮助文本不证明运行正确。
- 核对每个允许路径的内部重试、redirect与附加请求；有可验证上界才可保守预留。没有逐尝试hook就不能宣称逐HTTP事前硬准入，更不能用进程并发代替请求计费。
- 比较逐页spawn与真正有界批量：启动/内存成本、取消停止点、页间让权。未测量，不能先称任一种最优。
- 任务deadline含排队、spawn、I/O和重试；等待者deadline另算。Windows终止、子进程/管道收尾、close后释放槽位、输出上限与不确定写入需专项验证；取消本地进程不能证明撤销远端副作用。
- 若CLI无法提供所需语义或安全成本上界，应比较固定版本/限制路径、补可观测适配，以及同身份直接HTTP等候选，说明代价再讨论偏离。这里不选择替代传输。

## 没查的

未访问git.51vr.local、管理员配置、真实账号/Issue、认证或scope；未跑测试、计时、负载、mock服务器、进程取消实验，未读配置/凭据。未修改产品或其他访谈材料。公开文档及本地帮助只支持能力候选，实际计费、权限隔离、性能和故障合同仍是技术取证门。

[G]: https://cli.github.com/manual/gh_api
[E]: https://cli.github.com/manual/gh_help_environment
[X]: https://cli.github.com/manual/gh_help_exit-codes
[L]: https://docs.gitlab.com/cli/api/
[N]: https://nodejs.org/api/child_process.html
