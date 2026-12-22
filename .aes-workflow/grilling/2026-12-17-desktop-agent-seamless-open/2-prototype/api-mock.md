# 接口与机器契约报文对: 2026-12-17-desktop-agent-seamless-open

**修订版 V2 · 锁定。** 2026-12-17，按本轮复审建议更新。以下均为约定示例。

## 1. `wayfinder open --json` 输出报文契约

### 1.1 成功：已核对原始页、工作树及身份，唯一连接且项目已收录，直接打开阅读器（退出码 `0`）

请求（命令行）：
```text
node launcher/wayfinder.ts open "https://git.51vr.local/group/proj/-/issues/42#note_9" --target orca --json
```

响应（`stdout` JSON，`ok: true`）：
```json
{
  "ok": true,
  "resolution": "direct",
  "target": {
    "kind": "issue",
    "platform": "gitlab",
    "host": "git.51vr.local",
    "projectPath": "group/proj",
    "projectId": 2390,
    "iid": 42
  },
  "hub": {
    "port": 17600,
    "coldStarted": false
  },
  "connection": {
    "connectionId": "wayfinder-graph-gitlab-git_51vr_local-7",
    "startedNow": true
  },
  "destinationUrl": "http://127.0.0.1:17600/c/wayfinder-graph-gitlab-git_51vr_local-7/?project=2390&view=graph&issue=42",
  "delivery": {
    "surface": "orca",
    "action": "reused-origin-tab",
    "browserPageId": "page_8f21a"
  }
}
```

### 1.2 成功：唯一连接但项目尚未收录，进入前端确认弹窗（退出码 `0`）

请求：
```text
node launcher/wayfinder.ts open "https://github.com/octocat/hello-world/issues/7" --target print --json
```

响应（`stdout`，`ok: true`，`projectId: null`）：
```json
{
  "ok": true,
  "resolution": "confirm-add-project",
  "target": {
    "kind": "issue",
    "platform": "github",
    "host": "github.com",
    "projectPath": "octocat/hello-world",
    "projectId": null,
    "iid": 7
  },
  "hub": {
    "port": 17600,
    "coldStarted": true
  },
  "connection": {
    "connectionId": "wayfinder-graph-github-github_com-42109",
    "startedNow": true
  },
  "destinationUrl": "http://127.0.0.1:17600/c/wayfinder-graph-github-github_com-42109/?project=octocat%2Fhello-world&view=graph&issue=7",
  "delivery": {
    "surface": "print",
    "action": "printed",
    "browserPageId": null
  }
}
```

### 1.3 成功：同 host 多账号歧义，进入 Hub 带目标选择页（退出码 `0`）

请求：
```text
node launcher/wayfinder.ts open "https://git.51vr.local/group/proj/-/issues/42" --target browser --json
```

响应（`stdout`，`ok: true`，`connection: null`）：
```json
{
  "ok": true,
  "resolution": "pick-connection",
  "target": {
    "kind": "issue",
    "platform": "gitlab",
    "host": "git.51vr.local",
    "projectPath": "group/proj",
    "projectId": null,
    "iid": 42
  },
  "hub": {
    "port": 17601,
    "coldStarted": false
  },
  "connection": null,
  "destinationUrl": "http://127.0.0.1:17601/?openHost=git.51vr.local&openProject=group%2Fproj&openIssue=42&openView=graph",
  "delivery": {
    "surface": "browser",
    "action": "opened-system-browser",
    "browserPageId": null
  }
}
```

### 1.4 用法/输入拒绝：传入 PR/MR 链接、非法 URL 或多 Git Remote 歧义（退出码 `2`）

请求：
```text
node launcher/wayfinder.ts open "https://github.com/parkth1026/wayfinder-graph/pull/106" --json
```

响应（`stdout` 在 `--json` 下输出结构化错误，非 `--json` 下输出可读行到 `stderr`；退出码 `2`）：
```json
{
  "ok": false,
  "error": {
    "code": "UNSUPPORTED_PR_MR_URL",
    "message": "Pull Request / Merge Request 链接不在 Wayfinder Issue 阅读范围。",
    "retryable": false,
    "candidates": null
  }
}
```

