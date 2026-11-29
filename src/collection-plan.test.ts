import assert from "node:assert/strict";
import { test } from "node:test";
import { freshForMs, planCollection } from "./collection-plan.js";

const now = new Date("2026-11-30T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const sources = ["a", "b", "c", "d"].map((id) => ({ id }));

test("skips sources tried less than the fresh window ago", () => {
  const reports: Record<string, string> = { a: ago(freshForMs - 1), b: ago(freshForMs), c: ago(3 * freshForMs) };
  const plan = planCollection(sources, (id) => reports[id], { now });
  assert.deepEqual(plan.due.map((source) => source.id), ["d", "c", "b"]);
  assert.equal(plan.fresh, 1);
  assert.equal(plan.waiting, 0);
});

test("a batch takes the longest-unread sources, never-collected first", () => {
  const reports: Record<string, string> = { a: ago(2 * freshForMs), b: ago(5 * freshForMs), c: ago(freshForMs / 2) };
  const plan = planCollection(sources, (id) => reports[id], { now, batch: 2 });
  assert.deepEqual(plan.due.map((source) => source.id), ["d", "b"]);
  assert.equal(plan.fresh, 1);
  assert.equal(plan.waiting, 1);
});

test("an unreadable date counts as never collected", () => {
  const plan = planCollection([{ id: "a" }], () => "not a date", { now, batch: 1 });
  assert.deepEqual(plan.due.map((source) => source.id), ["a"]);
});
