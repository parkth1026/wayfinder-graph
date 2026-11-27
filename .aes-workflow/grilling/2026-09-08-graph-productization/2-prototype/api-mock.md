<!-- CONFIRMED 2026-09-08: 用户锁定v5及既定需求；执行Agent改产品，不改对照物。旧draft元数据为历史来源。HTML为示例，不是运行验收证据。接口/命令例名的严格性在契约阶段裁决。 -->
<!-- draft v1 | published 2026-09-08
用户意见：尚未确认字段命名
状态：待确认 -->
# 接口报文草案

独立发行API候选，不直接替换旧prototype端点。窗口不得把“当前仓库”写成后端全局变量。所有业务请求指定projectId，后端固定auth；响应带backendId/sourceId/identityId，供检测错误路由，不包含token。

## 成功：后端身份
GET /api/backend
```json
{"backendId":"local-gitlab-a","source":{"platform":"gitlab","baseUrl":"https://gitlab.example.test"},"identity":{"id":"user-12","displayName":"reviewer"},"auth":{"status":"ready","provider":"existing-local-credential"},"capabilities":{"write":false}}
```

## 成功：显式图范围
GET /api/projects/42/graph?focus=89&kind=map
```json
{"backendId":"local-gitlab-a","projectId":"42","identityId":"user-12","snapshot":{"revision":"r12","lastSuccessAt":"2026-09-08T08:00:00Z","syncState":"idle"},"scope":{"kind":"map","focusIid":89,"complete":true,"shownNodes":2,"knownTotalNodes":2,"omittedNodes":0},"nodes":[{"iid":89,"title":"认证能力","state":"opened"},{"iid":90,"title":"协议调研","state":"closed"}],"edges":[{"from":90,"to":89,"kind":"membership","directional":true,"source":{"kind":"description","issueIid":90,"text":"Part of #89"}}]}
```
这里只展示字段例子；画面可以用归属容器表达membership，不等于所有边都画箭头。未知总数用null，不伪造0。

## 业务失败：认证不可用（401）
```json
{"error":{"code":"AUTH_REQUIRED","message":"未找到该实例的可用认证","retryable":true,"action":{"kind":"external-auth","label":"在外部工具登录后重新检测"}},"backendId":"local-gitlab-a"}
```
项目不可见/不存在用404 PROJECT_UNAVAILABLE，文案保持两种可能；权限不足且服务器明确返回时用403 PERMISSION_DENIED；Issue功能禁用用ISSUES_DISABLED，不能解释为零Issue。

## 用法错误（400）
```json
{"error":{"code":"INVALID_PROJECT_ADDRESS","message":"项目地址不属于当前后端实例","retryable":false,"action":{"kind":"edit-address","label":"修改地址或连接对应后端"}},"backendId":"local-gitlab-a"}
```

## 意外错误（502）
```json
{"error":{"code":"UPSTREAM_UNAVAILABLE","message":"暂时无法连接GitLab","retryable":true,"action":{"kind":"retry","label":"重新检测"}},"backendId":"local-gitlab-a"}
```
已有快照继续可读并标记stale；凭据失效/失权情形是否允许显示敏感缓存按身份边界处理，不把网络降级等同权限撤销。

## 约定来源
- 一后端一身份：Q10修订；不接受前端提交任意token或任意upstream URL。
- 项目地址不需clone：Q4/Q11。
- 窗口独立、同步共享：Q2补充；snapshot revision属于数据，viewport属于窗口。
- 只读与范围诚实：Q1/Q7/Q12；未知关系不补造。
- 字段名与错误code为候选，用户尚未锁定，契约阶段需结构校验。
