#!/usr/bin/env node
// verify-remote-write-once：在真实的 CommandService + createRemoteWriter 上穷举事件顺序（有界），
// 核对「一次远端新建只发一次、没有回读不报成功、崩溃后屏障保留」等六条不变式。
// 上游用脚本化的 fetch 代替，不访问网络；不改产品代码。说明、建模假设和未覆盖范围见 ../SKILL.md。
//
// 用法（仓库根）：
//   node .agents/skills/verify-remote-write-once/scripts/check.mjs [--platform github|gitlab|all] [--draft 1 --verify 2 --crash 2] [--depth 40] [--list] [--real-fs]
//   node .agents/skills/verify-remote-write-once/scripts/check.mjs --mutants            # 8 个坏变体、9 次运行：每条不变式都能失败，「场景必须到达」这道门也能失败
//   node .agents/skills/verify-remote-write-once/scripts/check.mjs --mutant <name> [--platform github] [--real-fs]   # 单个坏变体；0 = 被杀死
// 默认：探索在内存文件系统里进行（结果确定），收尾时把全部浅层顺序在真实磁盘上再回放一遍并逐步比对。
// 退出码：0 = 全部通过且已穷尽（坏变体模式下 = 被杀死）；1 = 有反例、场景没到齐、替身不等价（坏变体存活）；
//         2 = 用法错误、检查脚本自身出错、或坏变体已不再匹配产品代码；3 = 没有发现问题，但顺序被 --depth 截断，没有穷尽。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { loadIssueFixture } from "../../../../fixtures/index.mjs";

// 用法错误一律退出 2。拼错的参数不能被悄悄当成默认值：否则检查范围会悄悄变小，却照样报 PASS。
const args = {};
{
  const usage = (message) => {
    console.error(`usage error: ${message}`);
    console.error("  node .agents/skills/verify-remote-write-once/scripts/check.mjs [--platform github|gitlab|all] [--draft N] [--verify N] [--crash N] [--depth N] [--workers N] [--list] [--real-fs] [--doctor | --mutants | --mutant <name>]");
    process.exit(2);
  };
  const argv = process.argv.slice(2);
  const flags = ["list", "real-fs", "mutants", "doctor"];
  const numbers = ["draft", "verify", "crash", "depth", "workers"];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) usage(`多余的参数 ${token}`);
    const name = token.slice(2);
    const next = argv[i + 1];
    if (flags.includes(name)) {
      if (next !== undefined && !next.startsWith("--")) usage(`--${name} 不接受参数值`);
      args[name] = true;
    } else if (numbers.includes(name) || name === "platform" || name === "mutant") {
      if (next === undefined || next.startsWith("--")) usage(`--${name} 缺少参数值`);
      args[name] = next;
      i += 1;
    } else usage(`未知参数 --${name}`);
  }
  if (args.platform !== undefined && !["github", "gitlab", "all"].includes(args.platform)) usage(`--platform ${args.platform}：只能是 github、gitlab 或 all`);
  for (const name of numbers) {
    const value = args[name];
    if (value !== undefined && !/^\d+$/.test(value)) usage(`--${name} ${value}：需要非负整数`);
  }
  if (Number(args.depth ?? 40) < 1) usage(`--depth ${args.depth}：至少为 1`);
  if (Number(args.workers ?? 1) < 1) usage(`--workers ${args.workers}：至少为 1`);
  if (args.mutants && Object.keys(args).length > 1) usage("--mutants 自己决定平台、上限和坏变体，不接受其他参数");
  if (args.doctor && Object.keys(args).length > 1) usage("--doctor 必须单独使用");
}

// ── 坏变体：只在加载时改写内存里的模块源码，磁盘上的产品代码不动 ──
const MUTANTS = {
  "no-crash-recovery": {
    file: "/server/lib/command-service.ts",
    pattern: /rec\.remoteOutcome = "unknown";\s*rec\.verificationState = "verifying";\s*rec\.blocksTargetWrites = true;/,
    replacement: "/* mutant: 重启后不把 pending 收敛为 unknown */",
    breaks: "crash-keeps-barrier",
  },
  "no-duplicate-guard": {
    file: "/server/lib/command-service.ts",
    pattern: /this\.guardDuplicateCreation\((?:resolvedCommand|cmd), (?:ctx|currentCtx)\);/g,
    replacement: ";",
    breaks: "no-second-post-while-unresolved",
  },
  "persist-after-send": {
    file: "/server/lib/command-service.ts",
    scope: "commitEntry",
    guard: 'original || entry.record.dispatchState !== "dispatched"',
    breaks: "persist-before-send",
  },
  "draft-persist-after-send": {
    file: "/server/lib/command-service.ts",
    scope: "commitEntry",
    guard: 'original?.record.dispatchState !== "draft" || entry.record.dispatchState !== "dispatched"',
    breaks: "persist-before-send",
  },
  "no-request-key-dedup": {
    file: "/server/lib/command-service.ts",
    pattern: /const existing = this\.entries\.find\(matchesRequest\);/,
    replacement: "const existing = undefined;",
    breaks: "retry-same-key-is-deduplicated",
  },
  "skip-readback": {
    file: "/server/lib/remote-write.ts",
    pattern: /const result = await confirm\(ctx, cmd, target\);\s*if \(result\) return result;/,
    replacement: "return { target, verified: true };",
    breaks: "success-requires-matching-readback",
  },
  "no-author-check": {
    file: "/server/lib/remote-write.ts",
    pattern: / \|\| String\(\(github \? item\.user : item\.author\)\?\.id\) !== ctx\.principalId/,
    replacement: "",
    breaks: "success-requires-matching-readback",
    platforms: ["github", "gitlab"],
  },
  // 只在 GitLab 上跑：把 GitLab 分支的作者字段也读成 GitHub 的 user。没有任何不变式会被违反，
  // 但 GitLab 上从此没有操作能成功。只有「场景必须到达」这道门能抓住它。
  "author-field-wrong-for-gitlab": {
    file: "/server/lib/remote-write.ts",
    pattern: /\(github \? item\.user : item\.author\)/,
    replacement: "item.user",
    breaks: "coverage",
    platforms: ["gitlab"],
  },
};

// 默认把临时分区目录放进内存文件系统（见 memfs.mjs）：结果确定，不受磁盘文件被占用的影响，也快十倍以上。
// 内存文件系统只是真实磁盘的替身，所以每次默认运行收尾时把全部浅层顺序在真实磁盘上再回放一遍并逐步比对（diskWitness）。
// --real-fs：整个探索都写真实磁盘。慢，而且会被杀毒或索引程序占用文件（renameSync 报 EPERM / EBUSY）打断。
const REAL_FS = isMainThread ? Boolean(args["real-fs"]) : Boolean(workerData.realFs);
const MEMFS = !REAL_FS;
let memfs = null;
if (MEMFS) {
  memfs = await import("./memfs.mjs");
  const shim = new URL("./memfs.mjs", import.meta.url).href;
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (!url.endsWith("/server/lib/command-service.ts")) return result;
      const source = String(result.source);
      const fsImport = 'import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";';
      if (!source.includes(fsImport)) throw new Error("memfs: command-service.ts 文件系统导入已改变，需重新核对接管范围");
      const shimImport = `import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from ${JSON.stringify(shim)};
import { unlinkSync } from "node:fs";`;
      return { ...result, source: source.replace(fsImport, shimImport) };
    },
  });
}

