// runtime.json：供启动器/验收核对实际 pid 与端口，并记录退出与心跳，用于识别「上次后端没有留下退出记录」。
// 不含任何凭据；不写 dataDir 等绝对路径（文件位于数据目录内，包放在任意位置都不得回写宿主绝对路径）。
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface RuntimeRecord {
  pid: number;
  port?: number;
  platform?: string;
  backendId?: string;
  productVersion?: string;
  startedAt: string;
  heartbeatAt?: string;
  shutdownRequestedAt?: string;
  exitedAt?: string;
  exitReason?: string;
}

export function runtimeFile(dataDir: string): string {
  return join(dataDir, "runtime.json");
}

export function readRuntime(dataDir: string): RuntimeRecord | null {
  try {
    return JSON.parse(readFileSync(runtimeFile(dataDir), "utf8")) as RuntimeRecord;
  } catch {
    return null;
  }
}

export function writeRuntime(dataDir: string, record: RuntimeRecord): void {
  const file = runtimeFile(dataDir);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** 进程是否仍在（signal 0 只做存在性检查，不发送任何信号、不终止进程）。 */
export function pidAlive(pid: number | undefined | null): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/** 上一次运行没有退出记录且进程已不在 → 视为被外部结束或崩溃（强杀、断电、蓝屏都不给进程留遗言的机会）。 */
export function detectUncleanExit(dataDir: string, currentPid: number): RuntimeRecord | null {
  if (!existsSync(runtimeFile(dataDir))) return null;
  const previous = readRuntime(dataDir);
  if (!previous || previous.exitedAt || previous.pid === currentPid) return null;
  if (pidAlive(previous.pid)) return null;
  return previous;
}
