# GitHub Windows 凭据复用事实调查

日期：2026-09-09，Asia/Hong_Kong。上游输入：用户明确本期也支持 GitHub。当前处于 aes-interview 事实调查，不是认证架构确认或产品实现。

范围：本机 gh 帮助、安全配置/认证元数据、GitHub CLI v2.97.0 及其依赖源码、官方 API 文档，以及 owner 后续明确授权的一次账号限定原生读取/API 验证（末节）。没有调用 gh auth token 或 --show-token，没有使用 CredEnumerate，没有登录、切换账号、刷新、提权或修改配置。所有源码仅在内存读取。本报告是本轮唯一写入文件。

## 已证事实：本机状态

- `gh --version`：`gh version 2.97.0 (2026-07-31)`；程序位置 `C:\Program Files\GitHub CLI\gh.exe`。
- 当前候选配置路径 `C:\Users\parking\AppData\Roaming\GitHub CLI\hosts.yml` 存在；只投影顶层 host 与 user/git_protocol 字段，得到 `github.com`、`parkth1026`、`https`。没有输出完整文件或任何 oauth_token 字段。
- `gh auth status --json hosts` 不加 --show-token，原返回仅在内存解析，按字段白名单输出：

```json
{"commandExit":0,"accounts":[{"host":"github.com","state":"success","active":true,"login":"parkth1026","tokenSource":"keyring","gitProtocol":"https"}]}
```