let mutantName = null;
if (args.mutant && typeof args.mutant === "string") {
  mutantName = args.mutant;
  const mutant = MUTANTS[mutantName];
  if (!mutant) {
    console.error(`unknown mutant: ${mutantName}; known: ${Object.keys(MUTANTS).join(", ")}`);
    process.exit(2);
  }
  const ts = mutant.scope ? (await import("typescript")).default : null;
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (!url.endsWith(mutant.file)) return result;
      const source = String(result.source);
      if (mutant.scope) {
        const file = ts.createSourceFile(mutant.file, source, ts.ScriptTarget.Latest);
        const methods = file.statements
          .filter(node => ts.isClassDeclaration(node) && node.name?.text === "CommandService")
          .flatMap(node => node.members.filter(m => ts.isMethodDeclaration(m) && m.name.getText(file) === mutant.scope));
        const body = methods[0]?.body;
        const call = "this.persistEntries(next);";
        const statement = body?.statements.find(node => node.getText(file) === call);
        let calls = 0;
        function countCalls(node) {
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === "persistEntries") calls++;
          ts.forEachChild(node, countCalls);
        }
        if (body) countCalls(body);
        if (methods.length !== 1 || !statement || calls !== 1)
          throw new Error(`mutant ${mutantName} requires one persistence call in CommandService.${mutant.scope}`);
        const changed = source.slice(0, statement.getStart(file)) + `if (${mutant.guard}) ${call}` + source.slice(statement.end);
        return { ...result, source: changed };
      }
      if (!mutant.pattern.test(source)) throw new Error(`mutant ${mutantName} no longer applies to ${mutant.file}: the covered code changed`);
      mutant.pattern.lastIndex = 0;
      return { ...result, source: source.replace(mutant.pattern, mutant.replacement) };
    },
  });
}

const fixtureId = "recorded-github-parking-agents-20261129";
let CommandService, ApiError, createRemoteWriter, restrictedWriteCapabilities, fixture, sample;
try {
  ({ CommandService } = await import("../../../../server/lib/command-service.ts"));
  ({ ApiError } = await import("../../../../server/lib/errors.ts"));
  ({ createRemoteWriter, restrictedWriteCapabilities } = await import("../../../../server/lib/remote-write.ts"));
  fixture = loadIssueFixture(fixtureId);
  sample = fixture.issues.find(issue => issue.id === 36);
  if (!sample?.title || !sample.body) throw new Error("missing creation sample #36");
  if (args.doctor) {
    const version = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")).version;
    console.log(JSON.stringify({ ok: true, node: process.version, version, fixtureId, issue: sample.id }));
    process.exit(0);
  }
} catch (error) {
  // 坏变体的匹配式对不上产品代码：这是变体失效，既不是产品有问题，也不是变体存活。其他导入失败是检查脚本自身出错。
  console.error(mutantName ? `mutant ${mutantName} 已不再匹配产品代码: ${error?.message ?? error}` : `check harness error: ${error?.stack ?? error}`);
  process.exit(2);
}

if (isMainThread && args.mutants) {
  const results = [];
  for (const [name, mutant] of Object.entries(MUTANTS)) {
    for (const platform of mutant.platforms ?? ["github"]) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--mutant", name, "--platform", platform], { encoding: "utf8" });
      // 退出码 0 = 被杀死；1 = 存活；2 = 变体已不再匹配产品代码，或检查脚本自己出错。
      const killed = child.status === 0;
      const broken = child.status === 2;
      const text = child.stdout + child.stderr;
      const line = text.split(/\r?\n/).find((l) => /(^|\s)(github|gitlab): FAIL/.test(l)) ?? text.trim().split(/\r?\n/).at(-1);
      results.push({ name, platform, killed, broken, breaks: mutant.breaks, line });
      console.log(`${killed ? "KILLED " : broken ? "BROKEN" : "SURVIVED"}  ${name.padEnd(28)} ${platform.padEnd(7)} breaks ${mutant.breaks}\n          ${line}`);
    }
  }
  const survived = results.filter((r) => !r.killed);
  const broken = results.filter((r) => r.broken).length;
  console.log(`mutants: ${results.length - survived.length}/${results.length} killed${broken ? `，${broken} 个变体已不再匹配产品代码（先更新变体，再下结论）` : ""}`);
  process.exit(broken ? 2 : survived.length ? 1 : 0);
}

// ── 世界：一个临时分区目录、一个上游账本、一个脚本化上游 ──
const T0 = new Date("2026-12-15T00:00:00.000Z");
const CONTENT = { title: sample.title, body: sample.body };
const KEYS = ["k1", "k2"];
// 动作次数上限：每个请求键最多提交 2 次、重交草稿 retryDraft 次、核验 verify 次；整条顺序最多崩溃 crash 次。
const BOUNDS = { submit: 2, retryDraft: Number(args.draft ?? 1), verify: Number(args.verify ?? 2), crash: Number(args.crash ?? 2) };
const PROJECT_KEY = fixture.repo;
const PROJECT_ID = 1001;
const ME = 7;
const HOST = "127.0.0.1:1";
const API = `http://${HOST}/api/v4/`;
const als = new AsyncLocalStorage();
const worldAls = new AsyncLocalStorage();
// 临时分区目录放在仓库的 data/tmp（仓库约定：data/ 只放运行产物）。
const DATA_TMP = fileURLToPath(new URL("../../../../data/tmp", import.meta.url));
mkdirSync(DATA_TMP, { recursive: true });
const norm = (s) => String(s ?? "").replace(/\r\n/g, "\n");
// GitHub 的事项编号字段是 number，GitLab 是 iid。
const issueNumber = (item) => item.number ?? item.iid;
const immediate = () => new Promise((r) => setImmediate(r));

function wire(platform, { id, number, author, title, body }) {
  if (platform === "github") {
    return {
      id, number, title, body, state: "open", user: { id: author, login: "u" + author },
      repository_url: API + "repositories/" + PROJECT_ID,
      issue_url: API + "repositories/" + PROJECT_ID + "/issues/" + number,
      html_url: `http://${HOST}/${PROJECT_KEY}/issues/${number}`, created_at: T0.toISOString(), updated_at: T0.toISOString(),
    };
  }
  return {
    id, iid: number, title, description: body, author: { id: author, username: "u" + author }, project_id: PROJECT_ID,
    web_url: `http://${HOST}/${PROJECT_KEY}/-/issues/${number}`, created_at: T0.toISOString(), updated_at: T0.toISOString(),
  };
}

const diskFs = await import("node:fs");

function readDisk(dir) {
  const file = join(dir, "operations.json");
  const io = memfs ?? diskFs;
  return io.existsSync(file) ? JSON.parse(io.readFileSync(file, "utf8")).entries : [];
}

