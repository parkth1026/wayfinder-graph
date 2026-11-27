# Graph 启动、认证与项目发现事实

调查日期：2026-09-08。范围：当前工作区源码、原 productization 访谈/契约、本机 glab 帮助与最小只读探测。未启动、停止或修改产品；未显示、保存或修改 token；未改动 glab 配置或 Windows 凭据。

## 已确认事实

1. **GitLab 与 Windows Credential 不是二选一依赖。** GitLab 是数据/API 与身份验证来源；Graph 正式启动选择 glab 认证适配器，先调用 `glab --version`，再调用 `glab auth status --hostname <host> --show-token`，将捕获的 token 留在后端内存，随后后端直接发起 GitLab REST 请求。Graph 自己没有调用 Windows Credential Manager API。证据：`products/graph/server/lib/adapters.mjs:42-59`；`products/graph/server/lib/api.mjs:125-161`；`products/graph/server/lib/client.mjs:12-45`。Windows Credential Manager 可以是 glab 的凭据存储来源，不能解释成 Windows 登录自动获得 GitLab 权限。
2. **本机当前确实是 keyring 来源。** `glab --version` 返回 `1.113.0 (d628813)`；对 `git.51vr.local` 执行不含 `--show-token` 的 auth status，在内存中仅投影状态，结果 `exitCode=0, loggedIn=true, keyringSource=true, environmentSource=false`。没有输出原始 status。这个事实仅绑定本次进程环境，不能推断所有启动环境均同源。
3. **启动器当前没有实例发现。** 无 `data/backend.json` 时，Graph.cmd 显示“使用本机 glab 已有认证”，然后要求填写 GitLab URL 和端口；仅端口提供空输入默认值 8176。已有 backend.json 时直接启动，不重问地址。证据：`products/graph/release/build.mjs:32-48`。`--init-gitlab` 将用户输入解析为 baseUrl 与 auth.host，不查 glab 的已配置实例。证据：`products/graph/server/index.mjs:41-51`。
4. **可安全列出与 glab 相关的配置地址，不必枚举全部 Windows 凭据。** 本机 `glab auth status --help` 明确有 `--all`（检查全部已配置实例）和 `--hostname`（检查指定实例）；本机 glab config 帮助没有独立 host-list 子命令。只读解析 `%LOCALAPPDATA%/glab-cli/config.yml`，仅输出 hosts 节下 host key 和 api_host/api_protocol/git_protocol，得到 `gitlab.com / https`、`git.51vr.local / http`。未输出 user/token 或其它配置。**配置存在不等于认证可用**；本次只验证后者 git.51vr.local 的状态，没有验证 gitlab.com。后续实现须尊重 glab 实际配置路径解析，不能只硬编码本机路径。
5. **后端一实例一身份已有实现。** 认证成功后将用户 id/username 写入 expectedIdentity，后续检测到 id 改变则拒绝；错误时凭据清空。证据：`products/graph/server/lib/api.mjs:125-154`；`products/graph/server/lib/adapters.mjs:64-70`。应保留这个边界，实例候选选择不是在已运行后端中静默换身份。
6. **现有“项目列表”只列 Graph 已保存的常用仓库。** GET `/api/projects` 返回 `this.projects.map(...)`，不是 GitLab 项目发现；POST 要求用户先提供 URL，调用上游 getProject 查询一个具体项目，然后保存本机 projects.json。证据：`products/graph/server/lib/api.mjs:268-327`。GitLab client 只有 getProject，没有 enumerate/searchProjects。证据：`products/graph/server/lib/client.mjs:40-45`。
7. **UI 没有项目关键词搜索。** 对话框显示现有常用仓库按钮与“添加项目地址”输入；空列表只提示“常用仓库为空”；检测成功即加入并切换。证据：`products/graph/web/index.html:92-103`；`products/graph/web/app.mjs:894-916,1005-1027`。
8. **真实实例支持最小项目关键词查询。** 只读执行 `glab api 'projects?search=aes&simple=true&per_page=5&page=1' --hostname git.51vr.local`，退出 0，返回 5 条，投影 id/path 为：2390 neon/TWE/aes-agent；2386 neon/TWE/aesmsfsimporter；2373 neon/TWE/aesdatatool；2366 neon/TWE/aes-agent-old；2347 neon/aes-workflow。这证明当前身份下真实项目关键词 API 可用，不能据此宣称全量、分页、所有命中 Issue API 权限或产品搜索体验已通过。
9. **原契约曾主动缩小成地址入口，当前需求是修订这个产品决定。** 原访谈 `1-interview/context.md:131` 记 Q4=A 手动添加项目地址并保存常用仓库；`:114` 明写“不自动新增全量项目发现功能”；契约 `3-contract/contract.md:36` 锁地址/常用仓库，`:50` 锁凭据适配器边界且不枚举无关凭据。路径前缀均 `.aes-workflow/grilling/2026-09-08-graph-productization/`。不能把现在新增实例候选/项目搜索解释成原来已实现。

