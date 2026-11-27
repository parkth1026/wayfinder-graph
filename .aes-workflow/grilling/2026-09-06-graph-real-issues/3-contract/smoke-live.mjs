#!/usr/bin/env node
// D-01 · graph-real-issues 的 [A] 冒烟脚本
// 用法: node smoke-live.mjs <index|map|issue|boundary|all>
// AC-001 index · AC-002 map · AC-003 issue · AC-006 boundary
// 前置: 本机 glab 已认证。8174 已有 vite dev 则复用；否则自起并只回收自己捕获的 PID。

import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(new URL("./", import.meta.url)));
const REPO = resolve(HERE, "..", "..", "..", "..");
const PROTO = join(REPO, "docs", "uiux", "design", "graph-prototype");
const BASE = "http://127.0.0.1:8174";
const EDGE_KINDS = new Set(["derived", "dependency", "gate", "blocks", "relates"]);
const OPEN_MAP_IIDS = [1, 18, 82, 89, 98, 110, 129];

const failures = [];
function check(ok, label) {
  if (!ok) failures.push(label);
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
}

async function fetchJson(path, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, {
      // accept 限定 json，避免 vite SPA fallback 把 404 变成 200 HTML
      headers: { accept: "application/json", connection: "close" },
      signal: controller.signal,
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body, isJson: body !== null };
  } finally {
    clearTimeout(timer);
  }
}

let spawned = null;
async function ensureServer() {
  try {
    const probe = await fetchJson("/api/prototype/datasets", 1500);
    if (probe.status === 200) {
      console.log("server: 复用已运行的 8174");
      return;
    }
  } catch {
    /* 未启动 */
  }
  console.log("server: 启动 vite dev（8174）…");
  spawned =
    process.platform === "win32"
      ? spawn("cmd.exe", ["/c", "pnpm", "run", "dev"], { cwd: PROTO, stdio: "ignore" })
      : spawn("pnpm", ["run", "dev"], { cwd: PROTO, stdio: "ignore" });
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const probe = await fetchJson("/api/prototype/datasets", 1500);
      if (probe.status === 200) return;
    } catch {
      /* 继续等 */
    }
    if (spawned.exitCode !== null) break;
  }
  await killSpawned();
  throw new Error("vite dev 90s 内未就绪（检查 glab 认证 / 8174 端口 / pnpm install）");
}
async function killSpawned() {
  if (!spawned) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(spawned.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    spawned.kill("SIGTERM");
  }
  spawned = null;
}

// ── AC-001 ──
async function checkIndex() {
  const { status, body, isJson } = await fetchJson("/api/prototype/live/index", 150000);
  check(
    isJson && status === 200,
    `live/index 返回 JSON 且 HTTP 200（实际 ${status}${isJson ? "" : " · 非 JSON 响应"}）`,
  );
  if (!isJson || status !== 200) return;
  const c = body.counts ?? {};
  check(c.total > 120, `counts.total > 120（实际 ${c.total}）`);
  check(
    c.open + c.closed === c.total,
    `open(${c.open}) + closed(${c.closed}) === total(${c.total})`,
  );
  check(c.maps >= 9, `counts.maps >= 9（实际 ${c.maps}）`);
  check(
    Array.isArray(body.issues) && body.issues.length === c.total,
    `issues.length(${body.issues?.length}) === total`,
  );
  check(typeof body.fetchedAt === "string" && body.fetchedAt.length > 0, "fetchedAt 存在");
  const need = ["iid", "title", "state", "labels", "isMap", "mapIid", "updatedAt"];
  const missing = body.issues.filter((i) => need.some((k) => !(k in i))).length;
  check(missing === 0, `每行含全部字段（缺字段行数 ${missing}）`);
  const badFlag = body.issues.filter((i) => i.isMap !== i.labels.includes("wayfinder:map")).length;
  check(badFlag === 0, `isMap ⇔ wayfinder:map label（不符 ${badFlag} 行）`);
  const mapIids = new Set(body.issues.filter((i) => i.isMap).map((i) => i.iid));
  const absent = OPEN_MAP_IIDS.filter((iid) => !mapIids.has(iid));
  check(absent.length === 0, `已知 open map 全部在场（缺 ${absent.join(",") || "无"}）`);
  let seenClosed = false,
    sortBad = 0;
  for (const i of body.issues) {
    if (i.state === "closed") seenClosed = true;
    else if (seenClosed) sortBad++;
  }
  check(sortBad === 0, `open 全部排在 closed 之前（违规 ${sortBad} 行）`);
}

// ── AC-002 / AC-003 共用 ──
function graphChecks(body, { mustHave, mustNotHave, expectMapNode }) {
  const g = body.phases?.discovery;
  check(!!g && Array.isArray(g.nodes), "phases.discovery.nodes 是数组");
  if (!g) return;
  const byLabel = new Map(g.nodes.map((n) => [String(n.n ?? ""), n]));
  for (const iid of mustHave) check(byLabel.has(`#${iid}`), `节点 #${iid} 在场`);
  for (const iid of mustNotHave) check(!byLabel.has(`#${iid}`), `节点 #${iid} 不在场`);
  if (expectMapNode) {
    const mapNode = byLabel.get(`#${expectMapNode}`);
    check(!!mapNode && mapNode.kind === "map", `#${expectMapNode} 为 kind=map 的根节点`);
  }
  const idSet = new Set(g.nodes.map((n) => n.id));
  const badKind = (g.edges ?? []).filter((e) => !EDGE_KINDS.has(e.k));
  check(badKind.length === 0, `边 kind ∈ 闭集5（违规 ${badKind.length} 条）`);
  const dangling = (g.edges ?? []).filter((e) => !idSet.has(e.a) || !idSet.has(e.b));
  check(dangling.length === 0, `无悬空边（${dangling.length} 条）`);
  check(
    Array.isArray(body.phases.delivery?.nodes) && body.phases.delivery.nodes.length === 0,
    "delivery 相为空（NOT_CONNECTED）",
  );
}

