// 目录内容哈希：路径（POSIX 归一）+ 逐文件字节，与 release/build.mjs / ux-release 的 directoryHash 同一算法。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export function directoryHash(dir) {
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const file = join(current, name);
      if (statSync(file).isDirectory()) walk(file);
      else
        hash
          .update(relative(dir, file).split("\\").join("/"))
          .update("\0")
          .update(readFileSync(file))
          .update("\0");
    }
  };
  walk(resolve(dir));
  return hash.digest("hex");
}

if (process.argv[1] && process.argv[2]) {
  console.log(directoryHash(process.argv[2]));
}
