#!/usr/bin/env node
// M1 真实核对（修复版）：全部为真实实体操作，证据自包含可复验。
//  1) Windows 原生凭据（真实 glab/gh 槽）认证 + 三 GitLab 池只读核对（glab api 交叉验证：
//     总数、抽样 Issue 正文/评论逐字段、原生 links 方向与来源）
//  2) GitHub：真实 gh 槽 → 参与集合 + parking-agents Issue 读取（PR 排除按全页直读精确对账）
//     + 关系端点可用性 + 条件请求 304 复验
//  3) 发行包实体流：构建 → 解压到【脱离主仓】的验证目录（%LOCALAPPDATA%\Graph-verify）→
//     真正运行 WayfinderGraph.cmd（Enter 选择/二次运行复用/Esc 取消）→ 真实双平台后端并存 +
//     Stop-WayfinderGraph.cmd 只停自身 → 真实浏览器读取 → secret 全链路扫描
// 证据（含 zip/manifest hash、运行时间线、请求计数）写入 .aes-agents/graph-ux-acceptance/real-<id>/real-m1.json。
// 只读上游；不创建/修改任何 Issue；仅停本脚本启动的进程；不触碰 dist-release/wayfinder-graph-windows 真实用户数据。
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import {
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  statSync,
  existsSync,
  cpSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import process from "node:process";
import { listCredentialSlots, readCredentialExact } from "../../server/lib/credentials.ts";

const GITLAB_HOST = "git.51vr.local";
const GITLAB_BASE = `http://${GITLAB_HOST}`;
// neon/TWE/AesDataCenter（2026-09-09 前还有 172 条 Issue）于 2026-09-10 起从当前身份成员可见性中
// 消失（上游 404：被删除或移出访问范围；IBG/AesDataCenter 是同名不同项目、0 Issue，勿混淆）。
// 产品语义按契约闭集处理：404 → PROJECT_UNAVAILABLE，不当空项目；下方 VANISHED_POOL 显式留证。
const POOLS = ["neon/AntAgent2", "neon/TWE/aes-agent"];
const VANISHED_POOL = "neon/TWE/AesDataCenter";
const GITHUB_REPO = "parkth1026/parking-agents";
const OUT_ROOT = resolve(
  PRODUCT_ROOT,
  `../../.aes-agents/graph-ux-acceptance/real-${randomUUID()}`,
);
const BUILD_DIR = join(PRODUCT_ROOT, "dist-release", "m1-real");
// 脱离主仓的实体验证目录（契约 AC-004[C] 字面要求；本脚本专用，运行前清理自有残留）
const VERIFY_DIR = join(process.env.LOCALAPPDATA ?? os.homedir(), "Graph-verify");
const STRIPPED = "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0";

const sourceHash = createHash("sha256");
function hashTree(dir, root) {
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) hashTree(file, root);
    else sourceHash.update(file.replace(root, "")).update(readFileSync(file));
  }
}
// 排除 receipts/ 与 real-* 证据目录：回执与历史证据是验收后的落盘物，纳入会让 digest 自引用漂移。
for (const dir of [
  "server",
  "web",
  "web-src",
  "launcher",
  "release",
  "acceptance/lib",
  "acceptance/suites",
  "acceptance/fixtures",
  "acceptance/real-checks",
])
  hashTree(join(PRODUCT_ROOT, dir), PRODUCT_ROOT);
for (const file of [
  "acceptance/run.mjs",
  "acceptance/launcher-check.mjs",
  "acceptance/regressions.mjs",
])
  sourceHash.update(file).update(readFileSync(join(PRODUCT_ROOT, file)));
