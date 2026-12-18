// AC-001：目标地址、远程优先级与拒绝路径（行为 1–6、10）。
// 错误路径经正式 CLI 入口实跑：退出 2、错误码与候选准确；不建数据根、不起 Hub/后端、不调浏览器、不回显凭据。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  parseRemoteUrl,
  parseTargetUrl,
  resolveGitTarget,
} from "../launcher/open-resolver.ts";
import { browserStub, cleanEnv, makeRepo, orcaStub, removeDir, runCli, saveEvidence, stopDataRoot, tmpDir } from "./lib/desktop-open.mjs";

let root;
let dataRoot;
let browser;
const evidence = [];

before(() => {
  root = tmpDir("wf-parse-");
  dataRoot = join(root, "never-created");
  browser = browserStub(join(root, "browser"));
});
after(async () => {
  saveEvidence("target-parser.json", evidence);
  await stopDataRoot(dataRoot);
  removeDir(root);
});

/** 正式入口跑一条拒绝路径，并核对零副作用。 */
async function rejected(args, code, { cwd, env = {}, secret } = {}) {
  const run = await runCli(["open", ...args, "--data-root", dataRoot, "--json"], {
    cwd: cwd ?? root,
    env: cleanEnv({ ...browser.env, ...env }, root),
  });
  evidence.push({ args, code: run.code, error: run.json?.error ?? null, ms: Math.round(run.ms) });
  assert.equal(run.code, 2, `${args.join(" ")} 应退出 2：${run.stdout}${run.stderr}`);
  assert.equal(run.json?.ok, false);
  assert.equal(run.json.error.code, code, `${args.join(" ")}：${JSON.stringify(run.json)}`);
  assert.equal(existsSync(dataRoot), false, "拒绝路径不得创建数据根或启动 Hub");
  assert.deepEqual(browser.urls(), [], "拒绝路径不得打开浏览器");
  if (secret) assert.ok(!(run.stdout + run.stderr).includes(secret), "输出不得回显凭据");
  // 非 JSON 形态：stderr 带错误码，stdout 为空。
  const plain = await runCli(["open", ...args, "--data-root", dataRoot], { cwd: cwd ?? root, env: cleanEnv({ ...browser.env, ...env }, root) });
  assert.equal(plain.code, 2);
  assert.equal(plain.stdout, "");
  assert.match(plain.stderr, new RegExp(`\\[${code}\\]`));
  if (secret) assert.ok(!plain.stderr.includes(secret));
  return run.json.error;
}

describe("目标地址解析（纯函数，无网络）", () => {
  test("行 1：GitLab 事项原页带锚点，取路径与编号", () => {
    const t = parseTargetUrl("https://git.51vr.local/group/proj/-/issues/42#note_9");
    assert.deepEqual(t, { kind: "issue", platform: "gitlab", host: "git.51vr.local", projectPath: "group/proj", iid: 42 });
  });
  test("行 4：GitLab 多级子组 work_items 忽略查询串", () => {
    const t = parseTargetUrl("https://git.51vr.local/team/sub/app/-/work_items/108?iid_path=true");
    assert.deepEqual(t, { kind: "issue", platform: "gitlab", host: "git.51vr.local", projectPath: "team/sub/app", iid: 108 });
  });
  test("GitHub 事项与仓库主页；仓库主页不带编号", () => {
    assert.deepEqual(parseTargetUrl("https://github.com/octocat/hello-world/issues/7"), {
      kind: "issue", platform: "github", host: "github.com", projectPath: "octocat/hello-world", iid: 7,
    });
    assert.deepEqual(parseTargetUrl("https://github.com/octocat/hello-world"), {
      kind: "project", platform: "github", host: "github.com", projectPath: "octocat/hello-world", iid: null,
    });
    assert.equal(parseTargetUrl("https://git.51vr.local/team/sub/app").iid, null);
    assert.equal(parseTargetUrl("https://git.51vr.local/team/sub/app").projectPath, "team/sub/app");
  });
  test("行 2：远程地址格式（scp、SSH、HTTPS、HTTP）与凭据分离", () => {
    assert.deepEqual(parseRemoteUrl("git@github.com:parkth1026/wayfinder-graph.git"), {
      scheme: "https", host: "github.com", path: "parkth1026/wayfinder-graph.git",
    });
    assert.deepEqual(parseRemoteUrl("ssh://git@git.51vr.local:2222/team/sub/app.git"), {
      scheme: "https", host: "git.51vr.local", path: "/team/sub/app.git",
    });
    const https = parseRemoteUrl("https://oauth2:glpat-SECRET@git.51vr.local/team/app.git");
    assert.deepEqual(https, { scheme: "https", host: "git.51vr.local", path: "/team/app.git" });
    assert.ok(!JSON.stringify(https).includes("SECRET"));
    assert.deepEqual(parseRemoteUrl("http://127.0.0.1:8080/team/app.git"), {
      scheme: "http", host: "127.0.0.1:8080", path: "/team/app.git",
    });
  });
});

