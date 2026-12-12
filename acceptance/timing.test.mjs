import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "./lib/timing.mjs";

const rows = Array.from({ length: 20 }, (_, i) => ({
  round: i + 1, hint: 10, hintFrames: 30, dom: 110, twoFrames: 130, bytes: 10, longest: 0,
}));

test("Count the 19th sample, retain outliers, fail on missing or invalid measurements", () => {
  const slow = { ...rows[0], hintFrames: 100.01, twoFrames: 501 };
  const samples = [slow, ...rows.slice(1)];
  assert.equal(summarize("find141", samples).pass, true);
  assert.equal(summarize("find141", samples).twoFrames.max, 501);
  samples[3] = { ...slow, round: 4 };
  assert.equal(summarize("find141", samples).hintFrames.p95, 100.01);
  assert.equal(summarize("find141", samples).pass, false);
  assert.throws(() => summarize("find141", rows.slice(1)));
  assert.throws(() => summarize("find141", [...rows.slice(1), rows[1]]));
  for (const value of [null, undefined, -1, NaN, Infinity]) {
    assert.throws(() => summarize("find141", [{ ...rows[0], hint: value }, ...rows.slice(1)]));
  }
});

test("Reject impossible timelines and enforce feedback and completion budgets independently", () => {
  const run = (name, changes) => summarize(name, rows.map(row => ({ ...row, ...changes })));
  assert.throws(() => run("find141", { hint: 90, hintFrames: 40 }));
  assert.throws(() => run("find141", { dom: 131 }));
  assert.throws(() => run("find10k", { twoFrames: null }));
  assert.equal(run("find141", { hintFrames: 100, twoFrames: 500 }).pass, true);
  assert.equal(run("find141", { hintFrames: 100.1 }).pass, false);
  assert.equal(run("find141", { twoFrames: 500.1 }).pass, false);
  assert.equal(run("find10k", { twoFrames: 1000 }).pass, true);
  assert.equal(run("find10k", { twoFrames: 1000.1 }).pass, false);
  assert.equal(run("open101", { twoFrames: 2000.1 }).pass, false);
});
