// AC-001/002/003/006：hub 套件——零控制台首启、界面内切换/添加（§1–§4 报文）、slotTarget 绑定、
// directOnly、来源校验（evil Origin/伪造 token）、SSE 断开归零、trustProxy 回写不触碰、registry 原子写、
// 双 hub 接管回收 17600、同版本防二启、Stop 双形态、hub 崩溃恢复。
// 端口策略：多数用例经 --port 0 取临时端口（读 runtime/hub.json）；默认端口段用例（接管/顺延/防二启）
// 预检 17600–17609 空闲后占用并在 finally 释放。
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { caseWrap } from "../lib/harness.mjs";
import { startMockGitLab } from "../lib/mockSource.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { pidAlive } from "../../server/lib/runtime.ts";
import { writeTestCredential, deleteTestCredential } from "../../server/lib/credentials.ts";

const PRODUCT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HUB_ENTRY = join(PRODUCT_ROOT, "hub", "hub.ts");
const LAUNCHER = join(PRODUCT_ROOT, "launcher", "launcher.ts");
const HUB_BASE_PORT = 17600;
const HUB_PORT_SPAN = 10;

function freshDir(rootDir, name) {
  const dir = join(rootDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 起 hub（--port 0 临时端口），等 hub.json phase=ready，返回 {port, pid, child, stop()}。 */
function startHub(dataRoot, { pinned = null, env = {} } = {}) {
  const args = [HUB_ENTRY, "--data-root", dataRoot];
  if (pinned != null) args.push("--port", String(pinned));
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  child.stdout.on("data", (c) => (out += c.toString("utf8")));
  child.stderr.on("data", (c) => (out += c.toString("utf8")));
  const hubJson = join(dataRoot, "runtime", "hub.json");
  const basePid = child.pid;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setTimeout(
      () => reject(new Error(`hub 未就绪（${Date.now() - started}ms）：${out.slice(0, 400)}`)),
      20000,
    );
    const poll = () => {
      let hub = null;
      try {
        hub = JSON.parse(readFileSync(hubJson, "utf8"));
      } catch {}
      if (hub && hub.pid === basePid && (hub.phase === "ready" || hub.phase === "reused")) {
        clearTimeout(timer);
        resolve({
          port: hub.port,
          pid: basePid,
          child,
          out: () => out,
          stop: async () => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const live = await hubApi(hub.port, "/api/hub/health").catch(() => null);
            if (live?.json?.pid !== basePid) return;
            await fetch(`http://127.0.0.1:${hub.port}/api/hub/shutdown`, { method: "POST" }).catch(
              () => {},
            );
            for (let i = 0; i < 100 && pidAlive(basePid); i += 1)
              await new Promise((r) => setTimeout(r, 30));
            if (pidAlive(basePid)) child.kill();
            await exited;
          },
        });
        return;
      }
      if (child.exitCode != null) {
        clearTimeout(timer);
        reject(new Error(`hub 退出 code=${child.exitCode}：${out.slice(0, 400)}`));
        return;
      }
      setTimeout(poll, 50);
    };
    poll();
  });
}

async function hubApi(port, path, init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

/** 停掉 dataRoot 登记的全部在跑后端（让位协议；不强杀）。 */
async function stopRegistryBackends(dataRoot) {
  let registry = null;
  try {
    registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
  } catch {}
  for (const entry of registry?.backends ?? []) {
    if (!pidAlive(entry.pid)) continue;
    await fetch(`http://127.0.0.1:${entry.port}/api/backend/shutdown`, { method: "POST" }).catch(
      () => {},
    );
    for (let i = 0; i < 100 && pidAlive(entry.pid); i += 1)
      await new Promise((r) => setTimeout(r, 30));
    if (pidAlive(entry.pid)) {
      try {
        process.kill(entry.pid);
      } catch {}
    }
  }
}

/** 预检默认端口段空闲，返回第一个空闲端口；全部被占时报错（用户级 hub 在跑时不应跑本套件）。 */
async function firstFreeDefaultPort() {
  for (let port = HUB_BASE_PORT; port < HUB_BASE_PORT + HUB_PORT_SPAN; port += 1) {
    const free = await new Promise((resolveFree) => {
      const probe = net.connect({ port, host: "127.0.0.1" });
      probe.once("connect", () => {
        probe.destroy();
        resolveFree(false);
      });
      probe.once("error", () => resolveFree(true));
      setTimeout(() => {
        probe.destroy();
        resolveFree(false);
      }, 500);
    });
    if (free) return port;
  }
  throw new Error("17600–17609 全部被占用；本套件需要默认端口段空闲");
}

function rawTcpOccupier(port) {
  const server = net.createServer(() => {});
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** 伪「旧版本 hub」：对 /api/hub/health 回不同 productVersion；收到 /api/hub/shutdown 即退出。 */
function stubOldHub(port, version) {
  const state = { shutdownRequested: 0 };
  const server = createServer((req, res) => {
    if (req.url === "/api/hub/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, pid: process.pid, port, productVersion: version }));
      return;
    }
    if (req.url === "/api/hub/shutdown" && req.method === "POST") {
      state.shutdownRequested += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, stopping: [], refused: [] }));
      setTimeout(() => server.close(() => (state.closed = true)), 100);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, state }));
  });
}

