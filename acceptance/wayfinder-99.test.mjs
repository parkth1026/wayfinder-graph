import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import * as protocol from "../scripts/wayfinder-99.mjs";

function run(args, input = "") {
  return spawnSync(process.execPath, ["scripts/wayfinder-99.mjs", ...args], { input, encoding: "utf8" });
}

function blank() {
  const result = run(["template"]);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("AI adjudicators get exactly 40 blank first-attempt verdicts", () => {
  const rows = blank().trim().split(/\r?\n/);
  assert.equal(rows.shift(), "id,item,result");
  assert.equal(new Set(rows).size, 40);
  assert.equal(rows.filter(row => /^P[1-5],Q[1-8],$/.test(row)).length, 40);
});

// Generated arithmetic probes only. No evaluation files or participant records are written.
function arithmetic() {
  const csv = blank().trim().replace(/,$/gm, ",OK");
  const runs = Array.from({length: 5}, (_, n) => {
    const candidate = n % 2 ? "A" : "B";
    return {
      id: "P" + (n + 1), candidate,
      ratings: { A: "1111", B: "1111", [candidate]: ["6666","7777","3333","5555","7777"][n] },
      attempts: Array.from({length: 8}, (_, i) => ({ item: "Q" + (i + 1), answer: "test", ms: 5000 })),
    };
  });
  return {csv, runs};
}

test("38/40 with correct direction, no critical errors and four candidate medians of six passes", () => {
  const {csv, runs} = arithmetic();
  const report = protocol.assess(csv.replace("Q1,OK", "Q1,MISS").replace("Q2,OK", "Q2,MISS"), runs);
  assert.equal(report.verdict, "PASS");
  assert.equal(report.success, 38);
  assert.deepEqual(report.candidate, [6, 6, 6, 6]);
  assert.deepEqual(report.baseline, [1, 1, 1, 1]);
});

test("AI timeouts count as failures, one critical mistake or a single low median blocks", () => {
  const {csv, runs} = arithmetic();
  assert.equal(protocol.assess(csv.replace("OK", "CRITICAL"), runs).verdict, "FAIL");
  for (const {ratings, candidate} of runs) ratings[candidate] = "7775";
  assert.equal(protocol.assess(csv, runs).verdict, "FAIL");
  for (const {ratings, candidate} of runs) ratings[candidate] = "7777";
  for (const [index, ms] of [[2, 5001], [1, 10001], [4, 15001], [6, 10001]]) runs[0].attempts[index].ms = ms;
  assert.equal(protocol.assess(csv, runs).success, 36);
  assert.equal(protocol.assess(csv, runs).verdict, "FAIL");
});

test("no duplicate sessions, missing first answers, retries, invalid times, votes or decisions", () => {
  const {csv, runs} = arithmetic();
  for (const bad of [blank(), csv.replace("P1,Q1,OK", ""), csv.replace("P2", "P1"), csv.replace("OK", "ok")]) {
    assert.throws(() => protocol.assess(bad, runs));
  }
  for (const breakRun of [
    list => list[0].id = "P2",
    list => list[1].ratings.A = "8080",
    list => list[2].attempts.pop(),
    list => list[3].attempts.push(list[3].attempts[0]),
    list => list[4].attempts[0].ms = -1,
    list => list[4].attempts[0].answer = "",
  ]) {
    const bad = structuredClone(runs);
    breakRun(bad);
    assert.throws(() => protocol.assess(csv, bad));
  }
});

test("prepare captures blinded, paired screenshots in new AI workspaces and refuses reuse",
    {skip: !process.env.WAYFINDER_99_SMOKE}, () => {
  const batch = "synthetic-" + randomUUID();
  const root = "data/test-results/wayfinder-99/" + batch;
  const prepared = run(["prepare", batch]);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.ok(existsSync(root + "/grades.csv"), "missing AI grade sheet");
  const key = JSON.parse(readFileSync(root + "/key.json"));
  assert.ok(existsSync(root + "/candidate/hub/lib/tray-supervisor.ts"), "missing backend startup dependency");
  assert.deepEqual(readFileSync(root + "/candidate/web/app.js"), execFileSync("git", ["show", key.head + ":web/app.js"]));
  assert.equal(new Set(Object.values(key.versions)).size, 2);
  for (const id of Object.keys(key.versions)) {
    assert.deepEqual(readdirSync(root + "/" + id), ["A1.png","A2.png","A3.png","B1.png","B2.png","B3.png"]);
  }
  assert.notEqual(run(["prepare", batch]).status, 0);
  const input = ["rate 4444 5555", "key Control+k", "type #171", "answer synthetic only"].join("\n");
  const trial = run(["session", batch, "P1"], input);
  assert.doesNotMatch(trial.stdout, /\/api\//);
  const journal = root + "/P1/events.jsonl";
  assert.ok(existsSync(journal), "missing first-attempt log: " + trial.stderr);
  const entries = readFileSync(journal, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(entries[0].ratings.B, "5555");
  const answer = entries.find(x => x.item === "Q1" && x.answer);
  assert.equal(answer.answer, "synthetic only");
  assert.ok(answer.ms > 0);
  assert.ok(entries.some(x => x.action === "type #171" && x.ms > 0));
  assert.notEqual(run(["session", batch, "P1"], input).status, 0);
  assert.notEqual(run(["score", batch]).status, 0);
});
