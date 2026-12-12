import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { publish } from "./publish.mjs";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "web-src");
const web = join(root, "web");
const asset = name => readFileSync(join(src, name), "utf8").replaceAll("\r\n", "\n");

export function buildWeb(stage) {
  const compiled = join(stage, "compiled");
  const output = join(stage, "web");
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  const build = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json"), "--outDir", compiled], {
    stdio: "inherit",
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error("TypeScript 编译失败");

  mkdirSync(output);
  const modules = join(compiled, "web-src");
  const scripts = readdirSync(modules).filter(n => n.endsWith(".js") && n !== "types.js").sort();
  for (const name of scripts) cpSync(join(modules, name), join(output, name));
  writeFileSync(join(output, "index.html"), asset("index.html"));
  const sheets = ["styles", "shell", "board", "graph", "reader"];
  const styles = sheets.map(name => asset(name + ".css").trimEnd());
  writeFileSync(join(output, "styles.css"), styles.join("\n\n") + "\n");

  const shell = ["./", "./index.html", "./styles.css", ...scripts.map(name => "./" + name)];
  const worker = asset("sw.js");
  writeFileSync(join(output, "sw.js"), worker.replace("[/* SHELL_FILES */]", () => JSON.stringify(shell)));
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await publish(join(root, "data", "tmp"), [["web", web]], buildWeb);
