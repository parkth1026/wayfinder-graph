// 固定测试数据生成（D-03）：mulberry32 种子化，确定性输出 datasets.json + expectations.json。
// 覆盖：20 项目、单项目 10000 Issue、500 节点图、open/closed、长中文标题、多标签、未分配、
// 无 Map、跨 Map blocker、同号跨项目、环/重复关联、删除/失权对象（由控制面在运行期制造）。
import { writeFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(here, "..", "fixtures");

function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_TIME = "2026-08-01T00:00:00Z";

function isoAt(dayOffset, minutes) {
  const date = new Date(`${BASE_TIME}`);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  date.setUTCMinutes(minutes ?? 0);
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/:00Z$/, (m, _) =>
      `:${String(minutes % 60).padStart(2, "0") || "00"}Z`.replace(
        /^:00/,
        minutes % 60 ? `:${String(minutes % 60).padStart(2, "0")}` : ":00",
      ),
    );
}

function stamp(day, minute) {
  const date = new Date(`${BASE_TIME}`);
  date.setUTCDate(date.getUTCDate() + day);
  date.setUTCMinutes(minute);
  return `${date.toISOString().slice(0, 16)}:00Z`;
}

const longBody = (label) => {
  const parts = [`${label}：以下为长正文，用于阅读轨迹与滚动恢复验证。`];
  for (let i = 1; i <= 24; i += 1) {
    parts.push(
      `第 ${i} 段。这一段用于把正文撑长，验证阅读器滚动位置在 A→B→返回A 旅程中保持不变；内容编号 ${label}-${i}。涉及协议初始化、请求响应、断线恢复与身份边界等主题的占位描述。`,
    );
  }
  return parts.join("\n\n");
};

/** GitHub 受控数据集：参与集合（owner/collaborator/organization_member）、同名仓库、
 * PR 混入、原生 parent/sub-issues/dependencies、跨仓库目标、issue 权限独立样例。 */
