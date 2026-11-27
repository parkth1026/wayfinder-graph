import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const dir = resolve(".aes-agents/graph-acceptance", `launcher-check-${Date.now()}`);
mkdirSync(dir, { recursive: true });
copyFileSync(
  join(
    resolve(process.env.GRAPH_RELEASE_DIR ?? "products/graph/dist-release"),
    "wayfinder-graph-windows",
    "WayfinderGraph.cmd",
  ),
  join(dir, "WayfinderGraph.cmd"),
);
const result = spawnSync("cmd.exe", ["/d", "/c", join(dir, "WayfinderGraph.cmd")], {
  cwd: dir,
  input: "http://git.51vr.local\r\n0\r\n\r\n",
  encoding: "utf8",
  timeout: 5000,
  windowsHide: true,
});
const output = result.stdout + result.stderr;
writeFileSync(join(dir, "output.txt"), output);
assert.ok(output.includes("Extract the entire ZIP"), output);
assert.ok(
  !output.includes("GitLab 地址（例如"),
  "incomplete package must fail before asking for GitLab URL",
);
assert.equal(result.status, 2);
console.log("PASS incomplete-package-diagnostic " + dir);