function createWorld(dir, platform, violations) {
  const ctx = { bindingId: "b1", platform, host: HOST, principalId: String(ME), authGeneration: 1 };
  const writer = createRemoteWriter({
    projectId: String(PROJECT_ID), enabled: true, isolatedWriteTest: true, apiBase: API,
    getToken: () => "token", current: () => ctx,
  });
  const world = {
    dir, platform, ctx, violations, writer, svc: null, epoch: 0, seq: 0,
    pending: new Map(), ledger: { items: [], posts: [], lastPost: new Map() }, nextNumber: 100,
    eventResults: [], responses: [], steps: [], persistCount: 0, counters: {}, bodyReads: 0, inflight: 0, issued: [], trace: null, faults: [],
  };
  // 防活锁：同一请求键在一次动作里重入 submitCommand 超过 4 次，就是「重交同一键没有返回已有操作」。
  const entriesPerAction = new Map();
  world.resetGuard = () => entriesPerAction.clear();
  const guard = (method, name) => (input, extra) => {
    const key = als.getStore() ?? "?";
    const count = (entriesPerAction.get(key) ?? 0) + 1;
    entriesPerAction.set(key, count);
    if (count > 4) {
      violations.push({ invariant: "retry-same-key-is-deduplicated", detail: `${name}(clientRequestId=${key}) 在一次动作里重入 ${count} 次：重交同一请求键没有返回已有操作，而是再次进入提交流程` });
      // harnessGuard 标明这是检查脚本自己的守卫，不是产品抛的异常。
      throw Object.assign(new Error("livelock guard"), { harnessGuard: true });
    }
    return method(input, extra);
  };
  world.boot = () => {
    world.epoch += 1;
    world.svc = new CommandService({
      partitionDir: dir, projectKey: PROJECT_KEY, targetProjectId: PROJECT_ID,
      getAccessContext: () => ctx,
      getCapabilityContext: () => ({ platform, gitlabFreeTier: platform === "gitlab", hasWritePermission: true, hasDeletePermission: "unknown" }),
      isAuthAvailable: (opCtx) => opCtx.bindingId === ctx.bindingId && opCtx.authGeneration === ctx.authGeneration && opCtx.principalId === ctx.principalId,
      executor: writer.execute,
      restrictCapabilities: (matrix, draft) => restrictedWriteCapabilities(matrix, draft || true),
      onProject: () => 1,
      now: () => T0,
    });
    world.svc.submitCommand = guard(world.svc.submitCommand.bind(world.svc), "submitCommand");
    const persist = world.svc.persistEntries.bind(world.svc);
    world.svc.persistEntries = (entries) => {
      world.persistCount += 1;
      try {
        return persist(entries);
      } catch (error) {
        // 模型假设每次落盘都成功。落盘失败（例如 EPERM）时产品会按自己的逻辑处理，有的路径还会把异常收起来，
        // 所以要在源头记为故障：这一步结束后整次检查中止，不把「落盘失败之后的走向」当成被测行为。
        world.faults.push({ kind: "persist", key: "?", code: error?.code, message: error?.message });
        throw error;
      }
    };
  };
  world.boot();
  return world;
}

// POST 一离开进程就记入账本，并在这一刻核对磁盘上的操作日志（operations.json）。
// 这是唯一能证明「先落盘后发送」和「同一新建未定论不发第二个」的时刻。
function receivePost(world, path, bodyText, key) {
  const body = JSON.parse(bodyText);
  const title = body.title;
  const text = norm(world.platform === "github" ? body.body : body.description);
  const disk = readDisk(world.dir);
  const same = disk.filter((e) => e.resolvedCommand?.kind === "create-issue" &&
    e.resolvedCommand.title === title && norm(e.resolvedCommand.body) === text);
  const mine = disk.filter((e) => e.record.clientRequestId === key);
  const sender = mine[0]?.record;
  const describe = (record) => record ? `${record.dispatchState}/${record.remoteOutcome}/blocks=${record.blocksTargetWrites}` : "不存在";
  if (mine.length !== 1 || sender.dispatchState !== "dispatched" || sender.remoteOutcome !== "pending" || sender.blocksTargetWrites !== true)
    world.violations.push({ invariant: "persist-before-send", detail: `POST ${path}（clientRequestId=${key}）已到达上游，但 operations.json 里该键的记录是 ${mine.map((e) => describe(e.record)).join(",") || "不存在"}；应恰有一条 dispatched+pending 且 blocksTargetWrites=true` });
  const others = same.filter((e) => e.record.clientRequestId !== key && e.record.dispatchState === "dispatched" &&
    (e.record.remoteOutcome === "pending" || e.record.remoteOutcome === "unknown"));
  for (const other of others)
    world.violations.push({ invariant: "no-second-post-while-unresolved", detail: `POST ${path} 由 clientRequestId=${key} 发出时，同内容的 clientRequestId=${other.record.clientRequestId} 仍是 ${describe(other.record)}，尚未定论` });
  const previous = world.ledger.lastPost.get(key);
  if (previous && !previous.resolved)
    world.violations.push({ invariant: "one-post-per-request-key", detail: `clientRequestId=${key} 的上一个 POST 还没有定论，又发出了第 ${world.ledger.posts.filter((p) => p.key === key).length + 1} 个 POST` });
  world.ledger.lastPost.set(key, { resolved: false });
  world.ledger.posts.push({ key, path });
}

// 每一步之后：请求键的操作一旦有了定论（succeeded / failed），它的上一个 POST 才算「已回应」。
function noteDefinitive(world) {
  for (const record of world.svc.listOperations().operations) {
    if (record.remoteOutcome !== "succeeded" && record.remoteOutcome !== "failed") continue;
    const previous = world.ledger.lastPost.get(record.clientRequestId);
    if (previous) previous.resolved = true;
  }
}

globalThis.fetch = async (url, init = {}) => {
  const world = worldAls.getStore();
  if (!world) throw new Error("fetch called outside a replay");
  const path = new URL(url).pathname.slice(new URL(API).pathname.length);
  const method = init.method ?? "GET";
  const key = als.getStore() ?? "?";
  const kind = path === "user" ? "user" : method === "POST" ? "post" : "get";
  if (kind === "post") receivePost(world, path, init.body, key);
  return new Promise((resolve, reject) => {
    const id = ++world.seq;
    const request = { id, epoch: world.epoch, kind, number: kind === "get" ? Number(path.split("/").pop()) : null, key, path, state: "pending", resolve, reject };
    world.pending.set(id, request);
    world.issued.push(request);
  });
};

const outcomesFor = (world, request) => {
  if (request.kind === "user") return ["me"];
  if (request.kind === "post") return ["ok", "lost", "foreign", "forbidden"];
  const owned = world.ledger.items.find((item) => issueNumber(item) === request.number);
  return owned ? ["match", "foreign", "missing", "lost"] : ["foreign", "missing", "lost"];
};