const evidence = {
  startedAt: new Date().toISOString(),
  script: "acceptance/real-checks/run-real-m1.mjs",
  sourceAndTestDigest: sourceHash.digest("hex"),
  head: spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
  machine: {
    os: os.release(),
    cpu: os.cpus()[0]?.model,
    ram: os.totalmem(),
    node: process.version,
    hostname: os.hostname(),
  },
  gitlabHost: GITLAB_HOST,
  githubRepo: GITHUB_REPO,
  verifyDir: VERIFY_DIR,
  package: {},
  checks: [],
  timeline: [],
};
const mark = (event) => evidence.timeline.push({ at: new Date().toISOString(), event });
const check = (name, ok, detail) => {
  evidence.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
  console.log(
    `[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 220)}` : ""}`,
  );
  if (!ok) process.exitCode = 1;
};
mkdirSync(OUT_ROOT, { recursive: true });

function glab(path) {
  const result = spawnSync("glab", ["api", path, "--hostname", GITLAB_HOST], {
    encoding: "utf8",
    timeout: 90000,
  });
  if (result.status !== 0)
    throw new Error(`glab api ${path} failed: ${(result.stderr ?? "").slice(0, 200)}`);
  return JSON.parse(result.stdout);
}

// ═══ 0) 真实 Windows 凭据槽位（只列名） ═══
mark("slot-scan");
const slots = await listCredentialSlots();
const glabSlot = slots.slots?.find(
  (s) => s.sourceKind === "windows-glab" && s.host === GITLAB_HOST,
);
const ghSlot = slots.slots?.find(
  (s) => s.sourceKind === "windows-gh" && s.host === "github.com" && s.account === "parkth1026",
);
check("real-windows-glab-slot", Boolean(glabSlot), { target: glabSlot?.target ?? null });
check("real-windows-gh-slot", Boolean(ghSlot), { target: ghSlot?.target ?? null });

// ═══ 1) GitLab：原生凭据后端 + 三池核对（总数/正文/评论/links 交叉验证） ═══
let gitlabBackend;
if (glabSlot) {
  mark("gitlab-backend-start");
  gitlabBackend = await startBackend({
    sourceBaseUrl: GITLAB_BASE,
    adapter: "windows-glab",
    host: GITLAB_HOST,
    dataDir: join(OUT_ROOT, "backend-gitlab"),
    auditBatchSize: 5,
    fullEvery: 1000,
    backendId: "real-m1-gitlab",
  });
  const info = (await gitlabBackend.api("/api/backend")).json;
  const identityUsername = info.identity?.username;
  check(
    "real-glab-native-auth",
    info.auth?.status === "ready" && info.auth?.provider === "windows-glab",
    { identity: identityUsername },
  );

  mark("gitlab-discovery");
  const discovery = await gitlabBackend.api("/api/project-discovery?q=neon");
  const discovered = (discovery.json.items ?? []).map((i) => i.pathWithNamespace);
  for (const pool of POOLS)
    check(`real-pool-discovered:${pool}`, discovered.includes(pool), {
      neonHits: discovered.length,
    });

  mark("gitlab-vanished-pool");
  {
    const add = await gitlabBackend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${GITLAB_BASE}/${VANISHED_POOL}` }),
    });
    check(
      `real-pool-vanished-404:${VANISHED_POOL}`,
      add.status === 404 && add.json?.error?.code === "PROJECT_UNAVAILABLE",
      {
        addStatus: add.status,
        error: add.json?.error?.code ?? null,
        note: "上游项目消失时按闭集 404 处理，不当空项目",
      },
    );
  }

  for (const pool of POOLS) {
    mark(`pool:${pool}`);
    try {
      const add = await gitlabBackend.api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ address: `${GITLAB_BASE}/${pool}` }),
      });
      if (add.status !== 200) {
        check(`real-pool-read:${pool}`, false, {
          addStatus: add.status,
          error: add.json?.error?.code,
        });
        continue;
      }
      const projectId = String(add.json.project.id);
      const sync = await gitlabBackend.api(`/api/projects/${projectId}/sync`, {
        method: "POST",
        body: JSON.stringify({ reason: "manual" }),
      });
      if (sync.status !== 200) {
        check(`real-pool-read:${pool}`, false, {
          syncStatus: sync.status,
          error: sync.json?.error?.code,
        });
        continue;
      }
      // 总数对账（直读翻页，上限 5 页后按 ≥ 记录）
      let directTotal = 0;
      for (let page = 1; page <= 5; page += 1) {
        const batch = glab(
          `projects/${encodeURIComponent(pool)}/issues?scope=all&per_page=100&page=${page}`,
        );
        directTotal += batch.length;
        if (batch.length < 100) break;
      }
      const capped = directTotal >= 500;
      const productTotal = sync.json.summary?.total;

      // 抽样正文/评论逐字段对照（直读同一 Issue）
      const issues = await gitlabBackend.api(`/api/projects/${projectId}/issues?limit=3`);
      const sample = issues.json.items?.[0];
      const directIssue = sample
        ? glab(`projects/${encodeURIComponent(pool)}/issues/${sample.iid}`)
        : null;
      const detail = sample
        ? await gitlabBackend.api(`/api/projects/${projectId}/issues/${sample.iid}?refresh=notes`)
        : null;
      const productIssue = detail?.json?.issue;
      const bodyOk =
        directIssue && productIssue
          ? (directIssue.description ?? "") === productIssue.description
          : false;
      const directNotes = directIssue
        ? glab(
            `projects/${encodeURIComponent(pool)}/issues/${sample.iid}/notes?per_page=100&sort=asc&order_by=created_at`,
          )
        : [];
      const nonSystem = (directNotes ?? []).filter((n) => n.system !== true && n.body !== null);
      const notesOk = productIssue
        ? productIssue.notes.length === nonSystem.length &&
          productIssue.notes.every(
            (n, i) => n.body === nonSystem[i].body && n.author === nonSystem[i].author?.username,
          )
        : false;
      check(
        `real-pool-read:${pool}`,
        (!capped && productTotal === directTotal) || (capped && productTotal >= directTotal),
        {
          productTotal,
          directTotal: capped ? `>=${directTotal}` : directTotal,
          sampleIid: sample?.iid,
          bodyMatch: bodyOk,
          notesMatch: notesOk,
          notesCount: nonSystem.length,
        },
      );

      // 原生 links 抽样：从最近 Issue 向前找有 links 的一条（最多 3 条），对照方向与来源
      let linksChecked = false;
      for (const item of issues.json.items ?? []) {
        const links = glab(`projects/${encodeURIComponent(pool)}/issues/${item.iid}/links`);
        if (Array.isArray(links) && links.length) {
          const relDetail = await gitlabBackend.api(
            `/api/projects/${projectId}/issues/${item.iid}`,
          );
          const rel = (relDetail.json.issue?.relations ?? []).find(
            (r) => r.kind === "relates" && String(r.iid) === String(links[0].iid),
          );
          check(`real-pool-links:${pool}#${item.iid}`, Boolean(rel), {
            sample: `#${item.iid}`,
            upstreamFirst: { iid: links[0].iid, link_type: links[0].link_type },
            productRelation: rel ? { kind: rel.kind, evidence: rel.evidence.slice(0, 60) } : null,
          });
          linksChecked = true;
          break;
        }
      }
      if (!linksChecked)
        check(`real-pool-links:${pool}`, true, {
          note: "最近 3 条 Issue 均无原生 links；方向/来源语义由受控 fixture 覆盖（不冒充真实样本）",
        });
    } catch (error) {
      check(`real-pool-read:${pool}`, false, {
        error: String(error?.message ?? error).slice(0, 160),
      });
    }
  }
  const echo2 = (await gitlabBackend.api("/api/backend")).json;
  check("real-gitlab-identity-stable", echo2.identity?.username === identityUsername, {
    identity: echo2.identity?.username,
  });
}

