// 诊断包（D-04）：一条命令产出可直接发出的 zip——版本、Node、端口、identity（不含 token）、
// 最近 N 轮 synclog、最近日志、数据目录清单，并自报脱敏计数（脱敏多少处，用户敢发才有依据）。
// 不依赖后端进程：后端起不来时启动器 --diagnose 同样能生成。
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PRODUCT_NAME, PRODUCT_VERSION } from "./product.ts";
import { countRedactedMarkers, redact } from "./logger.ts";

export interface DiagnoseOptions {
  dataRoot: string;
  /** 输出目录（默认 <数据根>\diagnostics）。 */
  outputDir?: string;
  registryFile?: string;
  logsDir?: string;
  /** 额外纳入的身份目录（例如当前后端自己的数据目录，即使它不在 registry 里）。 */
  identityDirs?: string[];
  recentSynclogRounds?: number;
  recentLogDays?: number;
}

export interface DiagnoseResult {
  ok: boolean;
  zipPath: string | null;
  zipBytes?: number;
  redactionCount: number;
  collected: string[];
  error?: string;
}

function listTree(root: string, maxEntries = 400): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= maxEntries || depth > 4) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const file = join(dir, name);
      let size = "";
      try {
        const stat = statSync(file);
        if (stat.isDirectory()) {
          out.push(`${file.slice(root.length + 1)}\\`);
          walk(file, depth + 1);
          continue;
        }
        size = ` (${stat.size} B)`;
      } catch {}
      out.push(`${file.slice(root.length + 1)}${size}`);
    }
  };
  walk(root, 0);
  return out;
}

/** 本地时间戳 YYYYMMDD-HHMMSS（文件名用，与用户看到的时钟一致）。 */
export function diagnosticsStamp(at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
}

interface RegistryLike {
  backends?: {
    backendId?: string;
    platform?: string;
    host?: string;
    identityUsername?: string;
    identityId?: string;
    port?: number;
    pid?: number;
    productVersion?: string;
    dataDir?: string;
  }[];
}