## 额外 UX / 一致性缺口（源码证据）

- 服务端解析失败文案说“也可直接填 team/project”，但实际 `new URL(address)` 失败即抛错；前端也原样发送，没有路径补全。证据：`products/graph/server/lib/api.mjs:292-298`；`products/graph/web/app.mjs:1007-1015`。这是现有文案承诺与实现不一致。
- 缺认证时 UI 展示的 `glab auth login --hostname ...` 未带当前实例 API 协议；本机配置实际为 http，指导能否正确重建需验证。证据：`products/graph/web/app.mjs:1022-1025`。这是待核验风险，不把它直接记为现网失败。
- 当前项目添加只检查项目详情与 `issues_enabled !== false` 后保存；没有在该接口内读取 Issue API 证明可读，虽然 UI 文字承诺“Issue API 有权读取即可加入”。证据：`products/graph/server/lib/api.mjs:308-327`；`products/graph/web/index.html:102`。实际权限失败可能要等首次同步才暴露。
- 当前只传入主机与手填 baseUrl，未体现 glab 配置 api_host 与 git host 不同的情况。实例发现需保留协议/API 目标，避免把每个 host 拼成 https。

## 判断与建议（未作为用户已裁决）

- 实例选择建议基于 glab 已配置目标，展示目标/认证状态；唯一可用候选可用 Enter 确认，多候选提供序号/键盘选择，并保留新增地址入口。配置模板/失效项不应默认视为可用；不要读取无关 Windows 凭据。
- 项目发现建议在绑定身份权限内调用服务端关键词搜索，返回名称与 namespace 路径，支持分页/取消过期请求，选择后沿用加入常用/首次同步路径；地址输入作为补充。仅显示最近常用不足以满足用户“列出来关键词搜索”的新要求。
- 空候选、未安装 glab、认证失效、网络失败、无搜索命中、无权限/Issue 禁用、重名项目、已有绑定/首次绑定、多后端隔离、重复打开与端口冲突均应进入后续影响面扫描；本报告没有判断它们当前已完整实现。

## 未知 / 没查

- 未运行 Graph.cmd，也未完成真实浏览器首次启动与项目添加旅程；本报告为事实调查，不是 UX 验收。
- 未验证其它 Windows 用户/干净机器、其它 glab 版本、环境变量覆盖、不同 api_host、反向代理子路径、端口冲突、已存在后端重复打开。
- 未枚举 Windows Credential Manager；未读取或输出原始 token；未为 gitlab.com 做远程认证探测。
- 真实搜索仅第一页 5 条样本；未测全量分页、模糊匹配语义、成员/公开可见项目范围与每个返回项目 Issue API 读取权限。
- 原产品化契约关于 TS/视觉权威性不在本报告责任范围。

