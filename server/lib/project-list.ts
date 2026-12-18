// 后端与 Hub 共用的身份项目清单定位（只读）。
// 归属 owner = sha256([backendId, platform, 规范 apiBase, identityId])；
// project-owner.json 记录首个身份：同归属读 projects.json，其他身份读 project-lists/<owner>.json。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface LocalProjectRef {
  id: number;
  path: string;
}

interface SourceLike {
  backendId?: string;
  source?: { platform?: string; baseUrl?: string; apiBase?: string };
}

export function canonicalApiBase(config: SourceLike): string {
  const platform = config.source?.platform ?? "gitlab";
  const base = platform === "github"
    ? config.source?.apiBase ?? "https://api.github.com/"
    : config.source?.apiBase ?? `${String(config.source?.baseUrl ?? "").replace(/\/$/, "")}/api/v4/`;
  return base.endsWith("/") ? base : `${base}/`;
}

export function projectOwner(backendId: string, platform: string, apiBase: string, identityId: string): string {
  return createHash("sha256").update(JSON.stringify([backendId, platform, apiBase, String(identityId)])).digest("hex");
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

// 只读：缺失或损坏的 project-owner.json 返回 null，不创建任何文件。
export function locateProjectList(dataDir: string, config: SourceLike, identityId: string): string | null {
  if (!config.backendId || !identityId) return null;
  const owner = projectOwner(config.backendId, config.source?.platform ?? "gitlab", canonicalApiBase(config), identityId);
  const recorded = readJson(join(dataDir, "project-owner.json")) as { owner?: unknown } | undefined;
  if (!recorded || typeof recorded.owner !== "string" || !/^[0-9a-f]{64}$/.test(recorded.owner)) return null;
  return recorded.owner === owner ? join(dataDir, "projects.json") : join(dataDir, "project-lists", `${owner}.json`);
}

export function readLocalProjects(dataDir: string, config: SourceLike, identityId: string): LocalProjectRef[] {
  const file = locateProjectList(dataDir, config, identityId);
  if (!file) return [];
  const records = readJson(file);
  if (!Array.isArray(records)) return [];
  const result: LocalProjectRef[] = [];
  for (const record of records as Array<Record<string, unknown>>) {
    if (!record || typeof record !== "object" || typeof record.membership !== "boolean") return [];
    if (typeof record.id !== "number" && !(typeof record.id === "string" && /^[1-9]\d*$/.test(record.id))) return [];
    const id = Number(record.id);
    if (!Number.isSafeInteger(id) || id < 1 || typeof record.path !== "string") return [];
    const parts = record.path.split("/");
    if (parts.length < 2 || parts.some((part) => part === "." || part === ".." || !/^[A-Za-z0-9_.~-]+$/.test(part))) return [];
    if (!record.membership) continue;
    result.push({ id, path: record.path });
  }
  return result;
}
