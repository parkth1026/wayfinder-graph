import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";

// Stage on the target volume. Backups survive an unsuccessful rollback.
async function move(src, dest) {
  // Windows can deny a directory rename while a reader still holds a staged file.
  const retries = process.platform === "win32" ? 20 : 10;
  for (let tries = 0; ; tries++) {
    try {
      return await rename(src, dest);
    } catch (error) {
      if (tries >= retries || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      await delay(50 * (tries + 1));
    }
  }
}

export async function publish(parent, names, prepare) {
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, "build-"));
  const undo = [];
  let keepBackup = false;
  try {
    prepare(stage);
    for (const [src, dest] of names) {
      const backup = join(stage, "previous-" + src);
      if (existsSync(dest)) {
        await move(dest, backup);
        undo.push(() => move(backup, dest));
      }
      const file = join(stage, src);
      await move(file, dest);
      undo.push(() => move(dest, file));
    }
  } catch (error) {
    try {
      for (const restore of undo.reverse()) await restore();
    } catch (rollback) {
      keepBackup = true;
      throw new AggregateError([error, rollback], "恢复失败，保留上一版文件于 " + stage);
    }
    throw error;
  } finally {
    if (!keepBackup) rmSync(stage, { recursive: true, force: true, maxRetries: 5 });
  }
}