/** 等一个 hub 后端连接到 ready（status 轮询）。 */
async function waitForReady(port, connectionId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await hubApi(port, `/api/hub/connections/${encodeURIComponent(connectionId)}/status`);
    if (last.json?.status === "ready") return last;
    if (["auth-failed", "takeover-refused", "start-failed"].includes(last.json?.status)) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  return last;
}

/** 打开任意 hub 页（首屏/转场壳没有 app-ready 标记，只等 DOM 就绪）。 */
async function openPage(browser, url) {
  const context = await browser.newContext({ viewport: { width: 930, height: 1066 } });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return { context, page };
}

export async function run({ run, fixtures, rootDir }) {
  const mock = await startMockGitLab(fixtures.datasets);
  const browser = await launchBrowser();
  const tag = Date.now().toString(36).slice(-6);
  const hostPort = mock.baseUrl.replace("http://", "");
  const cred = `glab:${hostPort}:token:hub${tag}`;
  await writeTestCredential(cred, "token-reviewer-fixed", "");
  const hubs = [];
  const dataRoots = [];
  const cases = [];
  const cleanupAll = async () => {
    for (const h of [...hubs].reverse()) await h.stop().catch(() => {});
    for (const root of [...dataRoots].reverse()) await stopRegistryBackends(root).catch(() => {});
    await deleteTestCredential(cred).catch(() => {});
    await browser.close().catch(() => {});
    await mock.stop().catch(() => {});
  };

  try {
    // ── 共用环境：一个 hub + 一条经界面添加的连接 ──
    const dataRoot = freshDir(rootDir, `${run.suite}-env`);
    dataRoots.push(dataRoot);
    const hub = await startHub(dataRoot);
    hubs.push(hub);
    const hubPort = hub.port;

    cases.push(
      await caseWrap(run, "hub-home-empty-state", async () => {
        // AC-001 前半：全新数据根 → hub 首屏空态（添加输入 + 说明），全程零控制台输入。
        const { context, page } = await openPage(browser, `http://127.0.0.1:${hubPort}/`);
        const hasAdd = await page.locator("#originInput").count();
        if (!hasAdd) throw new Error("首屏缺添加输入框");
        const text = await page.locator("#emptyState").innerText();
        if (!/从第一个连接开始/.test(text)) throw new Error(`空态文案缺失：${text.slice(0, 80)}`);
        await context.close();
        return { emptyState: "visible" };
      }),
    );

    cases.push(
      await caseWrap(run, "detect-zero-upstream-and-wire", async () => {
        // AC-002/api-mock §3：detect 零上游（只读本机凭据缓存），报文形状（§3a）。
        const before = (await (await fetch(`${mock.baseUrl}/__control/requests`)).json()).counts;
        const result = await hubApi(hubPort, "/api/hub/connections/detect", {
          method: "POST",
          body: JSON.stringify({ origin: mock.baseUrl }),
        });
        if (result.status !== 200) throw new Error(`detect status ${result.status}`);
        const after = (await (await fetch(`${mock.baseUrl}/__control/requests`)).json()).counts;
        const upstreamDelta = Object.entries(after).reduce(
          (sum, [k, v]) => sum + (v - (before[k] ?? 0)),
          0,
        );
        if (upstreamDelta !== 0)
          throw new Error(`detect 发了 ${upstreamDelta} 次上游请求（C4 违例）`);
        if (result.json.credentialsFound !== true) throw new Error("credentialsFound 应为 true");
        const slot = result.json.slots?.find((s) => s.slotTarget === cred);
        if (!slot) throw new Error(`未列出测试槽 ${cred}：${JSON.stringify(result.json.slots)}`);
        if (!["fresh", "stale", "none"].includes(slot.verifiedFromCache))
          throw new Error(`verifiedFromCache 非法：${slot.verifiedFromCache}`);
        if (result.json.next !== "start") throw new Error(`next: ${result.json.next}`);
        run.addJson("detect-response.json", result.json);
        return { upstreamCallsDuringDetect: 0, slots: result.json.slots.length };
      }),
    );

    cases.push(
      await caseWrap(run, "register-and-async-entry", async () => {
        // AC-001：登记（§4）→ start 立即返回（§2b 异步先进入）→ 状态回填 ready；进入不等后端就绪。
        const register = await hubApi(hubPort, "/api/hub/connections", {
          method: "POST",
          body: JSON.stringify({ origin: mock.baseUrl, slotTarget: cred }),
        });
        if (register.status !== 200) throw new Error(`register: ${JSON.stringify(register.json)}`);
        const connectionId = register.json.connectionId;
        // register 直接带 start（§4「登记后即走 §2b」）：毫秒级返回 starting + entry。
        if (register.json.status !== "starting")
          throw new Error(`register.start: ${JSON.stringify(register.json)}`);
        const entry = register.json.entry;
        if (entry !== `/c/${connectionId}/`) throw new Error(`entry: ${entry}`);
        // 立即打开 /c/{id}/：转场壳（骨架 + 就绪中文案），不等后端。
        const shellResponse = await fetch(`http://127.0.0.1:${hubPort}${entry}`);
        const shellHtml = await shellResponse.text();
        if (!/连接就绪中/.test(shellHtml)) throw new Error("转场壳缺「连接就绪中」");
        const final = await waitForReady(hubPort, connectionId);
        if (final.json?.status !== "ready" || final.json?.identityVerified !== true)
          throw new Error(`终态：${JSON.stringify(final.json)}`);
        // ready 后 /c/{id}/ 反代出主界面壳。
        const appResponse = await fetch(`http://127.0.0.1:${hubPort}${entry}`);
        const appHtml = await appResponse.text();
        if (!/app\.js/.test(appHtml)) throw new Error("反代未交出主界面壳");
        const userCalls = (await (await fetch(`${mock.baseUrl}/__control/requests`)).json()).counts
          .user;
        run.addJson("register-flow.json", { connectionId, status: final.json.status, userCalls });
        return { connectionId, identityVerified: true, userCalls };
      }),
    );

    const connectionId = (() => {
      try {
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        return registry.backends[0]?.backendId ?? null;
      } catch {
        return null;
      }
    })();

    cases.push(
      await caseWrap(run, "connections-list-fields", async () => {
        // api-mock §1a：连接卡字段全集（lastUsed/autoEnter/credentialState/productVersion）。
        const result = await hubApi(hubPort, "/api/hub/connections");
        if (result.status !== 200) throw new Error(`status ${result.status}`);
        const card = result.json.connections?.find((c) => c.connectionId === connectionId);
        if (!card) throw new Error(`连接缺失：${JSON.stringify(result.json.connections)}`);
        const required = [
          "platform",
          "host",
          "identityId",
          "identityUsername",
          "running",
          "lastUsed",
          "autoEnter",
          "credentialState",
          "credentialVerifiedAt",
          "directOnly",
          "productVersion",
        ];
        for (const field of required)
          if (!(field in card)) throw new Error(`连接卡缺字段 ${field}`);
        if (card.running !== true) throw new Error("running 应为 true");
        if (card.lastUsed !== true || card.autoEnter !== true)
          throw new Error(`lastUsed/autoEnter：${card.lastUsed}/${card.autoEnter}`);
        if (card.directOnly !== false) throw new Error("hub 自启连接不应 directOnly");
        return { hubVersion: result.json.hubVersion, card };
      }),
    );

    cases.push(
      await caseWrap(run, "slot-target-binding", async () => {
        // AC-002/P0-1：slotTarget 与 origin 不匹配 → 400 SLOT_ORIGIN_MISMATCH；客户端自报上游字段被忽略。
        const otherHost = `127.0.0.1:${hostPort.split(":")[1]}`;
        const mismatch = await hubApi(hubPort, "/api/hub/connections", {
          method: "POST",
          body: JSON.stringify({
            origin: "https://gitlab.attacker.test",
            slotTarget: cred,
            baseUrl: "https://attacker.example/", // 自报上游地址必须被拒收
            apiBase: "https://attacker.example/api/v4/",
          }),
        });
        if (mismatch.status !== 400 || mismatch.json?.error?.code !== "SLOT_ORIGIN_MISMATCH")
          throw new Error(`mismatch: ${JSON.stringify(mismatch.json)}`);
        // 非法 origin（§3c）。
        const badOrigin = await hubApi(hubPort, "/api/hub/connections/detect", {
          method: "POST",
          body: JSON.stringify({ origin: "not-a-url" }),
        });
        if (badOrigin.status !== 400 || badOrigin.json?.error?.code !== "INVALID_ORIGIN")
          throw new Error(`invalid origin: ${JSON.stringify(badOrigin.json)}`);
        // 无凭据引导（§3b）：未知实例给精确 glab 命令。
        const none = await hubApi(hubPort, "/api/hub/connections/detect", {
          method: "POST",
          body: JSON.stringify({ origin: "https://gitlab.none.test" }),
        });
        if (none.json?.credentialsFound !== false || none.json?.next !== "login")
          throw new Error(`none: ${JSON.stringify(none.json)}`);
        if (!none.json.loginHint?.command?.includes("glab auth login --hostname gitlab.none.test"))
          throw new Error(`loginHint：${JSON.stringify(none.json.loginHint)}`);
        return { mismatch: 400, invalidOrigin: 400, guide: none.json.loginHint.command };
      }),
    );

    cases.push(
      await caseWrap(run, "direct-only-not-proxied", async () => {
        // A5a/K13：--pick 形态（无 trustProxy）在跑后端 → directOnly 卡 + start 409 + 反代 409。
        // 用直启后端（node server/index.ts，静态 token，不经 hub）模拟 --pick/独立 server。
        const directDir = freshDir(join(dataRoot, "identities"), `${run.suite}-direct`);
        writeFileSync(
          join(directDir, "backend.json"),
          JSON.stringify(
            {
              backendId: `wayfinder-graph-direct-${tag}`,
              schemaVersion: 2,
              source: {
                platform: "gitlab",
                baseUrl: mock.baseUrl,
                apiBase: `${mock.baseUrl}/api/v4/`,
              },
              auth: { adapter: "static-token", token: "token-reviewer-fixed" },
              listen: { host: "127.0.0.1", port: 0 },
            },
            null,
            2,
          ),
          "utf8",
        );
        const child = spawn(
          process.execPath,
          [
            join(PRODUCT_ROOT, "server", "index.ts"),
            "--data-dir",
            directDir,
            "--port",
            "0",
            "--web-root",
            join(PRODUCT_ROOT, "web"),
          ],
          { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
        );
        let out = "";
        child.stdout.on("data", (c) => (out += c.toString("utf8")));
        let directPort = null;
        for (let i = 0; i < 150 && directPort == null; i += 1) {
          directPort = Number(out.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/)?.[1] ?? 0) || null;
          if (directPort) {
            const ok = await fetch(`http://127.0.0.1:${directPort}/api/health`)
              .then((r) => r.ok)
              .catch(() => false);
            if (ok) break;
            directPort = null;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        if (directPort == null) throw new Error(`直启后端未就绪：${out.slice(0, 200)}`);
        try {
          // 登记表加一条无 trustProxy 的条目（模拟 --pick 写 registry）。
          const registryFile = join(dataRoot, "backends.json");
          const registry = JSON.parse(readFileSync(registryFile, "utf8"));
          registry.backends.push({
            candidateKey: `gitlab|${hostPort}|`,
            backendId: `wayfinder-graph-direct-${tag}`,
            platform: "gitlab",
            host: hostPort,
            account: "",
            identityId: "143",
            identityUsername: "direct-user",
            pid: child.pid,
            port: directPort,
            dataDir: directDir,
            packageDir: PRODUCT_ROOT,
            productVersion: "1.3.0",
            createdAt: new Date().toISOString(),
          });
          writeFileSync(registryFile, JSON.stringify(registry, null, 2), "utf8");
          const list = await hubApi(hubPort, "/api/hub/connections");
          const card = list.json.connections.find(
            (c) => c.connectionId === `wayfinder-graph-direct-${tag}`,
          );
          if (!card) throw new Error("directOnly 连接未列出");
          if (card.directOnly !== true) throw new Error("directOnly 应为 true");
          if (card.entry !== `http://127.0.0.1:${directPort}/`)
            throw new Error(`entry: ${card.entry}`);
          const start = await hubApi(hubPort, "/api/hub/connections/start", {
            method: "POST",
            body: JSON.stringify({ connectionId: `wayfinder-graph-direct-${tag}` }),
          });
          if (start.status !== 409 || start.json?.error?.code !== "DIRECT_ONLY")
            throw new Error(`start: ${JSON.stringify(start.json)}`);
          const proxied = await fetch(
            `http://127.0.0.1:${hubPort}/c/wayfinder-graph-direct-${tag}/api/health`,
          );
          if (proxied.status !== 409) throw new Error(`反代应 409，得到 ${proxied.status}`);
          run.addJson("direct-only.json", { card, start: start.json });
          return { directOnly: true, startRejected: start.status, proxyRejected: proxied.status };
        } finally {
          await fetch(`http://127.0.0.1:${directPort}/api/backend/shutdown`, {
            method: "POST",
          }).catch(() => {});
          for (let i = 0; i < 100 && child.exitCode == null; i += 1)
            await new Promise((r) => setTimeout(r, 30));
          if (child.exitCode == null) child.kill();
        }
      }),
    );

    cases.push(
      await caseWrap(run, "origin-guard-all-entries", async () => {
        // AC-003/H1：evil Origin 打 hub 写端点被拒且 hub 存活；伪造 Host 同拒。
        const attacks = [
          ["start", "/api/hub/connections/start", { connectionId }],
          ["detect", "/api/hub/connections/detect", { origin: mock.baseUrl }],
          ["register", "/api/hub/connections", { origin: mock.baseUrl, slotTarget: cred }],
          ["shutdown", "/api/hub/shutdown", {}],
        ];
        for (const [name, path, body] of attacks) {
          const evil = await fetch(`http://127.0.0.1:${hubPort}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", Origin: "http://evil.local" },
            body: JSON.stringify(body),
          });
          if (evil.status !== 403) throw new Error(`${name} evil Origin: ${evil.status}（应 403）`);
        }
        const evilHostStatus = await new Promise((resolveStatus) => {
          const socket = net.connect({ port: hubPort, host: "127.0.0.1" }, () => {
            const request = [
              "GET /api/hub/connections HTTP/1.1",
              "Host: evil.local:1",
              "Connection: close",
              "",
              "",
            ].join("\r\n");
            socket.write(request);
          });
          socket.once("data", (chunk) => {
            resolveStatus(Number(String(chunk).split(" ")[1] ?? 0));
            socket.destroy();
          });
          socket.once("error", () => resolveStatus(-1));
          setTimeout(() => {
            socket.destroy();
            resolveStatus(-1);
          }, 3000).unref();
        });
        if (evilHostStatus !== 403) throw new Error(`伪造 Host 应 403，得到 ${evilHostStatus}`);
        const health = await hubApi(hubPort, "/api/hub/health");
        if (!health.json?.ok) throw new Error("hub 在攻击后不健康");
        // H9：浏览器侧伪造 X-Wayfinder-Proxy → hub 剥离后仍能正常代理（后端只见 hub 的真 token）。
        const forged = await fetch(`http://127.0.0.1:${hubPort}/c/${connectionId}/api/health`, {
          headers: { "X-Wayfinder-Proxy": "forged-token-value" },
        });
        if (forged.status !== 200) throw new Error(`hub 未剥离伪造代理头：${forged.status}`);
        const body = await forged.json();
        if (!body.ok) throw new Error("经反代的 health 不 ok");
        // 直连后端伪造代理头（声称代理 token 不符）→ 403。
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        const backendPort = registry.backends.find((b) => b.backendId === connectionId).port;
        const directForge = await fetch(`http://127.0.0.1:${backendPort}/api/health`, {
          headers: { "X-Wayfinder-Proxy": "forged-token-value" },
        });
        if (directForge.status !== 403)
          throw new Error(`后端伪造 token 应 403，得到 ${directForge.status}`);
        return { evilOriginAll: 403, hubAlive: true, forgedStripped: 200, directForge: 403 };
      }),
    );

    cases.push(
      await caseWrap(run, "sse-proxy-transparent-and-zero-consumer", async () => {
        // §9/A11：SSE 经反代无缓冲透传；浏览器断开后后端 consumer 归零。
        const { context, page } = await openPage(
          browser,
          `http://127.0.0.1:${hubPort}/c/${connectionId}/`,
        );
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        const backendPort = registry.backends.find((b) => b.backendId === connectionId).port;
        // 经反代添加项目（顺带验证代理写路径），再订阅真实项目 101。
        const addViaProxy = await fetch(
          `http://127.0.0.1:${hubPort}/c/${connectionId}/api/projects`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ address: `${mock.baseUrl}/team/alpha` }),
          },
        );
        if (addViaProxy.status !== 200) throw new Error(`反代添加项目 ${addViaProxy.status}`);
        const sse = await page.evaluate(async () => {
          window.__hubSseEvents = [];
          const source = new EventSource("api/events?projects=101");
          window.__hubSseSource = source;
          source.addEventListener("hello", () => window.__hubSseEvents.push("hello"));
          source.addEventListener("heartbeat", () => window.__hubSseEvents.push("heartbeat"));
          await new Promise((r) => setTimeout(r, 800));
          return window.__hubSseEvents;
        });
        if (!sse.includes("hello"))
          throw new Error(`SSE 经反代未收到 hello：${JSON.stringify(sse)}`);
        let consumers = await fetch(`http://127.0.0.1:${backendPort}/api/diagnostics`)
          .then((r) => r.json())
          .then((d) => d.schedule.consumers);
        if (!(consumers >= 1)) throw new Error(`订阅后 consumers=${consumers}`);
        await context.close();
        await new Promise((r) => setTimeout(r, 600));
        consumers = await fetch(`http://127.0.0.1:${backendPort}/api/diagnostics`)
          .then((r) => r.json())
          .then((d) => d.schedule.consumers);
        if (consumers !== 0) throw new Error(`浏览器断开后 consumers=${consumers}（应归零）`);
        return { helloReceived: true, consumersAfterClose: consumers };
      }),
    );

    cases.push(
      await caseWrap(run, "trustproxy-not-touched-on-writeback", async () => {
        // K14：后端回写 backend.json（expectedIdentity 落章已发生）不触碰 trustProxy 段。
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        const entry = registry.backends.find((b) => b.backendId === connectionId);
        const configFile = join(entry.dataDir, "backend.json");
        const before = JSON.parse(readFileSync(configFile, "utf8"));
        if (!before.trustProxy?.proxyToken) throw new Error("trustProxy 段缺失");
        if (!before.auth?.expectedIdentity)
          throw new Error("expectedIdentity 未落章（回写路径未发生）");
        // 触发一次 auth/check（checkAuth 不回写）+ 重启后端（start 时 hub 轮换 token，属 hub 写路径）：
        // 这里只断言后端自身生命周期内 token 不被抹掉。
        const backendPort = entry.port;
        await fetch(`http://127.0.0.1:${backendPort}/api/auth/check`, { method: "POST" }).catch(
          () => {},
        );
        const after = JSON.parse(readFileSync(configFile, "utf8"));
        if (after.trustProxy?.proxyToken !== before.trustProxy.proxyToken)
          throw new Error("后端回写改动了 trustProxy 段（K14 违例）");
        // 诊断包不含 trustProxy（H4）。
        const diag = await fetch(`http://127.0.0.1:${backendPort}/api/diagnostics`).then((r) =>
          r.json(),
        );
        if (
          JSON.stringify(diag).includes("trustProxy") ||
          JSON.stringify(diag).includes(before.trustProxy.proxyToken)
        )
          throw new Error("诊断暴露 trustProxy/代理 token");
        run.addJson("trustproxy-preserved.json", {
          tokenLength: before.trustProxy.proxyToken.length,
        });
        return { preserved: true, diagnosticsClean: true };
      }),
    );

    cases.push(
      await caseWrap(run, "registry-atomic-under-concurrency", async () => {
        // registry 原子写：并发 start/重复登记后 backends.json 始终可解析且不撕裂。
        const concurrent = [];
        for (let i = 0; i < 12; i += 1)
          concurrent.push(
            hubApi(hubPort, "/api/hub/connections", {
              method: "POST",
              body: JSON.stringify({ origin: mock.baseUrl, slotTarget: cred }),
            }),
          );
        const results = await Promise.all(concurrent);
        // 重复登记幂等：ready 或 starting（不应 5xx）。
        for (const r of results)
          if (r.status >= 500) throw new Error(`并发登记 ${r.status}：${JSON.stringify(r.json)}`);
        const final = await waitForReady(hubPort, connectionId);
        if (final.json?.status !== "ready")
          throw new Error(`并发后未回到 ready：${final.json?.status}`);
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        if (!Array.isArray(registry.backends)) throw new Error("registry 撕裂");
        const duplicates = registry.backends.filter(
          (b, i) => registry.backends.findIndex((x) => x.dataDir === b.dataDir) !== i,
        );
        if (duplicates.length) throw new Error(`同 dataDir 重复条目 ×${duplicates.length}`);
        return { backends: registry.backends.length, duplicates: 0 };
      }),
    );

    cases.push(
      await caseWrap(run, "hub-crash-recovery", async () => {
        // A12a：hub 被杀 → 界面给出重启指引（转场壳 hub-down 态）；重启后回收端口、连接直接可见。
        const { context, page } = await openPage(
          browser,
          `http://127.0.0.1:${hubPort}/c/${connectionId}/`,
        );
        await page.waitForFunction(
          () =>
            document.body.dataset?.appReady === "1",
          null,
          { timeout: 20000 },
        );
        const killedPid = hub.pid;
        process.kill(killedPid);
        for (let i = 0; i < 100 && pidAlive(killedPid); i += 1)
          await new Promise((r) => setTimeout(r, 30));
        // hub 死后，已加载页面的轮询失败 → 界面进入 hub 未运行态（离线壳 fail 文案）。
        const offline = await page
          .waitForFunction(() => document.body.innerText.includes("hub 未运行"), null, {
            timeout: 15000,
          })
          .then(() => true)
          .catch(() => false);
        await context.close();
        // 重启 hub（同数据根、钉同一端口）：连接直接可见，无需重新登记。
        const hub2 = await startHub(dataRoot, { pinned: hubPort });
        hubs.push(hub2);
        if (hub2.port !== hubPort) throw new Error(`重启未回收端口：${hub2.port} ≠ ${hubPort}`);
        const list = await hubApi(hub2.port, "/api/hub/connections");
        const card = list.json.connections.find((c) => c.connectionId === connectionId);
        if (!card) throw new Error("重启后连接不可见");
        if (card.running !== true) throw new Error("重启后后端应仍在跑（hub 不拥有后端生命周期）");
        run.addJson("hub-crash.json", {
          killedPid,
          offlineGuidanceSeen: offline,
          recoveredPort: hub2.port,
        });
        if (!offline) throw new Error("未显示 hub 重启指引");
        return { offlineGuidanceSeen: offline, recoveredPort: hub2.port };
      }),
    );

    cases.push(
      await caseWrap(run, "stop-dual-form", async () => {
        // A14：带端口参数语义 = 只停该后端；无参 = 停 hub + 请求全部后端让位。
        // 带参形态的生成产物与 v1.2.0 行逐字节一致由 release 构建保证；这里直接跑源生成产物。
        const { spawnSync } = await import("node:child_process");
        const buildEnv = {
          ...process.env,
          GRAPH_RELEASE_DIR: join(PRODUCT_ROOT, "dist-release", "acceptance-hub"),
        };
        const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "release", "build.mjs")], {
          env: buildEnv,
          encoding: "utf8",
          timeout: 180000,
        });
        if (build.status !== 0)
          throw new Error(`release build 失败：${build.stderr?.slice(0, 400)}`);
        const pkgDir = join(
          PRODUCT_ROOT,
          "dist-release",
          "acceptance-hub",
          "wayfinder-graph-windows",
        );
        const stopCmd = readFileSync(join(pkgDir, "Stop-WayfinderGraph.cmd"), "utf8");
        const lines = stopCmd.split(/\r?\n/);
        // 带参形态：powershell 命令行与 v1.2.0 逐字节一致（冻结 case stop-only-owned 的语义载体）。
        const withPortLine = lines.find((line) => line.includes("已请求停止端口"));
        const v120Command =
          'powershell -NoProfile -Command "try { Invoke-RestMethod -Method Post -Uri http://127.0.0.1:%PORT%/api/backend/shutdown | Out-Null; Write-Host 已请求停止端口 %PORT% 的后端 } catch { Write-Host 停止失败：$_ }"';
        if (withPortLine !== v120Command)
          throw new Error(`带参停止命令与 v1.2.0 不一致：${(withPortLine ?? "").slice(0, 120)}`);
        // cmd 陷阱防护：`&` 右侧无条件执行，行内 `... & goto X` 会跳过另一分支；每个 goto 目标必须有标签。
        if (/&\s*goto/i.test(stopCmd))
          throw new Error("Stop cmd 含 `& goto` 行内分支（右侧无条件执行）");
        for (const match of stopCmd.matchAll(/goto\s+(\S+)/gi)) {
          if (!lines.includes(`:${match[1]}`))
            throw new Error(`goto 目标缺标签 :${match[1]}（找不到批处理标签会以错误退出）`);
        }
        if (!lines.includes('if "%PORT%"=="" goto STOP_ALL'))
          throw new Error("无参分支缺守卫跳转；无参形态未接 stop-all.ps1");
        const stopAllIndex = lines.indexOf(":STOP_ALL");
        if (
          stopAllIndex < 0 ||
          !lines.slice(stopAllIndex).some((line) => line.includes("stop-all.ps1"))
        )
          throw new Error("无参形态未接 stop-all.ps1");

        // 行为验证：两条连接（A 在跑、B 在跑）；带 A 端口跑 cmd → 只 A 停；无参 → hub+全部停。
        const registry = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        const running = registry.backends.filter((b) => pidAlive(b.pid));
        if (!running.length) throw new Error("没有在跑后端可测（前置用例失败？）");
        const victim = running[0];
        const survivor = running.find((b) => b.pid !== victim.pid);
        const withPort = spawnSync(
          "cmd.exe",
          ["/c", join(pkgDir, "Stop-WayfinderGraph.cmd"), String(victim.port)],
          { encoding: "utf8", timeout: 30000 },
        );
        for (let i = 0; i < 100 && pidAlive(victim.pid); i += 1)
          await new Promise((r) => setTimeout(r, 30));
        if (pidAlive(victim.pid)) throw new Error("带参未停止目标后端");
        if (survivor && !pidAlive(survivor.pid)) throw new Error("带参误停了其它后端");
        if (!hubs[hubs.length - 1] || pidAlive(hubs[hubs.length - 1].pid) === false)
          throw new Error("带参误停了 hub");
        // 无参：停 hub + 全部后端。
        const lastHub = hubs[hubs.length - 1];
        // 无参形态：cmd 是薄包装（powershell -File hub\stop-all.ps1）；隔离数据根经 -Root 传入。
        const noArg = spawnSync(
          "powershell",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(pkgDir, "hub", "stop-all.ps1"),
            "-Root",
            dataRoot,
          ],
          { encoding: "utf8", timeout: 60000 },
        );
        for (let i = 0; i < 150 && pidAlive(lastHub.pid); i += 1)
          await new Promise((r) => setTimeout(r, 40));
        if (pidAlive(lastHub.pid)) throw new Error("无参未停 hub");
        const after = JSON.parse(readFileSync(join(dataRoot, "backends.json"), "utf8"));
        for (const b of after.backends)
          if (pidAlive(b.pid)) throw new Error(`无参后仍有后端在跑：pid ${b.pid}`);
        if (noArg.status !== 0)
          throw new Error(
            `stop-all.ps1 退出码 ${noArg.status}：${(noArg.stderr ?? "").slice(0, 200)}`,
          );
        run.addJson("stop-dual.json", {
          withPort: (withPort.stdout ?? "").slice(0, 200),
          noArg: (noArg.stdout ?? "").slice(0, 400),
        });
        return { withPortOnlyVictim: true, noArgStoppedAll: true };
      }),
    );

    // 以下用例使用默认端口段；先停掉临时端口的 hub，避免干扰。
    await hub.stop().catch(() => {});
    const defaultPort = await firstFreeDefaultPort();

    cases.push(
      await caseWrap(run, "same-version-no-second-start", async () => {
        // A9：同版本 hub 在跑 → 第二个直接复用退出，不二启。
        const rootA = freshDir(rootDir, `${run.suite}-dup`);
        dataRoots.push(rootA);
        const hubA = await startHub(rootA, { pinned: defaultPort });
        hubs.push(hubA);
        const second = spawn(
          process.execPath,
          [HUB_ENTRY, "--data-root", rootA, "--port", String(defaultPort)],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        let out = "";
        second.stdout.on("data", (c) => (out += c.toString("utf8")));
        second.stderr.on("data", (c) => (out += c.toString("utf8")));
        const code = await new Promise((resolve) => second.on("close", resolve));
        if (code !== 0) throw new Error(`第二个 hub 退出码 ${code}：${out.slice(0, 300)}`);
        if (!/复用，不二启/.test(out)) throw new Error(`复用话术缺失：${out.slice(0, 300)}`);
        const health = await hubApi(defaultPort, "/api/hub/health");
        if (health.json.pid !== hubA.pid) throw new Error("健康 pid 变了（发生二启）");
        await hubA.stop();
      }),
    );

    cases.push(
      await caseWrap(run, "old-version-yield-reclaims-default-port", async () => {
        // AC-006/A9：旧版本 hub 让位 → 回收默认端口；外部占用才顺延（A10）。
        const rootB = freshDir(rootDir, `${run.suite}-yield`);
        dataRoots.push(rootB);
        const stub = await stubOldHub(defaultPort, "0.9.0");
        try {
          const hubNew = await startHub(rootB, { pinned: defaultPort });
          hubs.push(hubNew);
          if (stub.state.shutdownRequested < 1) throw new Error("未向旧版本 hub 发出让位请求");
          const health = await hubApi(defaultPort, "/api/hub/health");
          if (!health.json?.ok || health.json.pid === process.pid)
            throw new Error(`回收后 health 异常：${JSON.stringify(health.json)}`);
          const hubJson = JSON.parse(readFileSync(join(rootB, "runtime", "hub.json"), "utf8"));
          if (hubJson.port !== defaultPort) throw new Error(`hub.json 端口 ${hubJson.port} 未回收`);
          await hubNew.stop().catch(() => {});
        } finally {
          await new Promise(resolve => stub.server.close(resolve));
        }
        // 外部进程（非 hub）占用默认端口 → 顺延到下一个候选并写 hub.json。
        const rootC = freshDir(rootDir, `${run.suite}-defer`);
        dataRoots.push(rootC);
        const occupier = await rawTcpOccupier(defaultPort);
        try {
          const hubDeferred = await startHub(rootC); // 不钉端口：默认候选序列
          hubs.push(hubDeferred);
          if (hubDeferred.port === defaultPort) throw new Error("被外部占用却未顺延");
          if (
            hubDeferred.port < HUB_BASE_PORT ||
            hubDeferred.port > HUB_BASE_PORT + HUB_PORT_SPAN - 1
          )
            throw new Error(`顺延端口越界：${hubDeferred.port}`);
          const hubJson = JSON.parse(readFileSync(join(rootC, "runtime", "hub.json"), "utf8"));
          if (hubJson.port !== hubDeferred.port) throw new Error("hub.json 未记录实际端口");
          await hubDeferred.stop().catch(() => {});
        } finally {
          occupier.close();
        }
        return { reclaimed: defaultPort, deferred: true };
      }),
    );

    cases.push(
      await caseWrap(run, "launcher-default-zero-console", async () => {
        // AC-001 核心：双击（launcher 默认路径）→ hub 就绪交出首屏 URL，控制台零输入；hub 零上游。
        const rootD = freshDir(rootDir, `${run.suite}-launch`);
        dataRoots.push(rootD);
        const before = (await (await fetch(`${mock.baseUrl}/__control/requests`)).json()).counts;
        const child = spawn(process.execPath, [LAUNCHER, "--data-root", rootD, "--no-open"], {
          env: { ...process.env, GRAPH_HUB_PORT: "0" },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        let out = "";
        child.stdout.on("data", (c) => (out += c.toString("utf8")));
        child.stderr.on("data", (c) => (out += c.toString("utf8")));
        const handoff = await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`launcher 无交出行：${out.slice(0, 300)}`)),
            30000,
          );
          const poll = () => {
            const m = out.match(/入口就绪 → http:\/\/127\.0\.0\.1:(\d+)\//);
            if (m) {
              clearTimeout(timer);
              resolve({ port: Number(m[1]) });
              return;
            }
            if (child.exitCode != null) {
              clearTimeout(timer);
              reject(new Error(`launcher 退出 code=${child.exitCode}：${out.slice(0, 300)}`));
              return;
            }
            setTimeout(poll, 80);
          };
          poll();
        });
        const code = await new Promise((resolve) => child.on("close", resolve));
        if (code !== 0) throw new Error(`launcher 退出码 ${code}`);
        const health = await hubApi(handoff.port, "/api/hub/health");
        if (!health.json?.ok) throw new Error("hub health 不 ok");
        const { context: homeCtx, page: home } = await openPage(
          browser,
          `http://127.0.0.1:${handoff.port}/`,
        );
        const hasAdd = await home.locator("#originInput").count();
        if (!hasAdd) throw new Error("首屏无添加输入");
        await homeCtx.close();
        const after = (await (await fetch(`${mock.baseUrl}/__control/requests`)).json()).counts;
        const delta = Object.entries(after).reduce((s, [k, v]) => s + (v - (before[k] ?? 0)), 0);
        if (delta !== 0) throw new Error(`launcher+hub 期间上游请求 ${delta} 次（C4 违例）`);
        // 清理这个 launcher 起的 hub。
        await fetch(`http://127.0.0.1:${handoff.port}/api/hub/shutdown`, { method: "POST" }).catch(
          () => {},
        );
        run.addJson("launcher-default.json", { out: out.slice(0, 400) });
        return { hubPort: handoff.port, upstreamCalls: 0 };
      }),
    );
  } finally {
    await cleanupAll();
  }
  return { cases };
}
