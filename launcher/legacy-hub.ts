import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireDataDir, hasHubBinding } from "../server/lib/data-dir-owner.ts";
import { FileLogger } from "../server/lib/logger.ts";
import { readHubRuntime, runtimeDirPath } from "../server/lib/registry.ts";
import { pidAlive } from "../server/lib/runtime.ts";
import type { HubHealthResponse } from "../shared/types.ts";

// SHA-256 of hub/hub.ts (LF) in RC03 and 31e7b0d.
const legacyEntries = new Set([
  "4fa5600bcad2775de53899abbb57a7eca7c89e6087983eeef67293f6d4fd5dc3",
  "73623a734f1bb79fde065059ab095c8b6cfe1b987dbde4e612d7ae05510f74eb",
]);

function hasStandaloneScript(argv: string[]) {
  const entry = argv.at(-1);
  if (!entry || entry.startsWith("-") || !/\.[cm]?js$/i.test(entry)) return false;
  // The parent may have a different cwd. Inspect syntax only, never resolve or execute its path.
  const parts = entry.replace(/^(?:[a-z]:|\.)[\\/]/i, "").split(/[\\/]/);
  if (parts.some(part => !part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))) return false;
  return argv.slice(0, -1).every(arg => {
    if (["--no-warnings", "--node-snapshot", "--experimental-addon-modules"].includes(arg)) return true;
    // A separate option value could consume the apparent script.
    if (!/^--[a-z][a-z0-9-]*=.+$/.test(arg)) return false;
    return !/^--(?:eval|print|import|require|loader|experimental-loader|run|entry-url)=/.test(arg) &&
      !/^--(?:env-file(?:-if-exists)?|experimental-(?:default-)?config-file|snapshot-blob|build-snapshot(?:-config)?|experimental-sea-config)=/.test(arg);
  });
}

function inspectProcess(root: string, pid: number, port: number) {
  const start = performance.now();
  function failed(reason: string) {
    const elapsedMs = Math.round(performance.now() - start);
    new FileLogger(join(root, "logs"), "hub").warn("legacy", "probe", { reason, elapsedMs });
    return null;
  }
  const system = process.env.SystemRoot;
  if (!system) return failed("NO_SYSTEM_ROOT");
  const result = spawnSync(join(system, "System32/WindowsPowerShell/v1.0/powershell.exe"), [
    "-NoProfile", "-NonInteractive", "-Command", [
      "$ErrorActionPreference='Stop'",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
      "$network=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()",
      "function ListenerAddresses { $network.GetActiveTcpListeners().Where({ $_.Port -eq [int]$env:WF_PORT }).Address.IPAddressToString | Sort-Object }",
      "$before=(ListenerAddresses) -join ','",
      "if ($before) {",
      "  $owner=[PowerShell]::Create().AddScript({",
      '    Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "State=2 AND LocalPort=$env:WF_PORT" -ErrorAction Stop',
      "  })",
      "  $job=$owner.BeginInvoke()",
      "}",
      "try {",
      '  $p=Get-CimInstance Win32_Process -Filter "ProcessId=$env:WF_PID"',
      "  if ($before) {",
      "    $tcp=$owner.EndInvoke($job)",
      "    if ($owner.HadErrors) { return 'OWNER_QUERY_FAILED' }",
      "  }",
      "} finally { if ($before) { $owner.Dispose() } }",
      "if (!$p.CommandLine -or !$p.ExecutablePath) { return 'NO_PROCESS_INFO' }",
      "$listening=$false",
      "if ($before) {",
      "  if (($tcp.LocalAddress | Sort-Object) -join ',' -ne $before) { return 'SNAPSHOT_MISMATCH' }",
      "  $local=@($tcp | Where-Object { $_.LocalAddress -eq '127.0.0.1' })",
      "  $listening=$local.Count -eq 1 -and $local[0].OwningProcess -eq $p.ProcessId",
      "}",
      "if (((ListenerAddresses) -join ',') -ne $before) { return 'SNAPSHOT_MISMATCH' }",
      "@{ image=$p.ExecutablePath; command=$p.CommandLine; occupied=[bool]$before; listening=$listening } | ConvertTo-Json -Compress",
    ].join("\n"),
  ], {
    windowsHide: true, encoding: "utf8", timeout: 3500,
    env: { SystemRoot: system, WF_PID: String(pid), WF_PORT: String(port) },
  });
  if (result.error) return failed("code" in result.error && result.error.code === "ETIMEDOUT" ? "ETIMEDOUT" : "SPAWN");
  if (result.signal) return failed("SIGNAL");
  if (result.status !== 0) return failed("EXIT_" + result.status);
  const output = result.stdout.trim();
  if (!output) return failed("EMPTY");
  if (output === "NO_PROCESS_INFO" || output === "SNAPSHOT_MISMATCH" || output === "OWNER_QUERY_FAILED") return failed(output);
  let info;
  try {
    info = JSON.parse(output);
  } catch {
    return failed("PARSE");
  }
  const { image, command, occupied, listening } = info ?? {};
  if (typeof image !== "string" || !image || typeof command !== "string" || !command.trim() ||
      typeof occupied !== "boolean" || typeof listening !== "boolean") return failed("INVALID_INFO");
  const unrelated = !/--data-root|\bhub\.[cm]?[jt]s\b/i.test(command);
  if (!occupied && unrelated) return { stale: true } as const;
  if (!listening) return failed("NO_IPV4_OWNER");
  // Accept only whole, unescaped arguments emitted by Node for Windows paths.
  const args = command.match(/"[^"\r\n]*"|[^\s"]+/g);
  if (!args || args.join(" ") !== command || command.includes('\\"')) return failed("COMMAND_FORMAT");
  const [exe, ...argv] = args.map(arg => arg.replace(/^"|"$/g, ""));
  if (exe?.toLowerCase() !== image.toLowerCase()) return failed("IMAGE_MISMATCH");
  const caller = unrelated && pid === process.ppid && image.toLowerCase() === process.execPath.toLowerCase() &&
    hasStandaloneScript(argv);
  return { stale: false, image, argv, caller } as const;
}

