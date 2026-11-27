// hub 错误与端口常量：独立轻量模块，让 server.ts 的启动关键路径不静态拉起 ConnectionManager
// （G1：双击到交出首屏 ≤300ms；manager 图谱只在首次 API 请求时按需加载）。

/** hub 默认端口与顺延区间（A10：「固定」= 双击入口恒可达，不承诺端口永不漂移）。 */
export const HUB_BASE_PORT = 17600;
export const HUB_PORT_SPAN = 10;

export interface HubError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  action: { label: string } | null;
}

export function hubError(
  status: number,
  code: string,
  message: string,
  opts: { retryable?: boolean; action?: { label: string } | null } = {},
): HubError {
  return { status, code, message, retryable: opts.retryable ?? false, action: opts.action ?? null };
}