async function checkMap() {
  const { status, body, isJson } = await fetchJson("/api/prototype/live/map/82", 150000);
  check(
    isJson && status === 200,
    `live/map/82 返回 JSON 且 HTTP 200（实际 ${status}${isJson ? "" : " · 非 JSON 响应"}）`,
  );
  if (!isJson || status !== 200) return;
  check(String(body.id ?? "").startsWith("live"), `dataset.id 以 live 开头（实际 ${body.id}）`);
  check(body.truth === "LIVE", `truth === LIVE（实际 ${body.truth}）`);
  check(String(body.story?.title ?? "").includes("#82"), "story.title 含 #82");
  graphChecks(body, { mustHave: [82, 83, 84, 85], mustNotHave: [98], expectMapNode: 82 });
  const g = body.phases.discovery;
  const labelOf = (id) => String(g.nodes.find((n) => n.id === id)?.n ?? "");
  const pairs = (g.edges ?? []).map((e) => [labelOf(e.a), labelOf(e.b), e.k]);
  check(
    pairs.some(
      ([a, b, k]) => k === "derived" && (a === "#83" || a === "#84" || a === "#85") && b === "#82",
    ),
    "存在子票→map 的 Part of（derived）边",
  );
  check(
    pairs.some(
      ([a, b, k]) =>
        k === "blocks" && ((a === "#84" && b === "#83") || (a === "#83" && b === "#84")),
    ),
    "存在 #84↔#83 的 Blocked by（blocks）边",
  );
}

async function checkIssue() {
  const { status, body, isJson } = await fetchJson("/api/prototype/live/issue/85", 150000);
  check(
    isJson && status === 200,
    `live/issue/85 返回 JSON 且 HTTP 200（实际 ${status}${isJson ? "" : " · 非 JSON 响应"}）`,
  );
  if (!isJson || status !== 200) return;
  check(String(body.id ?? "").startsWith("live"), `dataset.id 以 live 开头（实际 ${body.id}）`);
  graphChecks(body, { mustHave: [85, 82, 83, 84], mustNotHave: [89, 98], expectMapNode: 82 });
}

// ── AC-006 ──
function walk(dir, out = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|css)$/.test(name.name)) out.push(p);
  }
  return out;
}
function checkBoundary() {
  const hits = [];
  for (const file of walk(join(PROTO, "src"))) {
    const text = readFileSync(file, "utf8");
    if (/git\.51vr\.local/.test(text)) hits.push(`${relative(REPO, file)} 含 git.51vr.local`);
    if (/glpat-/.test(text)) hits.push(`${relative(REPO, file)} 含 glpat- 凭据前缀`);
  }
  check(
    hits.length === 0,
    `前端 src 零 GitLab 主机名/凭据（${hits.length} 处${hits.length ? "：" + hits.join("；") : ""}）`,
  );

  const st = spawnSync("git", ["status", "--porcelain"], { cwd: REPO, encoding: "utf8" });
  const allowed = ["docs/uiux/design/graph-prototype/", ".aes-workflow/"];
  const outside = [];
  for (const line of (st.stdout ?? "").split("\n")) {
    if (!line.trim()) continue;
    for (const part of line.slice(3).split(" -> ")) {
      const p = part.trim().replace(/^"|"$/g, "");
      if (p && !allowed.some((a) => p.startsWith(a))) outside.push(p);
    }
  }
  check(
    outside.length === 0,
    `改动不越出 prototype 与 .aes-workflow（越界 ${outside.length} 处${outside.length ? "：" + outside.join("；") : ""}）`,
  );

  const sd = spawnSync(
    "git",
    ["status", "--porcelain", "--", "docs/uiux/design/graph-prototype/server/data"],
    { cwd: REPO, encoding: "utf8" },
  );
  check((sd.stdout ?? "").trim() === "", "server/data 两份 mock JSON 逐字节未改");
}

// ── main ──
const cmd = process.argv[2] ?? "all";
try {
  const needsServer = ["index", "map", "issue", "all"].includes(cmd);
  if (needsServer) await ensureServer();
  if (cmd === "index" || cmd === "all") {
    console.log("── AC-001 live/index ──");
    await checkIndex();
  }
  if (cmd === "map" || cmd === "all") {
    console.log("── AC-002 live/map/82 ──");
    await checkMap();
  }
  if (cmd === "issue" || cmd === "all") {
    console.log("── AC-003 live/issue/85 ──");
    await checkIssue();
  }
  if (cmd === "boundary" || cmd === "all") {
    console.log("── AC-006 boundary ──");
    checkBoundary();
  }
} catch (err) {
  failures.push(err instanceof Error ? err.message : String(err));
} finally {
  await killSpawned();
}
if (!["index", "map", "issue", "boundary", "all"].includes(cmd)) {
  console.error("用法: node smoke-live.mjs <index|map|issue|boundary|all>");
  process.exit(2);
}
console.log(failures.length === 0 ? "\nRESULT: PASS" : `\nRESULT: FAIL（${failures.length} 项）`);
// 排空未决 handle 再退出，规避 win32 下 process.exit 触发的 libuv 断言
await new Promise((resolve) => setTimeout(resolve, 250));
process.exit(failures.length === 0 ? 0 : 1);
