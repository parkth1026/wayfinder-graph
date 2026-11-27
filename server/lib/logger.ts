// 滚动文件日志（D-03）：backend-YYYY-MM-DD.log 按天分文件，单文件超限轮转；
// token 与 Authorization 头脱敏后才落盘（E3），脱敏计数自报到诊断包（scene 3）。
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_FILES = 14;

/** 脱敏后的占位；诊断包按它的出现次数自报「已脱敏几处」。token 字符类排除 `*`，已脱敏的文本不会被重复计数。 */
export const REDACTED = "***";

type Rule = { pattern: RegExp; replace: (...groups: string[]) => string };

/** 脱敏规则：已知 token 形态 + 请求头/参数的键值对（JSON 形态与原始头形态都覆盖）。 */
const RULES: Rule[] = [
  // 请求头键值对：JSON 形态 "PRIVATE-TOKEN":"…" / "Authorization":"Bearer …"
  {
    pattern: /("(?:PRIVATE-TOKEN|private-token|Private-Token)"\s*:\s*")[^"*][^"]*(")/g,
    replace: (_m, pre, post) => `${pre}${REDACTED}${post}`,
  },
  {
    pattern:
      /("(?:Authorization|authorization)"\s*:\s*"(?:Bearer|bearer|token|Token|Basic|basic)\s+)[^"*][^"]*(")/g,
    replace: (_m, pre, post) => `${pre}${REDACTED}${post}`,
  },
  // 原始头形态：PRIVATE-TOKEN: xxx / Authorization: Bearer xxx
  {
    pattern: /(\bPRIVATE-TOKEN\s*[:=]\s*)[^\s"',;}*][^\s"',;}]*/gi,
    replace: (_m, pre) => `${pre}${REDACTED}`,
  },
  {
    pattern: /(\bAuthorization\s*[:=]\s*(?:Bearer|token|Basic)\s+)[^\s"',;}*][^\s"',;}]*/gi,
    replace: (_m, pre) => `${pre}${REDACTED}`,
  },
  // URL / 表单参数
  {
    pattern: /(\b(?:access_token|private_token|token)=)[^&\s"'*][^&\s"']*/gi,
    replace: (_m, pre) => `${pre}${REDACTED}`,
  },
  // 已知 token 前缀（出现在任意位置，如错误信息拼接）
  { pattern: /\bglpat-[A-Za-z0-9_-]{8,}/g, replace: () => `glpat-${REDACTED}` },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}/g, replace: () => `gh_${REDACTED}` },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: () => `github_pat_${REDACTED}` },
];

export function redact(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const rule of [...RULES, ...runtimeRules]) {
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      count += 1;
      // replace 回调参数：match, g1..gn, offset, input
      const groups = args.slice(0, -2).map((v) => (v == null ? "" : String(v)));
      return rule.replace(...groups);
    });
  }
  return { text: out, count };
}

/** 运行时注册的脱敏规则（H4）：代理 token 等启动期生成的机密值在此登记，
 * 值本身不进任何日志；注册只接受足够长的值，避免误伤短字符串。 */
const runtimeRules: Rule[] = [];

export function registerRuntimeRedaction(value: string): void {
  if (!value || value.length < 16 || value.includes("*")) return;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  runtimeRules.push({
    pattern: new RegExp(escaped, "g"),
    replace: () => REDACTED,
  });
}

/** 文本中已脱敏占位的出现次数（写盘时脱敏过的日志，打包时据此自报）。 */
export function countRedactedMarkers(text: string): number {
  return text.split(REDACTED).length - 1;
}

export type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

export class FileLogger {
  dir: string;
  /** 本进程累计脱敏次数（诊断自报）。 */
  redactions = 0;
  private disabled = false;
  private prefix: string;

  constructor(dir: string, prefix = "backend") {
    this.dir = dir;
    this.prefix = prefix;
    try {
      mkdirSync(dir, { recursive: true });
      this.prune();
    } catch {
      this.disabled = true; // 日志目录不可用不阻断业务
    }
  }

  private prune(): void {
    try {
      const files = readdirSync(this.dir)
        .filter((n) => new RegExp(`^${this.prefix}-.*\\.log(\\.\\d+)?$`).test(n))
        .sort();
      while (files.length > MAX_LOG_FILES) {
        const victim = files.shift()!;
        try {
          unlinkSync(join(this.dir, victim));
        } catch {}
      }
    } catch {}
  }

  fileFor(at: Date): string {
    const day = at.toISOString().slice(0, 10);
    return join(this.dir, `${this.prefix}-${day}.log`);
  }

  /** 同步追加：进程随后崩溃也不丢最后一行（死因就在最后一行）。 */
  write(level: LogLevel, scope: string, message: string, extra?: unknown): void {
    if (this.disabled) return;
    const at = new Date();
    const detail = extra == null ? "" : " " + safeStringify(extra);
    const line = `${at.toISOString()} ${level.padEnd(5)} ${scope.padEnd(8)} ${message}${detail}\n`;
    const { text, count } = redact(line);
    this.redactions += count;
    try {
      const file = this.fileFor(at);
      if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) {
        let n = 1;
        while (existsSync(`${file}.${n}`)) n += 1;
        renameSync(file, `${file}.${n}`);
        this.prune();
      }
      appendFileSync(file, text, "utf8");
    } catch {
      /* 单次写失败静默；日志不该拖垮业务 */
    }
  }

  debug(scope: string, message: string, extra?: unknown): void {
    this.write("DEBUG", scope, message, extra);
  }
  info(scope: string, message: string, extra?: unknown): void {
    this.write("INFO", scope, message, extra);
  }
  warn(scope: string, message: string, extra?: unknown): void {
    this.write("WARN", scope, message, extra);
  }
  error(scope: string, message: string, extra?: unknown): void {
    this.write("ERROR", scope, message, extra);
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