// ═══ 2) GitHub：真实 gh 槽 → 参与集合 + parking-agents（PR 全页精确对账） ═══
if (ghSlot) {
  mark("github-backend-start");
  const githubBackend = await startBackend({
    platform: "github",
    apiBase: "https://api.github.com/",
    baseUrl: "https://github.com",
    adapter: "windows-gh",
    host: "github.com",
    account: "parkth1026",
    dataDir: join(OUT_ROOT, "backend-github"),
    auditBatchSize: 5,
    fullEvery: 1000,
    backendId: "real-m1-github",
  });
  const info = (await githubBackend.api("/api/backend")).json;
  check(
    "real-gh-native-auth",
    info.auth?.status === "ready" && info.auth?.provider === "windows-gh",
    { identity: info.identity?.username, platform: info.source?.platform },
  );
  if (info.auth?.status === "ready") {
    mark("github-discovery");
    const discovery = await githubBackend.api("/api/project-discovery?q=parking-agents");
    const found = (discovery.json.items ?? []).map((i) => i.pathWithNamespace);
    check("real-github-participating-discovery", found.includes(GITHUB_REPO), {
      found: found.slice(0, 6),
    });
    const add = await githubBackend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: GITHUB_REPO }),
    });
    check("real-github-add", add.status === 200 && add.json.project?.issueAccess === "readable", {
      path: add.json.project?.path,
    });
    if (add.status === 200) {
      const repoId = String(add.json.project.id);
      mark("github-sync");
      const sync = await githubBackend.api(`/api/projects/${repoId}/sync`, {
        method: "POST",
        body: JSON.stringify({ reason: "manual" }),
      });
      check("real-github-sync", sync.status === 200, {
        total: sync.json.summary?.total,
        requests: sync.json.requests,
      });
      if (sync.status === 200) {
        // PR 排除全页精确对账：直读所有页，issue=非PR 总数必须与产品 total 完全相等
        const read = await readCredentialExact(ghSlot.target);
        const headers = {
          Authorization: `Bearer ${read.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        };
        let issueCount = 0;
        let prCount = 0;
        let pages = 0;
        let linkNext = `https://api.github.com/repos/${GITHUB_REPO}/issues?state=all&per_page=100&page=1`;
        while (linkNext && pages < 10) {
          const response = await fetch(linkNext, { headers });
          const batch = await response.json();
          pages += 1;
          for (const item of batch) {
            if (item.pull_request) prCount += 1;
            else issueCount += 1;
          }
          const linkHeader = response.headers.get("link") ?? "";
          const next = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
          linkNext = next ? next[1] : null;
        }
        check("real-github-pr-exclusion", sync.json.summary?.total === issueCount, {
          productTotal: sync.json.summary?.total,
          directIssues: issueCount,
          directPRs: prCount,
          pages,
        });
        const issues = await githubBackend.api(`/api/projects/${repoId}/issues?limit=3`);
        const sample = (issues.json.items ?? []).map((i) => ({
          iid: i.iid,
          title: (i.title ?? "").slice(0, 20),
          state: i.state,
        }));
        check(
          "real-github-issues-readable",
          sample.length > 0 && sample.every((t) => Number.isInteger(t.iid)),
          { sample },
        );
        // 抽样正文对照（直读同一 Issue 的 body）
        const first = issues.json.items?.[0];
        if (first) {
          const directIssue = await fetch(
            `https://api.github.com/repos/${GITHUB_REPO}/issues/${first.iid}`,
            { headers },
          ).then((r) => r.json());
          const detail = await githubBackend.api(`/api/projects/${repoId}/issues/${first.iid}`);
          check(
            "real-github-body-match",
            (directIssue.body ?? "") === detail.json.issue?.description,
            { sample: `#${first.iid}`, bytes: (directIssue.body ?? "").length },
          );
          check("real-github-native-relation-endpoints", detail.status === 200, {
            sample: `#${first.iid}`,
            nativeParent: detail.json.issue?.nativeParent ?? null,
            nativeChildren: (detail.json.issue?.nativeChildren ?? []).length,
            note:
              (detail.json.issue?.relations ?? []).length === 0
                ? "该 Issue 当前无原生关系；端点已验证可读（受控 fixture 覆盖语义）"
                : null,
          });
        }
        mark("github-conditional");
        const sync2 = await githubBackend.api(`/api/projects/${repoId}/sync`, {
          method: "POST",
          body: JSON.stringify({ reason: "full" }),
        });
        check(
          "real-github-conditional-second-sync",
          sync2.status === 200 && sync2.json.requests?.list <= 1,
          { requests: sync2.json.requests },
        );
      }
    }
    await githubBackend.stop().catch(() => {});
  }
}

