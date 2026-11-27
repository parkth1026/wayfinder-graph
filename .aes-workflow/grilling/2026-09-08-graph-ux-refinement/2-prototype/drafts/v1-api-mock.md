<!-- draft v1 | published 2026-09-09T00:10:00+08:00
     用户意见：Windows读取；成员范围固定
     状态：待确认 -->
# Graph API 报文草稿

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

## 待确认的约定

- Q2锁定scope=membership，不提供切换为全可见的隐含参数。
- Issue权限不从membership推导；unchecked与readable明确区分。
- HTTP状态需与业务结局一致，错误不得返回成功空列表。最终闭集与现有errors.mjs对齐，避免第二套错误语义漂移。
- 任何报文和终端输出不得包含token、refresh token、CredentialBlob或堆栈中的请求header。
- 本文是未锁定结构草稿；最终命名可在保持语义前提下调整，不允许用报文例子代替真实请求验证。
