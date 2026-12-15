#!/usr/bin/env node
// verify-wayfinder-graph 控制入口：启动隔离沙箱、体检、驾驭浏览器、清理。
// 用法见 ../SKILL.md。只能从仓库内运行；所有路径都相对仓库根解析。
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..", "..", "..");
const RUNS = join(REPO, "data", "verify-wayfinder-graph");
const CURRENT = join(RUNS, "current.json");
const TMP = join(REPO, "data", "tmp");
const HELP = "node .agents/skills/verify-wayfinder-graph/scripts/wf-verify.mjs";

process.chdir(REPO);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item?.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[item.slice(2)] = true;
    else {
      out[item.slice(2)] = next;
      i += 1;
    }
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function waitExit(pid, ms) {
  const deadline = Date.now() + ms;
  while (alive(pid) && Date.now() < deadline) await sleep(100);
  return !alive(pid);
}

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function emit(value, code = 0) {
  console.log(JSON.stringify(value));
  process.exitCode = code;
}

function fail(error, extra = {}, code = 1) {
  throw Object.assign(new Error(error), { extra, exitCode: code });
}

function tail(path) {
  try {
    return readFileSync(path, "utf8").slice(-2000);
  } catch {
    return "";
  }
}

// --run <id> 读取该次运行的 instance.json；默认读取 current.json（最近一次成功启动）。
function readCurrent(args = {}) {
  const runId = args.run ?? (existsSync(CURRENT) && JSON.parse(readFileSync(CURRENT, "utf8")).runId);
  if (!runId || !/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(runId)) fail("missing or invalid run ID; run: " + HELP + " launch", {}, 2);
  const file = join(RUNS, runId, "instance.json");
  if (!existsSync(file)) fail("no verification instance; run: " + HELP + " launch" + (args.run ? "" : " (or pass --run <run-id>)"), {}, 2);
  const current = JSON.parse(readFileSync(file, "utf8"));
  if (current.runId !== runId || current.evidenceDir !== dirname(file) || realpathSync(file) !== file ||
      !Number.isSafeInteger(current.pid) || current.pid <= 0 || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(current.urls.hub) ||
      current.urls.upstream !== "isolated" || !current.urls.portfolio.startsWith(current.urls.hub) ||
      !current.urls.gitlab.startsWith(current.urls.hub)) fail("invalid sandbox record", { runId });
  const save = () => writeFileSync(file, JSON.stringify(current, null, 1), "utf8");
  return { current, save };
}

function ownedDataRoot(dir, current) {
  if (dirname(dir) !== TMP || !/^wf-review-[\w-]+$/.test(basename(dir))) return false;
  try {
    const { pid, port, startedAt } = JSON.parse(readFileSync(join(dir, "runtime", "hub.json"), "utf8"));
    return realpathSync(dir) === dir && pid === current.pid && current.urls.hub === `http://127.0.0.1:${port}/` &&
      (!current.hubStartedAt || startedAt === current.hubStartedAt);
  } catch {
    return false;
  }
}

// 沙箱把 hub 运行时写在 <dataRoot>/runtime/hub.json；用它证明该临时目录属于本实例的进程。
function findDataRoot(current) {
  if (current.dataRoot) return ownedDataRoot(current.dataRoot, current) ? current.dataRoot : null;
  if (!existsSync(TMP)) return null;
  for (const name of readdirSync(TMP)) {
    if (!name.startsWith("wf-review-")) continue;
    const dir = join(TMP, name);
    if (ownedDataRoot(dir, current)) return dir;
  }
  return null;
}