export function generateGitHubDatasets() {
  const users = [
    { id: 7001, login: "reviewer", name: "Reviewer", token: "token-reviewer-fixed" },
    { id: 7002, login: "developer", name: "Developer", token: "token-developer-fixed" },
    { id: 7003, login: "alice", name: "Alice", token: "token-alice-fixed" },
  ];
  const repos = [];
  const issues = {};
  const comments = {};
  const parents = {};
  const subIssues = {};
  const dependencies = {};

  const repo = (id, fullName, extra = {}) => {
    const [ownerLogin, name] = fullName.split("/");
    const record = {
      id,
      fullName,
      name,
      ownerLogin,
      hasIssues: true,
      private: false,
      affiliations: { reviewer: "owner", developer: "collaborator", alice: "organization_member" },
      issueAccess: { reviewer: "readable", developer: "readable", alice: "readable" },
      ...extra,
    };
    repos.push(record);
    issues[id] = [];
    return record;
  };

  const gh = (repoId, entry) => {
    issues[repoId].push({
      state: "open",
      labels: [],
      assignees: [],
      comments: 0,
      ...entry,
      created_at: entry.created_at ?? entry.updated_at,
    });
  };

  const comment = (repoId, number, author, day, minute, body) => {
    const key = `${repoId}:${number}`;
    (comments[key] ??= []).push({ author, created_at: stamp(day, minute), body });
  };

  // 901 studio/agent-tools（组织成员仓库；与 902 同名）
  repo(901, "studio/agent-tools");
  gh(901, {
    number: 10,
    title: "GitHub 组织样例 Map",
    state: "open",
    labels: [{ name: "wayfinder:map" }],
    assignees: [{ login: "reviewer" }],
    updated_at: stamp(20, 500),
    body: "组织仓库的 Wayfinder Map；原生父子与正文归属在此仓库分别验证。",
  });
  gh(901, {
    number: 11,
    title: "子任务：参与集合分页读取",
    state: "open",
    labels: [{ name: "wayfinder:task" }],
    assignees: [{ login: "developer" }],
    updated_at: stamp(18, 400),
    body: "Part of #10\n\n验证 /user/repos 全量分页与本地检索。",
    comments: 2,
  });
  comment(901, 11, "reviewer", 18, 410, "参与集合必须完整分页。");
  comment(901, 11, "developer", 18, 420, "已覆盖 Link rel=next。");
  gh(901, {
    number: 12,
    title: "子任务：PR 排除",
    state: "closed",
    labels: [{ name: "wayfinder:task" }],
    assignees: [],
    updated_at: stamp(16, 300),
    body: "Part of #10\n\nIssues API 混入的 PR 不得进入 Issue 图。",
  });
  // PR 混入（列表中穿插 pull_request 项；产品必须过滤）
  gh(901, {
    number: 13,
    title: "PR: 修复分页游标",
    state: "open",
    isPullRequest: true,
    updated_at: stamp(17, 100),
    body: "这是 Pull Request，不是 Issue。",
  });
  gh(901, {
    number: 14,
    title: "普通 Issue：无归属",
    state: "open",
    labels: [{ name: "bug" }],
    assignees: [{ login: "alice" }],
    updated_at: stamp(15, 200),
    body: "无 Wayfinder 归属的普通 GitHub Issue。",
  });
  gh(901, {
    number: 15,
    title: "PR: 文档更新",
    state: "closed",
    isPullRequest: true,
    updated_at: stamp(14, 100),
    body: "另一个 PR。",
  });
  gh(901, {
    number: 16,
    title: "原生父样例：子项",
    state: "open",
    labels: [{ name: "wayfinder:task" }],
    assignees: [{ login: "reviewer" }],
    updated_at: stamp(13, 100),
    body: "Part of #20\n\n原生父 #10 与正文 Map #20 并存，两个来源分别展示。",
  });
  parents["901:16"] = 10;
  subIssues["901:10"] = [16];
  // 原生依赖：#12 blocked_by #11；#11 blocking #12（方向保留）
  dependencies["901:12"] = { blockedBy: [{ number: 11 }], blocking: [] };
  dependencies["901:11"] = { blockedBy: [], blocking: [{ number: 12 }] };
  gh(901, {
    number: 20,
    title: "正文 Map 样例（与原生父不同）",
    state: "open",
    labels: [{ name: "wayfinder:map" }],
    assignees: [],
    updated_at: stamp(12, 100),
    body: "#16 的正文 Part of 指向本 Map，而其原生父是 #10。",
  });

  // 902 research/agent-tools（reviewer 自有；与 901 同名不同 owner）
  repo(902, "research/agent-tools", {
    affiliations: { reviewer: "owner", developer: "organization_member", alice: "collaborator" },
  });
  gh(902, {
    number: 10,
    title: "同名仓库的 #10（research）",
    state: "open",
    labels: [],
    assignees: [{ login: "reviewer" }],
    updated_at: stamp(11, 100),
    body: "research/agent-tools 的 #10；与 studio/agent-tools 的 #10 不得串。",
  });
  gh(902, {
    number: 11,
    title: "同名仓库的 #11",
    state: "closed",
    labels: [{ name: "docs" }],
    assignees: [],
    updated_at: stamp(10, 100),
    body: "research 侧普通条目。",
  });

  // 903 chen/private-pool（developer 自有私有仓库）
  repo(903, "chen/private-pool", {
    private: true,
    affiliations: { developer: "owner", reviewer: "collaborator" },
  });
  for (let n = 1; n <= 6; n += 1) {
    gh(903, {
      number: n,
      title: `私有仓库 Issue #${n}`,
      state: n === 3 ? "closed" : "open",
      labels: n % 2 ? [{ name: "pool" }] : [],
      assignees: [{ login: "developer" }],
      updated_at: stamp(9, n * 30),
      body: `chen/private-pool 条目 ${n}。`,
    });
  }

  // 904 chen/wide-family（>100 原生子 Issue：关系分页验证）
  repo(904, "chen/wide-family");
  gh(904, {
    number: 1,
    title: "宽家族父 Issue（130 个原生子项）",
    state: "open",
    labels: [],
    assignees: [],
    updated_at: stamp(8, 600),
    body: "原生 sub-issues 分页（>1 页）样例。",
  });
  subIssues["904:1"] = [];
  for (let n = 2; n <= 131; n += 1) {
    gh(904, {
      number: n,
      title: `宽家族子项 #${n}`,
      state: n % 5 === 0 ? "closed" : "open",
      labels: [],
      assignees: [],
      updated_at: stamp(8, 600 + n),
      body: `原生子项 ${n}。`,
    });
    subIssues["904:1"].push(n);
    parents[`904:${n}`] = 1;
  }

  // 905 chen/no-issues（Issue 功能禁用）
  repo(905, "chen/no-issues", { hasIssues: false });
  gh(905, {
    number: 1,
    title: "不会出现的 Issue",
    state: "open",
    labels: [],
    assignees: [],
    updated_at: stamp(4, 30),
    body: "Issue 功能禁用。",
  });

  // 906 chen/mixed-prs（多页 Issue 列表且每页混 PR：130 Issue + 65 PR = 195 条，2 页）
  repo(906, "chen/mixed-prs");
  for (let n = 1; n <= 130; n += 1) {
    gh(906, {
      number: n,
      title: `混合条目 #${n}`,
      state: n % 3 === 0 ? "closed" : "open",
      labels: [{ name: "mixed" }],
      assignees: [],
      updated_at: stamp(7, n * 20),
      body: `普通 Issue ${n}。`,
    });
    if (n % 2 === 0)
      gh(906, {
        number: 1000 + n,
        title: `混合 PR #${1000 + n}`,
        state: "open",
        isPullRequest: true,
        updated_at: stamp(7, n * 20 + 5),
        body: "PR 条目。",
      });
  }

  // 900 系列 filler：凑足 >100 参与仓库（/user/repos 分页 ≥2 页）
  for (let i = 1; i <= 100; i += 1) {
    const id = 5000 + i;
    repo(id, `studio/pad-${String(i).padStart(3, "0")}`, {
      affiliations: { reviewer: "organization_member", developer: "organization_member" },
    });
    gh(id, {
      number: 1,
      title: `填充仓库 Issue #${i}`,
      state: "open",
      labels: [{ name: "pad" }],
      assignees: [],
      updated_at: stamp(5, i),
      body: `参与集合分页填充 ${i}。`,
    });
  }

  // 907 external/dep-target：不在任何用户参与集合内；仅作为跨仓库依赖目标存在
  repo(907, "external/dep-target", { affiliations: {}, issueAccess: {} });
  gh(907, {
    number: 5,
    title: "外部仓库被依赖的 Issue",
    state: "open",
    labels: [],
    assignees: [],
    updated_at: stamp(6, 100),
    body: "外部目标；参与集合之外，只能作为跨仓库关系出现。",
  });
  // 901 #14 跨仓库依赖 external/dep-target#5（blocked_by）与跨仓库子项
  dependencies["901:14"] = { blockedBy: [{ number: 5, repoId: 907 }], blocking: [] };
  subIssues["901:20"] = [{ number: 5, repoId: 907 }];

  return { users, repos, issues, comments, parents, subIssues, dependencies };
}

