// 独立写盘审计（验收预加载，不进产品）：node --import <本文件> server/index.ts。
// 包住 node:fs 的写入与改名，统计落到 snapshots/<projectId>.json 的写盘次数，写到 GRAPH_FS_AUDIT_FILE。
// 「单轮写盘 ≤1」这条确定性门禁据此核对，不依赖产品自报的 writeCount（绕过 persist() 的写入同样被数到）。
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const auditFile = process.env.GRAPH_FS_AUDIT_FILE;

if (auditFile) {
  const original = {
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
    appendFileSync: fs.appendFileSync,
    copyFileSync: fs.copyFileSync,
    writeFile: fs.promises.writeFile,
    rename: fs.promises.rename,
  };
  const state = { pid: process.pid, snapshotWrites: 0, byFile: {} };
  const isSnapshot = (target) =>
    typeof target === "string" && /[\\/]snapshots[\\/][^\\/]+\.json$/.test(target);
  const record = (target) => {
    if (!isSnapshot(target)) return;
    state.snapshotWrites += 1;
    state.byFile[target] = (state.byFile[target] ?? 0) + 1;
    original.writeFileSync.call(fs, auditFile, JSON.stringify(state), "utf8");
  };
  fs.writeFileSync = function (file, ...rest) {
    const result = original.writeFileSync.call(this, file, ...rest);
    record(file);
    return result;
  };
  fs.appendFileSync = function (file, ...rest) {
    const result = original.appendFileSync.call(this, file, ...rest);
    record(file);
    return result;
  };
  fs.copyFileSync = function (from, to, ...rest) {
    const result = original.copyFileSync.call(this, from, to, ...rest);
    record(to);
    return result;
  };
  fs.renameSync = function (from, to) {
    const result = original.renameSync.call(this, from, to);
    record(to);
    return result;
  };
  fs.promises.writeFile = async function (file, ...rest) {
    const result = await original.writeFile.call(this, file, ...rest);
    record(file);
    return result;
  };
  fs.promises.rename = async function (from, to) {
    const result = await original.rename.call(this, from, to);
    record(to);
    return result;
  };
  syncBuiltinESMExports();
  original.writeFileSync.call(fs, auditFile, JSON.stringify(state), "utf8");
}

/** 读审计计数（测试侧）。 */
export function readFsAudit(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { snapshotWrites: 0, byFile: {} };
  }
}
