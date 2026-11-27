#!/usr/bin/env node
// 真实 GitLab 只读核对（AC-001[C] / AC-005[C]）：glab 适配器 + 两个真实项目 + 真实浏览器旅程。
// 只执行 GET 语义操作；不创建/修改任何 Issue；产物写入 .aes-agents/graph-acceptance/real/。
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";

const HOST = "git.51vr.local";
const BASE_URL = `http://${HOST}`;
const PROJECT_A = "neon/TWE/aes-agent";
const PROJECT_B = "neon/TWE/AesMetaTool";
const OUT_ROOT = resolve(PRODUCT_ROOT, `../../.aes-agents/graph-acceptance/real-${randomUUID()}`);
const DATA_DIR = join(OUT_ROOT, "backend-data");

function glab(path) {
  const result = spawnSync("glab", ["api", path, "--hostname", HOST], {
    encoding: "utf8",
    timeout: 60000,
  });
  if (result.status !== 0) throw new Error(`glab api ${path} failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

// glab api 不给分页头，这里显式翻页取全量。
function glabAll(basePath) {
  const out = [];
  for (let page = 1; page <= 20; page += 1) {
    const joiner = basePath.includes("?") ? "&" : "?";
    const batch = glab(`${basePath}${joiner}page=${page}&per_page=100`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
  throw new Error(`glab 分页超过 20 页：${basePath}`);
}

const sourceHash = createHash("sha256");
function hashTree(dir) {
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) hashTree(file);
    else sourceHash.update(file.replace(PRODUCT_ROOT, "")).update(readFileSync(file));
  }
}
for (const dir of ["server", "web", "release", "acceptance"]) hashTree(join(PRODUCT_ROOT, dir));
const evidence = {
  startedAt: new Date().toISOString(),
  sourceAndTestDigest: sourceHash.digest("hex"),
  head: spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
  machine: { os: os.release(), cpu: os.cpus()[0].model, ram: os.totalmem(), node: process.version },
  host: HOST,
  projects: {},
  checks: [],
};
const check = (name, ok, detail) => {
  evidence.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
  console.log(
    `[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 160)}` : ""}`,
  );
  if (!ok) process.exitCode = 1;
};

mkdirSync(OUT_ROOT, { recursive: true });

// ── 启动绑定真实实例的后端（glab 适配器，token 仅入后端内存） ──
const backend = await startBackend({
  sourceBaseUrl: BASE_URL,
  adapter: "glab",
  token: "",
  dataDir: DATA_DIR,
  auditBatchSize: 25,
  fullEvery: 1000,
  backendId: "real-gitlab-check",
  packageDir: process.env.GRAPH_PACKAGE_DIR,
});
evidence.backend = { pid: backend.pid, baseUrl: backend.baseUrl, dataDir: DATA_DIR };
let browser;
let context;

