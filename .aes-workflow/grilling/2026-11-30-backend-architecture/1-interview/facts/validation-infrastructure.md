# Fact: 现有验证基建

- 派遣问题：只读核对仓库现有测试命令、CI门、覆盖率工具、统一fixtures与冻结golden、功能/UI/live验证入口及其资源前提，形成后续验收途径候选池。
- 完成：2026-11-30T19:42:44+08:00。
- 核验版本：`32bcd4252a5e0f82e7fbb7ca5d86fd826a4fe877`；核验方式为源码与受跟踪文件清单静态阅读。**未运行任何测试、构建、浏览器、真实API或凭据读取。**

## 查到的

| 事实 | 证据出处 |
| --- | --- |
| 仓库已有独立`typecheck`、`build:web`、`acceptance`以及fixture/golden的PUBLIC_ONLY与FULL命令，不是只有手工验收。运行时要求Node>=24，开发依赖有TypeScript与固定Playwright 1.56.1。 | `package.json:8-24` |
| 所有测试输入必须通过`fixtures/index.mjs`统一访问，包含Issue场景与platformApi工厂；工作副本进入data/tmp，不能由测试运行更新冻结真值。 | `AGENTS.md:15-19`、`fixtures/index.mjs:1-3`、`docs/agents/fixtures.md:5-12`、`:29-31` |
| 改数据/加载器/布局须fixture门；改关系/规范化/Billboard或Graph消费者须golden门及相应行为检查。FULL依赖本机私有基线，缺失不能报告FULL通过。 | `docs/agents/fixtures.md:35-46`、`fixtures/check.mjs:1-9` |
| 活跃golden runner先检查冻结inventory，再对关系范围、筛选、非法输入、平台转换、归档证据和小图做断言，并包含输入篡改和语义反向修改的负控；其回执明确humanProductAcceptance为NOT_RUN。 | `docs/research/prototypes/2026-11-28-billboard-graph/check-golden.mjs:1-58` |
| `acceptance/run.mjs`强制suite/run-id/output，登记access/windows/discovery/graph/reading/sync/performance/release、identity/budget/latency/scheduling/supportability/ruler/typing、hub/graph-async/quota和ux系列。它会计算产品与测试源码digest及HEAD；存在suite命令不表示其全部都在本轮可跑或已通过。 | `acceptance/run.mjs:24-70`、`:76-123` |
| 受控功能与UI基建会启动真实产品后端、localhost mock GitLab及Playwright Chromium；ux基建可启动双平台mock与双后端。收集请求计数、trace和清理记录。不是仅调用业务函数的单元测试。 | `acceptance/lib/harness.mjs:8-83`、`acceptance/lib/ux-harness.mjs:10-84`、`acceptance/lib/browser.mjs:1-38` |
| ux系列默认先实际typecheck与前端构建；存在GRAPH_ACCEPTANCE_SKIP_WEB_BUILD旁路，后续验收需记录是否使用，不能仅凭npm命令名宣称包含构建。 | `acceptance/run.mjs:125-164` |
| 仓库有既有规格验证器，核对冻结输入、调用新跑的acceptance suite，再检查报告身份/HEAD/证据哈希等。可作为回执验证候选；历史规格不自动成为本轮后端承诺。 | `.aes-workflow/grilling/2026-09-08-graph-ux-refinement/3-contract/verify.mjs:9-42`、`README.md:96-103` |
| 已有确定性性能suite与测量辅助，会检查样本量、p95和预算；其中20项目、10000 Issue、500节点等是既有测试规模，不是本轮已由用户确认的负载目标。 | `acceptance/suites/performance.mjs:1-31`、`:37-60`、`acceptance/lib/perf-measure.mjs` |
| 现行源码确有冻结性能尺子：perf-measure保留20样本sorted[18]旧路径，也提供>=100样本最近秩新路径；BUDGETS为热切换120ms/筛选50ms/图交互180ms。latency新路径另有700项目发现冷3500ms/热50ms、launcher交出URL300ms、后端health2500ms及单轮写盘<=1的门。它们是当前脚本中的既存门，不可为让新方案通过而静默放宽，也不可仅凭旧数值宣称新增后台场景已定目标。 | `acceptance/lib/perf-measure.mjs:4-12`、`:158`；`acceptance/suites/latency.mjs:1-5`、`:25-33` |
| ruler套件会在隔离工作副本先跑未注入基线，再修改副本并要求相应suite非零且命中预期失败断言；仅进程崩溃不算尺子成功测红。该能力可复用，但注入代码与当前源码接缝匹配仍需运行时核验。 | `acceptance/suites/ruler.mjs:154-215` |
| 2026-09-11旧契约开头已声明部分由9/15契约取代：撤销本机ETag P11、启动职责/双池/Hub/停止语义有替代；不冲突条款声称继续有效，包括一身份一目录、精确Host/Origin、Retry-After不可绕、只读及启动预算等。旧目录3-contract当前只见contract.md与verify.txt，未发现该目录verify.mjs；“Ready”与旧verify.txt只能是历史记录，本轮不能据其断言跑通过。 | `.aes-workflow/grilling/2026-09-11-graph-backend-productization/3-contract/contract.md:1-29`；本轮`Get-ChildItem .../3-contract -File`只读目录清单 |
| 真实核对入口存在：`run-real.mjs`对git.51vr.local两个项目做只读比较；`run-real-m1.mjs`使用已登录的Windows gh/glab槽位，跨GitHub/GitLab读数据并包含发行包实体运行/启动复用/停止验证。运行这些会访问真实服务、消耗配额并创建本机产物，不适合当成无副作用静态检查直接运行。 | `acceptance/real-checks/run-real.mjs:1-38`、`:68-90`；`acceptance/real-checks/run-real-m1.mjs:1-9`、`:29-45`、`:112-124` |
| 某些受控suite仍依赖Windows原生功能：ux-credentials会向真实Windows凭据库写入唯一测试槽并精确清理；launcher检查调用cmd.exe，release测试有原生包/凭据环境要求，不能统称全部跨平台或完全无本机副作用。 | `acceptance/suites/ux-credentials.mjs:1-4`、`:77-88`；`acceptance/launcher-check.mjs:17-27`；`acceptance/suites/ux-release.mjs:287-297` |
| 阅读原型另有check-reading-state和check-data-evidence命令。reading-state在Node vm里检查状态/范围/相机，不声称DOM验证；浏览器旅程应使用另一个真实浏览器途径，不能以此脚本代替。 | `docs/research/prototypes/2026-11-28-billboard-graph/README.md:28-38`；`check-reading-state.mjs:1-17`、`:43-46` |
| 当前checkout无.github目录；受跟踪文件清单未找到GitHub Actions YAML、其他YAML CI配置或Jenkinsfile。package.json/acceptance/scripts/release未找到c8/nyc/Istanbul/Jest/Vitest代码覆盖率配置。名为coverage.json的现存文件描述场景覆盖，不能当作行/分支覆盖率报告。 | 本次静态命令`rg --files .github`、`git ls-files '*coverage*' '*yml' '*yaml' '*Jenkinsfile*'`、`rg -n 'coverage|c8|nyc|vitest|jest|istanbul|workflow|CI' package.json acceptance/run.mjs scripts release README.md`；`fixtures/issues/v1/coverage.json`与原型fixtures/coverage.json仅确认路径、未读取私有输入 |

