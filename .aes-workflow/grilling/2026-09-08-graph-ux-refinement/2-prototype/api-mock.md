<!-- V3确认投影 | 2026-09-08T17:53:24.907Z -->
**确认版·锁定。执行 Agent 改产品，不改对照物。** 以下为已定边界的语义/场景投影；不将模拟输出当实测，不新增精确路由名约束。

# Graph API 报文对照

这些是语义对照，不指定最终路由名，也未批准改变主仓contracts边界。产品实现沿原独立产品边界；任何实际wire schema适用规则须在契约中定清。示例不含真实token。

## 成员项目发现成功

请求：`GET /api/project-discovery?q=aes&cursor=first`

```json
{"scope":"membership","query":"aes","items":[{"id":101,"name":"aes-agent","pathWithNamespace":"neon/TWE/aes-agent","membership":true,"issueAccess":"unchecked"},{"id":202,"name":"aes-agent","pathWithNamespace":"research/agents/aes-agent","membership":true,"issueAccess":"unchecked"}],"nextCursor":"page-2"}
```

上游GitLab请求必须使用membership=true。nextCursor为不透明字符串或null；本地query与响应对应，过期响应不覆盖新查询。

## 空结果

相同请求，关键词无命中：

```json
{"scope":"membership","query":"no-match","items":[],"nextCursor":null}
```

不能拿items=[]表示网络失败或认证失败。

## 选中项目、访问检测

请求：`POST /api/project-selection`，body为 `{"projectId":101}`。

成功：

```json
{"project":{"id":101,"pathWithNamespace":"neon/TWE/aes-agent"},"membership":true,"issueAccess":"readable","initialSync":"pending"}
```

业务失败：非成员，即使公开可读也不进入本产品成员范围。

```json
{"error":{"code":"PROJECT_NOT_MEMBER","message":"当前仅支持成员项目","retryable":false,"action":"check-membership"}}
```

业务失败：成员存在，Issue读取失败。

```json
{"error":{"code":"ISSUE_ACCESS_DENIED","message":"当前身份无法读取该项目的 Issue","retryable":false,"action":"check-project-access"}}
```

## 凭据候选投影

候选发现属于Windows原生边界，是否经过HTTP由最终实现决定。投影输出：

```json
{"candidates":[{"candidateId":"local-1","sourceKind":"windows-glab","baseUrl":"http://git.example.test","identity":{"username":"chen","id":1001},"status":"verified"}],"defaultCandidateId":"local-1"}
```

candidateId为进程内不透明引用，不是Windows TargetName或secret。仅支持候选可被验证和选中；元数据不足时状态必须明确，不能擅自猜目标后发送credential。候选scope不扩展为所有Windows凭据。

## 用法错误与意外失败

非法项目输入：

```json
{"error":{"code":"INVALID_PROJECT_INPUT","message":"请输入项目路径或当前实例的项目地址","retryable":false,"action":"edit-input"}}
```

连接失败：

```json
{"error":{"code":"NETWORK_UNREACHABLE","message":"暂时无法连接 GitLab","retryable":true,"action":"retry"}}
```

凭据失效：

```json
{"error":{"code":"CREDENTIAL_REJECTED","message":"已有凭据已失效或被撤销","retryable":false,"action":"refresh-external-credential"}}
```

内部意外：

```json
{"error":{"code":"INTERNAL_ERROR","message":"请求未完成，请重试或查看诊断信息","retryable":true,"action":"retry"}}
```

## 语义约定

- Q2锁定scope=membership，不提供切换为全可见的隐含参数。
- Issue权限不从membership推导；unchecked与readable明确区分。
- HTTP状态需与业务结局一致，错误不得返回成功空列表。最终闭集与现有errors.mjs对齐，避免第二套错误语义漂移。
- 任何报文和终端输出不得包含token、refresh token、CredentialBlob或堆栈中的请求header。
- 本文固定语义，对最终内部路由名不作额外限制；最终命名可在保持语义前提下调整，不允许用报文例子代替真实请求验证。


## v2双平台修订（优先于上述v1继承行）

详见platform-scope.md，用户已确认本期为GitLab + GitHub.com，GHES不在本期。Windows原生凭据分别支持已知glab与gh账号格式；两平台保持独立实例/身份后端。GitHub参与仓库范围采用owner/collaborator/organization_member，保留token权限限制；排除PR，原生父子/阻塞关系保留来源、方向、分页及跨仓库身份。配额延迟、404不确定性、旧GitLab兼容须进入验收。v1中仅GitLab的文案与示例不是v2平台范围上限。

### GitHub后端身份报文例子

```json
{"backendId":"github-chen-local","source":{"platform":"github","baseUrl":"https://github.com","apiBase":"https://api.github.com"},"identity":{"id":"1001","username":"chen"},"scope":"participating-repositories"}
```

GitLab后端仍回platform=gitlab与明确GitLab API origin。API origin与网页origin不同，禁止简单在github.com后拼/api/v4。

### GitHub发现结果

```json
{"backendId":"github-chen-local","platform":"github","scope":"participating-repositories","query":"agent","items":[{"id":"101","name":"agent-tools","pathWithNamespace":"studio/agent-tools","issueAccess":"unchecked"},{"id":"202","name":"agent-tools","pathWithNamespace":"research/agent-tools","issueAccess":"unchecked"}],"nextCursor":null}
```

上游通过/user/repos affiliation取得参与集合，关键词作用于完整有权集合；不得因GitHub列表没有search参数而偷偷使用全网搜索。分页/首批加载尚未完成时另回discoveryState，不能用nextCursor=null假装穷尽。

### 原生关系与来源

```json
{"from":{"repositoryId":"101","issueNumber":85},"to":{"repositoryId":"202","issueNumber":86},"kind":"blocks","sources":[{"platform":"github","kind":"native-dependency"}],"availability":"available"}
```

原生父子kind=parent，Wayfinder归属kind=map-membership；不能把两种关系塞进同一个mapIid覆盖。遇冲突保留sources与conflict状态，公开表达而不猜。

### 配额延后

```json
{"syncState":"rate-limited","lastSuccessAt":"2026-09-09T00:40:00Z","nextAttemptAt":"2026-09-09T01:00:00Z","dataAvailable":true,"relationsComplete":false,"error":{"code":"RATE_LIMITED","message":"请求额度暂时不足，更新已延后","retryable":true,"action":"wait"}}
```

具体等待时间取响应限制，不从这个固定例子复制。404无法区分不存在/失权时availability=unavailable-or-unknown，不直接删除缓存对象或显示空关系；仍需遵守失权时不可展示未授权缓存的安全边界。
