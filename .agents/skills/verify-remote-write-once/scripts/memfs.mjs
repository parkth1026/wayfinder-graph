// verify-remote-write-once 的默认内存文件系统。
// 只接管临时分区目录（root 之下）的 5 个同步调用，语义与 node:fs 相同：写、原子改名（覆盖目标）、读、存在性、建目录。
// 目录之外的路径原样转发给 node:fs。目的只是省掉真实磁盘的写入耗时；产品代码不变。
import * as real from "node:fs";
import { sep } from "node:path";

const files = new Map();
const dirs = new Set();
let root = null;

export function setMemfsRoot(value) {
  root = value;
}

// 释放一次回放写下的全部文件。回放之间文件系统一直活着，不释放就会越积越多。
// 只认这个目录自己和它的直接子路径：run-1 不是 run-10 的父目录，不能用前缀匹配。
export function forget(dir) {
  const inside = (path) => path === dir || path.startsWith(dir + sep);
  for (const path of [...files.keys(), ...dirs]) if (inside(path)) {
    files.delete(path);
    dirs.delete(path);
  }
}

const scoped = (path) => root !== null && String(path).startsWith(root);
const missing = (path) => Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT", errno: -4058 });

export function writeFileSync(path, data, options) {
  if (!scoped(path)) return real.writeFileSync(path, data, options);
  files.set(String(path), Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data), typeof options === "string" ? options : "utf8"));
}

export function renameSync(from, to) {
  if (!scoped(from)) return real.renameSync(from, to);
  if (!files.has(String(from))) throw missing(from);
  files.set(String(to), files.get(String(from)));
  files.delete(String(from));
}

export function readFileSync(path, encoding) {
  if (!scoped(path)) return real.readFileSync(path, encoding);
  const data = files.get(String(path));
  if (!data) throw missing(path);
  if (encoding == null) return Buffer.from(data);
  return data.toString(typeof encoding === "string" ? encoding : encoding.encoding);
}

export function existsSync(path) {
  if (!scoped(path)) return real.existsSync(path);
  return files.has(String(path)) || dirs.has(String(path));
}

export function mkdirSync(path, options) {
  if (!scoped(path)) return real.mkdirSync(path, options);
  dirs.add(String(path));
}
