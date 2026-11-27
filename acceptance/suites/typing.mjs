// AC-007 typing：后端类型化且构建产物不变。
// 前端断言：转换提交的父提交与该提交，各自用自己那一版的 build:web 构建，产物逐字节比较（现场构建，不读留档）。
//   唯一容忍的差异：verbatimModuleSyntax 原样保留了源码里未使用的值导入（父提交的 tsc 会擦掉它）——
//   逐条机器核验「同一模块、名字超集、多出的名字零引用」三件事后才记为 retained-unused-import（见 classifyRetainedImports）。
// 后端断言：在父提交与转换提交上各跑一次 access / discovery / graph / sync / reading 五个既有 suite，
// 比对每条 case 的 id 与 status（排除 runId / 时间戳 / 耗时 / sourceDigest）。两个提交各用 git archive 取出产品子树到临时目录，用完删除。
// 另验：server/launcher 全为 .ts 且 typecheck 绿；shared/types 的引入全为 import type，并实测 verbatimModuleSyntax 会拦住普通 import；
// 打包的 node.exe 直接运行 .ts。
import { caseWrap } from "../lib/harness.mjs";
import { PRODUCT_ROOT } from "../lib/product.mjs";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import os from "node:os";

const REPO_ROOT = resolve(PRODUCT_ROOT, "..", "..");
const PARENT_COMMIT = "e16aa68a1";
const CONVERTED_COMMIT = "1c407caec";
const BACKEND_SUITES = ["access", "discovery", "graph", "sync", "reading"];
const TSC = join(PRODUCT_ROOT, "node_modules", "typescript", "bin", "tsc");

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const file = join(current, name);
      if (statSync(file).isDirectory()) walk(file);
      else out.push(file);
    }
  };
  walk(dir);
  return out;
}

function directoryHash(dir) {
  const hash = createHash("sha256");
  for (const file of listFiles(dir))
    hash
      .update(relative(dir, file).split("\\").join("/"))
      .update("\0")
      .update(readFileSync(file))
      .update("\0");
  return hash.digest("hex");
}

