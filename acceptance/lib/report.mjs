// 运行证据收集（D-03/D-04）：截图/JSON/日志写入本次 run 目录，登记 SHA256 与证据 kind；不含凭据。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";

export class Run {
  constructor(suite, runId, rootDir) {
    this.suite = suite;
    this.runId = runId;
    this.rootDir = rootDir;
    this.artifacts = [];
    this.assertions = [];
    this.startedAt = new Date().toISOString();
  }

  addJson(name, value, kind) {
    const rel = `${this.suite}/${name}`;
    const file = join(this.rootDir, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    const content = JSON.stringify(value, null, 1);
    writeFileSync(file, content, "utf8");
    this.artifacts.push({ path: rel, sha256: sha256(content), kind: kind ?? "auxiliary" });
    return rel;
  }

  addText(name, content, kind) {
    const rel = `${this.suite}/${name}`;
    const file = join(this.rootDir, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content, "utf8");
    this.artifacts.push({ path: rel, sha256: sha256(String(content)), kind: kind ?? "auxiliary" });
    return rel;
  }

  addBinary(name, buffer, kind) {
    const rel = `${this.suite}/${name}`;
    const file = join(this.rootDir, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, buffer);
    this.artifacts.push({ path: rel, sha256: sha256(buffer), kind: kind ?? "auxiliary" });
    return rel;
  }

  async screenshot(page, name) {
    const buffer = await page.screenshot({ fullPage: false });
    return this.addBinary(name.endsWith(".png") ? name : `${name}.png`, buffer, "screenshot");
  }

  /** 子进程输出留档（启动器/后端 stdout+stderr，证明真实进程行为）。 */
  addProcessLog(name, chunks) {
    const text = (Array.isArray(chunks) ? chunks : [chunks]).join("");
    return this.addText(name, text, "process-log");
  }

  /** 记录单条断言明细（case id + 描述 + 结果），最终落 assertions.json。 */
  assert(caseId, description, passed, detail) {
    this.assertions.push({
      caseId,
      description,
      passed: Boolean(passed),
      ...(detail !== undefined ? { detail } : {}),
    });
    if (!passed) throw new Error(`assertion failed: ${description}${detail ? ` | ${detail}` : ""}`);
    return true;
  }

  registerExisting(absPath, kind) {
    const rel = relative(this.rootDir, absPath);
    if (rel.startsWith("..") || isAbsolute(rel))
      throw new Error(`artifact outside run dir: ${absPath}`);
    this.artifacts.push({ path: rel, sha256: sha256File(absPath), kind: kind ?? "auxiliary" });
    return rel;
  }
}

import { readFileSync } from "node:fs";

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

export function assertEqual(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `assertion failed (${label}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}
