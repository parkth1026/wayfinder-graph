const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { spawn } = cp;
const { join } = require("node:path");

if (require.main === module) {
  const slots = JSON.parse(require("node:fs").readFileSync(join(process.env.TEMP, "slots.json")));
  let input = "";
  process.stdin.on("data", chunk => { input += chunk; });
  process.stdin.on("end", () => {
    const { op, target } = JSON.parse(input);
    if (op === "enumerate")
      console.log(JSON.stringify({ ok: true, slots: Object.keys(slots).map(target => ({ type: 1, target })) }));
    else if (op === "read" && Object.hasOwn(slots, target))
      console.log(JSON.stringify({ ok: true, token: slots[target] }));
    else process.exitCode = 1;
  });
} else {
  // Replace only the Windows credential subprocess. Both the Hub and the probe use it.
  cp.spawn = (command, args, options) => {
    if (!/powershell/i.test(command)) return spawn(command, args, options);
    if (!args.at(-1).endsWith("wincred.ps1")) throw Error("unexpected PowerShell request");
    return spawn(process.execPath, [__filename], { ...options, env: { TEMP: process.env.TEMP, SystemRoot: process.env.SystemRoot } });
  };
  syncBuiltinESMExports();
}
