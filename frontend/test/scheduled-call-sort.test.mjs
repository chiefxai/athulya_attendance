import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/utils/scheduledCallSort.ts", import.meta.url), "utf8");
const { sortScheduledCalls, scheduledCallSortColumns } = await import("data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText).toString("base64"));

const rows = [
  { id: 1, schedule: { patient: { name: "Zara" } }, caregiverName: "Staff 10", stage: "Check-out", scheduledAt: "2026-12-08T20:00:00+05:30", queueStatus: "queued", nextCallSortAt: "2026-12-09T08:00:00+05:30" },
  { id: 2, schedule: { patient: { name: "amy" } }, caregiverName: "Staff 2", stage: "Check-in", scheduledAt: "2026-12-08T08:00:00+05:30", queueStatus: "completed", nextCallSortAt: null },
  { id: 3, schedule: { patient: { name: "Ben" } }, caregiverName: "Staff 1", stage: "Check-in", scheduledAt: "2026-12-08T12:00:00+05:30", queueStatus: "calling", nextCallSortAt: "2026-12-08T20:00:00+05:30" },
];
const ids = (key, direction) => sortScheduledCalls(rows, key, direction).map(row => row.id);
test("all six data columns are sortable; actions is not", () => assert.equal(scheduledCallSortColumns.length, 6));
test("names and status sort in both directions", () => {
  assert.deepEqual(ids("patient", "asc"), [2, 3, 1]);
  assert.deepEqual(ids("patient", "desc"), [1, 3, 2]);
  assert.deepEqual(ids("caregiver", "asc"), [3, 2, 1]);
  assert.deepEqual(ids("stage", "asc"), [2, 3, 1]);
  assert.deepEqual(ids("status", "asc"), [3, 2, 1]);
});
test("duty and next-call times sort chronologically across days", () => {
  assert.deepEqual(ids("dutyTime", "asc"), [2, 3, 1]);
  assert.deepEqual(ids("dutyTime", "desc"), [1, 3, 2]);
  assert.deepEqual(ids("nextCall", "asc"), [3, 1, 2]);
  assert.deepEqual(ids("nextCall", "desc"), [1, 3, 2]);
  assert.deepEqual(rows.map(row => row.id), [1, 2, 3]);
});