function git(args, cwd = REPO_ROOT) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${result.stderr}`);
  return result.stdout.trim();
}

/** 只取出该提交的 products/graph 子树（git archive）：整仓检出在 Windows 上会撞路径长度上限，
 * 也不需要为历史提交登记 worktree。node_modules 从当前产品复制（不用 junction，清理时不会穿链接误删）。 */
function extractCommit(commit, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tarFile = join(dir, "product.tar");
  git(["archive", "--format=tar", "-o", tarFile, commit, "products/graph"]);
  // bsdtar 把盘符冒号当远程主机：cwd 切到目标目录、用相对文件名
  const untar = spawnSync("tar", ["-x", "-f", "product.tar"], { cwd: dir, encoding: "utf8" });
  if (untar.status !== 0) throw new Error(`解包 ${commit} 失败：${untar.stderr}`);
  rmSync(tarFile, { force: true });
  cpSync(join(PRODUCT_ROOT, "node_modules"), join(dir, "products", "graph", "node_modules"), {
    recursive: true,
  });
}

/** 按该提交自己的 package.json 里的 build:web 脚本构建（父提交是 tsc + 拷贝，转换提交是 scripts/build-web.mjs）。 */
function buildWebAt(productDir) {
  const pkg = JSON.parse(readFileSync(join(productDir, "package.json"), "utf8"));
  const script = pkg.scripts?.["build:web"];
  if (!script) throw new Error(`${productDir} 没有 build:web 脚本`);
  rmSync(join(productDir, "web"), { recursive: true, force: true });
  mkdirSync(join(productDir, "web"), { recursive: true });
  // 不经 cmd.exe（引号转义会改写脚本）：按 && 拆步，逐步直接执行；tsc / node 都用当前 node 运行。
  for (const step of script
    .split("&&")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const argv = tokenize(step);
    const [command, ...rest] = argv;
    const executable = process.execPath;
    const args =
      command === "tsc"
        ? [join(productDir, "node_modules", "typescript", "bin", "tsc"), ...rest]
        : command === "node"
          ? rest
          : null;
    if (!args) throw new Error(`build:web 含无法直接执行的步骤：${step}`);
    const result = spawnSync(executable, args, {
      cwd: productDir,
      encoding: "utf8",
      timeout: 300000,
    });
    if (result.status !== 0)
      throw new Error(
        `build:web 步骤失败（${step}）：${((result.stdout ?? "") + (result.stderr ?? "")).slice(0, 400)}`,
      );
  }
  return { script, hash: directoryHash(join(productDir, "web")) };
}

/** 最小 shell 分词：空白分隔，双引号内原样保留（package.json 脚本里的 node -e "..."）。 */
function tokenize(line) {
  const out = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (const ch of line) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(ch)) {
      if (started) out.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) out.push(current);
  return out;
}

function diffDirectories(a, b) {
  const filesA = new Map(listFiles(a).map((f) => [relative(a, f).split("\\").join("/"), f]));
  const filesB = new Map(listFiles(b).map((f) => [relative(b, f).split("\\").join("/"), f]));
  const diffs = [];
  for (const name of new Set([...filesA.keys(), ...filesB.keys()])) {
    if (!filesA.has(name) || !filesB.has(name)) {
      diffs.push({ file: name, kind: filesA.has(name) ? "only-in-parent" : "only-in-converted" });
      continue;
    }
    const la = readFileSync(filesA.get(name), "utf8").split("\n");
    const lb = readFileSync(filesB.get(name), "utf8").split("\n");
    if (la.join("\n") === lb.join("\n")) continue;
    let i = 0;
    while (i < Math.max(la.length, lb.length) && la[i] === lb[i]) i += 1;
    diffs.push({
      file: name,
      kind: "content",
      line: i + 1,
      parent: la[i] ?? null,
      converted: lb[i] ?? null,
    });
  }
  return diffs;
}

/** verbatimModuleSyntax 的必然副作用：源码里未使用的值导入会被原样保留（父提交的 tsc 会擦掉它）。
 * 只容忍恰好这一种差异，且逐条机器核验三件事：
 *   1) 差异行两侧都是同一模块的命名导入（模块说明符相同——该模块在父提交产物里本来就被导入，模块求值次数与顺序不变）；
 *   2) 转换侧的名字是父侧名字的超集；
 *   3) 多出的每个名字在该文件其余部分零引用（\bname\b 不命中）。
 * 三条都成立才记为 retained-unused-import，并把该行还原成父侧后要求全文逐字节相同；
 * 任何其他差异（行数不同、非导入行、模块不同、名字被引用）返回 null，由调用方按不一致抛红。 */
const NAMED_IMPORT = /^(\s*)import \{([^}]*)\} from (["'][^"']+["']);\s*$/;

export function classifyRetainedImports(parentText, convertedText, file) {
  const la = parentText.split("\n");
  const lb = convertedText.split("\n");
  if (la.length !== lb.length) return null;
  const names = (s) =>
    s
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
  const tolerated = [];
  const normalized = [...lb];
  for (let i = 0; i < la.length; i += 1) {
    if (la[i] === lb[i]) continue;
    const a = NAMED_IMPORT.exec(la[i]);
    const b = NAMED_IMPORT.exec(lb[i]);
    if (!a || !b || a[1] !== b[1] || a[3] !== b[3]) return null;
    const parentNames = names(a[2]);
    const convertedNames = names(b[2]);
    if (parentNames.some((n) => !convertedNames.includes(n))) return null;
    const extra = convertedNames.filter((n) => !parentNames.includes(n));
    if (!extra.length) return null;
    const rest = lb.filter((_, k) => k !== i).join("\n");
    for (const name of extra) {
      const local = name.split(/\s+as\s+/).pop();
      if (new RegExp(`\\b${local.replace(/\$/g, "\\$")}\\b`).test(rest)) return null;
    }
    tolerated.push({ file, line: i + 1, module: b[3], retainedUnused: extra });
    normalized[i] = la[i];
  }
  return normalized.join("\n") === parentText ? tolerated : null;
}

function runSuiteAt(productDir, suite, envRoot) {
  mkdirSync(envRoot, { recursive: true });
  const reportPath = join(envRoot, `${suite}.json`);
  const result = spawnSync(
    process.execPath,
    [
      join(productDir, "acceptance", "run.mjs"),
      "--suite",
      suite,
      "--run-id",
      `typing-${suite}`,
      "--output",
      reportPath,
    ],
    {
      cwd: resolve(productDir, "..", ".."),
      encoding: "utf8",
      env: { ...process.env, GRAPH_ACCEPTANCE_ROOT: envRoot },
      timeout: 20 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  let report = null;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {}
  if (!report)
    throw new Error(
      `${suite} 在 ${productDir} 没有产出报告（exit ${result.status}）：${((result.stdout ?? "") + (result.stderr ?? "")).slice(-400)}`,
    );
  return {
    exit: result.status,
    cases: report.cases
      .map(({ id, status }) => ({ id, status }))
      .sort((x, y) => x.id.localeCompare(y.id)),
    // 失败信息只留档不参与比对（比对口径是 id 与 status）
    failures: report.cases
      .filter((c) => c.status !== "PASS")
      .map((c) => ({ id: c.id, message: String(c.message ?? "").slice(0, 300) })),
  };
}

export async function run({ run, rootDir }) {
  rootDir = resolve(rootDir);
  const cases = [];

  cases.push(
    await caseWrap(run, "backend-typescript-only", async () => {
      const leftovers = [
        ...readdirSync(join(PRODUCT_ROOT, "server")),
        ...readdirSync(join(PRODUCT_ROOT, "server", "lib")),
        ...readdirSync(join(PRODUCT_ROOT, "launcher")),
      ].filter((n) => n.endsWith(".mjs") || n.endsWith(".js"));
      if (leftovers.length) throw new Error(`残留 JS：${leftovers.join(",")}`);
      const tsc = spawnSync(
        process.execPath,
        [TSC, "-p", join(PRODUCT_ROOT, "tsconfig.typecheck.json"), "--noEmit"],
        { encoding: "utf8" },
      );
      if (tsc.status !== 0) throw new Error(`typecheck 失败：${(tsc.stdout ?? "").slice(0, 400)}`);
      const include = JSON.parse(
        readFileSync(join(PRODUCT_ROOT, "tsconfig.typecheck.json"), "utf8"),
      ).include.join(",");
      if (!/server/.test(include) || !/launcher/.test(include))
        throw new Error(`typecheck 未覆盖后端：${include}`);
      return { typecheck: "green", include };
    }),
  );

  cases.push(
    await caseWrap(run, "import-type-enforced", async () => {
      const offenders = [];
      const scan = (dir) => {
        for (const name of readdirSync(dir)) {
          const file = join(dir, name);
          if (statSync(file).isDirectory()) scan(file);
          else if (name.endsWith(".ts")) {
            const text = readFileSync(file, "utf8");
            for (const m of text.matchAll(
              /^import\s+(?!type\b)[^;]*from\s+["'][^"']*shared\/types(\.ts|\.js)?["']/gm,
            ))
              offenders.push(`${relative(PRODUCT_ROOT, file)}: ${m[0].slice(0, 80)}`);
          }
        }
      };
      for (const dir of ["server", "launcher", "web-src"]) scan(join(PRODUCT_ROOT, dir));
      if (offenders.length)
        throw new Error(
          `shared/types 存在非 import type 引入：${offenders.slice(0, 3).join("; ")}`,
        );
      // 实测开关生效：同配置下写一个普通 import 纯类型模块，tsc 必须报错（TS1484）。
      const probe = join(rootDir, `${run.suite}-probe`);
      rmSync(probe, { recursive: true, force: true });
      mkdirSync(join(probe, "shared"), { recursive: true });
      cpSync(join(PRODUCT_ROOT, "shared", "types.ts"), join(probe, "shared", "types.ts"));
      writeFileSync(
        join(probe, "probe.ts"),
        'import { Platform } from "./shared/types.ts";\nexport const p: Platform = "gitlab";\n',
        "utf8",
      );
      const options = JSON.parse(
        readFileSync(join(PRODUCT_ROOT, "tsconfig.json"), "utf8"),
      ).compilerOptions;
      writeFileSync(
        join(probe, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            ...options,
            noEmit: true,
            allowImportingTsExtensions: true,
            rootDir: ".",
            outDir: undefined,
          },
          include: ["probe.ts"],
        }),
        "utf8",
      );
      const tsc = spawnSync(process.execPath, [TSC, "-p", join(probe, "tsconfig.json")], {
        encoding: "utf8",
      });
      if (tsc.status === 0 || !/TS1484/.test(tsc.stdout ?? ""))
        throw new Error(
          `verbatimModuleSyntax 未拦住普通 import：exit ${tsc.status} ${(tsc.stdout ?? "").slice(0, 200)}`,
        );
      return { offenders: 0, probe: "TS1484" };
    }),
  );

  cases.push(
    await caseWrap(run, "ts-runs-on-packaged-node", async () => {
      // 每次现场构建隔离发行包，不借用旧包。
      const releaseDir = join(PRODUCT_ROOT, "dist-release", "acceptance-typing");
      const build = spawnSync(process.execPath, [join(PRODUCT_ROOT, "release", "build.mjs")], {
        encoding: "utf8",
        env: { ...process.env, GRAPH_RELEASE_DIR: releaseDir },
        timeout: 300000,
      });
      if (build.status !== 0)
        throw new Error(`隔离发行构建失败：${(build.stderr ?? "").slice(0, 300)}`);
      const pkgDir = join(releaseDir, "wayfinder-graph-windows");
      for (const entry of [
        join(pkgDir, "server", "index.ts"),
        join(pkgDir, "launcher", "launcher.ts"),
      ]) {
        const packaged = spawnSync(join(pkgDir, "runtime", "node.exe"), [entry, "--help"], {
          encoding: "utf8",
          timeout: 60000,
        });
        if (packaged.status !== 0)
          throw new Error(
            `打包 node.exe 运行 ${relative(pkgDir, entry)} 失败：${(packaged.stderr ?? "").slice(0, 200)}`,
          );
      }
      const version = spawnSync(join(pkgDir, "runtime", "node.exe"), ["--version"], {
        encoding: "utf8",
      }).stdout.trim();
      return { packagedNode: version };
    }),
  );

  const tmp = join(os.tmpdir(), `wayfinder-typing-${Date.now().toString(36)}`);
  const parentDir = join(tmp, "parent");
  const convertedDir = join(tmp, "converted");
  let worktreesReady = null;
  const ensureWorktrees = () => {
    if (worktreesReady) return worktreesReady;
    mkdirSync(tmp, { recursive: true });
    const parentFull = git(["rev-parse", `${PARENT_COMMIT}^{commit}`]);
    const convertedFull = git(["rev-parse", `${CONVERTED_COMMIT}^{commit}`]);
    if (git(["rev-parse", `${convertedFull}^`]) !== parentFull)
      throw new Error(`${PARENT_COMMIT} 不是 ${CONVERTED_COMMIT} 的父提交`);
    extractCommit(parentFull, parentDir);
    extractCommit(convertedFull, convertedDir);
    worktreesReady = {
      parent: join(parentDir, "products", "graph"),
      converted: join(convertedDir, "products", "graph"),
      parentFull,
      convertedFull,
    };
    return worktreesReady;
  };

  try {
    cases.push(
      await caseWrap(run, "web-build-byte-identical-across-conversion", async () => {
        const w = ensureWorktrees();
        // 构建在各自的独立副本里做：构建会清空 web/，不能动后端等价比对要用的那两棵树。
        const parentWeb = join(tmp, "parent-web");
        const convertedWeb = join(tmp, "converted-web");
        extractCommit(w.parentFull, parentWeb);
        extractCommit(w.convertedFull, convertedWeb);
        const parentProduct = join(parentWeb, "products", "graph");
        const convertedProduct = join(convertedWeb, "products", "graph");
        const parent = buildWebAt(parentProduct);
        const converted = buildWebAt(convertedProduct);
        const diffs = diffDirectories(join(parentProduct, "web"), join(convertedProduct, "web"));
        const tolerated = [];
        const untolerated = [];
        for (const d of diffs) {
          const t =
            d.kind === "content"
              ? classifyRetainedImports(
                  readFileSync(join(parentProduct, "web", d.file), "utf8"),
                  readFileSync(join(convertedProduct, "web", d.file), "utf8"),
                  d.file,
                )
              : null;
          if (t) tolerated.push(...t);
          else untolerated.push(d);
        }
        run.addJson("web-build-boundary.json", {
          parentCommit: w.parentFull,
          convertedCommit: w.convertedFull,
          parent,
          converted,
          diffs,
          tolerated,
          untolerated,
        });
        if (untolerated.length)
          throw new Error(
            `转换前后 build:web 产物不一致（${untolerated.length} 个文件）：${untolerated
              .slice(0, 2)
              .map((d) => `${d.file}:${d.line ?? ""} ${d.parent ?? d.kind} → ${d.converted ?? ""}`)
              .join(" | ")}`,
          );
        return {
          hash: parent.hash.slice(0, 16),
          convertedHash: converted.hash.slice(0, 16),
          identical: diffs.length === 0,
          toleratedDiffs: tolerated.map(
            (t) =>
              `${t.file}:${t.line} 保留未使用导入 ${t.retainedUnused.join(",")}（${t.module}）`,
          ),
        };
      }),
    );

    cases.push(
      await caseWrap(run, "backend-behavior-equivalence", async () => {
        const w = ensureWorktrees();
        const results = { parent: {}, converted: {} };
        for (const suite of BACKEND_SUITES) {
          results.parent[suite] = runSuiteAt(w.parent, suite, join(tmp, "env-parent", suite));
          results.converted[suite] = runSuiteAt(
            w.converted,
            suite,
            join(tmp, "env-converted", suite),
          );
        }
        run.addJson("backend-equivalence.json", {
          parentCommit: w.parentFull,
          convertedCommit: w.convertedFull,
          results,
        });
        const mismatches = [];
        for (const suite of BACKEND_SUITES) {
          const a = JSON.stringify(results.parent[suite].cases);
          const b = JSON.stringify(results.converted[suite].cases);
          if (a !== b) mismatches.push(`${suite}: 父 ${a} ≠ 转换 ${b}`);
        }
        if (mismatches.length)
          throw new Error(`断言结果集不一致：${mismatches.join(" | ").slice(0, 600)}`);
        const counts = Object.fromEntries(
          BACKEND_SUITES.map((s) => [
            s,
            `${results.converted[s].cases.filter((c) => c.status === "PASS").length}/${results.converted[s].cases.length}`,
          ]),
        );
        return { identical: true, passPerSuite: counts };
      }),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return { cases };
}