export function generateDatasets() {
  const random = mulberry32(0x6a7261);
  const users = [
    { id: 1, username: "reviewer", name: "Reviewer", token: "token-reviewer-fixed" },
    { id: 2, username: "developer", name: "Developer", token: "token-developer-fixed" },
    { id: 3, username: "alice", name: "Alice", token: "token-alice-fixed" },
  ];
  const projects = [];
  const issues = {};
  const notes = {};
  const links = {};

  const project = (id, path, name, extra = {}) => {
    const record = {
      id,
      path,
      name,
      webUrl: `/`,
      issuesEnabled: true,
      visibility: "private",
      access: { reviewer: true, developer: true, alice: true },
      ...extra,
    };
    projects.push(record);
    issues[id] = [];
    return record;
  };

  const issue = (projectId, entry) => {
    issues[projectId].push({
      state: "opened",
      labels: [],
      assignees: [],
      user_notes_count: 0,
      ...entry,
      created_at: entry.created_at ?? entry.updated_at,
    });
  };

  const note = (projectId, iid, author, day, minute, body) => {
    const key = `${projectId}:${iid}`;
    (notes[key] ??= []).push({ author, created_at: stamp(day, minute), body, system: false });
  };

  const link = (projectId, a, b) => {
    const key = `${projectId}:${a}`;
    (links[key] ??= []).push({ iid: b, link_type: "relates_to" });
    const key2 = `${projectId}:${b}`;
    (links[key2] ??= []).push({ iid: a, link_type: "relates_to" });
  };

  // ── 101 team/alpha：核心样例（对照 v5 旅程语义手工构造） ──
  project(101, "team/alpha", "核心样例 / Alpha");
  issue(101, {
    iid: 10,
    title: "ZCode 接入与验证",
    state: "opened",
    labels: ["wayfinder:map", "priority:high"],
    assignees: ["reviewer"],
    updated_at: stamp(20, 480),
    description:
      "将 ZCode 接入能力划分为协议、认证、分发和集成验证。\n\n此 Map 的关闭状态不代表所有验证已经完成，具体证据以子 Issue 为准。",
  });
  issue(101, {
    iid: 11,
    title: "协议调研：确认请求与恢复语义",
    state: "closed",
    labels: ["wayfinder:research", "provider:zcode"],
    assignees: ["developer"],
    updated_at: stamp(18, 300),
    description: `Part of #10\n\n${longBody("协议调研")}`,
    user_notes_count: 2,
  });
  note(101, 11, "reviewer", 18, 310, "保留请求与响应证据。");
  note(101, 11, "developer", 18, 320, "协议调研已关闭，实施仍需独立验证。");
  issue(101, {
    iid: 12,
    title: "主通道选型与边界裁决",
    state: "opened",
    labels: ["wayfinder:task", "backend", "priority:high"],
    assignees: ["reviewer"],
    updated_at: stamp(21, 60),
    description: "Part of #10\nBlocked by: #11\n\n采用明确的请求通道，控制层不承担界面状态。",
    user_notes_count: 1,
  });
  note(101, 12, "alice", 21, 70, "明确客户端与后端的边界。");
  issue(101, {
    iid: 13,
    title: "认证检测：复用本机凭据并解释失败",
    state: "opened",
    labels: ["wayfinder:task", "auth"],
    assignees: ["alice"],
    updated_at: stamp(22, 120),
    description: `Part of #10\nBlocked by: #12\n\n检查绑定实例、身份与项目 Issue API 是否可读。\n\n不在产品中登录或录入 token；未认证时说明外部处理方式，404 不擅自区分项目不存在与无权限。`,
    user_notes_count: 4,
  });
  note(101, 13, "reviewer", 22, 130, "已有 clone 不是 API 权限证明。");
  note(101, 13, "alice", 22, 140, "缺少凭据适配器要和未登录分开提示。");
  note(101, 13, "developer", 22, 150, "认证失效与身份变化分别给处置。");
  note(101, 13, "reviewer", 22, 160, "检测入口需要可重试。");
  issue(101, {
    iid: 14,
    title: "文档补充：安装失败诊断说明",
    state: "opened",
    labels: ["wayfinder:task", "docs"],
    assignees: [],
    updated_at: stamp(19, 200),
    description:
      "Part of #10\nBlocked by: #11\n\n用户需要明确知道缺少的是运行时、凭据，还是网络连接。",
    user_notes_count: 0,
  });
  issue(101, {
    iid: 15,
    title: "独立发行：运行时与升级策略",
    state: "opened",
    labels: ["wayfinder:task", "release"],
    assignees: ["developer"],
    updated_at: stamp(21, 500),
    description: "Part of #10\nBlocked by: #11, #12, #21\n\nWindows 发行包无需前端构建环境。",
    user_notes_count: 1,
  });
  note(101, 15, "reviewer", 21, 510, "正式包不依赖主仓源码。");
  issue(101, {
    iid: 16,
    title: "归档样例：已关闭子项",
    state: "closed",
    labels: ["wayfinder:task"],
    assignees: ["developer"],
    updated_at: stamp(5, 100),
    description: "Part of #10\n\n已关闭的子项作为 closed 前置保留在图中。",
    user_notes_count: 0,
  });
  issue(101, {
    iid: 20,
    title: "测试环境准备",
    state: "opened",
    labels: ["wayfinder:map", "infrastructure"],
    assignees: ["developer"],
    updated_at: stamp(15, 50),
    description: "准备独立的验收环境，不与生产状态混用。",
  });
  issue(101, {
    iid: 21,
    title: "外部依赖：隔离测试环境",
    state: "opened",
    labels: ["wayfinder:task", "infrastructure"],
    assignees: ["developer"],
    updated_at: stamp(16, 80),
    description: "Part of #20\n\n这是跨 Map 依赖，不属于 #10。",
  });
  issue(101, {
    iid: 30,
    title: "普通 Issue：无归属样例",
    state: "opened",
    labels: ["docs", "bug"],
    assignees: [],
    updated_at: stamp(12, 40),
    description: "本 Issue 没有 Wayfinder 归属，不自动补造 Map。",
    user_notes_count: 1,
  });
  note(101, 30, "alice", 12, 60, "需要提供操作后重试入口。");
  issue(101, {
    iid: 31,
    title:
      "长中文标题验证：协议初始化与断线恢复语义在多窗口独立状态下的一致性检查以及跨项目同号Issue不串数据的边界确认",
    state: "opened",
    labels: ["long-title"],
    assignees: ["reviewer"],
    updated_at: stamp(11, 30),
    description: "长中文标题，用于列表渲染与搜索。",
  });
  issue(101, {
    iid: 32,
    title: "多标签：同时包含 tag-a 与 tag-b",
    state: "closed",
    labels: ["multi", "tag-a", "tag-b"],
    assignees: ["alice"],
    updated_at: stamp(9, 10),
    description: "标签 AND/OR 组合筛选的锚点之一。",
  });
  issue(101, {
    iid: 33,
    title: "多标签：仅 tag-a",
    state: "opened",
    labels: ["tag-a"],
    assignees: ["developer"],
    updated_at: stamp(9, 20),
    description: "AND 时不应命中，OR 时应命中。",
  });
  issue(101, {
    iid: 34,
    title: "多标签：仅 tag-b",
    state: "opened",
    labels: ["tag-b"],
    assignees: [],
    updated_at: stamp(9, 30),
    description: "AND 时不应命中，OR 时应命中。",
  });
  issue(101, {
    iid: 35,
    title: "多标签：无相关标签",
    state: "opened",
    labels: ["multi"],
    assignees: ["reviewer"],
    updated_at: stamp(9, 40),
    description: "两种模式都不应命中。",
  });
  issue(101, {
    iid: 36,
    title: "未分配且无标签无归属",
    state: "opened",
    labels: [],
    assignees: [],
    updated_at: stamp(8, 15),
    description: "空字段样例。",
  });
  issue(101, {
    iid: 40,
    title: "环依赖：A",
    state: "opened",
    labels: ["wayfinder:task"],
    assignees: ["alice"],
    updated_at: stamp(7, 20),
    description: "Blocked by: #41\n\n与 #41 构成阻塞环。",
  });
  issue(101, {
    iid: 41,
    title: "环依赖：B",
    state: "opened",
    labels: ["wayfinder:task"],
    assignees: ["alice"],
    updated_at: stamp(7, 25),
    description: "Blocked by: #40\n\n与 #40 构成阻塞环。",
  });
  link(101, 12, 14);
  link(101, 13, 15);
  link(101, 33, 34);
  link(101, 40, 41);

  // ── 102 team/beta：孪生项目（与 alpha 同号） ──
  project(102, "team/beta", "孪生项目 / Beta");
  for (let iid = 10; iid <= 17; iid += 1) {
    issue(102, {
      iid,
      title: `Beta #${iid}：孪生标题（不得与 Alpha 混用）`,
      state: iid % 3 === 0 ? "closed" : "opened",
      labels: iid % 2 === 0 ? ["wayfinder:task", "beta"] : ["beta"],
      assignees: iid % 4 === 0 ? [] : ["developer"],
      updated_at: stamp(10 + iid, iid * 7),
      description: `这是 team/beta 项目的 #${iid}。正文以 Beta 开头，任何跨项目串数据都会让该特征消失。\n\nBlocked by: ${iid > 10 ? `#${iid - 1}` : "无"}`,
    });
  }
  link(102, 10, 11);
  link(102, 13, 14);

  // ── 103 team/gamma：普通 GitLab 项目（无 Wayfinder） ──
  project(103, "team/gamma", "普通项目 / Gamma");
  for (let iid = 1; iid <= 10; iid += 1) {
    issue(103, {
      iid,
      title: `Gamma 普通 Issue #${iid}`,
      state: iid === 4 || iid === 9 ? "closed" : "opened",
      labels: iid % 2 === 0 ? ["area:ui"] : [],
      assignees: iid % 3 === 0 ? [] : ["reviewer"],
      updated_at: stamp(6 + iid, iid * 11),
      description: `普通 GitLab 项目的 Issue #${iid}，无 Wayfinder 标签、无 Map 归属。`,
      user_notes_count: iid === 3 ? 2 : 0,
    });
  }
  note(103, 3, "developer", 9, 30, "普通项目也应有讨论。");
  note(103, 3, "reviewer", 9, 45, "原生关联展示在关系页签。");
  link(103, 3, 5);
  link(103, 7, 8);

  // ── 105/106/107：权限与功能态样例 ──
  project(105, "team/forbidden", "受限项目 / Forbidden", {
    access: { reviewer: true, developer: false, alice: true },
  });
  for (let iid = 1; iid <= 3; iid += 1) {
    issue(105, {
      iid,
      title: `受限项目 Issue #${iid}`,
      state: "opened",
      labels: [],
      assignees: ["reviewer"],
      updated_at: stamp(4, iid * 20),
      description: "developer 身份对该项目无权限。",
    });
  }
  project(106, "team/disabled", "禁用Issue / Disabled", { issuesEnabled: false });
  issue(106, {
    iid: 1,
    title: "不会出现的 Issue",
    state: "opened",
    labels: [],
    assignees: [],
    updated_at: stamp(4, 30),
    description: "该项目 Issue 功能被禁用。",
  });
  project(107, "team/hidden", "仅评审者 / Hidden", {
    access: { reviewer: true, developer: false, alice: false },
  });
  for (let iid = 1; iid <= 4; iid += 1) {
    issue(107, {
      iid,
      title: `隐藏项目 Issue #${iid}`,
      state: "opened",
      labels: [],
      assignees: ["reviewer"],
      updated_at: stamp(5, iid * 25),
      description: "只有 reviewer 可见；其他人 404。",
    });
  }

  // ── 120 neon/TWE/aes-agent：原型 live 深链映射项目 ──
  project(120, "neon/TWE/aes-agent", "neon / TWE / aes-agent");
  issue(120, {
    iid: 10,
    title: "Live 映射 Map",
    state: "opened",
    labels: ["wayfinder:map"],
    assignees: ["reviewer"],
    updated_at: stamp(14, 100),
    description: "原型 live 深链指向本项目的 Map。",
  });
  for (let iid = 11; iid <= 15; iid += 1) {
    issue(120, {
      iid,
      title: `Live 映射子项 #${iid}`,
      state: "opened",
      labels: ["wayfinder:task"],
      assignees: ["developer"],
      updated_at: stamp(14, 100 + iid),
      description: `Part of #10\n\n子项 ${iid}。`,
    });
  }

  // ── 104 scale/mega：10000 Issue + 500 节点图 ──
  project(104, "scale/mega", "规模项目 / Mega");
  issue(104, {
    iid: 1,
    title: "规模 Map：500 节点图焦点",
    state: "opened",
    labels: ["wayfinder:map", "scale"],
    assignees: ["reviewer"],
    updated_at: stamp(30, 600),
    description: "500 节点图的 Map 焦点；子项 2..492，外部 blocker 493..501。",
  });
  const assigneeCycle = ["reviewer", "developer", "alice", ""];
  for (let iid = 2; iid <= 492; iid += 1) {
    const parts = ["Part of #1"];
    const blockers = [];
    if (iid % 10 === 0 && iid > 2) blockers.push(iid - 1);
    if (iid % 50 === 0) blockers.push(492 + iid / 50);
    if (blockers.length) parts.push(`Blocked by: ${blockers.map((b) => `#${b}`).join(", ")}`);
    issue(104, {
      iid,
      title: `Mega 子项 #${iid}：规模化验证任务`,
      state: iid % 7 === 0 ? "closed" : "opened",
      labels: iid % 5 === 0 ? ["wayfinder:research", "gen"] : ["wayfinder:task", "gen"],
      assignees: assigneeCycle[iid % 4] ? [assigneeCycle[iid % 4]] : [],
      updated_at: stamp(2 + (iid % 28), iid % 1440),
      description: `${parts.join("\n")}\n\n规模化数据生成项 ${iid}。`,
    });
  }
  for (let iid = 493; iid <= 501; iid += 1) {
    issue(104, {
      iid,
      title: `Mega 外部 blocker #${iid}`,
      state: "opened",
      labels: ["gen", "external"],
      assignees: ["developer"],
      updated_at: stamp(3 + (iid % 20), iid % 720),
      description: "无所属 Map 的外部依赖，阻塞 Mega Map 的部分子项。",
    });
  }
  for (let iid = 502; iid <= 10000; iid += 1) {
    const roll = random();
    const labels =
      roll < 0.3
        ? ["gen", `pool-${iid % 7}`]
        : roll < 0.5
          ? ["wayfinder:task", "gen"]
          : roll < 0.6
            ? []
            : ["gen", "pool-extra"];
    issue(104, {
      iid,
      title:
        roll < 0.5
          ? `Mega 常规条目 ${iid}：${Math.floor(random() * 10000)} 号工单`
          : `Mega entry ${iid}: routine item ${Math.floor(random() * 10000)}`,
      state: iid % 3 === 0 ? "closed" : "opened",
      labels,
      assignees: iid % 13 === 0 ? [] : [assigneeCycle[iid % 4] || "reviewer"],
      updated_at: stamp(iid % 30, iid % 1440),
      description: `生成条目 ${iid}，正文用于规模与筛选验证。`,
    });
  }
  // 搜索锚点与筛选锚点（在生成尾部覆盖确定性特征）。
  const anchor = issues[104].find((i) => i.iid === 600);
  anchor.title = "搜索锚点-唯一匹配词-蘋果梨子鳳梨榴槤";
  anchor.description = "唯一匹配词搜索锚点；只应命中本条。";
  anchor.labels = ["anchor"];
  const anchor2 = issues[104].find((i) => i.iid === 7000);
  anchor2.labels = ["anchor", "pool-1"];
  anchor2.state = "closed";
  for (let iid = 2; iid <= 492; iid += 37) {
    if (iid + 1 <= 492) link(104, iid, iid + 1);
  }

  // ── 其余项目：凑足 20 个常用仓库 ──
  project(121, "team/p15", "填充项目 15 / P15");
  for (let iid = 1; iid <= 8; iid += 1) {
    issue(121, {
      iid,
      title: `P15 Issue #${iid}`,
      state: iid % 3 === 0 ? "closed" : "opened",
      labels: ["filler"],
      assignees: ["alice"],
      updated_at: stamp(16, iid * 9),
      description: `填充项目 15 条目 ${iid}。`,
    });
  }
  for (let index = 3; index <= 14; index += 1) {
    const id = 100 + index + 5; // 108..119
    project(
      id,
      `team/p${String(index).padStart(2, "0")}`,
      `填充项目 ${index} / P${String(index).padStart(2, "0")}`,
    );
    const count = 6 + (index % 9);
    for (let iid = 1; iid <= count; iid += 1) {
      issue(id, {
        iid,
        title: `P${index} Issue #${iid}`,
        state: iid % 4 === 0 ? "closed" : "opened",
        labels: iid % 3 === 0 ? ["filler"] : [],
        assignees: iid % 2 === 0 ? ["alice"] : ["developer"],
        updated_at: stamp(index, iid * 13),
        description: `填充项目条目 ${iid}，用于项目切换与多窗口。`,
      });
    }
  }

  return { users, projects, issues, notes, links, github: generateGitHubDatasets() };
}

/** 期望结果：与数据同一遍确定性计算，避免手写漂移。 */
export function computeExpectations(datasets) {
  const byProject = (projectId) => datasets.issues[projectId];
  const rowOf = (issue) => ({
    iid: issue.iid,
    state: issue.state,
    labels: issue.labels,
    assignee: issue.assignees[0] ?? "",
  });
  const kindOf = (labels) => {
    for (const label of labels) {
      if (label.startsWith("wayfinder:")) {
        const kind = label.slice("wayfinder:".length);
        if (["map", "research", "prototype", "grilling", "task"].includes(kind)) return kind;
      }
    }
    return "issue";
  };
  const mapIidOf = (issue) => {
    const match = (issue.description ?? "").match(/^Part of\s+#?(\d+)\s*$/m);
    return match ? Number(match[1]) : null;
  };
  const blockersOf = (issue) => {
    const match = (issue.description ?? "").match(/^Blocked by:?\s*(.+)$/m);
    if (!match?.[1]) return [];
    return [...match[1].matchAll(/#(\d+)/g)].map((hit) => Number(hit[1]));
  };
  const relatesPairs = (projectId) => {
    const pairs = new Map();
    for (const [key, list] of Object.entries(datasets.links)) {
      if (!key.startsWith(`${projectId}:`)) continue;
      const self = Number(key.split(":")[1]);
      for (const other of list) {
        const k = self < other.iid ? `${self}:${other.iid}` : `${other.iid}:${self}`;
        pairs.set(k, self < other.iid ? [self, other.iid] : [other.iid, self]);
      }
    }
    return [...pairs.values()];
  };

  const expect = { alpha: {}, beta: {}, gamma: {}, mega: {}, legacy: {}, scale: {} };
  const alpha = byProject(101).map(rowOf);

  const filter = (projectId, predicate) =>
    byProject(projectId)
      .filter(predicate)
      .map((i) => i.iid)
      .sort((a, b) => a - b);
  const hasOpenBlocker = (projectId, issue) =>
    blockersOf(issue).some((b) => {
      const other = byProject(projectId).find((x) => x.iid === b);
      return other && other.state === "opened";
    });

  expect.alpha.total = byProject(101).length;
  expect.alpha.open = filter(101, (i) => i.state === "opened");
  expect.alpha.closed = filter(101, (i) => i.state === "closed");
  expect.alpha.unassigned = filter(101, (i) => !i.assignees.length);
  expect.alpha.tagAnd = filter(
    101,
    (i) => i.labels.includes("tag-a") && i.labels.includes("tag-b"),
  );
  expect.alpha.tagOr = filter(101, (i) => i.labels.includes("tag-a") || i.labels.includes("tag-b"));
  expect.alpha.blockedYes = filter(101, (i) => hasOpenBlocker(101, i));
  expect.alpha.blockedNo = filter(101, (i) => !hasOpenBlocker(101, i));
  expect.alpha.typeTask = filter(101, (i) => kindOf(i.labels) === "task");
  expect.alpha.typeMap = filter(101, (i) => kindOf(i.labels) === "map");
  expect.alpha.mapNone = filter(101, (i) => mapIidOf(i) === null && kindOf(i.labels) !== "map");
  expect.alpha.map10 = filter(101, (i) => mapIidOf(i) === 10);
  expect.alpha.ownerReviewer = filter(101, (i) => i.assignees[0] === "reviewer");
  expect.alpha.uniqueQuery = filter(101, (i) => i.title.includes("长中文标题验证"));
  expect.alpha.treeChild12Only = [12];
  expect.beta.total = byProject(102).length;
  expect.beta.iid10Title = byProject(102).find((i) => i.iid === 10).title;
  expect.gamma.total = byProject(103).length;
  expect.gamma.noMaps = byProject(103).every((i) => kindOf(i.labels) !== "map");

  // 图范围：map #10 → 子项 ∪ 其 blocker；issue #15 → Blocked by 双向闭包。
  const alphaScopeMap10 = new Set();
  for (const issue of byProject(101)) {
    if (mapIidOf(issue) === 10 && kindOf(issue.labels) !== "map") alphaScopeMap10.add(issue.iid);
  }
  for (const iid of [...alphaScopeMap10]) {
    for (const b of blockersOf(byProject(101).find((x) => x.iid === iid))) alphaScopeMap10.add(b);
  }
  alphaScopeMap10.delete(10);
  expect.alpha.graphMap10Nodes = [...alphaScopeMap10].sort((a, b) => a - b);
  expect.alpha.graphMap10External = expect.alpha.graphMap10Nodes.filter(
    (iid) => mapIidOf(byProject(101).find((x) => x.iid === iid)) !== 10,
  );
  const closure = new Set([15]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const issue of byProject(101)) {
      const bs = blockersOf(issue);
      for (const b of bs) {
        if (closure.has(b) || closure.has(issue.iid)) {
          for (const id of [b, issue.iid]) {
            if (!closure.has(id)) {
              closure.add(id);
              changed = true;
            }
          }
        }
      }
    }
  }
  closure.delete(10); // Map 节点不进节点列表
  expect.alpha.graphIssue15Nodes = [...closure].sort((a, b) => a - b);
  expect.alpha.relatesPairs = relatesPairs(101);

  expect.mega.total = byProject(104).length;
  expect.mega.open = filter(104, (i) => i.state === "opened").length;
  expect.mega.closed = filter(104, (i) => i.state === "closed").length;
  expect.mega.unassigned = filter(104, (i) => !i.assignees.length).length;
  expect.mega.uniqueSearchIid = 600;
  expect.mega.uniqueSearchWord = "蘋果梨子鳳梨榴槤";
  expect.mega.closedPool1 = filter(104, (i) => i.state === "closed" && i.labels.includes("pool-1"));
  const megaScopeMap1 = new Set();
  for (const issue of byProject(104)) {
    if (mapIidOf(issue) === 1 && kindOf(issue.labels) !== "map") megaScopeMap1.add(issue.iid);
  }
  for (const iid of [...megaScopeMap1]) {
    for (const b of blockersOf(byProject(104).find((x) => x.iid === iid))) megaScopeMap1.add(b);
  }
  megaScopeMap1.delete(1);
  expect.mega.graphMap1NodeCount = megaScopeMap1.size;
  expect.scale.projects = datasets.projects.length;

  expect.legacy.projectId = 120;
  expect.legacy.path = "neon/TWE/aes-agent";
  return expect;
}

export function ensureFixtures() {
  const datasetFile = join(FIXTURES_DIR, "datasets.json");
  const expectFile = join(FIXTURES_DIR, "expectations.json");
  const versionFile = join(FIXTURES_DIR, "VERSION.txt");
  const VERSION = "4";
  mkdirSync(FIXTURES_DIR, { recursive: true });
  const stale = (() => {
    try {
      return readFileSync(versionFile, "utf8").trim() !== VERSION;
    } catch {
      return true;
    }
  })();
  if (stale || !existsSync(datasetFile) || !existsSync(expectFile)) {
    const datasets = generateDatasets();
    const expectations = computeExpectations(datasets);
    writeFileSync(datasetFile, JSON.stringify(datasets), "utf8");
    writeFileSync(expectFile, JSON.stringify(expectations, null, 1), "utf8");
    writeFileSync(versionFile, VERSION, "utf8");
  }
  const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
  return {
    datasetFile,
    expectFile,
    datasetSha256: sha(datasetFile),
    expectationsSha256: sha(expectFile),
    datasets: JSON.parse(readFileSync(datasetFile, "utf8")),
    expectations: JSON.parse(readFileSync(expectFile, "utf8")),
  };
}