## Q1 追问：能否直接读取 Windows Credentials，避免依赖 glab / gh

用户原话：`直接读取 windows credentials 里的验证可行吗？ 不行就再问 glab 与gh`。以下为可行性研究与经 owner 明确授权的严格定向探测，不代表已经替用户确认新的认证架构。

### 结论与本机实测

**可以。本机已经在不调用 glab.exe 的情况下，直接读取该实例的 Windows Generic Credential，再成功验证 GitLab 身份及最小项目关键词查询。** 不需要因“Windows 只能存不能读”退回 glab/gh；那种判断不成立。

2026-09-08，单次 PowerShell 进程通过 C# P/Invoke 调用 `Advapi32!CredReadW`，候选严格限定为上游代码证实的该实例两个名字：`glab:git.51vr.local:token:` 与 `glab:git.51vr.local:`；第一个即命中，未读取第二个，未调用 CredEnumerate。CredentialBlob 仅在本进程内存按 UTF-8 解码，用请求 header 发往已经配置的 `http://git.51vr.local`，禁止 HTTP 重定向。只发以下两次只读请求：

- GET `/api/v4/user`。
- GET `/api/v4/projects?search=aes&simple=true&per_page=1&page=1`。

工具返回（exec command chunk `452700`，进程退出 0）：

```json
{"credentialFound":true,"credentialSource":"Windows CredReadW","glabInvoked":false,"targetFormat":"current","userHttpStatus":200,"username":"piaotonghu","searchHttpStatus":200,"searchCount":1,"errorCategory":null}
```

未输出 token 长度、片段、header、原始异常或原始凭据；未写环境变量、凭据文件或配置；未写入/轮换/删除凭据。finally 清空 byte[] 并执行 CredFree，进程随后结束。探测代码通过工具参数内联执行，没有落盘脚本，因此无脚本文件 hash。本结果是当前用户/实例/凭据格式的原生读取与 API 可用性证据；不是发行包兼容性或 UI 验收。

### 主源证据