async function inspect(current) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  check("process-alive", alive(current.pid), `pid ${current.pid}`);
  // urls.github / urls.gitlab 带有 ?project=…；API 探测使用不带查询串的连接入口。
  const entries = { github: current.urls.portfolio, gitlab: current.urls.gitlab.split("?")[0] };
  const hub = current.urls.hub;
  const health = await request(hub + "api/hub/health").catch((error) => ({ status: 0, json: { error: error.message } }));
  check("hub-health-owned", health.status === 200 && health.json?.ok === true && health.json?.pid === current.pid, health.json);
  const expected = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version;
  check("product-version", health.json?.productVersion === expected, { expected, actual: health.json?.productVersion });
  current.productVersion = health.json?.productVersion;
  check("isolated-upstream", current.urls.upstream === "isolated" && current.urls.writes === (current.writes ? "isolated" : "disabled"), current.urls.writes);
  for (const [name, entry] of Object.entries(entries)) {
    const h = await request(entry + "api/health").catch((error) => ({ status: 0, json: { error: error.message } }));
    check(name + "-identity-verified", h.status === 200 && h.json?.ok === true && h.json?.identityVerified === true && h.json?.pid === current.pid, h.json);
  }
  const projects = await request(entries.github + "api/projects").catch((error) => ({ status: 0, json: { error: error.message } }));
  const ids = Array.isArray(projects.json?.projects) ? projects.json.projects.map((p) => String(p.id)) : [];
  check("github-projects-loaded", ids.join(",") === "1001,1002", ids.length ? ids : projects.json);
  const backend = await request(entries.github + "api/backend").catch((error) => ({ status: 0, json: { error: error.message } }));
  check("github-auth-ready", backend.status === 200 && backend.json?.auth?.status === "ready", backend.json?.auth ?? backend.json);
  const root = findDataRoot(current);
  check("data-root-owned", root !== null, root ?? "no data/tmp/wf-review-* belongs to this pid");
  if (root) {
    current.dataRoot = root;
    current.hubStartedAt = JSON.parse(readFileSync(join(root, "runtime", "hub.json"), "utf8")).startedAt;
  }
  if (current.browser) check("browser-owned", await ownsBrowser(current), current.browser.pid);
  return { ok: checks.every((c) => c.ok), checks };
}

async function ownsBrowser(current) {
  const { port, pid } = current.browser;
  if (!Number.isSafeInteger(port) || !Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) return false;
  const ping = await request(`http://127.0.0.1:${port}/ping`).catch(() => null);
  return ping?.json?.pid === pid && ping.json.runId === current.runId;
}

async function stopInstance(current) {
  const result = { ok: true, pid: current.pid, evidenceDir: current.evidenceDir };
  const hasRoot = current.dataRoot && existsSync(current.dataRoot);
  if ((hasRoot || alive(current.pid)) && (!hasRoot || !ownedDataRoot(current.dataRoot, current))) fail("cannot confirm sandbox ownership", { runId: current.runId });
  if (current.browser?.pid && alive(current.browser.pid)) {
    if (!await ownsBrowser(current)) fail("cannot confirm browser ownership", { runId: current.runId });
    await request(`http://127.0.0.1:${current.browser.port}/`, { method: "POST", body: JSON.stringify({ cmd: "close" }) }).catch(() => {});
    if (!await waitExit(current.browser.pid, 5000)) fail("browser did not exit", { runId: current.runId });
    result.browser = "closed";
  } else result.browser = "not-running";
  if (alive(current.pid)) {
    const health = await request(current.urls.hub + "api/hub/health").catch(() => null);
    if (health?.json?.pid !== current.pid) fail("cannot confirm hub ownership", { runId: current.runId });
    // Hub 在让位后直接退出，响应常被重置；以进程是否退出来判定。
    const shutdown = await request(current.urls.hub + "api/hub/shutdown", { method: "POST" }).catch(() => ({ status: 0 }));
    result.shutdown = shutdown.status === 200 ? "accepted" : shutdown.status ? "status-" + shutdown.status : "requested-no-response";
    if (!await waitExit(current.pid, 8000)) fail("sandbox did not exit", { runId: current.runId });
    result.sandbox = "exited";
  } else result.sandbox = "already-exited";
  if (hasRoot && existsSync(current.dataRoot)) {
    if (!ownedDataRoot(current.dataRoot, current)) fail("sandbox directory ownership changed");
    rmSync(current.dataRoot, { recursive: true, force: true });
    result.removedDataRoot = relative(REPO, current.dataRoot);
  }
  if (existsSync(CURRENT) && JSON.parse(readFileSync(CURRENT, "utf8")).runId === current.runId) rmSync(CURRENT);
  return result;
}

