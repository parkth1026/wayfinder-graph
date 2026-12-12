// 仅注入测试后端替换 backend.json 时遇到的文件系统错误。
if (process.argv.includes("--data-dir") && process.env.CONFIG_LOCK) {
  const fs = require("node:fs");
  const { join } = require("node:path");
  const { syncBuiltinESMExports } = require("node:module");
  const file = join(process.argv[process.argv.indexOf("--data-dir") + 1], "backend.json");
  const original = fs.readFileSync(file);
  const log = join(process.env.TEMP, "backend-lock.jsonl");
  const { code, failures } = JSON.parse(process.env.CONFIG_LOCK);
  const rename = fs.renameSync;
  let count = 0;
  fs.renameSync = (from, to) => {
    if (to === file) {
      const blocked = ++count <= failures;
      fs.appendFileSync(log, JSON.stringify({ pid: process.pid, code: blocked ? code : null,
        at: Date.now(), original: fs.readFileSync(file).equals(original) }) + "\n");
      if (blocked) throw Object.assign(new Error(code), { code, syscall: "rename" });
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
}
