const args = process.argv.slice(2);
const simulator = new URL(process.env.SIMULATOR);
const host = args[args.indexOf("--hostname") + 1];
if (!args.includes("-i") || simulator.hostname !== "127.0.0.1" || simulator.host !== host) process.exit(2);
const url = new URL("/" + args.at(-1), simulator);
if (url.origin !== simulator.origin) process.exit(2);
const token = process.env.GH_TOKEN ?? process.env.GITLAB_TOKEN;
async function run() {
let body;
if (args.includes("--input")) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  body = Buffer.concat(chunks);
}
const headers = { authorization: "Bearer " + token, "x-simulator": "cli" };
for (const arg of args) {
  if (/^if-none-match:/i.test(arg)) headers["if-none-match"] = arg.split(": ")[1];
}
await fetch(url, { redirect: "error", method: args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET",
  headers, body,
}).then(async res => {
  const fields = Array.from(res.headers, ([k, v]) => k + ": " + v);
  console.log(["HTTP/1.1 " + res.status + " " + res.statusText, ...fields, "", await res.text()].join("\r\n"));
  process.exitCode = Number(!res.ok);
});
}
run();
