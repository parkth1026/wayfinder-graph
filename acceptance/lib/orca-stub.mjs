#!/usr/bin/env node
// 受控 Orca 宿主命令桩：按 WF_ORCA_STATE 的标签页状态回答 tab/goto 调用，逐条记录到 WF_ORCA_LOG。
// plugin validate / inspect / list / --version 委托给真实 orca.exe（只读检查）；plugin install 只返回授权请求。
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const stateFile = process.env.WF_ORCA_STATE;
const logFile = process.env.WF_ORCA_LOG;
const realOrca = process.env.WF_REAL_ORCA;

// 宿主运行时串行处理命令：并发调用按到达顺序独占状态文件，避免桩自身丢失写入。
if (stateFile) {
  const lock = `${stateFile}.lock`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch {
      if (Date.now() > deadline) {
        process.stdout.write(JSON.stringify({ ok: false, error: { code: "stub_lock_timeout" } }) + "\n");
        process.exit(1);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  process.on("exit", () => rmSync(lock, { force: true }));
}

const state = stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { tabs: {} };
state.tabs ??= {};
state.counts ??= {};
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const command = args.filter((a) => !a.startsWith("--")).slice(0, 2).join(" ");
const key = args[0] === "goto" ? "goto" : command;
state.counts[key] = (state.counts[key] ?? 0) + 1;
if (logFile) appendFileSync(logFile, JSON.stringify({ key, args }) + "\n");

const worktreeOf = (raw) => String(raw ?? "").replace(/^path:/, "").toLowerCase();
const tabsOf = (wt) => (state.tabs[worktreeOf(wt)] ??= []);
const findTab = (pageId) => {
  for (const [wt, tabs] of Object.entries(state.tabs)) {
    const tab = tabs.find((t) => t.browserPageId === pageId);
    if (tab) return { wt, tab };
  }
  return null;
};
for (const m of state.mutations ?? []) {
  if (m.done || m.before !== key || m.nth !== state.counts[key]) continue;
  m.done = true;
  const hit = findTab(m.pageId);
  if (m.op === "setUrl" && hit) hit.tab.url = m.url;
  if (m.op === "close" && hit) state.tabs[hit.wt] = state.tabs[hit.wt].filter((t) => t !== hit.tab);
  if (m.op === "blur" && hit) hit.tab.active = false;
}
const save = () => stateFile && writeFileSync(stateFile, JSON.stringify(state, null, 2));
const out = (value) => {
  save();
  process.stdout.write(JSON.stringify(value) + "\n");
  process.exit(value.ok ? 0 : 1);
};
const delegate = () => {
  save();
  if (!realOrca || !existsSync(realOrca)) {
    process.stdout.write(JSON.stringify({ ok: false, error: { code: "no_real_orca" } }) + "\n");
    process.exit(1);
  }
  const result = spawnSync(realOrca, args, { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  process.stdout.write(result.stdout ?? "");
  process.exit(result.status ?? 1);
};

if (args[0] === "--version") delegate();
if (args[0] === "plugin") {
  // 已安装列表可由状态模拟（只读），其余只读命令委托真实 orca.exe。
  if (args[1] === "list" && state.installedPlugins) out({ ok: true, result: { plugins: state.installedPlugins.map((pluginKey) => ({ pluginKey })) } });
  if (["validate", "inspect", "list"].includes(args[1])) delegate();
  if (args[1] === "install") {
    // 授权请求由宿主计算并返回；测试只核对 setup 不自行拼接授权指令。
    const fingerprint = state.approvalFingerprint ?? "sha256:host-issued";
    out({ ok: false, error: { code: "plugin_approval_required", message: "approval required", approval: { fingerprint, command: `orca plugin install ${flag("--json") ?? ""} --approve ${fingerprint}`.trim() } } });
  }
  out({ ok: false, error: { code: "unsupported_in_stub" } });
}
if (state.garbage?.includes(key)) {
  save();
  process.stdout.write("<<not json>>\n");
  process.exit(1);
}
if (command === "tab list") {
  if (state.listFails) out({ ok: false, error: { code: "runtime_unavailable" } });
  out({ ok: true, result: { tabs: tabsOf(flag("--worktree")) } });
}
if (command === "tab current") {
  if (state.currentError) out({ ok: false, error: { code: state.currentError } });
  const hit = state.current ? findTab(state.current) : null;
  out({ ok: true, result: { tab: hit ? hit.tab : null } });
}
if (command === "tab create") {
  const tabs = tabsOf(flag("--worktree"));
  for (const t of tabs) t.active = false;
  state.nextId = (state.nextId ?? 100) + 1;
  const tab = { browserPageId: "page-" + state.nextId, url: flag("--url"), title: "Wayfinder", active: true, split: flag("--split") };
  tabs.push(tab);
  state.current = tab.browserPageId;
  out({ ok: true, result: { browserPageId: tab.browserPageId } });
}
if (command === "tab switch") {
  const hit = findTab(flag("--page"));
  if (!hit) out({ ok: false, error: { code: "browser_page_not_found" } });
  for (const t of state.tabs[hit.wt]) t.active = t === hit.tab;
  state.current = hit.tab.browserPageId;
  out({ ok: true, result: { browserPageId: hit.tab.browserPageId } });
}
if (key === "goto") {
  if (state.gotoUnsupported) out({ ok: false, error: { code: "invalid_argument", message: "unknown option '--expect-url'" } });
  const hit = findTab(flag("--page"));
  if (!hit || hit.wt !== worktreeOf(flag("--worktree"))) out({ ok: false, error: { code: "browser_page_not_found" } });
  if (hit.tab.url !== flag("--expect-url")) out({ ok: false, error: { code: "browser_expected_url_mismatch" } });
  hit.tab.history = [...(hit.tab.history ?? []), hit.tab.url];
  hit.tab.url = flag("--url");
  out({ ok: true, result: { url: hit.tab.url } });
}
out({ ok: false, error: { code: "unsupported_in_stub", message: args.join(" ") } });
