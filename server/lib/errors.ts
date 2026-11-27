// 结构化业务错误：code 为闭集，action 描述外部处置方式；绝不把权限/身份问题当空结果。
import type { ErrorAction } from "../../shared/types.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  action: ErrorAction | null;
  retryable: boolean;

  constructor(
    status: number,
    code: string,
    message: string,
    action: ErrorAction | null = null,
    retryable = false,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.action = action;
    this.retryable = retryable;
  }

  payload(backendId: string) {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        action: this.action,
      },
      backendId,
    };
  }
}

export const errors = {
  adapterMissing(host: string): ApiError {
    return new ApiError(
      503,
      "AUTH_ADAPTER_MISSING",
      `本机未找到可用于 ${host} 的凭据适配器（需要 glab CLI）`,
      { kind: "install-adapter", label: "安装 glab CLI 后重新检测" },
      true,
    );
  },
  authRequired(host: string): ApiError {
    return new ApiError(
      401,
      "AUTH_REQUIRED",
      `尚未在 ${host} 完成登录`,
      {
        kind: "external-auth",
        label: `在外部工具运行 glab auth login --hostname ${host} 后重新检测`,
      },
      true,
    );
  },
  authExpired(host: string): ApiError {
    return new ApiError(
      401,
      "AUTH_EXPIRED",
      `已保存的 ${host} 认证已失效`,
      { kind: "external-auth", label: `在外部工具重新登录 ${host}，然后点“重新检测”` },
      true,
    );
  },
  identityChanged(
    expected: { username: string | number },
    actual: { username: string | number },
  ): ApiError {
    return new ApiError(
      409,
      "IDENTITY_CHANGED",
      `外部凭据已切换身份（后端绑定为 ${expected.username}，现在是 ${actual.username}）；已停止用旧身份读取，也不会静默改用新身份`,
      { kind: "identity-decision", label: "用原身份重新登录，或停止本后端并用新身份另启一个后端" },
      false,
    );
  },
  invalidProjectAddress(reason: string): ApiError {
    return new ApiError(
      400,
      "INVALID_PROJECT_ADDRESS",
      reason,
      { kind: "edit-address", label: "修改地址或连接对应后端" },
      false,
    );
  },
  projectNotMember(): ApiError {
    return new ApiError(
      403,
      "PROJECT_NOT_MEMBER",
      "当前仅支持成员/参与范围内的项目；公开可读不等于进入本产品范围",
      { kind: "check-membership", label: "确认账号在该项目的成员身份，或切换对应身份的后端" },
      false,
    );
  },
  issueAccessDenied(): ApiError {
    return new ApiError(
      403,
      "ISSUE_ACCESS_DENIED",
      "当前身份无法读取该项目的 Issue；成员身份不等于 Issue 读取权限",
      { kind: "check-project-access", label: "在原平台确认该项目的 Issue 读取权限后重新检测" },
      false,
    );
  },
  rateLimited(retryAt: string | null): ApiError {
    return new ApiError(
      429,
      "RATE_LIMITED",
      `请求额度暂时不足，更新已延后${retryAt ? `（预计 ${retryAt} 后可继续）` : ""}；已有快照继续可读`,
      { kind: "wait", label: "等待额度恢复后重试" },
      true,
    );
  },
  projectUnavailable(): ApiError {
    return new ApiError(
      404,
      "PROJECT_UNAVAILABLE",
      "项目不存在，或当前身份无权访问；两者在此处无法区分",
      { kind: "check-access", label: "确认项目地址与身份权限后重试" },
      true,
    );
  },
  permissionDenied(): ApiError {
    return new ApiError(
      403,
      "PERMISSION_DENIED",
      "服务器明确返回权限不足",
      { kind: "check-access", label: "在 GitLab 确认身份对该项目的权限" },
      false,
    );
  },
  issuesDisabled(): ApiError {
    return new ApiError(
      403,
      "ISSUES_DISABLED",
      "该项目的 Issue 功能已被禁用，不能显示为零个 Issue",
      { kind: "external-config", label: "在 GitLab 项目设置中启用 Issue 功能" },
      false,
    );
  },
  upstreamUnavailable(detail: string): ApiError {
    return new ApiError(
      502,
      "UPSTREAM_UNAVAILABLE",
      `暂时无法连接 GitLab${detail ? `（${detail}）` : ""}；已有快照继续可读并标记为离线`,
      { kind: "retry", label: "重新检测" },
      true,
    );
  },
  notFound(what: string): ApiError {
    return new ApiError(404, "NOT_FOUND", what || "对象不存在", null, false);
  },
  badRequest(message: string): ApiError {
    return new ApiError(400, "BAD_REQUEST", message, null, false);
  },
};

/** 上游失败分类上下文：调用点声明自己在做什么，403/404 的闭集映射据此区分。 */
export interface UpstreamContext {
  host?: string;
  operation?: string;
  what?: string;
  page?: number;
}

// 把 GitLab REST 响应映射为上面的闭集；网络层异常不吞。
export function classifyUpstreamFailure(
  status: number,
  bodyText: string,
  ctx: UpstreamContext,
): ApiError {
  const text = `${status} ${bodyText ?? ""}`;
  if (status === 401) return errors.authExpired(ctx.host ?? "");
  if (status === 403) {
    if (/issue(s)? (not enabled|disabled)|issues_disabled/i.test(text))
      return errors.issuesDisabled();
    if (ctx.operation === "list-projects" || ctx.operation === "project-detail")
      return errors.permissionDenied();
    return errors.permissionDenied();
  }
  if (status === 404) {
    if (ctx.operation === "project-detail" || ctx.operation === "list-issues")
      return errors.projectUnavailable();
    return errors.notFound(ctx.what ?? "对象不存在");
  }
  return errors.upstreamUnavailable(`GitLab 返回 ${status}`);
}
