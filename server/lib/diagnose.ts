import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync,
  readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { BackendConfig } from "./api.ts";
import type { AccessContextRef, ProjectRecord } from "../../shared/types.ts";
import { REDACTED, countRedactedMarkers } from "./logger.ts";
import { canonicalApiBase, projectOwner } from "./project-list.ts";
import { PRODUCT_NAME, PRODUCT_VERSION } from "./product.ts";
import { accessContextDirName, credentialFingerprint, identityDirName } from "./registry.ts";

interface CurrentBackend {
  dir: string;
  access: AccessContextRef;
  fingerprint: string;
  config: BackendConfig;
  projects: ProjectRecord[];
  port: number;
}

export interface DiagnoseOptions {
  dataRoot: string;
  outputDir?: string;
  current?: CurrentBackend;
  recentSynclogRounds?: number;
}

export interface DiagnoseResult {
  ok: boolean;
  zipPath: string | null;
  zipBytes?: number;
  redactionCount: number;
  collected: string[];
  error?: string;
}

/** 本地时间戳 YYYYMMDD-HHMMSS（文件名用，与用户看到的时钟一致）。 */
export function diagnosticsStamp(at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
}

class SkippedDirectory extends Error {}

function checkDirectory(dir: string) {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new SkippedDirectory("目录不可信");
}

function checkPath(dir: string) {
  const parent = dirname(dir);
  if (parent !== dir) checkPath(parent);
  checkDirectory(dir);
}

function matchesDirectory(dir: string, config: BackendConfig, host: string, principal: string) {
  const platform = config.source.platform ?? "gitlab";
  const primary = identityDirName(platform, host, principal);
  if (basename(dir) === primary) return true;
  const account = config.auth.account;
  if (typeof account !== "string" || config.auth.host !== host) return false;
  const slot = platform === "github" ? `gh:${host}:${account}` : `glab:${host}:token:${account}`;
  const name = primary + "-slot-" + createHash("sha256").update(slot).digest("hex").slice(0, 20);
  return basename(dir) === name && config.backendId === "wayfinder-graph-" + name;
}

function readLocal(file: string, hash?: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new SkippedDirectory("文件不可信");
  const bytes = readFileSync(file);
  if (hash !== undefined && createHash("sha256").update(bytes).digest("hex") !== hash)
    throw new SkippedDirectory("快照已变化");
  return JSON.parse(bytes.toString("utf8"));
}

function offlineProjects(dir: string, config: BackendConfig, principal: string): ProjectRecord[] {
  const owner = projectOwner(config.backendId, config.source.platform, canonicalApiBase(config), principal);
  const first = readLocal(join(dir, "project-owner.json")).owner;
  if (!/^[a-f0-9]{64}$/.test(first)) throw new SkippedDirectory("无项目归属");
  if (first !== owner) checkDirectory(join(dir, "project-lists"));
  return readLocal(first === owner ? join(dir, "projects.json") : join(dir, "project-lists", owner + ".json"));
}

function readableRevision(partition: string, access: AccessContextRef, id: string) {
  try {
    const dir = join(partition, "projects", id);
    checkDirectory(dir);
    const manifest = readLocal(join(dir, "manifest.json"));
    if (manifest.projectId !== id || Object.entries(access).some(([k, v]) => manifest.accessContext[k] !== v))
      return null;
    const snapshot = manifest.resources.snapshot;
    if (typeof snapshot.payloadFile !== "string" || !/^resource-snapshot(?:\.[a-f0-9-]{36})?\.json$/.test(snapshot.payloadFile) ||
        !/^[a-f0-9]{64}$/.test(snapshot.appliedPayloadSha256)) return null;
    const data = readLocal(join(dir, snapshot.payloadFile), snapshot.appliedPayloadSha256);
    return (data.syncState === "idle" || data.syncState === "offline") &&
      Number.isSafeInteger(data.revision) && data.revision >= 0 ? data.revision as number : null;
  } catch {
    return null;
  }
}