function safePath(base, rel) {
  const path = resolve(base, rel);
  if (path !== base && !path.startsWith(base + sep)) throw new Error("path escapes the evidence directory: " + rel);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

async function browserCommand(browser, page, context, errors, evidenceDir, a) {
  const cmd = String(a.cmd ?? "");
  const timeout = Number(a.timeout ?? 6000);
  const nth = a.nth == null ? undefined : Number(a.nth);
  const locate = () => {
    if (a.sel) {
      const locator = page.locator(String(a.sel));
      return nth == null ? locator : locator.nth(nth);
    }
    if (a.role) {
      return page.getByRole(String(a.role), { name: a.name == null ? undefined : String(a.name), exact: !a.partial }).nth(nth ?? 0);
    }
    throw new Error("give --sel <css> or --role <role> [--name <name>]");
  };
  switch (cmd) {
    case "goto": {
      await page.goto(String(a.url ?? ""), { waitUntil: "domcontentloaded", timeout });
      await page.waitForSelector("body[data-app-ready='1'], body[data-hub-shell='1']", { timeout });
      return { url: page.url(), title: await page.title() };
    }
    case "url":
      return { url: page.url() };
    case "reload": {
      await page.reload({ waitUntil: "domcontentloaded", timeout });
      await page.waitForSelector("body[data-app-ready='1'], body[data-hub-shell='1']", { timeout });
      return { url: page.url(), title: await page.title() };
    }
    // 回到基线：页面在 pagehide 时会把工作区状态写回 localStorage，所以先离开页面，再按源清空存储，最后重新打开。
    case "reset": {
      const target = a.url ? String(a.url) : page.url();
      const origin = new URL(target).origin;
      await page.goto("about:blank");
      const client = await context.newCDPSession(page);
      await client.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
      await client.detach();
      await page.goto(target, { waitUntil: "domcontentloaded", timeout });
      await page.waitForSelector("body[data-app-ready='1'], body[data-hub-shell='1']", { timeout });
      return { url: page.url(), title: await page.title() };
    }
    case "click":
      await locate().click({ timeout });
      return { clicked: true };
    case "fill":
      if (a.value == null) throw new Error("fill needs --value");
      await locate().fill(String(a.value), { timeout });
      return { filled: String(a.value) };
    case "select":
      if (a.value == null) throw new Error("select needs --value");
      await locate().selectOption(String(a.value), { timeout });
      return { selected: String(a.value) };
    case "press": {
      const key = String(a.key ?? "");
      if (a.sel || a.role) await locate().press(key, { timeout });
      else await page.keyboard.press(key);
      return { pressed: key };
    }
    case "wait": {
      if (a.expr) {
        const expr = String(a.expr);
        await page.waitForFunction(expr, null, { timeout });
        return { value: await page.evaluate(expr) };
      }
      const locator = a.text ? locate().filter({ hasText: new RegExp(String(a.text)) }) : locate();
      const state = String(a.state ?? "visible");
      await locator.first().waitFor({ state, timeout });
      return { count: await locator.count(), state };
    }
    case "count":
      return { count: await locate().count() };
    case "text": {
      if (a.all) {
        const all = locate();
        const texts = [];
        for (let i = 0; i < await all.count(); i += 1) texts.push((await all.nth(i).innerText()).trim());
        return { texts };
      }
      return { text: (await locate().innerText({ timeout })).trim() };
    }
    case "attr":
      if (!a.attr) throw new Error("attr needs --attr <name>");
      return { value: await locate().getAttribute(String(a.attr), { timeout }) };
    case "input":
      return { value: await locate().inputValue({ timeout }) };
    case "read":
      return { value: await page.evaluate(String(a.expr ?? "")) };
    case "snapshot": {
      const path = safePath(evidenceDir, String(a.path ?? "snapshot.aria.yml"));
      const text = await page.locator(":root").ariaSnapshot();
      writeFileSync(path, text, "utf8");
      return { path: relative(REPO, path), bytes: statSync(path).size };
    }
    case "screenshot": {
      const path = safePath(evidenceDir, String(a.path ?? "screenshot.png"));
      await page.screenshot({ path, fullPage: Boolean(a["full-page"]) });
      return { path: relative(REPO, path), bytes: statSync(path).size };
    }
    case "viewport":
      await page.setViewportSize({ width: Number(a.width), height: Number(a.height) });
      return { width: Number(a.width), height: Number(a.height) };
    case "errors": {
      const snapshot = { pageErrors: [...errors.page], consoleErrors: [...errors.console] };
      if (a.clear) {
        errors.page.length = 0;
        errors.console.length = 0;
      }
      return snapshot;
    }
    case "close":
      await browser.close();
      return { closed: true };
    default:
      throw new Error("unknown browser command: " + cmd);
  }
}

// 浏览器会话服务：一个常驻 Chromium，控制端点只监听回环端口；端口与 pid 写入 browser.json。
async function browserServer(evidenceDir, viewport, hub) {
  const { launchBrowser } = await import("../../../../acceptance/lib/browser.mjs");
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport,
    serviceWorkers: "block",
    permissions: ["clipboard-read", "clipboard-write"],
    deviceScaleFactor: 1,
  });
  // 无头 Chromium 的剪贴板不稳定：沿用 acceptance/v5-reader.mjs 的做法，记录页面真实写入的文本。
  await context.addInitScript(() => {
    const clipboard = navigator.clipboard;
    const write = clipboard?.writeText?.bind(clipboard);
    if (write) clipboard.writeText = async (text) => ((window.__copied = String(text)), write(text));
  });
  await context.route("**/*", route => route.request().url().startsWith(hub) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = { page: [], console: [] };
  page.on("pageerror", (error) => errors.page.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.console.push(message.text());
  });
  let chain = Promise.resolve();
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const call = async () => {
        if (req.url === "/ping") return { pong: true, pid: process.pid, runId: basename(evidenceDir) };
        if (req.method !== "POST" || req.headers.origin) throw new Error("use the local verification helper");
        const out = await browserCommand(browser, page, context, errors, evidenceDir, JSON.parse(body || "{}"));
        if (out.closed) res.once("finish", () => server.close());
        return out;
      };
      chain = chain.then(call, call).then(
        (out) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, ...out }));
        },
        (error) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
        },
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  writeFileSync(join(evidenceDir, "browser.json"), JSON.stringify({ port: server.address().port, pid: process.pid }));
}

