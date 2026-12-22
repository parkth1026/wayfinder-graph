import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { publish } from "./publish.mjs";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "web-src");
const web = join(root, "web");
const asset = name => readFileSync(join(src, name), "utf8").replaceAll("\r\n", "\n");

function writeNotices(output, metadata) {
  const packages = new Set(["tailwindcss", "marked"]);
  for (const entry of Object.values(metadata.outputs)) {
    for (const [file, input] of Object.entries(entry.inputs)) {
      const pkg = file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
      if (pkg && input.bytesInOutput > 0) packages.add(pkg);
    }
  }
  const notices = ["shadcn/ui\n" + asset("studio/ui/LICENSE.md")];
  for (const name of [...packages].sort()) {
    const dir = join(root, "node_modules", name);
    const license = readdirSync(dir).find(file => /^licen[sc]e(?:\.(?:md|txt))?$/i.test(file));
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const text = license ? readFileSync(join(dir, license), "utf8") : [pkg.author, pkg.license].join(" · ");
    notices.push(name + " " + pkg.version + "\n" + text.replaceAll("\r\n", "\n"));
  }
  writeFileSync(join(output,"THIRD-PARTY-NOTICES.txt"), notices.join("\n\n"));
}

function buildComponents(output, stage) {
  const directory = join(src, "studio");
  const bundle = buildSync({
    absWorkingDir: root, entryPoints: [join(directory, "studio.jsx")], outfile: join(output, "studio.js"),
    alias: { "@": directory, cn: join(directory, "cn.js") },
    format: "esm", bundle: true, minify: true, target: "es2022", jsx: "automatic", legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' }, metafile:true,
  });
  writeNotices(output, bundle.metafile);
  const cli = join(root, "node_modules/@tailwindcss/cli/dist/index.mjs");
  const css = join(stage, "utilities.css");
  const result = spawnSync(process.execPath, [cli, "-i", "theme.css", "-o", css, "--minify"], {
    cwd: directory, stdio: "inherit", windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("工作台样式编译失败");
  return readFileSync(css, "utf8");
}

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
  for (const name of scripts) {
    if (name === "reader-markdown.js" || name === "graph-simulation.js") {
      buildSync({ entryPoints: [join(modules, name)], outfile: join(output, name),
        format: "esm", bundle: true, packages: "bundle", target: "es2022", legalComments: "eof",
        minify: true, nodePaths: [join(root, "node_modules")] });
    } else cpSync(join(modules, name), join(output, name));
  }
  const utilities = buildComponents(output, stage);
  scripts.push("studio.js");
  writeFileSync(join(output, "index.html"), asset("index.html"));
  const sheets = ["styles", "shell", "board", "graph", "reader"];
  const styles = sheets.map(name => asset(name + ".css").trimEnd());
  const css = ["@layer native, theme, base, components, utilities;", "@layer native {", ...styles, "}",
    utilities, asset("studio/atlas.css"), asset("workspace.css")];
  writeFileSync(join(output, "styles.css"), css.join("\n\n").replace(/[ \t]+$/gm,"").trimEnd() + "\n");

  const shell = ["./", "./index.html", "./styles.css", ...scripts.map(name => "./" + name)];
  const worker = asset("sw.js");
  writeFileSync(join(output, "sw.js"), worker.replace("[/* SHELL_FILES */]", () => JSON.stringify(shell)));
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await publish(join(root, "data", "tmp"), [["web", web]], buildWeb);