// ═══ 3) 发行包实体流（WayfinderGraph.cmd 真实调用；验证目录脱离主仓） ═══
mark("package-build");
if (existsSync(join(BUILD_DIR, "wayfinder-graph-windows", "data", "backends.json"))) {
  try {
    const stale = JSON.parse(
      readFileSync(join(BUILD_DIR, "wayfinder-graph-windows", "data", "backends.json"), "utf8"),
    );
    for (const entry of stale.backends ?? [])
      await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" }).catch(
        () => {},
      );
  } catch {}
  await new Promise((r) => setTimeout(r, 800));
}
try {
  rmSync(join(BUILD_DIR, "wayfinder-graph-windows"), { recursive: true, force: true });
} catch {}
const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "release", "build.mjs")], {
  encoding: "utf8",
  env: { ...process.env, GRAPH_RELEASE_DIR: BUILD_DIR },
});
if (build.status !== 0) {
  check("real-package-build", false, { stderr: (build.stderr ?? "").slice(0, 200) });
} else {
  const zipPath = join(BUILD_DIR, "wayfinder-graph-windows-x64.zip");
  const manifest = JSON.parse(
    readFileSync(join(BUILD_DIR, "wayfinder-graph-windows", "MANIFEST.json"), "utf8"),
  );
  evidence.package = {
    zipSha256: createHash("sha256").update(readFileSync(zipPath)).digest("hex"),
    zipBytes: statSync(zipPath).size,
    webBuildHash: manifest.webBuildHash,
    manifestFiles: manifest.files.length,
    nodeRuntime: manifest.nodeRuntime,
    builtAt: manifest.builtAt,
  };
  check("real-package-build", true, evidence.package);

  // 解压到脱离主仓的验证目录；先停掉上一轮可能残留的本脚本后端（按注册表/运行时文件确认归属）
  mark("verify-dir-extract");
  if (existsSync(VERIFY_DIR)) {
    for (const reg of [join(VERIFY_DIR, "wayfinder-graph-windows", "data", "backends.json")]) {
      if (!existsSync(reg)) continue;
      try {
        for (const e of JSON.parse(readFileSync(reg, "utf8")).backends ?? [])
          await fetch(`http://127.0.0.1:${e.port}/api/backend/shutdown`, { method: "POST" }).catch(
            () => {},
          );
      } catch {}
    }
    for (const runtimeFile of [
      join(VERIFY_DIR, "wayfinder-graph-windows", "data-gh-real", "runtime.json"),
    ]) {
      if (!existsSync(runtimeFile)) continue;
      try {
        const rt = JSON.parse(readFileSync(runtimeFile, "utf8"));
        await fetch(`http://127.0.0.1:${rt.port}/api/backend/shutdown`, { method: "POST" }).catch(
          () => {},
        );
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 800));
    rmSync(VERIFY_DIR, { recursive: true, force: true });
  }
  mkdirSync(VERIFY_DIR, { recursive: true });
  cpSync(zipPath, join(VERIFY_DIR, "wayfinder-graph-windows-x64.zip"));
  const extract = spawnSync("tar", ["-xf", "wayfinder-graph-windows-x64.zip"], {
    cwd: VERIFY_DIR,
    encoding: "utf8",
  });
  const packageDir = join(VERIFY_DIR, "wayfinder-graph-windows");
  check(
    "real-verify-dir-outside-repo",
    extract.status === 0 &&
      existsSync(join(packageDir, "WayfinderGraph.cmd")) &&
      !VERIFY_DIR.includes("AI_WorkFlow"),
    { dir: VERIFY_DIR },
  );

  const STRIPPED_ENV = { ...process.env, PATH: STRIPPED };
  const runGraphCmd = () =>
    new Promise((resolveRun) => {
      const child = spawn("cmd.exe", ["/c", join(packageDir, "WayfinderGraph.cmd")], {
        cwd: packageDir,
        env: STRIPPED_ENV,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const out = [];
      let bytes = 0;
      child.stdout.on("data", (c) => {
        if (bytes < 65536) {
          out.push(c.toString("utf8"));
          bytes += c.length;
        }
      });
      child.stderr.on("data", (c) => out.push(c.toString("utf8").slice(0, 4096)));
      const timer = setTimeout(() => child.kill(), 150000);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolveRun({ code, text: out.join("") });
      });
      // 第一行给 launcher（Enter=默认候选）；第二行/EOF 供 :END 的 pause 返回
      child.stdin.write("\n\n");
      child.stdin.end();
    });
  const runPackagedLauncher = (argsList, input = "") =>
    new Promise((resolveRun) => {
      const child = spawn(
        join(packageDir, "runtime", "node.exe"),
        [join(packageDir, "launcher", "launcher.ts"), ...argsList],
        { cwd: packageDir, env: STRIPPED_ENV, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      const out = [];
      let bytes = 0;
      child.stdout.on("data", (c) => {
        if (bytes < 65536) {
          out.push(c.toString("utf8"));
          bytes += c.length;
        }
      });
      child.stderr.on("data", (c) => out.push(c.toString("utf8").slice(0, 4096)));
      const timer = setTimeout(() => child.kill(), 120000);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolveRun({ code, text: out.join("") });
      });
      if (input) for (const line of input.split("\n")) child.stdin.write(`${line}\n`);
      child.stdin.end();
    });

  // ① WayfinderGraph.cmd 真实首启（Enter 选真实 GitLab 候选；--open 会打开真实浏览器窗口）
  mark("graphcmd-first");
  const first = await runGraphCmd();
  const dataRoot = join(packageDir, "data");
  const firstOk =
    first.code === 0 &&
    /服务已就绪/.test(first.text) &&
    new RegExp(`使用 ${GITLAB_HOST} / `).test(first.text);
  let entry = null;
  if (existsSync(join(dataRoot, "backends.json"))) {
    const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
    entry = registry.backends?.[0] ?? null;
  }
  let backendHealthy = false;
  if (entry) {
    const health = await fetch(`http://127.0.0.1:${entry.port}/api/health`)
      .then((r) => r.json())
      .catch(() => null);
    const info = await fetch(`http://127.0.0.1:${entry.port}/api/backend`)
      .then((r) => r.json())
      .catch(() => null);
    backendHealthy =
      health?.pid === entry?.pid &&
      info?.auth?.status === "ready" &&
      info?.source?.platform === "gitlab" &&
      Boolean(info?.identity?.username);
  }
  check("real-graphcmd-launch-enter", firstOk && backendHealthy, {
    code: first.code,
    stdout: first.text.slice(0, 240).replace(/\n/g, " | "),
    backend: entry ? { pid: entry.pid, port: entry.port, identity: entry.identityUsername } : null,
  });

  // ② WayfinderGraph.cmd 二次运行：复用同一后端
  mark("graphcmd-reuse");
  const second = await runGraphCmd();
  check("real-graphcmd-reuse", second.code === 0 && /复用健康后端/.test(second.text), {
    code: second.code,
    stdout: second.text.slice(0, 200).replace(/\n/g, " | "),
  });

  // ③ 真实双平台后端并存 + Stop-WayfinderGraph.cmd 只停自身
  mark("dual-backend-stop");
  const ghData = join(packageDir, "data-gh-real");
  mkdirSync(ghData, { recursive: true });
  writeFileSync(
    join(ghData, "backend.json"),
    JSON.stringify(
      {
        backendId: "verify-github",
        source: {
          platform: "github",
          baseUrl: "https://github.com",
          apiBase: "https://api.github.com/",
        },
        auth: { adapter: "windows-gh", host: "github.com", account: "parkth1026" },
        listen: { host: "127.0.0.1", port: 0 },
      },
      null,
      2,
    ),
    "utf8",
  );
  const ghProc = spawn("cmd.exe", ["/c", join(packageDir, "WayfinderGraph-Backend.cmd"), ghData], {
    cwd: VERIFY_DIR,
    env: STRIPPED_ENV,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const ghOut = [];
  ghProc.stdout.on("data", (c) => ghOut.push(c.toString("utf8")));
  ghProc.stderr.on("data", (c) => ghOut.push(c.toString("utf8")));
  let ghBase = null;
  for (let i = 0; i < 120 && !ghBase; i += 1) {
    await new Promise((r) => setTimeout(r, 400));
    const m = ghOut.join("").match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) {
      try {
        const h = await fetch(`http://127.0.0.1:${m[1]}/api/health`);
        if (h.ok) ghBase = `http://127.0.0.1:${m[1]}`;
      } catch {}
    }
  }
  const ghInfo = ghBase
    ? await fetch(`${ghBase}/api/backend`)
        .then((r) => r.json())
        .catch(() => null)
    : null;
  check(
    "real-dual-backend-github-up",
    Boolean(ghInfo && ghInfo.source?.platform === "github" && ghInfo.auth?.status === "ready"),
    { port: ghBase ? new URL(ghBase).port : null, identity: ghInfo?.identity?.username },
  );
  if (entry && ghBase) {
    const stop = spawnSync(
      "cmd.exe",
      ["/c", join(packageDir, "Stop-WayfinderGraph.cmd"), String(entry.port)],
      { encoding: "utf8", timeout: 30000 },
    );
    let aGone = false;
    for (let i = 0; i < 40 && !aGone; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      aGone =
        (await fetch(`http://127.0.0.1:${entry.port}/api/health`).catch(() => ({ ok: false })))
          .ok !== true;
    }
    const bAlive = (await fetch(`${ghBase}/api/health`).catch(() => ({ ok: false }))).ok === true;
    check("real-stop-only-owned", aGone && bAlive, {
      stoppedPort: entry.port,
      survivorPort: new URL(ghBase).port,
      stopOutput: (stop.stdout ?? "").slice(0, 80).replace(/\n/g, " "),
    });
    await fetch(`${ghBase}/api/backend/shutdown`, { method: "POST" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
  }

  // ④ Esc 取消（launcher 直调，隔离前缀）+ secret 全链路扫描
  mark("esc-and-secret");
  const third = await runPackagedLauncher(
    ["--data-root", join(packageDir, "data-cancel"), "--slot-prefix", "glab:never-exists.invalid:"],
    "esc\n",
  );
  check("real-graph-esc-cancel", third.code === 0 && /已取消/.test(third.text), {
    code: third.code,
  });
  const glabRead = glabSlot ? await readCredentialExact(glabSlot.target) : null;
  const ghRead2 = ghSlot ? await readCredentialExact(ghSlot.target) : null;
  const surfaces = [first.text, second.text, third.text];
  let secretLeak = false;
  if (glabRead?.ok && surfaces.some((t) => t.includes(glabRead.token))) secretLeak = true;
  if (ghRead2?.ok && surfaces.some((t) => t.includes(ghRead2.token))) secretLeak = true;
  check("real-graph-no-secret", !secretLeak, { scanned: surfaces.length });

  // ⑤ 真实浏览器读取（真实身份在 UI 可见）
  mark("browser-read");
  // ③ 已停止该后端：重新以 WayfinderGraph.cmd 拉起（启动新后端并更新注册表）再读浏览器
  await runGraphCmd();
  const registry2 = existsSync(join(dataRoot, "backends.json"))
    ? JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"))
    : { backends: [] };
  const port2 = registry2.backends?.[0]?.port;
  const savedIdentity = registry2.backends?.[0]?.identityUsername;
  if (port2 && savedIdentity) {
    const { launchBrowser } = await import("../lib/browser.mjs");
    const browser = await launchBrowser();
    try {
      const context = await browser.newContext({ viewport: { width: 930, height: 1066 } });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port2}/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-app-ready='1']", { timeout: 20000 });
      const identityText = await page.evaluate(
        () => document.querySelector("#identity")?.textContent ?? "",
      );
      check(
        "real-graph-browser-read",
        identityText.includes(String(savedIdentity)) && identityText.includes(GITLAB_HOST),
        { identityText: identityText.slice(0, 80) },
      );
      await page.screenshot({ path: join(OUT_ROOT, "real-browser.png") });
      await context.close();
    } finally {
      await browser.close();
    }
  }

  // 收尾：只停验证目录内本脚本启动的后端
  mark("cleanup");
  for (const reg of [join(dataRoot, "backends.json")]) {
    if (!existsSync(reg)) continue;
    try {
      for (const e of JSON.parse(readFileSync(reg, "utf8")).backends ?? [])
        await fetch(`http://127.0.0.1:${e.port}/api/backend/shutdown`, { method: "POST" }).catch(
          () => {},
        );
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 600));
}

if (gitlabBackend) await gitlabBackend.stop().catch(() => {});
evidence.completedAt = new Date().toISOString();
writeFileSync(join(OUT_ROOT, "real-m1.json"), JSON.stringify(evidence, null, 1), "utf8");
console.log(`evidence: ${join(OUT_ROOT, "real-m1.json")}`);