多 Git remote 歧义时（退出码 `2`）：
```json
{
  "ok": false,
  "error": {
    "code": "AMBIGUOUS_GIT_REMOTE",
    "message": "当前仓库未配置 origin 且存在多个 git remote，请用 --remote <name> 指定。",
    "retryable": false,
    "candidates": ["fork", "upstream"]
  }
}
```

### 1.5 运行时意外错误：Hub 冷启动失败（退出码 `1`）

请求：
```text
node launcher/wayfinder.ts open --cwd "G:/GIT/AI_WorkFlow/wayfinder-graph" --json
```

响应（退出码 `1`）：
```json
{
  "ok": false,
  "error": {
    "code": "HUB_START_FAILED",
    "message": "本机端口 17600–17609 均被外部进程占用，Hub 无法绑定端口。",
    "retryable": true,
    "candidates": null
  }
}
```

---

### 1.6 无连接

`node launcher/wayfinder.ts open "https://gitlab.corp.local/a/b/-/issues/3" --target print --json` 返回 0。

```json
{
  "ok":true,"resolution":"add-connection",
  "target":{"kind":"issue","platform":"gitlab","host":"gitlab.corp.local","projectPath":"a/b","projectId":null,"iid":3},
  "hub":{"port":17601,"coldStarted":false},"connection":null,
  "destinationUrl":"http://127.0.0.1:17601/?openHost=gitlab.corp.local&openProject=a%2Fb&openIssue=3&openView=graph&add=1",
  "delivery":{"surface":"print","action":"printed","browserPageId":null}
}
```

### 1.7 工作区项目

`node launcher/wayfinder.ts open --target orca --json` 在工作区命中，返回 0。

```json
{
  "ok":true,"resolution":"direct",
  "target":{"kind":"project","platform":"github","host":"github.com","projectPath":"parkth1026/wayfinder-graph","projectId":1001,"iid":null},
  "hub":{"port":17600,"coldStarted":false},"connection":{"connectionId":"wayfinder-graph-github-github_com-42109","startedNow":false},
  "destinationUrl":"http://127.0.0.1:17600/c/wayfinder-graph-github-github_com-42109/?project=1001&view=graph",
  "delivery":{"surface":"orca","action":"reused-wayfinder-tab","browserPageId":"page_9021"}
}
```

### 1.8 导航前目标发生变化

与 1.1 相同的请求，原标签地址已改变。未导航时退出 1，插件提示显式选择。若宿主无法确认是否已执行，先核对结果，不自动重发。

```json
{"ok":false,"error":{"code":"ORCA_CLI_FAILED","message":"当前页面已变化，请重新选择目标。","retryable":false,"candidates":null}}
```

## 2. 安装与卸载指引

`node launcher/wayfinder.ts setup orca --json` 返回 0。路径和版本为示例。指引阶段没有授权指纹，保留 approveCommand 字段并置 null。安装命令仅由用户主动执行，若插件系统未开启则说明现状，不静默开启。

```json
{
  "ok":true,"mode":"install-guide","pluginDir":"G:\\Wayfinder\\integrations\\orca-wayfinder",
  "pluginId":"local.wayfinder-orca","orcaDetected":true,"orcaVersion":"1.4.311",
  "validated":true,"installed":false,"capabilities":["workspace:read"],
  "installCommand":"& 'C:\\Orca\\orca.exe' plugin install 'G:\\Wayfinder\\integrations\\orca-wayfinder' --json",
  "approveCommand":null,"uninstallCommand":"& 'C:\\Orca\\orca.exe' plugin uninstall 'local.wayfinder-orca'"
}
```

`node launcher/wayfinder.ts setup orca --uninstall --json` 返回 0。仅对应已安装的插件，未安装时 installed 为 false 并说明无须移除。

```json
{
  "ok":true,"mode":"uninstall-guide","pluginDir":"G:\\Wayfinder\\integrations\\orca-wayfinder",
  "pluginId":"local.wayfinder-orca","orcaDetected":true,"orcaVersion":"1.4.311",
  "validated":true,"installed":true,"capabilities":["workspace:read"],
  "installCommand":null,"approveCommand":null,"uninstallCommand":"& 'C:\\Orca\\orca.exe' plugin uninstall 'local.wayfinder-orca'"
}
```

