// ux-credentials（M1 AC-001）：Windows 已知 glab/gh 凭据原生读取、候选发现、单个回车、
// 多选与取消、失败恢复；身份不静默变更；secret 不进输出/日志/前端。
// 受控隔离：测试凭据以唯一目标名写入真实 Windows 凭据库（glab:/gh: 已实测格式），
// 用本地 mock 实例验证身份；结束后精确删除。launcher 以 --slot-prefix 隔离发现范围。
import { caseWrap } from "../lib/harness.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { startMockGitHub } from "../lib/mock-github.mjs";
import { startBackend } from "../lib/product.mjs";
import {
  writeTestCredential,
  deleteTestCredential,
  listCredentialSlots,
  parseCredentialTarget,
} from "../../server/lib/credentials.ts";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const hereStr = typeof import.meta.url === "string" ? fileURLToPath(import.meta.url) : "";
const LAUNCHER = join(dirname(hereStr), "..", "..", "launcher", "launcher.ts");
const STRIPPED_PATH = "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0";

function runLauncher(launcherArgs, { input = "", dataRoot, timeoutMs = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [LAUNCHER, ...launcherArgs], {
      cwd: process.cwd(),
      env: { ...process.env, PATH: STRIPPED_PATH },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    child.stdout.on("data", (c) => {
      if (stdoutBytes < 65536) {
        stdout.push(c.toString("utf8"));
        stdoutBytes += c.length;
      }
    });
    child.stderr.on("data", (c) => stderr.push(c.toString("utf8").slice(0, 4096)));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`launcher timeout (last 4KB): ${stdout.join("").slice(-4096)}`));
    }, timeoutMs);
    child.on("error", (cause) => {
      clearTimeout(timer);
      reject(cause);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.join(""), stderr: stderr.join("") });
    });
    if (input) {
      for (const line of input.split("\n")) child.stdin.write(`${line}\n`);
    }
    child.stdin.end();
  });
}

async function stopRegisteredBackend(dataRoot) {
  const registryFile = join(dataRoot, "backends.json");
  if (!existsSync(registryFile)) return [];
  const registry = JSON.parse(readFileSync(registryFile, "utf8"));
  const stopped = [];
  for (const entry of registry.backends ?? []) {
    try {
      await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" });
      stopped.push({ backendId: entry.backendId, pid: entry.pid, port: entry.port });
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 600));
  return stopped;
}