export function generateDiagnosticsPackage(options: DiagnoseOptions): DiagnoseResult {
  const dataRoot = resolve(options.dataRoot);
  const logsDir = options.logsDir ?? join(dataRoot, "logs");
  const registryFile = options.registryFile ?? join(dataRoot, "backends.json");
  const stamp = diagnosticsStamp();
  const staging = join(dataRoot, "runtime", `diag-staging-${stamp}`);
  const zipName = `${PRODUCT_NAME}-diag-${stamp}.zip`;
  const tempZip = join(dirname(staging), zipName);
  let redactionCount = 0;
  const collected: string[] = [];
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(join(staging, "logs"), { recursive: true });

    // ① 版本与运行时清单
    const manifest = {
      product: PRODUCT_NAME,
      productVersion: PRODUCT_VERSION,
      nodeVersion: process.version,
      platform: `${process.platform}/${process.arch}`,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(join(staging, "manifest.json"), JSON.stringify(manifest, null, 1), "utf8");
    collected.push("版本与运行时");

    // ② 身份与端口（不含 token）：registry 登记的 + 调用方指明的身份目录
    let registry: RegistryLike = { backends: [] };
    try {
      if (existsSync(registryFile))
        registry = JSON.parse(readFileSync(registryFile, "utf8")) as RegistryLike;
    } catch {}
    const identities = (registry.backends ?? []).map((b) => ({
      backendId: b.backendId,
      platform: b.platform,
      host: b.host,
      identityUsername: b.identityUsername,
      identityId: b.identityId,
      port: b.port,
      pid: b.pid,
      productVersion: b.productVersion ?? null,
      dataDir: b.dataDir,
    }));
    for (const dir of options.identityDirs ?? []) {
      if (identities.some((i) => i.dataDir && resolve(i.dataDir) === resolve(dir))) continue;
      let config: {
        backendId?: string;
        source?: { platform?: string; baseUrl?: string };
        auth?: { expectedIdentity?: { id?: number | string; username?: string } };
      } = {};
      let runtime: { pid?: number; port?: number } = {};
      try {
        config = JSON.parse(readFileSync(join(dir, "backend.json"), "utf8"));
      } catch {}
      try {
        runtime = JSON.parse(readFileSync(join(dir, "runtime.json"), "utf8"));
      } catch {}
      identities.push({
        backendId: config.backendId,
        platform: config.source?.platform,
        host: (() => {
          try {
            return new URL(config.source?.baseUrl ?? "").host;
          } catch {
            return undefined;
          }
        })(),
        identityUsername: config.auth?.expectedIdentity?.username,
        identityId:
          config.auth?.expectedIdentity?.id != null
            ? String(config.auth.expectedIdentity.id)
            : undefined,
        port: runtime.port,
        pid: runtime.pid,
        productVersion: PRODUCT_VERSION,
        dataDir: dir,
      });
    }
    writeFileSync(
      join(staging, "identities.json"),
      JSON.stringify({ identities }, null, 1),
      "utf8",
    );
    collected.push(`identity（不含 token，${identities.length} 个）`);

    // ③ 最近 N 轮 synclog（与日志同口径：打包时过 redact 兜底，补脱敏并入自报数）
    const rounds = options.recentSynclogRounds ?? 20;
    const synclog: Record<string, unknown[]> = {};
    for (const identity of identities) {
      const file = join(identity.dataDir ?? "", "synclog.json");
      if (!identity.dataDir || !existsSync(file)) continue;
      try {
        const entries = JSON.parse(readFileSync(file, "utf8")) as unknown[];
        synclog[String(identity.identityId ?? identity.backendId)] = entries.slice(-rounds);
      } catch {}
    }
    const synclogRaw = JSON.stringify(synclog, null, 1);
    const { text: synclogText, count: synclogRedacted } = redact(synclogRaw);
    redactionCount += countRedactedMarkers(synclogRaw) + synclogRedacted;
    writeFileSync(join(staging, "synclog.json"), synclogText, "utf8");
    collected.push(`最近 ${rounds} 轮 synclog（${Object.keys(synclog).length} 个身份）`);

    // ④ 最近日志：写盘时已脱敏，打包时再过一遍兜底；自报数 = 已脱敏占位 + 本次补脱敏
    const days = options.recentLogDays ?? 3;
    const cutoff = Date.now() - days * 24 * 3600 * 1000;
    let logFiles = 0;
    if (existsSync(logsDir)) {
      for (const name of readdirSync(logsDir).sort()) {
        const file = join(logsDir, name);
        try {
          if (!/^backend-.*\.log(\.\d+)?$/.test(name) || statSync(file).mtimeMs < cutoff) continue;
        } catch {
          continue;
        }
        try {
          const raw = readFileSync(file, "utf8");
          const { text, count } = redact(raw);
          redactionCount += countRedactedMarkers(raw) + count;
          writeFileSync(join(staging, "logs", name), text, "utf8");
          logFiles += 1;
        } catch {}
      }
    }
    collected.push(`最近 ${days} 天日志（${logFiles} 个文件）`);

    // ⑤ 数据目录清单（只列名与大小，不含内容）
    writeFileSync(
      join(staging, "data-listing.json"),
      JSON.stringify({ dataRoot, entries: listTree(dataRoot) }, null, 1),
      "utf8",
    );
    collected.push("数据目录清单");

    // 打包：tar -a（Windows 内置 bsdtar，按扩展名选 zip；发行构建同源）
    // cwd 切到 staging，命令行参数全部使用纯 ASCII 相对路径，避免英文 Windows (CP1252) 下
    // bsdtar 的 ANSI argv 将非 ASCII 路径字符转为 '?' 导致 chdir 失败。
    const outputDir = options.outputDir ?? join(dataRoot, "diagnostics");
    mkdirSync(outputDir, { recursive: true });
    const zipPath = join(outputDir, zipName);
    rmSync(tempZip, { force: true });
    const tar = spawnSync("tar", ["-a", "-c", "-f", `../${zipName}`, "."], {
      cwd: staging,
      encoding: "utf8",
    });
    if (tar.status !== 0)
      return {
        ok: false,
        zipPath: null,
        redactionCount,
        collected,
        error: `打包失败：${tar.stderr}`,
      };
    rmSync(zipPath, { force: true });
    try {
      renameSync(tempZip, zipPath);
    } catch {
      cpSync(tempZip, zipPath);
      rmSync(tempZip, { force: true });
    }
    return { ok: true, zipPath, zipBytes: statSync(zipPath).size, redactionCount, collected };
  } catch (error) {
    return {
      ok: false,
      zipPath: null,
      redactionCount,
      collected,
      error: (error as Error)?.message ?? String(error),
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(tempZip, { force: true });
  }
}
