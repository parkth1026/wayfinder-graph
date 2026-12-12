import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const header = "id,item,result";
const sessions = ["P1", "P2", "P3", "P4", "P5"];
const items = Array.from({length: 8}, (_, i) => `Q${i + 1}`);
const keys = sessions.flatMap(id => items.map(item => id + "," + item));
const template = [header, ...keys.map(key => key + ",")].join("\n");

if (process.argv[2] === "template") console.log(template);

const budgets = {Q1: 5000, Q2: 10000, Q3: 5000, Q4: 10000, Q5: 15000, Q6: 10000, Q7: 10000};

export function assess(csv, runs) {
  const rows = csv.trim().split(/\r?\n/);
  assert.equal(rows.shift(), header);
  assert.deepEqual(rows.map(row => row.split(",").slice(0, 2).join(",")).sort(), keys);
  assert.deepEqual(runs.map(run => run.id).sort(), sessions);
  for (const {id, candidate, ratings, attempts} of runs) {
    assert(["A", "B"].includes(candidate), id);
    for (const code of [ratings.A, ratings.B]) assert.match(code, /^[1-7]{4}$/, id);
    assert.deepEqual(attempts.map(x => x.item), items, id);
    for (const {answer, ms, item} of attempts) {
      assert(typeof answer === "string" && answer.trim() && Number.isSafeInteger(ms) && ms > 0, id + item);
    }
  }
  const failures = [];
  for (const row of rows) {
    assert.match(row, /^P[1-5],Q[1-8],(OK|MISS|CRITICAL)$/);
    const [id, item, result] = row.split(",");
    const {ms} = runs.find(run => run.id === id).attempts.find(x => x.item === item);
    const timeout = ms > budgets[item];
    if (result !== "OK" || timeout) failures.push({id, item, ms, result, timeout});
  }
  const success = 40 - failures.length;
  const critical = failures.filter(x => x.result === "CRITICAL").length;
  const medians = current => [0, 1, 2, 3].map(i => runs.map(({candidate, ratings}) =>
    Number(ratings[current ? candidate : candidate === "A" ? "B" : "A"][i])
  ).sort()[2]);
  const candidate = medians(true);
  const pass = success >= 38 && !critical && candidate.every(x => x >= 6);
  return {verdict: pass ? "PASS" : "FAIL", success, critical, failures, candidate, baseline: medians(false)};
}

const [command, batch, id] = process.argv.slice(2);
if (["prepare", "session", "score"].includes(command)) {
  assert.match(batch, /^[a-zA-Z0-9_-]+$/);
  const root = join("data/test-results/wayfinder-99", batch);
  const read = file => readFileSync(join(root, file), "utf8");
  if (command === "prepare") {
    await (await import("./wayfinder-99-browser.mjs")).prepare(root, sessions, template);
  } else if (command === "session") {
    assert(sessions.includes(id));
    await (await import("./wayfinder-99-browser.mjs")).session(root, id, items, JSON.parse(read("key.json")));
  } else {
    const key = JSON.parse(read("key.json"));
    const runs = sessions.map(id => {
      const [start, ...events] = read(id + "/events.jsonl").trim().split("\n").map(line => JSON.parse(line));
      assert(start.id === id && start.build === key.build && events.at(-1).finished, "incomplete " + id);
      return {id, candidate: key.versions[id], ratings: start.ratings, attempts: events.filter(x => x.answer)};
    });
    const report = assess(read("grades.csv"), runs);
    console.log(JSON.stringify({scope:"AI_ONLY", build:key.build, ...report}, null, 2));
    if (report.verdict !== "PASS") process.exitCode = 1;
  }
}
