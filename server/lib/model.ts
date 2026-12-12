// Wayfinder 语义派生：类型来自 wayfinder:* 标签；归属/阻塞来自正文约定行；relates 来自原生 links。
// 规则推导只描述来源状态，不宣称实际执行或验收成功。

import type { ApiErrorPayload } from "../../shared/types.ts";

const WAYFINDER_KINDS = new Set(["map", "research", "prototype", "grilling", "task"]);

/** 快照内的 Issue 条目：双平台归一后的内部形状（store 持久化主体）。 */
export interface IssueEntry {
  iid: number;
  title: string;
  state: "opened" | "closed" | string;
  workflowStatus?: string | null;
  labels: string[];
  assignee: string;
  updatedAt: string;
  createdAt: string;
  updatedAtRaw?: string;
  description: string;
  webUrl: string;
  mapIid: number | null;
  blockers: number[];
  nativeParent: number | null;
  nativeChildren: number[];
  nativeLinks: NativeLink[];
  externalLinks: ExternalLink[];
  linksFetchedAtKey?: string | null;
  linksCheckedAt?: string;
  linksError?: ApiErrorPayload | null;
  notesCheckedAt?: string;
  notesError?: ApiErrorPayload | null;
  notesCount: number;
  notes: NoteEntry[] | null;
  notesFetchedAtKey: string | null;
}

export interface NoteEntry {
  id?: string;
  updatedAt?: string | null;
  legacyUnmapped?: boolean;
  author: string;
  createdAt: string;
  body: string;
}

/** 原生有向关系（GitLab links 的 typed / GitHub dependencies 归一）。 */
export interface NativeLink {
  iid: number;
  linkType: string;
}

/** 跨项目关系：平台原生、不可并入本仓库图，详情侧如实展示。 */
export interface ExternalLink {
  iid?: number;
  number?: number;
  projectId?: string | number;
  title: string | null;
  state: string | null;
  sourceUrl?: string | null;
  htmlUrl?: string | null;
  repoUrl?: string;
  linkType?: string;
  kind?: string;
}

/** GitLab 原始 Issue 报文（只声明被读取的字段；其余字段按未声明的透传忽略）。 */
export interface RawGitLabIssue {
  iid: number;
  title: string;
  state: string;
  labels?: string[];
  description?: string | null;
  updated_at: string;
  created_at: string;
  user_notes_count?: number;
  web_url?: string;
  assignees?: { username: string }[];
}

/** GitHub 原始 Issue 报文（toCommonIssue 的输入）。 */
export interface RawGitHubIssue {
  number: number;
  id?: number;
  title: string;
  state: string;
  labels?: (string | { name: string })[];
  body?: string | null;
  updated_at?: string;
  created_at?: string;
  comments?: number;
  html_url?: string;
  assignees?: { login: string }[];
  pull_request?: unknown;
  sub_issues_summary?: { total?: number | null };
  issue_dependencies_summary?: { blocked_by?: number | null; blocking?: number | null } | null;
}

/** 归一后的 GitHub 条目：字段与 RawGitLabIssue 对齐，平台特有信息收进 github 附加段。 */
export interface CommonIssue extends RawGitLabIssue {
  github?: {
    id?: number;
    subIssues: number | null;
    dependencies: { blockedBy: number | null; blocking: number | null } | null;
  };
}

export function kindOfLabels(labels: string[]): string {
  for (const label of labels) {
    if (!label.startsWith("wayfinder:")) continue;
    const kind = label.slice("wayfinder:".length);
    if (WAYFINDER_KINDS.has(kind)) return kind;
  }
  return "issue";
}

export function parseMapIid(description: string | null | undefined): number | null {
  const match = (description ?? "").match(/^Part of\s+#?(\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export function parseBlockers(description: string | null | undefined): number[] {
  const match = (description ?? "").match(/^Blocked by:?\s*(.+)$/m);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/#(\d+)/g)].map((hit) => Number(hit[1]));
}

/** 从 GitLab issue 原始报文得到内部条目（保留完整正文供阅读与版本对比）。 */
export function deriveIssue(raw: RawGitLabIssue): IssueEntry {
  const description = raw.description ?? "";
  return {
    iid: raw.iid,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "opened",
    labels: Array.isArray(raw.labels) ? raw.labels : [],
    assignee: raw.assignees?.[0]?.username ?? "",
    updatedAt: raw.updated_at,
    createdAt: raw.created_at,
    updatedAtRaw: raw.updated_at,
    description,
    webUrl: raw.web_url ?? "",
    mapIid: parseMapIid(description),
    blockers: parseBlockers(description),
    nativeParent: null, // GitHub 原生父 Issue（sub-issues）；与正文 Wayfinder 归属分开
    nativeChildren: [], // GitHub 原生子 Issue
    nativeLinks: [],
    externalLinks: [],
    notesCount: raw.user_notes_count ?? 0,
    notes: null, // 讨论按需拉取
    notesFetchedAtKey: null,
  };
}

/** GitLab issue links 原始行。 */
export interface RawLink {
  iid: number;
  project_id?: number | string;
  title?: string | null;
  state?: string | null;
  web_url?: string;
  link_type?: string;
}

export interface DerivedLinks {
  relates: number[];
  typed: NativeLink[];
  external: ExternalLink[];
}

export function deriveLinks(
  rawLinks: RawLink[],
  selfIid: number,
  projectId: string | number | null,
): DerivedLinks {
  // 原生关联无向：link_type 缺省或 relates_to 视作普通关联；其他类型如实保留类型名。
  const relates: number[] = [];
  const typed: NativeLink[] = [];
  const external: ExternalLink[] = [];
  for (const link of rawLinks) {
    if (
      link.project_id != null &&
      projectId != null &&
      String(link.project_id) !== String(projectId)
    ) {
      external.push({
        iid: link.iid,
        projectId: link.project_id,
        title: link.title ?? null,
        state: link.state ?? null,
        sourceUrl: link.web_url,
        linkType: link.link_type ?? "relates_to",
      });
      continue;
    }
    if (link.iid === selfIid) continue;
    if (!link.link_type || link.link_type === "relates_to") relates.push(link.iid);
    else typed.push({ iid: link.iid, linkType: link.link_type });
  }
  return { relates, typed, external };
}