1. **Windows 允许应用直接读取当前登录会话的凭据。** `CredReadW(TargetName, Type, 0, ...)` 按精确名称读取；不是必须经保存凭据的那个 CLI 才能调用。官方同时定义未找到、无对应登录会话等失败。参见 [Microsoft CredReadW](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw)。
2. **发现可限定前缀，不必扫描全部 Windows 凭据。** `CredEnumerateW` 的 Filter 支持前缀加 `*`；NULL 才意味着全部。注意该 API 返回完整 CREDENTIAL 结构，不能把它宣传成操作系统提供的“仅元数据接口”；产品 helper 应只向调用方投影候选信息，并尽快释放原生结果。本轮没有调用这个 API。参见 [Microsoft CredEnumerateW](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credenumeratew)。
3. **glab 的准确存储命名与兼容层。** 已读取 [glab v1.113.0 config.go](https://gitlab.com/gitlab-org/cli/-/blob/v1.113.0/internal/config/config.go#L354)：354–358 行生成 `glab:<hostname>:<key>`；383–418 行先新 key、再旧 key，token 旧 key 是 `glab:<hostname>`；262–299 行处理 use_keyring、配置文件及兼容回退。其 [go.mod](https://gitlab.com/gitlab-org/cli/-/blob/v1.113.0/go.mod) 锁 `github.com/zalando/go-keyring v0.2.8`、`github.com/danieljoos/wincred v1.2.3`。
4. **最终 Windows TargetName 和数据编码。** [go-keyring v0.2.8 Windows 实现](https://github.com/zalando/go-keyring/blob/v0.2.8/keyring_windows.go#L13) 13–22 行通过 wincred.GetGenericCredential 返回 blob 字节字符串；44–46 行用 password 的原始字节存储；97–98 行追加 `":" + username`，glab 的 username 参数为空，因此产生本轮实测成功的末尾冒号。配套 [wincred v1.2.3](https://github.com/danieljoos/wincred/blob/v1.2.3/wincred.go#L24) 24–31 行读取 GenericCredential。这些是版本绑定实现证据，不能当作所有未来版本不变的公共协议。
5. **GCM 是另一套存储约定。** [GCM WindowsCredentialManager](https://github.com/git-ecosystem/git-credential-manager/blob/main/src/shared/Core/Interop/Windows/WindowsCredentialManager.cs) 展示 namespace/service/account 组合 TargetName、Generic 类型和 UTF-16 blob；[GCM 配置文档](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/configuration.md#credentialcredentialstore) 说明 Windows 默认 wincredman，也可配置 dpapi 等其它 store。其 useHttpPath、账号、协议会改变 key，因此 `git:https://host` 不是全部情形。不能使用 glab 的 UTF-8 解码规则读取所有 GCM 条目。本轮未读取任何 GCM 凭据。
6. **Git 权限不等于 Issue API 权限。** [GitLab access token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/) 区分 read_api、read_repository、write_repository。拿到某个 GCM 密钥或能 clone/push，不能推断 `/user`、项目发现、Issue/讨论 API 都可用；需要按目标能力验证。
7. **主机名不足以恢复完整连接。** [glab config](https://docs.gitlab.com/cli/config/) 分开记录 api_host、api_protocol，以及 OAuth client_id 等配置。直接读 `glab:<host>:token:` 不会给出协议、独立 API host、子路径或 CA 配置；实例发现应使用无密钥配置元数据或明确目标配置，不能猜 https 后向未知地址发送密钥。
8. **读取当前 access token 不等于接管生命周期。** [GitLab OAuth API](https://docs.gitlab.com/api/oauth2/#authorization-code-with-proof-key-for-code-exchange-pkce) 明确 refresh 会使旧 access/refresh token 失效并返回新令牌。原生读取可复用当前有效值，但不能自动完成首次登录、权限提升、失效 PAT 更新或 OAuth 续期。若产品今后自行刷新外部工具管理的 OAuth，就承担协调刷新、持久化和兼容责任；这会超出“只读复用既有凭据”的边界。本轮没有读取 refresh token 或做 OAuth 操作。
9. **gh 不是 GitLab 备用认证器。** [gh auth login 官方手册](https://cli.github.com/manual/gh_auth_login) 明确认证对象是 GitHub host（github.com 或 Enterprise host）；glab 面向 GitLab。未来若支持 GitHub，可考虑 gh 对应的凭据适配器，但不能把当前 GitLab 认证失败交给 gh 解决。

### 可行性边界与下一步待定项

- 可以将“Graph 运行时无需 glab.exe，复用 Windows 中已知格式的可用凭据”作为候选需求；本机实验已经闭合，Windows-only 的原生 adapter/helper 仍需工程实现与发行验证。
- 原生读取降低用户安装 CLI 的前置依赖，但将存储格式识别、编码、连接元数据、错误分类和兼容维护移到产品；沿用 CLI 则由 CLI 维护这些逻辑，但保留安装/PATH/版本依赖。
- 尚未裁决直接支持哪些来源：只支持 glab 已存 Windows 凭据，还是也支持 GCM、gh 等已知格式。不能把“直接 Windows 读取”自动扩展成“所有凭据、所有平台、所有 Git 登录都能用”。
- 尚未裁决无可用凭据/权限不够/过期时用户应走哪个外部配置流程；本轮没有证明用户当前 token 属于 PAT 或 OAuth，没有测生命周期。
- 唯一候选 Enter 与多候选列表可以使用本地候选发现，但“可用候选”必须经过明确目标、身份和必要 API 能力核验；读到 blob 本身不证明有效登录。
- 仍未测其它 Windows 用户/版本、glab 历史 key、GCM 账号/路径、多实例、失效 token、OAuth 更新、干净 Windows 发行包。没有扩大此次定向探测。