- 上述元数据探测工具 chunk：`ba7b01`。未输出原始 status、token 或 tokenScopes。认证成功依据是 `state=success`，不能只看退出码：本机帮助与[官方 auth status 手册](https://cli.github.com/manual/gh_auth_status)都说明 JSON 模式通常退出 0，即使账号认证存在问题。
- 本轮配置/状态输出只有一个 github.com 账号；未发现 GHES 已配置 host。这个结论局限于当前 gh 环境和所解析配置，不代表 Windows 系统没有任何其它 Git/GitHub 凭据。
- gh status 负责自身认证检查；后续原生定向探测已证明当前账号身份与最小仓库列表读取，具体见末节。Graph 产品完整能力验收仍为 NOT_RUN。

## 已证事实：官方 gh Windows keyring 约定

本轮按已安装版本核对，避免将当前主分支假设为本机版本。以下都是公开上游代码，不是本机密钥内容。

| 面 | 事实 | 精确证据 |
| --- | --- | --- |
| service 名称 | `gh:` 加 hostname | [config.go v2.97.0 第514–516行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L514) |
| 指定账号读取 | `keyring.Get(service, username)`，空 username 拒绝 | [第303–315行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L303) |
| 无账号槽 | `keyring.Get(service, "")` | [第297–300行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L297) |
| 当前账号优先级 | 先环境变量/明文配置；无 token 时按 ActiveUser 读账号 keyring；失败可回退无账号旧槽 | [第234–259行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L234) |
| 账号配置 | 多账号列表来自 hosts 下 users 的 key；指定用户可先读 keyring，再查该用户明文 oauth_token | [第493–511行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L493) |
| 安全存储失败 | 登录路径可回退到该用户的明文 oauth_token 配置 | [第353–384行](https://github.com/cli/cli/blob/v2.97.0/internal/config/config.go#L353) |
| keyring 包 | 内部包装 zalando/go-keyring，增加超时 | [internal/keyring/keyring.go 第1–57行](https://github.com/cli/cli/blob/v2.97.0/internal/keyring/keyring.go#L1) |
| 锁定版本 | go-keyring v0.2.8 | [go.mod 第59行](https://github.com/cli/cli/blob/v2.97.0/go.mod#L59) |
| Windows target | `service + ":" + username` | [go-keyring v0.2.8 第96–99行](https://github.com/zalando/go-keyring/blob/v0.2.8/keyring_windows.go#L96) |
| 类型/编码 | GenericCredential；写入为 Go string 的原始 byte[]，读取 blob 后直接转回 string | [Windows 实现第13–22行](https://github.com/zalando/go-keyring/blob/v0.2.8/keyring_windows.go#L13)、[第44–47行](https://github.com/zalando/go-keyring/blob/v0.2.8/keyring_windows.go#L44) |

由此推导，当前账号的**候选精确 TargetName** 为 `gh:github.com:parkth1026`；无账号旧/active 槽为 `gh:github.com:`。对于一般已配置 GHES host，账号槽同理是 `gh:<enterprise-host>:<username>`。后续末节定向探测确认当前账号槽实际可读；旧槽与 GHES 仍只有源码证据。

对于 token 的常规 ASCII/UTF-8 内容，adapter 应按上述原始字节字符串处理，不能把它统一当成 UTF-16。存储格式是 gh/依赖版本绑定实现，未找到将其保证为永久稳定公共接口的官方契约。

## 原生直接读取可行性：判断与范围

**判断：可行，可将 gh.exe 从凭据读取的运行依赖中移除；末节已补齐当前 GitHub 账号原生读取、/user 和最小仓库列表现场验证。** 支撑：gh 使用与已验证 glab 路径相同版本的 go-keyring Windows GenericCredential；[Microsoft CredReadW](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw)允许按精确 TargetName 从当前登录会话读取该类型凭据。前一轮 glab 实测不能替代 GitHub 能力验收；本轮探测仍不覆盖 Issue 读取与完整产品旅程。

关键边界：

1. 已知 host/账号可以定向读取，候选列表可以来自 gh 的无密钥配置元数据；本轮没有全系统凭据枚举。
2. 多账号不能只锁 host。固定后端应绑定 platform + host + 经 API 验证的 user id；不要把 `gh:<host>:` 当前槽当作永远对应同一身份。外部 gh auth switch 不应静默改变已运行 Graph 的身份。
3. “gh 报 keyring”证明来源，不证明任何原生 reader 已实现正确格式、身份校验、生命周期或发行兼容。
4. 仅支持 Windows Credential Manager 无法覆盖仅存在环境变量、明文配置、其它 store、缺凭据或失效凭据的环境；是否兼容这些来源仍待范围裁决。不能在原生路径失败后偷偷选择其它账号或来源。
5. token 存储读取、API 身份验证、仓库/Issue 权限、凭据续期属于不同责任。取得 blob 不是认证成功；没有登录/refresh 行为就不能承诺自动修复过期或权限不足。

## github.com / GHES / GCM 区别

- **github.com 与 GHES 是不同服务目标。** [gh auth login](https://cli.github.com/manual/gh_auth_login)支持指定 GitHub host，默认 github.com，并给 Enterprise host 示例。标准 github.com REST API 基址是 `https://api.github.com`，标准 GHES 是 `http(s)://<HOSTNAME>/api/v3`；不能沿用 GitLab 的 `/api/v4` 或把浏览器 host 一律拼成 api.<host>。[GitHub REST 入门](https://docs.github.com/en/enterprise-cloud%40latest/rest/guides/getting-started-with-the-rest-api)、[GHES 3.18 REST 入门](https://docs.github.com/en/enterprise-server%403.18/rest/using-the-rest-api/getting-started-with-the-rest-api?tool=cli)。
- **git_protocol 不是 API 协议元数据。** gh 源码 374–379 行和 auth login 文档将其定义为 Git 操作协议，不能从 ssh/https Git 配置推断 GHES API 目标或 CA/代理策略。本期“支持 GitHub”是否包含任意 GHES 版本/自签证书/企业网络，目前未裁决；本机没有可供验证的 GHES 配置。
- **gh 与 GCM 不是同一命名空间或编码。** gh 使用 `gh:<host>:<username>`、原始字节；GCM 常见 `git:https://github.com` 或带账号/path 的 TargetName，Windows blob 使用 UTF-16。[GCM WindowsCredentialManager 源码](https://github.com/git-ecosystem/git-credential-manager/blob/main/src/shared/Core/Interop/Windows/WindowsCredentialManager.cs)。GCM 的 namespace、account、useHttpPath 和 credentialStore 均影响查找；Windows 也可以使用 dpapi 等其它 store。[GCM 配置](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/configuration.md#credentialcredentialstore)。
- **“已能 Git clone”不证明 Graph 所需 GitHub API 权限。** GitHub fine-grained PAT 的资源与 API 权限分别限定；Metadata/Issues 等端点权限须按产品实际读取的仓库与接口核验。[GitHub 细粒度 token 权限文档](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)。本轮没有查询任何真实仓库或 Issue。

## 对后续访谈的影响（判断，未裁决）

- 本期新增 GitHub 后，候选连接应显式显示平台、服务地址、账号；只有一个可用候选时 Enter 确认仍成立，但不能只按“host 条数”决定唯一身份。
- 若目标是“用户已有 gh/glab 登录就可直接用，运行不要求 CLI”，Windows adapter 可以保留各来源明确的格式适配；共享 Windows 调用层不应揉成一个对所有 provider 通用的字符串猜测器。
- GCM 来源兼容、环境/明文回退、GHES支持范围、认证失效后的外部处置均属于用户可见边界；“本期 GitHub”不自动意味着全部都支持。

## 未知 / 未执行

- 当前账号精确 CredRead、/user 与最小仓库列表：末节已执行；其它账号/旧槽/Issue API 与产品 UI 为 NOT_RUN。
- 当前 token 类型、精确权限、过期时间、私有仓库覆盖、SSO 授权、GitHub App token/refresh 生命周期：未调查。
- GCM 真实凭据和 gh 以外的 Windows 凭据：未读取、未枚举。
- GHES、多个 gh 账号、环境变量覆盖、明文 token fallback、旧 key 迁移、干净 Windows 打包：未测试。
- 产品仍是当前 GitLab 实现；没有为 GitHub 修改产品、manifest 或现有契约。

## 后续授权的一次严格定向原生探测

owner 明确授权：仅当前 github.com 恰好一个账号时，读取精确 `gh:github.com:parkth1026`；token 仅在同一进程内存访问 HTTPS /user 与一次最小 /user/repos；禁止其它枚举、重定向、输出 secret 和任何认证状态写操作。

执行前再次以 `gh auth status --hostname github.com --json hosts` 在内存白名单核验：账号数 1、账号 parkth1026、state=success。gh 仅用于元数据前置确认，没有用于提取 token。

内联 PowerShell/C# P/Invoke：一次 CredReadW（Generic 类型），按 UTF-8 原始字节读取，仅以下两个请求；`MaximumRedirection=0`，错误仅输出分类/HTTP 状态。

- `GET https://api.github.com/user`，返回 login 与已确定账号比较。
- 身份一致才执行 `GET https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&per_page=1&page=1`，仅输出条数，不输出真实仓库名称。

工具 chunk `45920b`，进程退出 0，精确结果：

```json
{"startedAt":"2026-09-09T00:33:18.7961848+08:00","accountCount":1,"credentialFound":true,"tokenSource":"Windows CredReadW","identityMatches":true,"userHttpStatus":200,"repoHttpStatus":200,"repoCount":1,"errorCategory":null,"finishedAt":"2026-09-09T00:33:21.0099014+08:00"}
```

探针为 inline，没有落盘脚本或脚本 hash；不调用 gh token，不设置密钥环境变量，不输出 token 长度/片段/header/原始异常，不写配置或 credentials。finally 清空 byte[]、执行 CredFree，单次进程结束。未读取无账号槽、refresh token、GCM 或任何其它凭据。

**结果界限：当前 Windows 用户的 GitHub 账号凭据可直接读取，身份和一次仓库列表访问均成功。** 可以据此确认移除 gh.exe 凭据提取运行依赖在本机可行；不能宣称 GHES、多账号、失效处理、Issue/讨论/关系 API 或产品发行验收已通过。