function collect(dir: string, rounds: number, current?: CurrentBackend) {
  checkDirectory(dir);
  const config: BackendConfig = current?.config ?? readLocal(join(dir, "backend.json"));
  const platform = config.source.platform ?? "gitlab";
  const host = new URL(config.source.baseUrl).host;
  const principal = String(current ? current.access.principalId : config.auth.expectedIdentity?.id);
  if (!["gitlab", "github"].includes(platform) || !host || !/^[1-9]\d*$/.test(principal) ||
      typeof config.backendId !== "string" || !config.backendId || (!current && !matchesDirectory(dir, config, host, principal)))
    throw new SkippedDirectory("身份不匹配");
  const { fingerprint, generation, revoked } = readLocal(join(dir, "access-binding.json"));
  if (revoked || !Number.isSafeInteger(generation) || generation < 1 || typeof fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(fingerprint)) throw new SkippedDirectory("授权无效");
  if (current) {
    if (current.fingerprint !== fingerprint) throw new SkippedDirectory("凭据已变化");
  } else {
    if (config.auth.adapter !== "static-token") throw new SkippedDirectory("离线无法核验系统凭据");
    const { token, expectedIdentity } = config.auth;
    if (!expectedIdentity || typeof token !== "string" || !token ||
        fingerprint !== credentialFingerprint(config, expectedIdentity.id, token)) throw new SkippedDirectory("凭据不匹配");
  }
  const access = { platform, host, principalId: principal, bindingId: config.backendId, authGeneration: generation };
  if (current && Object.entries(access).some(([k, v]) => current.access[k as keyof AccessContextRef] !== v))
    throw new SkippedDirectory("授权已变化");
  const projects = current?.projects ?? offlineProjects(dir, config, principal);
  const allowed = new Set(projects.filter(p => p.membership === true && p.platform === platform &&
    p.issueAccess === "readable" && /^[1-9]\d*$/.test(String(p.id))).map(p => String(p.id)));
  const partitions = join(dir, "partitions");
  checkDirectory(partitions);
  const partition = join(partitions, accessContextDirName(access));
  checkDirectory(partition);
  const source: Record<string, unknown>[] = readLocal(join(partition, "synclog.json"));
  checkDirectory(join(partition, "projects"));
  const revisions = new Map<string, number | null>();
  const entries = source.filter(row => typeof row?.projectId === "string" && allowed.has(row.projectId))
    .slice(-rounds).filter(row => {
      const id = String(row.projectId);
      if (!revisions.has(id)) revisions.set(id, readableRevision(partition, access, id));
      const revision = revisions.get(id);
      if (revision == null) return false;
      if (row.failed && row.revision === undefined) return true;
      return typeof row.revision === "number" && Number.isSafeInteger(row.revision) &&
        row.revision >= 0 && row.revision <= revision;
    }).map(row => {
      const counts: Record<string, number> = {};
      for (const key of ["revision", "durationMs", "upstreamRequests", "added", "updated", "removed", "conditionalHits"]) {
        const value = row[key];
        if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) counts[key] = value;
      }
      return {
        projectId: row.projectId, ...counts, failed: Boolean(row.failed),
        at: typeof row.at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.at) ? row.at : null,
      };
    });
  const latest = readLocal(join(dir, "access-binding.json"));
  if (latest.revoked || latest.generation !== generation || latest.fingerprint !== fingerprint)
    throw new SkippedDirectory("授权已变化");
  const credentials = [config.auth.token, config.trustProxy?.proxyToken].filter(Boolean).map(() => REDACTED);
  return { identity: { platform, identityId: principal, port: current?.port, generation }, entries, credentials };
}

function standaloneFailure(root: string) {
  const config = join(root, "backend.json");
  const logs = join(root, "logs");
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  try {
    if (basename(dirname(root)) === "identities" ||
        lstatSync(config, { throwIfNoEntry: false }) ||
        lstatSync(join(root, "identities"), { throwIfNoEntry: false })) return;
    checkDirectory(logs);
    const file = join(logs, "backend-" + day + ".log");
    const stat = lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 65536n) return;
    const fd = openSync(file, "r");
    const bytes = Buffer.alloc(Number(stat.size));
    try {
      const opened = fstatSync(fd, { bigint: true });
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1n ||
          readSync(fd, bytes) !== bytes.length) return;
      const after = fstatSync(fd, { bigint: true });
      if (after.size !== stat.size || after.ctimeNs !== stat.ctimeNs) return;
    } finally {
      closeSync(fd);
    }
    const lines = bytes.toString("utf8").split("\n");
    if (lines.pop() !== "" || !lines.length || lines.length % 3) return;
    let last = 0;
    for (const [i, line] of lines.entries()) {
      const stamp = line.slice(0, 24);
      const at = Date.parse(stamp);
      if (!stamp.startsWith(day) || new Date(at).toISOString() !== stamp || at < last) return;
      if (i === lines.length - 3 && now.getTime() - at > 5 * 60_000) return;
      last = at;
      const message = line.slice(24);
      if (i % 3 === 0) {
        const prefix = " INFO  backend  starting ";
        if (!message.startsWith(prefix)) return;
        const { pid } = JSON.parse(message.slice(prefix.length));
        if (!Number.isSafeInteger(pid) || pid < 1 ||
            message !== prefix + JSON.stringify({ pid, dataDir: root, productVersion: PRODUCT_VERSION })) return;
      } else if (i % 3 === 1) {
        if (message !== " ERROR backend  startup failed: 缺少后端配置 " + config) return;
      } else if (message !== " ERROR backend  exiting code=1 (startup failed)") return;
    }
    if (last <= now.getTime()) return "startup failed: missing configuration";
  } catch {
    return;
  }
}