async function browserCall(target, body) {
  const response = await fetch(`http://127.0.0.1:${target.port}/`, {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  return response.json();
}

async function launch(args) {
  if (rest.length && (rest.length !== 1 || rest[0] !== "--test-writes")) fail("usage: " + HELP + " launch [--test-writes]", {}, 2);
  if (existsSync(CURRENT)) {
    const stale = JSON.parse(readFileSync(CURRENT, "utf8"));
    return fail("instance already registered; check ownership before stopping it", { runId: stale.runId });
  }
  if (process.env.WAYFINDER_CLI_READS === "1") return fail("WAYFINDER_CLI_READS=1 is set; the sandbox only uses local mock platforms. Unset it.");
  if (!existsSync(join(REPO, "web", "app.js"))) return fail("missing web/app.js; run: npm run build:web");
  if (!existsSync(join(REPO, "node_modules", "playwright", "package.json"))) return fail("missing node_modules/playwright; run: npm ci");
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("") + "-" + [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join("");
  const runId = stamp + "-" + randomBytes(2).toString("hex");
  const evidenceDir = join(RUNS, runId);
  mkdirSync(RUNS, { recursive: true });
  mkdirSync(evidenceDir);
  const logPath = join(evidenceDir, "server.log");
  const fd = openSync(logPath, "a");
  const writes = Boolean(args["test-writes"]);
  const child = spawn(process.execPath, [join("scripts", "review-product.mjs"), ...(writes ? ["--test-writes"] : [])], {
    cwd: REPO,
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  child.unref();
  let urls = null;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && child.exitCode == null && !child.signalCode) {
    const line = readFileSync(logPath, "utf8").split(/\r?\n/).find((l) => l.startsWith("{\"portfolio\""));
    if (line?.endsWith("}")) {
      urls = JSON.parse(line);
      break;
    }
    await sleep(200);
  }
  if (!urls) {
    if (child.exitCode == null && !child.signalCode) child.kill();
    return fail("sandbox exited or did not report URLs in 90 s", { log: tail(logPath), evidenceDir });
  }
  const current = { runId, startedAt: new Date().toISOString(), pid: child.pid, writes, evidenceDir, urls, dataRoot: null, productVersion: null, browser: null };
  let report;
  try {
    report = await inspect(current);
    writeFileSync(join(evidenceDir, "instance.json"), JSON.stringify(current, null, 1), "utf8");
    if (!report.ok) throw new Error("sandbox is up but not usable");
    writeFileSync(CURRENT, JSON.stringify({ runId }), { flag: "wx" });
  } catch (error) {
    if (child.exitCode == null && !child.signalCode) child.kill();
    await waitExit(child.pid, 5000);
    if (!alive(child.pid) && current.dataRoot) await stopInstance(current);
    return fail(error.message, { report, log: tail(logPath), evidenceDir });
  }
  emit({ ok: true, ...current, report });
}

async function browserStart(current, args, save) {
  if (current.browser && alive(current.browser.pid)) {
    if (!await ownsBrowser(current)) fail("cannot confirm browser ownership");
    return { ok: true, alreadyRunning: true, browser: current.browser };
  }
  const viewport = { width: Number(args.width ?? 760), height: Number(args.height ?? 850) };
  const logPath = join(current.evidenceDir, "browser.log");
  const fd = openSync(logPath, "a");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "_browser-server", current.evidenceDir, JSON.stringify(viewport), current.urls.hub], {
    cwd: REPO,
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  child.unref();
  const statePath = join(current.evidenceDir, "browser.json");
  const deadline = Date.now() + 30000;
  let state = null;
  while (Date.now() < deadline && child.exitCode == null && !child.signalCode) {
    if (existsSync(statePath)) {
      try {
        state = JSON.parse(readFileSync(statePath, "utf8"));
        if (state.pid === child.pid) break;
      } catch {
        state = null;
      }
    }
    await sleep(150);
  }
  current.browser = state;
  if (state?.pid !== child.pid || !await ownsBrowser(current)) {
    if (child.exitCode == null && !child.signalCode) child.kill();
    return fail("browser session did not start; see browser.log", { log: tail(logPath) });
  }
  try {
    save();
  } catch (error) {
    await browserCall(state, { cmd: "close" }).catch(() => child.kill());
    throw error;
  }
  return { ok: true, browser: current.browser, viewport };
}

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);

async function main() {
  if ((command === "stop" || command === "browser") && !args.run) fail("pass --run <run-id> from your launch", {}, 2);
  if (command === "_browser-server") {
    await browserServer(rest[0], JSON.parse(rest[1]), rest[2]);
  } else if (command === "launch") {
    await launch(args);
  } else if (command === "doctor") {
    const { current } = readCurrent(args);
    const report = await inspect(current);
    emit({ ok: report.ok, runId: current.runId, pid: current.pid, writes: current.writes, productVersion: current.productVersion, urls: current.urls, evidenceDir: current.evidenceDir, browser: current.browser, ...report }, report.ok ? 0 : 1);
  } else if (command === "stop") {
    emit(await stopInstance(readCurrent(args).current));
  } else if (command === "browser") {
    const { current, save } = readCurrent(args);
    const [name] = rest;
    if (!alive(current.pid) || !findDataRoot(current)) fail("sandbox is gone or not owned by this run");
    if (args.url && !String(args.url).startsWith(current.urls.hub)) fail("only this run's hub URL is allowed");
    if (name === "start") emit(await browserStart(current, args, save));
    else if (!current.browser) fail("no browser session; run: " + HELP + " browser start", {}, 2);
    else if (!await ownsBrowser(current)) fail("browser session is gone or not owned by this run", {}, 2);
    else {
      const result = await browserCall(current.browser, { ...args, cmd: name });
      if (name === "close" && result.closed) {
        if (!await waitExit(current.browser.pid, 5000)) fail("browser did not exit");
        current.browser = null;
        save();
      }
      emit(result, result.ok ? 0 : 1);
    }
  } else {
    fail(`usage: ${HELP} <launch [--test-writes] | doctor [--run <id>] | stop --run <id> | browser <cmd> --run <id> ...>`, {}, 2);
  }
}

try {
  await main();
} catch (error) {
  emit({ ok: false, error: error.message, ...error.extra }, error.exitCode ?? 1);
}
