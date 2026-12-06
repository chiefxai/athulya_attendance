import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(readFileSync(new URL("../src/utils/headerCalendar.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { shiftCalendarMonth, calendarMonthDays, formatHeaderCalendarDate } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
test("month navigation crosses years without changing calendar dates", () => {
  assert.equal(shiftCalendarMonth("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftCalendarMonth("2027-01-31", -1), "2026-12-01");
  assert.equal(shiftCalendarMonth("2024-02-29", 12), "2025-02-01");
});
test("calendar uses Monday-first weeks and includes leap days", () => {
  const days = calendarMonthDays("2024-02-01");
  assert.deepEqual(days.slice(0, 4), [null, null, null, "2024-02-01"]);
  assert.equal(days.filter(Boolean).length, 29);
  assert.equal(days.filter(Boolean).at(-1), "2024-02-29");
  assert.equal(days.length % 7, 0);
  assert.equal(calendarMonthDays("2026-02-01").filter(Boolean).length, 28);
});
test("header date display preserves the selected day and year", () => {
  assert.equal(formatHeaderCalendarDate("2026-12-06"), "06 Dec 2026");
  assert.equal(formatHeaderCalendarDate("2026-12-06", true), "06 Dec");
  assert.equal(shiftCalendarMonth("9999-12-01", 1), null);
  assert.equal(shiftCalendarMonth("0001-01-01", -1), null);
});