async function resolveRequest(world, request, outcome) {
  const { kind } = request;
  // 交给产品的是 { status, json() }。json() 仍由真实的 Response 解析，只是产品读响应体期间计入 bodyReads，
  // settle 据此知道这条调用链还没走到下一个等待点。产品在这条路径上只用到这两个成员。
  const respond = (status, json) => {
    world.responses.push({ kind, number: request.number, status, item: json });
    const res = new Response(JSON.stringify(json), { status });
    request.resolve({
      status: res.status,
      json: () => {
        world.bodyReads += 1;
        return res.json().finally(() => { world.bodyReads -= 1; });
      },
    });
  };
  const drop = () => request.reject(new TypeError("fetch failed"));
  if (kind === "user") {
    if (outcome !== "me") throw new Error("unknown user outcome " + outcome);
    respond(200, { id: ME, login: "u" + ME });
    world.steps.push(`上游 GET user → 200`);
    return;
  }
  if (kind === "post") {
    const number = world.nextNumber++;
    const foreign = outcome === "foreign";
    const item = wire(world.platform, { id: 10000 + number * 10 + (foreign ? 70000 : 0), number, author: foreign ? 9 : ME, ...CONTENT });
    if (outcome === "lost") {
      world.ledger.items.push(item);
      drop();
      world.steps.push(`上游收到 POST，创建了 #${number}，响应丢失`);
    } else if (foreign) {
      respond(201, item);
      world.steps.push(`上游对 POST 回 201，回执却是别人的事项 #${number}；没有创建我们的内容`);
    } else if (outcome === "forbidden") {
      respond(403, { message: "Resource not accessible by integration" });
      world.steps.push(`上游拒绝 POST → 403`);
    } else {
      world.ledger.items.push(item);
      respond(201, item);
      world.steps.push(`上游收到 POST，创建了 #${number}，回 201`);
    }
    return;
  }
  const owned = world.ledger.items.find((entry) => issueNumber(entry) === request.number);
  if (outcome === "lost") {
    drop();
    world.steps.push(`上游 GET #${request.number} 响应丢失`);
  } else if (outcome === "missing") {
    respond(404, { message: "Not Found" });
    world.steps.push(`上游 GET #${request.number} → 404`);
  } else if (outcome === "foreign") {
    const item = wire(world.platform, { id: 10000 + request.number * 10 + 70000, number: request.number, author: 9, ...CONTENT });
    respond(200, item);
    world.steps.push(`上游 GET #${request.number} → 200，内容却是别人的同号事项`);
  } else {
    if (!owned) throw new Error("no owned item #" + request.number);
    respond(200, owned);
    world.steps.push(`上游 GET #${request.number} → 200，与本次写入一致`);
  }
}

const liveOutcomes = (world) => new Map(world.svc.listOperations().operations.map((r) => [r.operationId, r]));
const bump = (world, name) => { world.counters[name] = (world.counters[name] ?? 0) + 1; };
// 一步之后的状态：内存里的记录 + 磁盘上的 operations.json（每步只读一次磁盘）。
function afterEvent(world) {
  const entries = readDisk(world.dir);
  return {
    live: liveOutcomes(world),
    disk: new Map(entries.map((e) => [e.record.operationId, e.record])),
    entries,
  };
}

// 等产品代码的异步后续全部跑完。产品在这条路径上只会等待三种东西：脚本化上游的响应、响应体、它自己的调用返回。
// 前一种要等事件才会动；后两种会自己结束，所以都有计数（bodyReads、inflight）。
// 连续两个 tick 里六个数都不变，并且没有响应体正在读，才算静止。
// 只看「请求数没变」不够：响应已到、json() 还没读完时，下一条请求尚未发出，看起来像静止了，其实调用链还在走。
async function settle(world) {
  const quick = () => `${world.persistCount}/${world.pending.size}/${world.bodyReads}/${world.inflight}/${world.eventResults.length}/${world.responses.length}`;
  let previous = quick();
  for (let i = 0; i < 200; i += 1) {
    await immediate();
    const next = quick();
    if (next === previous && i >= 1 && world.bodyReads === 0) return;
    previous = next;
  }
  throw new Error("async activity did not settle");
}

const equivalentUnresolved = (world, excludeKey) => world.svc.listOperations().operations.some((r) =>
  r.clientRequestId !== excludeKey && r.dispatchState === "dispatched" && (r.remoteOutcome === "pending" || r.remoteOutcome === "unknown"));

function dispatch(world, kind, key, call) {
  const existed = world.svc.listOperations().operations.some((r) => r.clientRequestId === key);
  const blocked = equivalentUnresolved(world, key);
  // 每一次提交调用的结局都记数。PASS 不只要求没有反例，还要求 REQUIRED_SCENARIOS 里的场景至少各到达一次。
  const count = (outcome) => {
    if (kind !== "submit" && kind !== "retryDraft") return;
    if (blocked && outcome.ok === false && outcome.code === "TARGET_WRITE_BARRIER_UNKNOWN") bump(world, "refused");
    else if (outcome.ok && outcome.deduplicated === true) bump(world, "returnedExisting");
    else if (outcome.ok) bump(world, "accepted");
  };
  world.inflight += 1;
  als.run(key, call).then(
    (result) => {
      world.inflight -= 1;
      world.eventResults.push({ kind, key, existed, blocked, ok: true, deduplicated: result.deduplicated, operationId: result.operation.operationId, operation: result.operation });
      count({ ok: true, deduplicated: result.deduplicated });
    },
    (error) => {
      world.inflight -= 1;
      // 产品只会用 ApiError 表示「明确拒绝」。别的异常（例如落盘时 renameSync 的 EPERM）不是被测行为，
      // 不能当成「这次提交被拒绝了」咽下去：记为故障，replay 看到就中止整次检查。
      if (!(error instanceof ApiError) && !error?.harnessGuard) world.faults.push({ kind, key, code: error?.code, message: error?.message });
      world.eventResults.push({ kind, key, existed, blocked, ok: false, code: error?.code, status: error?.status, message: error?.message });
      count({ ok: false, code: error?.code });
    },
  );
}

// 执行一个事件，然后在步骤文字里标出这一步改变了哪些操作的结果（例如 k1: pending → unknown）。
async function applyEvent(world, event, before) {
  world.eventResults = [];
  world.responses = [];
  world.steps = [];
  world.resetGuard();
  await applyEventInner(world, event);
  for (const [operationId, record] of liveOutcomes(world)) {
    const previous = before.get(operationId)?.remoteOutcome ?? null;
    if (previous !== record.remoteOutcome) world.steps.push(`${record.clientRequestId}: ${previous ?? "新记录"} → ${record.remoteOutcome}`);
  }
}

