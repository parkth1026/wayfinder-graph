if (process.argv.includes("--data-root") && process.env.HUB_LOCK) {
  const fs = require("node:fs");
  const { join } = require("node:path");
  const { syncBuiltinESMExports } = require("node:module");
  const root = process.argv[process.argv.indexOf("--data-root") + 1];
  const file = join(root, "runtime", "hub.json");
  const { failures, code, pause } = JSON.parse(process.env.HUB_LOCK);
  const rename = fs.renameSync;
  const write = fs.writeFileSync;
  let count = 0;
  fs.writeFileSync = (target, data, options) => {
    write(target, data, options);
    if (pause && String(data).includes('"phase": "ready"')) {
      write(join(root, "staged"), "");
      const deadline = Date.now() + 10000;
      const flag = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(join(root, "resume"))) {
        if (Date.now() > deadline) throw new Error("stage timeout");
        Atomics.wait(flag, 0, 0, 10);
      }
    }
  };
  fs.renameSync = (from, to) => {
    if (to === file) {
      fs.appendFileSync(join(root, "attempts"), JSON.stringify({
        pid: process.pid, from, previous: fs.readFileSync(file, "utf8"),
      }) + "\n");
      if (++count <= failures) throw Object.assign(new Error(code), { code, syscall: "rename" });
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
}