export function generateDiagnosticsPackage(options: DiagnoseOptions): DiagnoseResult {
  const root = resolve(options.dataRoot);
  const current = options.current;
  const collected: string[] = [];
  let tempDir: string | undefined;
  let redactionCount = 0;
  try {
    if (!existsSync(root)) {
      checkPath(dirname(root));
      mkdirSync(root, { recursive: true });
    }
    checkPath(root);
    const output = resolve(options.outputDir ?? join(root, "diagnostics"));
    checkPath(dirname(output));
    if (!existsSync(output)) mkdirSync(output, { recursive: true });
    checkDirectory(output);
    tempDir = mkdtempSync(join(output, "diag-"));
    const staging = join(tempDir, "package");
    mkdirSync(join(staging, "logs"), { recursive: true });
    const save = (name: string, value: unknown) =>
      writeFileSync(join(staging, name), JSON.stringify(value, null, 1));
    const identities = [];
    const seen = new Set<string>();
    const events = [];
    const synclog: Record<string, unknown[]> = {};
    const rounds = options.recentSynclogRounds ?? 20;
    const parent = join(root, "identities");
    const dirs: string[] = [];
    if (current && resolve(current.dir) === root) dirs.push(root);
    else if (existsSync(parent)) {
      checkDirectory(parent);
      if (current) {
        if (dirname(resolve(current.dir)) !== parent) throw new Error("目录越界");
        dirs.push(current.dir);
      } else {
        for (const name of readdirSync(parent)) dirs.push(join(parent, name));
      }
    } else if (!current && existsSync(join(root, "backend.json"))) dirs.push(root);
    const skipped = new Map<string, number>();
    for (const dir of dirs) {
      try {
        const { identity, entries, credentials } = collect(dir, rounds, current);
        const key: string = seen.has(identity.identityId)
          ? identity.identityId + "-" + identities.length : identity.identityId;
        seen.add(identity.identityId);
        identities.push({ ...identity, key });
        events.push({ identity: key, credentials, rounds: entries.length,
          failures: entries.filter(row => row.failed).length });

        if (entries.length) synclog[key] = entries;
        else collected.push("当前授权项目没有可收集的同步记录");
      } catch (error) {
        const reason = error instanceof SkippedDirectory ? error.message : "文件缺失、格式错误或无法读取";
        skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
      }
    }
    collected.push(`identity（不含 token，${identities.length} 个）`,
      `最近 ${rounds} 轮 synclog（${Object.keys(synclog).length} 个身份）`,
      "logs/diagnostics.log 仅含同步摘要及可核验的近期启动故障类别，未收集原始日志、注册表、历史分区与目录树");
    if (!dirs.length) collected.push("未找到身份配置目录");
    for (const [reason, count] of skipped)
      collected.push(`skipped-unverified-partition 已跳过 ${count} 个目录，${reason}`);
    save("manifest.json", {
      product: PRODUCT_NAME, productVersion: PRODUCT_VERSION, nodeVersion: process.version,
      platform: process.platform + "/" + process.arch, generatedAt: new Date().toISOString(), collected,
    });
    save("identities.json", { identities });
    save("synclog.json", synclog);
    save("data-listing.json", { entries: events.map(({ identity, rounds }) => ({ identity, rounds })) });
    const backend = current ? undefined : standaloneFailure(root);
    const summary = JSON.stringify({ dataRoot: REDACTED, events, backend });
    redactionCount = countRedactedMarkers(summary);
    writeFileSync(join(staging, "logs", "diagnostics.log"), summary);
    const zipName = `${PRODUCT_NAME}-diag-${diagnosticsStamp()}.zip`;
    const tempZip = join(tempDir, zipName);
    const tar = spawnSync("tar", ["-a", "-c", "-f", `../${zipName}`, "."], {
      cwd: staging,
      encoding: "utf8",
    });
    if (tar.status !== 0) throw new Error("打包失败");
    let zipPath = join(output, zipName);
    try {
      copyFileSync(tempZip, zipPath, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      zipPath = join(output, zipName.replace(".zip", "-" + basename(tempDir) + ".zip"));
      copyFileSync(tempZip, zipPath, constants.COPYFILE_EXCL);
    }
    return { ok: true, zipPath, zipBytes: statSync(zipPath).size, redactionCount, collected };
  } catch {
    return { ok: false, zipPath: null, redactionCount, collected, error: "诊断目录不可信或打包失败" };
  } finally {
    try {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    } catch {
      collected.push("未能清理诊断临时目录");
    }
  }
}
