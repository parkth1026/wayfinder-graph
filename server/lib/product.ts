// 产品身份单一源：名字、版本与 User-Agent 都从这里取。
// 版本唯一来源是 package.json（开发布局）；发行包内没有 package.json，读 MANIFEST.json
// 的 productVersion（构建时同样取自 package.json，两者由验收对账逐字一致）。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  const packageFile = join(here, "..", "..", "package.json");
  if (existsSync(packageFile)) {
    try {
      return String(JSON.parse(readFileSync(packageFile, "utf8")).version ?? "0.0.0");
    } catch {
      /* 堕入 MANIFEST 分支 */
    }
  }
  const manifestFile = join(here, "..", "..", "MANIFEST.json");
  if (existsSync(manifestFile)) {
    try {
      return String(JSON.parse(readFileSync(manifestFile, "utf8")).productVersion ?? "0.0.0");
    } catch {
      /* 包装损毁时给出版本未知而不是拒启 */
    }
  }
  return "0.0.0";
}

export const PRODUCT_NAME = "wayfinder-graph";
export const PRODUCT_VERSION = readVersion();
export const USER_AGENT = `${PRODUCT_NAME}/${PRODUCT_VERSION}`;