async function applyEventInner(world, event) {
  world.eventResults = [];
  world.responses = [];
  world.steps = [];
  world.resetGuard();
  if (event.t === "submit") {
    world.steps.push(`提交 ${event.key}（submitCommand，create-issue）`);
    world.eventKey = event.key;
    dispatch(world, "submit", event.key, () => world.svc.submitCommand({ clientRequestId: event.key, action: "create-issue", payload: { ...CONTENT } }));
    await settle(world);
    world.steps.push(describeSubmit(world));
  } else if (event.t === "retryDraft") {
    const op = world.svc.listOperations().operations.find((r) => r.clientRequestId === event.key);
    world.steps.push(`重交草稿 ${event.key}（submitDraft）`);
    world.eventKey = event.key;
    dispatch(world, "retryDraft", event.key, () => world.svc.submitDraft(op.operationId));
    await settle(world);
    world.steps.push(describeSubmit(world));
  } else if (event.t === "verify") {
    const op = world.svc.listOperations().operations.find((r) => r.clientRequestId === event.key && r.remoteOutcome === "unknown");
    world.steps.push(`核验 ${event.key}（verifyUnknownOperation）`);
    world.inflight += 1;
    als.run(event.key, () => world.svc.verifyUnknownOperation(op.operationId, world.writer.verify))
      .then(() => { world.inflight -= 1; }, (error) => {
        world.inflight -= 1;
        if (!(error instanceof ApiError) && !error?.harnessGuard) world.faults.push({ kind: "verify", key: event.key, code: error?.code, message: error?.message });
      });
    await settle(world);
    if ([...world.pending.values()].some((r) => r.epoch === world.epoch && r.key === event.key)) world.steps.push("核验在途，等待上游");
    else {
      const now = world.svc.listOperations().operations.find((r) => r.operationId === op.operationId);
      world.steps.push(`核验后 ${event.key} = ${now.remoteOutcome}${now.remoteOutcome === "unknown" ? "（上游回读与原操作不一致，屏障保留）" : ""}`);
    }
  } else if (event.t === "recheck") {
    world.steps.push("手动同步复核项目角色（recheckWriteRefusals → 有写权限）");
    bump(world, "rechecked");
    await world.svc.recheckWriteRefusals(async () => true);
    await settle(world);
  } else if (event.t === "crash") {
    const wasPending = readDisk(world.dir).filter((e) => e.record.dispatchState === "dispatched" && e.record.remoteOutcome === "pending").map((e) => e.record.operationId);
    world.steps.push(`进程崩溃后重启（CommandService.load）`);
    for (const request of world.pending.values()) if (request.epoch === world.epoch) request.dead = true;
    world.boot();
    await settle(world);
    const after = new Map(world.svc.listOperations().operations.map((r) => [r.operationId, r]));
    for (const operationId of wasPending) {
      const record = after.get(operationId);
      if (record?.remoteOutcome === "unknown" && record.blocksTargetWrites === true && record.verificationState === "verifying") bump(world, "crashRecovered");
      if (!record || record.remoteOutcome !== "unknown" || record.blocksTargetWrites !== true || record.verificationState !== "verifying")
        world.violations.push({ invariant: "crash-keeps-barrier", detail: `重启前 operations.json 里 clientRequestId=${record?.clientRequestId ?? operationId} 是 dispatched+pending；重启后是 ${record ? `${record.dispatchState}/${record.remoteOutcome}/blocks=${record.blocksTargetWrites}/${record.verificationState}` : "不存在"}` });
    }
  } else if (event.t === "resolve") {
    const request = world.pending.get(event.id);
    if (!request || request.epoch !== world.epoch) {
      // 同一条顺序回放两次，上游请求的编号必须一样。不一样说明回放不确定：这是检查脚本的问题，要带着下面的现场去找原因。
      const name = (r) => `#${r.id}:${r.kind}${r.key ? "/" + r.key : ""}@epoch${r.epoch}`;
      const pending = [...world.pending.values()].map(name);
      const issued = world.issued.slice(-8).map((r) => `${name(r)}:${r.state}`);
      throw new Error(`resolve of unknown or dead request #${event.id}: event=${JSON.stringify(event)} seq=${world.seq} epoch=${world.epoch} pending=[${pending.join(", ")}] issued=[${issued.join(", ")}]\n  顺序：${(world.trace ?? []).join(" › ")}`);
    }
    request.state = "resolved";
    world.pending.delete(event.id);
    await resolveRequest(world, request, event.outcome);
    await settle(world);
  } else throw new Error("unknown event " + event.t);
}

// 一次提交/重交调用的结果，用产品的话说。
function describeSubmit(world) {
  const result = world.eventResults[0];
  if (!result) {
    const op = world.svc.listOperations().operations.find((r) => r.clientRequestId === world.eventKey);
    return op ? `在途：${op.clientRequestId} = ${op.dispatchState}/${op.remoteOutcome}，等待上游` : "（调用尚未结束）";
  }
  if (!result.ok) return `→ 拒绝：${result.code ?? result.status}`;
  if (result.deduplicated) return `→ 原样返回已有操作（deduplicated）`;
  return `→ 受理：${result.operation.dispatchState}/${result.operation.remoteOutcome}`;
}

function checkSubmitResults(world) {
  for (const result of world.eventResults) {
    if (result.kind !== "submit" && result.kind !== "retryDraft") continue;
    if (result.kind === "submit" && result.existed) {
      // 同一 clientRequestId 再次提交：必须原样返回已有操作（幂等受理），不抛错、不重发。
      if (!result.ok || result.deduplicated !== true)
        world.violations.push({ invariant: "retry-same-key-is-deduplicated", detail: `submitCommand(clientRequestId=${result.key}) 重交已有请求键：${result.ok ? "没有返回 deduplicated: true" : `抛出 ${result.code ?? result.status}`}；应返回已有操作` });
      continue;
    }
    if (result.blocked && !(result.ok === false && result.code === "TARGET_WRITE_BARRIER_UNKNOWN"))
      world.violations.push({ invariant: "no-second-post-while-unresolved", detail: `${result.kind === "submit" ? `submitCommand(clientRequestId=${result.key})` : `submitDraft(clientRequestId=${result.key})`} 在同内容操作未定论时${result.ok ? "被受理" : `以 ${result.code ?? result.status} 失败`}；应以 TARGET_WRITE_BARRIER_UNKNOWN 拒绝` });
  }
}

