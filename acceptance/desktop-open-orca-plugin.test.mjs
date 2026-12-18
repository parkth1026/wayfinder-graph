// AC-004：Orca 薄插件。本机 orca.exe validate / inspect 验证实际插件与权限；受控宿主运行 worker 与正式 CLI，
// 断言状态栏、三条命令、零默认快捷键、目标提示、原位接管、复用、右分栏、另开与双击合并。
// setup orca 两向只读并经 PowerShell 解析器校验；授权请求与内容变化由桩与本机 inspect 复现。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  GH_IID,
  GL_IID,
  ORCA_STUB,
  REAL_ORCA,
  ROOT,
  STANDARD_SPEC,
  cleanEnv,
  makeRepo,
  orcaStub,
  removeDir,
  runCli,
  saveEvidence,
  startWorld,
  tmpDir,
} from "./lib/desktop-open.mjs";
import { createWayfinderPlugin, locateCli } from "../integrations/orca-wayfinder/worker.ts";

const PLUGIN_DIR = join(ROOT, "integrations", "orca-wayfinder");
const MANIFEST = JSON.parse(readFileSync(join(PLUGIN_DIR, "orca-plugin.json"), "utf8"));
const COMMAND_IDS = ["wayfinder.openSmart", "wayfinder.openWorkspace", "wayfinder.openCurrent"];
const READ_ONLY_ORCA = new Set(["--version", "plugin validate", "plugin inspect", "plugin list"]);
const evidence = { checks: [] };