## 验证基建候选池及代价

此处只提供途径，最终选择与判据留给需求/验收阶段。本轮没有执行以下任一途径。

| 途径 | 现有基础 | 真实代价与局限 |
| --- | --- | --- |
| 静态类型检查 | `npm run typecheck` | 需要Node/开发依赖；只能证明类型检查，不能证明HTTP运行时契约或恢复正确。 |
| 公共fixture/golden门 | `npm run test:fixtures`、`npm run test:golden` | 本机执行并写回执；覆盖冻结输入和既有语义，不包含私有输入或当前上游事实；不能重生成预期来消除失败。 |
| FULL fixture/golden门 | 对应`:full`命令 | 先具备完整私有基线；缺失须如实报不完整，不能用PUBLIC_ONLY冒充。 |
| 定向受控API/UI功能验证 | `npm run acceptance -- --suite <name> --run-id <id> --output <包外产物路径>` | 需Node、依赖、Chromium、回环端口和隔离数据根；按suite可能构建前端或使用Windows原生槽位，运行前检查副作用。现有cases只覆盖既有合同，v3的新授权分区/提交故障/unknown写回等仍需新增用例及可能的工厂能力，代价含扩充基建。 |
| 受控性能/请求预算测量 | performance/latency/budget/scheduling/quota等现有suite及perf-measure | 需要稳定机器与固定输入，记录样本/环境/源码身份；受控mock成绩不等于真实网络/CLI进程成本或平台限流符合性。新CLI隐藏尝试测量、后台资源常驻与断电恢复没有因存在这些suite而自动被覆盖。 |
| 真实双平台与发行包验证 | 两个real-check脚本及launcher/release suite | 需要Windows、有效授权、内网连通和可读项目，花真实API配额，可能构建/解压/启动进程/创建临时凭据槽。执行前须逐段复核路径与隔离条件，固定脚本里的旧账号/项目和既定输出位置不可盲目沿用。 |
| 用户真实旅程测试 | 产品/原型浏览器入口、截图/trace机制 | 需要用户按需求目标执行具体任务及判定；自动脚本不能替用户确认体验。当前尚未建立本轮专用旅程和质量阈值。 |
| 新增覆盖率或故障验证能力 | 目前未找到代码覆盖率门；v3判据尚未实现 | 如要求行/分支覆盖阈值、崩溃/断电故障序列或严格CLI请求成本证明，代价含新建/改造仪器与受控环境，不能套用一个已有测试名宣称已覆盖。 |

## 未知项

- 未查询远端分支保护、GitHub ruleset、外部Jenkins等服务；因此“仓库内没查到CI配置”不等于线上没有任何门禁。
- 未运行npm、浏览器或验证器，未检查本机Node依赖/Chromium可用性、私有fixture是否齐全及真实账号权限；本轮没有任何PASS回执。
- 未把历史规格的性能阈值和旧脚本硬编码项目视为本轮需求；新的运行规模、资源预算和体验目标须由访谈收敛。
- 现行预算门及旧契约继续有效声明构成兼容输入，但本轮是否明确沿用或修订哪些约束尚未知。尤其旧只读/进程与存储边界不能因新提案列出写回候选就视为已经被用户撤销；也不能让历史约束阻止用户重新裁决。需在访谈按会改变结果的边界处理，不把细节参数扔给用户猜。
- 未逐条审计所有acceptance断言和冻结规格的完整性；需要选中途径后再核对它是否真的覆盖目标，不能仅按suite名称认定覆盖。

## 没查的

- 不读取私有fixture正文、凭据或真实Issue内容，不运行网络请求、测试、构建、迁移、清理或数据采集。
- 不修改manifest、产品、fixtures、历史预期或验证脚本；本分片仅是事实与候选途径，不能替用户选择交付范围、性能目标和风险政策。