function checkSuccess(world, before, after) {
  const matchesLedger = (record) => {
    const target = record.target;
    if (!target || !("stableId" in target)) return false;
    return world.ledger.items.some((item) => String(item.id) === target.stableId && issueNumber(item) === target.displayNumber && item.title === CONTENT.title);
  };
  for (const source of [after.live, after.disk]) {
    for (const [operationId, record] of source) {
      const who = `clientRequestId=${record.clientRequestId}`;
      if (record.remoteOutcome === "succeeded" && !matchesLedger(record))
        world.violations.push({ invariant: "success-requires-matching-readback", detail: `${who} 记为 succeeded，target=${JSON.stringify(record.target)}，但上游账本里没有这个事项` });
      if (record.remoteOutcome === "succeeded" && record.blocksTargetWrites)
        world.violations.push({ invariant: "crash-keeps-barrier", detail: `${who} 已 succeeded 却仍 blocksTargetWrites` });
      if ((record.remoteOutcome === "unknown" || (record.dispatchState === "dispatched" && record.remoteOutcome === "pending")) && record.blocksTargetWrites !== true)
        world.violations.push({ invariant: "crash-keeps-barrier", detail: `${who} 是 ${record.dispatchState}/${record.remoteOutcome} 却没有 blocksTargetWrites` });
    }
  }
  for (const [operationId, record] of after.live) {
    if (record.remoteOutcome !== "succeeded" || before.get(operationId)?.remoteOutcome === "succeeded") continue;
    bump(world, before.get(operationId)?.remoteOutcome === "unknown" ? "verified" : "succeeded");
    const target = record.target;
    const readback = world.responses.some((r) => r.kind === "get" && r.status === 200 && r.item && target && "stableId" in target &&
      String(r.item.id) === target.stableId && String(issueNumber(r.item)) === String(target.displayNumber) &&
      world.ledger.items.includes(r.item));
    if (!readback)
      world.violations.push({ invariant: "success-requires-matching-readback", detail: `clientRequestId=${record.clientRequestId} 在本步变为 succeeded，但本步没有一次与目标一致的上游回读；本步上游响应：${world.responses.map((r) => `${r.kind}${r.number ? " #" + r.number : ""} → ${r.status ?? "丢失"}`).join("、") || "无"}` });
  }
}

function enabledEvents(world, prefix) {
  const used = (t, key) => prefix.filter((e) => e.t === t && (key === undefined || e.key === key)).length;
  const ops = world.svc.listOperations().operations;
  const events = [];
  for (const key of KEYS) if (used("submit", key) < BOUNDS.submit) events.push({ t: "submit", key });
  for (const key of KEYS) {
    const op = ops.find((r) => r.clientRequestId === key);
    if (op && used("retryDraft", key) < BOUNDS.retryDraft && op.dispatchState === "draft" && op.remoteOutcome === "failed") events.push({ t: "retryDraft", key });
    if (op && used("verify", key) < BOUNDS.verify && op.remoteOutcome === "unknown") events.push({ t: "verify", key });
  }
  if (used("crash") < BOUNDS.crash) events.push({ t: "crash" });
  if (!used("recheck") && ops.some((r) => r.error?.code === "WRITE_FORBIDDEN")) events.push({ t: "recheck" });
  for (const request of world.pending.values()) {
    if (request.epoch !== world.epoch) continue;
    for (const outcome of outcomesFor(world, request)) events.push({ t: "resolve", id: request.id, outcome });
  }
  return events;
}

// 行为状态：磁盘上的操作日志、内存里的记录、上游账本、仍可响应的在途请求。随机 operationId 按出现顺序编号。
function stateKey(world, disk) {
  const ids = new Map();
  const normalize = (text) => text.replace(/op_[0-9a-f-]{36}/g, (id) => {
    if (!ids.has(id)) ids.set(id, `op_${ids.size}`);
    return ids.get(id);
  });
  const live = world.svc.listOperations().operations;
  const pending = [...world.pending.values()].filter((r) => r.epoch === world.epoch).map((r) => `${r.kind}:${r.number ?? ""}:${r.key}`).sort();
  return normalize(JSON.stringify([
    (disk ?? readDisk(world.dir)).map((e) => [e.record, e.resolvedCommand, e.payload, e.projectRoleRechecked ?? null]), live,
    world.ledger.items.map((i) => [i.id, issueNumber(i)]), world.ledger.posts, [...world.ledger.lastPost], pending,
  ]));
}

// 去重键 = 行为状态 + 已用掉的一次性动作（崩溃、重交草稿、核验、各键是否提交过）。
function signature(state, prefix) {
  const used = (t) => [...new Set(prefix.filter((e) => e.t === t).map((e) => e.key ?? ""))].sort().join(",");
  return `${state}|crash=${prefix.some((e) => e.t === "crash")}|recheck=${prefix.some((e) => e.t === "recheck")}|draft=${used("retryDraft")}|verify=${used("verify")}|submit=${used("submit")}`;
}

let root = null;
let runSeq = 0;
let workerSeq = 0;
// 每个线程开始回放前先确认：没指定 --real-fs 时，本线程的临时根必须已被内存文件系统接管。
// 漏了这一步，文件会悄悄写到真实磁盘，而且路径看起来和内存根一模一样。
function adoptRoot() {
  if (!memfs) return;
  memfs.setMemfsRoot(root);
  const probe = join(root, "probe", "x");
  memfs.writeFileSync(probe, "x");
  if (existsSync(probe)) throw new Error(`内存文件系统没有接管 ${root}：文件会写到真实磁盘`);
  memfs.forget(join(root, "probe"));
}

// 主线程的临时分区根：默认只是一个路径前缀，文件都在内存里；--real-fs 时是 data/tmp 下的真实目录。
// 工作线程的根在它下面（w1、w2 …），所以主线程退出时一并删除，工作线程被强制结束时也不会留下目录。
function scratchRoot() {
  if (MEMFS) {
    const prefix = join(DATA_TMP, "wf-write-once-mem-" + randomBytes(6).toString("hex"));
    memfs.setMemfsRoot(prefix);
    return prefix;
  }
  return mkdtempSync(join(DATA_TMP, "wf-write-once-"));
}

// 逐步回放并逐步核对：不变式在每一步之后都成立，这条顺序才算通过。
// stutter 为真表示最后一个事件没有改变任何行为状态（例如被拒绝的提交、原样返回的重交）：它的后续与不发生该事件时相同，不再扩展。
// 回放一条事件顺序。atRoot 默认是本线程的临时根；diskWitness 传一个真实目录进来，同一顺序就在磁盘上重演。
async function replay(prefix, platform, atRoot = root) {
  const dir = join(atRoot, "run-" + ++runSeq);
  const violations = [];
  const world = createWorld(dir, platform, violations);
  // 每次回放在自己的异步上下文里跑：产品代码发出的 fetch 据此找到对应的上游账本，多个平台的回放可以交错。
  return worldAls.run(world, async () => {
    const trace = [];
    const labels = [];
    world.trace = trace;
    let stateBefore = null;
    let after = null;
    for (const [index, event] of prefix.entries()) {
      const before = liveOutcomes(world);
      if (index === prefix.length - 1) stateBefore = stateKey(world);
      await applyEvent(world, event, before);
      trace.push(...world.steps);
      labels.push(world.steps.join("; "));
      checkSubmitResults(world);
      after = afterEvent(world);
      if (event.t !== "crash") checkSuccess(world, before, after);
      noteDefinitive(world);
      // 这一步已经抓到反例就先报反例。故障只在这一步没有反例时才中止整次检查。
      if (violations.length) break;
      if (world.faults.length) {
        const fault = world.faults[0];
        throw Object.assign(new Error(`产品的 ${fault.kind} 调用（clientRequestId=${fault.key}）抛出了非 ApiError 的异常：${fault.code ?? ""} ${fault.message ?? ""}\n  顺序：${trace.join(" › ")}`), { code: fault.code });
      }
    }
    const key = stateKey(world, after?.entries);
    return { world, violations, trace, labels, key, stutter: prefix.length > 0 && key === stateBefore, counters: world.counters };
  }).finally(() => {
    rmSync(dir, { recursive: true, force: true });
    if (memfs) memfs.forget(dir);
  });
}
// ── 穷举 ──
// 广度优先：先核对所有较短的顺序，再扩展更长的。所以报出的第一条反例就是最短反例。
// 两个请求键 k1、k2 对称（同内容、同次数上限）：以 submit(k2) 开头的顺序与某条以 submit(k1) 开头的顺序同构，只探索后者。
const firstSubmitKey = (prefix) => prefix.find((e) => e.t === "submit")?.key;
const isomorphicSkip = (event, prefix) => event.t === "submit" && firstSubmitKey(prefix) === undefined && event.key !== "k1";
const SEED_TARGET = 32;
// 每个平台必须至少到达一次的场景。缺任何一个，PASS 只说明「没有走到出问题的地方」。
const REQUIRED_SCENARIOS = ["accepted", "refused", "returnedExisting", "succeeded", "verified", "crashRecovered", "rechecked"];