function realOrca(args) {
  const r = spawnSync(REAL_ORCA, args, { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, json: JSON.parse(r.stdout) };
}

/** PowerShell 语言解析器校验命令文本：返回解析错误与首条命令的元素。 */
function psParse(text) {
  const script = `$e=$null;$t=$null;$ast=[System.Management.Automation.Language.Parser]::ParseInput($env:WF_PS_TEXT,[ref]$t,[ref]$e);` +
    `$cmd=$ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst]},$true)|Select-Object -First 1;` +
    `[pscustomobject]@{errors=@($e|ForEach-Object{$_.Message});invocation=[string]$cmd.InvocationOperator;elements=@($cmd.CommandElements|ForEach-Object{if($_ -is [System.Management.Automation.Language.StringConstantExpressionAst]){$_.Value}else{$_.Extent.Text}})}|ConvertTo-Json -Compress`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, WF_PS_TEXT: text },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

describe("实际插件：本机 Orca validate / inspect", () => {
  test("插件校验通过：trusted-worker、仅 workspace:read、三条命令、状态栏、零默认快捷键", () => {
    assert.ok(existsSync(REAL_ORCA), `本机未安装 Orca：${REAL_ORCA}`);
    for (const verb of ["validate", "inspect"]) {
      const r = realOrca(["plugin", verb, PLUGIN_DIR, "--json"]);
      assert.equal(r.status, 0, `${verb} 退出码`);
      assert.equal(r.json.ok, true);
      assert.equal(r.json.result.valid, true);
      assert.deepEqual(r.json.result.errors, []);
      const plugin = r.json.result.plugin;
      assert.equal(plugin.pluginKey, "local.wayfinder-orca");
      assert.equal(plugin.needsApproval, true, "安装须经宿主授权");
      assert.equal(plugin.grants.execution, "trusted-worker");
      assert.deepEqual(plugin.grants.capabilities.map((c) => c.kind), ["workspace:read"]);
      const contributions = plugin.grants.contributions;
      assert.deepEqual(
        contributions.filter((c) => c.kind === "commands").map((c) => c.name),
        MANIFEST.contributes.commands.map((c) => c.title),
      );
      assert.deepEqual(contributions.filter((c) => c.kind === "statusBarItems").map((c) => c.name), ["✦ Wayfinder"]);
      assert.equal(contributions.filter((c) => /key/i.test(c.kind)).length, 0, "不得贡献快捷键");
      evidence.checks.push({ verb, pluginKey: plugin.pluginKey, contributions });
    }
    assert.deepEqual(MANIFEST.contributes.keybindings, [], "清单零默认快捷键");
    assert.deepEqual(MANIFEST.contributes.commands.map((c) => c.id), COMMAND_IDS);
    assert.equal(MANIFEST.contributes.statusBarItems[0].command, "wayfinder.openSmart");
  });
});

describe("受控宿主：worker + 正式 CLI + Orca 桩", () => {
  let la;
  let world;
  let repo;
  let stub;
  let env;
  let plugin;
  let host;

  const ghIssue = () => world.issueUrl("github", "octo-org/hello-world", GH_IID);
  const glIssue = () => world.issueUrl("gitlab", "team/sub/app", GL_IID);
  const hubOrigin = () => `http://127.0.0.1:${world.hubPort()}`;
  const deliveries = () => stub.calls().filter((c) => c.key === "goto" || c.key === "tab create");
  const statusTexts = () => host.calls.filter((c) => c.method === "statusBar.update").map((c) => c.params.text);

  function fakeHost(workspacePath) {
    const h = {
      calls: [],
      commands: new Map(),
      events: new Map(),
      api: null,
    };
    h.api = {
      commands: { register: (id, handler) => h.commands.set(id, handler) },
      events: { on: (name, handler) => h.events.set(name, handler) },
      host: {
        call: async (method, params) => {
          h.calls.push({ method, params });
          if (method === "workspace.readContext") return { workspaceId: "ws-1" };
          if (method === "workspace.list") return { workspaces: [{ id: "ws-1", path: workspacePath, hostId: "local" }] };
          return {};
        },
      },
      log: () => {},
    };
    return h;
  }

  before(async () => {
    // 插件不传数据根：CLI 使用 LOCALAPPDATA 下的默认数据根，世界建在同一位置。
    la = tmpDir("wf-orca-la-");
    world = await startWorld(STANDARD_SPEC, { dataRoot: join(la, "AES", "wayfinder-graph") });
    repo = makeRepo(tmpDir("wf-orca-repo-"), { origin: world.remoteUrl("github", "octo-org/hello-world") });
    stub = orcaStub(tmpDir("wf-orca-stub-"));
    env = cleanEnv({ ...stub.env }, la);
    host = fakeHost(repo);
    plugin = createWayfinderPlugin(host.api, { pluginDir: PLUGIN_DIR, env });
  });
  after(async () => {
    saveEvidence("orca-plugin.json", evidence);
    await world?.close();
    removeDir(repo);
    removeDir(la);
    if (stub) removeDir(stub.dir);
  });

  test("激活：状态栏初始文本，注册且只注册三条命令，只调用声明内的宿主能力", async () => {
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([...host.commands.keys()], COMMAND_IDS);
    assert.deepEqual([...host.events.keys()], ["workspace.changed"]);
    assert.deepEqual(host.calls[0], { method: "statusBar.update", params: { id: "wayfinder", text: "✦ Wayfinder", tone: "neutral", icon: "star" } });
  });

  test("原位接管：激活平台页进入目标事项，导航带工作树、页面与完整原地址保护，状态栏提示目标", async () => {
    stub.setTabs(repo, [
      { browserPageId: "page-1", url: ghIssue(), title: "issue", active: true },
      { browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: false },
    ]);
    stub.clearCalls();
    host.calls.length = 0;
    const result = await host.commands.get("wayfinder.openSmart")();
    assert.equal(result, `已打开 #${GH_IID}`);
    const tabs = stub.tabs(repo);
    const page1 = tabs.find((t) => t.browserPageId === "page-1");
    assert.equal(page1.url, `${hubOrigin()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph&issue=${GH_IID}`);
    assert.deepEqual(page1.history, [ghIssue()], "原页进入历史，可后退");
    assert.equal(tabs.find((t) => t.browserPageId === "page-2").url, "https://example.com/notes");
    const goto = deliveries();
    assert.equal(goto.length, 1);
    const args = goto[0].args;
    const flag = (name) => args[args.indexOf(name) + 1];
    assert.equal(flag("--page"), "page-1");
    assert.equal(flag("--expect-url"), ghIssue());
    assert.equal(flag("--worktree").toLowerCase(), `path:${repo}`.toLowerCase());
    assert.deepEqual(statusTexts(), ["✦ Wayfinder · 正在打开…", `✦ Wayfinder · #${GH_IID}`]);
    const final = host.calls.filter((c) => c.method === "statusBar.update").at(-1).params;
    assert.equal(final.tone, "success");
    assert.equal(final.tooltip, "octo-org/hello-world");
    evidence.checks.push({ case: "takeover", calls: stub.calls().map((c) => c.args) });
  });

  test("复用：工作区项目复用本工作树已有的 Wayfinder 页并切换焦点，不碰其他页", async () => {
    const wfUrl = stub.tabs(repo).find((t) => t.browserPageId === "page-1").url;
    stub.setTabs(repo, [
      { browserPageId: "page-1", url: wfUrl, title: "Wayfinder", active: false },
      { browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: true },
    ]);
    stub.clearCalls();
    host.calls.length = 0;
    const result = await host.commands.get("wayfinder.openWorkspace")();
    assert.equal(result, "已打开 当前项目 · hello-world");
    const tabs = stub.tabs(repo);
    assert.equal(tabs.length, 2, "不新建标签页");
    const page1 = tabs.find((t) => t.browserPageId === "page-1");
    assert.equal(page1.url, `${hubOrigin()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph`);
    assert.equal(page1.active, true);
    assert.equal(tabs.find((t) => t.browserPageId === "page-2").url, "https://example.com/notes");
    const keys = stub.calls().map((c) => c.key);
    assert.ok(keys.includes("tab switch"), "须切换焦点");
    assert.equal(deliveries().length, 1);
    assert.equal(deliveries()[0].args[deliveries()[0].args.indexOf("--expect-url") + 1], wfUrl);
  });

  test("右分栏：确定无平台页且无 Wayfinder 页时，在右分栏新建项目星图，保留当前页", async () => {
    stub.setTabs(repo, [{ browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: true }]);
    stub.clearCalls();
    const result = await host.commands.get("wayfinder.openSmart")();
    assert.equal(result, "已打开 当前项目 · hello-world");
    const tabs = stub.tabs(repo);
    assert.equal(tabs.length, 2);
    const created = tabs.find((t) => t.browserPageId !== "page-2");
    assert.equal(created.split, "right");
    assert.equal(created.url, `${hubOrigin()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph`);
    assert.equal(tabs.find((t) => t.browserPageId === "page-2").url, "https://example.com/notes");
    assert.deepEqual(deliveries().map((c) => c.key), ["tab create"]);
  });

  test("仅接管命令：非平台页提示并停止，不导航", async () => {
    stub.setTabs(repo, [{ browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: true }]);
    stub.clearCalls();
    host.calls.length = 0;
    const result = await host.commands.get("wayfinder.openCurrent")();
    assert.match(result, /\[ORCA_CLI_FAILED\] 当前没有可接管的平台页/);
    assert.equal(deliveries().length, 0);
    assert.equal(stub.tabs(repo)[0].url, "https://example.com/notes");
    const final = host.calls.filter((c) => c.method === "statusBar.update").at(-1).params;
    assert.equal(final.text, "✦ Wayfinder");
    assert.equal(final.tone, "danger");
    assert.ok(host.calls.some((c) => c.method === "notifications.show" && /当前没有可接管的平台页/.test(c.params.body)));
  });

  test("页面无法确认：显示「选择打开目标」，不覆盖原页；再次点击在新标签页另开原目标", async () => {
    stub.setTabs(repo, [{ browserPageId: "page-9", url: glIssue(), title: "gl", active: true }], null);
    stub.clearCalls();
    host.calls.length = 0;
    const first = await host.commands.get("wayfinder.openSmart")();
    assert.match(first, /无法确认当前页面/);
    assert.equal(deliveries().length, 0, "不确定时不得导航");
    assert.equal(plugin.choice?.candidate, glIssue().replace(/#.*$/, ""));
    assert.equal(statusTexts().at(-1), "✦ Wayfinder · 选择打开目标");
    const note = host.calls.find((c) => c.method === "notifications.show");
    assert.equal(note.params.title, "Wayfinder：选择打开目标");
    assert.ok(note.params.body.includes(plugin.choice.candidate));
    stub.clearCalls();
    const second = await host.commands.get("wayfinder.openSmart")();
    assert.equal(second, `已打开 #${GL_IID}`);
    const tabs = stub.tabs(repo);
    assert.equal(tabs.find((t) => t.browserPageId === "page-9").url, glIssue(), "原页保持不变");
    const created = tabs.find((t) => t.browserPageId !== "page-9");
    assert.equal(created.url, `${hubOrigin()}/c/${world.ids["gl-alice"]}/?project=2390&view=graph&issue=${GL_IID}`);
    assert.deepEqual(deliveries().map((c) => c.key), ["tab create"]);
    assert.equal(plugin.choice, null);
  });

  test("另开：--new-tab 绕过接管与复用，新建标签页，已有页不变", async () => {
    const wf = `${hubOrigin()}/c/${world.ids["gh-alice"]}/?project=3001&view=graph`;
    stub.setTabs(repo, [
      { browserPageId: "page-1", url: ghIssue(), title: "issue", active: true },
      { browserPageId: "page-3", url: wf, title: "Wayfinder", active: false },
    ]);
    stub.clearCalls();
    const run = await runCli(["open", ghIssue(), "--new-tab", "--cwd", repo, "--target", "orca", "--json"], { env });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.delivery.action, "created-orca-tab");
    const tabs = stub.tabs(repo);
    assert.equal(tabs.length, 3);
    assert.equal(tabs.find((t) => t.browserPageId === "page-1").url, ghIssue());
    assert.equal(tabs.find((t) => t.browserPageId === "page-3").url, wf);
    assert.equal(tabs.find((t) => t.browserPageId === run.json.delivery.browserPageId).url, run.json.destinationUrl);
    assert.deepEqual(deliveries().map((c) => c.key), ["tab create"]);
  });

  test("双击合并：同一工作树同一意图进行中只运行一次 CLI，状态栏显示「正在打开…」", async () => {
    stub.setTabs(repo, [{ browserPageId: "page-2", url: "https://example.com/notes", title: "notes", active: true }]);
    stub.clearCalls();
    host.calls.length = 0;
    const handler = host.commands.get("wayfinder.openWorkspace");
    const [a, b] = await Promise.all([handler(), handler()]);
    assert.equal(a, b);
    assert.equal(a, "已打开 当前项目 · hello-world");
    assert.equal(deliveries().length, 1, "只交付一次");
    assert.equal(stub.tabs(repo).length, 2);
    assert.equal(stub.calls().filter((c) => c.key === "tab list").length, 1, "只运行一次 CLI");
    assert.equal(statusTexts().filter((t) => t === "✦ Wayfinder · 正在打开…").length, 1);
    const methods = new Set(host.calls.map((c) => c.method));
    for (const m of methods) assert.ok(["statusBar.update", "notifications.show", "workspace.readContext", "workspace.list"].includes(m), m);
  });

  test("定位可信 CLI：只认插件所在发行包或已核对的发行包入口，不执行工作区内同名程序", async () => {
    assert.deepEqual(locateCli(PLUGIN_DIR, {}).entry, join(ROOT, "launcher", "wayfinder.ts"));
    const loose = tmpDir("wf-orca-loose-");
    try {
      const pluginCopy = join(loose, "plugins", "wayfinder");
      cpSync(PLUGIN_DIR, pluginCopy, { recursive: true });
      mkdirSync(join(repo, "launcher"), { recursive: true });
      writeFileSync(join(repo, "launcher", "wayfinder.ts"), "throw new Error('workspace binary');\n");
      assert.equal(locateCli(pluginCopy, { WAYFINDER_CLI: join(repo, "launcher", "wayfinder.ts") }), null, "工作区同名程序不得被采用");
      assert.equal(locateCli(pluginCopy, { WAYFINDER_CLI: join(ROOT, "launcher", "wayfinder.ts") })?.entry, join(ROOT, "launcher", "wayfinder.ts"));
      const lost = fakeHost(repo);
      createWayfinderPlugin(lost.api, { pluginDir: pluginCopy, env: { ...env, WAYFINDER_CLI: join(repo, "launcher", "wayfinder.ts") } });
      const result = await lost.commands.get("wayfinder.openWorkspace")();
      assert.match(result, /wayfinder setup orca/);
      const final = lost.calls.filter((c) => c.method === "statusBar.update").at(-1).params;
      assert.equal(final.tone, "warning");
      assert.equal(final.tooltip, "未找到 Wayfinder 命令行");
    } finally {
      removeDir(join(repo, "launcher"));
      removeDir(loose);
    }
  });
});

describe("setup orca：两向只读指引、PowerShell 可解析、授权由宿主签发", () => {
  let stubDir;
  let stub;
  let env;
  const setup = (args) => runCli(["setup", "orca", ...args], { env });

  before(() => {
    stubDir = tmpDir("wf-orca-setup-");
    stub = orcaStub(stubDir, { approvalFingerprint: "sha256:host-issued-1" });
    env = cleanEnv({ ...stub.env });
  });
  after(() => removeDir(stubDir));

  test("安装与卸载指引：只调用只读命令，命令文本经 PowerShell 解析无错误", () => {
    return (async () => {
      for (const [mode, installed] of [["install", false], ["install", true], ["uninstall", false], ["uninstall", true]]) {
        stub.set({ ...stub.state(), installedPlugins: installed ? ["local.wayfinder-orca"] : [] });
        stub.clearCalls();
        const extra = mode === "uninstall" ? ["--uninstall"] : [];
        const json = await setup([...extra, "--json"]);
        assert.equal(json.code, 0, json.stderr);
        const out = json.json;
        assert.equal(out.ok, true);
        assert.equal(out.mode, `${mode}-guide`);
        assert.equal(out.pluginId, "local.wayfinder-orca");
        assert.equal(out.pluginDir, PLUGIN_DIR);
        assert.equal(out.validated, true);
        assert.deepEqual(out.capabilities, ["workspace:read"]);
        assert.equal(out.approveCommand, null, "授权命令只能由宿主签发");
        const text = await setup(extra);
        assert.equal(text.code, 0, text.stderr);
        assert.match(text.stdout, /trusted-worker/);
        for (const call of stub.calls()) {
          const name = call.args[0] === "--version" ? "--version" : call.args.slice(0, 2).join(" ");
          assert.ok(READ_ONLY_ORCA.has(name), `setup 调用了非只读命令：${call.args.join(" ")}`);
        }
        assert.equal(out.installed, installed);
        const commands = mode === "install" ? [out.installCommand, out.uninstallCommand] : [out.uninstallCommand];
        if (mode === "uninstall") {
          assert.equal(out.installCommand, null);
          if (!installed) assert.match(text.stdout, /当前未安装该插件，无须移除/);
        } else assert.match(text.stdout, installed ? /已安装/ : /尚未安装/);
        for (const command of commands) {
          if (mode === "install" || installed) assert.ok(text.stdout.includes(command), "文本与 JSON 输出同一命令");
          const parsed = psParse(command);
          assert.deepEqual(parsed.errors, [], command);
          assert.equal(parsed.invocation, "Ampersand");
          assert.equal(parsed.elements[0], ORCA_STUB);
          if (command === out.installCommand) assert.deepEqual(parsed.elements.slice(1), ["plugin", "install", PLUGIN_DIR, "--json"]);
          else assert.deepEqual(parsed.elements.slice(1), ["plugin", "uninstall", "local.wayfinder-orca"]);
        }
        evidence.checks.push({ case: `setup-${mode}-${installed ? "installed" : "absent"}`, out, orcaCalls: stub.calls().map((c) => c.args) });
      }
    })();
  });

  test("授权请求与内容变化：宿主随内容签发新指纹，setup 不用文件哈希拼授权指令", async () => {
    const install = (fingerprint) => {
      stub.set({ ...stub.state(), approvalFingerprint: fingerprint });
      const r = spawnSync(process.execPath, [ORCA_STUB, "plugin", "install", PLUGIN_DIR, "--json"], { encoding: "utf8", env, windowsHide: true });
      return JSON.parse(r.stdout);
    };
    const first = install("sha256:host-issued-1");
    assert.equal(first.ok, false);
    assert.equal(first.error.code, "plugin_approval_required");
    assert.match(first.error.approval.command, /--approve sha256:host-issued-1$/);
    // 内容变化：本机 inspect 的内容哈希随文件改变，旧授权随之失效。
    const copy = tmpDir("wf-orca-content-");
    try {
      cpSync(PLUGIN_DIR, copy, { recursive: true });
      const h1 = realOrca(["plugin", "inspect", copy, "--json"]).json.result.contentHash;
      writeFileSync(join(copy, "README.md"), readFileSync(join(copy, "README.md"), "utf8") + "\n变更\n");
      const h2 = realOrca(["plugin", "inspect", copy, "--json"]).json.result.contentHash;
      assert.match(h1, /^[0-9a-f]{64}$/);
      assert.notEqual(h1, h2, "内容变化须改变宿主内容哈希");
      const second = install("sha256:host-issued-2");
      assert.match(second.error.approval.command, /--approve sha256:host-issued-2$/);
      const repoHash = realOrca(["plugin", "inspect", PLUGIN_DIR, "--json"]).json.result.contentHash;
      stub.clearCalls();
      const json = await setup(["--json"]);
      const text = await setup([]);
      for (const output of [json.stdout, text.stdout]) {
        for (const hash of [h1, h2, repoHash, "host-issued"]) assert.ok(!output.includes(hash), `setup 输出含哈希或指纹：${hash}`);
        assert.doesNotMatch(output, /--approve\s+\S*[0-9a-f]{16}/);
      }
      assert.equal(stub.calls().filter((c) => c.args[1] === "install").length, 0, "setup 不得执行安装");
      evidence.checks.push({ case: "approval-content-change", h1, h2, approvals: [first.error.approval, second.error.approval] });
    } finally {
      removeDir(copy);
    }
  });
});