用真实检查结果填充路径、版本、安装状态与权限，展示 trusted-worker 的本机执行能力。宿主不可用或校验失败返回 1 和 ORCA_CLI_FAILED。不得将 inspect 的 contentHash 当成 approvalFingerprint。宿主返回 approval_required 后，仅使用该次宿主给出的完整重跑指令，内容或权限变化必须重新请求。不得自动授权。

## 3. Hub 连接卡片

`GET /api/hub/connections` 返回 200。沿用 shared/types.ts，只给每张卡增加 localProjects。

```json
{
  "hubVersion":"1.4.0",
  "connections":[{
    "credentialAccount":"alice","connectionId":"wayfinder-graph-gitlab-git_51vr_local-7",
    "platform":"gitlab","host":"git.51vr.local","identityId":"7","identityUsername":"alice",
    "running":false,"lastUsed":true,"autoEnter":true,"credentialState":"cached-verified",
    "credentialVerifiedAt":null,"directOnly":false,"entry":null,"productVersion":null,"starting":false,
    "localProjects":[{"id":2390,"path":"group/proj"}]
  }]
}
```

`POST /api/hub/connections/start` 的请求体为 `{"connectionId":"wayfinder-graph-gitlab-git_51vr_local-7"}`。响应示例：

```json
{"connectionId":"wayfinder-graph-gitlab-git_51vr_local-7","status":"starting","spawned":true,"entry":"/c/wayfinder-graph-gitlab-git_51vr_local-7/"}
```

只接受匹配 connectionId 的本机相对入口。starting 表示已受理。已交付的页面沿用转场页，直至 ready 或明确失败。CLI 在交出入口前获知的启动失败用 CONNECTION_START_FAILED，交出后由页面显示状态。

## 已锁定的约定

1. Q2 与 R6。resolution 仅 direct、confirm-add-project、pick-connection、add-connection。kind 仅 issue 或 project，后者 iid 为 null。未确定项目 ID 时传编码后的路径，不能猜数字 ID。四态指下一步，均不证明页面成功。
2. Q4 与 R6。delivery.action 仅 reused-origin-tab、reused-wayfinder-tab、created-orca-tab、opened-system-browser、printed。surface 仅 orca、browser、print。后两者 browserPageId 为 null。startedNow 表示本次触发后端启动，不代表已就绪。
3. P-C1 与 R6。错误结构同 1.4。退出 2 仅 INVALID_ARGS、INVALID_TARGET_URL、UNSUPPORTED_PR_MR_URL、NOT_A_GIT_REPO、NO_GIT_REMOTE、AMBIGUOUS_GIT_REMOTE。退出 1 仅 HUB_START_FAILED、CONNECTION_START_FAILED、ORCA_CLI_FAILED。为保持既定错误码，HUB_START_FAILED 只用于 Hub 自举与本地入口交付阶段，系统浏览器启动失败必须在 message 中明确区分“Hub 正常，系统浏览器未打开”。禁止回显凭据。--json 只在 stdout 输出一个 JSON 对象。
4. D1、D2 与 R6。localProjects 只含当前身份有效成员的正整数 id 和规范路径 path。后端与 Hub 共用只读归属算法，使用 backendId、平台、规范 apiBase、identityId 及 project-owner.json。原归属读取 projects.json，其他身份读取 project-lists/&lt;owner&gt;.json。未知、损坏或缺失时返回 []，不创建文件。空数组不能证明清单可信。多账号存在空摘要时保守进入选择页，除非另有本地证据证明该摘要完整。禁止查询上游。
5. Q2 与 R6。根页参数 openHost、openProject、可选 openIssue、openView=graph 或 billboard、add=1。只要存在 openHost 就抑制 autoEnter，非法值停止并解释。仅允许同实例的明确选择。动态端口、连接返回路径、原项目与事项不可丢失。参数只代表目标，不授权写入或外部跳转。
