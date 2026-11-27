// AC-005 supportability：出问题时手上有证据——
// 崩溃死因落盘（启动失败、业务前崩溃、被外部强制结束都查得到）；轮次与上游限流进日志；
// 一条命令/一个按钮产出诊断包，真实数据根布局下内容完整、自报脱敏计数；日志不含 token，脱敏形态正确。
import { caseWrap, setupSuite, control } from "../lib/harness.mjs";
import { startBackend, PRODUCT_ROOT } from "../lib/product.mjs";
import { redact, countRedactedMarkers } from "../../server/lib/logger.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  join,
  resolve,
  relative,
  dirname as pathDirname,
  basename as pathBasename,
} from "node:path";

const LAUNCHER = join(PRODUCT_ROOT, "launcher", "launcher.ts");

function readLogs(dir) {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((n) => /\.log(\.\d+)?$/.test(n))
    .map((n) => readFileSync(join(dir, n), "utf8"))
    .join("\n");
}

function spawnServer(dataDir, extraArgs = []) {
  const child = spawn(
    process.execPath,
    [join(PRODUCT_ROOT, "server", "index.ts"), "--data-dir", dataDir, ...extraArgs],
    {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let out = "";
  child.stdout.on("data", (c) => (out += c.toString()));
  child.stderr.on("data", (c) => (out += c.toString()));
  const exited = new Promise((resolveCode) => {
    const timer = setTimeout(() => resolveCode(null), 20000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolveCode(code);
    });
  });
  return { child, exited, output: () => out };
}

function extractZip(zipPath, target) {
  const into = resolve(target);
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  // bsdtar 把盘符冒号当远程主机（-f 与 -C 都是）：cwd 切到 zip 所在目录，两边都用相对路径
  const zipDir = pathDirname(resolve(zipPath));
  const result = spawnSync(
    "tar",
    ["-x", "-f", pathBasename(zipPath), "-C", relative(zipDir, into) || "."],
    { encoding: "utf8", cwd: zipDir },
  );
  if (result.status !== 0) throw new Error(`解包失败：${result.stderr}`);
}

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) out.push(...walkFiles(file));
    else out.push(file);
  }
  return out;
}

