// 前端构建：tsc 编译 web-src(+shared) 到 dist-web，再摊平拷贝为 web/ 布局并附静态资源。
// shared/types.ts 只含类型（编译产物为空壳），不进入 web/——保证 web/ 文件集与历史布局逐字节一致。
import { cpSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = join(here, "..");
const OUT_DIR = join(PRODUCT_ROOT, "dist-web");
const WEB_DIR = join(PRODUCT_ROOT, "web");

const tscEntry = join(PRODUCT_ROOT, "node_modules", "typescript", "bin", "tsc");
const tsc =
  tscEntry.endsWith(".js") || (await import("node:fs")).existsSync(`${tscEntry}.js`)
    ? tscEntry.endsWith(".js")
      ? tscEntry
      : `${tscEntry}.js`
    : tscEntry;

const build = spawnSync(process.execPath, [tsc, "-p", join(PRODUCT_ROOT, "tsconfig.json")], {
  stdio: "inherit",
});
if (build.status !== 0) process.exit(1);

mkdirSync(WEB_DIR, { recursive: true });
for (const existing of readdirSync(WEB_DIR)) {
  if (existing.endsWith(".js") && existing !== "sw.js") {
    rmSync(join(WEB_DIR, existing), { force: true });
  }
}
for (const name of readdirSync(join(OUT_DIR, "web-src"))) {
  if (name.endsWith(".js") && name !== "types.js") {
    cpSync(join(OUT_DIR, "web-src", name), join(WEB_DIR, name));
  }
}
cpSync(join(PRODUCT_ROOT, "web-src", "index.html"), join(WEB_DIR, "index.html"));
const sheets = ["styles", "shell", "board", "graph", "reader"];
const styles = sheets.map(name => readFileSync(join(PRODUCT_ROOT, "web-src", name + ".css"), "utf8").trimEnd());
writeFileSync(join(WEB_DIR, "styles.css"), styles.join("\n\n") + "\n");
// Service Worker 必须是独立脚本且与页面同源（离线壳，G'3）；不经 tsc（WebWorker 与 DOM 类型库互斥）。
const shell = ["./", "./index.html", "./styles.css",
  ...readdirSync(WEB_DIR).filter(name => name.endsWith(".js") && name !== "sw.js").sort().map(name => "./" + name)];
const worker = readFileSync(join(PRODUCT_ROOT, "web-src", "sw.js"), "utf8");
writeFileSync(join(WEB_DIR, "sw.js"), worker.replace("[/* SHELL_FILES */]", () => JSON.stringify(shell)));
rmSync(OUT_DIR, { recursive: true, force: true });