export async function run({ run, fixtures, rootDir }) {
  if (process.platform !== "win32") {
    return {
      cases: [
        "native-glab-windows",
        "native-gh-windows",
        "single-enter",
        "multiple-and-cancel",
        "missing-expired-retry",
        "identity-change-no-fallback",
        "secret-not-exposed",
      ].map((id) => ({ id, status: "FAIL", message: "Windows-only suite" })),
    };
  }
  const mockGitLab = await startMockGitLab(fixtures.datasets);
  const mockGitHub = await startMockGitHub(fixtures.datasets.github);
  const gitlabHostPort = mockGitLab.baseUrl.replace("http://", "");
  const githubHostPort = mockGitHub.baseUrl.replace("http://", "");
  const tag = `acc${Date.now().toString(36).slice(-5)}`;
  const glabTargets = [
    {
      target: `glab:${gitlabHostPort}:token:${tag}-one`,
      token: "token-reviewer-fixed",
      userName: "",
    },
    {
      target: `glab:${gitlabHostPort}:token:${tag}-two`,
      token: "token-developer-fixed",
      userName: "",
    },
  ];
  const ghTargets = [
    {
      target: `gh:${githubHostPort}:${tag}-gha`,
      token: "token-reviewer-fixed",
      userName: `${tag}-gha`,
    },
    {
      target: `gh:${githubHostPort}:${tag}-ghb`,
      token: "token-alice-fixed",
      userName: `${tag}-ghb`,
    },
  ];
  const dataRoot = join(rootDir, `${run.suite}-launcher-data`);
  mkdirSync(dataRoot, { recursive: true });
  const backends = [];
  const created = [];
  const cases = [];

  const writeAll = async (targets) => {
    for (const t of targets) {
      const written = await writeTestCredential(t.target, t.token, t.userName);
      if (!written.ok)
        throw new Error(
          `writeTestCredential failed for ${t.target.replace(t.token, "***")}: ${written.error}`,
        );
      created.push(t.target);
    }
  };
  const cleanupAll = async () => {
    for (const target of created) await deleteTestCredential(target).catch(() => {});
    for (const b of backends) await b.stop().catch(() => {});
    await stopRegisteredBackend(dataRoot);
    await mockGitLab.stop().catch(() => {});
    await mockGitHub.stop().catch(() => {});
  };

  try {
    // 预检：真实凭据库可访问（不读取无关条目）。
    const slotsBefore = await listCredentialSlots();
    run.assert("preflight", "Windows 凭据枚举可用（已知前缀过滤器）", slotsBefore.ok === true);

    cases.push(
      await caseWrap(run, "native-glab-windows", async () => {
        await writeAll(glabTargets.slice(0, 1));
        const parsed = parseCredentialTarget(glabTargets[0].target);
        run.assert(
          "native-glab-windows",
          "glab 目标名解析为 windows-glab 槽位（host/account 保留）",
          parsed?.sourceKind === "windows-glab" &&
            parsed?.host === gitlabHostPort &&
            parsed?.account === `${tag}-one`,
        );
        const backend = await startBackend({
          adapter: "windows-glab",
          sourceBaseUrl: mockGitLab.baseUrl,
          host: gitlabHostPort,
          account: `${tag}-one`,
          dataDir: join(rootDir, `${run.suite}-env`, "backend-glab-native"),
          auditBatchSize: 50,
          fullEvery: 1000,
          backendId: `${run.suite}-glab-native`,
        });
        backends.push(backend);
        const info = (await backend.api("/api/backend")).json;
        run.assert(
          "native-glab-windows",
          "windows-glab 适配器认证就绪且身份为 reviewer",
          info.auth?.status === "ready" && info.identity?.username === "reviewer",
        );
        run.assert(
          "native-glab-windows",
          "provider 标记为 windows-glab（原生读取，非 CLI）",
          info.auth?.provider === "windows-glab",
        );
        run.assert(
          "native-glab-windows",
          "配置不含 token（token 只在内存）",
          !JSON.stringify(info).includes("token-reviewer-fixed"),
        );
        return {
          provider: info.auth.provider,
          identity: info.identity.username,
          account: info.auth.account,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "native-gh-windows", async () => {
        await writeAll(ghTargets);
        const backend = await startBackend({
          adapter: "windows-gh",
          platform: "github",
          apiBase: `${mockGitHub.baseUrl}/`,
          baseUrl: `http://${githubHostPort}`,
          host: githubHostPort,
          account: `${tag}-gha`,
          dataDir: join(rootDir, `${run.suite}-env`, "backend-gh-native"),
          auditBatchSize: 50,
          fullEvery: 1000,
          backendId: `${run.suite}-gh-native`,
        });
        backends.push(backend);
        const info = (await backend.api("/api/backend")).json;
        run.assert(
          "native-gh-windows",
          "windows-gh 适配器认证就绪且身份为 reviewer（github 平台）",
          info.auth?.status === "ready" &&
            info.identity?.username === "reviewer" &&
            info.source?.platform === "github",
        );
        run.assert(
          "native-gh-windows",
          "账号槽绑定精确（gha 槽，不读其它槽）",
          info.auth?.account === `${tag}-gha`,
        );
        // 账号槽不存在时明确失败，不回落到其它槽（alice 的 ghb 槽在场也无效）。
        const wrongSlot = await startBackend({
          adapter: "windows-gh",
          platform: "github",
          apiBase: `${mockGitHub.baseUrl}/`,
          baseUrl: `http://${githubHostPort}`,
          host: githubHostPort,
          account: `${tag}-missing`,
          dataDir: join(rootDir, `${run.suite}-env`, "backend-gh-wrongslot"),
          auditBatchSize: 50,
          fullEvery: 1000,
          backendId: `${run.suite}-gh-wrongslot`,
        });
        backends.push(wrongSlot);
        const wrong = (await wrongSlot.api("/api/backend")).json;
        run.assert(
          "native-gh-windows",
          "不存在的账号槽返回 AUTH_REQUIRED，不静默换槽",
          wrong.auth?.status === "error" && wrong.auth?.error?.code === "AUTH_REQUIRED",
        );
        return {
          identity: info.identity.username,
          account: info.auth.account,
          wrongSlotCode: wrong.auth.error.code,
        };
      }),
    );

    cases.push(
      await caseWrap(run, "single-enter", async () => {
        // 只保留一个 glab 槽：先删掉第二个（尚未创建），当前只有 -one。
        const result = await runLauncher(
          [
            "--data-root",
            dataRoot,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:${tag}-one`,
            "--pick",
          ],
          { input: "\n", dataRoot },
        );
        run.assert(
          "single-enter",
          "launcher 退出码 0",
          result.code === 0,
          `stdout=${result.stdout.slice(0, 320)} stderr=${result.stderr.slice(0, 200)}`,
        );
        const out = result.stdout;
        run.assert(
          "single-enter",
          "候选显示实例/身份/凭据来源，不带 secret",
          out.includes(gitlabHostPort) &&
            out.includes("reviewer") &&
            out.includes("Windows 凭据") &&
            !out.includes("token-reviewer-fixed"),
        );
        run.assert(
          "single-enter",
          "回车默认选中唯一候选（使用 host / 身份）",
          out.includes(`使用 ${gitlabHostPort} / reviewer`),
        );
        run.assert("single-enter", "服务就绪输出", /服务已就绪/.test(out));
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        const entry = registry.backends?.[0];
        run.assert(
          "single-enter",
          "登记后端（candidateKey/platform/identity/pid/port）",
          entry?.candidateKey === `gitlab|${gitlabHostPort}|${tag}-one` &&
            entry?.identityUsername === "reviewer" &&
            Number.isInteger(entry?.pid) &&
            Number.isInteger(entry?.port),
        );
        const health = await fetch(`http://127.0.0.1:${entry.port}/api/health`).then((r) =>
          r.json(),
        );
        run.assert("single-enter", "后端真实健康（pid 匹配）", health?.pid === entry.pid);
        const info = await fetch(`http://127.0.0.1:${entry.port}/api/backend`).then((r) =>
          r.json(),
        );
        run.assert(
          "single-enter",
          "后端身份与所选候选一致（reviewer，未静默换绑）",
          info?.identity?.username === "reviewer" &&
            info?.auth?.expectedIdentity?.username === "reviewer",
        );
        run.addProcessLog("single-enter-launcher.log", [result.stdout, result.stderr]);
        return { pid: entry.pid, port: entry.port, candidateKey: entry.candidateKey };
      }),
    );

    cases.push(
      await caseWrap(run, "multiple-and-cancel", async () => {
        await writeAll(glabTargets.slice(1));
        const dataRootB = join(rootDir, `${run.suite}-launcher-data-b`);
        mkdirSync(dataRootB, { recursive: true });
        // 选择第 2 个候选（developer）
        const picked = await runLauncher(
          [
            "--data-root",
            dataRootB,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:`,
            "--pick",
          ],
          { input: "2\n", dataRoot: dataRootB },
        );
        run.assert(
          "multiple-and-cancel",
          "序号选择第 2 候选成功启动（developer）",
          picked.code === 0 && picked.stdout.includes(`使用 ${gitlabHostPort} / developer`),
        );
        const registryB = JSON.parse(readFileSync(join(dataRootB, "backends.json"), "utf8"));
        run.assert(
          "multiple-and-cancel",
          "登记的身份为 developer（候选区分账号槽）",
          registryB.backends?.[0]?.identityUsername === "developer",
        );
        run.addProcessLog("multiple-select-launcher.log", [picked.stdout, picked.stderr]);
        await stopRegisteredBackend(dataRootB);
        // Esc 取消：不留任何后端
        const dataRootC = join(rootDir, `${run.suite}-launcher-data-c`);
        mkdirSync(dataRootC, { recursive: true });
        const cancelled = await runLauncher(
          [
            "--data-root",
            dataRootC,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:`,
            "--pick",
          ],
          { input: "esc\n", dataRoot: dataRootC },
        );
        run.assert(
          "multiple-and-cancel",
          "Esc 取消后退出且未启动服务",
          cancelled.code === 0 &&
            /已取消/.test(cancelled.stdout) &&
            !existsSync(join(dataRootC, "backends.json")),
        );
        run.addProcessLog("multiple-cancel-launcher.log", [cancelled.stdout, cancelled.stderr]);
        // 非法序号留在选择步骤，再正确选择
        const dataRootD = join(rootDir, `${run.suite}-launcher-data-d`);
        mkdirSync(dataRootD, { recursive: true });
        const retried = await runLauncher(
          [
            "--data-root",
            dataRootD,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:`,
            "--pick",
          ],
          { input: "9\n1\n", dataRoot: dataRootD },
        );
        run.assert(
          "multiple-and-cancel",
          "非法序号提示后留在选择步骤，再次输入可用",
          retried.code === 0 &&
            /超出范围/.test(retried.stdout) &&
            /使用 .* \/ reviewer/.test(retried.stdout),
          `code=${retried.code} stdout=${retried.stdout.slice(0, 300)}`,
        );
        await stopRegisteredBackend(dataRootD);
        run.addProcessLog("multiple-invalid-then-select.log", [retried.stdout, retried.stderr]);
        return { second: "developer", cancelExit: cancelled.code };
      }),
    );

    cases.push(
      await caseWrap(run, "missing-expired-retry", async () => {
        // ① 无匹配槽位：外部认证指引 + Esc 退出
        const empty = await runLauncher(
          [
            "--data-root",
            join(rootDir, `${run.suite}-empty`),
            "--no-open",
            "--slot-prefix",
            `glab:not-exist-${tag}.test:`,
            "--pick",
          ],
          { input: "esc\n" },
        );
        run.assert(
          "missing-expired-retry",
          "无已知凭据时给出外部登录指引（不内置登录）",
          empty.code === 0 &&
            /未发现已知格式/.test(empty.stdout) &&
            /glab auth login/.test(empty.stdout),
          `code=${empty.code} stdout=${empty.stdout.slice(0, 260)} stderr=${empty.stderr.slice(0, 200)}`,
        );
        run.addProcessLog("missing-empty-launcher.log", [empty.stdout, empty.stderr]);
        // ② 凭据失效：验证失败 → 外部处置 + R 重检恢复
        const badTarget = `glab:${gitlabHostPort}:token:${tag}-expired`;
        await writeTestCredential(badTarget, "token-invalid-fixed", "");
        created.push(badTarget);
        await fetch(`${mockGitLab.baseUrl}/__control/expireToken`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "token-alice-fixed" }),
        });
        // 用 alice 的槽做失效样例更真实：直接把 alice token 标记失效
        const dataRootE = join(rootDir, `${run.suite}-launcher-data-e`);
        mkdirSync(dataRootE, { recursive: true });
        const aliceTarget = `glab:${gitlabHostPort}:token:${tag}-alice`;
        await writeTestCredential(aliceTarget, "token-alice-fixed", "");
        created.push(aliceTarget);
        const failedFirst = await runLauncher(
          [
            "--data-root",
            dataRootE,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:${tag}-alice`,
            "--pick",
          ],
          { input: "", dataRoot: dataRootE, timeoutMs: 45000 },
        );
        run.assert(
          "missing-expired-retry",
          "失效凭据显示验证失败与外部恢复指引",
          /凭据已失效|验证失败/.test(failedFirst.stdout) &&
            /更新认证|glab auth login/.test(failedFirst.stdout),
        );
        run.assert(
          "missing-expired-retry",
          "失效状态不启动后端（Esc 退出码非 1 即取消路径）",
          !existsSync(join(dataRootE, "backends.json")),
        );
        // 恢复凭据（reset 使 token 重新有效）→ R 重检 → 选择
        await fetch(`${mockGitLab.baseUrl}/__control/reset`, { method: "POST" }).catch(() => {});
        // reset 会清掉 expireToken 集合，但也会重置数据——重新失效无必要；直接重跑
        const dataRootF = join(rootDir, `${run.suite}-launcher-data-f`);
        mkdirSync(dataRootF, { recursive: true });
        const recovered = await runLauncher(
          [
            "--data-root",
            dataRootF,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:${tag}-alice`,
            "--pick",
          ],
          { input: "r\n\n", dataRoot: dataRootF, timeoutMs: 60000 },
        );
        run.assert(
          "missing-expired-retry",
          "R 重新检测后候选可验证并启动（alice）",
          recovered.code === 0 && /使用 .* \/ alice/.test(recovered.stdout),
          `code=${recovered.code} stdout=${recovered.stdout.slice(0, 300)} stderr=${recovered.stderr.slice(0, 160)}`,
        );
        await stopRegisteredBackend(dataRootF);
        run.addProcessLog("expired-retry-launcher.log", [failedFirst.stdout, recovered.stdout]);
        return { emptyGuidance: true, recovered: "alice" };
      }),
    );

    cases.push(
      await caseWrap(run, "identity-change-no-fallback", async () => {
        const backend = await startBackend({
          adapter: "windows-glab",
          sourceBaseUrl: mockGitLab.baseUrl,
          host: gitlabHostPort,
          account: `${tag}-one`,
          dataDir: join(rootDir, `${run.suite}-env`, "backend-identity"),
          auditBatchSize: 50,
          fullEvery: 1000,
          backendId: `${run.suite}-identity`,
        });
        backends.push(backend);
        const before = (await backend.api("/api/backend")).json;
        run.assert(
          "identity-change-no-fallback",
          "绑定身份 reviewer",
          before.identity?.username === "reviewer",
        );
        // 外部账号切换：同 token 现在解析为 developer
        await fetch(`${mockGitLab.baseUrl}/__control/switchTokenUser`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "token-reviewer-fixed", userId: 2 }),
        });
        const recheck = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
        run.assert(
          "identity-change-no-fallback",
          "重新检测返回 IDENTITY_CHANGED（不静默换绑）",
          recheck.json?.error?.code === "IDENTITY_CHANGED",
        );
        run.assert(
          "identity-change-no-fallback",
          "错误信息同时给出原身份与新身份",
          /reviewer/.test(recheck.json.error.message) &&
            /developer/.test(recheck.json.error.message),
        );
        const after = await backend.api("/api/projects");
        run.assert(
          "identity-change-no-fallback",
          "业务请求被身份错误挡住，不继续用旧身份读取",
          after.status === 409 && after.json?.error?.code === "IDENTITY_CHANGED",
        );
        // 恢复外部账号
        await fetch(`${mockGitLab.baseUrl}/__control/reset`, { method: "POST" });
        const recovered = await backend.api("/api/auth/check", { method: "POST", body: "{}" });
        run.assert(
          "identity-change-no-fallback",
          "外部恢复原身份后重新检测即恢复（不需改绑定）",
          recovered.json?.auth?.status === "ready" &&
            recovered.json?.identity?.username === "reviewer",
        );
        return { code: recheck.json.error.code, recovered: recovered.json.identity.username };
      }),
    );

    cases.push(
      await caseWrap(run, "secret-not-exposed", async () => {
        // 汇总 launcher 输出（glab 槽）与 windows-gh 适配器后端的关键响应，断言 token 子串不出现。
        const dataRootG = join(rootDir, `${run.suite}-launcher-data-g`);
        mkdirSync(dataRootG, { recursive: true });
        const launched = await runLauncher(
          [
            "--data-root",
            dataRootG,
            "--no-open",
            "--slot-prefix",
            `glab:${gitlabHostPort}:token:${tag}-one`,
            "--pick",
          ],
          { input: "\n", dataRoot: dataRootG },
        );
        run.assert(
          "secret-not-exposed",
          "launcher（glab 原生候选）可启动后端",
          launched.code === 0,
          `code=${launched.code} stdout=${launched.stdout.slice(0, 260)} stderr=${launched.stderr.slice(0, 160)}`,
        );
        const registry = JSON.parse(readFileSync(join(dataRootG, "backends.json"), "utf8"));
        const entry = registry.backends[0];
        const backendUrl = `http://127.0.0.1:${entry.port}`;
        const ghBackend = await startBackend({
          adapter: "windows-gh",
          platform: "github",
          apiBase: `${mockGitHub.baseUrl}/`,
          baseUrl: `http://${githubHostPort}`,
          host: githubHostPort,
          account: `${tag}-gha`,
          dataDir: join(rootDir, `${run.suite}-env`, "backend-secret-gh"),
          auditBatchSize: 50,
          fullEvery: 1000,
          backendId: `${run.suite}-secret-gh`,
        });
        backends.push(ghBackend);
        const ghInfo = (await ghBackend.api("/api/backend")).json;
        run.assert(
          "secret-not-exposed",
          "gh 适配器后端也就绪（reviewer）",
          ghInfo.auth?.status === "ready" && ghInfo.identity?.username === "reviewer",
        );
        const surfaces = {
          launcherStdout: launched.stdout + launched.stderr,
          backendInfo: JSON.stringify(
            await fetch(`${backendUrl}/api/backend`).then((r) => r.json()),
          ),
          diagnostics: JSON.stringify(
            await fetch(`${backendUrl}/api/diagnostics`).then((r) => r.json()),
          ),
          registryFile: readFileSync(join(dataRootG, "backends.json"), "utf8"),
          ghBackendInfo: JSON.stringify(ghInfo),
        };
        for (const [name, text] of Object.entries(surfaces)) {
          run.assert(
            "secret-not-exposed",
            `${name} 不含 token`,
            !text.includes("token-reviewer-fixed"),
          );
        }
        const backendConfig = readFileSync(join(entry.dataDir, "backend.json"), "utf8");
        run.assert(
          "secret-not-exposed",
          "后端配置文件不含 token（凭据留在 Windows 凭据库）",
          !backendConfig.includes("token-reviewer-fixed"),
        );
        await stopRegisteredBackend(dataRootG);
        run.addProcessLog("secret-scan-launcher.log", [launched.stdout, launched.stderr]);
        return {
          surfaces: Object.keys(surfaces),
          registryEntry: { pid: entry.pid, port: entry.port },
        };
      }),
    );
  } finally {
    await cleanupAll();
  }
  return { cases };
}