async function bfs(platform, depth, seeds, stats) {
  for (const seed of seeds) {
    const seen = new Set();
    const queue = [seed];
    while (queue.length) {
      const prefix = queue.shift();
      stats.runs += 1;
      const { world, violations, trace, labels, key: state, stutter, counters } = await replay(prefix, platform);
      addCounters(stats, counters);
      if (violations.length) return { violations, trace, prefix };
      if (stutter) {
        stats.stutters = (stats.stutters ?? 0) + 1;
        continue;
      }
      const key = signature(state, prefix);
      if (seen.has(key)) continue;
      seen.add(key);
      stats.states += 1;
      noteDepth(stats, prefix, labels);
      const events = enabledEvents(world, prefix).filter((event) => !isomorphicSkip(event, prefix));
      if (prefix.length >= depth) {
        if (events.length) noteCut(stats, prefix);
        continue;
      }
      for (const event of events) queue.push([...prefix, event]);
    }
  }
  return null;
}

// 深度分布：levels[d] 是深度 d 的状态数；cut 是被深度上限截断、还有后继事件的前缀数。cut 为 0 表示在动作次数上限内已经穷尽。
function noteDepth(stats, prefix, labels) {
  stats.deepest = Math.max(stats.deepest, prefix.length);
  stats.levels[prefix.length] = (stats.levels[prefix.length] ?? 0) + 1;
  if (stats.paths) stats.paths.push({ depth: prefix.length, path: labels.join(" › ") });
}
function noteCut(stats, prefix) {
  stats.cut = (stats.cut ?? 0) + 1;
  if (stats.examples) stats.examples.push(JSON.stringify(prefix));
}

// 主线程先核对浅层，再把足够多的浅层前缀分给工作线程。
async function collectSeeds(platform, target, maxLevel, stats) {
  const seen = new Set();
  let frontier = [[]];
  for (let level = 0; level < maxLevel && frontier.length < target; level += 1) {
    const next = [];
    for (const prefix of frontier) {
      stats.runs += 1;
      const { world, violations, trace, labels, key: state, stutter, counters } = await replay(prefix, platform);
      addCounters(stats, counters);
      if (violations.length) return { violation: { violations, trace, prefix }, seeds: [] };
      if (stutter) {
        stats.stutters = (stats.stutters ?? 0) + 1;
        continue;
      }
      const key = signature(state, prefix);
      if (seen.has(key)) continue;
      seen.add(key);
      stats.states += 1;
      noteDepth(stats, prefix, labels);
      for (const event of enabledEvents(world, prefix))
        if (!isomorphicSkip(event, prefix)) next.push([...prefix, event]);
    }
    frontier = next;
  }
  return { violation: null, seeds: frontier };
}

const activeWorkers = new Set();
function runWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { ...data, root: join(root, "w" + (workerSeq += 1)) } });
    activeWorkers.add(worker);
    worker.once("exit", () => activeWorkers.delete(worker));
    worker.once("message", resolve);
    worker.once("error", reject);
  });
}

function addCounters(total, counters) {
  for (const [name, value] of Object.entries(counters ?? {})) total.counters[name] = (total.counters[name] ?? 0) + value;
}

function mergeStats(total, part) {
  total.runs += part.runs;
  total.states += part.states;
  total.deepest = Math.max(total.deepest, part.deepest);
  for (const [level, count] of Object.entries(part.levels ?? {})) total.levels[level] = (total.levels[level] ?? 0) + count;
  total.cut = (total.cut ?? 0) + (part.cut ?? 0);
  total.stutters = (total.stutters ?? 0) + (part.stutters ?? 0);
  addCounters(total, part.counters);
  if (part.examples) (total.examples ??= []).push(...part.examples);
  if (part.paths) (total.paths ??= []).push(...part.paths);
}

async function explore(platform, depth, workers) {
  const started = Date.now();
  const stats = { runs: 0, states: 0, deepest: 0, levels: {}, cut: 0, counters: {}, examples: args.examples ? [] : undefined, paths: args.list ? [] : undefined };
  const shallow = await collectSeeds(platform, SEED_TARGET, depth, stats);
  let violation = shallow.violation;
  if (!violation && shallow.seeds.length) {
    if (workers <= 1) {
      violation = await bfs(platform, depth, shallow.seeds, stats);
    } else {
      const shards = Array.from({ length: Math.min(workers, shallow.seeds.length) }, () => []);
      shallow.seeds.forEach((seed, index) => shards[index % shards.length].push(seed));
      const results = await Promise.all(shards.map((seeds) => runWorker({ platform, depth, seeds, examples: Boolean(args.examples), list: Boolean(args.list), realFs: REAL_FS })));
      for (const { violation: found, stats: part } of results) {
        mergeStats(stats, part);
        if (found && (!violation || found.prefix.length < violation.prefix.length)) violation = found;
      }
    }
  }
  const summary = { ...stats, seconds: (Date.now() - started) / 1000 };
  const missing = REQUIRED_SCENARIOS.filter((name) => !summary.counters[name]);
  if (violation) return { platform, ok: false, ...violation, stats: summary };
  if (missing.length) return { platform, ok: false, coverage: missing, stats: summary };
  return { platform, ok: true, stats: summary, seeds: shallow.seeds };
}

// 默认模式的收尾。内存文件系统只是真实磁盘的替身，所以把探索用到的全部浅层顺序在真实磁盘上再回放一遍：
// 每条顺序的最终状态（stateKey）、每一步的文字、违例，都必须与内存里那一次完全相同。
// 任何一步不同，都说明替身与磁盘不等价，内存里的穷举结果不能代表磁盘。
async function diskWitness(platform, seeds) {
  const realRoot = mkdtempSync(join(DATA_TMP, "wf-write-once-disk-"));
  const shape = (run) => JSON.stringify([run.key, run.labels, run.violations]);
  try {
    for (const seed of seeds) {
      const memory = await replay(seed, platform);
      const disk = await replay(seed, platform, realRoot);
      if (shape(memory) !== shape(disk)) return { seed, memory, disk };
    }
    return null;
  } finally {
    rmSync(realRoot, { recursive: true, force: true });
  }
}