try {
  const info = (await backend.api("/api/backend")).json;
  check("identity-bound", info.identity?.id === glab("user").id, {
    username: info.identity?.username,
    id: info.identity?.id,
    auth: info.auth?.status,
  });

  for (const [label, path] of [
    ["A", PROJECT_A],
    ["B", PROJECT_B],
  ]) {
    const add = await backend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${BASE_URL}/${path}` }),
    });
    const sync = await backend.api(`/api/projects/${add.json.project.id}/sync`, {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });
    evidence.projects[label] = {
      path,
      id: add.json.project.id,
      issues: sync.json.summary?.total,
      requests: sync.json.requests,
    };
    check(`sync-${label}`, sync.status === 200 && sync.json.summary?.total > 0, {
      total: sync.json.summary?.total,
      requests: sync.json.requests,
    });
  }

  const idA = evidence.projects.A.id;
  const idB = evidence.projects.B.id;

  // ── AC-001[C] 编号/标题对照（全量 iid+title+state 集合） ──
  for (const [label, id, path] of [
    ["A", idA, PROJECT_A],
    ["B", idB, PROJECT_B],
  ]) {
    // 活实例防漂移：先取 glab 原样，再触发产品手动同步，两者间隔秒级。
    const raw = glabAll(
      `projects/${encodeURIComponent(path)}/issues?scope=all&order_by=created_at&sort=asc`,
    );
    await backend.api(`/api/projects/${id}/sync`, {
      method: "POST",
      body: JSON.stringify({ reason: "manual" }),
    });
    const rawMap = new Map(raw.map((i) => [i.iid, `${i.title}|${i.state}`]));
    const ours = (await backend.api(`/api/projects/${id}/issues?sort=id&limit=500`)).json;
    while (ours.items.length < ours.total) {
      const next = (
        await backend.api(
          `/api/projects/${id}/issues?sort=id&limit=500&offset=${ours.items.length}`,
        )
      ).json;
      if (!next.items.length) throw new Error("product pagination incomplete");
      ours.items.push(...next.items);
    }
    const ourMap = new Map(ours.items.map((i) => [i.iid, `${i.title}|${i.state}`]));
    const rawCount = rawMap.size;
    const oursCount = ourMap.size;
    const diffs = [];
    for (const [iid, sig] of rawMap) {
      if (ourMap.get(iid) !== sig) diffs.push({ iid, glab: sig, product: ourMap.get(iid) ?? null });
    }
    for (const iid of ourMap.keys())
      if (!rawMap.has(iid)) diffs.push({ iid, glab: null, product: ourMap.get(iid) });
    const overlapOk = diffs.length === 0;
    check(`issues-crosscheck-${label}`, oursCount === rawCount && overlapOk, {
      glabCount: rawCount,
      productCount: oursCount,
      diffs: diffs.slice(0, 3),
    });
    evidence.projects[label].crosscheck = {
      glab: rawCount,
      product: oursCount,
      signaturesMatch: overlapOk,
    };
    const sample = raw.find((issue) => issue.user_notes_count > 0) ?? raw[0];
    if (!sample) throw new Error(`no readable issue in ${path}`);
    const productDetail = (await backend.api(`/api/projects/${id}/issues/${sample.iid}`)).json
      .issue;
    const originalNotes = glabAll(
      `projects/${id}/issues/${sample.iid}/notes?sort=asc&order_by=created_at`,
    )
      .filter((n) => !n.system && n.body !== null)
      .map((n) => ({ author: n.author?.username ?? "", createdAt: n.created_at, body: n.body }));
    check(
      `body-discussion-${label}`,
      productDetail.description === (sample.description ?? "") &&
        JSON.stringify(productDetail.notes) === JSON.stringify(originalNotes),
      { iid: sample.iid, notes: originalNotes.length },
    );
  }

  // ── 正文/讨论/关系对照（项目 A 的第一个带讨论的 issue） ──
  const rawIssuesA = glabAll(
    `projects/${encodeURIComponent(PROJECT_A)}/issues?scope=all&order_by=created_at&sort=asc`,
  );
  let probe =
    rawIssuesA.find((i) => /^Blocked by:?\s*.*#\d+/m.test(i.description ?? "")) ??
    rawIssuesA.find((i) => i.user_notes_count > 0) ??
    rawIssuesA[0];
  const rawNotes = glabAll(
    `projects/${encodeURIComponent(PROJECT_A)}/issues/${probe.iid}/notes?sort=asc&order_by=created_at`,
  );
  const rawLinks = glab(`projects/${encodeURIComponent(PROJECT_A)}/issues/${probe.iid}/links`);
  const detail = (await backend.api(`/api/projects/${idA}/issues/${probe.iid}`)).json.issue;
  check("body-crosscheck", detail.description === (probe.description ?? ""), { iid: probe.iid });
  const rawUserNotes = rawNotes.filter((n) => !n.system);
  check(
    "discussion-crosscheck",
    JSON.stringify(detail.notes) ===
      JSON.stringify(
        rawUserNotes.map((n) => ({
          author: n.author?.username ?? "",
          createdAt: n.created_at,
          body: n.body,
        })),
      ),
    { product: detail.notes.length, glab: rawUserNotes.length },
  );
  const ourRelates = new Set(
    detail.relations.filter((r) => r.kind === "relates").map((r) => r.iid),
  );
  const rawRelates = new Set(
    rawLinks.filter((l) => !l.link_type || l.link_type === "relates_to").map((l) => l.iid),
  );
  check(
    "links-crosscheck",
    [...rawRelates].every((iid) => ourRelates.has(iid)) && ourRelates.size === rawRelates.size,
    {
      product: [...ourRelates],
      glab: [...rawRelates],
    },
  );
  evidence.probe = {
    iid: probe.iid,
    title: probe.title,
    notes: rawUserNotes.length,
    relates: [...rawRelates],
  };

  // ── 同号跨项目不串数据 ──
  const issuesB = (await backend.api(`/api/projects/${idB}/issues?sort=id&limit=500`)).json.items;
  const sharedIid = issuesB.map((i) => i.iid).find((iid) => rawIssuesA.some((r) => r.iid === iid));
  if (sharedIid != null) {
    const titleB = issuesB.find((i) => i.iid === sharedIid).title;
    const titleA = rawIssuesA.find((r) => r.iid === sharedIid).title;
    const productA = (await backend.api(`/api/projects/${idA}/issues/${sharedIid}`)).json.issue;
    check("same-iid-isolated", productA.title === titleA && productA.project.id === idA, {
      iid: sharedIid,
      note: "同号存在于两个项目时，产品按项目身份分别返回各自标题",
      titleA: titleA.slice(0, 40),
      titleB: titleB.slice(0, 40),
      productB: titleB.slice(0, 40),
    });
    const ourB = (await backend.api(`/api/projects/${idB}/issues/${sharedIid}`)).json.issue;
    check("same-iid-product-B", ourB.title === titleB && ourB.project?.path === PROJECT_B, {
      iid: sharedIid,
    });
  }

  // ── AC-005[C] 真实浏览器旅程：查找→关系→正文讨论→返回→复制 prompt ──
  browser = await launchBrowser();
  evidence.browserVersion = browser.version();
  context = await browser.newContext({
    viewport: { width: 930, height: 1066 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  const page = await context.newPage();
  await page.goto(`${backend.baseUrl}/?project=${idA}&view=list`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("body[data-app-ready='1']");
  await page.waitForSelector(".record");
  await page.screenshot({ path: join(OUT_ROOT, "real-journey-list.png") });

  // 查找：输入 probe 标题片段
  await page.locator("#query").fill(probe.title.slice(0, 12));
  await page.waitForFunction(() =>
    document.querySelector("#resultSummary").textContent.includes("命中 1 /"),
  );
  await page.locator(".record .title").first().click();
  await page.waitForSelector("#reader[open]");
  // 关系与来源
  await page.locator('[data-reader-tab="relations"]').click();
  const relationsText = await page.locator("#readerBody").textContent();
  const dependency = detail.relations.find(
    (r) => r.kind === "blocked-by" && !r.missing && !r.crossProject,
  );
  if (dependency) {
    await page.locator(".relation-row button", { hasText: `被其阻塞 #${dependency.iid} ` }).click();
    await page.waitForFunction(
      (iid) => document.querySelector("#readerTitle").textContent.startsWith(`#${iid} `),
      dependency.iid,
    );
    const originalDependency = glab(`projects/${idA}/issues/${dependency.iid}`);
    check(
      "journey-dependency-body",
      (await page.locator("#readerBody").innerText()).includes(
        (originalDependency.description ?? "").split("\n")[0],
      ),
      { iid: dependency.iid },
    );
    await page.locator("#readerBack").click();
    await page.waitForFunction(
      (iid) => document.querySelector("#readerTitle").textContent.startsWith(`#${iid} `),
      probe.iid,
    );
  } else check("journey-dependency-body", false, { reason: "No readable dependency found" });
  await page.locator('[data-reader-tab="comments"]').click();
  await page.waitForFunction(() =>
    document.querySelector("#readerBody").textContent.includes("讨论 ·"),
  );
  const commentsCount = Number(
    (await page.locator("#readerBody h3").first().textContent()).match(/讨论 · (\d+)/)?.[1] ?? -1,
  );
  check("journey-reader", commentsCount === rawUserNotes.length, {
    productComments: commentsCount,
    glabNotes: rawUserNotes.length,
  });
  // 返回
  await page.locator('[data-close="reader"]').click();
  await page.waitForSelector("#reader[open]", { state: "detached" });
  // 复制 prompt（明确目标）
  await page.locator(".record .title").first().click();
  await page.waitForSelector("#reader[open]");
  await page.locator('[data-reader-tab="prompt"]').click();
  const payload = await page.locator(".prompt-text").inputValue();
  await page.locator("#readerBody button", { hasText: "复制 prompt" }).click();
  await page.waitForFunction(() =>
    document.querySelector("#readerStatus").textContent.includes("已复制"),
  );
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  const normalized = (t) => t.split("\r\n").join("\n");
  check("journey-clipboard", normalized(clipboard) === payload, { chars: payload.length });
  check(
    "journey-payload-real",
    payload.includes(`目标：#${probe.iid} ${probe.title}`) &&
      payload.includes(`http://${HOST}/${PROJECT_A}/-/issues/${probe.iid}`) &&
      payload.includes((probe.description ?? "").slice(0, 30)),
    { iid: probe.iid },
  );
  await page.screenshot({ path: join(OUT_ROOT, "real-journey-prompt.png") });
  for (const viewport of [
    { width: 480, height: 900 },
    { width: 640, height: 900 },
    { width: 930, height: 1066 },
  ]) {
    await page.setViewportSize(viewport);
    const box = await page.locator("#reader").boundingBox();
    check(
      `real-reader-layout-${viewport.width}`,
      box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width + 1 &&
        box.y + box.height <= viewport.height + 1,
      { box },
    );
    await page.screenshot({ path: join(OUT_ROOT, `real-reader-${viewport.width}.png`) });
  }
  await context.tracing.stop({ path: join(OUT_ROOT, "real-browser-trace.zip") });
  await context.close();
  await browser.close();
  browser = null;

  evidence.endedAt = new Date().toISOString();
  evidence.allPassed = evidence.checks.every((c) => c.status === "PASS");
  writeFileSync(join(OUT_ROOT, "real-check.json"), JSON.stringify(evidence, null, 1), "utf8");
  console.log(evidence.allPassed ? "REAL CHECK: ALL PASS" : "REAL CHECK: FAILURES PRESENT");
} catch (error) {
  evidence.failure = String(error.message);
  evidence.allPassed = false;
  throw error;
} finally {
  await browser?.close();
  await backend.stop();
  evidence.endedAt = new Date().toISOString();
  evidence.cleanup = { pid: backend.pid, port: backend.port, exitCode: backend.child.exitCode };
  if (process.env.GRAPH_PACKAGE_DIR)
    evidence.package = {
      path: process.env.GRAPH_PACKAGE_DIR,
      manifestSha256: createHash("sha256")
        .update(readFileSync(join(process.env.GRAPH_PACKAGE_DIR, "MANIFEST.json")))
        .digest("hex"),
    };
  evidence.artifacts = readdirSync(OUT_ROOT)
    .filter((name) => name !== "real-check.json" && statSync(join(OUT_ROOT, name)).isFile())
    .map((name) => ({
      path: name,
      sha256: createHash("sha256")
        .update(readFileSync(join(OUT_ROOT, name)))
        .digest("hex"),
    }));
  writeFileSync(join(OUT_ROOT, "real-check.json"), JSON.stringify(evidence, null, 2));
  console.log(`Evidence: ${OUT_ROOT}`);
}