function sameDirectory(a: string, b: string) {
  const x = statSync(a, { bigint: true });
  const y = statSync(b, { bigint: true });
  return x.isDirectory() && y.isDirectory() && x.dev !== 0n && x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
}

export async function prepareLegacyHub(root: string) {
  const record = readHubRuntime(root);
  if (process.platform !== "win32" || record?.phase !== "ready" || !pidAlive(record.pid)) return;
  const { pid, port, productVersion } = record;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || await hasHubBinding(pid, port)) return;
  const listener = inspectProcess(root, pid, port);
  if (!listener) return;
  const unchanged = () => JSON.stringify(readHubRuntime(root)) === JSON.stringify(record);
  const url = "http://127.0.0.1:" + port + "/api/hub/";
  const healthResponse = listener.stale ? null : await fetch(url + "health", {
    redirect: "manual", signal: AbortSignal.timeout(1200),
  }).catch(() => null);
  if (listener.stale || (listener.caller && !healthResponse)) {
    const dir = runtimeDirPath(root);
    const lock = await acquireDataDir(dir);
    try {
      if (unchanged()) unlinkSync(join(dir, "hub.json"));
    } finally {
      await lock.release();
    }
    return;
  }
  if (!healthResponse?.ok) return;
  const health = await healthResponse.json().catch(() => null) as HubHealthResponse | null;
  const { image, argv } = listener;
  const [entry, option, data] = argv;
  const pinned = Number(process.env.GRAPH_HUB_PORT ?? 0);
  if ((pinned !== 0 && pinned !== port) || !health?.ok || health.pid !== pid || health.port !== port ||
      health.productVersion !== productVersion ||
      argv.length !== 3 || !entry || !/^[a-z]:\\.+\\hub\\hub\.ts$/i.test(entry) ||
      basename(image).toLowerCase() !== "node.exe" || option !== "--data-root" || !data ||
      !/^[a-z]:\\/i.test(data)) return;
  try {
    if (!sameDirectory(data, root)) return;
    const digest = createHash("sha256").update(readFileSync(entry, "utf8").replaceAll("\r\n", "\n")).digest("hex");
    if (!legacyEntries.has(digest)) return;
  } catch {
    return;
  }
  if (!unchanged() || !pidAlive(pid)) return;
  const response = await fetch(url + "shutdown", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error("旧版 Hub 未接受让位");
  const deadline = Date.now() + 3000;
  while (pidAlive(pid) && Date.now() < deadline) await delay(30);
  if (pidAlive(pid)) throw new Error("旧版 Hub 尚未退出，保留原登记");
}