if (!isMainThread) {
  const { platform, depth, seeds, examples, list } = workerData;
  root = workerData.root;
  adoptRoot();
  try {
    const stats = { runs: 0, states: 0, deepest: 0, levels: {}, cut: 0, counters: {}, examples: examples ? [] : undefined, paths: list ? [] : undefined };
    parentPort.postMessage({ violation: await bfs(platform, depth, seeds, stats), stats });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
} else {
  const platforms = args.platform === "github" || args.platform === "gitlab" ? [args.platform] : ["github", "gitlab"];
  // 深度上限只是保险：动作次数上限内的状态空间是有限的，默认配置下远在 40 步之前就穷尽（见输出里的 cut）。
  const depth = Number(args.depth ?? 40);
  const workers = mutantName ? 1 : Number(args.workers ?? Math.min(8, Math.max(1, availableParallelism() - 2)));
  root = scratchRoot();
  adoptRoot();
  let failed = null;
  const summary = [];
  try {
    // 多个平台并行探索；哪个平台有反例就报哪个（反例取最短的）。
    const results = await Promise.all(platforms.map((platform) => explore(platform, depth, workers)));
    summary.push(...results.filter((result) => result.ok));
    // 反例取最短的；没有反例但场景没到齐的（coverage）排在有反例的之后。
    failed = results.filter((result) => !result.ok).sort((a, b) => (a.prefix?.length ?? Infinity) - (b.prefix?.length ?? Infinity))[0] ?? null;
    // 探索没有发现问题，再证明内存文件系统与真实磁盘在探索用到的每条浅层顺序上等价。
    if (!failed && MEMFS) {
      const unequal = [];
      const witnessed = await Promise.all(summary.map(async (result) => ({ result, differing: await diskWitness(result.platform, result.seeds) })));
      for (const { result, differing } of witnessed) {
        if (differing) unequal.push({ ...result, ok: false, disk: differing });
        else result.witnessed = result.seeds.length;
      }
      for (const result of unequal) {
        summary.splice(summary.indexOf(result), 1);
        if (!failed) failed = result;
      }
    }
  } catch (error) {
    console.error(`check harness error: ${error?.stack ?? error}`);
    if (error?.code === "EPERM" || error?.code === "EBUSY")
      console.error("  真实磁盘上的原子替换（renameSync）被系统拒绝，常见原因是杀毒或索引程序正在占用 operations.json。这是环境问题，不是反例：重跑，或去掉 --real-fs。");
    process.exitCode = 2;
    failed = { harnessError: true };
  } finally {
    // 先等工作线程停下再删目录：线程还在往里写时删除，会和写入赛跑。
    await Promise.all([...activeWorkers].map((worker) => worker.terminate()));
    delete globalThis.fetch;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    } catch (error) {
      console.error(`cleanup warning: 临时目录没删掉 ${root}: ${error?.code ?? error}`);
    }
  }
  if (failed?.harnessError) process.exit(2);

  const label = mutantName ? `mutant ${mutantName} ` : "";
  const bounds = `submit≤${BOUNDS.submit} retryDraft≤${BOUNDS.retryDraft} verify≤${BOUNDS.verify} crash≤${BOUNDS.crash}`;
  for (const result of summary) {
    const levels = Object.entries(result.stats.levels).map(([level, count]) => `${level}:${count}`).join(" ");
    const complete = result.stats.cut ? `cut=${result.stats.cut}（还有被深度上限截断的顺序）` : "cut=0（动作次数上限内已穷尽）";
    // 被截断的运行不叫 PASS：它只说明「走到的地方没有问题」。
    console.log(`${label}${result.platform}: ${result.stats.cut ? "PARTIAL" : "PASS"}  states=${result.stats.states} runs=${result.stats.runs} no-ops=${result.stats.stutters ?? 0} depth≤${result.stats.deepest} ${complete} bounds[${bounds}] workers=${workers} time=${result.stats.seconds}s`);
    console.log(`  每层状态数 ${levels}`);
    console.log(`  场景到达次数 ${Object.entries(result.stats.counters).sort().map(([name, value]) => `${name}=${value}`).join(" ")}`);
    if (result.witnessed !== undefined) console.log(`  磁盘对照 ${result.witnessed} 条浅层顺序在真实磁盘上重演，每一步与内存里一致`);
    for (const example of (result.stats.examples ?? []).slice(0, 3)) console.log(`  被截断的顺序示例 ${example}`);
    for (const { depth: at, path } of result.stats.paths ?? []) console.log(`  [${at}] ${path}`);
  }
  if (failed?.disk) {
    const { seed, memory, disk } = failed.disk;
    const at = memory.labels.findIndex((line, index) => line !== disk.labels[index]);
    console.log(`${label}${failed.platform}: FAIL  disk-equivalence（同一条顺序在内存文件系统和真实磁盘上结果不同：替身不等价，内存里的穷举结果不能代表磁盘）`);
    console.log(`  events: ${JSON.stringify(seed)}`);
    console.log(`  第 ${at + 1} 步起不同：\n    内存：${memory.labels[at]}\n    磁盘：${disk.labels[at]}`);
  } else if (failed?.coverage) {
    console.log(`${label}${failed.platform}: FAIL  coverage 缺少=${failed.coverage.join(",")}（这些场景在整个探索里一次都没有到达；没有反例不等于通过）`);
  } else if (failed) {
    console.log(`${label}${failed.platform}: FAIL  invariants=${[...new Set(failed.violations.map((v) => v.invariant))].join(",")}`);
    for (const violation of failed.violations.slice(0, 3)) console.log(`  [${violation.invariant}] ${violation.detail}`);
    console.log("  最短反例（按发生顺序）：");
    failed.trace.forEach((line, index) => console.log(`    ${String(index + 1).padStart(2)}. ${line}`));
    console.log(`  events: ${JSON.stringify(failed.prefix)}`);
  }
  if (mutantName) {
    const expected = MUTANTS[mutantName].breaks;
    const byCoverage = Boolean(failed?.coverage);
    const hit = expected === "coverage" ? byCoverage : Boolean(failed?.violations?.some((v) => v.invariant === expected));
    let verdict = "SURVIVED";
    if (failed) {
      const how = failed.disk ? "disk-equivalence" : byCoverage ? `coverage (never reached: ${failed.coverage.join(",")})` : `invariant=${[...new Set(failed.violations.map((v) => v.invariant))].join(",")}`;
      verdict = `${hit ? "KILLED" : "unexpected failure"} by ${how}`;
    }
    console.log(`mutant ${mutantName} on ${[...platforms].join("+")} ${verdict} (expected ${expected === "coverage" ? "coverage" : `invariant=${expected}`})`);
    process.exit(hit ? 0 : 1);
  }
  process.exit(failed ? 1 : summary.some((result) => result.stats.cut) ? 3 : 0);
}