export async function run({ run, fixtures, rootDir }) {
  const { mock, backend, cleanup } = await setupSuite(run, { auditBatchSize: 50, fullEvery: 1000 });
  const cases = [];
  const extras = [];

  try {
    await backend.api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
    });
    await backend.api("/api/projects/101/sync", { method: "POST", body: "{}" });

    cases.push(
      await caseWrap(run, "log-file-rounds-and-upstream-warnings", async () => {
        // E1：日志里有轮次与上游限流记录（死因往往就在最后一轮与最后一次上游请求上）。
        const diag = (await backend.api("/api/diagnostics")).json;
        if (!diag.logFile || !existsSync(diag.logFile))
          throw new Error(`log file missing: ${diag.logFile}`);
        await control(mock, "fail", {
          mode: "ratelimit",
          match: { path: "projects/101/issues" },
          times: 1,
          retryAfter: 1,
        });
        await backend.api("/api/projects/101/sync", {
          method: "POST",
          body: JSON.stringify({ reason: "auto" }),
        });
        await control(mock, "clearFailures");
        await new Promise((r) => setTimeout(r, 1200));
        const content = readFileSync(diag.logFile, "utf8");
        if (!/INFO\s+backend\s+started/.test(content)) throw new Error("startup line missing");
        if (
          !/INFO\s+sync\s+project=101 round=\d+ reason=\S+ full=\S+ requests=\d+ conditional=\d+ writes=\d+/.test(
            content,
          )
        )
          throw new Error("sync round line missing");
        if (
          !/WARN\s+upstream GET \/api\/v4\/projects\/101\/issues 429 retry-after=\d+s/.test(content)
        )
          throw new Error("upstream 429 warning missing");
        if (!/WARN\s+sync\s+project=101 .*failed code=RATE_LIMITED/.test(content))
          throw new Error("failed round warning missing");
        return { logFile: diag.logFile };
      }),
    );

    cases.push(
      await caseWrap(run, "startup-crash-death-cause", async () => {
        // 端口被占：后端启动失败 → 日志含 startup failed 与真实错误，退出码非 0。
        const occupier = spawn(
          process.execPath,
          [
            "-e",
            "const s=require('http').createServer((q,r)=>r.end('x'));s.listen(0,'127.0.0.1',()=>console.log(s.address().port))",
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        const occupierPort = await new Promise((resolvePort) => {
          let out = "";
          occupier.stdout.on("data", (c) => {
            out += c.toString();
            const m = out.match(/(\d+)/);
            if (m) resolvePort(Number(m[1]));
          });
          setTimeout(() => resolvePort(null), 5000);
        });
        if (!occupierPort) throw new Error("occupier did not start");
        const crashDir = join(rootDir, `${run.suite}-crash`);
        rmSync(crashDir, { recursive: true, force: true });
        mkdirSync(crashDir, { recursive: true });
        writeFileSync(
          join(crashDir, "backend.json"),
          JSON.stringify({
            backendId: "crash-test",
            source: { platform: "gitlab", baseUrl: mock.baseUrl },
            auth: { adapter: "static-token", token: "token-reviewer-fixed" },
            listen: { host: "127.0.0.1", port: occupierPort },
          }),
          "utf8",
        );
        const crashed = spawnServer(crashDir, ["--port", String(occupierPort)]);
        const code = await crashed.exited;
        occupier.kill();
        if (code === 0 || code == null) throw new Error(`crashed backend exit ${code}`);
        const deathLog = readLogs(join(crashDir, "logs"));
        if (!/startup failed/.test(deathLog) || !/EADDRINUSE/.test(deathLog))
          throw new Error(`death cause missing: ${deathLog.slice(0, 400)}`);
        if (!/ERROR\s+backend\s+exiting code=1/.test(deathLog))
          throw new Error("exit line missing");
        run.addJson("death-cause-excerpt.json", {
          exitCode: code,
          excerpt: deathLog
            .split("\n")
            .filter((l) => /startup failed|EADDRINUSE|exiting/.test(l))
            .join("\n")
            .slice(0, 800),
        });
        return { exitCode: code };
      }),
    );

    cases.push(
      await caseWrap(run, "pre-business-crash-death-cause", async () => {
        // 业务模块加载之前的死亡（配置损坏）同样落盘：日志器先于一切就位。
        const dir = join(rootDir, `${run.suite}-badconfig`);
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "backend.json"), '{"backendId": "half-written', "utf8");
        const crashed = spawnServer(dir, ["--port", "0"]);
        const code = await crashed.exited;
        if (code === 0 || code == null) throw new Error(`exit ${code}`);
        const log = readLogs(join(dir, "logs"));
        if (!/startup failed: 后端配置无法解析/.test(log))
          throw new Error(`config crash not logged: ${log.slice(0, 300)}`);
        if (!/SyntaxError|JSON/.test(log)) throw new Error("parse error detail missing");
        return { exitCode: code };
      }),
    );

    cases.push(
      await caseWrap(run, "killed-process-recorded-on-next-start", async () => {
        // 被外部强制结束的进程没有机会写遗言：下次启动补记「上一次运行没有退出记录」，带上 PID 与最后心跳。
        const dir = join(rootDir, `${run.suite}-killed`);
        rmSync(dir, { recursive: true, force: true });
        const b1 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: dir,
          backendId: "killed",
        });
        const killedPid = b1.pid;
        b1.child.kill("SIGKILL"); // 只结束本 suite 启动时捕获的子进程
        await new Promise((resolveExit) => b1.child.on("exit", resolveExit));
        const b2 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: dir,
          backendId: "killed",
        });
        extras.push(b2);
        await new Promise((r) => setTimeout(r, 300));
        const log = readLogs(join(dir, "logs"));
        const line = log.split("\n").find((l) => l.includes("上一次运行没有退出记录"));
        if (!line) throw new Error(`unclean exit not recorded: ${log.slice(-600)}`);
        if (!line.includes(`pid=${killedPid}`)) throw new Error(`recorded pid mismatch: ${line}`);
        if (!/被外部结束或崩溃/.test(line)) throw new Error("cause wording missing");
        await b2.stop();
        const cleanLog = readLogs(join(dir, "logs"));
        if (!/exiting code=0 \(shutdown api\)/.test(cleanLog))
          throw new Error("clean shutdown not recorded");
        const b3 = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: dir,
          backendId: "killed",
        });
        extras.push(b3);
        await new Promise((r) => setTimeout(r, 300));
        const after = readLogs(join(dir, "logs")).split("上一次运行没有退出记录").length - 1;
        if (after !== 1)
          throw new Error(`clean shutdown was misreported as unclean (${after} records)`);
        run.addJson("killed-death-cause.json", { killedPid, line });
        return { killedPid };
      }),
    );

    cases.push(
      await caseWrap(run, "diagnostics-package-real-layout", async () => {
        // 真实布局：<数据根>\identities\<身份>\ + <数据根>\logs\。界面入口生成的包要带上身份与 synclog。
        const dataRoot = join(rootDir, `${run.suite}-root`);
        rmSync(dataRoot, { recursive: true, force: true });
        const identityDir = join(dataRoot, "identities", "gitlab-127.0.0.1-1");
        const b = await startBackend({
          sourceBaseUrl: mock.baseUrl,
          token: "token-reviewer-fixed",
          dataDir: identityDir,
          backendId: "wayfinder-graph-gitlab-127.0.0.1-1",
          expectedIdentity: { id: 1, username: "reviewer" },
        });
        extras.push(b);
        await b.api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
        });
        await b.api("/api/projects/101/sync", { method: "POST", body: "{}" });
        const diag = (await b.api("/api/diagnostics")).json;
        if (resolve(diag.dataRoot) !== resolve(dataRoot))
          throw new Error(`dataRoot ${diag.dataRoot} != ${dataRoot}`);
        if (!resolve(diag.logFile).startsWith(resolve(dataRoot, "logs")))
          throw new Error(`logs not under data root: ${diag.logFile}`);
        const pkg = await b.api("/api/diagnostics/package", { method: "POST" });
        if (pkg.status !== 200)
          throw new Error(`package failed: ${JSON.stringify(pkg.json).slice(0, 200)}`);
        const zipPath = pkg.json.zipPath;
        if (resolve(pathDirname(zipPath)) !== resolve(dataRoot, "diagnostics"))
          throw new Error(`zip location ${zipPath}`);
        if (!/wayfinder-graph-diag-\d{8}-\d{6}\.zip$/.test(zipPath))
          throw new Error(`zip name ${pathBasename(zipPath)}`);
        const into = resolve(rootDir, `${run.suite}-unzipped`);
        extractZip(zipPath, into);
        const identities = JSON.parse(
          readFileSync(join(into, "identities.json"), "utf8"),
        ).identities;
        if (identities.length !== 1 || identities[0].identityId !== "1")
          throw new Error(`identities: ${JSON.stringify(identities)}`);
        const synclog = JSON.parse(readFileSync(join(into, "synclog.json"), "utf8"));
        if (!Object.values(synclog).some((entries) => entries.length > 0))
          throw new Error("synclog empty in package");
        if (!existsSync(join(into, "logs")) || !readdirSync(join(into, "logs")).length)
          throw new Error("logs missing in package");
        let markers = 0;
        for (const file of walkFiles(into)) {
          const text = readFileSync(file, "utf8");
          if (text.includes("token-reviewer-fixed")) throw new Error(`token leaked into ${file}`);
          if (file.includes(`${join(into, "logs")}`)) markers += countRedactedMarkers(text);
        }
        if (pkg.json.redactionCount !== markers)
          throw new Error(`自报脱敏 ${pkg.json.redactionCount} 处，包内日志实有 ${markers} 处`);
        run.addJson("diagnostics-package.json", {
          zipPath,
          zipBytes: pkg.json.zipBytes,
          redactionCount: pkg.json.redactionCount,
          collected: pkg.json.collected,
        });
        return { identities: identities.length, redactionCount: pkg.json.redactionCount };
      }),
    );

    cases.push(
      await caseWrap(run, "diagnose-command-without-backend", async () => {
        // 一条命令产出诊断包，不需要后端在跑；输出自报脱敏计数。USERPROFILE 指向隔离目录，不往真实桌面写。
        const dataRoot = join(rootDir, `${run.suite}-root`);
        const profile = join(rootDir, `${run.suite}-profile`);
        mkdirSync(profile, { recursive: true });
        // 让日志里确实有一处被脱敏的内容，自报数不能恒为 0
        const logsDir = join(dataRoot, "logs");
        mkdirSync(logsDir, { recursive: true });
        writeFileSync(
          join(logsDir, `backend-${new Date().toISOString().slice(0, 10)}.log.1`),
          'GET /api/v4/user headers={"PRIVATE-TOKEN":"glpat-leakedleakedleaked"}\n',
          "utf8",
        );
        const result = spawnSync(
          process.execPath,
          [LAUNCHER, "--diagnose", "--data-root", dataRoot],
          { encoding: "utf8", env: { ...process.env, USERPROFILE: profile }, timeout: 60000 },
        );
        const out = (result.stdout ?? "") + (result.stderr ?? "");
        if (result.status !== 0)
          throw new Error(`--diagnose exit ${result.status}: ${out.slice(0, 300)}`);
        const count = Number(out.match(/脱敏 (\d+) 处/)?.[1] ?? "NaN");
        if (!(count >= 1)) throw new Error(`脱敏计数未自报或为 0：${out.slice(0, 300)}`);
        const zip = out.match(/([A-Za-z]:\\[^\r\n]+?\.zip)/)?.[1];
        if (!zip || !existsSync(zip)) throw new Error(`zip not produced: ${out.slice(0, 300)}`);
        const into = resolve(rootDir, `${run.suite}-unzipped-cli`);
        extractZip(zip, into);
        for (const file of walkFiles(into))
          if (/glpat-leaked|token-reviewer-fixed/.test(readFileSync(file, "utf8")))
            throw new Error(`token in ${file}`);
        return { count, zip: pathBasename(zip) };
      }),
    );

    cases.push(
      await caseWrap(run, "no-token-in-logs-and-redaction-forms", async () => {
        // E3：全套件用固定 token，日志全文检索不得出现；脱敏器覆盖 JSON/原始头/参数/已知前缀，形态正确、可重入。
        const diag = (await backend.api("/api/diagnostics")).json;
        const logsText = readLogs(resolve(diag.logFile, ".."));
        if (logsText.includes("token-reviewer-fixed")) throw new Error("raw token in logs");
        const samples = [
          [
            'headers={"PRIVATE-TOKEN":"3f9a0c1d2e3f4a5b6c7d8e9f"}',
            'headers={"PRIVATE-TOKEN":"***"}',
          ],
          ['{"Authorization":"Bearer ghp_abcdefghijklmnopqrst"}', '{"Authorization":"Bearer ***"}'],
          ["PRIVATE-TOKEN: token-reviewer-fixed", "PRIVATE-TOKEN: ***"],
          [`PRIVATE-TOKEN: ${"a1".repeat(32)}`, "PRIVATE-TOKEN: ***"],
          [
            "Authorization: Bearer github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
            "Authorization: Bearer ***",
          ],
          [
            "GET https://git.example/api/v4/user?private_token=abcdef123456",
            "GET https://git.example/api/v4/user?private_token=***",
          ],
          ["error: token glpat-AbCdEfGhIjKlMnOp rejected", "error: token glpat-*** rejected"],
        ];
        const outcomes = [];
        for (const [input, expected] of samples) {
          const { text, count } = redact(input);
          if (text !== expected)
            throw new Error(`脱敏形态不对：${input} → ${text}（期望 ${expected}）`);
          if (count < 1) throw new Error(`未计数：${input}`);
          if (text.includes("$1") || text.includes("$2")) throw new Error(`替换串未展开：${text}`);
          const again = redact(text);
          if (again.count !== 0 || again.text !== text)
            throw new Error(`重复脱敏改写或重复计数：${text}`);
          outcomes.push({ input: input.slice(0, 40), output: text });
        }
        return { forms: outcomes.length };
      }),
    );
  } finally {
    for (const b of extras) await b.stop().catch(() => {});
    await cleanup();
  }
  return { cases };
}
