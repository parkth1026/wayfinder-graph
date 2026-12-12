// 只延长隔离后端的退出阶段。监听端口已关闭，PID 尚存活。
if (process.argv.includes("--data-dir")) {
  const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms));
  process.on("exit", () => wait(process.env.EXIT_DELAY_MS));
  if (process.env.EXIT_RECORD_DELAY_MS || process.env.RUNTIME_LOCK) {
    const fs = require("node:fs");
    const { join } = require("node:path");
    const { syncBuiltinESMExports } = require("node:module");
    const file = join(process.argv[process.argv.indexOf("--data-dir") + 1], "runtime.json");
    const lock = JSON.parse(process.env.RUNTIME_LOCK ?? "null");
    let attempts = 0;
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === file) {
        const record = JSON.parse(fs.readFileSync(from));
        if (record.exitedAt && process.env.EXIT_RECORD_DELAY_MS) wait(process.env.EXIT_RECORD_DELAY_MS);
        if (lock && record.shutdownRequestedAt && !!record.exitedAt === !!lock.final &&
            !fs.existsSync(join(process.env.TEMP, "unlock")) && ++attempts <= lock.failures)
          throw Object.assign(new Error(lock.code), { code: lock.code, syscall: "rename" });
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
  }
}