describe("远程优先级（仅本地只读 git）", () => {
  test("行 2：origin 优先；唯一远程兜底；--remote 显式覆盖", () => {
    const both = makeRepo(join(root, "repo-both"), {
      upstream: "git@github.com:upstream-org/wayfinder-graph.git",
      origin: "git@github.com:parkth1026/wayfinder-graph.git",
    });
    const t = resolveGitTarget(both, null);
    assert.equal(t.projectPath, "parkth1026/wayfinder-graph");
    assert.equal(t.remote, "origin");
    assert.equal(t.iid, null);
    assert.equal(resolveGitTarget(both, "upstream").projectPath, "upstream-org/wayfinder-graph");
    const single = makeRepo(join(root, "repo-single"), { fork: "https://git.51vr.local/team/sub/app.git" });
    const s = resolveGitTarget(join(single), null);
    assert.equal(s.remote, "fork");
    assert.equal(s.projectPath, "team/sub/app");
    assert.equal(s.platform, "gitlab");
    mkdirSync(join(single, "nested", "dir"), { recursive: true });
    assert.equal(resolveGitTarget(join(single, "nested", "dir"), null).projectPath, "team/sub/app", "子目录归属工作树根");
  });
});

describe("拒绝路径经正式入口（退出 2、零副作用）", () => {
  test("行 5：PR / MR 链接", async () => {
    await rejected(["https://github.com/octocat/hello-world/pull/106"], "UNSUPPORTED_PR_MR_URL");
    await rejected(["https://git.51vr.local/group/proj/-/merge_requests/15"], "UNSUPPORTED_PR_MR_URL");
  });
  test("行 5：智能入口遇到 PR 原页不回退当前仓库", async () => {
    const repo = makeRepo(join(root, "repo-smart"), { origin: "git@github.com:parkth1026/wayfinder-graph.git" });
    const orca = orcaStub(join(root, "orca-pr"));
    const pr = { browserPageId: "page-pr", url: "https://github.com/parkth1026/wayfinder-graph/pull/106", active: true };
    orca.setTabs(repo, [pr]);
    await rejected(["--intent", "smart", "--target", "orca", "--cwd", repo], "UNSUPPORTED_PR_MR_URL", { env: orca.env });
    assert.ok(!orca.calls().some((c) => c.key === "goto" || c.key === "tab create"), "不得导航或新建页面");
    assert.deepEqual(orca.tabs(repo), [pr], "原页保持不变");
  });
  test("行 6：非法目标与参数", async () => {
    await rejected(["ftp://github.com/octocat/hello-world"], "INVALID_TARGET_URL");
    const secret = "ghp_SECRETTOKEN123";
    await rejected([`https://alice:${secret}@github.com/octocat/hello-world/issues/7`], "INVALID_TARGET_URL", { secret });
    await rejected(["https://github.com/octocat/hello-world/issues/2147483648"], "INVALID_TARGET_URL");
    await rejected(["https://github.com/octocat/hello-world/issues/0"], "INVALID_TARGET_URL");
    await rejected(["https://git.51vr.local/group/%E0%A4%A/-/issues/3"], "INVALID_TARGET_URL");
    await rejected(["https://github.com/octocat"], "INVALID_TARGET_URL");
    await rejected(["https://git.51vr.local/onlygroup"], "INVALID_TARGET_URL");
    await rejected(["https://github.com/octocat/hello-world/issues/7", "--cwd", ""], "INVALID_ARGS");
    await rejected(["https://github.com/octocat/hello-world/issues/7", "--target", "tab"], "INVALID_ARGS");
    await rejected(["https://github.com/octocat/hello-world/issues/7", "--remote", "origin"], "INVALID_ARGS");
    await rejected(["https://github.com/a/b", "https://github.com/c/d"], "INVALID_ARGS");
    await rejected(["--bogus"], "INVALID_ARGS");
    await rejected(["--cwd"], "INVALID_ARGS");
    await rejected(["--cwd", join(root, "missing-dir")], "INVALID_ARGS");
  });
  test("行 10：远程歧义、非仓库、无远程；无位置参数表示当前目录", async () => {
    const forked = makeRepo(join(root, "repo-forked"), {
      upstream: "git@github.com:upstream-org/app.git",
      fork: "git@github.com:me/app.git",
    });
    const ambiguous = await rejected([], "AMBIGUOUS_GIT_REMOTE", { cwd: forked });
    assert.deepEqual(ambiguous.candidates, ["fork", "upstream"]);
    const viaCwd = await rejected(["--cwd", forked], "AMBIGUOUS_GIT_REMOTE");
    assert.deepEqual(viaCwd.candidates, ["fork", "upstream"]);
    const unknown = await rejected(["--cwd", forked, "--remote", "origin"], "INVALID_ARGS");
    assert.deepEqual(unknown.candidates, ["fork", "upstream"]);
    // 仓库外的系统临时目录：data/tmp 位于本仓库工作树内。
    const plain = mkdtempSync(join(tmpdir(), "wf-plain-"));
    try {
      await rejected([], "NOT_A_GIT_REPO", { cwd: plain });
      await rejected([plain], "NOT_A_GIT_REPO");
    } finally {
      removeDir(plain);
    }
    const bare = makeRepo(join(root, "repo-bare"));
    await rejected(["--cwd", bare], "NO_GIT_REMOTE");
    const weird = makeRepo(join(root, "repo-weird"), { origin: "file:///C:/repos/app.git" });
    await rejected(["--cwd", weird], "INVALID_TARGET_URL");
  });
});
